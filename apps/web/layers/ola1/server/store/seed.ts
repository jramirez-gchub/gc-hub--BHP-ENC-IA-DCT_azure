// Import of the development seed (ADR 0020): one month of history that the simulator writes into a folder. It stands
// for what the database would hold after a month of operation. DEVELOPMENT ONLY: the guard refuses a seed folder in
// production (plugins/ola1-guard.ts) and `seedStartDecision` refuses it again.
//
// Reading rules:
// - Wait for `manifest.json` with `complete: true` (the writer sets it last).
// - Only the file names of the contract (`seed.seedFiles`), only regular files (no symbolic link), each one under its
//   byte limit. A bigger file is refused before it is read.
// - Every line is validated with the strict schema of its file (`seed.parseSeedLine`). An invalid line is skipped and
//   counted by reason. A line never reaches a log: only counts and file names.
// - The history does not pass through the live ingestion: a late message would distort the latency of KPI-15.
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { seed } from '@gchub/edge-contract'
import type { Inventory } from '@gchub/edge-contract'
import type { UserRef } from '../../shared/ola1'
import { PUBLISH_DEADLINE_SECONDS } from '../../shared/ola1'
import { shiftOf } from '../../shared/ola1-compute'
import { chooseZone, normalizeBoxes, telemetrySample } from '../edge/map'
import type { StoredFinding } from './store'
import { Ola1Store } from './store'

type SeedFindingRecord = seed.SeedFinding
type SeedManifest = seed.SeedManifest

/** Structured log line of the seed import. Never put a value of a record, a path or a token in `data`. */
export function seedLog(action: string, data: Record<string, string | number | boolean | null | undefined> = {}): void {
  console.info(JSON.stringify({ type: 'ola1_seed', action, ...data, at: new Date().toISOString() }))
}

export function initialsOf(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase() ?? '').join('') || '?'
}

export function userOf(user: seed.SeedUser): UserRef {
  return { sub: user.sub, name: user.name, initials: user.initials ?? initialsOf(user.name) }
}

export type ManifestResult = { ok: true, manifest: SeedManifest } | { ok: false, reason: 'missing' | 'not_a_file' | 'too_long' | 'invalid' | 'incomplete' }

/** Reads and validates `manifest.json`. Never throws. */
export async function readSeedManifest(dir: string): Promise<ManifestResult> {
  const file = join(dir, seed.SEED_MANIFEST_FILE)
  try {
    const info = await lstat(file)
    if (!info.isFile()) return { ok: false, reason: 'not_a_file' }
    if (info.size > seed.SEED_MAX_MANIFEST_BYTES) return { ok: false, reason: 'too_long' }
  }
  catch {
    return { ok: false, reason: 'missing' }
  }
  let text: string
  try {
    text = await readFile(file, 'utf8')
  }
  catch {
    return { ok: false, reason: 'missing' }
  }
  const parsed = seed.parseSeedManifest(text)
  if (!parsed.ok) return { ok: false, reason: parsed.reason === 'too_long' ? 'too_long' : 'invalid' }
  if (!seed.isSeedReady(parsed.value)) return { ok: false, reason: 'incomplete' }
  return { ok: true, manifest: parsed.value }
}

export interface FileReadResult<T> {
  records: T[]
  /** Refused lines by reason (`invalid_json`, `invalid_record`, `too_long`, `empty_line`). */
  invalid: Record<string, number>
  /** The whole file was refused. */
  refused: 'missing' | 'not_a_file' | 'too_large' | null
}

