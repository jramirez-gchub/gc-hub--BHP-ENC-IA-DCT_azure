// Evidence on demand (ADR 0020, contract v0.2 `evidence.fetch`). A finding of the history has no file in the cloud:
// when a user opens its image or clip, the app sends the signed command `evidence.fetch` to the edge of the point.
// The response carries the size, the SHA-256, the frame and the boxes of the file; it plays the role of the manifest
// of the upload endpoint (PUT /api/edge/v1/evidence/:findingId/:kind), which stores the file only when it matches.
// The boxes reach the finding with the verified file (`markStored`), never with the response alone.
//
// HTTP behaviour for the browser (04_contrato_api.md §8.6):
// Expiry and wait times use the wall clock (Date.now), not the clock of the data.
// - One fetch per finding and kind at a time (single flight): concurrent requests wait for the same command.
// - A request waits at most `EVIDENCE_WAIT_MS` for the file. Then it answers `pending` (202, Retry-After 2 s).
// - No link to the point: `unavailable` (409, with a reason for the UI). No link of the cloud to the broker or no
//   signing key: `unavailable` (503).
// - The edge answers `not_found` (404) or `gone` (410): remembered 10 min, no new command meanwhile.
// - The upload of the file is refused (hash or size differs from the manifest, too large, no space): `unavailable`
//   (409, with a reason) for `REJECTED_MS`. The upload of a live finding counts too: the app stops waiting for it.
//   The next request after that time sends a new command (retry path).
// - An `ok` response without an upload within `UPLOAD_WAIT_MS`: `unavailable` (409) for `FAILED_MS`, then a new
//   command. A file is never `pending` for longer than one of these waits.
// - At most `FETCHES_PER_MINUTE` new commands per user and minute, and `FETCHES_PER_DAY` per user and UTC day
//   (429, Retry-After).
// - The store is resolved at every step (`towerStore()`): after a seed reload, a command in flight never writes into the
//   old store, and the swap forgets every flight of the old store.
import { evidenceFetchResponseSchema } from '@gchub/edge-contract'
import type { EvidenceFetchResponse } from '@gchub/edge-contract'
import type { EvidenceReasonCode, EvidenceState, EvidenceViewKind } from '../../shared/tower'
import { enqueueIngest } from '../persistence/journal'
import { pointStatus } from '../store/status'
import type { StoredFinding } from '../store/store'
import { towerStore, onTowerStoreSwapped } from '../store/store'
import { edgeCloud } from './cloud'
import type { CommandIssuer } from './commands'
import { edgeConfig, edgeModeActive } from './config'
import type { EvidenceKind } from './live'
import { onFetchedEvidenceEvicted, pruneEvidenceFiles, touchEvidenceFile } from './evidence'
import { edgeLog, evidenceFilesInUse, MAX_THUMBNAIL_BYTES, registerFetchedEvidence, storedEvidenceFile } from './live'

/** Longest wait of one request for the file. The browser asks again after `EVIDENCE_RETRY_AFTER_SECONDS`. */
export const EVIDENCE_WAIT_MS = 3000
export const EVIDENCE_RETRY_AFTER_SECONDS = 2
/** The edge answers the command within this time (a clip takes 1 to 2 s to render). */
export const EVIDENCE_COMMAND_TIMEOUT_MS = 10_000
/** After an `ok` response, the app waits this long for the upload before it sends a new command. */
export const UPLOAD_WAIT_MS = 120_000
/** `not_found` and `gone` are remembered this long. */
const NEGATIVE_MS = 10 * 60_000
/** A failed command (timeout, refused) blocks a new one for this long. */
const FAILED_MS = 5000
/** A refused upload (the file did not pass the check of the cloud) blocks a new command for this long. */
export const REJECTED_MS = 30_000
/** The edge renders at most 2 files at once (8 waiting) and answers `busy` over that: ask again soon. */
const BUSY_MS = 2000
export const FETCHES_PER_MINUTE = 30
/** New commands per user and UTC day. Each command renders a file on the edge and stores it in the cloud. */
export const FETCHES_PER_DAY = 400
/** A live finding uploads its own evidence: the app waits this long before it asks with a command. */
const OWN_UPLOAD_GRACE_MS = 120_000
const MAX_FLIGHTS = 5000
const MAX_RATE_USERS = 1000

