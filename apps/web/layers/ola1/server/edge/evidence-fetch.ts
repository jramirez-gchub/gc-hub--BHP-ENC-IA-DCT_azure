// Evidence on demand (ADR 0020, contract v0.2 `evidence.fetch`). A finding of the history has no file in the cloud:
// when a user opens its image or clip, the app sends the signed command `evidence.fetch` to the edge of the point.
// The response carries the size, the SHA-256, the frame and the boxes of the file; it plays the role of the manifest
// of the upload endpoint (PUT /api/edge/v1/evidence/:findingId/:kind), which stores the file only when it matches.
//
// HTTP behaviour for the browser (04_contrato_api.md §8.6):
// Expiry and wait times use the wall clock (Date.now), not the clock of the data.
// - One fetch per finding and kind at a time (single flight): concurrent requests wait for the same command.
// - A request waits at most `EVIDENCE_WAIT_MS` for the file. Then it answers `pending` (202, Retry-After 2 s).
// - No link to the point: `unavailable` (409, with a reason for the UI). No link of the cloud to the broker or no
//   signing key: `unavailable` (503).
// - The edge answers `not_found` (404) or `gone` (410): remembered 10 min, no new command meanwhile.
// - At most `FETCHES_PER_MINUTE` new commands per user and minute (429, Retry-After).
import { evidenceFetchResponseSchema } from '@gchub/edge-contract'
import type { EvidenceFetchResponse } from '@gchub/edge-contract'
import type { EvidenceState, EvidenceViewKind } from '../../shared/ola1'
import { pointStatus } from '../store/status'
import type { Ola1Store, StoredFinding } from '../store/store'
import { edgeCloud } from './cloud'
import type { CommandIssuer } from './commands'
import { edgeModeActive } from './config'
import type { EvidenceKind } from './live'
import { edgeLog, MAX_THUMBNAIL_BYTES, registerFetchedEvidence, storedEvidenceFile } from './live'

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
/** The edge renders at most 2 files at once (8 waiting) and answers `busy` over that: ask again soon. */
const BUSY_MS = 2000
export const FETCHES_PER_MINUTE = 30
/** A live finding uploads its own evidence: the app waits this long before it asks with a command. */
const OWN_UPLOAD_GRACE_MS = 120_000
const MAX_FLIGHTS = 5000
const MAX_RATE_USERS = 1000

export const EVIDENCE_REASONS = {
  pending: 'Evidencia en camino…',
  pointOffline: 'El punto no tiene enlace: la evidencia no está disponible ahora.',
  noCloudLink: 'Sin conexión con el borde: la evidencia no está disponible ahora.',
  failed: 'El borde no entregó la evidencia. Intenta de nuevo en unos segundos.',
  notFound: 'El borde no tiene la evidencia de este hallazgo.',
  gone: 'La retención de la evidencia venció en el borde.',
  rateLimited: 'Pediste mucha evidencia en poco tiempo. Espera un momento.',
} as const

export type EnsureState = EvidenceState | 'rate_limited'
export interface EnsureResult {
  state: EnsureState
  reason: string | null
  /** HTTP status of the answer: 200, 202, 404, 409, 410, 429 or 503. */
  status: 200 | 202 | 404 | 409 | 410 | 429 | 503
  retryAfterSeconds: number | null
  /** True when this request sent a new command (the handler writes an audit entry). */
  requested: boolean
}

type Flight
  = | { state: 'fetching', promise: Promise<void> }
    | { state: 'awaiting_upload', untilMs: number }
    | { state: 'not_found' | 'gone' | 'failed' | 'busy', untilMs: number, reason: string }

const flights = new Map<string, Flight>()
const waiters = new Map<string, Set<() => void>>()
const rate = new Map<string, number[]>()

const keyOf = (findingId: string, kind: EvidenceKind) => `${findingId}:${kind}`
export const edgeKindOf = (kind: EvidenceViewKind): EvidenceKind => (kind === 'clip' ? 'clip' : 'thumbnail')

/** Tests: forget every fetch, waiter and rate counter. */
export function resetEvidenceFetches(): void {
  flights.clear()
  for (const set of waiters.values()) for (const wake of set) wake()
  waiters.clear()
  rate.clear()
}

/** Commands in flight or remembered (tests). */
export function evidenceFlightCount(): number {
  return flights.size
}

