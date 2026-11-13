import { describe, expect, it } from 'vitest'
import type { DatasetZone } from '../../shared/ola1-compute'
import type { EdgeConfig } from './config'
import { edgeStartDecision, relayConfigured } from './config'
import {
  chooseZone,
  CLOCK_SKEW_TOLERANCE_SECONDS,
  derivePointStatus,
  fleetLinkType,
  formatFindingCode,
  highestCodeNumber,
  mapFinding,
  normalizeBoxes,
  publicationTiming,
} from './map'
import { backoffDelay } from './mqtt'

const T = Date.parse('2026-11-12T13:00:00Z')

describe('publicationTiming (KPI-15)', () => {
  it('is receivedAt - capturedAt, on time up to 120 s', () => {
    expect(publicationTiming(T, T + 120_000)).toEqual({ latencySeconds: 120, publishedOnTime: true, clockSkewSeconds: null })
    expect(publicationTiming(T, T + 121_000)).toEqual({ latencySeconds: 121, publishedOnTime: false, clockSkewSeconds: null })
  })

  it('gives 0 s for a small skew inside the tolerance, never a negative latency', () => {
    expect(publicationTiming(T + 5000, T)).toEqual({ latencySeconds: 0, publishedOnTime: true, clockSkewSeconds: null })
  })

  it('flags a capture time in the future beyond the tolerance', () => {
    const skew = (CLOCK_SKEW_TOLERANCE_SECONDS + 1) * 1000
    expect(publicationTiming(T + skew, T)).toEqual({ latencySeconds: null, publishedOnTime: null, clockSkewSeconds: CLOCK_SKEW_TOLERANCE_SECONDS + 1 })
  })
})

describe('codes and zones', () => {
  it('continues the numbering of the dataset with 5 digits', () => {
    expect(highestCodeNumber([{ code: 'H-02673' }, { code: 'H-00010' }, { code: 'X-9' }])).toBe(2673)
    expect(formatFindingCode(2674)).toBe('H-02674')
  })

  const zone = (id: string, cameraIds: string[]): DatasetZone => ({ id, pointId: 'P-01', name: id, kind: 'monitoring', kindLabel: '', polygon: [[0, 0], [10, 0], [10, 10], [0, 10]], cameraIds, activeEventTypeIds: [], schedule: 'always', publishedVersion: 1 })
  const zones = [zone('Z-P01-ACC', ['P-01-PTZ-1']), zone('Z-P01-EXC', ['P-01-PTZ-2'])]

  it('keeps a known zone, else takes the zone of the camera, else the first zone of the point', () => {
    expect(chooseZone(zones, 'P-01', 'P-01-PTZ-1', 'Z-P01-EXC')).toEqual({ zoneId: 'Z-P01-EXC', source: 'event' })
    expect(chooseZone(zones, 'P-01', 'P-01-PTZ-2', null)).toEqual({ zoneId: 'Z-P01-EXC', source: 'default' })
    expect(chooseZone(zones, 'P-01', 'P-01-TOP', null)).toEqual({ zoneId: 'Z-P01-ACC', source: 'default' })
    expect(chooseZone(zones, 'P-01', 'P-01-TOP', 'Z-P01-XYZ')).toEqual({ zoneId: 'Z-P01-ACC', source: 'unknown_zone' })
    expect(chooseZone(zones, 'P-02', 'P-02-TOP', null)).toBeNull()
  })

  it('turns boxes in pixels into fractions of the frame', () => {
    const boxes = normalizeBoxes({ frame: { width: 1000, height: 500 }, boxes: [{ kind: 'person', bbox: [100, 50, 200, 250] }, { kind: 'vehicle', bbox: [0, 0, 500, 500] }] }, 'Sin casco')
    expect(boxes).toEqual([
      { label: 'Sin casco', ok: false, bbox: [0.1, 0.1, 0.2, 0.5] },
      { label: 'Equipo móvil', ok: true, bbox: [0, 0, 0.5, 1] },
    ])
  })
})

