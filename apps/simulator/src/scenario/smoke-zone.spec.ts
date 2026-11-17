import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { shippedScenario } from '../testing/fixtures.ts'
import { pointInPolygon } from '../world/zones.ts'

const SMOKE = fileURLToPath(new URL('../../../../scripts/smoke-test.sh', import.meta.url))

/**
 * `scripts/smoke-test.sh` publishes a berma polygon for P-02 that stays in the simulator volume (desired config). Then
 * `scripts/sim-e2e.sh` removes the helmet of a stationary worker of P-02 and expects the finding inside a zone and
 * the PPE observations to grow. A polygon that leaves the workers outside breaks both checks.
 */
describe('berma polygon of the smoke test', () => {
  const line = readFileSync(SMOKE, 'utf8').split('\n').find(l => l.startsWith(`zone='{"name":"Z-Berma`)) ?? ''
  const template = /"polygon":(\[\[.*?\]\]),"activeEventTypeIds"/.exec(line)?.[1] ?? ''
  const random = /'\$\(\(RANDOM % (\d+) \+ (\d+)\)\)'/.exec(template)
  const polygonFor = (n: number): [number, number][] => JSON.parse(template.replace(/'\$\(\(RANDOM[^']*'/, String(n))) as [number, number][]

  it('can be read from the script', () => {
    expect(template).not.toBe('')
    expect(random).not.toBeNull()
  })

  it('keeps every stationary worker of P-02 inside the berma for every random vertex, and differs from the scenario', () => {
    const scenario = shippedScenario('p02-camino-acarreo')
    const original = scenario.zones.find(z => z.id === 'berma')?.polygon ?? []
    const workers = scenario.persons.filter(p => p.speed === 0 && original.length > 0 && pointInPolygon(original as [number, number][], p.route.points[0]![0], p.route.points[0]![1]))
    expect(workers.length).toBeGreaterThan(0)
    const [mod, base] = [Number(random?.[1]), Number(random?.[2])]
    for (let r = 0; r < mod; r++) {
      const polygon = polygonFor(base + r)
      expect(JSON.stringify(polygon)).not.toBe(JSON.stringify(original))
      for (const w of workers) expect(pointInPolygon(polygon, w.route.points[0]![0], w.route.points[0]![1]), `worker ${w.id} with vertex ${base + r}`).toBe(true)
    }
  })
})
