// Start and stop of the ingestion (sim mode). The Nitro plugin `ola1-edge.ts` calls it.
import { readFile } from 'node:fs/promises'
import { cloudSubscriptionFilters, MAX_MESSAGE_BYTES } from '@gchub/edge-contract'
import type { Ola1Dataset } from '../utils/ola1-mock'
import type { EdgeConfig } from './config'
import { prepareEvidenceDir } from './evidence'
import type { Ingestor } from './ingest'
import { createIngestor } from './ingest'
import { edgeLog, refreshPresence } from './live'
import type { BrokerConnection, BrokerConnector } from './mqtt'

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
}

export interface EdgeIngestion {
  ingestor: Ingestor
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

  const ingestor = createIngestor({ dataset: options.dataset, now: options.now })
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

  let connection: BrokerConnection | null = options.connector({
    url: config.mqttUrl,
    ...tls,
    filters: cloudSubscriptionFilters(),
    maxPacketBytes: MAX_MESSAGE_BYTES + PACKET_OVERHEAD_BYTES,
    clientId: 'gchub-cloud-web',
  }, {
    onMessage,
    onStatus: (status, detail) => edgeLog(`edge_broker_${status}`, { detail }),
  })
  edgeLog('edge_ingestion_started', { heartbeatSeconds: config.heartbeatSeconds })

  const now = options.now ?? Date.now
  const presence = setInterval(() => refreshPresence(now()), Math.min(5000, config.heartbeatSeconds * 500))
  presence.unref?.()

  return {
    ingestor,
    idle: async () => {
      await chain
    },
    stop: async () => {
      clearInterval(presence)
      const open = connection
      connection = null
      await open?.close()
      edgeLog('edge_ingestion_stopped')
    },
  }
}