describe('mapFinding', () => {
  const base = {
    findingId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c',
    eventTypeId: 'no_vest' as const,
    severity: 'critical' as const,
    pointId: 'P-01',
    cameraId: 'P-01-PTZ-1',
    zoneId: 'Z-P01-ACC',
    capturedAt: new Date(T).toISOString(),
    confidence: 0.87654,
    condition: 'night' as const,
    frame: { width: 1280, height: 720 },
    boxes: [{ kind: 'person' as const, bbox: [10, 10, 10, 10] as [number, number, number, number] }],
    anonymized: true as const,
    anonymizedAt: 'edge' as const,
    evidence: { thumbnail: null, clip: { sha256: 'a'.repeat(64), bytes: 10, durationMs: 8400 } },
    status: 'open' as const,
    closedAt: null,
  }
  const shift = -1000 * 86_400_000
  const ctx = {
    receivedWallMs: T + 30_000,
    eventWallMs: T + 2000,
    sentWallMs: T + 3000,
    toDataset: (ms: number) => ms + shift,
    code: 'H-02674',
    zone: { zoneId: 'Z-P01-ACC', source: 'event' as const },
    zones: new Map<string, DatasetZone>(),
    point: { location: { lat: -24.1, lon: -69.2 } },
    typeLabel: 'Sin chaleco',
    modelVersion: 'm',
    rulesVersion: 'r',
  }

  it('maps the times to the dataset time base and keeps the latency', () => {
    const { finding } = mapFinding(base, ctx)
    expect(finding.capturedAt).toBe(new Date(T + shift).toISOString())
    expect(finding.detectedAt).toBe(new Date(T + 2000 + shift).toISOString())
    expect(finding.publishedAt).toBe(new Date(T + 30_000 + shift).toISOString())
    expect(finding).toMatchObject({ latencySeconds: 30, publishedOnTime: true, queuedLocally: false, code: 'H-02674', groupSize: 1, confidence: 0.877 })
  })

  it('starts as pending, with the privacy data of the edge and no clip URL before the upload', () => {
    const { finding } = mapFinding(base, ctx)
    expect(finding.review.status).toBe('pending')
    expect(finding.evidence).toMatchObject({ anonymized: true, anonymizedAt: 'edge', clipUrl: null, clipSeconds: 8, complete: false })
    expect(finding.location).toMatchObject({ lat: -24.1, lon: -69.2 })
  })

  it('marks a finding queued on the edge when it was sent long after the capture', () => {
    expect(mapFinding(base, { ...ctx, sentWallMs: T + 60_000, receivedWallMs: T + 61_000 }).finding.queuedLocally).toBe(true)
  })

  it('uses the receive time as capture time when the edge clock is ahead', () => {
    const { finding, timing } = mapFinding({ ...base, capturedAt: new Date(T + 600_000).toISOString() }, ctx)
    expect(timing.clockSkewSeconds).toBe(570)
    expect(finding.capturedAt).toBe(finding.publishedAt)
    expect(finding.latencySeconds).toBeNull()
  })
})

describe('derivePointStatus', () => {
  const view = { connected: true, lastSignalWallMs: T, cameras: new Map([['P-01-TOP', true]]), health: new Map() }

  it('is operating with a recent signal', () => {
    expect(derivePointStatus(view, T + 60_000, 30)).toEqual({ status: 'operating', statusReason: null })
  })

  it('is offline after the Will or after 2 heartbeat periods without a message', () => {
    expect(derivePointStatus({ ...view, connected: false }, T, 30).status).toBe('offline')
    expect(derivePointStatus(view, T + 60_001, 30).status).toBe('offline')
  })

  it('is attention with a camera down or a component that is not ok', () => {
    expect(derivePointStatus({ ...view, cameras: new Map([['P-01-TOP', false]]) }, T, 30)).toEqual({ status: 'attention', statusReason: 'Cámara sin video: P-01-TOP' })
    const health = new Map([['energy:', { component: 'energy' as const, cameraId: null, status: 'degraded' as const, reason: 'battery_low' as const }]])
    expect(derivePointStatus({ ...view, health }, T, 30)).toEqual({ status: 'attention', statusReason: 'Batería baja · Energía' })
  })

  it('maps the link types of the contract to the fleet types', () => {
    expect(fleetLinkType('satellite')).toBe('starlink')
    expect(fleetLinkType('5g')).toBe('cellular')
    expect(fleetLinkType('fiber')).toBeNull()
  })
})

