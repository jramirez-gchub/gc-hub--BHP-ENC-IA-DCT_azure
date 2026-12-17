// The in-memory store of the tower layer (ADR 0020). It is the read model: SQL Server is the durable record (ADR 0025)
// and the startup loads this store from it. Without a database (the unit tests) it lives in memory only.
//
// Three kinds of data:
// 1. What the edges send: the development seed (history, loaded once) and the live ingestion (server/edge).
// 2. What the users create: decisions, notes, audit, incidents, zones, rules, schedules, scopes (`TowerState`,
//    server/utils/tower-data.ts). It overlays the records of this store.
// 3. What the views compute from 1 and 2 (server/utils/tower-*.ts).
//
// Rules of this interface:
// - Views read the fields. Only the methods change them.
// - Apply then persist (persistence/port.ts): every method that changes DURABLE data notes a typed change in the journal
//   of the store. The caller commits the journal with `drainChanges()` after each edge message, upload or seed file.
//   Ephemeral data (presence, latest telemetry, PTZ positions, uploads in progress) changes through methods too, but it
//   is never journaled.
// - Every collection has a bound (`STORE_LIMITS`). Over the bound a write is refused and counted (`refused`), never
//   grown without limit. A collection that the edges feed has a bound PER POINT, and the global bound is the number of
//   points times that bound: a bad edge of one point can fill only the share of its own point.
// - Times are real (ms since the epoch). The clock is injectable (`setTowerClock`): the tests use the `now` of the
//   frozen seed bundle.
import { randomUUID } from 'node:crypto'
import type { EdgeState, Health, Inventory, Observations, Occupancy, Telemetry } from '@gchub/edge-contract'
import type {
  DatasetBucket,
  DatasetEventType,
  DatasetFinding,
  DatasetOutage,
  DatasetPoint,
  DatasetZone,
} from '../../shared/tower-compute'
import { HOUR, shiftOf } from '../../shared/tower-compute'
import type { FindingPathPoint, Incident, Maintenance, PointStatus, TelemetrySample, UserRef } from '../../shared/tower'
import { OCCUPANCY_MAX_HOURS, ZONE_KIND_LABELS } from '../../shared/tower'
import { EVENT_TYPE_CATALOG } from '../../shared/tower-catalog'
import type { EvidenceRecordChange, TowerChange, TowerStoreChange } from '../persistence/port'

/**
 * Bounds of every collection (documented in docs/dashboards/tower/04_contrato_api.md §8). They cover 60 days of
 * 10 points with a wide margin. Over a bound the write is refused and counted in `refused`.
 * The collections that the edges feed (findings, buckets, outages, zones) have a bound per point. The global bound is
 * `points` times the bound per point, so one point never takes the share of another one.
 */
export const STORE_LIMITS = {
  /** Points with an inventory. The fleet has at most 10 (ALC-03); the margin covers relocations. */
  points: 20,
  /** Findings of one point. 60 days of the busiest simulated point need about 3 300. */
  findingsPerPoint: 10_000,
  findings: 200_000,
  /** Hour buckets of observations (zone x hour) of one point. 60 days x 24 h x 5 PPE zones = 7 200. */
  bucketsPerPoint: 7_500,
  buckets: 150_000,
  /** Periods merged into one hour bucket (12 periods of 5 min; the margin covers shorter periods). */
  partsPerBucket: 60,
  outagesPerPoint: 500,
  outages: 10_000,
  /** Health transitions kept per point (newest kept). */
  healthPerPoint: 2_000,
  /** Telemetry samples per point (newest kept): 24 h at one per minute. */
  samplesPerPoint: 1_440,
  /**
   * Occupancy grids kept per point (ADR 0034): the newest `OCCUPANCY_MAX_HOURS` hours. A grid of 32 x 10 cells is 320
   * numbers: 3 000 of them are about 8 MB, and 48 h of periods of 1 min need 2 880.
   */
  occupancyPerPoint: 3_000,
  seedIncidents: 5_000,
  maintenance: 2_000,
  seedAudit: 20_000,
  /** Known users (seed actors and users with a session). */
  users: 1_000,
  /** State messages that wait for the inventory of their point. */
  pendingStates: 20,
  /**
   * Zones known by id of one point: the current zones (at most 20 in an inventory) and older zones that a finding or
   * an observation still uses. An older zone that nothing uses leaves the store when a new inventory arrives.
   */
  zonesPerPoint: 100,
  zones: 2_000,
  /**
   * Changes that wait in the journal for a commit. Every path drains the journal after its work (an edge message, an
   * upload, a timer, one seed file or 10 000 seed records), so it stays far below this bound. Over it the oldest change
   * is dropped and counted (`journal_overflow`): a missing drain is a bug, never a reason to grow without limit.
   */
  journal: 100_000,
} as const

/** A known user is written again when its last visit is older than this (and on any other material change). */
export const KNOWN_USER_SEEN_STEP_MS = 5 * 60_000

/** A snapshot receipt is kept 2 days, at most this many per camera (P4, IND-24). */
const RECEIPT_KEEP_MS = 2 * 24 * 3_600_000
const RECEIPT_MAX = 6000

/** Evidence fields of a finding after a verified upload (the `finding.evidence` change). */
export type FindingEvidenceResult = Extract<TowerStoreChange, { kind: 'finding.evidence' }>

/** Presence fields that the ingestion and the seed set (ephemeral: never journaled). */
export type PresencePatch = Partial<Pick<PointPresence, 'live' | 'connected' | 'lastSignalMs' | 'stateTimeMs' | 'state' | 'queuedEvents' | 'published' | 'openOutage'>>

/** A live observation period may replace the same period only this long after its start (a retry or a correction). */
export const LIVE_REPLACE_WINDOW_MS = 2 * 3_600_000

export type DataSource = 'seed' | 'live'

/** A finding of the store: the view model plus where it came from. */
export interface StoredFinding extends DatasetFinding {
  source: DataSource
  /** True when the edge sent no position and the app used the center of the zone. Not used in the heat map. */
  locationEstimated: boolean
  /** Frame of the boxes (pixels). Null until known. */
  frame: { width: number, height: number } | null
  /** Preservation of the history (seed). A user preservation is user state. */
  preservation: { reason: string, at: string, by: UserRef } | null
  /** End of the event, reported by the edge. */
  closedAt: string | null
  /** Route of the person of the finding during its episode, as fractions of the frame (ADR 0034). Missing: none. */
  path?: FindingPathPoint[]
  /** Live findings only: what the ingestion noted (trace of P2). */
  live?: { receivedMs: number, capturedAtEdge: string | null, clockSkewSeconds: number | null, zoneSource: 'event' | 'default' | 'unknown_zone' }
}

