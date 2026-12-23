// Start and stop of the live ingestion (development, ADR 0020). The Nitro plugin `tower-edge.ts` calls it.
import { readFile } from 'node:fs/promises'
import type { KeyObject } from 'node:crypto'
import { cloudSubscriptionFilters, MAX_MESSAGE_BYTES, privateKeyFromPem, signRelease } from '@gchub/edge-contract'
import { dbPing } from '~~/server/utils/db'
import type { IngestSupervisor } from '../persistence/journal'
import { enqueueIngest, ingestIdle, IngestStepDroppedError, ingestStopped, IngestStoppedError, removeIngestSupervisor, resumeIngest, setIngestRetryPolicy, setIngestSupervisor } from '../persistence/journal'
import type { TowerStore } from '../store/store'
import type { EdgeConfig } from './config'
import { reconcileEvidenceDir } from './evidence'
import type { Ingestor } from './ingest'
import { createIngestor } from './ingest'
import { edgeLog, evidenceFilesInUse, ingestStats, refreshPresence } from './live'
import type { RelayFetch } from './cloud'
import { setEdgeCloud } from './cloud'
import { EdgeCommander } from './commands'
import type { BrokerConnection, BrokerConnector, BrokerHandlers, BrokerSettings } from './mqtt'
import { backoffDelay } from './mqtt'
import { createSnapshotScheduler } from './snapshots'
import { clearVideoSessions } from './video'
import { applyUpdateEvent, redeliverPendingReleases } from './releases'
import { applyCfgAck, redeliverPendingZones } from './zones'

/** Room for the MQTT fixed header, the topic and the MQTT 5 properties around a 64 KiB message. */
const PACKET_OVERHEAD_BYTES = 2048

export interface EdgeIngestionOptions {
  config: EdgeConfig
  connector: BrokerConnector
  dataset: () => Promise<TowerStore>
  /** Reads a PEM file. Tests inject a fake. */
  readPem?: (path: string) => Promise<Buffer>
  now?: () => number
  /** HTTP client of the media relay. Tests inject a fake relay. */
  relayFetch?: RelayFetch
  /** False: no snapshot timer (tests call the scheduler by hand). Default true. */
  timers?: boolean
  /**
   * Reloads the store and the user state from the database, after a stop of the ingestion and before it connects to
   * the broker again (ADR 0025 section 3, point 4). It removes the applied change that the database does not have.
   * Default: none (one log line; the ingestion only connects again).
   */
  reloadFromDatabase?: () => Promise<void>
  /** Checks the database while the ingestion is stopped. Rejects while it is down. Default: `dbPing` (`SELECT 1`). */
  probeDatabase?: () => Promise<void>
  /** Waits `ms`: the retries of a failed commit and the backoff of the probe. Tests inject a fake. Default: real timers. */
  sleep?: (ms: number) => Promise<void>
}

