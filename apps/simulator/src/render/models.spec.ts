import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { PROP_KINDS, VEHICLE_KINDS } from '../scenario/schema.ts'
import { minimalScenario, testCamera } from '../testing/fixtures.ts'
import { World } from '../world/world.ts'
import { annotate } from './annotate.ts'
import { cameraView, projectPoint } from './camera.ts'
import { buildVehicle, personInfo, propInfo, sampleVehicle, vehicleInfo } from './inventory.ts'
import { PERSON_HEIGHT_M } from './people.ts'
import { PROP_DIMENSIONS } from './props.ts'
import { renderCamera, renderPose } from './raster.ts'
import { createFaceList } from './shapes.ts'
import { createRenderTarget } from './target.ts'
import { VEHICLE_DIMENSIONS } from './vehicles.ts'

const sha = (a: Uint8Array | Uint16Array | Float32Array): string => createHash('sha256').update(a).digest('hex')

describe('vehicle models', () => {
  it.each(VEHICLE_KINDS)('%s: real size within 15 %, on the ground, modest face count', kind => {
    const info = vehicleInfo(kind)
    const [length, width, height] = VEHICLE_DIMENSIONS[kind]
    // The model is built heading north: x is the width, y the length.
    expect(info.size[1]).toBeGreaterThan(length * 0.85)
    expect(info.size[1]).toBeLessThan(length * 1.15)
    expect(info.size[0]).toBeGreaterThan(width * 0.85)
    expect(info.size[0]).toBeLessThan(width * 1.15)
    expect(info.size[2]).toBeGreaterThan(height * 0.85)
    expect(info.size[2]).toBeLessThan(height * 1.15)
    expect(info.minZ).toBeGreaterThan(-0.05)
    expect(info.minZ).toBeLessThan(0.3)
    expect(info.faces).toBeLessThanOrEqual(220)
  })

  it.each(VEHICLE_KINDS)('%s: every face carries the vehicle id', kind => {
    const out = createFaceList(256)
    buildVehicle(sampleVehicle(kind, 77), out, true, 3)
    for (let f = 0; f < out.count; f++) expect(out.ids[f]).toBe(77)
  })

  it('the large truck is the 230 t class of the research and its wheel sets the berm height', () => {
    // 13.4 m long, 8.6 m over the canopy; the berm of a road with a drop is 2/3 of a 3.6 m wheel (DS 132).
    const truck = vehicleInfo('haul_truck')
    expect(truck.size[1]).toBeCloseTo(13.6, 0)
    expect(truck.size[0]).toBeCloseTo(8.6, 0)
  })

  it('a loaded body shows the load and a dumping body tilts up', () => {
    const flat = createFaceList(256), loaded = createFaceList(256), tipped = createFaceList(256)
    buildVehicle(sampleVehicle('haul_truck'), flat)
    buildVehicle(sampleVehicle('haul_truck', 7, { load: 1 }), loaded)
    buildVehicle(sampleVehicle('haul_truck', 7, { bodyTiltDeg: 45 }), tipped)
    expect(loaded.count).toBeGreaterThan(flat.count)
    const top = (l: typeof flat): number => { let z = 0; for (let o = 2; o < l.count * 12; o += 3) z = Math.max(z, l.verts[o]); return z }
    expect(top(tipped)).toBeGreaterThan(top(flat) + 3)
  })

  it('the pickup has a whip of at least 3 m above the ground and a beacon that blinks with the tick', () => {
    expect(vehicleInfo('pickup').size[2]).toBeGreaterThan(3 + 1)
    const on = createFaceList(256), off = createFaceList(256)
    const cOn = buildVehicle(sampleVehicle('pickup', 7), on, false, 0)
    const cOff = buildVehicle(sampleVehicle('pickup', 7), off, false, 5)
    expect(cOn.halos.length).not.toBe(cOff.halos.length)
  })
})

describe('props and persons', () => {
  it.each(PROP_KINDS)('%s: size within 20 % of the real one', kind => {
    const info = propInfo(kind)
    const [w, d, h] = PROP_DIMENSIONS[kind]
    expect(info.size[0]).toBeGreaterThan(w * 0.8)
    expect(info.size[0]).toBeLessThan(w * 1.2 + 0.1)
    expect(info.size[1]).toBeGreaterThan(d * 0.8)
    expect(info.size[1]).toBeLessThan(d * 1.2 + 0.1)
    expect(info.size[2]).toBeGreaterThan(h * 0.8)
    expect(info.size[2]).toBeLessThan(h * 1.2)
    expect(info.faces).toBeLessThanOrEqual(130)
  })

  it('a person is about 1.85 m tall with a helmet, shorter without, and stands on the ground', () => {
    const withHelmet = personInfo()
    expect(withHelmet.size[2]).toBeCloseTo(PERSON_HEIGHT_M, 1)
    expect(withHelmet.minZ).toBeGreaterThanOrEqual(-0.01)
    expect(personInfo({ helmet: false }).size[2]).toBeLessThan(withHelmet.size[2] - 0.1)
    expect(personInfo({ vest: false }).faces).toBeLessThan(withHelmet.faces)
    expect(withHelmet.faces).toBeLessThanOrEqual(110)
    for (const role of ['flagger', 'surveyor', 'rodman'] as const) expect(personInfo({ role }).faces).toBeGreaterThan(withHelmet.faces)
  })
})

