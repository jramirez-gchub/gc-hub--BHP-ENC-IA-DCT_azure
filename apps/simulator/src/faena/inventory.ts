/**
 * Contract `inventory` of a point (contract v2): what the point is and has. Built from the site manifest and the
 * scenario of its live world. Pure: `now` is a parameter. The result is validated with `inventorySchema`.
 */
import { INVENTORY_LIMITS, inventorySchema } from '@gchub/edge-contract'
import type { Inventory, InventoryCamera, InventoryZone, PlanFeature, SitePlan } from '@gchub/edge-contract'
import type { CameraConfig, Point2, Scenario } from '../scenario/schema.ts'
import { zoneFromConfig } from '../world/zones.ts'
import { activationTime, contractCameraId } from './load.ts'
import type { FaenaPoint } from './schema.ts'
import { isoUtc } from './time.ts'

/**
 * Detection range of a PTZ camera and of a panoramic camera, in meters. The PTZ keeps the old value (60 m). A 180° lens
 * spreads its pixels wide, so 120 m is the distance where a person still has enough pixels for PPE detection.
 * ADR 0024 leaves the real range to the hardware: BHP Technology confirms it.
 */
export const CAMERA_RANGE_M = { ptz: 60, panoramic: 120 } as const
const PILE_LABELS = { ore: 'Acopio de mineral', waste: 'Acopio de estéril', muck: 'Material tronado' } as const
const STRUCTURE_LABELS: Partial<Record<string, string>> = { container: 'Contenedor', toilet: 'Baño químico', generator: 'Generador' }
const STRUCTURE_SIZE: Partial<Record<string, readonly [number, number]>> = { container: [3.1, 6.2], toilet: [1.25, 1.25], generator: [1.2, 3.0] }
const PARKED_KINDS = new Set(['pickup', 'bus', 'fuel_truck'])

const r1 = (value: number): number => Math.round(value * 10) / 10
const pt = (x: number, y: number): [number, number] => [r1(x), r1(y)]

/** Rotates a local offset (x to the right, y forward) by a compass bearing and adds the center. */
function place(cx: number, cy: number, bearingDeg: number, lx: number, ly: number): [number, number] {
  const a = (bearingDeg * Math.PI) / 180
  return pt(cx + lx * Math.cos(a) + ly * Math.sin(a), cy - lx * Math.sin(a) + ly * Math.cos(a))
}

function rectangle(cx: number, cy: number, bearingDeg: number, width: number, depth: number): [number, number][] {
  const w = width / 2, d = depth / 2
  return [place(cx, cy, bearingDeg, -w, -d), place(cx, cy, bearingDeg, w, -d), place(cx, cy, bearingDeg, w, d), place(cx, cy, bearingDeg, -w, d)]
}

/** Stadium outline of a pile (a circle stretched by `length` along the bearing), 16 vertices. */
function stadium(cx: number, cy: number, bearingDeg: number, radius: number, length: number): [number, number][] {
  const out: [number, number][] = []
  for (const [side, from] of [[1, 0], [-1, Math.PI]] as const) {
    for (let k = 0; k <= 7; k++) {
      const a = from + (k / 7) * Math.PI
      out.push(place(cx, cy, bearingDeg, radius * Math.cos(a), side * length / 2 + radius * Math.sin(a)))
    }
  }
  return out
}

function polyline(points: readonly Point2[]): [number, number][] {
  return points.slice(0, INVENTORY_LIMITS.featurePoints).map(([x, y]) => pt(x, y))
}