/** Reads one NDJSON file of the bundle line by line, with the limits of its spec. Never throws. */
export async function readSeedFile<T>(dir: string, spec: seed.SeedFileSpec): Promise<FileReadResult<T>> {
  const result: FileReadResult<T> = { records: [], invalid: {}, refused: null }
  const file = join(dir, spec.name)
  try {
    const info = await lstat(file)
    if (!info.isFile()) {
      result.refused = 'not_a_file'
      return result
    }
    if (info.size > spec.maxBytes) {
      result.refused = 'too_large'
      return result
    }
  }
  catch {
    result.refused = 'missing'
    return result
  }
  try {
    const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity })
    for await (const line of lines) {
      if (line === '') continue
      const parsed = seed.parseSeedLine(spec.schema, line, spec.maxLineBytes)
      if (parsed.ok) result.records.push(parsed.value as T)
      else result.invalid[parsed.reason] = (result.invalid[parsed.reason] ?? 0) + 1
    }
  }
  catch {
    result.refused = 'missing'
  }
  return result
}

export interface SeedImportResult {
  manifest: SeedManifest
  /** Lines loaded and refused per file. `refused` also counts records that do not fit the store (unknown point). */
  counts: Record<string, { loaded: number, invalid: number, refusedFile: string | null }>
}

const parse = (iso: string) => Date.parse(iso)

