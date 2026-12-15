import { describe, expect, it } from 'vitest'
import { MAX_MESSAGE_BYTES, parseEvent } from './envelope.ts'
import { inventoryEventSchema, inventorySchema, observationsEventSchema, observationsSchema } from './inventory.ts'
import { eventSchemaForTopic } from './messages.ts'
import * as s from './testing/samples.ts'

function patch(schema: { safeParse: (v: unknown) => { success: boolean } }, sample: unknown, change: Record<string, unknown>): boolean {
  return schema.safeParse({ ...(sample as Record<string, unknown>), ...change }).success
}

/** `n` points on a circle, rounded to 0.01 m as the README asks. */
function ring(n: number, radius: number): [number, number][] {
  return Array.from({ length: n }, (_, i) => [
    Math.round(Math.cos((i / n) * 2 * Math.PI) * radius * 100) / 100,
    Math.round(Math.sin((i / n) * 2 * Math.PI) * radius * 100) / 100,
  ])
}

function maximalInventory() {
  const codes = ['PAN-1', 'PAN-2', 'PTZ-1', 'PTZ-2', 'PTZ-3', 'PTZ-4', 'PTZ-5', 'PTZ-6'] as const
  const cameras = codes.map(code => ({
    cameraId: `P-01-${code}`,
    code,
    role: code.startsWith('PAN') ? 'panoramic' : 'ptz',
    label: `Camara ${code} con una etiqueta larga de ejemplo`,
    position: { x: 123.45, y: -67.89, heightM: 12.5 },
    panDeg: 123.4,
    tiltDeg: -12.3,
    hfovDeg: 60.5,
    rangeM: 150,
    ...(code.startsWith('PTZ')
      ? {
          ptz: {
            panRange: { min: -180, max: 180 },
            tiltRange: { min: -90, max: 20 },
            zoomRange: { min: 1, max: 20 },
            presets: Array.from({ length: 16 }, (_, i) => ({ id: i + 1, name: `Preset numero ${i + 1} de ejemplo` })),
            homePreset: 1,
          },
        }
      : {}),
  }))
  const zoneCodes = ['ACC', 'CAR', 'PLA', 'EXC', 'LIM', 'MON']
  const zones = zoneCodes.map(code => ({
    zoneId: `Z-P01-${code}`,
    kind: 'monitoring',
    name: `Zona de monitoreo ${code} con nombre largo`,
    polygon: ring(32, 80),
    cameraIds: cameras.map(c => c.cameraId),
    activeEventTypeIds: ['no_helmet', 'no_vest', 'restricted_zone_entry', 'person_vehicle_proximity', 'phone_in_prohibited_zone', 'phone_use'],
  }))
  const features = Array.from({ length: 60 }, (_, i) => ({
    kind: 'bench',
    label: `Elemento ${i + 1} del plano`,
    shape: 'polygon',
    points: ring(24, 40 + i),
  }))
  return {
    ...s.inventorySample,
    cameras,
    zones,
    plan: { extent: { minX: -500, minY: -500, maxX: 500, maxY: 500 }, features },
  }
}