/** Simplified site plan from the scenario terrain, props and parked vehicles. At most 80 features. */
export function buildPlan(scenario: Scenario): SitePlan {
  const { terrain } = scenario
  const features: PlanFeature[] = []
  for (const road of terrain.roads) features.push({ kind: 'road', label: 'Camino', shape: 'polyline', points: polyline(road.points) })
  for (const ramp of terrain.ramps) features.push({ kind: 'road', label: 'Rampa', shape: 'polyline', points: polyline([ramp.from, ramp.to]) })
  for (const berm of terrain.berms) features.push({ kind: 'berm', label: 'Berma', shape: 'polyline', points: polyline([berm.from, berm.to]) })
  for (const bench of terrain.benches) {
    const dx = bench.to[0] - bench.from[0], dy = bench.to[1] - bench.from[1]
    const len = Math.hypot(dx, dy) || 1
    // The benches rise on the left side of the toe line; each level moves back by its face run plus its berm.
    const step = bench.height / Math.tan((bench.faceAngleDeg * Math.PI) / 180) + bench.bermWidth
    for (let k = 0; k < bench.count; k++) {
      const ox = (-dy / len) * step * k, oy = (dx / len) * step * k
      features.push({ kind: 'bench', label: `Banco ${k + 1}`, shape: 'polyline', points: [pt(bench.from[0] + ox, bench.from[1] + oy), pt(bench.to[0] + ox, bench.to[1] + oy)] })
    }
  }
  for (const pile of terrain.piles) {
    features.push({ kind: 'stockpile', label: PILE_LABELS[pile.material], shape: 'polygon', points: stadium(pile.x, pile.y, pile.rotationDeg, pile.radius, pile.length) })
  }
  for (const box of terrain.stockpiles) {
    features.push({ kind: 'stockpile', label: 'Acopio', shape: 'polygon', points: [pt(box.minX, box.minY), pt(box.maxX, box.minY), pt(box.maxX, box.maxY), pt(box.minX, box.maxY)] })
  }
  for (const prop of scenario.props) {
    const size = STRUCTURE_SIZE[prop.kind]
    const labelText = STRUCTURE_LABELS[prop.kind]
    if (size !== undefined && labelText !== undefined) {
      features.push({ kind: 'structure', label: labelText, shape: 'polygon', points: rectangle(prop.x, prop.y, prop.rotationDeg, size[0], size[1]) })
    }
  }
  const parked = scenario.vehicles.filter(v => PARKED_KINDS.has(v.kind) && (v.speed === 0 || v.route.points.length === 1))
  if (parked.length > 0) {
    const xs = parked.map(v => v.route.points[0][0]), ys = parked.map(v => v.route.points[0][1])
    const minX = Math.min(...xs) - 5, maxX = Math.max(...xs) + 5, minY = Math.min(...ys) - 5, maxY = Math.max(...ys) + 5
    features.push({ kind: 'parking', label: 'Estacionamiento', shape: 'polygon', points: [pt(minX, minY), pt(maxX, minY), pt(maxX, maxY), pt(minX, maxY)] })
  }
  const { extent } = terrain
  return { extent: { minX: extent.minX, minY: extent.minY, maxX: extent.maxX, maxY: extent.maxY }, features: features.slice(0, INVENTORY_LIMITS.features) }
}

function buildCamera(point: FaenaPoint, camera: CameraConfig): InventoryCamera {
  const cameraId = contractCameraId(point.pointId, camera.id)
  const code = cameraId.slice(5) as InventoryCamera['code']
  const panoramic = camera.role === 'panoramic'
  const { limits } = camera
  const base = {
    cameraId,
    code,
    role: camera.role,
    label: panoramic ? `Panorámica 180° ${code.slice(4)}` : `${code} · IA`,
    position: { x: r1(camera.x), y: r1(camera.y), heightM: r1(camera.height) },
    panDeg: camera.pan,
    // The simulator tilt is positive DOWN; the contract tilt is an elevation, positive UP.
    tiltDeg: -camera.tilt,
    hfovDeg: camera.hfov,
    rangeM: panoramic ? CAMERA_RANGE_M.panoramic : CAMERA_RANGE_M.ptz,
  }
  if (panoramic) return base
  return {
    ...base,
    ptz: {
      panRange: { min: limits.panMin, max: limits.panMax },
      tiltRange: { min: -limits.tiltMax, max: -limits.tiltMin },
      zoomRange: { min: 1, max: r1(Math.min(40, limits.hfovMax / limits.hfovMin)) },
      presets: point.presets.map((name, index) => ({ id: index + 1, name })),
      homePreset: point.presets.length > 0 ? 1 : null,
    },
  }
}

