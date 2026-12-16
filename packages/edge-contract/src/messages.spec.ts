import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import * as m from './messages.ts'
import * as inv from './inventory.ts'
import * as s from './testing/samples.ts'

interface Case {
  name: string
  schema: z.ZodType
  sample: Record<string, unknown>
  /** Keys with a default or that accept a missing value on purpose. */
  optionalKeys?: string[]
}

const cases: Case[] = [
  { name: 'edgeState', schema: m.edgeStateSchema, sample: s.stateSample },
  { name: 'will', schema: m.willSchema, sample: s.willSample },
  { name: 'finding', schema: m.findingSchema, sample: s.findingSample as Record<string, unknown> },
  { name: 'evidenceManifest', schema: m.evidenceManifestSchema, sample: s.evidenceSample },
  { name: 'health', schema: m.healthSchema, sample: s.healthSample as Record<string, unknown> },
  { name: 'telemetry', schema: m.telemetrySchema, sample: s.telemetrySample as Record<string, unknown> },
  { name: 'ptzRequest', schema: m.ptzRequestSchema, sample: s.ptzSample, optionalKeys: ['panDelta', 'tiltDelta'] },
  { name: 'liveStartRequest', schema: m.liveStartRequestSchema, sample: s.liveStartSample },
  { name: 'liveStopRequest', schema: m.liveStopRequestSchema, sample: s.liveStopSample },
  { name: 'snapshotRequest', schema: m.snapshotRequestSchema, sample: s.snapshotSample },
  { name: 'configApplyRequest', schema: m.configApplyRequestSchema, sample: s.configApplySample },
  { name: 'ptzResponse', schema: m.ptzResponseSchema, sample: s.ptzResponseSample },
  { name: 'liveStartResponse', schema: m.liveStartResponseSchema, sample: s.liveStartResponseSample },
  { name: 'liveStopResponse', schema: m.liveStopResponseSchema, sample: s.liveStopResponseSample },
  { name: 'snapshotResponse', schema: m.snapshotResponseSchema, sample: s.snapshotResponseSample },
  { name: 'configApplyResponse', schema: m.configApplyResponseSchema, sample: s.configApplyResponseSample },
  { name: 'findingV2', schema: m.findingSchema, sample: s.findingV2Sample as Record<string, unknown>, optionalKeys: ['location', 'groupSize', 'modelVersion', 'rulesVersion', 'path'] },
  { name: 'inventory', schema: inv.inventorySchema, sample: s.inventorySample as Record<string, unknown>, optionalKeys: ['plan'] },
  { name: 'observations', schema: inv.observationsSchema, sample: s.observationsSample as Record<string, unknown> },
  { name: 'evidenceFetchRequest', schema: m.evidenceFetchRequestSchema, sample: s.evidenceFetchSample },
  { name: 'evidenceFetchResponse', schema: m.evidenceFetchResponseSchema, sample: s.evidenceFetchResponseSample },
  { name: 'zonesConfig', schema: m.zonesConfigSchema, sample: s.zonesSample },
  { name: 'rulesConfig', schema: m.rulesConfigSchema, sample: s.rulesSample },
  { name: 'cfgAck', schema: m.cfgAckSchema, sample: s.cfgAckSample },
  { name: 'releaseConfig', schema: m.releaseConfigSchema, sample: s.releaseSample },
  { name: 'updateStatus', schema: m.updateStatusSchema, sample: s.updateSample },
]

describe.each(cases)('$name', ({ schema, sample, optionalKeys = [] }) => {
  it('accepts a valid sample', () => {
    expect(schema.safeParse(sample).success).toBe(true)
  })

  it('rejects an unknown field', () => {
    expect(schema.safeParse({ ...sample, extra: 1 }).success).toBe(false)
  })

  it.each(Object.keys(sample).filter(key => !optionalKeys.includes(key)))('rejects a missing %s', (key) => {
    const copy = { ...sample }
    delete copy[key]
    expect(schema.safeParse(copy).success).toBe(false)
  })
})

function bad(schema: z.ZodType, sample: unknown, patch: Record<string, unknown>): boolean {
  return schema.safeParse({ ...(sample as Record<string, unknown>), ...patch }).success
}