describe('inventory', () => {
  it('fits the 64 KiB message limit with a maximal realistic inventory (8 cameras, 6 zones, 60 features)', () => {
    const data = maximalInventory()
    expect(inventorySchema.safeParse(data).success).toBe(true)
    const event = s.edgeEvent('cl.gchub.edge.inventory.v1', data)
    const raw = JSON.stringify(event)
    const bytes = Buffer.byteLength(raw, 'utf8')
    // Documented bound: coordinates rounded to 0.01 m keep this case near 32 KiB. The parser enforces the 64 KiB limit.
    expect(bytes).toBeLessThan(MAX_MESSAGE_BYTES)
    expect(bytes).toBeLessThan(40 * 1024)
    const parsed = parseEvent(inventoryEventSchema, raw)
    expect(parsed.ok).toBe(true)
  })

  it('rejects lists over their limit', () => {
    const cameras = Array.from({ length: 9 }, () => s.inventorySample.cameras[0])
    expect(patch(inventorySchema, s.inventorySample, { cameras })).toBe(false)
    const zone = s.inventorySample.zones[0]
    expect(patch(inventorySchema, s.inventorySample, { zones: Array.from({ length: 21 }, () => zone) })).toBe(false)
    const plan = s.inventorySample.plan
    const feature = plan?.features[0]
    expect(patch(inventorySchema, s.inventorySample, { plan: { ...plan, features: Array.from({ length: 81 }, () => feature) } })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { plan: { ...plan, features: [{ ...feature, points: ring(25, 5) }] } })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { zones: [{ ...zone, polygon: ring(33, 5) }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { zones: [{ ...zone, polygon: ring(2, 5) }] })).toBe(false)
  })

  it('checks that ids belong to the point and are consistent', () => {
    const [pan, , ptz] = s.inventorySample.cameras
    expect(patch(inventorySchema, s.inventorySample, { activation: 'not_activated' })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, cameraId: 'P-02-PAN-1' }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, code: 'PAN-2' }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { zones: [{ ...s.inventorySample.zones[0], cameraIds: ['P-01-PTZ-9'] }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [pan, ptz], zones: [{ ...s.inventorySample.zones[0], cameraIds: ['P-01-PTZ-3'] }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { zones: [{ ...s.inventorySample.zones[0], zoneId: 'Z-P02-ACC' }] })).toBe(false)
  })

  it('accepts the sample layout and the P-01-PAN-1 id', () => {
    expect(inventorySchema.safeParse(s.inventorySample).success).toBe(true)
    expect(s.inventorySample.cameras.map(c => c.cameraId)).toEqual(['P-01-PAN-1', 'P-01-PAN-2', 'P-01-PTZ-1', 'P-01-PTZ-2', 'P-01-PTZ-3'])
  })

  it('rejects the old TOP camera and ids out of range', () => {
    const [pan] = s.inventorySample.cameras
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, cameraId: 'P-01-TOP', code: 'TOP' }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, cameraId: 'P-01-PAN-9', code: 'PAN-9' }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, cameraId: 'P-01-PAN-0', code: 'PAN-0' }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, kind: 'ptz_ai' }] })).toBe(false)
  })

  it('ties the role to the code prefix and to the ptz block', () => {
    const [pan, , ptz] = s.inventorySample.cameras
    expect(patch(inventorySchema, s.inventorySample, { cameras: [pan, { ...pan, ptz: ptz?.ptz, cameraId: 'P-01-PAN-2', code: 'PAN-2' }] })).toBe(false)
    const ptzWithoutBlock = { ...ptz, ptz: undefined }
    expect(patch(inventorySchema, s.inventorySample, { cameras: [pan, ptzWithoutBlock] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [pan, { ...ptz, role: 'panoramic' }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, role: 'ptz' }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [pan, ptz] })).toBe(true)
  })

  it('needs 1 to 8 cameras, at least 1 panoramic, with unique ids', () => {
    const [pan, , ptz] = s.inventorySample.cameras
    expect(patch(inventorySchema, s.inventorySample, { cameras: [ptz], zones: [] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [], zones: [] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [pan, pan], zones: [] })).toBe(false)
    const nine = Array.from({ length: 9 }, (_, i) => (i === 0 ? pan : { ...ptz, cameraId: `P-01-PTZ-${i}`, code: `PTZ-${i}` }))
    expect(patch(inventorySchema, s.inventorySample, { cameras: nine, zones: [] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: nine.slice(0, 8), zones: [] })).toBe(true)
  })

  it('accepts a point that is not activated with its cameras and no zones', () => {
    const idle = { ...s.inventorySample, activation: 'not_activated', activatedAt: null, zones: [], zonesVersion: 0, plan: undefined }
    expect(inventorySchema.safeParse(idle).success).toBe(true)
  })

  it('rejects bad ranges and unknown fields in cameras and plan', () => {
    const [pan, , top] = s.inventorySample.cameras
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, rangeM: 0 }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, hfovDeg: 200 }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [{ ...pan, ip: '10.0.0.1' }] })).toBe(false)
    const ptzConfig = top?.ptz
    expect(patch(inventorySchema, s.inventorySample, { cameras: [pan, { ...top, ptz: { ...ptzConfig, panRange: { min: 10, max: -10 } } }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { cameras: [pan, { ...top, ptz: { ...ptzConfig, presets: Array.from({ length: 17 }, (_, i) => ({ id: i + 1, name: 'p' })) } }] })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { plan: { extent: { minX: 5, minY: 0, maxX: 1, maxY: 10 }, features: [] } })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { plan: { extent: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, features: [{ kind: 'lake', shape: 'polygon', points: ring(4, 1) }] } })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { plan: { extent: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, features: [{ kind: 'road', shape: 'polygon', points: ring(2, 1) }] } })).toBe(false)
    expect(patch(inventorySchema, s.inventorySample, { location: { lat: 91, lon: 0 } })).toBe(false)
  })
})

