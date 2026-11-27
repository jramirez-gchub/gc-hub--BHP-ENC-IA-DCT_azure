import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import * as s from '../testing/samples.ts'
import {
  isSeedReady,
  parseSeedLine,
  parseSeedManifest,
  seedFiles,
  seedLine,
  SEED_MAX_LINE_BYTES,
  seedAuditSchema,
  seedFindingSchema,
  seedHealthSchema,
  seedIncidentSchema,
  seedMaintenanceSchema,
  seedManifestSchema,
  seedOutageSchema,
  seedScopeSchema,
  seedTelemetrySchema,
  SEED_MAX_SCOPES,
} from './index.ts'

const user = { sub: 'dev-analyst', name: 'Analista de Desarrollo', initials: 'AD' }

const findingRecord = {
  ...s.findingV2Sample,
  detectedAt: '2026-11-12T10:00:02-03:00',
  publishedAt: '2026-11-12T10:00:05-03:00',
  queuedLocally: false,
  evidenceComplete: true,
  review: { status: 'pending', decidedAt: null, decidedBy: null, reason: null, note: null, escalatedTo: null },
  preserved: null,
}

const samples: Record<string, unknown> = {
  inventory: s.inventorySample,
  findings: findingRecord,
  observations: s.observationsSample,
  outages: { pointId: 'P-01', start: s.T0, end: null, cause: 'link', note: 'Corte del enlace' },
  telemetry: { pointId: 'P-01', ...s.telemetrySample },
  incidents: {
    id: 'INC-001',
    pointId: 'P-01',
    component: 'link',
    title: 'Enlace degradado',
    openedAt: s.T0,
    status: 'open',
    resolvedAt: null,
    rootCause: null,
    correctiveAction: null,
    assignee: null,
  },
  maintenance: {
    id: 'MNT-001',
    pointId: 'P-01',
    kind: 'preventive',
    title: 'Limpieza de lentes',
    start: s.T0,
    end: '2026-11-12T12:00:00-03:00',
    impact: 'Sin impacto',
    status: 'scheduled',
    excludedFromAvailability: true,
  },
  audit: {
    id: 'a1',
    at: s.T0,
    action: 'finding_review',
    user,
    role: 'analyst',
    target: { kind: 'finding', id: s.UUID_A, code: 'HAL-0001' },
    reason: null,
    result: 'ok',
  },
  health: { pointId: 'P-01', ...s.healthSample },
  scopes: { sub: 'u-analyst-03', pointScope: ['P-01', 'P-02'] },
}

describe('seedFiles', () => {
  it('lists the 10 files and only health and scopes are optional', () => {
    expect(seedFiles.map(f => f.name)).toEqual([
      'inventory.ndjson', 'findings.ndjson', 'observations.ndjson', 'outages.ndjson', 'telemetry.ndjson',
      'incidents.ndjson', 'maintenance.ndjson', 'audit.ndjson', 'health.ndjson', 'scopes.ndjson',
    ])
    expect(seedFiles.filter(f => f.optional).map(f => f.key)).toEqual(['health', 'scopes'])
    expect(seedFiles.find(f => f.key === 'scopes')).toMatchObject({ maxLines: SEED_MAX_SCOPES, maxLineBytes: 1024, maxBytes: 64 * 1024 })
    for (const file of seedFiles) {
      expect(file.maxBytes).toBeGreaterThan(0)
      expect(file.maxLineBytes).toBeLessThanOrEqual(64 * 1024)
    }
  })

  describe.each(seedFiles.map(f => [f.key, f] as const))('%s', (key, file) => {
    const sample = samples[key] as Record<string, unknown>

    it('accepts a valid sample line', () => {
      const result = parseSeedLine(file.schema, JSON.stringify(sample), file.maxLineBytes)
      expect(result.ok).toBe(true)
    })

    it('rejects an unknown field', () => {
      expect(parseSeedLine(file.schema, JSON.stringify({ ...sample, extra: 1 }), file.maxLineBytes).ok).toBe(false)
    })

    it('rejects any identifier of a person', () => {
      for (const field of ['personId', 'trackId', 'workerId']) {
        expect(parseSeedLine(file.schema, JSON.stringify({ ...sample, [field]: 'x' }), file.maxLineBytes).ok).toBe(false)
      }
    })

    it('round-trips through seedLine', () => {
      const line = seedLine(file.schema, sample, file.maxLineBytes)
      expect(line.includes('\n')).toBe(false)
      const result = parseSeedLine(file.schema, line, file.maxLineBytes)
      expect(result.ok).toBe(true)
    })
  })
})