export const EVIDENCE_REASONS = {
  pending: 'Evidencia en camino…',
  pointOffline: 'El punto no tiene enlace: la evidencia no está disponible ahora.',
  noCloudLink: 'Sin conexión con el borde: la evidencia no está disponible ahora.',
  failed: 'El borde no entregó la evidencia. Intenta de nuevo en unos segundos.',
  rejected: 'El archivo de evidencia no pasó la verificación de integridad y se descartó. Intenta de nuevo en un momento.',
  noSpace: 'La plataforma no tiene espacio para guardar la evidencia ahora. Intenta más tarde.',
  notFound: 'El borde no tiene la evidencia de este hallazgo.',
  gone: 'La retención de la evidencia venció en el borde.',
  rateLimited: 'Pediste mucha evidencia en poco tiempo. Espera un momento.',
  dailyLimit: 'Llegaste al máximo diario de evidencia pedida al borde. Intenta mañana o usa la evidencia ya disponible.',
} as const

/** Stable code of each reason, for the UI (the texts above may change). */
const REASON_CODES: Record<keyof typeof EVIDENCE_REASONS, EvidenceReasonCode> = {
  pending: 'pending',
  pointOffline: 'point_offline',
  noCloudLink: 'no_cloud_link',
  failed: 'edge_failed',
  rejected: 'rejected',
  noSpace: 'no_space',
  notFound: 'not_found',
  gone: 'gone',
  rateLimited: 'rate_limited',
  dailyLimit: 'daily_limit',
}

/** Code of a reason of `EVIDENCE_REASONS`, or null for no reason. */
export function evidenceReasonCode(reason: string | null): EvidenceReasonCode | null {
  const key = (Object.keys(EVIDENCE_REASONS) as (keyof typeof EVIDENCE_REASONS)[]).find(k => EVIDENCE_REASONS[k] === reason)
  return key ? REASON_CODES[key] : null
}

export type EnsureState = EvidenceState | 'rate_limited'
export interface EnsureResult {
  state: EnsureState
  reason: string | null
  /** HTTP status of the answer: 200, 202, 404, 409, 410, 429 or 503. */
  status: 200 | 202 | 404 | 409 | 410 | 429 | 503
  retryAfterSeconds: number | null
  /** True when this request sent a new command (its audit entry committed before, `beforeRequest`). */
  requested: boolean
  /** Verified file when `ready`, else null. Read from the store of now (after a reload too). */
  file: string | null
  /** The finding in the store of now (its boxes are those of its stored file). Null after a reload without it. */
  finding: StoredFinding | null
}

type Flight
  = | { state: 'fetching', promise: Promise<void> }
    | { state: 'awaiting_upload', untilMs: number }
    | { state: 'not_found' | 'gone' | 'failed' | 'busy', untilMs: number, reason: string }

const flights = new Map<string, Flight>()
/** Live findings whose own upload was refused: the app does not wait for that upload again. */
const ownUploadRefused = new Set<string>()
const waiters = new Map<string, Set<() => void>>()
const rate = new Map<string, number[]>()
/** New commands per user in the current UTC day. */
const daily = new Map<string, { day: number, count: number }>()

const keyOf = (findingId: string, kind: EvidenceKind) => `${findingId}:${kind}`
export const edgeKindOf = (kind: EvidenceViewKind): EvidenceKind => (kind === 'clip' ? 'clip' : 'thumbnail')

