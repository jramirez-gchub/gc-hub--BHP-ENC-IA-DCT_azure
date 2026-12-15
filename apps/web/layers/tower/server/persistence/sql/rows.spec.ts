// Unit tests of the pure parts of the SQL persistence (no database): the mappers between memory and rows, the read
// decoders, the plan of a commit, the chunks under the parameter limit and the natural keys. The database tests are
// in ../../tests/*.db.spec.ts.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { EdgeRelease } from '../../../shared/tower-releases'
import type { StoredFinding } from '../../store/store'
import type { AuditEntry } from '../../utils/tower-data'
import type { TowerChange, TowerChangeKind } from '../port'
import {
  absoluteStoredPath,
  cut,
  evidenceDecoder,
  evidenceRecordOf,
  evidenceRows,
  exportRow,
  findingDecoder,
  findingRow,
  instant,
  localDateOf,
  observationDecoder,
  observationRow,
  TowerPersistenceDataError,
  relativeStoredPath,
  releaseDecoder,
  releaseRow,
  reviewRow,
  sampleDecoder,
  sampleRow,
  userColumns,
  zoneDecoder,
} from './rows'
import { chunkRows, countersOf, dedupeRows, keyText, PARAMETER_BUDGET, planChanges } from './writers'

const DIR = join('/', 'srv', 'evidence')

/** What the driver returns for an inserted row: instants as `Date`, ids of `uniqueidentifier` in upper case. */
function asRead(row: Record<string, unknown>, instants: readonly string[], guids: readonly string[] = []): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, instants.includes(k) && typeof v === 'string' ? new Date(v) : guids.includes(k) && typeof v === 'string' ? v.toUpperCase() : v]))
}

function finding(): StoredFinding {
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
  return {
    id,
    code: 'H-00042',
    typeId: 'no_helmet',
    severity: 'critical',
    pointId: 'P-01',
    zoneId: 'Z-P01-ACC',
    cameraId: 'P-01-PAN-1',
    capturedAt: '2027-04-04T03:30:00Z',
    detectedAt: '2027-04-04T03:30:01.250Z',
    publishedAt: null,
    latencySeconds: null,
    publishedOnTime: null,
    queuedLocally: true,
    shift: 'night',
    condition: 'night',
    confidence: 0.913,
    modelVersion: 'epp-v1.2',
    rulesVersion: 'r-05',
    location: { x: 1.5, y: -2.25, lat: -24.2, lon: -69.1 },
    groupSize: 3,
    evidence: { anonymized: true, anonymizedAt: 'edge', imageUrl: `/api/tower/findings/${id}/evidence/image`, clipUrl: `/api/tower/findings/${id}/evidence/clip`, clipSeconds: 12, complete: false, boxes: [{ label: 'Sin casco', kind: 'person', bbox: [0.1, 0.2, 0.3, 0.4] }] },
    review: { status: 'pending', decidedAt: null, decidedBy: null, reason: null, note: null, escalatedTo: null },
    preserved: false,
    preservation: null,
    closedAt: null,
    source: 'live',
    locationEstimated: false,
    frame: { width: 1280, height: 720 },
    live: { receivedMs: Date.parse('2027-04-04T03:30:02Z'), capturedAtEdge: '2027-04-04T03:31:00.000Z', clockSkewSeconds: 58, zoneSource: 'event' },
  }
}

describe('values', () => {
  it('sends an instant as canonical ISO text and refuses a text that is not a time', () => {
    expect(instant('2026-10-11T18:32:45Z')).toBe('2026-10-11T18:32:45.000Z')
    expect(() => instant('yesterday')).toThrow(TowerPersistenceDataError)
  })

  it('cuts a text to the column length without cutting an emoji in half', () => {
    expect(cut('ab🚧', 3)).toBe('ab')
    expect(cut('abc🚧', 5)).toBe('abc🚧')
    expect(userColumns({ sub: 's', name: 'x'.repeat(130), initials: 'ABCDE' })).toEqual({ sub: 's', name: 'x'.repeat(120), initials: 'ABCD' })
  })

  it('gives the local day of America/Santiago across the end of daylight saving time', () => {
    // 2027-04-04 03:00Z: clocks go back from 00:00 to 23:00. 02:30Z and 03:30Z are both 23:30 of 3 April.
    expect(localDateOf(Date.parse('2027-04-04T02:30:00Z'))).toBe('2027-04-03')
    expect(localDateOf(Date.parse('2027-04-04T03:30:00Z'))).toBe('2027-04-03')
    expect(localDateOf(Date.parse('2027-04-04T04:30:00Z'))).toBe('2027-04-04')
  })

  it('keeps stored paths relative to the evidence folder and never follows one that leaves it', () => {
    expect(relativeStoredPath(DIR, join(DIR, 'snapshots', 'a.jpg'))).toBe('snapshots/a.jpg')
    expect(() => relativeStoredPath(DIR, join('/', 'etc', 'passwd'))).toThrow('evidence_path_outside_folder')
    expect(() => relativeStoredPath(null, join(DIR, 'a.jpg'))).toThrow('evidence_dir_not_configured')
    expect(absoluteStoredPath(DIR, 'snapshots/a.jpg')).toBe(join(DIR, 'snapshots', 'a.jpg'))
    expect(absoluteStoredPath(DIR, '../etc/passwd')).toBeNull()
    expect(absoluteStoredPath(DIR, '/etc/passwd')).toBe(join(DIR, 'etc', 'passwd'))
  })
})