/** Maps one seed finding into the store record. Null when its point or zone is unknown. */
export function mapSeedFinding(store: Ola1Store, f: SeedFindingRecord, code: string, inventory: Inventory): StoredFinding | null {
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
      imageUrl: `/api/ola1/findings/${f.findingId}/evidence/image`,
      clipUrl: `/api/ola1/findings/${f.findingId}/evidence/clip`,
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

const SCOPE_CHANGE = /->\s*(all|todos|ninguno|P-\d{2}(?:\s*,\s*P-\d{2})*)\s*$/

/** The scope after a `user_scope_update` audit entry ("all -> P-01, P-02"). Null for any other text. */
export function scopeFromAuditReason(reason: string | null): 'all' | string[] | null {
  const match = SCOPE_CHANGE.exec(reason ?? '')
  if (!match?.[1]) return null
  if (match[1] === 'all' || match[1] === 'todos') return 'all'
  if (match[1] === 'ninguno') return []
  return [...new Set(match[1].split(',').map(part => part.trim()))].sort()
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
}

/** The validated records of a bundle. Reading (with the schema checks) is the slow part; applying them is fast. */
export interface SeedBundle {
  manifest: SeedManifest
  records: RecordsOf
  counts: SeedImportResult['counts']
}

/** Reads and validates every file of a complete bundle. Never throws for a bad file or line: it counts them. */
export async function readSeedBundle(folder: string, manifest: SeedManifest): Promise<SeedBundle> {
  const dir = await realpath(folder)
  const counts: SeedImportResult['counts'] = {}
  const records = {} as Record<string, unknown[]>
  for (const spec of seed.seedFiles) {
    const res = await readSeedFile<unknown>(dir, spec)
    const invalid = Object.values(res.invalid).reduce((a, b) => a + b, 0)
    const refusedFile = res.refused === 'missing' && spec.optional ? null : res.refused
    counts[spec.key] = { loaded: res.records.length, invalid, refusedFile }
    if (refusedFile) seedLog('seed_file_refused', { file: spec.name, reason: refusedFile })
    if (invalid) seedLog('seed_lines_invalid', { file: spec.name, count: invalid, reasons: Object.entries(res.invalid).map(([r, n]) => `${r}:${n}`).join(',') })
    records[spec.key] = res.records
  }
  return { manifest, records: records as unknown as RecordsOf, counts }
}

/** Reads a complete bundle and loads it into the store. */
export async function importSeed(store: Ola1Store, folder: string, manifest: SeedManifest): Promise<SeedImportResult> {
  return applySeedBundle(store, await readSeedBundle(folder, manifest))
}

/**
 * Loads validated records into the store. The store is the base of the history: live data that already exists
 * (same finding id, a newer live inventory) is kept. A record of an unknown point or zone is counted as invalid.
 */
export function applySeedBundle(store: Ola1Store, bundle: SeedBundle): SeedImportResult {
  const { manifest } = bundle
  const counts: SeedImportResult['counts'] = Object.fromEntries(Object.entries(bundle.counts).map(([k, v]) => [k, { ...v }]))
  const read = <K extends keyof RecordsOf>(key: K): RecordsOf[K] => bundle.records[key] ?? ([] as unknown as RecordsOf[K])
  const nowMs = parse(manifest.now)
  const skip = (key: string) => {
    const entry = counts[key]
    if (entry) {
      entry.loaded--
      entry.invalid++
    }
  }

  for (const inv of read('inventory')) store.setInventory(inv, 'seed', nowMs)

  const findings = [...read('findings')]
    .sort((a, b) => parse(a.capturedAt) - parse(b.capturedAt) || a.findingId.localeCompare(b.findingId))
  for (const f of findings) {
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
    const evidence = store.evidenceOf(mapped.id)
    if (f.evidence.thumbnail) evidence.announced.add('thumbnail')
    if (f.evidence.clip) evidence.announced.add('clip')
    if (f.review.decidedBy) store.noteUser(userOf(f.review.decidedBy), null, null)
  }

  for (const o of read('observations')) {
    const zone = store.zonesById.get(o.zoneId)
    if (!store.knowsPoint(o.pointId) || zone?.pointId !== o.pointId || store.mergeObservations(o) === 'full') skip('observations')
  }

  for (const o of read('outages')) {
    if (!store.knowsPoint(o.pointId) || !store.addOutage({ ...o, source: 'seed' })) skip('outages')
  }

  const telemetry = [...read('telemetry')].sort((a, b) => parse(a.observedAt) - parse(b.observedAt))
  for (const t of telemetry) {
    if (!store.knowsPoint(t.pointId)) {
      skip('telemetry')
      continue
    }
    const { pointId, ...data } = t
    store.addSample(pointId, telemetrySample(data, parse(t.observedAt)))
    store.latestTelemetry.set(pointId, { data, atMs: parse(t.observedAt) })
  }

  const health = [...read('health')].sort((a, b) => parse(a.observedAt) - parse(b.observedAt))
  for (const h of health) {
    if (!store.knowsPoint(h.pointId)) {
      skip('health')
      continue
    }
    const { pointId, ...data } = h
    store.addHealth({ ...data, pointId, source: 'seed' })
    const presence = store.presenceOf(pointId)
    presence.health.set(`${h.component}:${h.cameraId ?? ''}`, data)
    if (h.cameraId !== null) presence.cameras.set(h.cameraId, h.status !== 'down')
  }

  for (const i of read('incidents')) {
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
    if (i.assignee) store.noteUser(userOf(i.assignee), null, null)
  }

  for (const m of read('maintenance')) {
    if (!store.knowsPoint(m.pointId) || !store.addMaintenance(m)) skip('maintenance')
  }

  const audit = [...read('audit')].sort((a, b) => parse(a.at) - parse(b.at))
  for (const a of audit) {
    const user = userOf(a.user)
    store.noteUser(user, a.role.split(',').map(r => r.trim()).filter(Boolean), null)
    // Only an accepted change by an administrator counts (the same rule as PUT /users/:sub/scope).
    if (a.action === 'user_scope_update' && a.target?.kind === 'user' && a.result === 'ok' && a.role.split(',').map(r => r.trim()).includes('admin')) {
      const scope = scopeFromAuditReason(a.reason)
      if (scope) store.seedScopes.set(a.target.id, scope)
    }
  }
  for (const a of [...audit].reverse()) {
    if (!store.addSeedAudit({ ...a, user: userOf(a.user) })) skip('audit')
  }

  // Presence at the end of the history: the last signal of each activated point, and its open outage.
  for (const point of store.points) {
    if (!point.activatedAt || point.inventoryActivation === 'not_activated') continue
    const presence = store.presenceOf(point.id)
    if (presence.live) continue
    const open = store.outages.find(o => o.pointId === point.id && o.end === null && o.cause !== 'maintenance')
    const lastSample = store.samples.get(point.id)?.at(-1)
    presence.lastSignalMs = open ? parse(open.start) : Math.max(lastSample ? parse(lastSample.at) : 0, Math.min(nowMs, store.now))
    presence.connected = !open
    presence.openOutage = open ?? null
  }

  store.seed = {
    nowMs,
    windowDays: manifest.windowDays,
    loadedAtMs: Date.now(),
    counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { loaded: v.loaded, invalid: v.invalid }])),
  }
  return { manifest, counts }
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
  onReplace?: (store: Ola1Store, result: SeedImportResult) => void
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

