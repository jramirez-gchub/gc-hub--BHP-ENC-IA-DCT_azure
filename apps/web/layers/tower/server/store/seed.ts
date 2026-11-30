// Import of the development seed (ADR 0020): one month of history that the simulator writes into a folder. It stands
// for what the development database holds after a month of operation (ADR 0025 imports it once). DEVELOPMENT ONLY:
// the guard refuses a seed folder in production (plugins/tower-guard.ts) and `seedStartDecision` refuses it again.
//
// Reading rules:
// - Wait for `manifest.json` with `complete: true` (the writer sets it last).
// - Only the file names of the contract (`seed.seedFiles`). Each file is opened with `O_NOFOLLOW` (a symbolic link is
//   refused) and checked with `fstat` on the open handle (only a regular file, under its byte limit). The checks and
//   the read use the same handle: a file swapped after the check is never read.
// - The reader counts the bytes while it reads: a file that grows past its limit after the check is refused. A line
//   is cut as soon as it passes its limit (`too_long`), without buffering the rest of it. A file with a line limit
//   (`maxLines`) stops at that count.
// - Every line is validated with the strict schema of its file (`seed.parseSeedLine`). An invalid line is skipped and
//   counted by reason. A line never reaches a log: only counts and file names.
// - Reading and applying yield to the event loop every `SLICE_MS`: a large bundle never blocks the requests.
// - Authorization never comes from the history: a seed audit line is only text (marked `source: 'seed'`). The only
//   seed source of a point scope is `scopes.ndjson`, checked against the inventory (see `pointScope()`).
// - The history does not pass through the live ingestion: a late message would distort the latency of KPI-15.
// - The store journals every durable change of the seed (persistence/port.ts). The loader drains the journal after each
//   file and every `SEED_DRAIN_RECORDS` records and hands it to `onChanges` (default: dropped). A later task commits it
//   to import the seed into the database.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { seed } from '@gchub/edge-contract'
import type { Inventory } from '@gchub/edge-contract'
import type { UserRef } from '../../shared/tower'
import { PUBLISH_DEADLINE_SECONDS } from '../../shared/tower'
import { shiftOf } from '../../shared/tower-compute'
import { chooseZone, normalizeBoxes, telemetrySample } from '../edge/map'
import type { TowerChange } from '../persistence/port'
import type { StoredFinding } from './store'
import { TowerStore } from './store'

type SeedFindingRecord = seed.SeedFinding
type SeedManifest = seed.SeedManifest

/** Longest synchronous slice of reading or applying before the loader yields to the event loop. */
export const SLICE_MS = 8
/** Size of one read of a seed file. */
const CHUNK_BYTES = 64 * 1024
/** The loader drains the journal of the store at least every this many records (and after each file). */
export const SEED_DRAIN_RECORDS = 10_000

/** Receives the journal of a seed load, in order (one call per drain). The default drops it. */
export type SeedChangesSink = (changes: TowerChange[]) => void | Promise<void>
const dropChanges: SeedChangesSink = () => undefined

/**
 * Stable id of a seed outage: a UUID-shaped SHA-256 of its line (point, start, end, cause, note). The same line of a
 * new import gets the same id. Not a secret and not a security use: only a key.
 */
