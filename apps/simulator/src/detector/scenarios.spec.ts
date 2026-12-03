import { afterEach, describe, expect, it } from 'vitest'
import { loadScenarioFile } from '../scenario/load.ts'
import { TICK_HZ } from '../world/types.ts'
import { createDetector } from './detector.ts'
import type { Detector } from './detector.ts'
import { fakeSpawner, makeHarness } from './test-support.ts'
import type { Harness } from './test-support.ts'

const dir = (name: string): string => new URL(`../../scenarios/${name}`, import.meta.url).pathname
const FIVE_MINUTES = 5 * 60 * 15

let h: Harness | null = null
let det: Detector | null = null
afterEach(async () => {
  await det?.dispose()
  det = null
  h?.cleanup()
  h = null
})

async function run(name: string): Promise<Detector> {
  const harness = makeHarness(await loadScenarioFile(dir(name)), { SIM_WIDTH: '1280', SIM_HEIGHT: '720' })
  h = harness
  det = createDetector(harness.ctx, { spawn: fakeSpawner({ errorCode: 'ENOENT' }).spawn })
  harness.step(FIVE_MINUTES)
  return det
}

describe('shipped scenarios', () => {
  it('p01-turno-normal produces no finding in 5 simulated minutes', async () => {
    const detector = await run('p01-turno-normal.json')
    expect(detector.list().map(f => [f.type, f.cameraId])).toEqual([])
  }, 120_000)

  it('p01-demo-guiado produces exactly 3 findings, one per situation', async () => {
    const detector = await run('p01-demo-guiado.json')
    const list = detector.list()
    expect(list.map(f => f.type).sort()).toEqual(['ingreso_zona_restringida', 'sin_casco', 'uso_celular_zona_prohibida'])
    expect(list.every(f => f.status === 'closed')).toBe(true)
    expect(list.find(f => f.type === 'ingreso_zona_restringida')?.zoneId).toBe('excavadora')
    expect(list.find(f => f.type === 'uso_celular_zona_prohibida')?.zoneId).toBe('cruce-via')
  }, 120_000)

  // scripts/sim-e2e.sh: the same 3 situations as the guided demo, all captured in the first 15 s (the demo needs 76 s).
  it('p01-e2e-rapido produces the 3 findings of the demo in the first 15 simulated seconds', async () => {
    const detector = await run('p01-e2e-rapido.json')
    const list = detector.list()
    expect(list.map(f => f.type).sort()).toEqual(['ingreso_zona_restringida', 'sin_casco', 'uso_celular_zona_prohibida'])
    expect(list.every(f => f.status === 'closed')).toBe(true)
    expect(Math.max(...list.map(f => f.tick)) / TICK_HZ).toBeLessThan(15)
    expect(list.find(f => f.type === 'ingreso_zona_restringida')?.zoneId).toBe('excavadora')
    expect(list.find(f => f.type === 'uso_celular_zona_prohibida')?.zoneId).toBe('cruce-via')
  }, 120_000)
})
