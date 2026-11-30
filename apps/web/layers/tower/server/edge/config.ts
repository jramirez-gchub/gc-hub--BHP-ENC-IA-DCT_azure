// Configuration of the live ingestion of the simulated edges (MQTT 5, mTLS). Development only (ADR 0020).
// This folder is not scanned by Nitro: nothing here becomes an auto-import of the handlers.
// Never log a value of this configuration: only the names of the missing settings.

export interface EdgeConfig {
  enabled: boolean
  mqttUrl: string
  caFile: string
  certFile: string
  keyFile: string
  cmdSigningKeyFile: string
  /** Ed25519 key that signs every release of the edge (`cfg/release`, ADR 0028). Not the command key. Empty: no release. */
  releaseSigningKeyFile: string
  /**
   * Folder of the release catalog (`catalog.json`) and its artifacts (ADR 0028). Setting `tower.releaseDir`
   * (`NUXT_TOWER_RELEASE_DIR`), outside `tower.edge`. Empty: no catalog, publishing a release answers 503.
   */
  releaseDir: string
  evidenceDir: string
  /** Total bytes of the evidence folder (evidence and snapshots). An upload over it answers 507. */
  evidenceQuotaBytes: number
  /**
   * Bytes of the files of `evidence.fetch` (re-renderable), inside the quota. Over it, the least recently used fetched
   * files leave the folder. Never more than `evidenceQuotaBytes`.
   */
  evidenceFetchedBytes: number
  uploadToken: string
  heartbeatSeconds: number
  /** WHEP base URL of the cloud media relay (Fase 6, ADR 0019). Empty: no live video in sim mode. */
  relayWhepUrl: string
  /** Basic credential that the relay sends to POST /api/edge/v1/relay/auth. Empty: the hook answers 401. */
  relayHookSecret: string
  /** Length of a live session in sim mode. 300 s; a test config may shorten it (minimum 20 s). */
  liveSessionSeconds: number
  /** Period of the snapshot command per camera. 0 turns the snapshots off. */
  snapshotSeconds: number
}

export const MIN_UPLOAD_TOKEN_LENGTH = 32
/** Default quota of the evidence folder: 10 GB. Accepted range: 1 byte to 1 TB. */
export const DEFAULT_EVIDENCE_QUOTA_BYTES = 10_000_000_000
/** Default budget of the fetched files: 2 GB (capped by the quota). */
export const DEFAULT_EVIDENCE_FETCHED_BYTES = 2_000_000_000
/** The relay hook credential has the same minimum length as the upload token. */
export const MIN_RELAY_SECRET_LENGTH = 32

interface RawConfig { tower?: { edge?: Partial<Record<keyof EdgeConfig, unknown>>, releaseDir?: unknown } }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
// Nuxt parses "true" from the environment as a boolean. A string "true" counts too.
const flag = (value: unknown) => value === true || value === 'true'

/** Typed copy of `runtimeConfig.tower.edge`, with defaults. */
export function edgeConfig(): EdgeConfig {
  const tower = (useRuntimeConfig() as RawConfig).tower
  const raw = tower?.edge ?? {}
  const heartbeat = Number(raw.heartbeatSeconds)
  const live = Number(raw.liveSessionSeconds)
  const snapshots = Number(raw.snapshotSeconds)
  const quota = Number(raw.evidenceQuotaBytes)
  const fetched = Number(raw.evidenceFetchedBytes)
  const quotaBytes = Number.isSafeInteger(quota) && quota >= 1 && quota <= 1_000_000_000_000 ? quota : DEFAULT_EVIDENCE_QUOTA_BYTES
  return {
    enabled: flag(raw.enabled),
    mqttUrl: text(raw.mqttUrl),
    caFile: text(raw.caFile),
    certFile: text(raw.certFile),
    keyFile: text(raw.keyFile),
    cmdSigningKeyFile: text(raw.cmdSigningKeyFile),
    releaseSigningKeyFile: text(raw.releaseSigningKeyFile),
    releaseDir: text(tower?.releaseDir),
    evidenceDir: text(raw.evidenceDir),
    evidenceQuotaBytes: quotaBytes,
    evidenceFetchedBytes: Math.min(quotaBytes, Number.isSafeInteger(fetched) && fetched >= 1 && fetched <= 1_000_000_000_000 ? fetched : DEFAULT_EVIDENCE_FETCHED_BYTES),
    uploadToken: text(raw.uploadToken),
    heartbeatSeconds: Number.isInteger(heartbeat) && heartbeat >= 5 && heartbeat <= 3600 ? heartbeat : 30,
    relayWhepUrl: text(raw.relayWhepUrl),
    relayHookSecret: text(raw.relayHookSecret),
    liveSessionSeconds: Number.isInteger(live) && live >= 20 && live <= 300 ? live : 300,
    snapshotSeconds: Number.isInteger(snapshots) && (snapshots === 0 || (snapshots >= 10 && snapshots <= 3600)) ? snapshots : 30,
  }
}

