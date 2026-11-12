// Start and stop of the ingestion (sim mode). The Nitro plugin `ola1-edge.ts` calls it.
import { readFile } from 'node:fs/promises'
import type { KeyObject } from 'node:crypto'
import { cloudSubscriptionFilters, MAX_MESSAGE_BYTES, privateKeyFromPem } from '@gchub/edge-contract'
import type { Ola1Dataset } from '../utils/ola1-mock'
import type { EdgeConfig } from './config'
import { prepareEvidenceDir } from './evidence'
import type { Ingestor } from './ingest'
import { createIngestor } from './ingest'
import { edgeLog, refreshPresence } from './live'
import type { RelayFetch } from './cloud'
import { setEdgeCloud } from './cloud'
import { EdgeCommander } from './commands'
import type { BrokerConnection, BrokerConnector } from './mqtt'
import { createSnapshotScheduler } from './snapshots'
import { clearVideoSessions } from './video'
import { applyCfgAck, redeliverPendingZones } from './zones'

/** Room for the MQTT fixed header, the topic and the MQTT 5 properties around a 64 KiB message. */
const PACKET_OVERHEAD_BYTES = 2048
/** At most this many messages wait for the ingestion. More are dropped and counted (back pressure). */
const MAX_QUEUED_MESSAGES = 5000

export interface EdgeIngestionOptions {
  config: EdgeConfig
  connector: BrokerConnector
  dataset: () => Promise<Ola1Dataset>
  /** Reads a PEM file. Tests inject a fake. */
  readPem?: (path: string) => Promise<Buffer>
  now?: () => number
  /** HTTP client of the media relay. Tests inject a fake relay. */
  relayFetch?: RelayFetch
  /** False: no snapshot timer (tests call the scheduler by hand). Default true. */
  timers?: boolean
}

export interface EdgeIngestion {
  ingestor: Ingestor
  commander: EdgeCommander
  /** One round of snapshot commands (the timer calls it every `snapshotSeconds`). */
  snapshotTick: () => Promise<void>
  /** Resolves when every queued message is applied (tests). */
  idle: () => Promise<void>
  stop: () => Promise<void>
}

/** Connects to the broker and applies every message in arrival order. Returns null if it cannot start. */
export async function startEdgeIngestion(options: EdgeIngestionOptions): Promise<EdgeIngestion | null> {
  const { config } = options
  const readPem = options.readPem ?? ((path: string) => readFile(path))
  let tls: { ca: Buffer, cert: Buffer, key: Buffer }
  try {
    const [ca, cert, key] = await Promise.all([readPem(config.caFile), readPem(config.certFile), readPem(config.keyFile)])
    tls = { ca, cert, key }
    await prepareEvidenceDir(config.evidenceDir)
  }
  catch {
    // The paths and the error text are not logged: the names of the settings are enough.
    edgeLog('edge_ingestion_refused', { reason: 'unreadable_files', settings: 'NUXT_OLA1_EDGE_CA_FILE, NUXT_OLA1_EDGE_CERT_FILE, NUXT_OLA1_EDGE_KEY_FILE, NUXT_OLA1_EDGE_EVIDENCE_DIR' })
    return null
  }

  // The command signing key (Fase 6). Without it the ingestion runs and every command answers 503.
  let privateKey: KeyObject | null = null
  if (config.cmdSigningKeyFile) {
    try {
      privateKey = privateKeyFromPem((await readPem(config.cmdSigningKeyFile)).toString('utf8'))
    }
    catch {
      edgeLog('edge_commands_disabled', { reason: 'unreadable_key', settings: 'NUXT_OLA1_EDGE_CMD_SIGNING_KEY_FILE' })
    }
  }
  else {
    edgeLog('edge_commands_disabled', { reason: 'missing_setting', settings: 'NUXT_OLA1_EDGE_CMD_SIGNING_KEY_FILE' })
  }
  let connection: BrokerConnection | null = null
  const commander = new EdgeCommander({
    publish: (topic, payload, publishOptions) => connection ? connection.publish(topic, payload, publishOptions) : Promise.reject(new Error('not_connected')),
    connected: () => connection?.connected() ?? false,
    privateKey,
    now: options.now,
  })
  const ingestor = createIngestor({
    dataset: options.dataset,
    now: options.now,
    onCommandResponse: (pointId, name, response) => {
      commander.handleResponse(pointId, name, response)
    },
    onCfgAck: (ds, pointId, ack) => {
      applyCfgAck(ds, pointId, ack)
    },
  })
  let chain: Promise<unknown> = Promise.resolve()
  let queued = 0
  const onMessage = (topic: string, payload: Uint8Array) => {
    if (queued >= MAX_QUEUED_MESSAGES) {
      edgeLog('edge_message_dropped', { reason: 'queue_full' })
      return
    }
    queued++
    chain = chain
      .then(() => ingestor.handle(topic, payload))
      .catch(() => edgeLog('edge_message_failed', { reason: 'apply_error' }))
      .finally(() => queued--)
  }

  connection = options.connector({
    url: config.mqttUrl,
    ...tls,
    filters: cloudSubscriptionFilters(),
    maxPacketBytes: MAX_MESSAGE_BYTES + PACKET_OVERHEAD_BYTES,
    clientId: 'gchub-cloud-web',
  }, {
    onMessage,
    onStatus: (status, detail) => {
      edgeLog(`edge_broker_${status}`, { detail })
      // Zone versions that could not be sent while the app had no broker connection.
      if (status === 'connected') void options.dataset().then(redeliverPendingZones).catch(() => undefined)
    },
  })
  const cloud = {
    config,
    commander,
    publish: (topic: string, payload: string, publishOptions: Parameters<BrokerConnection['publish']>[2]) => connection ? connection.publish(topic, payload, publishOptions) : Promise.reject(new Error('not_connected')),
    connected: () => connection?.connected() ?? false,
    relayFetch: options.relayFetch ?? ((url: string, init: RequestInit) => fetch(url, init)),
  }
  setEdgeCloud(cloud)
  const snapshots = createSnapshotScheduler(cloud)
  let snapshotTimer: ReturnType<typeof setInterval> | undefined
  if (options.timers !== false && config.snapshotSeconds > 0 && privateKey) {
    snapshotTimer = setInterval(() => void snapshots.tick().catch(() => undefined), config.snapshotSeconds * 1000)
    snapshotTimer.unref?.()
  }
  edgeLog('edge_ingestion_started', { heartbeatSeconds: config.heartbeatSeconds, commands: privateKey !== null, snapshotSeconds: config.snapshotSeconds })

  const now = options.now ?? Date.now
  const presence = setInterval(() => refreshPresence(now()), Math.min(5000, config.heartbeatSeconds * 500))
  presence.unref?.()

  return {
    ingestor,
    commander,
    snapshotTick: () => snapshots.tick(),
    idle: async () => {
      await chain
    },
    stop: async () => {
      clearInterval(presence)
      clearInterval(snapshotTimer)
      commander.close()
      clearVideoSessions()
      setEdgeCloud(null)
      const open = connection
      connection = null
      await open?.close()
      edgeLog('edge_ingestion_stopped')
    },
  }
}