/**
 * The contract needs 1 to 8 cameras, with 1 panoramic at least, even in a point that is not activated (no scenario).
 * Such a point lists the standard layout of the faena: 2 panoramic cameras back to back and 3 PTZ cameras, with the
 * poses of the demo front. A point without a live world has no presets.
 */
export function plannedCameras(pointId: string): CameraConfig[] {
  const n = pointId.slice(2)
  const ptzLimits = { panMin: -170, panMax: 170, tiltMin: -10, tiltMax: 70, hfovMin: 4, hfovMax: 64 }
  const ptzSpeed = { pan: 60, tilt: 30, zoom: 20 }
  const pan = (k: 1 | 2, angle: number): CameraConfig => ({
    id: `p${n}-pan${k}`, label: `${pointId} PAN-${k}`, x: 0, y: 0, height: 9, pan: angle, tilt: 10, hfov: 180, role: 'panoramic', projection: 'panorama',
    limits: { panMin: angle, panMax: angle, tiltMin: 10, tiltMax: 10, hfovMin: 180, hfovMax: 180 }, maxSpeed: { pan: 1, tilt: 1, zoom: 1 },
  })
  const ptz = (k: 1 | 2 | 3, x: number, y: number, angle: number, tilt: number): CameraConfig => ({
    id: `p${n}-ptz${k}`, label: `${pointId} PTZ-${k}`, x, y, height: 6, pan: angle, tilt, hfov: 62, role: 'ptz', projection: 'pinhole',
    limits: ptzLimits, maxSpeed: ptzSpeed,
  })
  return [pan(1, 0), pan(2, 180), ptz(1, 0, 0, 0, 11), ptz(2, 40, 10, -25, 9), ptz(3, -40, 10, 28, 9)]
}

function buildZones(point: FaenaPoint, scenario: Scenario): InventoryZone[] {
  const zones: InventoryZone[] = []
  for (const config of scenario.zones) {
    if (config.contractId === undefined || config.contract === undefined) continue
    const zone = zoneFromConfig(config)
    zones.push({
      zoneId: config.contractId,
      kind: config.contract.kind,
      name: config.contract.name,
      polygon: zone.polygon.slice(0, INVENTORY_LIMITS.zonePoints).map(([x, y]) => pt(x, y)),
      cameraIds: config.contract.cameras.map(id => contractCameraId(point.pointId, id)),
      activeEventTypeIds: [...config.contract.eventTypes],
    })
  }
  return zones
}

/**
 * The contract `inventory` of a point. A point that is not activated has the planned cameras, no zones and
 * `activatedAt: null`. Throws when the result does not validate (a manifest or scenario bug).
 */
export function buildInventory(point: FaenaPoint, scenario: Scenario | null, now: Date): Inventory {
  const operating = point.activation === 'operating' && scenario !== null
  const activatedAt = operating ? activationTime(point, now.getTime()) : null
  const contractCameras = !operating
    ? plannedCameras(point.pointId)
    : scenario.cameras.filter(camera => /^p\d{2}-(?:pan[1-2]|ptz[1-3])$/.test(camera.id) && camera.id.startsWith(`p${point.pointId.slice(2)}-`))
        .sort((a, b) => a.id.localeCompare(b.id))
  const inventory: Inventory = {
    pointId: point.pointId,
    name: point.name,
    front: point.front,
    activation: operating ? 'operating' : 'not_activated',
    activatedAt: activatedAt === null ? null : isoUtc(activatedAt),
    location: { lat: point.location.lat, lon: point.location.lon },
    softwareVersion: point.versions.software,
    modelVersion: point.versions.model,
    rulesVersion: point.versions.rules,
    cameras: contractCameras.map(camera => buildCamera(point, camera)),
    zonesVersion: operating ? point.zonesVersion : 0,
    zones: operating ? buildZones(point, scenario) : [],
    ...(operating ? { plan: buildPlan(scenario) } : {}),
  }
  const parsed = inventorySchema.safeParse(inventory)
  if (!parsed.success) {
    throw new RangeError(`${point.pointId}: invalid inventory: ${parsed.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  }
  return parsed.data
}