describe('finding', () => {
  it('rejects person identity and tracking fields', () => {
    for (const field of ['personId', 'trackId', 'faceId', 'name', 'employeeId']) {
      expect(bad(m.findingSchema, s.findingSample, { [field]: 'x' })).toBe(false)
    }
  })

  it('rejects an extra field inside a box', () => {
    const boxes = [{ kind: 'person', bbox: [1, 2, 3, 4], trackId: 7 }]
    expect(bad(m.findingSchema, s.findingSample, { boxes })).toBe(false)
  })

  it('rejects out-of-range and malformed values', () => {
    expect(bad(m.findingSchema, s.findingSample, { confidence: 1.1 })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { confidence: -0.1 })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { anonymized: false })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { anonymizedAt: 'cloud' })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { capturedAt: '2026-11-12T10:00:00' })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { eventTypeId: 'unknown' })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { cameraId: 'P-01-PTZ-9' })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { cameraId: 'P-01-TOP' })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { cameraId: 'P-01-PAN-1' })).toBe(true)
    expect(bad(m.findingSchema, s.findingSample, { findingId: 'not-a-uuid' })).toBe(false)
  })

  it('rejects more than 20 boxes and a box outside the frame', () => {
    const box = { kind: 'person', bbox: [0, 0, 10, 10] }
    expect(bad(m.findingSchema, s.findingSample, { boxes: Array.from({ length: 21 }, () => box) })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { boxes: Array.from({ length: 20 }, () => box) })).toBe(true)
    expect(bad(m.findingSchema, s.findingSample, { boxes: [{ kind: 'person', bbox: [1900, 0, 100, 10] }] })).toBe(false)
  })

  it('checks that camera and zone belong to the point and that status matches closedAt', () => {
    expect(bad(m.findingSchema, s.findingSample, { cameraId: 'P-02-PAN-1' })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { zoneId: 'Z-P02-ACC' })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { zoneId: null })).toBe(true)
    expect(bad(m.findingSchema, s.findingSample, { status: 'closed' })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { status: 'closed', closedAt: s.T0 })).toBe(true)
    expect(bad(m.findingSchema, s.findingSample, { closedAt: s.T0 })).toBe(false)
  })

  it('rejects bad evidence descriptors', () => {
    const clip = { sha256: s.SHA, bytes: 10, durationMs: 5000 }
    expect(bad(m.findingSchema, s.findingSample, { evidence: { thumbnail: null, clip } })).toBe(true)
    expect(bad(m.findingSchema, s.findingSample, { evidence: { thumbnail: null, clip: { ...clip, sha256: 'xyz' } } })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { evidence: { thumbnail: null, clip: { ...clip, durationMs: 0 } } })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { evidence: { thumbnail: null, clip: { ...clip, url: 'x' } } })).toBe(false)
  })
})

describe('state and will', () => {
  it('accepts a Will inside the state union and rejects a mixed payload', () => {
    expect(m.stateMessageSchema.safeParse(s.willSample).success).toBe(true)
    expect(m.stateMessageSchema.safeParse(s.stateSample).success).toBe(true)
    expect(m.stateMessageSchema.safeParse({ ...s.willSample, online: true }).success).toBe(false)
  })

  it('rejects out-of-range numbers', () => {
    expect(bad(m.edgeStateSchema, s.stateSample, { uptimeSec: -1 })).toBe(false)
    expect(bad(m.edgeStateSchema, s.stateSample, { queuedEvents: 1.5 })).toBe(false)
    expect(bad(m.edgeStateSchema, s.stateSample, { softwareVersion: 'v'.repeat(41) })).toBe(false)
    expect(bad(m.edgeStateSchema, s.stateSample, { bootId: 'x' })).toBe(false)
    const cameras = Array.from({ length: 9 }, () => ({ cameraId: 'P-01-PAN-1', online: true }))
    expect(bad(m.edgeStateSchema, s.stateSample, { cameras })).toBe(false)
  })
})

