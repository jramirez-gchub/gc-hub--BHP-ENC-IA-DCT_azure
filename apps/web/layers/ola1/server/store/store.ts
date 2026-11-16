// The in-memory store of the Ola 1 layer (ADR 0020). It is the seam for the future database: ADR 0013 still says
// "no database", so everything lives in memory and a restart loses it (the seed loads again).
//
// Three kinds of data:
// 1. What the edges send: the development seed (history, loaded once) and the live ingestion (server/edge).
// 2. What the users create: decisions, notes, audit, incidents, zones, rules, schedules, scopes (`Ola1State`,
//    server/utils/ola1-data.ts). It overlays the records of this store.
// 3. What the views compute from 1 and 2 (server/utils/ola1-*.ts).
//
// Rules of this interface:
// - Views read the fields. Only the methods change them. A database implementation keeps the same methods.
// - Every collection has a bound (`STORE_LIMITS`). Over the bound a write is refused and counted (`refused`), never
//   grown without limit. A collection that the edges feed has a bound PER POINT, and the global bound is the number of
//   points times that bound: a bad edge of one point can fill only the share of its own point.
// - Times are real (ms since the epoch). The clock is injectable (`setOla1Clock`): the tests use the `now` of the
//   frozen seed bundle.
import type { EdgeState, Health, Inventory, Observations, Telemetry } from '@gchub/edge-contract'
import type {
  DatasetBucket,
  DatasetEventType,
  DatasetFinding,
  DatasetOutage,
  DatasetPoint,
  DatasetZone,
} from '../../shared/ola1-compute'
import { HOUR, shiftOf } from '../../shared/ola1-compute'
import type { Incident, Maintenance, PointStatus, TelemetrySample, UserRef } from '../../shared/ola1'
import { ZONE_KIND_LABELS } from '../../shared/ola1'
import { EVENT_TYPE_CATALOG } from '../../shared/ola1-catalog'

/**
 * Bounds of every collection (documented in docs/dashboards/ola1/04_contrato_api.md §8). They cover 60 days of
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
} as const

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
  /** Live findings only: what the ingestion noted (trace of P2). */
  live?: { receivedMs: number, capturedAtEdge: string | null, clockSkewSeconds: number | null, zoneSource: 'event' | 'default' | 'unknown_zone' }
}

export interface StoredOutage extends DatasetOutage {
  source: 'seed' | 'derived'
}

export interface StoredBucket extends DatasetBucket {
  /** Periods merged into this hour, by start (ms). The same period twice replaces itself: no double count. */
  parts: Map<number, { endMs: number, observations: number, compliant: number, noHelmet: number, noVest: number, dataGap: boolean, condition: DatasetBucket['condition'], source: DataSource }>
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

/** Presence of the edge of a point. The status of the point comes from it (server/utils/ola1-points.ts). */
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
  windowDays: number
  loadedAtMs: number
  /** Lines loaded and refused per file. */
  counts: Record<string, { loaded: number, invalid: number }>
}

let clock: (() => number) | null = null
/** Injectable clock. `null` goes back to the real clock. Tests only set it to the `now` of the frozen bundle. */
export function setOla1Clock(fn: (() => number) | null): void {
  clock = fn
}
export function ola1Now(): number {
  return clock ? clock() : Date.now()
}

const iso = (ms: number) => new Date(ms).toISOString()
const CODE = /^H-(\d{1,6})$/

export class Ola1Store {
  // ---------------------------------------------------------------- points and zones (inventory)
  readonly inventory = new Map<string, { data: Inventory, source: DataSource, at: number }>()
  /** Every zone seen in an inventory (current and older ones), by id. Historic data keeps its zone name. */
  readonly zonesById = new Map<string, DatasetZone>()
  zones: DatasetZone[] = []
  points: DatasetPoint[] = []
  readonly presence = new Map<string, PointPresence>()
  /** State messages of a point without inventory yet (applied when it arrives). */
  readonly pendingStates = new Map<string, unknown>()