describe('mappers', () => {
  it('maps a finding to its row and back (ids in lower case, instants canonical)', () => {
    const f = finding()
    const row = findingRow(f)
    expect(row).toMatchObject({ code: 'H-00042', local_date: '2027-04-03', captured_at: '2027-04-04T03:30:00.000Z', boxes: JSON.stringify(f.evidence.boxes), event_id: null, source: 'live' })
    const read = findingDecoder.safeParse(asRead(row, ['captured_at', 'detected_at', 'published_at', 'closed_at', 'live_received_at', 'live_captured_at_edge'], ['finding_id']))
    expect(read.success).toBe(true)
    expect(read.data).toEqual({ ...f, capturedAt: '2027-04-04T03:30:00.000Z' })
  })

  it('stores the path of an episode as JSON and reads it back; a finding without a path stores NULL', () => {
    const path = [{ at: '2027-04-04T03:30:00.000Z', x: 0.1, y: 0.2 }, { at: '2027-04-04T03:30:05.000Z', x: 0.4, y: 0.5 }]
    const f = { ...finding(), path }
    const row = findingRow(f)
    expect(row.path).toBe(JSON.stringify(path))
    const read = findingDecoder.parse(asRead(row, ['captured_at', 'detected_at', 'published_at', 'closed_at', 'live_received_at', 'live_captured_at_edge'], ['finding_id']))
    expect(read.path).toEqual(path)
    expect(findingRow(finding()).path).toBeNull()
    expect('path' in findingDecoder.parse(asRead(findingRow(finding()), ['captured_at', 'detected_at', 'published_at', 'closed_at', 'live_received_at', 'live_captured_at_edge'], ['finding_id']))).toBe(false)
    // A path with a point outside the frame is not a path the cloud wrote: the row is refused.
    const bad = asRead({ ...row, path: JSON.stringify([{ at: 'x', x: 2, y: 0 }]) }, ['captured_at', 'detected_at', 'published_at', 'closed_at', 'live_received_at', 'live_captured_at_edge'], ['finding_id'])
    expect(findingDecoder.safeParse(bad).success).toBe(false)
  })

  it('stores the occupancy of a period as JSON and reads it back; a period without one stores NULL', () => {
    const occupancy = { cameraId: 'P-01-PAN-1', cols: 2, rows: 1, frame: { width: 1280, height: 720 }, cells: [3, 0] }
    const period = { start: '2027-04-04T03:00:00.000Z', end: '2027-04-04T03:05:00.000Z', observations: 3, compliant: 3, noHelmet: 0, noVest: 0, dataGap: false, condition: 'normal' as const, source: 'live' as const }
    const row = observationRow({ kind: 'bucket.upsert', pointId: 'P-01', zoneId: 'Z-P01-ACC', hourStart: '2027-04-04T03:00:00.000Z', period: { ...period, occupancy } })
    expect(row.occupancy).toBe(JSON.stringify(occupancy))
    const read = observationDecoder.parse({ ...row, period_start: new Date(row.period_start as string), period_end: new Date(row.period_end as string) })
    expect(read.o.occupancy).toEqual(occupancy)
    const plain = observationRow({ kind: 'bucket.upsert', pointId: 'P-01', zoneId: 'Z-P01-ACC', hourStart: '2027-04-04T03:00:00.000Z', period: { ...period, occupancy: null } })
    expect(plain.occupancy).toBeNull()
    expect('occupancy' in observationDecoder.parse({ ...plain, period_start: new Date(plain.period_start as string), period_end: new Date(plain.period_end as string) }).o).toBe(false)
  })

  it('refuses a row with invalid JSON or an unknown value', () => {
    const row = asRead(findingRow(finding()), ['captured_at', 'detected_at', 'published_at', 'closed_at', 'live_received_at', 'live_captured_at_edge'])
    expect(findingDecoder.safeParse({ ...row, boxes: '{not json' }).success).toBe(false)
    expect(findingDecoder.safeParse({ ...row, event_type_id: 'unknown_type' }).success).toBe(false)
    expect(zoneDecoder.safeParse({ zone_id: 'Z-P01-ACC', point_id: 'P-01', name: 'A', kind: 'monitoring', polygon: '[[0,0]]', camera_ids: '[]', active_event_type_ids: '[]', published_version: 1, in_inventory: true }).success).toBe(false)
  })

  it('stores no row for a pending review, and one for a decision', () => {
    expect(reviewRow('x', finding().review, 'user')).toBeNull()
    expect(reviewRow('x', { status: 'dismissed', decidedAt: '2026-11-10T18:00:00Z', decidedBy: { sub: 'a', name: 'A', initials: 'A' }, reason: 'duplicate', note: `it's ;--`, escalatedTo: null }, 'user'))
      .toMatchObject({ status: 'dismissed', decided_at: '2026-11-10T18:00:00.000Z', reason: 'duplicate', note: `it's ;--`, source: 'user' })
  })

  it('maps a telemetry sample with its minute, and reads it back without an empty reason', () => {
    const sample = { at: '2026-11-10T18:00:59.999Z', noData: false, batterySocPct: 1.5, solarW: null, loadW: 0, linkType: 'lte', linkLatencyMs: null, edgeTempC: null, inferenceFps: 15, camerasOnline: 4, linkTxKb: null, storageUsedPct: null, cpuPct: 37.5, gpuPct: 62, framesVideo: 900, framesAnalyzed: 290, inferenceMs: 83.4 }
    const row = sampleRow('P-01', sample, 'live')
    expect(row.minute_start).toBe('2026-11-10T18:00:00.000Z')
    expect(sampleDecoder.parse(asRead(row, ['at', 'minute_start']))).toEqual({ pointId: 'P-01', sample })
  })

  it('maps an evidence record: one row per named kind, the other kinds go; a missing file loads as not stored', () => {
    const { rows, absent } = evidenceRows({ kind: 'evidence.record', findingId: 'f', announced: ['thumbnail'], expected: { thumbnail: { sha256: 'a'.repeat(64), bytes: 10, source: 'manifest' } }, stored: { thumbnail: { file: join(DIR, 'f.jpg'), at: '2026-11-10T18:00:00Z' } } }, DIR)
    expect(absent).toEqual(['clip'])
    expect(rows).toEqual([expect.objectContaining({ kind: 'thumbnail', stored_path: 'f.jpg', stored_at: '2026-11-10T18:00:00.000Z', expected_bytes: 10 })])
    const read = evidenceDecoder.parse({ ...asRead(rows[0]!, ['stored_at']), expected_bytes: '10' })
    expect(evidenceRecordOf([read], DIR, () => true).record.stored).toEqual({ thumbnail: { file: join(DIR, 'f.jpg'), at: '2026-11-10T18:00:00.000Z' } })
    const missing = evidenceRecordOf([read], DIR, () => false)
    expect(missing).toEqual({ record: { announced: new Set(['thumbnail']), expected: { thumbnail: { sha256: 'a'.repeat(64), bytes: 10, source: 'manifest' } }, stored: {} }, missing: 1 })
  })

  it('derives the export register row from the audit entry of an export only', () => {
    const entry: AuditEntry = { id: 'a1', at: '2026-11-10T18:00:00Z', action: 'evidence_export', user: { sub: 'u', name: 'U', initials: 'U' }, role: 'viewer,analyst', target: { kind: 'finding', id: 'f', code: 'H-00001', exportId: 'EXP-2026-000123', verificationCode: 'K7Q2-M9TX-4B' }, reason: 'Motivo', result: 'ok' }
    expect(exportRow(entry)).toMatchObject({ export_id: 'EXP-2026-000123', local_year: 2026, sequence: 123, finding_id: 'f', exporter_role: 'Analista', audit_id: 'a1' })
    expect(exportRow({ ...entry, action: 'evidence_view' })).toBeNull()
    expect(exportRow({ ...entry, result: 'denied' })).toBeNull()
  })
})