/** Forgets every fetch and wakes every waiter. The rate counters stay (a reload does not reset a user budget). */
function forgetFlights(): void {
  flights.clear()
  ownUploadRefused.clear()
  for (const set of [...waiters.values()]) for (const wake of [...set]) wake()
  waiters.clear()
}
// A seed reload swaps the store: the expectations of the old store are gone, so its flights are too. The evidence files
// of the old store leave the folder and the quota (no finding of the new store uses them).
onTowerStoreSwapped(() => {
  forgetFlights()
  if (!edgeModeActive()) return
  const since = Date.now()
  // With a database, a file that a row references stays (a finding older than the load window, DAT-05).
  void evidenceFilesInUse(towerStore())
    .then(inUse => pruneEvidenceFiles(edgeConfig().evidenceDir, inUse, since))
    .then(result => edgeLog('edge_evidence_pruned', { files: result.removed, bytes: result.bytes }))
    .catch(() => undefined)
})

// A fetched file left the folder (budget of fetched files): the store forgets it, and the next view fetches it again.
// The store change runs in the ingest chain (a durable write of edge data, persistence/journal.ts).
onFetchedEvidenceEvicted((findingId, kind, file) => {
  void enqueueIngest(async () => towerStore(), ds => ds.forgetStoredEvidence(findingId, kind, file)).catch(() => undefined)
  flights.delete(keyOf(findingId, kind))
})

/** Tests: forget every fetch, waiter and rate counter. */
export function resetEvidenceFetches(): void {
  forgetFlights()
  rate.clear()
  daily.clear()
}

/** Commands in flight or remembered (tests). */
export function evidenceFlightCount(): number {
  return flights.size
}

function wakeWaiters(key: string): void {
  const set = waiters.get(key)
  waiters.delete(key)
  for (const wake of set ?? []) wake()
}

/** The upload endpoint calls it after a verified file: every request that waits for it answers now. */
export function notifyEvidenceStored(findingId: string, kind: EvidenceKind): void {
  const key = keyOf(findingId, kind)
  flights.delete(key)
  ownUploadRefused.delete(key)
  wakeWaiters(key)
}

/**
 * The upload endpoint calls it when it refuses a file of an expected upload: `integrity` (hash or size differs from
 * the manifest, or the file is too large) or `no_space` (quota of the evidence folder). The file is not `pending`
 * anymore: every waiting request answers `unavailable` (409) with the reason, and a new command can go after
 * `REJECTED_MS`. A refused upload of a live finding ends the wait for its own upload.
 */
export function notifyEvidenceRejected(findingId: string, kind: EvidenceKind, cause: 'integrity' | 'no_space'): void {
  const key = keyOf(findingId, kind)
  if (flights.size >= MAX_FLIGHTS) prune(Date.now())
  flights.set(key, { state: 'failed', untilMs: Date.now() + REJECTED_MS, reason: cause === 'no_space' ? EVIDENCE_REASONS.noSpace : EVIDENCE_REASONS.rejected })
  if (ownUploadRefused.size < MAX_FLIGHTS) ownUploadRefused.add(key)
  wakeWaiters(key)
}

function waitStored(key: string, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const set = waiters.get(key) ?? new Set()
    const done = () => {
      clearTimeout(timer)
      set.delete(done)
      if (!set.size) waiters.delete(key)
      resolve()
    }
    const timer = setTimeout(done, ms)
    timer.unref?.()
    set.add(done)
    waiters.set(key, set)
  })
}

const DAY_MS = 86_400_000

