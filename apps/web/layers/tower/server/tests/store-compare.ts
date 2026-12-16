// Comparison of two in-memory read models (store and durable user state) for the persistence tests (ADR 0025 section
// 11.4, parity). It lists every public field of `TowerStore` as COMPARED or EXCLUDED (with the reason): a new public
// field that is in neither list fails `assertStoreFieldsKnown`, so a new collection cannot skip the parity test.
// Tests only.
import { expect } from 'vitest'
import type { TowerStore } from '../store/store'
import { TowerStore as StoreClass } from '../store/store'
import type { DeepReadonly, TowerDurableState } from '../utils/tower-data'
import { DURABLE_STATE_FIELDS } from '../utils/tower-data'

/** Durable collections of the store (and what is derived from them): compared value by value. */
export const COMPARED_STORE_FIELDS = [
  'inventory', 'zonesById', 'zones', 'points', 'findings', 'findingsById', 'evidence', 'buckets', 'outages', 'healthLog',
  'samples', 'incidents', 'maintenance', 'seedAudit', 'seedScopes', 'knownUsers', 'snapshots', 'snapshotReceipts', 'seed',
  'eventTypes', 'dataAsOfMs', 'occupancy',
  // Ephemeral, but its rebuilt part is compared (open outage, last signal, health and cameras, automatic incidents).
  'presence',
] as const

/** Public fields that a load does not restore on purpose (data model section 10), with the reason. */
export const EXCLUDED_STORE_FIELDS = {
  pendingStates: 'ephemeral: retained state messages that wait for their inventory; the broker sends them again',
  replacedPeriods: 'operation counter of the ingestion (log only)',
  evictedUsers: 'operation counter of the known users (log only)',
  refused: 'operation counters of refused writes (log only)',
  latestTelemetry: 'ephemeral (data model 5.4): the newest raw telemetry comes back with the next message',
  snapshotSchedule: 'ephemeral (data model 9.2): the snapshot scheduler starts again with the process',
  ptzPositions: 'ephemeral (data model 10)',
  liveDataAsOf: 'ephemeral: time of the newest live message of this process',
  now: 'the clock, not data',
  pendingChanges: 'the journal (checked to be empty apart)',
} as const

/** Names of the public getters of `TowerStore` (its fields are private behind read-only getters). */
export function storeGetterNames(): string[] {
  return Object.entries(Object.getOwnPropertyDescriptors(StoreClass.prototype)).filter(([, d]) => typeof d.get === 'function').map(([name]) => name).sort()
}

/** Fails when the store has a public field that neither list names, or a list names a field that does not exist. */
export function assertStoreFieldsKnown(): void {
  const known = [...COMPARED_STORE_FIELDS, ...Object.keys(EXCLUDED_STORE_FIELDS)].sort()
  expect(storeGetterNames(), 'every public field of TowerStore is compared or excluded with a reason').toEqual(known)
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

/**
 * A plain, ordered copy of a value: maps and sets become entry lists sorted by key, instants become the canonical ISO
 * text (`...45Z` and `...45.000Z` are the same instant: the database returns the second form). Arrays keep their order.
 */
export function canonical(value: unknown): unknown {
  if (value instanceof Map) return [...value.entries()].map(([k, v]) => [canonical(k), canonical(v)] as const).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  if (value instanceof Set) return [...value].map(canonical).sort((a, b) => String(a).localeCompare(String(b)))
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value === 'string' && ISO_INSTANT.test(value)) return new Date(value).toISOString()
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, canonical(v)]))
  return value
}

const byKey = <T>(list: readonly T[], key: (item: T) => string) => [...list].sort((a, b) => key(a).localeCompare(key(b)))

/**
 * The compared collections of a store as plain data. Collections whose order has no meaning (a map, the list of the
 * zones, the outages, the seed incidents and maintenance) are sorted; lists whose order is read by the views (findings,
 * seed audit, health and samples per point) keep their order.
 */
