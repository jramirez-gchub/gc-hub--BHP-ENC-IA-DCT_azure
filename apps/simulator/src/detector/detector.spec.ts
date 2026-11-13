import { readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLedger } from '../ledger/ledger.ts'
import type { Finding } from '../runtime/context.ts'
import { renderCamera } from '../render/raster.ts'
import { minimalScenario, testCamera } from '../testing/fixtures.ts'
import { createDetector } from './detector.ts'
import type { Detector } from './detector.ts'
import { fakeSpawner, makeHarness, readNdjson, tick } from './test-support.ts'
import type { Harness } from './test-support.ts'

vi.mock('../render/raster.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../render/raster.ts')>()
  return { ...actual, renderCamera: vi.fn(actual.renderCamera) }
})

const PERSON_ID = 3141
const VEHICLE_ID = 3002
const cama = testCamera({ id: 'cama', height: 4, tilt: 5 })
const camb = testCamera({ id: 'camb', x: 30, y: 20, height: 4, tilt: 5, pan: -90 })

type Pt = [number, number]
const person = (over: Record<string, unknown> = {}) => ({ id: PERSON_ID, route: { points: [[0, 20]] as Pt[] }, ...over })
const truck = (speed = 0) => ({
  id: VEHICLE_ID, kind: 'haul_truck' as const, heading: 90, speed,
  route: { points: [[0, 10]] as Pt[] },
})

let h: Harness | null = null
let det: Detector | null = null
afterEach(async () => {
  await det?.dispose()
  det = null
  h?.cleanup()
  h = null
})

function setup(input: Parameters<typeof minimalScenario>[0], spawnerOptions: Parameters<typeof fakeSpawner>[0] = {}) {
  const harness = makeHarness(minimalScenario(input))
  h = harness
  const spawner = fakeSpawner(spawnerOptions)
  const ledger = createLedger({ dir: join(harness.dir, 'ledger'), now: () => new Date('2026-01-01T00:00:00Z') })
  const detector = createDetector(harness.ctx, { ledger, spawn: spawner.spawn, now: () => new Date('2026-01-01T00:00:00Z') })
  det = detector
  const changes: Finding[] = []
  detector.onChange(f => changes.push(structuredClone(f)))
  return { harness, detector, spawner, ledger, changes }
}