/** Takes one new command from the budget of the user: `minute` or `day` when a limit is reached. Exported for tests. */
export function takeFetchBudget(sub: string, nowMs: number): 'ok' | 'minute' | 'day' {
  const day = Math.floor(nowMs / DAY_MS)
  const today = daily.get(sub)
  if (today && today.day === day && today.count >= FETCHES_PER_DAY) return 'day'
  const recent = (rate.get(sub) ?? []).filter(t => t > nowMs - 60_000)
  if (recent.length >= FETCHES_PER_MINUTE) {
    rate.set(sub, recent)
    return 'minute'
  }
  if (!rate.has(sub) && rate.size >= MAX_RATE_USERS) {
    for (const [user, times] of rate) if (!times.some(t => t > nowMs - 60_000)) rate.delete(user)
    if (rate.size >= MAX_RATE_USERS) return 'minute'
  }
  if (!daily.has(sub) && daily.size >= MAX_RATE_USERS) {
    for (const [user, entry] of daily) if (entry.day !== day) daily.delete(user)
    if (daily.size >= MAX_RATE_USERS) return 'day'
  }
  recent.push(nowMs)
  rate.set(sub, recent)
  daily.set(sub, { day, count: today && today.day === day ? today.count + 1 : 1 })
  return 'ok'
}

function prune(nowMs: number): void {
  if (flights.size < MAX_FLIGHTS) return
  for (const [key, flight] of flights) if (flight.state !== 'fetching' && flight.untilMs < nowMs) flights.delete(key)
}

type Answer = Omit<EnsureResult, 'file' | 'finding'>
const ready = (): Answer => ({ state: 'ready', reason: null, status: 200, retryAfterSeconds: null, requested: false })
const pending = (requested = false): Answer => ({ state: 'pending', reason: EVIDENCE_REASONS.pending, status: 202, retryAfterSeconds: EVIDENCE_RETRY_AFTER_SECONDS, requested })

function remembered(flight: Flight & { untilMs: number }, requested: boolean): Answer {
  if (flight.state === 'not_found') return { state: 'not_found', reason: EVIDENCE_REASONS.notFound, status: 404, retryAfterSeconds: null, requested }
  if (flight.state === 'gone') return { state: 'gone', reason: EVIDENCE_REASONS.gone, status: 410, retryAfterSeconds: null, requested }
  // The edge is busy: the file is still coming, the browser asks again after Retry-After.
  if (flight.state === 'busy') return { state: 'pending', reason: EVIDENCE_REASONS.pending, status: 202, retryAfterSeconds: EVIDENCE_RETRY_AFTER_SECONDS, requested }
  if (flight.state === 'failed') return { state: 'unavailable', reason: (flight as { reason: string }).reason, status: 409, retryAfterSeconds: Math.max(1, Math.ceil((flight.untilMs - Date.now()) / 1000)), requested }
  return pending(requested)
}

/** The answer with the file and the finding of the store of now. A file that a reload or an eviction removed is not ready. */
function complete(answer: Answer, findingId: string, kind: EvidenceKind): EnsureResult {
  const ds = towerStore()
  const file = storedEvidenceFile(ds, findingId, kind)
  const finding = ds.findingsById.get(findingId) ?? null
  if (answer.state === 'ready' && !file) return { ...pending(answer.requested), file: null, finding }
  if (answer.state === 'ready' && file) touchEvidenceFile(file)
  return { ...answer, file: answer.state === 'ready' ? file : null, finding }
}

/** Response result of the command, checked against the request (kind, sizes). */
function checkResult(result: unknown, kind: EvidenceKind): NonNullable<EvidenceFetchResponse['result']> | null {
  const shape = evidenceFetchResponseSchema.safeParse({ requestId: '00000000-0000-4000-8000-000000000000', status: 'ok', errorCode: null, completedAt: new Date(0).toISOString(), result })
  if (!shape.success || !shape.data.result) return null
  const r = shape.data.result
  if (r.kind !== kind || (kind === 'thumbnail' && r.bytes > MAX_THUMBNAIL_BYTES)) return null
  return r
}