export interface StoredOutage extends DatasetOutage {
  /**
   * Stable id of the outage (the key of its row in a later database). A derived outage gets a random UUID; a seed
   * outage gets a UUID derived from its seed line (`seedOutageId`), so a new import of the same line has the same id.
   */
  id: string
  source: 'seed' | 'derived'
}

/** An outage to add: the store gives it a random id when it has none. */
export type NewOutage = Omit<StoredOutage, 'id'> & { id?: string }

export interface StoredBucket extends DatasetBucket {
  /** Periods merged into this hour, by start (ms). The same period twice replaces itself: no double count. */
  parts: Map<number, { endMs: number, observations: number, compliant: number, noHelmet: number, noVest: number, dataGap: boolean, condition: DatasetBucket['condition'], source: DataSource }>
}

/** The anonymous occupancy grid of one camera and one period (ADR 0034). Counts only. */
export interface StoredOccupancy extends Occupancy {
  startMs: number
  endMs: number
}

export type MergeOutcome = 'merged' | 'replaced' | 'overlap' | 'full' | 'stale'

export interface StoredHealth extends Health { pointId: string, source: DataSource }

/** Stored fields of an incident. The views compute the point name, the label and the SLA state. */
export type StoredIncident = Omit<Incident, 'pointName' | 'componentLabel' | 'slaBreached' | 'slaAtRisk'>

/** A line of the seed audit. `source: 'seed'`: simulated history, shown with that mark (P9 and export). */
export interface StoredAudit {
  id: string
  at: string
  action: string
  user: UserRef
  role: string
  target: { kind: string, id: string, code?: string, version?: number } | null
  reason: string | null
  result: 'ok' | 'denied'
  source: 'seed'
}

/** `seed`: an actor of the history. It is never evicted when the list is full. */
export interface KnownUser extends UserRef { roles: string[], lastSeenAt: string | null, seed: boolean }

/** Presence of the edge of a point. The status of the point comes from it (server/utils/tower-points.ts). */
export interface PointPresence {
  pointId: string
  /** A live message of this edge arrived since the server started. */
  live: boolean
  /** False after a Will or while a seed outage of the link is open. */
  connected: boolean
  lastSignalMs: number
  /** Edge time (ms) of the newest applied state. Older retained states are ignored. */
  stateTimeMs: number
  state: EdgeState | null
  queuedEvents: number
  cameras: Map<string, boolean>
  /** Latest health per component and camera. */
  health: Map<string, Health>
  /** Last status sent by SSE `point.status`. */
  published: { status: PointStatus, statusReason: string | null } | null
  /** Open incident id per health key (incidents opened by live health). */
  incidents: Map<string, string>
  /** Open outage (seed or derived). Closed when the edge talks again. */
  openOutage: StoredOutage | null
}

/**
 * The file that an upload must match. `render` exists only for an `evidence.fetch` response: the boxes (fractions of
 * the frame) and the frame of that render. They belong to that file: they reach the finding only when the upload that
 * matches this expectation is stored (`markStored`), never before and never for another file.
 */
export interface EvidenceExpectation {
  sha256: string
  bytes: number
  source: 'manifest' | 'fetch'
  durationMs?: number
  render?: { boxes: DatasetFinding['evidence']['boxes'], frame: { width: number, height: number } }
}
export interface EvidenceRecord {
  /** Kinds that the finding announced in its descriptor. */
  announced: Set<'thumbnail' | 'clip'>
  expected: Partial<Record<'thumbnail' | 'clip', EvidenceExpectation>>
  /** Absolute path of each verified file, and the time (ISO) of the upload. */
  stored: Partial<Record<'thumbnail' | 'clip', { file: string, at: string }>>
  uploading: Set<'thumbnail' | 'clip'>
}

export interface SeedInfo {
  /** `now` of the manifest: the end of the history. */
  nowMs: number
  /** `generatedAt` and `seed` of the manifest: they identify the bundle (`tower.seed_import`). */
  generatedAtMs: number
  seed: number
  windowDays: number
  loadedAtMs: number
  /** Lines loaded and refused per file. */
  counts: Record<string, { loaded: number, invalid: number }>
}

let clock: (() => number) | null = null
/** Injectable clock. `null` goes back to the real clock. Tests only set it to the `now` of the frozen bundle. */
export function setTowerClock(fn: (() => number) | null): void {
  clock = fn
}
export function towerNow(): number {
  return clock ? clock() : Date.now()
}

const iso = (ms: number) => new Date(ms).toISOString()
/** Adds two frame counts of the same minute. A count that the edge did not send is null: both null stay null. */
const addFrames = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0))
const CODE = /^H-(\d{1,6})$/

export class TowerStore {
  // ---------------------------------------------------------------- points and zones (inventory)
  readonly #inventory = new Map<string, { data: Inventory, source: DataSource, at: number }>()
  /** Every zone seen in an inventory (current and older ones), by id. Historic data keeps its zone name. */
  readonly #zonesById = new Map<string, DatasetZone>()
  #zones: DatasetZone[] = []
  #points: DatasetPoint[] = []
  readonly #presence = new Map<string, PointPresence>()
  /** State messages of a point without inventory yet (applied when it arrives). */
  readonly #pendingStates = new Map<string, unknown>()

  // ---------------------------------------------------------------- findings and evidence
  #findings: StoredFinding[] = []
  readonly #findingsById = new Map<string, StoredFinding>()
  readonly #evidence = new Map<string, EvidenceRecord>()
  #nextCode = 1

  // ---------------------------------------------------------------- observations, outages, health, telemetry
  readonly #buckets = new Map<string, StoredBucket>()
  #bucketList: StoredBucket[] | null = null
  /** Count per point of the collections that the edges feed (bounds per point). */
  readonly #perPoint = { findings: new Map<string, number>(), buckets: new Map<string, number>(), outages: new Map<string, number>() }
  /** Zones that a finding or a bucket uses: they stay known when a new inventory drops them. */
  readonly #usedZones = new Set<string>()
  /** Live observation periods that replaced an earlier one (counted, logged in aggregate by the ingestion). */
  #replacedPeriods = 0
  /** Anonymous occupancy grids by point, oldest period first (ADR 0034). Read-model only: the database keeps them all. */
  #occupancy = new Map<string, StoredOccupancy[]>()
  /** Users that left the full list of known users (least recently seen first). */
  #evictedUsers = 0
  #outages: StoredOutage[] = []
  readonly #healthLog = new Map<string, StoredHealth[]>()
  readonly #samples = new Map<string, TelemetrySample[]>()
  readonly #latestTelemetry = new Map<string, { data: Telemetry, atMs: number }>()