const bundleKey = (m: SeedManifest) => `${m.generatedAt}|${m.now}|${m.seed}|${m.windowDays}`

/**
 * Reads a complete bundle and checks that the manifest did not change while the files were read (a writer that
 * started again). Null when it changed or a read failed.
 */
async function readStableBundle(dir: string, manifest: SeedManifest): Promise<SeedBundle | null> {
  try {
    const bundle = await readSeedBundle(dir, manifest)
    const after = await readSeedManifest(dir)
    return after.ok && bundleKey(after.manifest) === bundleKey(manifest) ? bundle : null
  }
  catch {
    return null
  }
}

function logLoaded(action: string, store: Ola1Store, result: SeedImportResult): void {
  seedLog(action, {
    points: store.inventory.size,
    findings: result.counts.findings?.loaded ?? 0,
    invalidLines: Object.values(result.counts).reduce((n, c) => n + c.invalid, 0),
    windowDays: result.manifest.windowDays,
  })
}

/**
 * Waits for the bundle with backoff (250 ms, doubling, at most 5 s) up to `waitMs`. Then the app starts without
 * history and the loader keeps trying every `retryMs` (30 s). It logs the wait once, never the folder.
 * After the load, with `onReplace`, it checks the manifest every `retryMs`: a new complete bundle goes into a new
 * store (history of the new run of the simulator). A missing or incomplete manifest keeps the current store.
 */
export function startSeedLoader(store: Ola1Store, options: SeedLoaderOptions): SeedLoader {
  const sleep = options.sleep ?? defaultSleep
  const retryMs = options.retryMs ?? 30_000
  let stopped = false
  let resolveReady!: (loaded: boolean) => void
  const ready = new Promise<boolean>(resolve => (resolveReady = resolve))
  let current = ''
  const loaded = (async (): Promise<SeedImportResult> => {
    const started = Date.now()
    let delay = 250
    let logged = false
    for (;;) {
      if (stopped) throw new Error('stopped')
      const manifest = await readSeedManifest(options.dir)
      const bundle = manifest.ok ? await readStableBundle(options.dir, manifest.manifest) : null
      if (manifest.ok && bundle) {
        const result = applySeedBundle(store, bundle)
        current = bundleKey(manifest.manifest)
        logLoaded('seed_loaded', store, result)
        resolveReady(true)
        return result
      }
      if (!logged) {
        seedLog('seed_waiting', { reason: manifest.ok ? 'read_error' : manifest.reason })
        logged = true
      }
      const waited = Date.now() - started
      if (waited >= options.waitMs) {
        resolveReady(false)
        await sleep(retryMs)
      }
      else {
        await sleep(Math.min(delay, Math.max(1, options.waitMs - waited)))
        delay = Math.min(delay * 2, 5000)
      }
    }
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
        const bundle = await readStableBundle(options.dir, manifest.manifest)
        if (!bundle || stopped) continue
        const next = new Ola1Store()
        const result = applySeedBundle(next, bundle)
        current = bundleKey(manifest.manifest)
        onReplace(next, result)
        logLoaded('seed_reloaded', next, result)
      }
    }).catch(() => undefined)
  }
  return { ready, loaded, stop: () => { stopped = true } }
}