async function runFetch(finding: StoredFinding, kind: EvidenceKind, issuer: CommandIssuer): Promise<void> {
  const key = keyOf(finding.id, kind)
  const cloud = edgeCloud()
  const outcome = cloud
    ? await cloud.commander.send(finding.pointId, 'evidence.fetch', { findingId: finding.id, kind }, issuer, null, EVIDENCE_COMMAND_TIMEOUT_MS)
    : { ok: false as const, requestId: null, kind: 'unavailable' as const }
  const now = Date.now()
  if (outcome.ok) {
    const result = checkResult(outcome.result, kind)
    if (!result) {
      edgeLog('edge_evidence_fetch_invalid', { pointId: finding.pointId, findingId: finding.id, kind })
      flights.set(key, { state: 'failed', untilMs: now + FAILED_MS, reason: EVIDENCE_REASONS.failed })
      return
    }
    // The store of now: a seed reload during the command must not write into the old store. The expected file is a
    // durable write of edge data: it runs in the ingest chain, which commits it.
    const registered = await enqueueIngest(async () => towerStore(), (ds) => {
      const canonical = ds.findingsById.get(finding.id)
      if (!canonical || canonical.pointId !== finding.pointId) return false
      registerFetchedEvidence(ds, canonical, kind, { sha256: result.sha256, bytes: result.bytes, ...(result.durationMs ? { durationMs: result.durationMs } : {}) }, result.boxes, result.frame)
      return true
    })
    if (!registered) {
      flights.delete(key)
      return
    }
    // The upload may have arrived while the response was on its way.
    if (storedEvidenceFile(towerStore(), finding.id, kind)) flights.delete(key)
    else flights.set(key, { state: 'awaiting_upload', untilMs: now + UPLOAD_WAIT_MS })
    return
  }
  const code = 'errorCode' in outcome ? outcome.errorCode : null
  if (code === 'busy') {
    flights.set(key, { state: 'busy', untilMs: now + BUSY_MS, reason: EVIDENCE_REASONS.pending })
    return
  }
  if (code === 'not_found' || code === 'gone') {
    flights.set(key, { state: code, untilMs: now + NEGATIVE_MS, reason: code === 'gone' ? EVIDENCE_REASONS.gone : EVIDENCE_REASONS.notFound })
    return
  }
  flights.set(key, { state: 'failed', untilMs: now + FAILED_MS, reason: outcome.kind === 'unavailable' ? EVIDENCE_REASONS.noCloudLink : EVIDENCE_REASONS.failed })
}

export interface EnsureOptions {
  /** Longest wait for the file. */
  waitMs?: number
  /**
   * Runs right before a NEW command leaves (the audit entry `evidence_request`, SEG-04). The command leaves only after it
   * resolved. When it rejects, nothing is sent, the request is forgotten and `ensureEvidence` rejects with its error.
   */
  beforeRequest?: () => Promise<unknown>
}

/**
 * Makes sure the file of a finding is in the cloud, or on its way. Waits at most `waitMs` for it. Never throws for an
 * edge problem: the result carries the state, the HTTP status and a Spanish reason for the UI. The store is read at
 * every step (`towerStore()`), so a seed reload during the wait never leaves the request on the old store.
 */
export async function ensureEvidence(finding: StoredFinding, viewKind: EvidenceViewKind, issuer: CommandIssuer, options: EnsureOptions = {}): Promise<EnsureResult> {
  const kind = edgeKindOf(viewKind)
  return complete(await ensureAnswer(finding, kind, issuer, options.waitMs ?? EVIDENCE_WAIT_MS, options.beforeRequest), finding.id, kind)
}