describe('health', () => {
  it('links cameraId to the camera component and requires a reason when not ok', () => {
    expect(bad(m.healthSchema, s.healthSample, { cameraId: null })).toBe(false)
    expect(bad(m.healthSchema, s.healthSample, { component: 'link', cameraId: 'P-01-PAN-1' })).toBe(false)
    expect(bad(m.healthSchema, s.healthSample, { component: 'link', cameraId: null, reason: 'link_degraded' })).toBe(true)
    expect(bad(m.healthSchema, s.healthSample, { reason: null })).toBe(false)
    expect(bad(m.healthSchema, s.healthSample, { status: 'ok', reason: null })).toBe(true)
    expect(bad(m.healthSchema, s.healthSample, { reason: 'unknown' })).toBe(false)
  })
})

describe('telemetry', () => {
  it('accepts null for missing sensors and rejects out-of-range values', () => {
    expect(bad(m.telemetrySchema, s.telemetrySample, { batteryPct: null, solarW: null, loadW: null, edgeTempC: null, inferenceFps: null, clockOffsetMs: null })).toBe(true)
    expect(bad(m.telemetrySchema, s.telemetrySample, { batteryPct: 101 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { batteryPct: -1 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { solarW: -5 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { edgeTempC: 200 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { camerasOnline: 9 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { link: { type: 'carrier-pigeon', latencyMs: 1 } })).toBe(false)
  })
})

describe('commands', () => {
  it('rejects an over-long reason and a bad issuedBy', () => {
    expect(bad(m.snapshotRequestSchema, s.snapshotSample, { reason: 'x'.repeat(501) })).toBe(false)
    expect(bad(m.snapshotRequestSchema, s.snapshotSample, { reason: 'x'.repeat(500) })).toBe(true)
    expect(bad(m.snapshotRequestSchema, s.snapshotSample, { issuedBy: { sub: 'u'.repeat(129), name: 'a' } })).toBe(false)
    expect(bad(m.snapshotRequestSchema, s.snapshotSample, { issuedBy: { sub: 'u', name: 'a', email: 'x' } })).toBe(false)
    expect(bad(m.snapshotRequestSchema, s.snapshotSample, { jti: 'abc' })).toBe(false)
  })

  it('validates every PTZ action like the app', () => {
    expect(bad(m.ptzRequestSchema, s.ptzSample, { panDelta: 46 })).toBe(false)
    expect(bad(m.ptzRequestSchema, s.ptzSample, { tiltDelta: -31 })).toBe(false)
    expect(bad(m.ptzRequestSchema, s.ptzSample, { action: 'zoom', zoomDelta: 11 })).toBe(false)
    expect(m.ptzRequestSchema.safeParse({ ...s.ptzSample, action: 'preset', presetId: 33 }).success).toBe(false)
    expect(m.ptzRequestSchema.safeParse({ ...s.ptzSample, action: 'preset', presetId: 32 }).success).toBe(false) // pan/tilt are not allowed on preset
    const home = { ...s.ptzSample, action: 'home' } as Record<string, unknown>
    delete home.panDelta
    delete home.tiltDelta
    expect(m.ptzRequestSchema.safeParse(home).success).toBe(true)
    expect(m.ptzRequestSchema.safeParse({ ...home, action: 'fly' }).success).toBe(false)
  })

  it('rejects a bad live publish path and a bad token', () => {
    expect(bad(m.liveStartRequestSchema, s.liveStartSample, { publishPath: 'rtsp://x' })).toBe(false)
    expect(bad(m.liveStartRequestSchema, s.liveStartSample, { publishPath: `/live/${s.UUID_C}` })).toBe(false)
    // The path names the session of the command, never another one.
    expect(bad(m.liveStartRequestSchema, s.liveStartSample, { publishPath: `live/${s.UUID_A}` })).toBe(false)
    expect(bad(m.liveStartRequestSchema, s.liveStartSample, { publishToken: 't'.repeat(129) })).toBe(false)
    expect(bad(m.liveStartRequestSchema, s.liveStartSample, { publishToken: 'short' })).toBe(false)
    expect(bad(m.liveStartRequestSchema, s.liveStartSample, { publishToken: `${'t'.repeat(31)}@` })).toBe(false)
    expect(bad(m.liveStartRequestSchema, s.liveStartSample, { publishToken: 't'.repeat(128) })).toBe(true)
  })

  it('needs the anonymization flag on a snapshot', () => {
    const ok = s.snapshotResponseSample
    expect(m.snapshotResponseSchema.safeParse(ok).success).toBe(true)
    expect(m.snapshotResponseSchema.safeParse({ ...ok, result: { ...ok.result, anonymized: false } }).success).toBe(false)
    const without: Record<string, unknown> = { ...ok.result }
    delete without.anonymized
    expect(m.snapshotResponseSchema.safeParse({ ...ok, result: without }).success).toBe(false)
  })

  it('checks that status, errorCode and result agree', () => {
    const ok = s.ptzResponseSample
    expect(m.ptzResponseSchema.safeParse({ ...ok, errorCode: 'busy' }).success).toBe(false)
    expect(m.ptzResponseSchema.safeParse({ ...ok, status: 'rejected', errorCode: 'busy' }).success).toBe(false)
    expect(m.ptzResponseSchema.safeParse({ ...ok, status: 'rejected', errorCode: 'busy', result: null }).success).toBe(true)
    expect(m.ptzResponseSchema.safeParse({ ...ok, status: 'failed', errorCode: 'nope', result: null }).success).toBe(false)
    expect(m.ptzResponseSchema.safeParse({ ...ok, result: { position: { pan: 200, tilt: 0, zoom: 1 } } }).success).toBe(false)
  })
})

describe('desired configuration', () => {
  it('rejects bad polygons, zones of another point and duplicate rules', () => {
    expect(bad(m.zonesConfigSchema, s.zonesSample, { version: 0 })).toBe(false)
    const zone = s.zonesSample.zones[0] as Record<string, unknown>
    expect(bad(m.zonesConfigSchema, s.zonesSample, { zones: [{ ...zone, polygon: [[0, 0], [1, 1]] }] })).toBe(false)
    expect(bad(m.zonesConfigSchema, s.zonesSample, { zones: [{ ...zone, polygon: [[0, 0], [1, 1], [20_000, 1]] }] })).toBe(false)
    expect(bad(m.zonesConfigSchema, s.zonesSample, { zones: [{ ...zone, name: 'n'.repeat(81) }] })).toBe(false)
    expect(bad(m.zonesConfigSchema, s.zonesSample, { zones: [{ ...zone, id: 'Z-P02-ACC' }] })).toBe(false)
    const rule = s.rulesSample.rules[0]
    expect(bad(m.rulesConfigSchema, s.rulesSample, { rules: [rule, rule] })).toBe(false)
    expect(bad(m.cfgAckSchema, s.cfgAckSample, { status: 'maybe' })).toBe(false)
  })
})

describe('evidence manifest', () => {
  it('limits the number of files and rejects a bad hash', () => {
    const file = (s.evidenceSample.files[0]) as Record<string, unknown>
    expect(bad(m.evidenceManifestSchema, s.evidenceSample, { files: [] })).toBe(false)
    expect(bad(m.evidenceManifestSchema, s.evidenceSample, { files: Array.from({ length: 5 }, () => file) })).toBe(false)
    expect(bad(m.evidenceManifestSchema, s.evidenceSample, { files: [{ ...file, sha256: 'ABC' }] })).toBe(false)
  })
})

describe('eventSchemaForTopic', () => {
  it('returns a schema for every kind and command', () => {
    for (const kind of ['state', 'inventory', 'obs', 'finding', 'evidence', 'health', 'tel', 'cfg_zones', 'cfg_rules', 'cfg_ack'] as const) {
      expect(m.eventSchemaForTopic(kind)).not.toBeNull()
    }
    expect(m.eventSchemaForTopic('cmd_req', 'ptz')).not.toBeNull()
    expect(m.eventSchemaForTopic('cmd_res', 'config.apply')).not.toBeNull()
    expect(m.eventSchemaForTopic('cmd_req', 'evidence.fetch')).not.toBeNull()
    expect(m.eventSchemaForTopic('cmd_res', 'evidence.fetch')).not.toBeNull()
    expect(m.eventSchemaForTopic('cmd_req')).toBeNull()
  })

  it('validates a full event and the Will event', () => {
    const event = s.edgeEvent(s.MESSAGE_TYPES.finding, s.findingSample)
    expect(m.findingEventSchema.safeParse(event).success).toBe(true)
    expect(m.findingEventSchema.safeParse({ ...event, type: s.MESSAGE_TYPES.health }).success).toBe(false)
    expect(m.stateEventSchema.safeParse(m.makeWillEvent('P-01')).success).toBe(true)
  })
})

describe('finding v0.2 additions', () => {
  it('stays valid without the new fields and bounds the new ones', () => {
    expect(m.findingSchema.safeParse(s.findingSample).success).toBe(true)
    expect(bad(m.findingSchema, s.findingSample, { groupSize: 0 })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { groupSize: 21 })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { groupSize: 1.5 })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { location: { x: 20_000, y: 0 } })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { location: { x: 1, y: 2, z: 3 } })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { modelVersion: 'm'.repeat(41) })).toBe(false)
  })
})