describe('plan of a commit', () => {
  const ALL_KINDS: TowerChangeKind[] = [
    'inventory.set', 'finding.added', 'finding.closed', 'finding.evidence', 'evidence.record', 'bucket.upsert', 'outage.added', 'outage.closed',
    'health.added', 'sample.upsert', 'maintenance.added', 'seed.incident.added', 'seed.audit.added', 'seed.scope.set', 'seed.info', 'known-user.noted',
    'snapshot.receipt', 'snapshot.stored', 'snapshot.schedule', 'review.set', 'trace.added', 'preserved.added', 'incident.added', 'incident.updated',
    'audit.added', 'scope.set', 'export.sequence', 'zone.delivery', 'zones.draft.set', 'zones.draft.dropped', 'zones.published', 'event-rule.set',
    'report-schedule.set', 'report.added', 'release.published', 'release.progress',
  ]

  it('has a writer for every change kind (an unknown kind throws)', () => {
    for (const kind of ALL_KINDS) expect(() => planChanges([{ kind } as TowerChange])).not.toThrow()
    expect(() => planChanges([{ kind: 'nope' } as unknown as TowerChange])).toThrow('unknown change kind')
  })

  it('keeps the highest number of each counter of the commit', () => {
    const plan = planChanges([
      { kind: 'finding.added', finding: { ...finding(), code: 'H-00007' }, eventId: null },
      { kind: 'finding.added', finding: finding(), eventId: null },
      { kind: 'export.sequence', year: 2026, last: 4 },
      { kind: 'export.sequence', year: 2026, last: 2 },
      { kind: 'export.sequence', year: 2027, last: 1 },
    ])
    const counters = countersOf(plan)
    expect(counters.finding).toBe(42)
    expect([...counters.exports]).toEqual([[2026, 4], [2027, 1]])
  })
})