async function ensureAnswer(finding: StoredFinding, kind: EvidenceKind, issuer: CommandIssuer, waitMs: number, beforeRequest?: () => Promise<unknown>): Promise<Answer> {
  const key = keyOf(finding.id, kind)
  const stored = () => storedEvidenceFile(towerStore(), finding.id, kind) !== null
  if (stored()) return ready()
  const now = Date.now()
  prune(now)
  const flight = flights.get(key)
  if (flight && flight.state !== 'fetching' && flight.untilMs <= now) {
    // An `ok` response whose upload never came: answer once that the edge did not deliver, then retry.
    if (flight.state === 'awaiting_upload') {
      flights.set(key, { state: 'failed', untilMs: now + FAILED_MS, reason: EVIDENCE_REASONS.failed })
      edgeLog('edge_evidence_upload_missing', { pointId: finding.pointId, findingId: finding.id, kind })
    }
    else flights.delete(key)
  }
  const current = flights.get(key)

  // A live finding uploads the files it announced by itself: wait for that upload first (not after a refused upload).
  const ds = towerStore()
  const evidence = ds.evidence.get(finding.id)
  const ownUpload = finding.live && evidence?.announced.has(kind) && now - finding.live.receivedMs < OWN_UPLOAD_GRACE_MS && !ownUploadRefused.has(key)
  if (current?.state === 'fetching' || current?.state === 'awaiting_upload' || (ownUpload && !current)) {
    if (current?.state === 'fetching') await Promise.race([current.promise, waitStored(key, waitMs)])
    const left = Math.max(0, waitMs - (Date.now() - now))
    if (!stored() && left > 0 && flights.get(key)?.state !== 'failed') await waitStored(key, left)
    if (stored()) return ready()
    const after = flights.get(key)
    return after && after.state !== 'fetching' && after.state !== 'awaiting_upload' ? remembered(after, false) : pending()
  }
  if (current) return remembered(current, false)

  // A new command: the cloud needs its link to the broker, and the point its link to the cloud.
  if (!edgeModeActive() || !edgeCloud()?.connected()) return { state: 'unavailable', reason: EVIDENCE_REASONS.noCloudLink, status: 503, retryAfterSeconds: null, requested: false }
  const presence = ds.presence.get(finding.pointId)
  if (!presence?.live || pointStatus(ds, finding.pointId, now).status === 'offline') {
    return { state: 'unavailable', reason: EVIDENCE_REASONS.pointOffline, status: 409, retryAfterSeconds: null, requested: false }
  }
  const budget = takeFetchBudget(issuer.sub, now)
  if (budget === 'minute') return { state: 'rate_limited', reason: EVIDENCE_REASONS.rateLimited, status: 429, retryAfterSeconds: 10, requested: false }
  if (budget === 'day') {
    edgeLog('edge_evidence_fetch_daily_limit', { sub: issuer.sub })
    return { state: 'rate_limited', reason: EVIDENCE_REASONS.dailyLimit, status: 429, retryAfterSeconds: Math.ceil((DAY_MS - (now % DAY_MS)) / 1000), requested: false }
  }

  // The flight is set at once (no await before it): a second viewer waits for this command instead of sending another
  // one. The command leaves only after `beforeRequest` resolved.
  const recorded = Promise.resolve().then(() => beforeRequest?.())
  const promise = recorded.then(
    () => {
      edgeLog('edge_evidence_fetch_sent', { pointId: finding.pointId, findingId: finding.id, kind, sub: issuer.sub })
      return runFetch(finding, kind, issuer).catch(() => {
        flights.set(key, { state: 'failed', untilMs: Date.now() + FAILED_MS, reason: EVIDENCE_REASONS.failed })
      })
    },
    () => {
      // Nothing was sent: forget the request, so the next view asks again.
      if (flights.get(key) === sent) flights.delete(key)
    },
  )
  const sent: Flight = { state: 'fetching', promise }
  flights.set(key, sent)
  await recorded
  await Promise.race([promise, waitStored(key, waitMs)])
  const left = Math.max(0, waitMs - (Date.now() - now))
  if (!stored() && flights.get(key)?.state === 'awaiting_upload' && left > 0) await waitStored(key, left)
  if (stored()) return { ...ready(), requested: true }
  const after = flights.get(key)
  return after && after.state !== 'fetching' && after.state !== 'awaiting_upload' ? remembered(after, true) : pending(true)
}