  // ---------------------------------------------------------------- findings and evidence
  findings: StoredFinding[] = []
  readonly findingsById = new Map<string, StoredFinding>()
  readonly evidence = new Map<string, EvidenceRecord>()
  #nextCode = 1

  // ---------------------------------------------------------------- observations, outages, health, telemetry
  readonly #buckets = new Map<string, StoredBucket>()
  #bucketList: StoredBucket[] | null = null
  /** Count per point of the collections that the edges feed (bounds per point). */
  readonly #perPoint = { findings: new Map<string, number>(), buckets: new Map<string, number>(), outages: new Map<string, number>() }
  /** Zones that a finding or a bucket uses: they stay known when a new inventory drops them. */
  readonly #usedZones = new Set<string>()
  /** Live observation periods that replaced an earlier one (counted, logged in aggregate by the ingestion). */
  replacedPeriods = 0
  /** Users that left the full list of known users (least recently seen first). */
  evictedUsers = 0
  outages: StoredOutage[] = []
  readonly healthLog = new Map<string, StoredHealth[]>()
  readonly samples = new Map<string, TelemetrySample[]>()
  readonly latestTelemetry = new Map<string, { data: Telemetry, atMs: number }>()

  // ---------------------------------------------------------------- history of users (seed)
  readonly incidents: StoredIncident[] = []
  readonly maintenance: Maintenance[] = []
  /** Seed audit, newest first. The live audit is user state (`Ola1State.audit`). */
  readonly seedAudit: StoredAudit[] = []
  /**
   * Initial development scope per user, from `scopes.ndjson` of the seed (never from the text of an audit line). The
   * points were checked against the inventory. `pointScope()` applies it only inside the default scope policy, and a
   * scope that an administrator sets in P9 wins.
   */
  readonly seedScopes = new Map<string, 'all' | string[]>()
  readonly knownUsers = new Map<string, KnownUser>()

  // ---------------------------------------------------------------- media of the edge
  readonly snapshots = new Map<string, { file: string, at: string }>()
  /** Receive time (ms) of each snapshot per camera, newest last. It keeps 2 days and 6000 entries per camera. */
  readonly snapshotReceipts = new Map<string, number[]>()
  /** Set when the snapshot scheduler starts: from `sinceMs` the app expects one snapshot per camera every `periodMs`. */
  snapshotSchedule: { sinceMs: number, periodMs: number } | null = null
  readonly ptzPositions = new Map<string, { panDeg: number, tiltDeg: number, zoom: number }>()

  // ---------------------------------------------------------------- meta
  seed: SeedInfo | null = null
  /** Time of the newest live message (ms). */
  liveDataAsOf: number | null = null
  /** Writes refused by a bound or a rule, by reason. */
  readonly refused: Record<string, number> = {}
  readonly eventTypes = new Map<string, DatasetEventType>(EVENT_TYPE_CATALOG.map(e => [e.id, { ...e }]))

  get now(): number {
    return ola1Now()
  }

  /** Newest data time: the end of the seed or the newest live message. Null without data. */
  get dataAsOfMs(): number | null {
    const seed = this.seed?.nowMs ?? null
    const live = this.liveDataAsOf
    if (seed === null) return live
    return live === null ? seed : Math.max(seed, live)
  }