export interface EdgeIngestion {
  ingestor: Ingestor
  commander: EdgeCommander
  /** One round of snapshot commands (the timer calls it every `snapshotSeconds`). */
  snapshotTick: () => Promise<void>
  /** Resolves when every queued message is applied (tests). */
  idle: () => Promise<void>
  /** Resolves when the recovery after a stop ended (connected again, or the ingestion ended). At once without a stop. */
  recovered: () => Promise<void>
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
    // Temp files of interrupted uploads, and files that neither the store nor a row of the database references:
    // deleted. Sets the quota use. With a database the plugin starts the ingestion after the load.
    const cleaned = await reconcileEvidenceDir(config.evidenceDir, await evidenceFilesInUse(await options.dataset()))
    if (cleaned.removedParts || cleaned.removedOrphans) edgeLog('edge_evidence_dir_cleaned', { removedParts: cleaned.removedParts, removedOrphans: cleaned.removedOrphans })
  }
  catch {
    // The paths and the error text are not logged: the names of the settings are enough.
    edgeLog('edge_ingestion_refused', { reason: 'unreadable_files', settings: 'NUXT_TOWER_EDGE_CA_FILE, NUXT_TOWER_EDGE_CERT_FILE, NUXT_TOWER_EDGE_KEY_FILE, NUXT_TOWER_EDGE_EVIDENCE_DIR' })
    return null
  }

  // The command signing key (Fase 6). Without it the ingestion runs and every command answers 503.
  let privateKey: KeyObject | null = null
  if (config.cmdSigningKeyFile) {
    try {
      privateKey = privateKeyFromPem((await readPem(config.cmdSigningKeyFile)).toString('utf8'))
    }
    catch {
      edgeLog('edge_commands_disabled', { reason: 'unreadable_key', settings: 'NUXT_TOWER_EDGE_CMD_SIGNING_KEY_FILE' })
    }
  }
  else {
    edgeLog('edge_commands_disabled', { reason: 'missing_setting', settings: 'NUXT_TOWER_EDGE_CMD_SIGNING_KEY_FILE' })
  }
  // The release signing key (ADR 0028). Without it the ingestion runs and publishing a release answers 503.
  let releaseKey: KeyObject | null = null
  if (config.releaseSigningKeyFile) {
    try {
      releaseKey = privateKeyFromPem((await readPem(config.releaseSigningKeyFile)).toString('utf8'))
    }
    catch {
      edgeLog('edge_releases_disabled', { reason: 'unreadable_key', settings: 'NUXT_TOWER_EDGE_RELEASE_SIGNING_KEY_FILE' })
    }
  }
  else {
    edgeLog('edge_releases_disabled', { reason: 'missing_setting', settings: 'NUXT_TOWER_EDGE_RELEASE_SIGNING_KEY_FILE' })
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
    onUpdate: (ds, pointId, update) => {
      applyUpdateEvent(ds, pointId, update)
    },
  })
  // Every message is one step of the ingest chain (persistence/journal.ts): applied in arrival order, then its journal
  // is committed in the same step. The connector acknowledges the message only when the promise gives `true` (PUBACK
  // after the commit, ADR 0025 section 4). The broker flow control bounds the waiting messages (edge/mqtt.ts).
  const onMessage: BrokerHandlers['onMessage'] = (topic, payload) =>
    enqueueIngest(options.dataset, () => ingestor.handle(topic, payload), { message: () => ingestor.lastEvent() }).then(() => true, (error: unknown) => {
      // Stopped: never acknowledged; the broker delivers it again after the recovery.
      if (error instanceof IngestStoppedError) return false
      // Quarantined (its commit can never succeed): acknowledged, a redelivery would end the same way.
      if (error instanceof IngestStepDroppedError) {
        ingestStats().quarantined++
        return true
      }
      // An error of the apply code is definitive: a redelivery would end the same way.
      edgeLog('edge_message_failed', { reason: 'apply_error' })
      return true
    })

  const settings: BrokerSettings = {
    url: config.mqttUrl,
    ...tls,
    filters: cloudSubscriptionFilters(),
    maxPacketBytes: MAX_MESSAGE_BYTES + PACKET_OVERHEAD_BYTES,
    clientId: 'gchub-cloud-web',
  }
  const handlers: BrokerHandlers = {
    onMessage,
    onStatus: (status, detail) => {
      edgeLog(`edge_broker_${status}`, { detail })
      // Zone versions and releases that could not be sent while the app had no broker connection.
      if (status === 'connected') {
        void options.dataset().then(async (ds) => {
          await redeliverPendingZones(ds)
          await redeliverPendingReleases(ds)
        }).catch(() => undefined)
      }
    },
  }
  connection = options.connector(settings, handlers)

  // Failure policy (ADR 0025 section 3, point 4; states in persistence/journal.ts). A stop closes the broker connection:
  // the unacknowledged message stays in the persistent session. A probe then checks the database with backoff (1 s to
  // 30 s). When it answers, the store is reloaded from the database in one step of the chain, the chain runs again, and
  // only then the ingestion connects to the broker again.
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.()
  }))
  const probe = options.probeDatabase ?? dbPing
  let ended = false
  let recovery: Promise<void> = Promise.resolve()
  // Runs inside a step of the chain: after a stop (before the new connection) and after a dropped step.
  const reloadStore = async () => {
    if (options.reloadFromDatabase) await options.reloadFromDatabase()
    else edgeLog('edge_ingest_reload_skipped', { reason: 'no_reload' })
    // A message whose change the reload removed may come again: the store decides if it is a duplicate.
    ingestor.resetDedup()
  }
  setIngestRetryPolicy(options.sleep ? { sleep: options.sleep } : null)
  const recover = async () => {
    for (let attempt = 0; !ended; attempt++) {
      await sleep(backoffDelay(attempt))
      if (ended) return
      try {
        await probe()
      }
      catch {
        continue
      }
      try {
        await resumeIngest(async () => {
          await reloadStore()
        })
      }
      catch {
        edgeLog('edge_ingest_reload_failed', { attempt: attempt + 1 })
        continue
      }
      if (ended) return
      connection = options.connector(settings, handlers)
      edgeLog('edge_ingest_resumed', { attempts: attempt + 1 })
      return
    }
  }
  const supervisor: IngestSupervisor = {
    stopped: () => {
      const open = connection
      connection = null
      void open?.close().catch(() => undefined)
      recovery = recover()
    },
    reload: reloadStore,
  }
  setIngestSupervisor(supervisor)
  const releaseSigningKey = releaseKey
  const cloud = {
    config,
    commander,
    publish: (topic: string, payload: string, publishOptions: Parameters<BrokerConnection['publish']>[2]) => connection ? connection.publish(topic, payload, publishOptions) : Promise.reject(new Error('not_connected')),
    connected: () => connection?.connected() ?? false,
    // A redirect never carries the bearer token of the relay elsewhere: the callers handle a 3xx as a failure.
    relayFetch: options.relayFetch ?? ((url: string, init: RequestInit) => fetch(url, { ...init, redirect: 'manual' })),
    signRelease: releaseSigningKey ? (event: unknown) => signRelease(event, releaseSigningKey) : null,
  }
  setEdgeCloud(cloud)
  const snapshots = createSnapshotScheduler(cloud)
  let snapshotTimer: ReturnType<typeof setInterval> | undefined
  if (options.timers !== false && config.snapshotSeconds > 0 && privateKey) {
    snapshotTimer = setInterval(() => {
      // No snapshot round while the ingestion is stopped: there is no broker connection.
      if (!ingestStopped()) void snapshots.tick().catch(() => undefined)
    }, config.snapshotSeconds * 1000)
    snapshotTimer.unref?.()
    void enqueueIngest(options.dataset, ds => ds.setSnapshotSchedule({ sinceMs: Date.now(), periodMs: config.snapshotSeconds * 1000 })).catch(() => undefined)
  }
  edgeLog('edge_ingestion_started', { heartbeatSeconds: config.heartbeatSeconds, commands: privateKey !== null, releases: releaseKey !== null, snapshotSeconds: config.snapshotSeconds })

  const now = options.now ?? Date.now
  let presenceQueued = false
  const presence = setInterval(() => {
    ingestor.flushLogs()
    // Through the chain: a derived outage that the check opens or closes commits like a message. Not while the chain
    // is stopped, and at most one check waits in the chain (a slow commit does not pile them up).
    if (presenceQueued || ingestStopped()) return
    presenceQueued = true
    void enqueueIngest(options.dataset, ds => refreshPresence(ds, now()))
      .catch(() => undefined)
      .finally(() => {
        presenceQueued = false
      })
  }, Math.min(5000, config.heartbeatSeconds * 500))
  presence.unref?.()

  return {
    ingestor,
    commander,
    snapshotTick: () => snapshots.tick(),
    idle: () => ingestIdle(),
    recovered: () => recovery,
    stop: async () => {
      ended = true
      if (removeIngestSupervisor(supervisor)) setIngestRetryPolicy(null)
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