  // ---------------------------------------------------------------- history of users (seed)
  readonly #incidents: StoredIncident[] = []
  readonly #maintenance: Maintenance[] = []
  /** Seed audit, newest first. The live audit is user state (`TowerState.audit`). */
  readonly #seedAudit: StoredAudit[] = []
  /**
   * Initial development scope per user, from `scopes.ndjson` of the seed (never from the text of an audit line). The
   * points were checked against the inventory. `pointScope()` applies it only inside the default scope policy, and a
   * scope that an administrator sets in P9 wins.
   */
  readonly #seedScopes = new Map<string, 'all' | string[]>()
  readonly #knownUsers = new Map<string, KnownUser>()

  // ---------------------------------------------------------------- media of the edge
  readonly #snapshots = new Map<string, { file: string, at: string }>()
  /** Receive time (ms) of each snapshot per camera, newest last. It keeps 2 days and 6000 entries per camera. */
  readonly #snapshotReceipts = new Map<string, number[]>()
  /** Set when the snapshot scheduler starts: from `sinceMs` the app expects one snapshot per camera every `periodMs`. */
  #snapshotSchedule: { sinceMs: number, periodMs: number } | null = null
  readonly #ptzPositions = new Map<string, { panDeg: number, tiltDeg: number, zoom: number }>()

  // ---------------------------------------------------------------- meta
  #seed: SeedInfo | null = null
  /** Time of the newest live message (ms). */
  #liveDataAsOf: number | null = null
  /** Writes refused by a bound or a rule, by reason. */
  readonly #refused: Record<string, number> = {}
  readonly #eventTypes = new Map<string, DatasetEventType>(EVENT_TYPE_CATALOG.map(e => [e.id, { ...e }]))

  // ---------------------------------------------------------------- read-only views of the fields (seam rule B)
  // Only the methods of this class write the fields. Every other file reads them through these getters: a write
  // (also through an alias, a destructuring or a nested field of an element) does not compile.
  get inventory(): ReadonlyMap<string, Readonly<{ data: Inventory, source: DataSource, at: number }>> {
    return this.#inventory
  }

  get zonesById(): ReadonlyMap<string, Readonly<DatasetZone>> {
    return this.#zonesById
  }

  get zones(): readonly Readonly<DatasetZone>[] {
    return this.#zones
  }

  get points(): readonly Readonly<DatasetPoint>[] {
    return this.#points
  }

  get presence(): ReadonlyMap<string, Readonly<PointPresence>> {
    return this.#presence
  }

  get pendingStates(): ReadonlyMap<string, unknown> {
    return this.#pendingStates
  }

  get findings(): readonly Readonly<StoredFinding>[] {
    return this.#findings
  }

  get findingsById(): ReadonlyMap<string, Readonly<StoredFinding>> {
    return this.#findingsById
  }

  get evidence(): ReadonlyMap<string, Readonly<EvidenceRecord>> {
    return this.#evidence
  }

  get replacedPeriods(): number {
    return this.#replacedPeriods
  }

  get evictedUsers(): number {
    return this.#evictedUsers
  }

  get outages(): readonly Readonly<StoredOutage>[] {
    return this.#outages
  }

  get healthLog(): ReadonlyMap<string, readonly Readonly<StoredHealth>[]> {
    return this.#healthLog
  }

  get samples(): ReadonlyMap<string, readonly Readonly<TelemetrySample>[]> {
    return this.#samples
  }

  get latestTelemetry(): ReadonlyMap<string, Readonly<{ data: Telemetry, atMs: number }>> {
    return this.#latestTelemetry
  }

  get incidents(): readonly Readonly<StoredIncident>[] {
    return this.#incidents
  }

  get maintenance(): readonly Readonly<Maintenance>[] {
    return this.#maintenance
  }

  get seedAudit(): readonly Readonly<StoredAudit>[] {
    return this.#seedAudit
  }

  get seedScopes(): ReadonlyMap<string, 'all' | readonly string[]> {
    return this.#seedScopes
  }

  get knownUsers(): ReadonlyMap<string, Readonly<KnownUser>> {
    return this.#knownUsers
  }

  get snapshots(): ReadonlyMap<string, Readonly<{ file: string, at: string }>> {
    return this.#snapshots
  }

  get snapshotReceipts(): ReadonlyMap<string, readonly number[]> {
    return this.#snapshotReceipts
  }

  get snapshotSchedule(): Readonly<{ sinceMs: number, periodMs: number }> | null {
    return this.#snapshotSchedule
  }

  get ptzPositions(): ReadonlyMap<string, Readonly<{ panDeg: number, tiltDeg: number, zoom: number }>> {
    return this.#ptzPositions
  }

  get seed(): Readonly<SeedInfo> | null {
    return this.#seed
  }

  get liveDataAsOf(): number | null {
    return this.#liveDataAsOf
  }

  get refused(): Readonly<Record<string, number>> {
    return this.#refused
  }

  get eventTypes(): ReadonlyMap<string, Readonly<DatasetEventType>> {
    return this.#eventTypes
  }

  get now(): number {
    return towerNow()
  }

  /** Newest data time: the end of the seed or the newest live message. Null without data. */
  get dataAsOfMs(): number | null {
    const seed = this.#seed?.nowMs ?? null
    const live = this.#liveDataAsOf
    if (seed === null) return live
    return live === null ? seed : Math.max(seed, live)
  }

  refuse(reason: string): false {
    this.#refused[reason] = (this.#refused[reason] ?? 0) + 1
    return false
  }

  // ---------------------------------------------------------------- journal of durable changes
  readonly #journal: TowerChange[] = []
  #committed = 0