export interface EdgeEnvironment { production: boolean }

export type EdgeStartDecision
  = | { start: false, reason: 'disabled' }
    | { start: false, reason: 'production' | 'missing_settings', missing: string[] }
    | { start: true }

/**
 * Decides if the ingestion may start. Pure: the plugin, the machine routes, the upload endpoints and the tests use it.
 * Never in production, like the development seed (ADR 0020). There is no flag to change this: `tower-guard.ts` also
 * stops the server at startup. The ingestion needs no seed: a point exists when its edge sends an `inventory`.
 */
export function edgeStartDecision(cfg: EdgeConfig, env: EdgeEnvironment): EdgeStartDecision {
  if (!cfg.enabled) return { start: false, reason: 'disabled' }
  if (env.production) return { start: false, reason: 'production', missing: [] }
  const missing: string[] = []
  const url = URL.canParse(cfg.mqttUrl) ? new URL(cfg.mqttUrl) : null
  if (!url || url.protocol !== 'mqtts:' || !url.hostname || url.username || url.password) missing.push('NUXT_TOWER_EDGE_MQTT_URL (mqtts://host:port)')
  if (!cfg.caFile) missing.push('NUXT_TOWER_EDGE_CA_FILE')
  if (!cfg.certFile) missing.push('NUXT_TOWER_EDGE_CERT_FILE')
  if (!cfg.keyFile) missing.push('NUXT_TOWER_EDGE_KEY_FILE')
  if (!cfg.evidenceDir) missing.push('NUXT_TOWER_EDGE_EVIDENCE_DIR')
  if (cfg.uploadToken.length < MIN_UPLOAD_TOKEN_LENGTH) missing.push(`NUXT_TOWER_EDGE_UPLOAD_TOKEN (min. ${MIN_UPLOAD_TOKEN_LENGTH} characters)`)
  return missing.length ? { start: false, reason: 'missing_settings', missing } : { start: true }
}

/**
 * Live video of the sim mode needs the relay URL (http://host:port, no credential, no path) and the hook secret.
 * Pure. Without them, the ingestion runs and a live session answers 503.
 */
export function relayConfigured(cfg: EdgeConfig): boolean {
  const url = URL.canParse(cfg.relayWhepUrl) ? new URL(cfg.relayWhepUrl) : null
  return !!url && (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname && !url.username && !url.password
    && (url.pathname === '/' || url.pathname === '') && !url.search && !url.hash
    && cfg.relayHookSecret.length >= MIN_RELAY_SECRET_LENGTH
}

/** The environment of this process. */
export function edgeEnvironment(): EdgeEnvironment {
  return { production: process.env.NODE_ENV === 'production' }
}

/** True when the sim mode is on and complete. The upload endpoint answers 404 otherwise. */
export function edgeModeActive(): boolean {
  return edgeStartDecision(edgeConfig(), edgeEnvironment()).start
}
