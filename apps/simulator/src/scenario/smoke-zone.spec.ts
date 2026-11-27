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
  const lines = readFileSync(SMOKE, 'utf8').split('\n')
  const line = lines.find(l => l.startsWith(`zone='{"name":"Z-Berma`)) ?? ''
  const template = /"polygon":(\[\[.*?\]\]),"activeEventTypeIds"/.exec(line)?.[1] ?? ''
  // The published zones persist: the script reads the last vertex and takes the next of a cycle (no random value).
  const cycle = /^next=\$\(\( \(last >= (\d+) && last < (\d+)\) \? last \+ 1 : (\d+) \)\)$/.exec(lines.find(l => l.startsWith('next=')) ?? '')
  const polygonFor = (n: number): [number, number][] => JSON.parse(template.replace(`'$next'`, String(n))) as [number, number][]

  it('can be read from the script', () => {
    expect(template).toContain(`'$next'`)
    expect(cycle).not.toBeNull()
    // The cycle starts again at its first value.
    expect(cycle?.[3]).toBe(cycle?.[1])
  })

  it('reads the last vertex from the zone that the draft changes (the same selection as `zid`)', () => {
    const selection = (name: string) => /next\(\((.+?) for z in d\['items'\] (if .+?)\), d\['items'\]\[0\]/.exec(lines.find(l => l.startsWith(`${name}=`)) ?? '')?.[2]
    expect(selection('zid')).toBe(`if z['name'] == 'Z-Berma y señalero'`)
    expect(selection('last')).toBe(selection('zid'))
  })

  it('keeps every stationary worker of P-02 inside the berma for every vertex of the cycle, and differs from the scenario', () => {
    const scenario = shippedScenario('p02-camino-acarreo')
    const original = scenario.zones.find(z => z.id === 'berma')?.polygon ?? []
    const workers = scenario.persons.filter(p => p.speed === 0 && original.length > 0 && pointInPolygon(original as [number, number][], p.route.points[0]![0], p.route.points[0]![1]))
    expect(workers.length).toBeGreaterThan(0)
    const [first, last] = [Number(cycle?.[1]), Number(cycle?.[2])]
    expect(last).toBeGreaterThan(first)
    for (let n = first; n <= last; n++) {
      const polygon = polygonFor(n)
      expect(JSON.stringify(polygon)).not.toBe(JSON.stringify(original))
      for (const w of workers) expect(pointInPolygon(polygon, w.route.points[0]![0], w.route.points[0]![1]), `worker ${w.id} with vertex ${n}`).toBe(true)
    }
  })
})