  /**
   * Notes one durable change for the next commit. The methods of this store call it; the live ingestion calls it for
   * the user state that a machine changes inside an edge message (automatic incidents, zone delivery), so that change
   * commits with its message.
   */
  noteChange(change: TowerChange): void {
    if (this.#committed > 0) return
    if (this.#journal.length >= STORE_LIMITS.journal) {
      this.#journal.shift()
      this.refuse('journal_overflow')
    }
    this.#journal.push(change)
  }

  /** Returns the noted changes in order and empties the journal. */
  drainChanges(): TowerChange[] {
    return this.#journal.splice(0, this.#journal.length)
  }

  /** Changes that wait for a commit (tests and checks). */
  get pendingChanges(): number {
    return this.#journal.length
  }

  /**
   * Persist then apply (machine uploads): runs `apply` without journaling, because its changes are already committed.
   * `apply` is synchronous, so no other write can slip in while the journal is off.
   */
  applyCommitted(apply: () => void): void {
    this.#committed++
    try {
      apply()
    }
    finally {
      this.#committed--
    }
  }

  // ---------------------------------------------------------------- meta
  /** A live message arrived at `receivedMs`. Ephemeral: the newest live time comes back with the next message. */
  noteLiveData(receivedMs: number): void {
    if (this.#liveDataAsOf === null || receivedMs > this.#liveDataAsOf) this.#liveDataAsOf = receivedMs
  }

  setSeedInfo(info: SeedInfo): void {
    this.#seed = info
    this.noteChange({ kind: 'seed.info', now: iso(info.nowMs), generatedAt: iso(info.generatedAtMs), seed: info.seed, windowDays: info.windowDays, loadedAt: iso(info.loadedAtMs), counts: Object.fromEntries(Object.entries(info.counts).map(([k, v]) => [k, { ...v }])) })
  }

  /** Count of one per-point collection. */
  countOf(collection: 'findings' | 'buckets' | 'outages', pointId: string): number {
    return this.#perPoint[collection].get(pointId) ?? 0
  }

  #takeSlot(collection: 'findings' | 'buckets' | 'outages', pointId: string, perPoint: number, global: number, size: number): boolean {
    const n = this.#perPoint[collection].get(pointId) ?? 0
    if (n >= perPoint || size >= global) return false
    this.#perPoint[collection].set(pointId, n + 1)
    return true
  }

  // ---------------------------------------------------------------- inventory
  /**
   * Sets the inventory of a point. A live inventory always replaces the seed; a seed inventory never replaces a
   * live one. Returns false when the store is full.
   */
  setInventory(data: Inventory, source: DataSource, atMs: number): boolean {
    const known = this.#inventory.get(data.pointId)
    if (!known && this.#inventory.size >= STORE_LIMITS.points) return this.refuse('points_full')
    if (known && known.source === 'live' && source === 'seed') return true
    this.#inventory.set(data.pointId, { data, source, at: atMs })
    // Older zones of this point that the new inventory dropped and that no finding or bucket uses leave the store.
    const current = new Set(data.zones.map(z => z.zoneId))
    let zonesOfPoint = 0
    for (const [id, zone] of this.#zonesById) {
      if (zone.pointId !== data.pointId) continue
      if (!current.has(id) && !this.#usedZones.has(id)) this.#zonesById.delete(id)
      else zonesOfPoint++
    }
    for (const zone of data.zones) {
      if (!this.#zonesById.has(zone.zoneId)) {
        if (zonesOfPoint >= STORE_LIMITS.zonesPerPoint || this.#zonesById.size >= STORE_LIMITS.zones) {
          this.refuse('zones_full')
          continue
        }
        zonesOfPoint++
      }
      this.#zonesById.set(zone.zoneId, {
        id: zone.zoneId,
        pointId: data.pointId,
        name: zone.name,
        kind: zone.kind,
        kindLabel: ZONE_KIND_LABELS[zone.kind],
        polygon: zone.polygon.map(([x, y]) => [x, y] as [number, number]),
        cameraIds: [...zone.cameraIds],
        activeEventTypeIds: [...zone.activeEventTypeIds],
        schedule: 'always',
        publishedVersion: Math.max(1, data.zonesVersion),
      })
    }
    this.#rebuildPoints()
    const zones = [...this.#zonesById.values()].filter(z => z.pointId === data.pointId).map(z => structuredClone(z))
    this.noteChange({ kind: 'inventory.set', pointId: data.pointId, source, at: iso(atMs), data: structuredClone(data), zones })
    return true
  }

  #rebuildPoints(): void {
    this.#zones = [...this.#zonesById.values()]
    const list = [...this.#inventory.values()].map(i => i.data).sort((a, b) => a.pointId.localeCompare(b.pointId))
    // Schematic map of P1: the lat/lon of the points scaled into a 620 x 330 box with a margin.
    const lats = list.map(p => p.location.lat)
    const lons = list.map(p => p.location.lon)
    const [minLat, maxLat, minLon, maxLon] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)]
    const spanLon = maxLon - minLon || 1
    const spanLat = maxLat - minLat || 1
    this.#points = list.map(p => ({
      id: p.pointId,
      name: p.name,
      front: p.front,
      activation: p.activatedAt ? 'active' : p.activation === 'not_activated' ? 'go_no_go_pending' : 'available',
      inventoryActivation: p.activation,
      activatedAt: p.activatedAt,
      location: { lat: p.location.lat, lon: p.location.lon },
      mapPosition: {
        x: Math.round(60 + ((p.location.lon - minLon) / spanLon) * 500),
        y: Math.round(40 + ((maxLat - p.location.lat) / spanLat) * 250),
      },
      modelVersion: p.modelVersion,
      rulesVersion: p.rulesVersion,
    }))
  }

  /** Current zones of a point (the zones of its inventory). */
  currentZones(pointId: string): DatasetZone[] {
    const ids = new Set(this.#inventory.get(pointId)?.data.zones.map(z => z.zoneId) ?? [])
    return this.#zones.filter(z => ids.has(z.id))
  }

  /** A point is known when an inventory (seed or live) says so. */
  knowsPoint(pointId: string): boolean {
    return this.#inventory.has(pointId)
  }

  /** The point is operating or was activated: it may send findings and observations. */
  isActivated(pointId: string): boolean {
    const inv = this.#inventory.get(pointId)?.data
    return !!inv && inv.activatedAt !== null && inv.activation !== 'not_activated'
  }

  /** Presence of a point (created on first use). Read it here; change it only with the presence methods below. */
  presenceOf(pointId: string): Readonly<PointPresence> {
    return this.#presenceOf(pointId)
  }

  #presenceOf(pointId: string): PointPresence {
    let p = this.#presence.get(pointId)
    if (!p) {
      p = { pointId, live: false, connected: true, lastSignalMs: 0, stateTimeMs: 0, state: null, queuedEvents: 0, cameras: new Map(), health: new Map(), published: null, incidents: new Map(), openOutage: null }
      this.#presence.set(pointId, p)
    }
    return p
  }

  // ---------------------------------------------------------------- restore from the database (persistence/sql/load.ts)
  // A load builds a new store inside `applyCommitted` (nothing is journaled). Most rows go through the normal methods;
  // these three restore what no normal method can set from a stored row.

  /**
   * An older zone of a point that a stored finding or observation still uses (the current zones come with
   * `setInventory`). Same bounds as `setInventory`. False when it is refused or already known.
   */
  restoreZone(zone: DatasetZone): boolean {
    if (this.#zonesById.has(zone.id)) return false
    let zonesOfPoint = 0
    for (const z of this.#zonesById.values()) if (z.pointId === zone.pointId) zonesOfPoint++
    if (zonesOfPoint >= STORE_LIMITS.zonesPerPoint || this.#zonesById.size >= STORE_LIMITS.zones) return this.refuse('zones_full')
    this.#zonesById.set(zone.id, structuredClone(zone))
    this.#zones = [...this.#zonesById.values()]
    return true
  }

  /** The stored evidence record of a finding: announced kinds, expected files and stored files (no upload in progress). */
  restoreEvidence(findingId: string, record: Pick<EvidenceRecord, 'announced' | 'expected' | 'stored'>): void {
    this.#evidence.set(findingId, { announced: new Set(record.announced), expected: { ...record.expected }, stored: { ...record.stored }, uploading: new Set() })
  }

  /** The highest finding number given out (`tower.counter`): the next code continues after it, never before. */
  restoreFindingCode(lastUsed: number): void {
    if (Number.isSafeInteger(lastUsed) && lastUsed >= this.#nextCode) this.#nextCode = lastUsed + 1
  }

  // ---------------------------------------------------------------- presence (ephemeral: never journaled)
  updatePresence(pointId: string, patch: PresencePatch): Readonly<PointPresence> {
    return Object.assign(this.#presenceOf(pointId), patch)
  }

  setCameraOnline(pointId: string, cameraId: string, online: boolean): void {
    this.#presenceOf(pointId).cameras.set(cameraId, online)
  }

  /** Latest health of one component or camera (`key`: `component:cameraId`). */
  setPresenceHealth(pointId: string, key: string, health: Health): void {
    this.#presenceOf(pointId).health.set(key, health)
  }

  /** The open automatic incident of a health key, or null when it is resolved. */
  setHealthIncident(pointId: string, key: string, incidentId: string | null): void {
    const incidents = this.#presenceOf(pointId).incidents
    if (incidentId === null) incidents.delete(key)
    else incidents.set(key, incidentId)
  }

  setLatestTelemetry(pointId: string, data: Telemetry, atMs: number): void {
    this.#latestTelemetry.set(pointId, { data, atMs })
  }

  setPtzPosition(cameraId: string, position: { panDeg: number, tiltDeg: number, zoom: number }): void {
    this.#ptzPositions.set(cameraId, position)
  }

  // ---------------------------------------------------------------- snapshots
  /** The newest verified snapshot file of a camera. */
  setSnapshot(cameraId: string, file: string, at: string): void {
    this.#snapshots.set(cameraId, { file, at })
    this.noteChange({ kind: 'snapshot.stored', cameraId, file, at })
  }

  /** Counts a received snapshot (P4, IND-24). It keeps the last 2 days, at most 6000 per camera. */
  addSnapshotReceipt(cameraId: string, nowMs: number): void {
    const list = this.#snapshotReceipts.get(cameraId) ?? []
    list.push(nowMs)
    while (list.length > RECEIPT_MAX || (list[0] !== undefined && list[0] < nowMs - RECEIPT_KEEP_MS)) list.shift()
    this.#snapshotReceipts.set(cameraId, list)
    this.noteChange({ kind: 'snapshot.receipt', cameraId, at: iso(nowMs) })
  }

  /** The snapshot scheduler started: from `sinceMs` the app expects one snapshot per camera every `periodMs`. */
  setSnapshotSchedule(schedule: { sinceMs: number, periodMs: number }): void {
    this.#snapshotSchedule = { ...schedule }
    this.noteChange({ kind: 'snapshot.schedule', since: iso(schedule.sinceMs), periodMs: schedule.periodMs })
  }

  // ---------------------------------------------------------------- findings
  /** Next human code (`H-00001`). Seed findings get theirs in capture order; live findings continue after them. */
  nextCode(): string {
    return `H-${String(this.#nextCode++).padStart(5, '0')}`
  }

  /** `eventId`: id of the CloudEvent of a live finding (it goes into the journal only). Null for the seed and a load. */
  addFinding(finding: StoredFinding, eventId: string | null = null): boolean {
    if (this.#findingsById.has(finding.id)) return this.refuse('finding_duplicate')
    if (!this.#takeSlot('findings', finding.pointId, STORE_LIMITS.findingsPerPoint, STORE_LIMITS.findings, this.#findingsById.size)) return this.refuse('findings_full')
    this.#usedZones.add(finding.zoneId)
    this.#findings.push(finding)
    this.#findingsById.set(finding.id, finding)
    const n = Number(CODE.exec(finding.code)?.[1] ?? 0)
    if (n >= this.#nextCode) this.#nextCode = n + 1
    this.noteChange({ kind: 'finding.added', finding: structuredClone(finding), eventId })
    return true
  }

  /** The end of a live event, with the route of the person when the edge sent it. False when the finding is unknown or already closed. */
  closeFinding(findingId: string, closedAt: string, path: FindingPathPoint[] = []): boolean {
    const finding = this.#findingsById.get(findingId)
    if (!finding || finding.closedAt !== null) return false
    finding.closedAt = closedAt
    if (path.length) finding.path = path
    this.noteChange({ kind: 'finding.closed', findingId, closedAt, path: path.length ? structuredClone(path) : null })
    return true
  }

  /** Evidence record of a finding (created on first use). Read it here; change it only with the evidence methods below. */
  evidenceOf(findingId: string): Readonly<EvidenceRecord> {
    return this.#evidenceOf(findingId)
  }

  #evidenceOf(findingId: string): EvidenceRecord {
    let e = this.#evidence.get(findingId)
    if (!e) {
      e = { announced: new Set(), expected: {}, stored: {}, uploading: new Set() }
      this.#evidence.set(findingId, e)
    }
    return e
  }

  #evidenceChange(findingId: string): EvidenceRecordChange {
    const e = this.#evidenceOf(findingId)
    return { kind: 'evidence.record', findingId, announced: [...e.announced], expected: { ...e.expected }, stored: { ...e.stored } }
  }

  /** Kinds that a finding announced in its descriptor. */
  announceEvidence(findingId: string, kinds: readonly ('thumbnail' | 'clip')[]): void {
    if (!kinds.length) return
    const e = this.#evidenceOf(findingId)
    for (const kind of kinds) e.announced.add(kind)
    this.noteChange(this.#evidenceChange(findingId))
  }

  /**
   * The file that an upload of `kind` must match (a manifest or an `evidence.fetch` response). False when the kind is
   * already stored: a stored file is final. A manifest also announces the kind.
   */
  expectEvidence(findingId: string, kind: 'thumbnail' | 'clip', expectation: EvidenceExpectation): boolean {
    const e = this.#evidenceOf(findingId)
    if (e.stored[kind]) return false
    e.expected[kind] = expectation
    if (expectation.source === 'manifest') e.announced.add(kind)
    this.noteChange(this.#evidenceChange(findingId))
    return true
  }

  /**
   * A verified upload. `expected` is the expectation that the file matched. A file of `evidence.fetch` brings the boxes,
   * the frame and the clip length of its own render, in the same step (see `markStored` in edge/live.ts). `finding`
   * must be the record of this store (`findingsById`), never a copy.
   */
  markEvidenceStored(finding: StoredFinding, kind: 'thumbnail' | 'clip', file: string, at: string, expected: EvidenceExpectation): void {
    const [record, result] = this.evidenceStoredChanges(finding, kind, file, at, expected)
    const evidence = this.#evidenceOf(finding.id)
    evidence.stored[kind] = record.stored[kind]
    evidence.expected[kind] = expected
    finding.evidence = result.evidence
    finding.frame = result.frame
    this.noteChange(this.#evidenceChange(finding.id))
    this.noteChange({ ...result, evidence: structuredClone(result.evidence) })
  }

  /**
   * The changes of a verified upload, WITHOUT applying them: the record of the finding with the stored file, and the
   * evidence fields of the finding after it. `markEvidenceStored` applies exactly these values. A machine upload
   * commits them first (persist then apply).
   */
  evidenceStoredChanges(finding: StoredFinding, kind: 'thumbnail' | 'clip', file: string, at: string, expected: EvidenceExpectation): [EvidenceRecordChange, FindingEvidenceResult] {
    const record = this.#evidenceChange(finding.id)
    record.stored[kind] = { file, at }
    // The expectation of a stored kind is the one its file matched (a later response may have replaced it meanwhile):
    // an idempotent repeat of the stored file is checked against its own hash.
    record.expected[kind] = expected
    const evidence = { ...finding.evidence }
    let frame = finding.frame
    if (expected.source === 'fetch') {
      if (kind === 'clip' && expected.durationMs) evidence.clipSeconds = Math.round(expected.durationMs / 1000)
      const render = expected.render
      if (render && (kind === 'thumbnail' || evidence.boxes.length === 0)) {
        evidence.boxes = render.boxes
        frame = render.frame
      }
    }
    if (finding.source === 'live') evidence.complete = record.announced.every(k => record.stored[k] !== undefined)
    return [record, { kind: 'finding.evidence', findingId: finding.id, evidence, frame }]
  }

  /** A stored file left the folder (budget of fetched files). Only when it is still the stored file of that kind. */
  forgetStoredEvidence(findingId: string, kind: 'thumbnail' | 'clip', file: string): boolean {
    const e = this.#evidence.get(findingId)
    if (e?.stored[kind]?.file !== file) return false
    if (kind === 'clip') delete e.stored.clip
    else delete e.stored.thumbnail
    this.noteChange(this.#evidenceChange(findingId))
    return true
  }

  /** Marks an upload in progress (ephemeral). False when one is already in progress for that kind. */
  beginEvidenceUpload(findingId: string, kind: 'thumbnail' | 'clip'): boolean {
    const e = this.#evidenceOf(findingId)
    if (e.uploading.has(kind)) return false
    e.uploading.add(kind)
    return true
  }

  endEvidenceUpload(findingId: string, kind: 'thumbnail' | 'clip'): void {
    this.#evidence.get(findingId)?.uploading.delete(kind)
  }

  // ---------------------------------------------------------------- observations
  /**
   * Merges a period of observations into its hour bucket (zone + hour of `periodStart`). Idempotent: the same zone
   * and `periodStart` again replaces the first one. A period that overlaps another period of the bucket with another
   * start is refused (`observations_overlap`): it would count the same people twice.
   * A live period (`source: 'live'`) may replace only a live period that started less than `LIVE_REPLACE_WINDOW_MS`
   * before `nowMs` (a retry or a correction). It never replaces a period of the seed. Else: `stale`, refused.
   */
  mergeObservations(o: Observations, options: { source?: DataSource, nowMs?: number } = {}): MergeOutcome {
    const source = options.source ?? 'seed'
    const startMs = Date.parse(o.periodStart)
    const endMs = Date.parse(o.periodEnd)
    const hourMs = Math.floor(startMs / HOUR) * HOUR
    const key = `${o.zoneId}|${hourMs}`
    const existing = this.#buckets.get(key)
    const previous = existing?.parts.get(startMs)
    if (previous && source === 'live' && (previous.source === 'seed' || startMs < (options.nowMs ?? this.now) - LIVE_REPLACE_WINDOW_MS)) {
      this.refuse(previous.source === 'seed' ? 'observations_seed_period' : 'observations_stale')
      return 'stale'
    }
    let bucket = existing
    if (!bucket) {
      if (!this.#takeSlot('buckets', o.pointId, STORE_LIMITS.bucketsPerPoint, STORE_LIMITS.buckets, this.#buckets.size)) {
        this.refuse('buckets_full')
        return 'full'
      }
      bucket = { pointId: o.pointId, zoneId: o.zoneId, hourStart: iso(hourMs), shift: shiftOf(hourMs), condition: o.condition, observations: 0, compliant: 0, noHelmet: 0, noVest: 0, dataGap: false, parts: new Map() }
      this.#buckets.set(key, bucket)
      this.#usedZones.add(o.zoneId)
      this.#bucketList = null
    }
    const replaced = previous !== undefined
    if (replaced && source === 'live') this.#replacedPeriods++
    if (!replaced) {
      for (const [s, part] of bucket.parts) {
        if (startMs < part.endMs && s < endMs) {
          this.refuse('observations_overlap')
          return 'overlap'
        }
      }
      if (bucket.parts.size >= STORE_LIMITS.partsPerBucket) {
        this.refuse('bucket_parts_full')
        return 'full'
      }
    }
    bucket.parts.set(startMs, { endMs, observations: o.observations, compliant: o.compliant, noHelmet: o.noHelmet, noVest: o.noVest, dataGap: o.dataGap, condition: o.condition, source })
    let observations = 0
    let compliant = 0
    let noHelmet = 0
    let noVest = 0
    let gap = false
    let latest = -Infinity
    for (const [s, part] of bucket.parts) {
      observations += part.observations
      compliant += part.compliant
      noHelmet += part.noHelmet
      noVest += part.noVest
      gap ||= part.dataGap
      // The condition of the hour is the condition of its newest period.
      if (s > latest) {
        latest = s
        bucket.condition = part.condition
      }
    }
    Object.assign(bucket, { observations, compliant, noHelmet, noVest, dataGap: gap })
    this.noteChange({
      kind: 'bucket.upsert',
      pointId: o.pointId,
      zoneId: o.zoneId,
      hourStart: bucket.hourStart,
      period: { start: iso(startMs), end: iso(endMs), observations: o.observations, compliant: o.compliant, noHelmet: o.noHelmet, noVest: o.noVest, dataGap: o.dataGap, condition: o.condition, source, occupancy: o.occupancy ? structuredClone(o.occupancy) : null },
    })
    if (o.occupancy) this.#addOccupancy(o.pointId, { ...structuredClone(o.occupancy), startMs, endMs }, options.nowMs ?? this.now)
    return replaced ? 'replaced' : 'merged'
  }

  /** Keeps the grid of a period (a retry of the same period replaces it). Grids older than the window are not kept. */
  #addOccupancy(pointId: string, grid: StoredOccupancy, nowMs: number): void {
    const cutoff = nowMs - OCCUPANCY_MAX_HOURS * HOUR
    if (grid.endMs < cutoff) return
    const list = this.#occupancy.get(pointId) ?? []
    const at = list.findIndex(g => g.startMs === grid.startMs && g.cameraId === grid.cameraId)
    if (at >= 0) list[at] = grid
    else {
      list.push(grid)
      if (list.length > 1 && list[list.length - 2]!.startMs > grid.startMs) list.sort((a, b) => a.startMs - b.startMs)
    }
    while (list.length && list[0]!.endMs < cutoff) list.shift()
    if (list.length > STORE_LIMITS.occupancyPerPoint) {
      list.splice(0, list.length - STORE_LIMITS.occupancyPerPoint)
      this.refuse('occupancy_full')
    }
    this.#occupancy.set(pointId, list)
  }

  /** The grids kept per point, oldest period first (read only; the parity tests compare it after a load). */
  get occupancy(): ReadonlyMap<string, readonly StoredOccupancy[]> {
    return this.#occupancy
  }

  /**
   * Sum of the occupancy grids of the periods that touch `[fromMs, toMs]`, for one camera and the grid of its newest
   * period (a change of camera or of grid size starts a new series: the old grids are not mixed in). Each camera of a
   * point has its own grid and its own frame: grids of 2 cameras are never added together. Without `cameraId` the camera
   * is the one of the newest period (on a tie, the first by id, so the answer does not flip between 2 cameras that close
   * their period together). Null without any grid.
   */
  occupancyOf(pointId: string, fromMs: number, toMs: number, cameraId?: string): { cameraId: string, cols: number, rows: number, frame: { width: number, height: number }, cells: number[], periods: number } | null {
    const grids = this.#occupancyGrids(pointId, fromMs, toMs).filter(g => cameraId === undefined || g.cameraId === cameraId)
    const newest = grids.reduce<StoredOccupancy | undefined>((best, g) => (!best || g.startMs > best.startMs || (g.startMs === best.startMs && g.cameraId < best.cameraId) ? g : best), undefined)
    if (!newest) return null
    const same = grids.filter(g => g.cameraId === newest.cameraId && g.cols === newest.cols && g.rows === newest.rows)
    const cells = new Array<number>(newest.cols * newest.rows).fill(0)
    for (const grid of same) grid.cells.forEach((count, index) => { cells[index]! += count })
    return { cameraId: newest.cameraId, cols: newest.cols, rows: newest.rows, frame: newest.frame, cells, periods: same.length }
  }

  /** Cameras of the point that have an occupancy grid in `[fromMs, toMs]`, by id (the heat map card offers one per camera). */
  occupancyCameras(pointId: string, fromMs: number, toMs: number): string[] {
    const ids = new Set(this.#occupancyGrids(pointId, fromMs, toMs).map(g => g.cameraId))
    return [...ids].sort()
  }

  /** Grids of the range. Never of a PTZ: its view moves, so a cell of its frame is not a place (older edges send it). */
  #occupancyGrids(pointId: string, fromMs: number, toMs: number): StoredOccupancy[] {
    const ptz = new Set(this.#inventory.get(pointId)?.data.cameras.filter(c => c.role === 'ptz').map(c => c.cameraId))
    return (this.#occupancy.get(pointId) ?? []).filter(g => g.endMs > fromMs && g.startMs <= toMs && !ptz.has(g.cameraId))
  }

  /** Hour buckets as an array (cached until the next new bucket). */
  get buckets(): StoredBucket[] {
    this.#bucketList ??= [...this.#buckets.values()]
    return this.#bucketList
  }

  // ---------------------------------------------------------------- outages, health, telemetry
  /** Adds an outage. It gets a random id when it has none (the same object: the caller may keep it as the open outage). */
  addOutage(outage: NewOutage): boolean {
    if (!this.#takeSlot('outages', outage.pointId, STORE_LIMITS.outagesPerPoint, STORE_LIMITS.outages, this.#outages.length)) return this.refuse('outages_full')
    outage.id ??= randomUUID()
    const stored = outage as StoredOutage
    this.#outages.push(stored)
    this.noteChange({ kind: 'outage.added', outage: { ...stored } })
    return true
  }

  /** Sets the end of an open outage of this store. False when it is not open. */
  closeOutage(outage: StoredOutage, end: string): boolean {
    if (outage.end !== null) return false
    outage.end = end
    this.noteChange({ kind: 'outage.closed', outageId: outage.id, pointId: outage.pointId, end })
    return true
  }

  /** CloudEvent id of each live health entry of `#healthLog`. An entry that leaves the log leaves this map with it. */
  readonly #healthEventIds = new WeakMap<StoredHealth, string>()

  /**
   * `eventId`: id of the CloudEvent of a live health message (the key of a later database). Null for the seed.
   * False, and nothing changes, when the log of the point already holds that event: a redelivery after a reload from
   * the database (ADR 0025 section 3, point 5).
   */
  addHealth(h: StoredHealth, eventId: string | null = null): boolean {
    const list = this.#healthLog.get(h.pointId) ?? []
    if (eventId !== null && list.some(known => this.#healthEventIds.get(known) === eventId)) return false
    if (eventId !== null) this.#healthEventIds.set(h, eventId)
    list.push(h)
    if (list.length > STORE_LIMITS.healthPerPoint) list.splice(0, list.length - STORE_LIMITS.healthPerPoint)
    this.#healthLog.set(h.pointId, list)
    this.noteChange({ kind: 'health.added', eventId, health: { ...h } })
    return true
  }

  /** Adds a telemetry sample in time order. One sample per minute: a newer one in the same minute replaces it. */
  addSample(pointId: string, incoming: TelemetrySample): void {
    const list = this.#samples.get(pointId) ?? []
    const at = Date.parse(incoming.at)
    const last = list.at(-1)
    let sample = incoming
    let kept = true
    if (last && Math.floor(Date.parse(last.at) / 60_000) === Math.floor(at / 60_000)) {
      // The edge sends one sample every 10 s. The frames of the samples of one minute add up: the kept sample counts the minute.
      sample = { ...incoming, framesVideo: addFrames(last.framesVideo, incoming.framesVideo), framesAnalyzed: addFrames(last.framesAnalyzed, incoming.framesAnalyzed) }
      list[list.length - 1] = sample
    }
    else if (!last || Date.parse(last.at) < at) list.push(sample)
    else kept = false
    if (list.length > STORE_LIMITS.samplesPerPoint) list.splice(0, list.length - STORE_LIMITS.samplesPerPoint)
    this.#samples.set(pointId, list)
    if (kept) this.noteChange({ kind: 'sample.upsert', pointId, sample: { ...sample } })
  }

  // ---------------------------------------------------------------- history of users
  addSeedIncident(incident: StoredIncident): boolean {
    if (this.#incidents.length >= STORE_LIMITS.seedIncidents) return this.refuse('incidents_full')
    this.#incidents.push(incident)
    this.noteChange({ kind: 'seed.incident.added', incident: structuredClone(incident) })
    return true
  }

  addMaintenance(m: Maintenance): boolean {
    if (this.#maintenance.length >= STORE_LIMITS.maintenance) return this.refuse('maintenance_full')
    this.#maintenance.push(m)
    this.noteChange({ kind: 'maintenance.added', maintenance: { ...m } })
    return true
  }

  addSeedAudit(entry: StoredAudit): boolean {
    if (this.#seedAudit.length >= STORE_LIMITS.seedAudit) return this.refuse('audit_full')
    this.#seedAudit.push(entry)
    this.noteChange({ kind: 'seed.audit.added', entry: structuredClone(entry) })
    return true
  }

  /** Initial development scope of a user (`scopes.ndjson` of the seed, points already checked). */
  setSeedScope(sub: string, scope: 'all' | string[]): void {
    this.#seedScopes.set(sub, scope)
    this.noteChange({ kind: 'seed.scope.set', sub, scope: scope === 'all' ? 'all' : [...scope] })
  }

  /**
   * Records a user of the app (seed actor or session). Roles of a session replace the roles of the seed.
   * When the list is full, a new user takes the place of the user seen least recently that is not an actor of the seed,
   * has no initial scope of the seed and is not `pinned` (a user with a scope set in P9). Refused only when every user
   * is kept.
   *
   * Returns true when something material changed: a new user, another name, other roles, the seed mark, or a last visit
   * older than `KNOWN_USER_SEEN_STEP_MS`. Only a material change is journaled (`known-user.noted`), and only with
   * `journal` (default true). A request path passes `journal: false` and commits the change by itself (`pointScope()`).
   */
  noteUser(user: UserRef, roles: string[] | null, seenAt: string | null, options: { seed?: boolean, pinned?: (sub: string) => boolean, journal?: boolean } = {}): boolean {
    const known = this.#knownUsers.get(user.sub)
    if (!known && this.#knownUsers.size >= STORE_LIMITS.users && !this.#evictUser(options.pinned)) {
      this.refuse('users_full')
      return false
    }
    const next: KnownUser = {
      sub: user.sub,
      name: user.name,
      initials: user.initials,
      roles: roles ?? known?.roles ?? [],
      lastSeenAt: seenAt ?? known?.lastSeenAt ?? null,
      seed: (known?.seed ?? false) || options.seed === true,
    }
    this.#knownUsers.set(user.sub, next)
    // The last visit that went out as a change: a user who comes back every minute is written every 5 min, not never.
    const noted = this.#notedSeen.get(user.sub)
    const seenMs = next.lastSeenAt === null ? null : Date.parse(next.lastSeenAt)
    const material = !known
      || known.name !== next.name
      || known.initials !== next.initials
      || known.seed !== next.seed
      || known.roles.join(',') !== next.roles.join(',')
      || (seenMs !== null && (noted === undefined || seenMs - noted >= KNOWN_USER_SEEN_STEP_MS))
    if (!material) return false
    if (seenMs !== null) this.#notedSeen.set(user.sub, seenMs)
    if (options.journal !== false) this.noteChange({ kind: 'known-user.noted', user: { ...next, roles: [...next.roles] } })
    return true
  }

  /** Last visit (ms) of each known user that went out as a `known-user.noted` change. Same keys as `knownUsers`. */
  readonly #notedSeen = new Map<string, number>()

  #evictUser(pinned?: (sub: string) => boolean): boolean {
    let oldest: KnownUser | null = null
    for (const u of this.#knownUsers.values()) {
      if (u.seed || this.#seedScopes.has(u.sub) || pinned?.(u.sub)) continue
      if (!oldest || (u.lastSeenAt ?? '') < (oldest.lastSeenAt ?? '')) oldest = u
    }
    if (!oldest) return false
    this.#knownUsers.delete(oldest.sub)
    this.#notedSeen.delete(oldest.sub)
    this.#evictedUsers++
    return true
  }
}

let current: TowerStore | null = null

/** The store of this server process. */
export function towerStore(): TowerStore {
  current ??= new TowerStore()
  return current
}

/** Tests: a new empty store. Only the tests folder calls it. */
export function replaceTowerStore(store: TowerStore | null): void {
  current = store
}

const swapListeners = new Set<() => void>()

/** Runs after a seed reload swapped the store (bounded: one listener per module that keeps per-store state). */
export function onTowerStoreSwapped(listener: () => void): void {
  swapListeners.add(listener)
}

/**
 * A seed reload: the new store replaces the current one, then every listener runs. The open SSE streams close (they
 * reconnect and check the scope again) and the evidence fetches of the old store are forgotten. Nothing else keeps a
 * reference to the old store, so the garbage collector frees it.
 */
export function swapTowerStore(next: TowerStore): void {
  current = next
  for (const listener of swapListeners) {
    try {
      listener()
    }
    catch {
      // A listener never stops the swap.
    }
  }
}