describe('health and telemetry v0.2 additions', () => {
  it('lets link, energy and edge carry their reasons', () => {
    expect(bad(m.healthSchema, s.healthSample, { component: 'link', cameraId: null, status: 'degraded', reason: 'link_degraded' })).toBe(true)
    expect(bad(m.healthSchema, s.healthSample, { component: 'energy', cameraId: null, status: 'degraded', reason: 'battery_low' })).toBe(true)
    expect(bad(m.healthSchema, s.healthSample, { component: 'edge', cameraId: null, status: 'degraded', reason: 'edge_overheat' })).toBe(true)
    expect(bad(m.healthSchema, s.healthSample, { component: 'edge', cameraId: null, status: 'down', reason: 'edge_restart' })).toBe(true)
  })

  it('accepts the new telemetry fields, as optional or null, and bounds them', () => {
    expect(bad(m.telemetrySchema, s.telemetrySample, { linkTxKb: 120, storageUsedPct: 41.5, uptimeSec: 3600 })).toBe(true)
    expect(bad(m.telemetrySchema, s.telemetrySample, { linkTxKb: null, storageUsedPct: null, uptimeSec: null })).toBe(true)
    expect(bad(m.telemetrySchema, s.telemetrySample, { linkTxKb: -1 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { storageUsedPct: 101 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { uptimeSec: 1.5 })).toBe(false)
  })

  it('accepts the load fields of the edge, as optional or null, and bounds them', () => {
    const load = { cpuPct: 37.5, gpuPct: 62, framesVideo: 150, framesAnalyzed: 48, inferenceMs: 83.4 }
    expect(bad(m.telemetrySchema, s.telemetrySample, load)).toBe(true)
    expect(bad(m.telemetrySchema, s.telemetrySample, { cpuPct: null, gpuPct: null, framesVideo: null, framesAnalyzed: null, inferenceMs: null })).toBe(true)
    expect(bad(m.telemetrySchema, s.telemetrySample, { cpuPct: 100.1 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { gpuPct: -1 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { framesVideo: -1 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { framesAnalyzed: 1.5 })).toBe(false)
    expect(bad(m.telemetrySchema, s.telemetrySample, { inferenceMs: 60_001 })).toBe(false)
  })
})

describe('finding path (ADR 0034)', () => {
  const point = (x: number, y: number) => ({ at: '2026-11-12T10:00:00-03:00', x, y })

  it('accepts a path of foot points inside the frame, and a finding without path', () => {
    expect(bad(m.findingSchema, s.findingSample, { path: [point(0, 0), point(1920, 1080)] })).toBe(true)
    expect(bad(m.findingSchema, s.findingSample, { path: [] })).toBe(true)
    expect(m.findingSchema.safeParse(s.findingSample).success).toBe(true)
  })

  it('refuses a point outside the frame, a fraction, a missing field and an id', () => {
    expect(bad(m.findingSchema, s.findingSample, { path: [point(1921, 10)] })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { path: [point(10, 1081)] })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { path: [point(-1, 10)] })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { path: [point(1.5, 10)] })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { path: [{ at: '2026-11-12T10:00:00-03:00', x: 1 }] })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { path: [{ ...point(1, 1), at: '2026-11-12T10:00:00' }] })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { path: [{ ...point(1, 1), trackId: 4 }] })).toBe(false)
    expect(bad(m.findingSchema, s.findingSample, { path: [{ ...point(1, 1), personId: 'x' }] })).toBe(false)
  })

  it('bounds the path to 600 points', () => {
    expect(bad(m.findingSchema, s.findingSample, { path: Array.from({ length: 600 }, () => point(5, 5)) })).toBe(true)
    expect(bad(m.findingSchema, s.findingSample, { path: Array.from({ length: 601 }, () => point(5, 5)) })).toBe(false)
  })
})

