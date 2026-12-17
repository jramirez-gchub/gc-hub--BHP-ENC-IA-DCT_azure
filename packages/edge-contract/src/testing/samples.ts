// Valid samples of every message. Used by the specs only. Not exported from index.ts.
import type { z } from 'zod'
import { makeEvent, MESSAGE_TYPES, edgeSource, CLOUD_SOURCE } from '../envelope.ts'
import type { CloudEvent } from '../envelope.ts'
import type { findingSchema, healthSchema, telemetrySchema } from '../messages.ts'
import type { inventorySchema, observationsSchema } from '../inventory.ts'

export const UUID_A = '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c'
export const UUID_B = '9b1d4a6c-2e8f-4b3a-9c5d-7e6f5a4b3c2d'
export const UUID_C = 'c4a9e2d7-6b1f-4c8e-a3d5-0f9e8d7c6b5a'
export const SHA = 'a'.repeat(64)
export const T0 = '2026-11-12T10:00:00-03:00'

export const stateSample = {
  online: true,
  softwareVersion: '0.1.0',
  modelVersion: 'ppe-2026.11',
  rulesVersion: 'r-7',
  zonesVersion: 3,
  bootId: UUID_A,
  uptimeSec: 86_400,
  cameras: [{ cameraId: 'P-01-PTZ-1', online: true }, { cameraId: 'P-01-PAN-1', online: false }],
  queuedEvents: 0,
}

export const willSample = { online: false, reason: 'connection_lost' }

export const findingSample: z.input<typeof findingSchema> = {
  findingId: UUID_A,
  eventTypeId: 'no_helmet',
  severity: 'critical',
  pointId: 'P-01',
  cameraId: 'P-01-PTZ-1',
  zoneId: 'Z-P01-ACC',
  capturedAt: T0,
  confidence: 0.91,
  condition: 'dust',
  frame: { width: 1920, height: 1080 },
  boxes: [{ kind: 'person', bbox: [100, 200, 80, 160] }],
  anonymized: true,
  anonymizedAt: 'edge',
  evidence: { thumbnail: { sha256: SHA, bytes: 20_000 }, clip: null },
  status: 'open',
  closedAt: null,
}

/** A finding with every optional field of contract v0.2. */
export const findingV2Sample: z.input<typeof findingSchema> = {
  ...findingSample,
  location: { x: 12.5, y: -3.2 },
  groupSize: 2,
  modelVersion: 'ppe-2026.11',
  rulesVersion: 'r-7',
  path: [
    { at: '2026-11-12T09:59:30-03:00', x: 140, y: 360 },
    { at: '2026-11-12T10:00:00-03:00', x: 150, y: 372 },
  ],
}

export const observationsSample: z.input<typeof observationsSchema> = {
  pointId: 'P-01',
  zoneId: 'Z-P01-ACC',
  periodStart: '2026-11-12T09:00:00-03:00',
  periodEnd: '2026-11-12T10:00:00-03:00',
  condition: 'normal',
  observations: 40,
  compliant: 35,
  noHelmet: 3,
  noVest: 2,
  dataGap: false,
}

/** An observations message with the anonymous occupancy of the camera (contract v0.2). */
export const observationsOccupancySample: z.input<typeof observationsSchema> = {
  ...observationsSample,
  occupancy: {
    cameraId: 'P-01-PAN-1',
    cols: 4,
    rows: 2,
    frame: { width: 1920, height: 1080 },
    cells: [0, 3, 1, 0, 0, 12, 40, 2],
  },
}

export const inventorySample: z.input<typeof inventorySchema> = {
  pointId: 'P-01',
  name: 'Acceso Norte',
  front: 'Carguío',
  activation: 'operating',
  activatedAt: '2026-10-01T08:00:00-03:00',
  location: { lat: -24.2, lon: -69.1 },
  softwareVersion: '0.2.0',
  modelVersion: 'ppe-2026.11',
  rulesVersion: 'r-7',
  cameras: [
    {
      cameraId: 'P-01-PAN-1',
      code: 'PAN-1',
      role: 'panoramic',
      label: 'Panorámica 1',
      position: { x: 0, y: 0, heightM: 6 },
      panDeg: 90,
      tiltDeg: -10,
      hfovDeg: 180,
      rangeM: 80,
    },
    {
      cameraId: 'P-01-PAN-2',
      code: 'PAN-2',
      role: 'panoramic',
      label: 'Panorámica 2',
      position: { x: 0, y: 0, heightM: 6 },
      panDeg: 270,
      tiltDeg: -10,
      hfovDeg: 180,
      rangeM: 80,
    },
    ...[1, 2, 3].map(n => ({
      cameraId: `P-01-PTZ-${n}`,
      code: `PTZ-${n}`,
      role: 'ptz' as const,
      label: `PTZ ${n}`,
      position: { x: 5 * n, y: 5, heightM: 8 },
      panDeg: 0,
      tiltDeg: -30,
      hfovDeg: 60,
      rangeM: 150,
      ptz: {
        panRange: { min: -180, max: 180 },
        tiltRange: { min: -90, max: 20 },
        zoomRange: { min: 1, max: 20 },
        presets: [{ id: 1, name: 'Acceso' }],
        homePreset: 1,
      },
    })),
  ],
  zonesVersion: 3,
  zones: [{
    zoneId: 'Z-P01-ACC',
    kind: 'restricted',
    name: 'Acceso',
    polygon: [[0, 0], [10, 0], [10, 10]],
    cameraIds: ['P-01-PTZ-1'],
    activeEventTypeIds: ['no_helmet', 'no_vest'],
  }],
  plan: {
    extent: { minX: -50, minY: -50, maxX: 50, maxY: 50 },
    features: [{ kind: 'road', label: 'Camino', shape: 'polyline', points: [[-50, 0], [50, 0]] }],
  },
}