describe('edgeStartDecision', () => {
  const ok: EdgeConfig = {
    enabled: true,
    mqttUrl: 'mqtts://mqtt:8883',
    caFile: '/pki/cloud/ca.crt',
    certFile: '/pki/cloud/client.crt',
    keyFile: '/pki/cloud/client.key',
    cmdSigningKeyFile: '',
    evidenceDir: '/tmp/evidence',
    evidenceQuotaBytes: 10_000_000_000,
    uploadToken: 'x'.repeat(32),
    heartbeatSeconds: 30,
    relayWhepUrl: '',
    relayHookSecret: '',
    liveSessionSeconds: 300,
    snapshotSeconds: 30,
  }
  const dev = { mock: true, production: false }

  it('starts with a complete configuration in development', () => {
    expect(edgeStartDecision(ok, dev)).toEqual({ start: true })
    expect(edgeStartDecision({ ...ok, enabled: false }, dev)).toEqual({ start: false, reason: 'disabled' })
  })

  it('never starts in production (no flag allows it), and needs the mock dataset', () => {
    expect(edgeStartDecision(ok, { mock: true, production: true })).toMatchObject({ start: false, reason: 'production' })
    // An old setting NUXT_OLA1_EDGE_ALLOW_IN_PRODUCTION has no field any more and changes nothing.
    expect(edgeStartDecision({ ...ok, allowInProduction: true } as EdgeConfig, { mock: true, production: true })).toMatchObject({ start: false, reason: 'production' })
    expect(edgeStartDecision(ok, { mock: false, production: false })).toMatchObject({ start: false, reason: 'needs_mock' })
  })

  it('lists the names of the missing settings, never their values', () => {
    const decision = edgeStartDecision({ ...ok, mqttUrl: 'mqtt://user:secret@mqtt:1883', caFile: '', uploadToken: 'short-secret' }, dev)
    expect(decision).toMatchObject({ start: false, reason: 'missing_settings' })
    const text = JSON.stringify(decision)
    expect(text).toContain('NUXT_OLA1_EDGE_MQTT_URL')
    expect(text).toContain('NUXT_OLA1_EDGE_CA_FILE')
    expect(text).toContain('NUXT_OLA1_EDGE_UPLOAD_TOKEN')
    expect(text).not.toMatch(/secret/)
  })

  it('refuses a plain mqtt:// URL and credentials inside the URL', () => {
    expect(edgeStartDecision({ ...ok, mqttUrl: 'mqtt://mqtt:1883' }, dev).start).toBe(false)
    expect(edgeStartDecision({ ...ok, mqttUrl: 'mqtts://u:p@mqtt:8883' }, dev).start).toBe(false)
  })
})

describe('backoffDelay', () => {
  it('doubles from 1 s up to 30 s, with at most 20 % jitter', () => {
    expect([0, 1, 2, 5, 20].map(n => backoffDelay(n, () => 0))).toEqual([1000, 2000, 4000, 30_000, 30_000])
    expect(backoffDelay(0, () => 1)).toBe(1200)
  })
})

describe('relayConfigured', () => {
  const base = { relayWhepUrl: 'http://media-relay:8889', relayHookSecret: 's'.repeat(32) } as EdgeConfig

  it('needs a plain http(s) base URL and a hook secret of 32 characters or more', () => {
    expect(relayConfigured(base)).toBe(true)
    expect(relayConfigured({ ...base, relayHookSecret: 's'.repeat(31) })).toBe(false)
    for (const relayWhepUrl of ['', 'ftp://media-relay:8889', 'http://u:p@media-relay:8889', 'http://media-relay:8889/x', 'http://media-relay:8889/?a=1', 'not a url']) {
      expect(relayConfigured({ ...base, relayWhepUrl }), relayWhepUrl).toBe(false)
    }
  })
})