describe('evidence.fetch', () => {
  it('rejects a bad kind and a bad finding id', () => {
    expect(bad(m.evidenceFetchRequestSchema, s.evidenceFetchSample, { kind: 'clip' })).toBe(true)
    expect(bad(m.evidenceFetchRequestSchema, s.evidenceFetchSample, { kind: 'video' })).toBe(false)
    expect(bad(m.evidenceFetchRequestSchema, s.evidenceFetchSample, { findingId: 'x' })).toBe(false)
  })

  it('needs durationMs for a clip only', () => {
    const ok = s.evidenceFetchResponseSample
    const result = ok.result
    const clip = { ...result, kind: 'clip', bytes: 4_000_000, durationMs: 8000 }
    expect(m.evidenceFetchResponseSchema.safeParse({ ...ok, result: clip }).success).toBe(true)
    expect(m.evidenceFetchResponseSchema.safeParse({ ...ok, result: { ...clip, durationMs: undefined } }).success).toBe(false)
    expect(m.evidenceFetchResponseSchema.safeParse({ ...ok, result: { ...result, durationMs: 8000 } }).success).toBe(false)
    expect(m.evidenceFetchResponseSchema.safeParse({ ...ok, result: { ...result, bytes: 2_000_000 } }).success).toBe(false)
    expect(m.evidenceFetchResponseSchema.safeParse({ ...ok, result: { ...result, sha256: 'x' } }).success).toBe(false)
  })

  it('accepts the new error codes', () => {
    for (const errorCode of ['not_found', 'gone']) {
      const rejected = { ...s.evidenceFetchResponseSample, status: 'rejected', errorCode, result: null }
      expect(m.evidenceFetchResponseSchema.safeParse(rejected).success).toBe(true)
    }
  })
})