export function seedOutageId(o: { pointId: string, start: string, end: string | null, cause: string, note: string }): string {
  const hex = createHash('sha256').update(JSON.stringify([o.pointId, o.start, o.end, o.cause, o.note])).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((Number.parseInt(hex.slice(16, 18), 16) & 0x3F) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20, 32)}`
}

/** Structured log line of the seed import. Never put a value of a record, a path or a token in `data`. */
export function seedLog(action: string, data: Record<string, string | number | boolean | null | undefined> = {}): void {
  console.info(JSON.stringify({ type: 'tower_seed', action, ...data, at: new Date().toISOString() }))
}

export function initialsOf(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase() ?? '').join('') || '?'
}

export function userOf(user: seed.SeedUser): UserRef {
  return { sub: user.sub, name: user.name, initials: user.initials ?? initialsOf(user.name) }
}

/** Yields to the event loop when the current synchronous slice is longer than `SLICE_MS`. */
/** Something that yields to the event loop now and then (`Pacer`; tests inject their own). */
export interface Yielder { tick: () => Promise<void> }

export class Pacer implements Yielder {
  #since = performance.now()
  async tick(): Promise<void> {
    if (performance.now() - this.#since < SLICE_MS) return
    await new Promise<void>(resolve => setImmediate(resolve))
    this.#since = performance.now()
  }
}

type OpenResult = { ok: true, handle: FileHandle, size: number } | { ok: false, reason: 'missing' | 'not_a_file' | 'too_large' }

/**
 * Opens a file of the bundle without following a symbolic link (`O_NOFOLLOW`; `O_NONBLOCK` so a FIFO cannot block the
 * open) and checks the open handle: a regular file under `maxBytes`. The caller reads from the same handle.
 */
async function openRegular(file: string, maxBytes: number): Promise<OpenResult> {
  let handle: FileHandle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return { ok: false, reason: code === 'ELOOP' || code === 'EMLINK' ? 'not_a_file' : 'missing' }
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      await handle.close()
      return { ok: false, reason: 'not_a_file' }
    }
    if (info.size > maxBytes) {
      await handle.close()
      return { ok: false, reason: 'too_large' }
    }
    return { ok: true, handle, size: info.size }
  }
  catch {
    await handle.close().catch(() => undefined)
    return { ok: false, reason: 'missing' }
  }
}

export type ManifestResult = { ok: true, manifest: SeedManifest } | { ok: false, reason: 'missing' | 'not_a_file' | 'too_long' | 'invalid' | 'incomplete' }

/** Reads and validates `manifest.json` (same open rules as the NDJSON files, at most 8 KiB read). Never throws. */
export async function readSeedManifest(dir: string): Promise<ManifestResult> {
  const opened = await openRegular(join(dir, seed.SEED_MANIFEST_FILE), seed.SEED_MAX_MANIFEST_BYTES)
  if (!opened.ok) return { ok: false, reason: opened.reason === 'too_large' ? 'too_long' : opened.reason }
  let text: string
  try {
    // One byte more than the limit: a file that grew after the check is too long.
    const buffer = Buffer.alloc(seed.SEED_MAX_MANIFEST_BYTES + 1)
    let size = 0
    for (;;) {
      const { bytesRead } = await opened.handle.read(buffer, size, buffer.length - size, null)
      if (bytesRead === 0) break
      size += bytesRead
      if (size > seed.SEED_MAX_MANIFEST_BYTES) return { ok: false, reason: 'too_long' }
    }
    text = buffer.subarray(0, size).toString('utf8')
  }
  catch {
    return { ok: false, reason: 'missing' }
  }
  finally {
    await opened.handle.close().catch(() => undefined)
  }
  const parsed = seed.parseSeedManifest(text)
  if (!parsed.ok) return { ok: false, reason: parsed.reason === 'too_long' ? 'too_long' : 'invalid' }
  if (!seed.isSeedReady(parsed.value)) return { ok: false, reason: 'incomplete' }
  return { ok: true, manifest: parsed.value }
}

export interface FileReadResult<T> {
  records: T[]
  /** Refused lines by reason (`invalid_json`, `invalid_record`, `too_long`, `too_many_lines`). */
  invalid: Record<string, number>
  /** The whole file was refused (no record of it is kept). */
  refused: 'missing' | 'not_a_file' | 'too_large' | null
}

/**
 * Splits a byte stream into lines without buffering an over-long line: a line longer than `maxLineBytes` (plus one
 * byte for a `\r`) is cut at once and reported as `null`. Empty lines are dropped. Pure, for tests.
 */
export class LineSplitter {
  readonly #max: number
  #parts: Buffer[] = []
  #length = 0
  #overflow = false

  constructor(maxLineBytes: number) {
    this.#max = maxLineBytes + 1
  }

  /** Lines of the chunk (`null`: a line over the limit). The rest waits for the next chunk. */
  push(chunk: Buffer): (string | null)[] {
    const out: (string | null)[] = []
    let start = 0
    for (;;) {
      const nl = chunk.indexOf(10, start)
      const end = nl === -1 ? chunk.length : nl
      this.#take(chunk.subarray(start, end))
      if (nl === -1) return out
      this.#emit(out)
      start = nl + 1
    }
  }

  /** The last line without a final newline. */
  end(): (string | null)[] {
    const out: (string | null)[] = []
    this.#emit(out)
    return out
  }

  #take(piece: Buffer): void {
    if (this.#overflow || piece.length === 0) return
    if (this.#length + piece.length > this.#max) {
      this.#overflow = true
      this.#parts = []
      this.#length = 0
      return
    }
    // A copy: the reader reuses its buffer for the next chunk.
    this.#parts.push(Buffer.from(piece))
    this.#length += piece.length
  }

  #emit(out: (string | null)[]): void {
    if (this.#overflow) out.push(null)
    else if (this.#length > 0) {
      const line = Buffer.concat(this.#parts, this.#length).toString('utf8')
      const text = line.endsWith('\r') ? line.slice(0, -1) : line
      if (text !== '') out.push(text)
    }
    this.#parts = []
    this.#length = 0
    this.#overflow = false
  }
}

/** Reads one NDJSON file of the bundle with the limits of its spec. Never throws. */
export async function readSeedFile<T>(dir: string, spec: seed.SeedFileSpec, pacer: Yielder = new Pacer()): Promise<FileReadResult<T>> {
  const result: FileReadResult<T> = { records: [], invalid: {}, refused: null }
  const opened = await openRegular(join(dir, spec.name), spec.maxBytes)
  if (!opened.ok) {
    result.refused = opened.reason
    return result
  }
  const splitter = new LineSplitter(spec.maxLineBytes)
  const buffer = Buffer.alloc(CHUNK_BYTES)
  const maxLines = spec.maxLines ?? Number.POSITIVE_INFINITY
  let total = 0
  let lines = 0
  const take = (line: string | null): boolean => {
    if (++lines > maxLines) {
      result.invalid.too_many_lines = 1
      return false
    }
    const parsed = line === null ? null : seed.parseSeedLine(spec.schema, line, spec.maxLineBytes)
    if (parsed?.ok) result.records.push(parsed.value as T)
    else {
      const reason = parsed ? parsed.reason : 'too_long'
      result.invalid[reason] = (result.invalid[reason] ?? 0) + 1
    }
    return true
  }
  try {
    reading: for (;;) {
      const { bytesRead } = await opened.handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      // The file grew after the check: refuse it as a whole, like a file that was too large at the check.
      if (total > spec.maxBytes) {
        result.records = []
        result.invalid = {}
        result.refused = 'too_large'
        return result
      }
      for (const line of splitter.push(buffer.subarray(0, bytesRead))) {
        if (!take(line)) break reading
        await pacer.tick()
      }
    }
    if (lines <= maxLines) for (const line of splitter.end()) take(line)
  }
  catch {
    result.records = []
    result.invalid = {}
    result.refused = 'missing'
  }
  finally {
    await opened.handle.close().catch(() => undefined)
  }
  return result
}

export interface SeedImportResult {
  manifest: SeedManifest
  /** Lines loaded and refused per file. `refused` also counts records that do not fit the store (unknown point). */
  counts: Record<string, { loaded: number, invalid: number, refusedFile: string | null }>
}

const parse = (iso: string) => Date.parse(iso)

/** An instant of the seed: ISO 8601 in UTC, with or without a fraction of a second. */
const SEED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/

/**
 * Writes every instant of a record (at any depth) in the millisecond form of `toISOString()`: `...45Z` becomes
 * `...45.000Z`, like the instants of the live data and of a load from the database. Several views sort instants as text,
 * and the two forms of the same second do not sort as equal. In place: a record of the bundle is read once and applied.
 */
export function normalizeSeedInstants(value: unknown): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i]
      if (typeof item === 'string') value[i] = msInstant(item)
      else normalizeSeedInstants(item)
    }
    return
  }
  if (!value || typeof value !== 'object') return
  const record = value as Record<string, unknown>
  for (const [key, item] of Object.entries(record)) {
    if (typeof item === 'string') record[key] = msInstant(item)
    else normalizeSeedInstants(item)
  }
}

function msInstant(text: string): string {
  if (!SEED_INSTANT.test(text)) return text
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? text : new Date(ms).toISOString()
}

/** Maps one seed finding into the store record. Null when its point or zone is unknown. */
export function mapSeedFinding(store: TowerStore, f: SeedFindingRecord, code: string, inventory: Inventory): StoredFinding | null {
  const zone = chooseZone(store.currentZones(f.pointId), f.pointId, f.cameraId, f.zoneId)
  const zoneId = f.zoneId !== null && store.zonesById.get(f.zoneId)?.pointId === f.pointId ? f.zoneId : zone?.zoneId
  if (!zoneId) return null
  const captured = parse(f.capturedAt)
  const latency = f.publishedAt === null ? null : Math.max(0, Math.round((parse(f.publishedAt) - captured) / 1000))
  const typeLabel = store.eventTypes.get(f.eventTypeId)?.label ?? f.eventTypeId
  return {
    id: f.findingId,
    code,
    typeId: f.eventTypeId,
    severity: f.severity,
    pointId: f.pointId,
    zoneId,
    cameraId: f.cameraId,
    capturedAt: new Date(captured).toISOString(),
    detectedAt: new Date(parse(f.detectedAt)).toISOString(),
    publishedAt: f.publishedAt === null ? null : new Date(parse(f.publishedAt)).toISOString(),
    latencySeconds: latency,
    publishedOnTime: latency === null ? null : latency <= PUBLISH_DEADLINE_SECONDS,
    queuedLocally: f.queuedLocally,
    shift: shiftOf(captured),
    condition: f.condition,
    confidence: Math.round(f.confidence * 1000) / 1000,
    modelVersion: f.modelVersion,
    rulesVersion: f.rulesVersion,
    location: { x: f.location.x, y: f.location.y, lat: inventory.location.lat, lon: inventory.location.lon },
    groupSize: f.groupSize,
    evidence: {
      anonymized: true,
      anonymizedAt: 'edge',
      imageUrl: `/api/tower/findings/${f.findingId}/evidence/image`,
      clipUrl: `/api/tower/findings/${f.findingId}/evidence/clip`,
      clipSeconds: f.evidence.clip ? Math.round(f.evidence.clip.durationMs / 1000) : 0,
      complete: f.evidenceComplete,
      boxes: normalizeBoxes(f, typeLabel),
    },
    review: {
      status: f.review.status,
      decidedAt: f.review.decidedAt,
      decidedBy: f.review.decidedBy ? userOf(f.review.decidedBy) : null,
      reason: f.review.reason,
      note: f.review.note,
      escalatedTo: f.review.escalatedTo,
    },
    preserved: f.preserved !== null,
    preservation: f.preserved ? { reason: f.preserved.reason, at: f.preserved.at, by: userOf(f.preserved.by) } : null,
    closedAt: f.closedAt,
    source: 'seed',
    locationEstimated: false,
    frame: f.frame,
  }
}

type RecordsOf = {
  inventory: Inventory[]
  findings: SeedFindingRecord[]
  observations: seed.SeedObservations[]
  outages: seed.SeedOutage[]
  telemetry: seed.SeedTelemetry[]
  health: seed.SeedHealth[]
  incidents: seed.SeedIncident[]
  maintenance: seed.SeedMaintenance[]
  audit: seed.SeedAudit[]
  scopes: seed.SeedScope[]
}
type SeedKey = keyof RecordsOf

/** The validated records of a bundle (tests, and the first load: it goes into a store that may already have live data). */
export interface SeedBundle {
  manifest: SeedManifest
  records: RecordsOf
  counts: SeedImportResult['counts']
}

function countsOf(spec: seed.SeedFileSpec, res: FileReadResult<unknown>): SeedImportResult['counts'][string] {
  const invalid = Object.values(res.invalid).reduce((a, b) => a + b, 0)
  const refusedFile = res.refused === 'missing' && spec.optional ? null : res.refused
  if (refusedFile) seedLog('seed_file_refused', { file: spec.name, reason: refusedFile })
  if (invalid) seedLog('seed_lines_invalid', { file: spec.name, count: invalid, reasons: Object.entries(res.invalid).map(([r, n]) => `${r}:${n}`).join(',') })
  return { loaded: res.records.length, invalid, refusedFile }
}

/** Reads and validates every file of a complete bundle. Never throws for a bad file or line: it counts them. */
export async function readSeedBundle(folder: string, manifest: SeedManifest): Promise<SeedBundle> {
  const dir = await realpath(folder)
  const counts: SeedImportResult['counts'] = {}
  const records = {} as Record<string, unknown[]>
  const pacer = new Pacer()
  for (const spec of seed.seedFiles) {
    const res = await readSeedFile<unknown>(dir, spec, pacer)
    counts[spec.key] = countsOf(spec, res)
    records[spec.key] = res.records
  }
  return { manifest, records: records as unknown as RecordsOf, counts }
}

/** Reads a complete bundle and loads it into the store. */
export async function importSeed(store: TowerStore, folder: string, manifest: SeedManifest): Promise<SeedImportResult> {
  return applySeedBundle(store, await readSeedBundle(folder, manifest))
}

interface ApplyContext {
  store: TowerStore
  counts: SeedImportResult['counts']
  pacer: Yielder
  /** `now` of the manifest: the end of the history. */
  nowMs: number
  skip: (key: SeedKey) => void
  /** Hands the journal to the sink when it has `SEED_DRAIN_RECORDS` changes (`force`: always). */
  drain: (force?: boolean) => Promise<void>
}

/** Same rule as PUT /users/:sub/scope: only points of the inventory. A scope line is applied once per user. */
function applyScopes(ctx: ApplyContext, records: seed.SeedScope[]): void {
  const { store } = ctx
  for (const line of records) {
    const points = line.pointScope === 'all' ? [] : line.pointScope
    if (store.seedScopes.has(line.sub) || points.some(id => !store.knowsPoint(id))) {
      ctx.skip('scopes')
      continue
    }
    store.setSeedScope(line.sub, line.pointScope === 'all' ? 'all' : [...points].sort())
  }
}

/** Applies the records of one file. The files come in the order of `seed.seedFiles` (inventory first). */
async function applyRecords(ctx: ApplyContext, key: SeedKey, records: RecordsOf[SeedKey]): Promise<void> {
  const { store, pacer, skip } = ctx
  for (const record of records) {
    await pacer.tick()
    normalizeSeedInstants(record)
  }
  switch (key) {
    case 'inventory':
      for (const inv of records as Inventory[]) store.setInventory(inv, 'seed', ctx.nowMs)
      return
    case 'findings': {
      const findings = [...(records as SeedFindingRecord[])].sort((a, b) => parse(a.capturedAt) - parse(b.capturedAt) || a.findingId.localeCompare(b.findingId))
      for (const f of findings) {
        await pacer.tick()
        const inventory = store.inventory.get(f.pointId)?.data
        if (!inventory || !store.isActivated(f.pointId) || store.findingsById.has(f.findingId)) {
          skip('findings')
          continue
        }
        const mapped = mapSeedFinding(store, f, store.nextCode(), inventory)
        if (!mapped || !store.addFinding(mapped)) {
          skip('findings')
          continue
        }
        store.announceEvidence(mapped.id, [...(f.evidence.thumbnail ? ['thumbnail' as const] : []), ...(f.evidence.clip ? ['clip' as const] : [])])
        if (f.review.decidedBy) store.noteUser(userOf(f.review.decidedBy), null, null, { seed: true })
        await ctx.drain()
      }
      return
    }
    case 'observations':
      for (const o of records as seed.SeedObservations[]) {
        await pacer.tick()
        const zone = store.zonesById.get(o.zoneId)
        if (!store.knowsPoint(o.pointId) || zone?.pointId !== o.pointId) skip('observations')
        else {
          const outcome = store.mergeObservations(o, { source: 'seed' })
          if (outcome === 'full' || outcome === 'overlap' || outcome === 'stale') skip('observations')
        }
        await ctx.drain()
      }
      return
    case 'outages':
      for (const o of records as seed.SeedOutage[]) {
        if (!store.knowsPoint(o.pointId) || !store.addOutage({ ...o, id: seedOutageId(o), source: 'seed' })) skip('outages')
      }
      return
    case 'telemetry': {
      const telemetry = [...(records as seed.SeedTelemetry[])].sort((a, b) => parse(a.observedAt) - parse(b.observedAt))
      for (const t of telemetry) {
        await pacer.tick()
        if (!store.knowsPoint(t.pointId)) {
          skip('telemetry')
          continue
        }
        const { pointId, ...data } = t
        store.addSample(pointId, telemetrySample(data, parse(t.observedAt)))
        store.setLatestTelemetry(pointId, data, parse(t.observedAt))
        await ctx.drain()
      }
      return
    }
    case 'health': {
      const health = [...(records as seed.SeedHealth[])].sort((a, b) => parse(a.observedAt) - parse(b.observedAt))
      for (const h of health) {
        if (!store.knowsPoint(h.pointId)) {
          skip('health')
          continue
        }
        const { pointId, ...data } = h
        store.addHealth({ ...data, pointId, source: 'seed' })
        store.setPresenceHealth(pointId, `${h.component}:${h.cameraId ?? ''}`, data)
        if (h.cameraId !== null) store.setCameraOnline(pointId, h.cameraId, h.status !== 'down')
        await ctx.drain()
      }
      return
    }
    case 'incidents':
      for (const i of records as seed.SeedIncident[]) {
        if (!store.knowsPoint(i.pointId)) {
          skip('incidents')
          continue
        }
        const opened = parse(i.openedAt)
        const sla = i.sla ?? {
          responseMinutes: 60,
          resolutionMinutes: 480,
          responseDueAt: new Date(opened + 60 * 60_000).toISOString(),
          resolutionDueAt: new Date(opened + 480 * 60_000).toISOString(),
          proposal: true,
          tbdId: 'TBD-18',
        }
        store.addSeedIncident({ ...i, assignee: i.assignee ? userOf(i.assignee) : null, sla })
        if (i.assignee) store.noteUser(userOf(i.assignee), null, null, { seed: true })
      }
      return
    case 'maintenance':
      for (const m of records as seed.SeedMaintenance[]) {
        if (!store.knowsPoint(m.pointId) || !store.addMaintenance(m)) skip('maintenance')
      }
      return
    case 'audit': {
      // Simulated history: shown with its mark (`source: 'seed'`), never used to decide a scope or a permission.
      const audit = [...(records as seed.SeedAudit[])].sort((a, b) => parse(a.at) - parse(b.at))
      // Oldest first: the newest role of an actor wins. The store keeps the audit newest first.
      for (const a of audit) store.noteUser(userOf(a.user), a.role.split(',').map(r => r.trim()).filter(Boolean), null, { seed: true })
      for (const a of audit.reverse()) {
        await pacer.tick()
        if (!store.addSeedAudit({ ...a, user: userOf(a.user), source: 'seed' })) skip('audit')
        await ctx.drain()
      }
      return
    }
    case 'scopes':
      applyScopes(ctx, records as seed.SeedScope[])
  }
}

function contextFor(store: TowerStore, counts: SeedImportResult['counts'], manifest: SeedManifest, onChanges: SeedChangesSink): ApplyContext {
  return {
    store,
    counts,
    pacer: new Pacer(),
    nowMs: parse(manifest.now),
    drain: async (force = false) => {
      if (!force && store.pendingChanges < SEED_DRAIN_RECORDS) return
      const changes = store.drainChanges()
      if (changes.length) await onChanges(changes)
    },
    skip: (key) => {
      const entry = counts[key]
      if (entry) {
        entry.loaded--
        entry.invalid++
      }
    },
  }
}

/**
 * Presence at the end of the stored history (ephemeral, rebuilt): the last signal and the open outage of each activated
 * point without a live edge yet. `endMs`: the end of the history (the `now` of the seed), or null when the store has no
 * seed: then the last signal is the newest telemetry sample. Used by the seed load and by a load from the database.
 */
export function restorePresence(store: TowerStore, endMs: number | null): void {
  for (const point of store.points) {
    if (!point.activatedAt || point.inventoryActivation === 'not_activated') continue
    if (store.presenceOf(point.id).live) continue
    const open = store.outages.find(o => o.pointId === point.id && o.end === null && o.cause !== 'maintenance')
    const lastSample = store.samples.get(point.id)?.at(-1)
    store.updatePresence(point.id, {
      lastSignalMs: open ? parse(open.start) : Math.max(lastSample ? parse(lastSample.at) : 0, endMs === null ? 0 : Math.min(endMs, store.now)),
      connected: !open,
      openOutage: open ?? null,
    })
  }
}

/** Presence at the end of the history (last signal and open outage of each activated point), then the seed info. */
function finishSeed(store: TowerStore, manifest: SeedManifest, counts: SeedImportResult['counts']): SeedImportResult {
  const nowMs = parse(manifest.now)
  restorePresence(store, nowMs)
  store.setSeedInfo({
    nowMs,
    generatedAtMs: parse(manifest.generatedAt),
    seed: manifest.seed,
    windowDays: manifest.windowDays,
    loadedAtMs: Date.now(),
    counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { loaded: v.loaded, invalid: v.invalid }])),
  })
  return { manifest, counts }
}

/**
 * Loads validated records into the store. The store is the base of the history: live data that already exists
 * (same finding id, a newer live inventory) is kept. A record of an unknown point or zone is counted as invalid.
 * It yields to the event loop every `SLICE_MS`.
 */
export async function applySeedBundle(store: TowerStore, bundle: SeedBundle, onChanges: SeedChangesSink = dropChanges): Promise<SeedImportResult> {
  const counts: SeedImportResult['counts'] = Object.fromEntries(Object.entries(bundle.counts).map(([k, v]) => [k, { ...v }]))
  const ctx = contextFor(store, counts, bundle.manifest, onChanges)
  for (const spec of seed.seedFiles) {
    await applyRecords(ctx, spec.key, bundle.records[spec.key] ?? [])
    await ctx.drain(true)
  }
  const result = finishSeed(store, bundle.manifest, counts)
  await ctx.drain(true)
  return result
}

/**
 * Builds a NEW store from a bundle, one file at a time: each file is read, applied and released before the next one.
 * Memory peak of a reload: the current store (it serves requests until the swap) + the new store + the records of the
 * largest file (`observations`, at most 64 MiB of text). The new store copies nothing from the current one.
 */
export async function buildSeedStore(folder: string, manifest: SeedManifest, onChanges: SeedChangesSink = dropChanges): Promise<{ store: TowerStore, result: SeedImportResult }> {
  const dir = await realpath(folder)
  const store = new TowerStore()
  const counts: SeedImportResult['counts'] = {}
  const ctx = contextFor(store, counts, manifest, onChanges)
  for (const spec of seed.seedFiles) {
    const res = await readSeedFile<unknown>(dir, spec, ctx.pacer)
    counts[spec.key] = countsOf(spec, res)
    await applyRecords(ctx, spec.key, res.records as RecordsOf[SeedKey])
    await ctx.drain(true)
  }
  const result = finishSeed(store, manifest, counts)
  await ctx.drain(true)
  return { store, result }
}

export interface SeedLoaderOptions {
  dir: string
  /** First wait for a complete manifest, in ms. After it the app starts empty and retries in the background. */
  waitMs: number
  /** Interval of the background retries, and of the checks for a new bundle after the load. */
  retryMs?: number
  sleep?: (ms: number) => Promise<void>
  /**
   * Called with a new store when the simulator wrote a new bundle (another `generatedAt`, `now` or `seed`): the
   * simulator rewrites the bundle at every start while the app keeps running. Without it, the loader loads once.
   */
  onReplace?: (store: TowerStore, result: SeedImportResult) => void
}

export interface SeedLoader {
  /** Resolves when the seed is loaded or the first wait ended (true: loaded). Handlers wait for it once. */
  ready: Promise<boolean>
  /** Resolves when the seed is loaded the first time (tests). */
  loaded: Promise<SeedImportResult>
  stop: () => void
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms)
  timer.unref?.()
})

/** Identity of a bundle: the simulator writes another one at every start. */
export const bundleKey = (m: Pick<SeedManifest, 'generatedAt' | 'now' | 'seed' | 'windowDays'>) => `${m.generatedAt}|${m.now}|${m.seed}|${m.windowDays}`

/** True when the manifest is still the one of `manifest` (the writer did not start again during the read). */
async function stillCurrent(dir: string, manifest: SeedManifest): Promise<boolean> {
  const after = await readSeedManifest(dir)
  return after.ok && bundleKey(after.manifest) === bundleKey(manifest)
}

/**
 * Reads a complete bundle and checks that the manifest did not change while the files were read (a writer that
 * started again). Null when it changed or a read failed.
 */
async function readStableBundle(dir: string, manifest: SeedManifest): Promise<SeedBundle | null> {
  try {
    const bundle = await readSeedBundle(dir, manifest)
    return (await stillCurrent(dir, manifest)) ? bundle : null
  }
  catch {
    return null
  }
}

function logLoaded(action: string, store: TowerStore, result: SeedImportResult): void {
  seedLog(action, {
    points: store.inventory.size,
    findings: result.counts.findings?.loaded ?? 0,
    invalidLines: Object.values(result.counts).reduce((n, c) => n + c.invalid, 0),
    windowDays: result.manifest.windowDays,
  })
}

export interface SeedWaitOptions {
  /** First wait for a complete manifest, in ms. After it the reads go on every `retryMs`. */
  waitMs: number
  retryMs?: number
  sleep?: (ms: number) => Promise<void>
  /** True: the wait ends without a bundle (null). */
  stopped?: () => boolean
  /** Called once, when the first wait (`waitMs`) ended without a bundle. */
  onWaitEnded?: () => void
}

/**
 * Waits for a complete bundle that did not change during the read (`readStableBundle`): backoff of 250 ms, doubling, at
 * most 5 s, up to `waitMs`; then a read every `retryMs` (30 s). It logs the wait once, never the folder. Resolves null
 * only when `stopped()` is true. Used by the seed loader (no database) and by the seed import of the startup
 * (persistence/startup.ts).
 */
export async function waitForSeedBundle(dir: string, options: SeedWaitOptions): Promise<SeedBundle | null> {
  const sleep = options.sleep ?? defaultSleep
  const retryMs = options.retryMs ?? 30_000
  const started = Date.now()
  let delay = 250
  let logged = false
  let ended = false
  for (;;) {
    if (options.stopped?.()) return null
    const manifest = await readSeedManifest(dir)
    const bundle = manifest.ok ? await readStableBundle(dir, manifest.manifest) : null
    if (bundle) return bundle
    if (!logged) {
      seedLog('seed_waiting', { reason: manifest.ok ? 'read_error' : manifest.reason })
      logged = true
    }
    const waited = Date.now() - started
    if (waited >= options.waitMs) {
      if (!ended) {
        ended = true
        options.onWaitEnded?.()
      }
      await sleep(retryMs)
    }
    else {
      await sleep(Math.min(delay, Math.max(1, options.waitMs - waited)))
      delay = Math.min(delay * 2, 5000)
    }
  }
}

/**
 * The seed loader of a process WITHOUT a database (unit tests): the history lives in memory only. It waits for the
 * bundle (`waitForSeedBundle`); after `waitMs` the app starts without history and the loader keeps trying.
 * The first load reads the whole bundle, then applies it to `store` (live data may already be there).
 * After the load, with `onReplace`, it checks the manifest every `retryMs`: a new complete bundle goes into a new
 * store, built file by file (`buildSeedStore`). A missing or incomplete manifest keeps the current store.
 * With a database, the startup imports the seed once instead and there is no reload (ADR 0025 section 10).
 */
export function startSeedLoader(store: TowerStore, options: SeedLoaderOptions): SeedLoader {
  const sleep = options.sleep ?? defaultSleep
  const retryMs = options.retryMs ?? 30_000
  let stopped = false
  let resolveReady!: (loaded: boolean) => void
  const ready = new Promise<boolean>(resolve => (resolveReady = resolve))
  let current = ''
  const loaded = (async (): Promise<SeedImportResult> => {
    const bundle = await waitForSeedBundle(options.dir, { waitMs: options.waitMs, retryMs, sleep, stopped: () => stopped, onWaitEnded: () => resolveReady(false) })
    if (!bundle) throw new Error('stopped')
    const result = await applySeedBundle(store, bundle)
    current = bundleKey(bundle.manifest)
    logLoaded('seed_loaded', store, result)
    resolveReady(true)
    return result
  })()
  loaded.catch(() => undefined)
  if (options.onReplace) {
    const onReplace = options.onReplace
    void loaded.then(async () => {
      while (!stopped) {
        await sleep(retryMs)
        if (stopped) return
        const manifest = await readSeedManifest(options.dir)
        if (!manifest.ok || bundleKey(manifest.manifest) === current) continue
        let built: Awaited<ReturnType<typeof buildSeedStore>> | null
        try {
          built = await buildSeedStore(options.dir, manifest.manifest)
          if (!(await stillCurrent(options.dir, manifest.manifest))) built = null
        }
        catch {
          built = null
        }
        if (!built || stopped) continue
        current = bundleKey(manifest.manifest)
        onReplace(built.store, built.result)
        logLoaded('seed_reloaded', built.store, built.result)
      }
    }).catch(() => undefined)
  }
  return { ready, loaded, stop: () => { stopped = true } }
}