  refuse(reason: string): false {
    this.refused[reason] = (this.refused[reason] ?? 0) + 1
    return false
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
    const known = this.inventory.get(data.pointId)
    if (!known && this.inventory.size >= STORE_LIMITS.points) return this.refuse('points_full')
    if (known && known.source === 'live' && source === 'seed') return true
    this.inventory.set(data.pointId, { data, source, at: atMs })
    // Older zones of this point that the new inventory dropped and that no finding or bucket uses leave the store.
    const current = new Set(data.zones.map(z => z.zoneId))
    let zonesOfPoint = 0
    for (const [id, zone] of this.zonesById) {
      if (zone.pointId !== data.pointId) continue
      if (!current.has(id) && !this.#usedZones.has(id)) this.zonesById.delete(id)
      else zonesOfPoint++
    }
    for (const zone of data.zones) {
      if (!this.zonesById.has(zone.zoneId)) {
        if (zonesOfPoint >= STORE_LIMITS.zonesPerPoint || this.zonesById.size >= STORE_LIMITS.zones) {
          this.refuse('zones_full')
          continue
        }
        zonesOfPoint++
      }
      this.zonesById.set(zone.zoneId, {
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
    return true
  }

  #rebuildPoints(): void {
    this.zones = [...this.zonesById.values()]
    const list = [...this.inventory.values()].map(i => i.data).sort((a, b) => a.pointId.localeCompare(b.pointId))
    // Schematic map of P1: the lat/lon of the points scaled into a 620 x 330 box with a margin.
    const lats = list.map(p => p.location.lat)
    const lons = list.map(p => p.location.lon)
    const [minLat, maxLat, minLon, maxLon] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)]
    const spanLon = maxLon - minLon || 1
    const spanLat = maxLat - minLat || 1
    this.points = list.map(p => ({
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
    const ids = new Set(this.inventory.get(pointId)?.data.zones.map(z => z.zoneId) ?? [])
    return this.zones.filter(z => ids.has(z.id))
  }

  /** A point is known when an inventory (seed or live) says so. */
  knowsPoint(pointId: string): boolean {
    return this.inventory.has(pointId)
  }

  /** The point is operating or was activated: it may send findings and observations. */
  isActivated(pointId: string): boolean {
    const inv = this.inventory.get(pointId)?.data
    return !!inv && inv.activatedAt !== null && inv.activation !== 'not_activated'
  }

  presenceOf(pointId: string): PointPresence {
    let p = this.presence.get(pointId)
    if (!p) {
      p = { pointId, live: false, connected: true, lastSignalMs: 0, stateTimeMs: 0, state: null, queuedEvents: 0, cameras: new Map(), health: new Map(), published: null, incidents: new Map(), openOutage: null }
      this.presence.set(pointId, p)
    }
    return p
  }

  // ---------------------------------------------------------------- findings
  /** Next human code (`H-00001`). Seed findings get theirs in capture order; live findings continue after them. */
  nextCode(): string {
    return `H-${String(this.#nextCode++).padStart(5, '0')}`
  }

  addFinding(finding: StoredFinding): boolean {
    if (this.findingsById.has(finding.id)) return this.refuse('finding_duplicate')
    if (!this.#takeSlot('findings', finding.pointId, STORE_LIMITS.findingsPerPoint, STORE_LIMITS.findings, this.findingsById.size)) return this.refuse('findings_full')
    this.#usedZones.add(finding.zoneId)
    this.findings.push(finding)
    this.findingsById.set(finding.id, finding)
    const n = Number(CODE.exec(finding.code)?.[1] ?? 0)
    if (n >= this.#nextCode) this.#nextCode = n + 1
    return true
  }

  evidenceOf(findingId: string): EvidenceRecord {
    let e = this.evidence.get(findingId)
    if (!e) {
      e = { announced: new Set(), expected: {}, stored: {}, uploading: new Set() }
      this.evidence.set(findingId, e)
    }
    return e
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
    if (replaced && source === 'live') this.replacedPeriods++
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
    return replaced ? 'replaced' : 'merged'
  }

  /** Hour buckets as an array (cached until the next new bucket). */
  get buckets(): StoredBucket[] {
    this.#bucketList ??= [...this.#buckets.values()]
    return this.#bucketList
  }

  // ---------------------------------------------------------------- outages, health, telemetry
  addOutage(outage: StoredOutage): boolean {
    if (!this.#takeSlot('outages', outage.pointId, STORE_LIMITS.outagesPerPoint, STORE_LIMITS.outages, this.outages.length)) return this.refuse('outages_full')
    this.outages.push(outage)
    return true
  }

  addHealth(h: StoredHealth): void {
    const list = this.healthLog.get(h.pointId) ?? []
    list.push(h)
    if (list.length > STORE_LIMITS.healthPerPoint) list.splice(0, list.length - STORE_LIMITS.healthPerPoint)
    this.healthLog.set(h.pointId, list)
  }

  /** Adds a telemetry sample in time order. One sample per minute: a newer one in the same minute replaces it. */
  addSample(pointId: string, sample: TelemetrySample): void {
    const list = this.samples.get(pointId) ?? []
    const at = Date.parse(sample.at)
    const last = list.at(-1)
    if (last && Math.floor(Date.parse(last.at) / 60_000) === Math.floor(at / 60_000)) list[list.length - 1] = sample
    else if (!last || Date.parse(last.at) < at) list.push(sample)
    if (list.length > STORE_LIMITS.samplesPerPoint) list.splice(0, list.length - STORE_LIMITS.samplesPerPoint)
    this.samples.set(pointId, list)
  }

  // ---------------------------------------------------------------- history of users
  addSeedIncident(incident: StoredIncident): boolean {
    if (this.incidents.length >= STORE_LIMITS.seedIncidents) return this.refuse('incidents_full')
    this.incidents.push(incident)
    return true
  }

  addMaintenance(m: Maintenance): boolean {
    if (this.maintenance.length >= STORE_LIMITS.maintenance) return this.refuse('maintenance_full')
    this.maintenance.push(m)
    return true
  }

  addSeedAudit(entry: StoredAudit): boolean {
    if (this.seedAudit.length >= STORE_LIMITS.seedAudit) return this.refuse('audit_full')
    this.seedAudit.push(entry)
    return true
  }

  /**
   * Records a user of the app (seed actor or session). Roles of a session replace the roles of the seed.
   * When the list is full, a new user takes the place of the user seen least recently that is not an actor of the seed,
   * has no initial scope of the seed and is not `pinned` (a user with a scope set in P9). Refused only when every user
   * is kept.
   */
  noteUser(user: UserRef, roles: string[] | null, seenAt: string | null, options: { seed?: boolean, pinned?: (sub: string) => boolean } = {}): void {
    const known = this.knownUsers.get(user.sub)
    if (!known && this.knownUsers.size >= STORE_LIMITS.users && !this.#evictUser(options.pinned)) {
      this.refuse('users_full')
      return
    }
    this.knownUsers.set(user.sub, {
      sub: user.sub,
      name: user.name,
      initials: user.initials,
      roles: roles ?? known?.roles ?? [],
      lastSeenAt: seenAt ?? known?.lastSeenAt ?? null,
      seed: (known?.seed ?? false) || options.seed === true,
    })
  }

  #evictUser(pinned?: (sub: string) => boolean): boolean {
    let oldest: KnownUser | null = null
    for (const u of this.knownUsers.values()) {
      if (u.seed || this.seedScopes.has(u.sub) || pinned?.(u.sub)) continue
      if (!oldest || (u.lastSeenAt ?? '') < (oldest.lastSeenAt ?? '')) oldest = u
    }
    if (!oldest) return false
    this.knownUsers.delete(oldest.sub)
    this.evictedUsers++
    return true
  }
}

let current: Ola1Store | null = null

/** The store of this server process. */
export function ola1Store(): Ola1Store {
  current ??= new Ola1Store()
  return current
}

/** Tests: a new empty store. Only the tests folder calls it. */
export function replaceOla1Store(store: Ola1Store | null): void {
  current = store
}

const swapListeners = new Set<() => void>()

/** Runs after a seed reload swapped the store (bounded: one listener per module that keeps per-store state). */
export function onOla1StoreSwapped(listener: () => void): void {
  swapListeners.add(listener)
}

/**
 * A seed reload: the new store replaces the current one, then every listener runs. The open SSE streams close (they
 * reconnect and check the scope again) and the evidence fetches of the old store are forgotten. Nothing else keeps a
 * reference to the old store, so the garbage collector frees it.
 */
export function swapOla1Store(next: Ola1Store): void {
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