export const evidenceSample = {
  findingId: UUID_A,
  pointId: 'P-01',
  cameraId: 'P-01-PTZ-1',
  files: [{ kind: 'clip', sha256: SHA, bytes: 4_000_000, capturedAt: T0, capturedUntil: '2026-11-12T10:00:08-03:00' }],
}

export const healthSample: z.input<typeof healthSchema> = {
  component: 'camera',
  cameraId: 'P-01-PAN-1',
  status: 'down',
  reason: 'video_loss',
  observedAt: T0,
}

export const telemetrySample: z.input<typeof telemetrySchema> = {
  batteryPct: 82,
  solarW: 400,
  loadW: 150,
  link: { type: 'lte', latencyMs: 80 },
  edgeTempC: 41.5,
  inferenceFps: 12,
  camerasOnline: 5,
  queueLength: 0,
  clockOffsetMs: 12,
  observedAt: T0,
}

const requestBase = {
  issuedBy: { sub: 'user-123', name: 'Ana Pérez' },
  reason: null,
  expiresAt: '2026-11-12T10:00:10-03:00',
  jti: UUID_B,
}

export const ptzSample = { ...requestBase, cameraId: 'P-01-PTZ-1', action: 'move', panDelta: 10, tiltDelta: -5 }
export const liveStartSample = {
  ...requestBase,
  cameraId: 'P-01-PTZ-1',
  sessionId: UUID_C,
  publishPath: `live/${UUID_C}`,
  publishToken: 'test-publish-token-0123456789abcdef',
  sessionExpiresAt: '2026-11-12T10:05:00-03:00',
}
export const liveStopSample = { ...requestBase, cameraId: 'P-01-PTZ-1', sessionId: UUID_C }
export const snapshotSample = { ...requestBase, cameraId: 'P-01-PTZ-1' }
export const configApplySample = { ...requestBase, kind: 'zones', version: 4 }

const responseBase = { requestId: UUID_A, status: 'ok', errorCode: null, completedAt: T0 }
export const ptzResponseSample = { ...responseBase, result: { position: { pan: 10, tilt: -5, zoom: 1 } } }
export const liveStartResponseSample = { ...responseBase, result: { sessionId: UUID_C } }
export const liveStopResponseSample = { ...responseBase, result: { sessionId: UUID_C } }
export const snapshotResponseSample = { ...responseBase, result: { thumbnail: { sha256: SHA, bytes: 1000 }, capturedAt: T0, anonymized: true } }
export const configApplyResponseSample = { ...responseBase, result: { kind: 'zones', version: 4 } }

export const mlacSample = { ...requestBase, cameraId: 'P-01-PTZ-1', action: 'start' }
export const mlacResponseSample = {
  ...responseBase,
  result: { state: 'running', stage: 'matching', stageDone: 3, stageTotal: 12, elapsedSec: 90.5, points: 0, message: null, requirements: [{ id: 'gpu_matcher', ok: false }] },
}

export const evidenceFetchSample = { ...requestBase, findingId: UUID_A, kind: 'thumbnail' }
export const evidenceFetchResponseSample = {
  ...responseBase,
  result: { kind: 'thumbnail', sha256: SHA, bytes: 20_000, frame: { width: 1920, height: 1080 } },
}

export const zonesSample = {
  version: 4,
  pointId: 'P-01',
  publishedAt: T0,
  zones: [{ id: 'Z-P01-ACC', kind: 'restricted', name: 'Acceso', polygon: [[0, 0], [10, 0], [10, 10]] }],
}
export const rulesSample = {
  version: 2,
  pointId: 'P-01',
  publishedAt: T0,
  rules: [{ eventTypeId: 'no_helmet', enabled: true, severity: 'critical' }],
}
export const cfgAckSample = { kind: 'zones', version: 4, appliedAt: T0, status: 'applied' }
export const releaseSample = {
  releaseId: UUID_A,
  pointId: 'P-01',
  sequence: 3,
  publishedAt: T0,
  software: { version: 'sim-edge/0.2.0', artifact: { name: 'sim-edge-0.2.0.tar', sha256: SHA, bytes: 2_097_152 } },
  model: { version: 'epp-v1.4', artifact: { name: 'epp-v1.4.onnx', sha256: 'b'.repeat(64), bytes: 1_048_576 } },
  conditions: { minBatteryPct: 40, notBefore: null },
}
export const updateSample = {
  releaseId: UUID_A,
  sequence: 3,
  phase: 'downloading',
  progressPct: 25,
  errorCode: null,
  softwareVersion: 'sim-edge/0.1.0',
  modelVersion: 'epp-v1.3',
  at: T0,
}

export function edgeEvent<T>(type: string, data: T, seq = 1, pointId = 'P-01'): CloudEvent<T> {
  return makeEvent({ type, source: edgeSource(pointId), data, seq, time: T0, sentAt: T0 })
}

export function cloudEvent<T>(type: string, data: T, seq = 1): CloudEvent<T> {
  return makeEvent({ type, source: CLOUD_SOURCE, data, seq, time: '2026-11-12T10:00:00Z', sentAt: '2026-11-12T10:00:00Z' })
}

export { MESSAGE_TYPES }