describe('statements', () => {
  it('cuts multi-row statements under the parameter limit of SQL Server (2100)', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => i)
    const chunks = chunkRows(rows, 37)
    expect(chunks.flat()).toEqual(rows)
    for (const chunk of chunks) expect(chunk.length * 37).toBeLessThanOrEqual(PARAMETER_BUDGET)
    expect(PARAMETER_BUDGET).toBeLessThan(2100)
  })

  it('compares natural keys in one form for the memory and the database', () => {
    expect(keyText(['2026-10-11T18:32:45Z', 'P-01'])).toBe(keyText([new Date('2026-10-11T18:32:45.000Z'), 'P-01']))
    expect(keyText(['0F8FAD5B-D9CB-469F-A165-70867728950E'])).toBe(keyText(['0f8fad5b-d9cb-469f-a165-70867728950e']))
    expect(keyText([null, 'a'])).not.toBe(keyText(['', 'a']))
  })

  it('keeps one row per key: the last for an upsert, the first for an insert', () => {
    const rows = [{ k: 'a', v: 1 }, { k: 'b', v: 2 }, { k: 'a', v: 3 }]
    expect(dedupeRows(rows, ['k'], 'last')).toEqual([{ k: 'a', v: 3 }, { k: 'b', v: 2 }])
    expect(dedupeRows(rows, ['k'], 'first')).toEqual([{ k: 'a', v: 1 }, { k: 'b', v: 2 }])
  })
})

describe('release rows (ADR 0028)', () => {
  const release: EdgeRelease = {
    releaseId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    pointId: 'P-01',
    sequence: 3,
    softwareVersion: 'sim-edge/0.2.0',
    modelVersion: 'epp-v1.4',
    artifacts: { software: { name: 'sim-edge-0.2.0.tar', sha256: 'a'.repeat(64), bytes: 2_147_483_648 }, model: { name: 'epp-v1.4.onnx', sha256: 'b'.repeat(64), bytes: 10 } },
    minBatteryPct: 40,
    publishedAt: '2026-11-30T12:00:00.000Z',
    by: { sub: 'admin', name: 'Ana Admin', initials: 'AA' },
    reason: 'Versión de prueba.',
    status: 'in_progress',
    phase: 'downloading',
    progressPct: 12.5,
    errorCode: null,
    updatedAt: '2026-11-30T12:01:00.000Z',
  }

  it('maps a release to its row and back, as the driver returns it (upper-case GUID, bigint text, Date)', () => {
    const row = releaseRow(release) as Record<string, unknown>
    expect(row).toMatchObject({ release_id: release.releaseId, sequence: 3, software_bytes: 2_147_483_648, status: 'in_progress', source: 'user' })
    const read = { ...asRead(row, ['published_at', 'updated_at'], ['release_id']), software_bytes: '2147483648', model_bytes: '10' }
    expect(releaseDecoder.parse(read)).toEqual(release)
  })

  it('refuses a row with a status, phase or error code outside the contract', () => {
    const read = asRead(releaseRow(release) as Record<string, unknown>, ['published_at', 'updated_at'], ['release_id'])
    for (const bad of [{ status: 'done' }, { phase: 'sleeping' }, { error_code: 'oops' }, { software_sha256: 'x' }, { min_battery_pct: 101 }]) {
      expect(releaseDecoder.safeParse({ ...read, ...bad }).success, JSON.stringify(bad)).toBe(false)
    }
  })
})