export function storeSnapshot(ds: TowerStore, options: { lastSignal?: boolean } = {}): Record<(typeof COMPARED_STORE_FIELDS)[number], unknown> {
  const evidence = new Map([...ds.evidence].filter(([, e]) => e.announced.size || Object.keys(e.expected).length || Object.keys(e.stored).length)
    .map(([id, e]) => [id, { announced: e.announced, expected: e.expected, stored: e.stored }]))
  const presence = new Map([...ds.presence].map(([id, p]) => [id, { connected: p.connected, lastSignalMs: options.lastSignal === false ? null : p.lastSignalMs, openOutage: p.openOutage?.id ?? null, health: p.health, cameras: p.cameras, incidents: p.incidents }]))
  return {
    inventory: canonical(ds.inventory),
    zonesById: canonical(ds.zonesById),
    zones: canonical(byKey(ds.zones, z => z.id)),
    points: canonical(ds.points),
    findings: canonical(ds.findings),
    findingsById: canonical([...ds.findingsById.keys()].sort()),
    evidence: canonical(evidence),
    buckets: canonical(byKey(ds.buckets, b => `${b.zoneId}|${b.hourStart}`)),
    outages: canonical(byKey(ds.outages, o => o.id)),
    healthLog: canonical(ds.healthLog),
    samples: canonical(ds.samples),
    incidents: canonical(byKey(ds.incidents, i => i.id)),
    maintenance: canonical(byKey(ds.maintenance, m => m.id)),
    seedAudit: canonical(ds.seedAudit),
    seedScopes: canonical(ds.seedScopes),
    knownUsers: canonical(ds.knownUsers),
    snapshots: canonical(ds.snapshots),
    snapshotReceipts: canonical(ds.snapshotReceipts),
    seed: canonical(ds.seed),
    eventTypes: canonical(ds.eventTypes),
    dataAsOfMs: ds.dataAsOfMs,
    occupancy: canonical(ds.occupancy),
    presence: canonical(presence),
  }
}

/** Every compared collection of `a` equals the one of `b` (one assertion per collection, so a failure names it). */
/** `lastSignal: false` leaves the last signal of the presence out (a test that writes the store without the ingestion). */
export function expectSameStore(a: TowerStore, b: TowerStore, options: { lastSignal?: boolean } = {}): void {
  assertStoreFieldsKnown()
  expect(a.pendingChanges, 'journal of A').toBe(0)
  expect(b.pendingChanges, 'journal of B').toBe(0)
  const left = storeSnapshot(a, options)
  const right = storeSnapshot(b, options)
  for (const field of COMPARED_STORE_FIELDS) expect(right[field], `store field ${field}`).toEqual(left[field])
}

type StateLike = DeepReadonly<TowerDurableState> | TowerDurableState

const INCIDENT_NUMBER = /^INC-(\d{1,9})$/

/** Durable fields of the user state compared after a load. Every durable field is listed (see the keys check below). */
export function stateSnapshot(s: StateLike, seedIncidentIds: readonly string[] = []): Record<string, unknown> {
  const zones = s.zones
  const emptyZones = !zones || [zones.published, zones.drafts, zones.versions, zones.snapshots, zones.delivery, zones.draftBy].every(m => m.size === 0)
  // The incident counter is an allocator: a load restores the highest committed number, the memory may hold a higher
  // number of a failed commit. Compared: the next number that `nextIncidentId` gives (the highest of both).
  const numbers = [s.incidentSequence, ...[...s.incidents.map(i => i.id), ...seedIncidentIds].map(id => Number(INCIDENT_NUMBER.exec(id)?.[1] ?? 0))]
  return {
    reviews: canonical(s.reviews),
    extraTrace: canonical(s.extraTrace),
    preserved: canonical(s.preserved),
    incidents: canonical(s.incidents),
    audit: canonical(s.audit),
    reports: canonical(s.reports),
    schedules: canonical(s.schedules),
    scheduleVersions: canonical(s.scheduleVersions),
    // `null` and an empty zone state mean the same: no point has a stored change.
    zones: emptyZones ? null : canonical(zones),
    rules: canonical(s.rules),
    scopes: canonical(s.scopes),
    exportSequence: canonical(s.exportSequence),
    incidentSequence: Math.max(...numbers),
    releases: canonical(s.releases),
  }
}

export function expectSameState(a: StateLike, b: StateLike, seedIncidentIds: readonly string[] = []): void {
  const left = stateSnapshot(a, seedIncidentIds)
  const right = stateSnapshot(b, seedIncidentIds)
  expect(Object.keys(left).sort(), 'every durable field of the user state is compared').toEqual([...DURABLE_STATE_FIELDS].sort())
  for (const field of Object.keys(left)) expect(right[field], `state field ${field}`).toEqual(left[field])
}
