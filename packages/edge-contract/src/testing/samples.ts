// Valid samples of every message. Used by the specs only. Not exported from index.ts.
import type { z } from 'zod'
import { makeEvent, MESSAGE_TYPES, edgeSource, CLOUD_SOURCE } from '../envelope.ts'
import type { CloudEvent } from '../envelope.ts'
import type { findingSchema, healthSchema, telemetrySchema } from '../messages.ts'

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
  cameras: [{ cameraId: 'P-01-PTZ-1', online: true }, { cameraId: 'P-01-TOP', online: false }],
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

export const evidenceSample = {
  findingId: UUID_A,
  pointId: 'P-01',
  cameraId: 'P-01-PTZ-1',
  files: [{ kind: 'clip', sha256: SHA, bytes: 4_000_000, capturedAt: T0, capturedUntil: '2026-11-12T10:00:08-03:00' }],
}

export const healthSample: z.input<typeof healthSchema> = {
  component: 'camera',
  cameraId: 'P-01-TOP',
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
  camerasOnline: 4,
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

export function edgeEvent<T>(type: string, data: T, seq = 1, pointId = 'P-01'): CloudEvent<T> {
  return makeEvent({ type, source: edgeSource(pointId), data, seq, time: T0, sentAt: T0 })
}

export function cloudEvent<T>(type: string, data: T, seq = 1): CloudEvent<T> {
  return makeEvent({ type, source: CLOUD_SOURCE, data, seq, time: '2026-11-12T10:00:00Z', sentAt: '2026-11-12T10:00:00Z' })
}

export { MESSAGE_TYPES }
