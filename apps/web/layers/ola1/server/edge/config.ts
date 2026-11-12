// Configuration of the data mode `sim`: mock data plus live data of a simulated edge (MQTT 5, mTLS).
// This folder is not scanned by Nitro: nothing here becomes an auto-import of the handlers.
// Never log a value of this configuration: only the names of the missing settings.

export interface EdgeConfig {
  enabled: boolean
  allowInProduction: boolean
  mqttUrl: string
  caFile: string
  certFile: string
  keyFile: string
  cmdSigningKeyFile: string
  evidenceDir: string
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
/** The relay hook credential has the same minimum length as the upload token. */
export const MIN_RELAY_SECRET_LENGTH = 32

interface RawConfig { ola1?: { mock?: unknown, edge?: Partial<Record<keyof EdgeConfig, unknown>> } }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
// Nuxt parses "true" from the environment as a boolean. A string "true" counts too.
const flag = (value: unknown) => value === true || value === 'true'

/** Typed copy of `runtimeConfig.ola1.edge`, with defaults. */
export function edgeConfig(): EdgeConfig {
  const raw = (useRuntimeConfig() as RawConfig).ola1?.edge ?? {}
  const heartbeat = Number(raw.heartbeatSeconds)
  const live = Number(raw.liveSessionSeconds)
  const snapshots = Number(raw.snapshotSeconds)
  return {
    enabled: flag(raw.enabled),
    allowInProduction: flag(raw.allowInProduction),
    mqttUrl: text(raw.mqttUrl),
    caFile: text(raw.caFile),
    certFile: text(raw.certFile),
    keyFile: text(raw.keyFile),
    cmdSigningKeyFile: text(raw.cmdSigningKeyFile),
    evidenceDir: text(raw.evidenceDir),
    uploadToken: text(raw.uploadToken),
    heartbeatSeconds: Number.isInteger(heartbeat) && heartbeat >= 5 && heartbeat <= 3600 ? heartbeat : 30,
    relayWhepUrl: text(raw.relayWhepUrl),
    relayHookSecret: text(raw.relayHookSecret),
    liveSessionSeconds: Number.isInteger(live) && live >= 20 && live <= 300 ? live : 300,
    snapshotSeconds: Number.isInteger(snapshots) && (snapshots === 0 || (snapshots >= 10 && snapshots <= 3600)) ? snapshots : 30,
  }
}

function mockOn(): boolean {
  return flag((useRuntimeConfig() as RawConfig).ola1?.mock)
}

export interface EdgeEnvironment { mock: boolean, production: boolean }

export type EdgeStartDecision
  = | { start: false, reason: 'disabled' }
    | { start: false, reason: 'production' | 'needs_mock' | 'missing_settings', missing: string[] }
    | { start: true }

/**
 * Decides if the ingestion may start. Pure: the plugin, the upload endpoint and the tests use it.
 * The production rule follows the mock guard (ADR 0011): a second, explicit flag is required.
 */
export function edgeStartDecision(cfg: EdgeConfig, env: EdgeEnvironment): EdgeStartDecision {
  if (!cfg.enabled) return { start: false, reason: 'disabled' }
  if (env.production && !cfg.allowInProduction) return { start: false, reason: 'production', missing: [] }
  // The sim mode adds live data to the mock dataset. Without the dataset there is nothing to update.
  if (!env.mock) return { start: false, reason: 'needs_mock', missing: ['NUXT_OLA1_MOCK'] }
  const missing: string[] = []
  const url = URL.canParse(cfg.mqttUrl) ? new URL(cfg.mqttUrl) : null
  if (!url || url.protocol !== 'mqtts:' || !url.hostname || url.username || url.password) missing.push('NUXT_OLA1_EDGE_MQTT_URL (mqtts://host:port)')
  if (!cfg.caFile) missing.push('NUXT_OLA1_EDGE_CA_FILE')
  if (!cfg.certFile) missing.push('NUXT_OLA1_EDGE_CERT_FILE')
  if (!cfg.keyFile) missing.push('NUXT_OLA1_EDGE_KEY_FILE')
  if (!cfg.evidenceDir) missing.push('NUXT_OLA1_EDGE_EVIDENCE_DIR')
  if (cfg.uploadToken.length < MIN_UPLOAD_TOKEN_LENGTH) missing.push(`NUXT_OLA1_EDGE_UPLOAD_TOKEN (min. ${MIN_UPLOAD_TOKEN_LENGTH} characters)`)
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
  return { mock: mockOn(), production: process.env.NODE_ENV === 'production' }
}

/** True when the sim mode is on and complete. The upload endpoint answers 404 otherwise. */
export function edgeModeActive(): boolean {
  return edgeStartDecision(edgeConfig(), edgeEnvironment()).start
}
