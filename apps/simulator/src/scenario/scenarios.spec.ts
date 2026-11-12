import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createDetector } from '../detector/detector.ts'
import type { Detector } from '../detector/detector.ts'
import { fakeSpawner, makeHarness } from '../detector/test-support.ts'
import type { Harness } from '../detector/test-support.ts'
import { renderCamera } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import { minimalInput, SCENARIO_FILES, shippedScenario } from '../testing/fixtures.ts'
import { World } from '../world/world.ts'
import { scenarioSchema } from './schema.ts'

const ok = (input: unknown): boolean => scenarioSchema.safeParse(input).success
const FIVE_MINUTES = 5 * 60 * 15

describe('shipped scenario files', () => {
  it('are the files of the folder', () => {
    const dir = fileURLToPath(new URL('../../scenarios/', import.meta.url))
    expect(readdirSync(dir).filter(n => n.endsWith('.json')).map(n => n.replace('.json', '')).sort()).toEqual([...SCENARIO_FILES])
  })

  it.each(SCENARIO_FILES)('%s validates and gives the same frames twice', name => {
    const scenario = shippedScenario(name)
    const hash = (): string => {
      const w = new World(scenario, 9)
      w.advanceTo(20)
      const h = createHash('sha256')
      for (const camera of w.cameras) {
        const t = createRenderTarget(256, 144)
        renderCamera(w, camera.id, t)
        h.update(t.rgba).update(t.ids)
      }
      return h.digest('hex')
    }
    expect(hash()).toBe(hash())
  })

  it('the loading front has the equipment of the research and a running loading cycle', () => {
    const s = shippedScenario('p01-frente-carguio')
    const kinds = new Set(s.vehicles.map(v => v.kind))
    for (const k of ['haul_truck', 'excavator', 'articulated_truck', 'water_truck', 'grader', 'wheel_loader', 'dozer', 'roller', 'pickup', 'bus', 'fuel_truck']) {
      expect(kinds.has(k as never)).toBe(true)
    }
    expect(s.persons.every(p => p.helmet && p.vest && !p.phone)).toBe(true)
    expect(s.persons.some(p => p.role === 'flagger')).toBe(true)
    expect(s.loading).toHaveLength(1)
    // Road berms follow the rule of 2/3 of the wheel of the largest truck (3.6 m wheel).
    for (const b of s.terrain.berms) expect(b.height).toBeGreaterThanOrEqual(2.4)
  })
})

describe('new schema fields', () => {
  const excavator = { id: 1, kind: 'excavator' as const, route: { points: [[0, 30]] as [number, number][] } }
  const truck = { id: 2, kind: 'haul_truck' as const, route: { points: [[10, 20]] as [number, number][] }, speed: 6 }
  const cycle = {
    id: 'c', excavator: 1, trucks: [2], spot: { x: 10, y: 30, headingDeg: 180 }, queue: [0, 10] as [number, number],
    exit: [[10, 15]] as [number, number][], circuit: [[0, 5]] as [number, number][], faceBearingDeg: 0,
  }

  it('accepts a valid loading cycle, relief and props', () => {
    expect(ok(minimalInput({ vehicles: [excavator, truck], loading: [cycle] }))).toBe(true)
    expect(ok(minimalInput({
      terrain: {
        extent: { minX: -20, maxX: 20, minY: -4, maxY: 56 },
        benches: [{ from: [-20, 50], to: [20, 50] }],
        ramps: [{ from: [0, 0], to: [0, 50], toZ: 6 }],
        piles: [{ x: 5, y: 40, radius: 6, height: 3 }],
        horizon: { mountains: true, volcanoBearingDeg: 20 },
      },
      props: [{ kind: 'barrier', x: 0, y: 5 }, { kind: 'light_tower', x: 3, y: 5 }],
      persons: [{ id: 3, route: { points: [[0, 5]] }, role: 'surveyor' }],
    }))).toBe(true)
  })

  it('rejects invalid values', () => {
    // A cycle needs an excavator and trucks, each in one cycle only.
    expect(ok(minimalInput({ vehicles: [excavator, truck], loading: [{ ...cycle, excavator: 2 }] }))).toBe(false)
    expect(ok(minimalInput({ vehicles: [excavator, { ...truck, kind: 'pickup' }], loading: [cycle] }))).toBe(false)
    expect(ok(minimalInput({ vehicles: [excavator, truck], loading: [cycle, { ...cycle, id: 'd' }] }))).toBe(false)
    expect(ok(minimalInput({ vehicles: [excavator, truck], loading: [{ ...cycle, trucks: [] }] }))).toBe(false)
    expect(ok(minimalInput({ vehicles: [excavator, truck], loading: [{ ...cycle, passes: 20 }] }))).toBe(false)
    expect(ok(minimalInput({ vehicles: [excavator, truck], loading: [{ ...cycle, extra: 1 } as never] }))).toBe(false)
    // A ramp steeper than 15 % and a pile slope out of the angle of repose range.
    expect(ok(minimalInput({ terrain: { extent: { minX: -20, maxX: 20, minY: -4, maxY: 56 }, ramps: [{ from: [0, 0], to: [0, 20], toZ: 4 }] } }))).toBe(false)
    expect(ok(minimalInput({ terrain: { extent: { minX: -20, maxX: 20, minY: -4, maxY: 56 }, piles: [{ x: 0, y: 0, radius: 5, height: 2, slopeDeg: 60 }] } }))).toBe(false)
    expect(ok(minimalInput({ terrain: { extent: { minX: -20, maxX: 20, minY: -4, maxY: 56 }, benches: [{ from: [0, 0], to: [10, 0], count: 9 }] } }))).toBe(false)
    // Fields of one kind on another kind, unknown roles and props.
    expect(ok(minimalInput({ vehicles: [{ ...excavator, load: 0.5 }] }))).toBe(false)
    expect(ok(minimalInput({ persons: [{ id: 3, route: { points: [[0, 5]] }, role: 'captain' as never }] }))).toBe(false)
    expect(ok(minimalInput({ props: [{ kind: 'statue' as never, x: 0, y: 0 }] }))).toBe(false)
  })
})

describe('findings of the new scenarios', () => {
  let h: Harness | null = null
  let det: Detector | null = null
  afterEach(async () => {
    await det?.dispose()
    det = null
    h?.cleanup()
    h = null
  })

  it.each(['p01-frente-carguio', 'p01-noche-polvo'] as const)('%s produces no finding in 5 simulated minutes', async name => {
    h = makeHarness(shippedScenario(name), { SIM_WIDTH: '1280', SIM_HEIGHT: '720' })
    det = createDetector(h.ctx, { spawn: fakeSpawner({ errorCode: 'ENOENT' }).spawn })
    h.step(FIVE_MINUTES)
    expect(det.list().map(f => [f.type, f.cameraId])).toEqual([])
  }, 120_000)
})