describe('observations', () => {
  it('rejects bad counts', () => {
    expect(patch(observationsSchema, s.observationsSample, { compliant: 41 })).toBe(false)
    expect(patch(observationsSchema, s.observationsSample, { noHelmet: 50, noVest: 31 })).toBe(false)
    expect(patch(observationsSchema, s.observationsSample, { noHelmet: 40, noVest: 40 })).toBe(true)
    expect(patch(observationsSchema, s.observationsSample, { observations: -1 })).toBe(false)
    expect(patch(observationsSchema, s.observationsSample, { observations: 1.5 })).toBe(false)
    expect(patch(observationsSchema, s.observationsSample, { dataGap: 'no' })).toBe(false)
  })

  it('checks the period (1 to 60 minutes, end after start)', () => {
    const start = '2026-11-12T09:00:00-03:00'
    expect(patch(observationsSchema, s.observationsSample, { periodEnd: start })).toBe(false)
    expect(patch(observationsSchema, s.observationsSample, { periodEnd: '2026-11-12T08:00:00-03:00' })).toBe(false)
    expect(patch(observationsSchema, s.observationsSample, { periodEnd: '2026-11-12T09:00:30-03:00' })).toBe(false)
    expect(patch(observationsSchema, s.observationsSample, { periodEnd: '2026-11-12T09:01:00-03:00' })).toBe(true)
    expect(patch(observationsSchema, s.observationsSample, { periodEnd: '2026-11-12T10:01:00-03:00' })).toBe(false)
  })

  it('accepts the anonymous occupancy (ADR 0034) and refuses a bad grid', () => {
    const grid = s.observationsOccupancySample.occupancy!
    expect(observationsSchema.safeParse(s.observationsOccupancySample).success).toBe(true)
    expect(observationsSchema.safeParse(s.observationsSample).success).toBe(true)
    const withOccupancy = (change: Record<string, unknown>) => patch(observationsSchema, s.observationsSample, { occupancy: { ...grid, ...change } })
    expect(withOccupancy({})).toBe(true)
    expect(withOccupancy({ cells: [1, 2, 3] })).toBe(false) // length is not cols x rows
    expect(withOccupancy({ cols: 0, cells: [] })).toBe(false)
    expect(withOccupancy({ cols: 65, rows: 1, cells: Array.from({ length: 65 }, () => 0) })).toBe(false)
    expect(withOccupancy({ cols: 64, rows: 64, cells: Array.from({ length: 4096 }, () => 0) })).toBe(true)
    expect(withOccupancy({ cells: [0, 0, 0, 0, 0, 0, 0, 10_000_001] })).toBe(false)
    expect(withOccupancy({ cells: [0, 0, 0, 0, 0, 0, 0, -1] })).toBe(false)
    expect(withOccupancy({ cells: [0, 0, 0, 0, 0, 0, 0, 1.5] })).toBe(false)
    expect(withOccupancy({ cameraId: 'P-02-PAN-1' })).toBe(false) // camera of another point
    expect(withOccupancy({ frame: { width: 0, height: 10 } })).toBe(false)
  })

  it('has no place for an id or a route in the occupancy', () => {
    const grid = s.observationsOccupancySample.occupancy!
    for (const field of ['personId', 'trackId', 'ids', 'path', 'track']) {
      expect(patch(observationsSchema, s.observationsSample, { occupancy: { ...grid, [field]: field === 'ids' ? ['a'] : 'x' } })).toBe(false)
    }
  })

  it('has no place for any identifier', () => {
    for (const field of ['personId', 'trackId', 'ids', 'workerId', 'faceId']) {
      expect(patch(observationsSchema, s.observationsSample, { [field]: field === 'ids' ? ['a'] : 'x' })).toBe(false)
    }
    expect(patch(observationsSchema, s.observationsSample, { zoneId: 'Z-P02-ACC' })).toBe(false)
  })

  it('travels in an event envelope on the obs topic', () => {
    expect(eventSchemaForTopic('obs')).not.toBeNull()
    expect(eventSchemaForTopic('inventory')).not.toBeNull()
    const event = s.edgeEvent('cl.gchub.edge.observations.v1', s.observationsSample)
    expect(observationsEventSchema.safeParse(event).success).toBe(true)
  })
})