/** The upload endpoint calls it after a verified file: every request that waits for it answers now. */
export function notifyEvidenceStored(findingId: string, kind: EvidenceKind): void {
  const key = keyOf(findingId, kind)
  flights.delete(key)
  const set = waiters.get(key)
  waiters.delete(key)
  for (const wake of set ?? []) wake()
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

function takeRate(sub: string, nowMs: number): boolean {
  const recent = (rate.get(sub) ?? []).filter(t => t > nowMs - 60_000)
  if (recent.length >= FETCHES_PER_MINUTE) {
    rate.set(sub, recent)
    return false
  }
  if (!rate.has(sub) && rate.size >= MAX_RATE_USERS) {
    for (const [user, times] of rate) if (!times.some(t => t > nowMs - 60_000)) rate.delete(user)
    if (rate.size >= MAX_RATE_USERS) return false
  }
  recent.push(nowMs)
  rate.set(sub, recent)
  return true
}

function prune(nowMs: number): void {
  if (flights.size < MAX_FLIGHTS) return
  for (const [key, flight] of flights) if (flight.state !== 'fetching' && flight.untilMs < nowMs) flights.delete(key)
}

const ready = (): EnsureResult => ({ state: 'ready', reason: null, status: 200, retryAfterSeconds: null, requested: false })
const pending = (requested = false): EnsureResult => ({ state: 'pending', reason: EVIDENCE_REASONS.pending, status: 202, retryAfterSeconds: EVIDENCE_RETRY_AFTER_SECONDS, requested })

function remembered(flight: Flight & { untilMs: number }, requested: boolean): EnsureResult {
  if (flight.state === 'not_found') return { state: 'not_found', reason: EVIDENCE_REASONS.notFound, status: 404, retryAfterSeconds: null, requested }
  if (flight.state === 'gone') return { state: 'gone', reason: EVIDENCE_REASONS.gone, status: 410, retryAfterSeconds: null, requested }
  // The edge is busy: the file is still coming, the browser asks again after Retry-After.
  if (flight.state === 'busy') return { state: 'pending', reason: EVIDENCE_REASONS.pending, status: 202, retryAfterSeconds: EVIDENCE_RETRY_AFTER_SECONDS, requested }
  if (flight.state === 'failed') return { state: 'unavailable', reason: (flight as { reason: string }).reason, status: 409, retryAfterSeconds: Math.max(1, Math.ceil((flight.untilMs - Date.now()) / 1000)), requested }
  return pending(requested)
}

/** Response result of the command, checked against the request (kind, sizes). */
function checkResult(result: unknown, kind: EvidenceKind): NonNullable<EvidenceFetchResponse['result']> | null {
  const shape = evidenceFetchResponseSchema.safeParse({ requestId: '00000000-0000-4000-8000-000000000000', status: 'ok', errorCode: null, completedAt: new Date(0).toISOString(), result })
  if (!shape.success || !shape.data.result) return null
  const r = shape.data.result
  if (r.kind !== kind || (kind === 'thumbnail' && r.bytes > MAX_THUMBNAIL_BYTES)) return null
  return r
}

async function runFetch(ds: Ola1Store, finding: StoredFinding, kind: EvidenceKind, issuer: CommandIssuer): Promise<void> {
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
    registerFetchedEvidence(ds, finding, kind, { sha256: result.sha256, bytes: result.bytes, ...(result.durationMs ? { durationMs: result.durationMs } : {}) }, result.boxes, result.frame)
    // The upload may have arrived while the response was on its way.
    if (storedEvidenceFile(ds, finding.id, kind)) flights.delete(key)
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

/**
 * Makes sure the file of a finding is in the cloud, or on its way. Waits at most `waitMs` for it. Never throws for an
 * edge problem: the result carries the state, the HTTP status and a Spanish reason for the UI.
 */
export async function ensureEvidence(ds: Ola1Store, finding: StoredFinding, viewKind: EvidenceViewKind, issuer: CommandIssuer, waitMs = EVIDENCE_WAIT_MS): Promise<EnsureResult> {
  const kind = edgeKindOf(viewKind)
  const key = keyOf(finding.id, kind)
  if (storedEvidenceFile(ds, finding.id, kind)) return ready()
  const now = Date.now()
  prune(now)
  const flight = flights.get(key)
  if (flight && flight.state !== 'fetching' && flight.untilMs <= now) flights.delete(key)
  const current = flights.get(key)

  // A live finding uploads the files it announced by itself: wait for that upload first.
  const evidence = ds.evidence.get(finding.id)
  const ownUpload = finding.live && evidence?.announced.has(kind) && now - finding.live.receivedMs < OWN_UPLOAD_GRACE_MS
  if (current?.state === 'fetching' || current?.state === 'awaiting_upload' || (ownUpload && !current)) {
    if (current?.state === 'fetching') await Promise.race([current.promise, waitStored(key, waitMs)])
    const left = Math.max(0, waitMs - (Date.now() - now))
    if (!storedEvidenceFile(ds, finding.id, kind) && left > 0 && flights.get(key)?.state !== 'failed') await waitStored(key, left)
    if (storedEvidenceFile(ds, finding.id, kind)) return ready()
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
  if (!takeRate(issuer.sub, now)) return { state: 'rate_limited', reason: EVIDENCE_REASONS.rateLimited, status: 429, retryAfterSeconds: 10, requested: false }

  const promise = runFetch(ds, finding, kind, issuer).catch(() => {
    flights.set(key, { state: 'failed', untilMs: Date.now() + FAILED_MS, reason: EVIDENCE_REASONS.failed })
  })
  flights.set(key, { state: 'fetching', promise })
  edgeLog('edge_evidence_fetch_sent', { pointId: finding.pointId, findingId: finding.id, kind, sub: issuer.sub })
  await Promise.race([promise, waitStored(key, waitMs)])
  const left = Math.max(0, waitMs - (Date.now() - now))
  if (!storedEvidenceFile(ds, finding.id, kind) && flights.get(key)?.state === 'awaiting_upload' && left > 0) await waitStored(key, left)
  if (storedEvidenceFile(ds, finding.id, kind)) return { ...ready(), requested: true }
  const after = flights.get(key)
  return after && after.state !== 'fetching' && after.state !== 'awaiting_upload' ? remembered(after, true) : pending(true)
}