describe('frames', () => {
  const scenario = minimalScenario({
    cameras: [testCamera({ height: 4, tilt: 12 })],
    persons: [{ id: 1, route: { points: [[-3, 14]] } }],
    vehicles: [{ id: 2, kind: 'wheel_loader', route: { points: [[5, 22]] }, heading: 200 }],
    props: [{ kind: 'light_tower', x: -6, y: 26 }],
  })

  it('give the same frame twice (grain, shadows and halos are deterministic)', () => {
    const a = createRenderTarget(320, 180), b = createRenderTarget(320, 180)
    renderCamera(new World(scenario, 3), 'cam', a)
    renderCamera(new World(scenario, 3), 'cam', b)
    expect(sha(a.rgba)).toBe(sha(b.rgba))
    expect(sha(a.ids)).toBe(sha(b.ids))
  })

  it('keep the depth and the ids whatever the look: shadows, pools and halos only change the color', () => {
    const base = createRenderTarget(320, 180)
    const w = new World(scenario, 1)
    renderCamera(w, 'cam', base, { osd: false })
    for (const look of ['dusk', 'night', 'dust'] as const) {
      w.setLook(look)
      const t = createRenderTarget(320, 180)
      renderCamera(w, 'cam', t, { osd: false })
      expect(sha(t.ids)).toBe(sha(base.ids))
      expect(sha(t.zbuf)).toBe(sha(base.zbuf))
      expect(sha(t.rgba)).not.toBe(sha(base.rgba))
    }
  })

  it('anchor the ground grain to the world: a ground point keeps its color when the camera pans and tilts', () => {
    const w = new World(minimalScenario({ cameras: [testCamera({ height: 3, tilt: 14, hfov: 50 })] }), 1)
    const W = 640, H = 360
    const poses = [
      { x: 0, y: 0, height: 3, pan: 0, tilt: 14, hfov: 50 },
      { x: 0, y: 0, height: 3, pan: 4, tilt: 14, hfov: 50 },
      { x: 0, y: 0, height: 3, pan: -3, tilt: 17, hfov: 50 },
    ]
    const targets = poses.map(pose => {
      const t = createRenderTarget(W, H)
      renderPose(w, pose, 'X', t, { osd: false })
      return t
    })
    const a = cameraView(poses[0], W, H)
    const close = (p: number, q: number): boolean => [0, 8, 16].every(s => Math.abs(((p >>> s) & 255) - ((q >>> s) & 255)) <= 2)
    let same = 0, total = 0
    for (let y = 120; y < H; y += 2) {
      for (let x = 0; x < W; x += 2) {
        // World point on the ground under the center of pixel (x, y) of the first view.
        const kx = (x + 0.5 - a.cx) / a.focal, ky = (a.cy - y - 0.5) / a.focal
        const dx = a.rx * kx + a.ux * ky + a.fx, dy = a.ry * kx + a.uy * ky + a.fy, dz = a.rz * kx + a.uz * ky + a.fz
        if (dz >= -1e-6) continue
        const t = -a.pz / dz
        const gx = a.px + dx * t, gy = a.py + dy * t
        for (let k = 1; k < poses.length; k++) {
          const p = projectPoint(cameraView(poses[k], W, H), gx, gy, 0)
          if (!p) continue
          // Only where the point falls near a pixel center of the other view: then both pixels sample it.
          const fx = p.sx - Math.floor(p.sx), fy = p.sy - Math.floor(p.sy)
          if (Math.abs(fx - 0.5) > 0.06 || Math.abs(fy - 0.5) > 0.06) continue
          const px = Math.floor(p.sx), py = Math.floor(p.sy)
          if (px < 0 || py < 40 || px >= W || py >= H) continue
          total++
          if (close(targets[0].px[y * W + x], targets[k].px[py * W + px])) same++
        }
      }
    }
    expect(total).toBeGreaterThan(100)
    expect(same / total).toBeGreaterThan(0.85)
  })

  it('a grain cell is a few pixels wide, not a pixel noise', () => {
    const w = new World(minimalScenario({ cameras: [testCamera({ height: 3, tilt: 20, hfov: 50 })] }), 1)
    const t = createRenderTarget(640, 360)
    renderCamera(w, 'cam', t, { osd: false })
    // In the lower part (near ground), most neighbors share the color.
    let equal = 0, n = 0
    for (let y = 300; y < 350; y++) for (let x = 100; x < 540; x++) { n++; if (t.px[y * 640 + x] === t.px[y * 640 + x + 1]) equal++ }
    expect(equal / n).toBeGreaterThan(0.5)
    expect(equal / n).toBeLessThan(0.98)
  })

  it('put actors on the ramp surface: a person on a ramp is drawn at the ramp height', () => {
    const ramp = { from: [0, 10] as [number, number], to: [0, 70] as [number, number], fromZ: 0, toZ: 6, width: 16, bermHeight: 0 }
    const w = new World(minimalScenario({
      terrain: { extent: { minX: -20, maxX: 20, minY: -4, maxY: 80 }, ramps: [ramp] },
      cameras: [testCamera({ height: 9, tilt: 6, hfov: 40, x: 22, y: 40, pan: -90, limits: { panMin: -170, panMax: 170, tiltMin: -10, tiltMax: 45, hfovMin: 10, hfovMax: 90 } })],
      persons: [{ id: 1, route: { points: [[0, 40]] } }],
    }), 1)
    expect(w.heightAt(0, 40)).toBeCloseTo(3, 5)
    const t = createRenderTarget(320, 240)
    renderCamera(w, 'cam', t, { osd: false })
    const box = annotate(t).find(a => a.id === 1)
    if (!box) throw new Error('person not seen')
    const view = cameraView({ x: 22, y: 40, height: 9, pan: -90, tilt: 6, hfov: 40 }, 320, 240)
    const feet = projectPoint(view, 0, 40, 3)
    if (!feet) throw new Error('feet behind the camera')
    // The bottom of the person box is at the feet on the ramp (3 m up), not at z = 0.
    expect(Math.abs(box.bbox[1] + box.bbox[3] - feet.sy)).toBeLessThan(4)
  })
})