describe('out-of-range values', () => {
  const bad = (schema: z.ZodType, record: unknown, patch: Record<string, unknown>) =>
    schema.safeParse({ ...(record as Record<string, unknown>), ...patch }).success

  it('rejects bad findings', () => {
    expect(bad(seedFindingSchema, findingRecord, { location: undefined })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { groupSize: undefined })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { modelVersion: undefined })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { detectedAt: '2026-11-12T09:00:00-03:00' })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { publishedAt: '2026-11-12T10:00:01-03:00' })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { publishedAt: null, queuedLocally: true })).toBe(true)
    expect(bad(seedFindingSchema, findingRecord, { latencySeconds: 3 })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { preserved: { reason: 'curiosity', at: s.T0, by: user } })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { cameraId: 'P-02-PAN-1' })).toBe(false)
  })

  it('checks the review rules', () => {
    const review = findingRecord.review
    const decided = { ...review, status: 'confirmed', decidedAt: s.T0, decidedBy: user }
    expect(bad(seedFindingSchema, findingRecord, { review: decided })).toBe(true)
    expect(bad(seedFindingSchema, findingRecord, { review: { ...decided, decidedBy: null } })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { review: { ...review, decidedAt: s.T0 } })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { review: { ...decided, status: 'dismissed' } })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { review: { ...decided, status: 'dismissed', reason: 'duplicate' } })).toBe(true)
    expect(bad(seedFindingSchema, findingRecord, { review: { ...decided, status: 'dismissed', reason: 'bored' } })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { review: { ...decided, status: 'escalated', escalatedTo: 'Un nombre propio' } })).toBe(false)
    expect(bad(seedFindingSchema, findingRecord, { review: { ...decided, status: 'escalated', escalatedTo: 'HSS BHP · Jefe de área' } })).toBe(true)
    expect(bad(seedFindingSchema, findingRecord, { review: { ...decided, decidedBy: { ...user, email: 'x@y.z' } } })).toBe(false)
  })

  it('rejects bad outages, incidents, maintenance, audit, telemetry and health', () => {
    expect(bad(seedOutageSchema, samples.outages, { end: s.T0 })).toBe(false)
    expect(bad(seedOutageSchema, samples.outages, { cause: 'sabotage' })).toBe(false)
    expect(bad(seedIncidentSchema, samples.incidents, { status: 'resolved' })).toBe(false)
    expect(bad(seedIncidentSchema, samples.incidents, { component: 'toaster' })).toBe(false)
    expect(bad(seedIncidentSchema, samples.incidents, { title: 't'.repeat(201) })).toBe(false)
    expect(bad(seedMaintenanceSchema, samples.maintenance, { end: s.T0 })).toBe(false)
    expect(bad(seedAuditSchema, samples.audit, { action: 'Finding Review' })).toBe(false)
    expect(bad(seedAuditSchema, samples.audit, { result: 'maybe' })).toBe(false)
    expect(bad(seedTelemetrySchema, samples.telemetry, { pointId: 'P-1' })).toBe(false)
    expect(bad(seedTelemetrySchema, samples.telemetry, { batteryPct: 101 })).toBe(false)
    expect(bad(seedHealthSchema, samples.health, { cameraId: 'P-02-PAN-1' })).toBe(false)
    expect(bad(seedHealthSchema, samples.health, { reason: null })).toBe(false)
  })
})

describe('scopes', () => {
  const ok = (value: unknown) => seedScopeSchema.safeParse(value).success
  it('accepts all or a list of 1 to 10 distinct points', () => {
    expect(ok({ sub: 'admin', pointScope: 'all' })).toBe(true)
    expect(ok({ sub: 'u-analyst-03', pointScope: ['P-01'] })).toBe(true)
    expect(ok({ sub: 'u', pointScope: Array.from({ length: 10 }, (_, i) => `P-${String(i + 1).padStart(2, '0')}`) })).toBe(true)
  })
  it('rejects an empty, long, duplicate or malformed scope, an empty sub and unknown fields', () => {
    expect(ok({ sub: 'u', pointScope: [] })).toBe(false)
    expect(ok({ sub: 'u', pointScope: Array.from({ length: 11 }, (_, i) => `P-${String(i + 1).padStart(2, '0')}`) })).toBe(false)
    expect(ok({ sub: 'u', pointScope: ['P-01', 'P-01'] })).toBe(false)
    expect(ok({ sub: 'u', pointScope: ['P-1'] })).toBe(false)
    expect(ok({ sub: 'u', pointScope: 'todos' })).toBe(false)
    expect(ok({ sub: 'u', pointScope: 'none' })).toBe(false)
    expect(ok({ sub: '', pointScope: 'all' })).toBe(false)
    expect(ok({ sub: 'x'.repeat(129), pointScope: 'all' })).toBe(false)
    expect(ok({ sub: 'u', pointScope: 'all', role: 'admin' })).toBe(false)
  })
})