describe('edge update (contract 2.1, ADR 0028)', () => {
  it('refuses a release whose 2 artifacts have the same name', () => {
    const same = { ...s.releaseSample, model: { ...s.releaseSample.model, artifact: { ...s.releaseSample.model.artifact, name: s.releaseSample.software.artifact.name } } }
    expect(m.releaseConfigSchema.safeParse(same).success).toBe(false)
  })

  it.each(['../etc/passwd', 'a/b', 'UPPER.tar', '.hidden', '', 'x'.repeat(65)])('refuses the artifact name %j', (name) => {
    const bad = { ...s.releaseSample, software: { ...s.releaseSample.software, artifact: { ...s.releaseSample.software.artifact, name } } }
    expect(m.releaseConfigSchema.safeParse(bad).success).toBe(false)
  })

  it('refuses a sequence below 1, a bad hash and an artifact over 2 GiB', () => {
    expect(bad(m.releaseConfigSchema, s.releaseSample, { sequence: 0 })).toBe(false)
    const hash = { ...s.releaseSample, model: { ...s.releaseSample.model, artifact: { ...s.releaseSample.model.artifact, sha256: 'A'.repeat(64) } } }
    expect(m.releaseConfigSchema.safeParse(hash).success).toBe(false)
    const big = { ...s.releaseSample, model: { ...s.releaseSample.model, artifact: { ...s.releaseSample.model.artifact, bytes: m.MAX_RELEASE_ARTIFACT_BYTES + 1 } } }
    expect(m.releaseConfigSchema.safeParse(big).success).toBe(false)
  })

  it('needs an error code exactly for rolled_back, rejected and failed', () => {
    for (const phase of m.UPDATE_PHASES) {
      const final = phase === 'rolled_back' || phase === 'rejected' || phase === 'failed'
      expect(bad(m.updateStatusSchema, s.updateSample, { phase, errorCode: null }), phase).toBe(!final)
      expect(bad(m.updateStatusSchema, s.updateSample, { phase, errorCode: 'health_check_failed' }), phase).toBe(final)
    }
  })

  it('accepts a PTZ zoom up to 40 and refuses 41', () => {
    const position = (zoom: number) => ({ ...s.ptzResponseSample, result: { position: { pan: 0, tilt: 0, zoom } } })
    expect(m.ptzResponseSchema.safeParse(position(40)).success).toBe(true)
    expect(m.ptzResponseSchema.safeParse(position(41)).success).toBe(false)
  })
})