describe('detector rules', () => {
  it('creates no finding and renders no camera in a compliant scene', () => {
    const { harness, detector } = setup({ cameras: [cama, camb], persons: [person()] })
    vi.mocked(renderCamera).mockClear()
    harness.step(150)
    expect(detector.list()).toHaveLength(0)
    expect(renderCamera).not.toHaveBeenCalled()
  })

  it('opens sin_casco after 1 s and closes 2 s after the helmet returns', () => {
    const { harness, detector } = setup({ cameras: [cama], persons: [person({ helmet: false })] })
    harness.step(12)
    expect(detector.list()).toHaveLength(0)
    harness.step(3)
    const [finding] = detector.list()
    expect(detector.list()).toHaveLength(1)
    expect(finding).toMatchObject({
      type: 'sin_casco', severity: 'critico', point: 'P-01', cameraId: 'cama', zoneId: null,
      status: 'open', closedAtTick: null, tick: 15,
    })
    expect(finding.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(finding.capturedAt).toBe('2026-11-12T08:00:01-03:00')
    expect(finding.evidence).toEqual({ thumbnail: false, clip: false })

    harness.ctx.simulation.world.setPersonFlag(PERSON_ID, 'helmet', true)
    const returned = harness.ctx.simulation.world.tick
    harness.step(24)
    expect(detector.get(finding.id)?.status).toBe('open') // 1.6 s
    harness.step(9)
    expect(detector.get(finding.id)?.status).toBe('closed')
    const closedAt = detector.get(finding.id)?.closedAtTick ?? 0
    expect(closedAt - returned).toBeGreaterThanOrEqual(27)
    expect(closedAt - returned).toBeLessThanOrEqual(33)
  })

  it('does not open a finding when the condition is interrupted', () => {
    const { harness, detector } = setup({ cameras: [cama], persons: [person({ helmet: false })] })
    const world = harness.ctx.simulation.world
    harness.step(9)
    world.setPersonFlag(PERSON_ID, 'helmet', true)
    harness.step(3)
    world.setPersonFlag(PERSON_ID, 'helmet', false)
    harness.step(12)
    expect(detector.list()).toHaveLength(0)
    harness.step(3)
    expect(detector.list()).toHaveLength(1)
  })

  it('creates sin_chaleco', () => {
    const { harness, detector } = setup({ cameras: [cama], persons: [person({ vest: false })] })
    harness.step(18)
    expect(detector.list().map(f => f.type)).toEqual(['sin_chaleco'])
  })

  it('a person hidden behind a truck has no finding on that camera but has one on a clear camera', () => {
    const { harness, detector } = setup({
      cameras: [cama, camb], persons: [person({ helmet: false })], vehicles: [truck()],
    })
    harness.step(30)
    const list = detector.list()
    expect(list.map(f => f.cameraId)).toEqual(['camb'])
    expect(list[0].type).toBe('sin_casco')
  })

  it('creates a finding with the zone id when a person enters an exclusion zone', () => {
    const { harness, detector } = setup({
      cameras: [cama],
      zones: [{ id: 'radio', kind: 'exclusion', polygon: [[-5, 15], [5, 15], [5, 25], [-5, 25]] }],
      persons: [person()],
    })
    harness.step(18)
    expect(detector.list()).toHaveLength(1)
    expect(detector.list()[0]).toMatchObject({ type: 'ingreso_zona_restringida', zoneId: 'radio', severity: 'critico' })
  })

  it('classifies a phone by the zone: inside a no_phone zone is critical, outside is not', () => {
    const inside = setup({
      cameras: [cama],
      zones: [{ id: 'cruce', kind: 'no_phone', polygon: [[-5, 15], [5, 15], [5, 25], [-5, 25]] }],
      persons: [person({ phone: true })],
    })
    inside.harness.step(18)
    expect(inside.detector.list().map(f => [f.type, f.severity, f.zoneId])).toEqual([
      ['uso_celular_zona_prohibida', 'critico', 'cruce'],
    ])
  })

  it('uso_celular outside a no_phone zone is no_critico', () => {
    const { harness, detector } = setup({ cameras: [cama], persons: [person({ phone: true })] })
    harness.step(18)
    expect(detector.list().map(f => [f.type, f.severity, f.zoneId])).toEqual([['uso_celular', 'no_critico', null]])
  })

  it('creates an interaction finding for a moving vehicle and none for a parked one', () => {
    const moving = setup({
      cameras: [cama],
      persons: [person()],
      vehicles: [{ id: VEHICLE_ID, kind: 'pickup' as const, speed: 3, route: { points: [[-8, 14], [8, 14]] as Pt[], loop: true } }],
    })
    moving.harness.step(18)
    const [finding] = moving.detector.list()
    expect(finding.type).toBe('interaccion_persona_vehiculo')
    expect(finding.boxes[0].kind).toBe('person')
    expect(finding.boxes.length).toBeLessThanOrEqual(2)
    void det?.dispose()
    det = null
    h?.cleanup()

    const parked = setup({ cameras: [cama], persons: [person()], vehicles: [truck(0)] })
    parked.harness.step(60)
    expect(parked.detector.list()).toHaveLength(0)
  })

  it('scales the boxes to the full frame and keeps them inside', () => {
    const { harness, detector } = setup({ cameras: [cama], persons: [person({ helmet: false })] })
    harness.step(18)
    const [finding] = detector.list()
    expect(finding.frame).toEqual({ width: 640, height: 360 })
    for (const box of finding.boxes) {
      const [x, y, w, hh] = box.bbox
      expect(x).toBeGreaterThanOrEqual(0)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(x + w).toBeLessThanOrEqual(640)
      expect(y + hh).toBeLessThanOrEqual(360)
      expect(w).toBeGreaterThan(2)
    }
    // Person at 20 m, 1.8 m tall, hfov 60 at 640 px: about 50 px tall, centered.
    const [x, , w, hh] = finding.boxes[0].bbox
    expect(hh).toBeGreaterThan(35)
    expect(hh).toBeLessThan(80)
    expect(Math.abs(x + w / 2 - 320)).toBeLessThan(20)
  })

  it('a reset closes every open finding and clears the state', () => {
    const { harness, detector, changes } = setup({ cameras: [cama], persons: [person({ helmet: false })] })
    harness.step(30)
    const [finding] = detector.list()
    expect(finding.status).toBe('open')
    harness.ctx.simulation.reset()
    expect(detector.get(finding.id)?.status).toBe('closed')
    expect(detector.get(finding.id)?.closedAtTick).toBe(30)
    expect(changes.at(-1)?.status).toBe('closed')
    harness.step(12)
    expect(detector.list()).toHaveLength(1)
    harness.step(6) // a new run opens a new finding
    expect(detector.list()).toHaveLength(2)
    expect(detector.list()[0].status).toBe('open')
  })

  it('a listener that throws does not break the detector', () => {
    const { harness, detector } = setup({ cameras: [cama], persons: [person({ helmet: false })] })
    detector.onChange(() => { throw new Error('boom') })
    harness.step(18)
    expect(detector.list()).toHaveLength(1)
    expect(harness.log.records.some(r => r.level === 'error')).toBe(true)
  })

  it('keeps at most maxFindings findings, drops the oldest closed ones and their evidence', async () => {
    const harness = makeHarness(minimalScenario({ cameras: [cama], persons: [person({ helmet: false })] }))
    h = harness
    const detector = createDetector(harness.ctx, {
      spawn: fakeSpawner().spawn, maxFindings: 3, now: () => new Date('2026-01-01T00:00:00Z'),
    })
    det = detector
    const world = harness.ctx.simulation.world
    harness.step(200)
    await tick()
    const first = detector.list().at(-1)
    expect(first?.evidence.clip).toBe(true)
    const firstPath = detector.evidencePath(first?.id ?? '', 'clip')
    expect(firstPath && existsSync(firstPath)).toBe(true)
    for (let i = 0; i < 5; i++) {
      world.setPersonFlag(PERSON_ID, 'helmet', true)
      harness.step(45)
      harness.step(450) // cooldown
      world.setPersonFlag(PERSON_ID, 'helmet', false)
      harness.step(30)
    }
    expect(detector.list().length).toBeLessThanOrEqual(3)
    expect(detector.get(first?.id ?? '')).toBeUndefined()
    if (firstPath) expect(existsSync(firstPath)).toBe(false)
  }, 60_000)
})

describe('one finding per situation', () => {
  const cams = [
    cama,
    testCamera({ id: 'camc', x: 10, y: 0, height: 4, tilt: 5, pan: 10 }),
    testCamera({ id: 'camd', x: -10, y: 0, height: 4, tilt: 5, pan: -10 }),
  ]

  it('3 cameras that see the same person create 1 finding on the best view', () => {
    const { harness, detector } = setup({ cameras: cams, persons: [person({ helmet: false })] })
    harness.step(30)
    const list = detector.list()
    expect(list).toHaveLength(1)
    expect(list[0].cameraId).toBe('cama') // straight ahead and nearest: the most pixels
  })

  it('a flicker of visibility does not close the finding or create a second one', () => {
    const { harness, detector } = setup({
      cameras: [cama], persons: [person({ helmet: false })],
      vehicles: [{ ...truck(20), route: { points: [[40, 10]] as Pt[] } }],
    })
    harness.step(18)
    expect(detector.list().filter(f => f.type === 'sin_casco')).toHaveLength(1)
    // The truck now hides the person from the only camera while the rule stays true.
    const world = harness.ctx.simulation.world
    world.sendVehicleTo(VEHICLE_ID, 0, 10)
    harness.step(1)
    const casco = () => detector.list().filter(f => f.type === 'sin_casco')
    const finding = casco()[0]
    for (let i = 0; i < 6; i++) { harness.step(30); expect(finding.status).toBe('open') }
    expect(casco()).toHaveLength(1)
  })

  it('a flicker of the condition after closing does not reopen within the cooldown', () => {
    const { harness, detector } = setup({ cameras: [cama], persons: [person({ helmet: false })] })
    const world = harness.ctx.simulation.world
    harness.step(18)
    world.setPersonFlag(PERSON_ID, 'helmet', true)
    harness.step(36)
    expect(detector.list()[0].status).toBe('closed')
    world.setPersonFlag(PERSON_ID, 'helmet', false)
    harness.step(300) // 20 s
    expect(detector.list()).toHaveLength(1)
    harness.step(300) // beyond 30 s after the close
    expect(detector.list()).toHaveLength(2)
    expect(detector.list()[0].status).toBe('open')
  })

  it('a person hidden from every camera creates no finding', () => {
    const { harness, detector } = setup({ cameras: [cama], persons: [person({ helmet: false })], vehicles: [truck()] })
    harness.step(60)
    expect(detector.list()).toHaveLength(0)
  })
})

describe('privacy and ledger', () => {
  const keys = ['id', 'type', 'severity', 'point', 'cameraId', 'zoneId', 'capturedAt', 'tick', 'status', 'closedAtTick', 'boxes', 'frame', 'evidence', 'location', 'groupSize', 'subjectVisiblePx']
  const ledgerKeys = ['event', 'findingId', 'type', 'severity', 'point', 'cameraId', 'zoneId', 'tick', 'simTime', 'wallTime']

  function numbersIn(value: unknown, out: number[] = []): number[] {
    if (typeof value === 'number') out.push(value)
    else if (Array.isArray(value)) value.forEach(v => numbersIn(v, out))
    else if (value && typeof value === 'object') Object.values(value).forEach(v => numbersIn(v, out))
    return out
  }

  it('has no actor id in findings or ledger lines, and the ledger is ordered valid JSON', async () => {
    const { harness, detector, ledger } = setup({
      cameras: [cama],
      persons: [person({ helmet: false, phone: true })],
      vehicles: [{ id: VEHICLE_ID, kind: 'pickup' as const, speed: 3, route: { points: [[-8, 14], [8, 14]] as Pt[], loop: true } }],
    })
    harness.step(150)
    await tick()
    harness.ctx.simulation.world.setPersonFlag(PERSON_ID, 'helmet', true)
    harness.step(45)
    await detector.dispose()
    det = null
    await ledger.flush()

    const list = detector.list()
    expect(list.length).toBeGreaterThanOrEqual(3)
    for (const f of list) {
      expect(Object.keys(f).sort()).toEqual([...keys].sort())
      expect(numbersIn(f)).not.toContain(PERSON_ID)
      expect(numbersIn(f)).not.toContain(VEHICLE_ID)
    }
    const lines = readNdjson(ledger.path)
    expect(lines.length).toBeGreaterThan(list.length)
    for (const line of lines) {
      expect(Object.keys(line).every(k => [...ledgerKeys, 'evidence'].includes(k))).toBe(true)
      expect(numbersIn(line)).not.toContain(PERSON_ID)
      expect(numbersIn(line)).not.toContain(VEHICLE_ID)
      expect(new Date(line.wallTime as string).toISOString()).toBe('2026-01-01T00:00:00.000Z')
    }
    const ticks = lines.map(l => l.tick as number)
    // Opened lines are in tick order.
    const opened = lines.filter(l => l.event === 'finding.opened').map(l => l.tick as number)
    expect([...opened].sort((a, b) => a - b)).toEqual(opened)
    expect(ticks.length).toBe(lines.length)
    for (const f of list) {
      const own = lines.filter(l => l.findingId === f.id).map(l => l.event)
      expect(own[0]).toBe('finding.opened')
    }
    expect(readdirSync(join(harness.dir, 'ledger'))).toHaveLength(1)
    expect(readdirSync(join(harness.dir, 'evidence')).every(n => !n.includes(String(PERSON_ID)))).toBe(true)
  })
})