describe('parseSeedLine', () => {
  it('never throws and returns ok: false on invalid input', () => {
    const schema = seedOutageSchema
    expect(parseSeedLine(schema, '{not json')).toMatchObject({ ok: false, reason: 'invalid_json' })
    expect(parseSeedLine(schema, '')).toMatchObject({ ok: false, reason: 'empty_line' })
    expect(parseSeedLine(schema, '   ')).toMatchObject({ ok: false, reason: 'empty_line' })
    expect(parseSeedLine(schema, 'null')).toMatchObject({ ok: false, reason: 'invalid_record' })
    expect(parseSeedLine(schema, '[]')).toMatchObject({ ok: false, reason: 'invalid_record' })
    const oversize = JSON.stringify({ ...(samples.outages as object), note: 'x'.repeat(SEED_MAX_LINE_BYTES) })
    expect(parseSeedLine(schema, oversize)).toMatchObject({ ok: false, reason: 'too_long' })
  })

  it('reports paths and messages, never the values', () => {
    const result = parseSeedLine(seedOutageSchema, JSON.stringify({ ...(samples.outages as object), cause: 'secret-value-123' }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.issues.join(' ')).not.toContain('secret-value-123')
  })

  it('counts bytes, not characters', () => {
    const line = JSON.stringify({ ...(samples.outages as object), note: 'ñ'.repeat(300) })
    expect(parseSeedLine(seedOutageSchema, line, 600).ok).toBe(false)
    expect(parseSeedLine(seedOutageSchema, line, 2000).ok).toBe(true)
  })
})

describe('seedLine', () => {
  it('throws on an invalid record and on an oversize line', () => {
    expect(() => seedLine(seedOutageSchema, { ...(samples.outages as object), cause: 'x' } as never)).toThrow(RangeError)
    expect(() => seedLine(seedOutageSchema, { ...(samples.outages as object), note: 'x'.repeat(400) } as never, 100)).toThrow(RangeError)
  })
})

describe('manifest', () => {
  const manifest = {
    seedVersion: 1,
    generatedAt: '2026-11-13T10:00:00-03:00',
    now: '2026-11-13T10:00:00-03:00',
    windowDays: 30,
    seed: 42,
    timeZone: 'America/Santiago',
    points: ['P-01', 'P-02'],
    counts: { inventory: 2, findings: 10, observations: 100, outages: 1, telemetry: 576, incidents: 1, maintenance: 1, audit: 5 },
  }

  it('is not ready without complete: true and ready with it', () => {
    const open = parseSeedManifest(JSON.stringify(manifest))
    expect(open.ok).toBe(true)
    if (open.ok) expect(isSeedReady(open.value)).toBe(false)
    const done = parseSeedManifest(JSON.stringify({ ...manifest, complete: true }))
    expect(done.ok).toBe(true)
    if (done.ok) expect(isSeedReady(done.value)).toBe(true)
    expect(seedManifestSchema.safeParse({ ...manifest, complete: false }).success).toBe(false)
  })

  it('rejects bad values', () => {
    for (const patch of [
      { seedVersion: 2 }, { windowDays: 0 }, { windowDays: 61 }, { timeZone: 'UTC' }, { points: [] },
      { points: ['P-01', 'P-01'] }, { seed: 1.5 }, { counts: { ...manifest.counts, audit: -1 } }, { extra: 1 },
      { counts: { ...manifest.counts, extra: 1 } }, { counts: { ...manifest.counts, scopes: SEED_MAX_SCOPES + 1 } },
    ]) {
      expect(seedManifestSchema.safeParse({ ...manifest, ...patch }).success).toBe(false)
    }
    expect(parseSeedManifest('{')).toMatchObject({ ok: false })
    expect(parseSeedManifest(' '.repeat(9000))).toMatchObject({ ok: false, reason: 'too_long' })
  })
})
