// P3 on the frozen seed: plan and coverage from the inventory, events and heat map from the positions of the findings.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { findPersonFields } from '../../shared/tower-compute'
import { planSize, sectorPath, spatialQuerySchema, toPlan } from '../../shared/tower-spatial'
import type { TowerStore, StoredFinding } from '../store/store'
import { resetTowerState, resetTowerStore } from '../tests/state'
import { SEED_DIR } from '../tests/seed-data'
import { bearingToPlanAngle, heatmapOf, planExtent, PLAN_MARGIN_M, PLAN_MIN_SIDE_M, spatial } from './tower-spatial'

let ds: TowerStore
beforeEach(async () => {
  ds = await resetTowerStore()
  resetTowerState()
})
const inventoryOf = (pointId: string) => ds.inventory.get(pointId)!.data
const view = (query: Record<string, string>, scope: 'all' | string[] = 'all') => spatial(ds, inventoryOf(query.pointId!), spatialQuerySchema.parse(query), scope)

describe('spatial (P3)', () => {
  it('builds the plan and the coverage from the inventory, and has no equipment layer', () => {
    const raw = readFileSync(join(SEED_DIR, 'inventory.ndjson'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).find((p: { pointId: string }) => p.pointId === 'P-01')
    const res = view({ pointId: 'P-01', period: '7d' })
    expect(res.plan.extent).toEqual(planExtent(inventoryOf('P-01')))
    expect(res.plan.features).toHaveLength(raw.plan.features.length)
    expect(res.coverage.map(c => c.cameraId)).toEqual(raw.cameras.map((c: { cameraId: string }) => c.cameraId))
    const first = raw.cameras[0]
    expect(res.coverage[0]).toMatchObject({ x: first.position.x, y: first.position.y, fovDeg: first.hfovDeg, rangeM: first.rangeM, panDeg: bearingToPlanAngle(first.panDeg) })
    expect(res.zones.map(z => z.id).sort()).toEqual(raw.zones.map((z: { zoneId: string }) => z.zoneId).sort())
    expect(res).not.toHaveProperty('equipment')
  })

  it('fits the extent to the zones and the cameras of every operating point, with a margin (not to the whole terrain)', () => {
    const operating = [...ds.inventory.values()].map(i => i.data).filter(i => i.plan)
    expect(operating.length).toBeGreaterThanOrEqual(4)
    for (const inv of operating) {
      const extent = planExtent(inv)
      const { width, height } = planSize(extent)
      // Scale: the plan is hundreds of meters, never thousands, and the drawing fills it.
      expect(extent.xMax - extent.xMin).toBeGreaterThanOrEqual(PLAN_MIN_SIDE_M)
      expect(extent.xMax - extent.xMin).toBeLessThan(400)
      expect(extent.yMax - extent.yMin).toBeLessThan(400)
      expect(width).toBeGreaterThan(0)
      expect(height).toBeGreaterThan(0)
      const xs = inv.zones.flatMap(z => z.polygon.map(p => p[0]))
      const ys = inv.zones.flatMap(z => z.polygon.map(p => p[1]))
      expect(extent.xMin).toBeLessThanOrEqual(Math.min(...xs) - PLAN_MARGIN_M + 1)
      expect(extent.xMax).toBeGreaterThanOrEqual(Math.max(...xs) + PLAN_MARGIN_M - 1)
      expect(extent.yMin).toBeLessThanOrEqual(Math.min(...ys) - PLAN_MARGIN_M + 1)
      expect(extent.yMax).toBeGreaterThanOrEqual(Math.max(...ys) + PLAN_MARGIN_M - 1)
    }
  })

  it('includes the published zones in the extent: the zones of P9 can leave the box of the inventory', () => {
    const inv = inventoryOf('P-01')
    const base = planExtent(inv)
    const far = { polygon: [[base.xMax + 60, 0], [base.xMax + 90, 10], [base.xMax + 70, 30]] as [number, number][] }
    const wider = planExtent(inv, [far])
    expect(wider.xMax).toBeGreaterThanOrEqual(base.xMax + 90 + PLAN_MARGIN_M - 1)
    expect(wider.xMin).toBe(base.xMin)
    // The response of P3 uses the published zones of the point.
    const res = view({ pointId: 'P-01', period: '7d' })
    for (const z of res.zones) for (const [x] of z.polygon) expect(x).toBeLessThanOrEqual(res.plan.extent.xMax)
  })

  it('puts every zone, camera and finding of a point inside the plan extent, and every wedge at its camera', () => {
    const inside = (e: { xMin: number, xMax: number, yMin: number, yMax: number }, x: number, y: number) => x >= e.xMin && x <= e.xMax && y >= e.yMin && y <= e.yMax
    for (const inv of [...ds.inventory.values()].map(i => i.data).filter(i => i.plan)) {
      const res = view({ pointId: inv.pointId, period: '30d' })
      const { extent } = res.plan
      for (const z of res.zones) for (const [x, y] of z.polygon) expect(inside(extent, x, y), `${inv.pointId} ${z.id} vertex`).toBe(true)
      const events = res.events
      expect(events.length, inv.pointId).toBeGreaterThan(0)
      for (const e of events) expect(inside(extent, e.x, e.y), `${inv.pointId} ${e.code}`).toBe(true)
      // The heat map counts every event: none is left outside the extent.
      expect(res.heatmap.cells.reduce((n, c) => n + c.count, 0)).toBeGreaterThan(0)
      // The panoramic cameras of a point cover 360° together: one of them looks towards the zones.
      const panoramicDiffs: number[] = []
      for (const c of res.coverage) {
        const camera = inv.cameras.find(k => k.cameraId === c.cameraId)!
        expect(inside(extent, c.x, c.y)).toBe(true)
        expect({ x: c.x, y: c.y }).toEqual({ x: camera.position.x, y: camera.position.y })
        // The wedge starts at the camera.
        const [px, py] = toPlan(extent, c.x, c.y)
        expect(sectorPath(extent, { x: c.x, y: c.y }, c)).toMatch(new RegExp(`^M${Number(px.toFixed(1))} ${Number(py.toFixed(1))}L`))
        // The wedge looks towards the zones of the point: its axis points at the middle of the zones, within 90 degrees.
        const zx = res.zones.flatMap(z => z.polygon.map(p => p[0]))
        const zy = res.zones.flatMap(z => z.polygon.map(p => p[1]))
        const toZones = (Math.atan2((Math.min(...zy) + Math.max(...zy)) / 2 - c.y, (Math.min(...zx) + Math.max(...zx)) / 2 - c.x) * 180) / Math.PI
        const diff = Math.abs((((c.panDeg - toZones) % 360) + 540) % 360 - 180)
        if (camera.role === 'panoramic') panoramicDiffs.push(diff)
        else expect(diff, `${c.cameraId} looks away from the zones`).toBeLessThan(90)
      }
      if (panoramicDiffs.length) expect(Math.min(...panoramicDiffs), `${inv.pointId} panoramic cameras look away from the zones`).toBeLessThan(90)
    }
  })

  it('converts a compass bearing (0 = north, clockwise) to the angle of the plan (0 = east, counterclockwise)', () => {
    expect([0, 90, 180, 270, -90].map(bearingToPlanAngle)).toEqual([90, 0, 270, 180, 180])
  })

  it('draws the events at the position of the edge and counts the heat map from those positions', () => {
    const res = view({ pointId: 'P-01', period: '7d' })
    expect(res.events.length).toBeGreaterThan(0)
    const finding = ds.findingsById.get(res.events[0]!.id)!
    expect(res.events[0]).toMatchObject({ x: finding.location.x, y: finding.location.y })
    expect(res.heatmap.cells.reduce((n, c) => n + c.count, 0)).toBe(res.events.length)
  })

  it('leaves the estimated positions (zone center, contract v0.1) out of the heat map', () => {
    const findings = [
      { location: { x: 1, y: 1 }, locationEstimated: false },
      { location: { x: 2, y: 3 }, locationEstimated: false },
      { location: { x: 15, y: -4 }, locationEstimated: true },
    ] as unknown as StoredFinding[]
    const map = heatmapOf(findings, { xMin: -50, xMax: 50, yMin: -50, yMax: 50 }, '7d', 10)
    expect(map.cells).toEqual([{ x: 0, y: 0, size: 10, count: 2 }])
  })

  it('filters the events by shift, zone and period', () => {
    const all = view({ pointId: 'P-01', period: '7d' })
    const night = view({ pointId: 'P-01', period: '7d', shift: 'night' })
    expect(night.events.length).toBeLessThan(all.events.length)
    const zone = all.events[0]!.zoneId
    expect(view({ pointId: 'P-01', period: '7d', zoneIds: zone }).events.every(e => e.zoneId === zone)).toBe(true)
  })

  it('returns no events for a point outside the user scope', () => {
    expect(view({ pointId: 'P-03', period: '7d' }, ['P-01']).events).toEqual([])
  })

  it('has no person-level field', () => {
    expect([...findPersonFields(view({ pointId: 'P-02', period: '30d' }))]).toEqual([])
  })
})
