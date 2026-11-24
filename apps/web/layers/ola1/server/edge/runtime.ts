// Start and stop of the live ingestion (development, ADR 0020). The Nitro plugin `ola1-edge.ts` calls it.
import { readFile } from 'node:fs/promises'
import type { KeyObject } from 'node:crypto'
import { cloudSubscriptionFilters, MAX_MESSAGE_BYTES, privateKeyFromPem } from '@gchub/edge-contract'
import { enqueueIngest, ingestIdle } from '../persistence/journal'
import type { Ola1Store } from '../store/store'
import type { EdgeConfig } from './config'
import { reconcileEvidenceDir } from './evidence'
import type { Ingestor } from './ingest'
import { createIngestor } from './ingest'
import { edgeLog, liveFilesInUse, refreshPresence } from './live'
import { createLogThrottle } from './log-throttle'
import type { RelayFetch } from './cloud'
import { setEdgeCloud } from './cloud'
import { EdgeCommander } from './commands'
import type { BrokerConnection, BrokerConnector } from './mqtt'
import { createSnapshotScheduler } from './snapshots'
import { clearVideoSessions } from './video'
import { applyCfgAck, redeliverPendingZones } from './zones'

/** Room for the MQTT fixed header, the topic and the MQTT 5 properties around a 64 KiB message. */
const PACKET_OVERHEAD_BYTES = 2048
/** At most this many messages wait for the ingestion. More are dropped and logged (back pressure). */
const MAX_QUEUED_MESSAGES = 5000
/** At most this many payload bytes wait for the ingestion (256 messages of 64 KiB). More are dropped and logged. */
export const MAX_QUEUED_BYTES = 16 * 1024 * 1024

export interface EdgeIngestionOptions {
  config: EdgeConfig
  connector: BrokerConnector
  dataset: () => Promise<Ola1Store>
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
    // Temp files of interrupted uploads and files of findings lost with the last restart: deleted. Sets the quota use.
    const cleaned = await reconcileEvidenceDir(config.evidenceDir, liveFilesInUse(await options.dataset()))
    if (cleaned.removedParts || cleaned.removedOrphans) edgeLog('edge_evidence_dir_cleaned', { removedParts: cleaned.removedParts, removedOrphans: cleaned.removedOrphans })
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
  // Every message is one step of the ingest chain (persistence/journal.ts): applied in arrival order, then its journal
  // is committed in the same step. A failed commit goes to `onIngestCommitFailure` (the single hook of that policy).
  let queued = 0
  let queuedBytes = 0
  const dropped = createLogThrottle((action, data) => edgeLog(action, data), options.now)
  const onMessage = (topic: string, payload: Uint8Array) => {
    const bytes = payload.byteLength
    if (queued >= MAX_QUEUED_MESSAGES || queuedBytes + bytes > MAX_QUEUED_BYTES) {
      dropped.note('edge_message_dropped', 'queue', queued >= MAX_QUEUED_MESSAGES ? 'queue_full' : 'queue_bytes_full')
      return
    }
    queued++
    queuedBytes += bytes
    void enqueueIngest(options.dataset, () => ingestor.handle(topic, payload))
      .catch(() => edgeLog('edge_message_failed', { reason: 'apply_error' }))
      .finally(() => {
        queued--
        queuedBytes -= bytes
      })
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
    // A redirect never carries the bearer token of the relay elsewhere: the callers handle a 3xx as a failure.
    relayFetch: options.relayFetch ?? ((url: string, init: RequestInit) => fetch(url, { ...init, redirect: 'manual' })),
  }
  setEdgeCloud(cloud)
  const snapshots = createSnapshotScheduler(cloud)
  let snapshotTimer: ReturnType<typeof setInterval> | undefined
  if (options.timers !== false && config.snapshotSeconds > 0 && privateKey) {
    snapshotTimer = setInterval(() => void snapshots.tick().catch(() => undefined), config.snapshotSeconds * 1000)
    snapshotTimer.unref?.()
    void enqueueIngest(options.dataset, ds => ds.setSnapshotSchedule({ sinceMs: Date.now(), periodMs: config.snapshotSeconds * 1000 })).catch(() => undefined)
  }
  edgeLog('edge_ingestion_started', { heartbeatSeconds: config.heartbeatSeconds, commands: privateKey !== null, snapshotSeconds: config.snapshotSeconds })

  const now = options.now ?? Date.now
  const presence = setInterval(() => {
    // Through the chain: a derived outage that the check opens or closes commits like a message.
    void enqueueIngest(options.dataset, ds => refreshPresence(ds, now())).catch(() => undefined)
    ingestor.flushLogs()
    dropped.flush()
  }, Math.min(5000, config.heartbeatSeconds * 500))
  presence.unref?.()

  return {
    ingestor,
    commander,
    snapshotTick: () => snapshots.tick(),
    idle: () => ingestIdle(),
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
