/**
 * Zones and rules of a live point (Fase 10): the contract view of the zones of a world, the conversion of a
 * `cfg/zones` message into world zones, the conversion of `cfg/rules` into detector rules, and the live `inventory`.
 * Pure functions: the caller passes the world, the point and the time.
 */
import type { EventTypeId, Inventory, RulesConfig, ZoneKind as ContractZoneKind, ZonesConfig } from '@gchub/edge-contract'
import type { DetectorRules } from '../detector/detector.ts'
import type { ObservedZone } from '../detector/observer.ts'
import { EVENT_TYPE_MAP } from '../edge/mapping.ts'
import { CAMERA_RANGE_M } from '../faena/inventory.ts'
import { buildInventory } from '../faena/inventory.ts'
import type { FaenaPoint } from '../faena/schema.ts'
import type { FindingSeverity, FindingType } from '../runtime/context.ts'
import { cameraSchema } from '../scenario/schema.ts'
import type { CameraConfig, Point2, Scenario, ZoneConfig, ZoneKind } from '../scenario/schema.ts'
import type { World } from '../world/world.ts'
import { zoneFromConfig } from '../world/zones.ts'

const PPE_TYPES: readonly EventTypeId[] = ['no_helmet', 'no_vest']
/** The inventory of the contract carries at most 20 zones. */
export const MAX_APPLIED_ZONES = 20
const LABEL_CHARS = /[^\p{L}\p{N} .,:\-/_()#]/gu
const CONTRACT_CAMERA = /^p\d{2}-(?:pan[1-8]|ptz[1-8])$/

/** Detector kind of a contract zone kind, for a zone that the world did not know before. */
export const DETECTOR_KIND: Readonly<Record<ContractZoneKind, ZoneKind>> = {
  monitoring: 'monitoring',
  restricted: 'exclusion',
  exclusion: 'exclusion',
  operational_limit: 'exclusion',
}

/** Event types of a new zone of each contract kind (a known zone keeps its own list). */
export const DEFAULT_EVENT_TYPES: Readonly<Record<ContractZoneKind, readonly EventTypeId[]>> = {
  monitoring: ['no_helmet', 'no_vest', 'phone_use'],
  restricted: ['restricted_zone_entry'],
  exclusion: ['restricted_zone_entry', 'person_vehicle_proximity'],
  operational_limit: ['restricted_zone_entry'],
}

/** A zone of the world that has contract metadata. */
export interface ContractZone {
  simZoneId: string
  contractId: string
  kind: ContractZoneKind
  eventTypes: readonly EventTypeId[]
  simCameraIds: readonly string[]
  polygon: readonly Point2[]
}

/** The zones of the world that have a contract id and metadata. */
export function contractZones(world: Pick<World, 'zoneConfigs'>): ContractZone[] {
  const out: ContractZone[] = []
  for (const config of world.zoneConfigs) {
    if (config.contractId === undefined || config.contract === undefined) continue
    out.push({
      simZoneId: config.id,
      contractId: config.contractId,
      kind: config.contract.kind,
      eventTypes: config.contract.eventTypes,
      simCameraIds: config.contract.cameras,
      polygon: zoneFromConfig(config).polygon,
    })
  }
  return out
}

/** PPE monitoring zones (the contract lists `no_helmet` or `no_vest`): where the observer counts. */
export function observedZones(world: Pick<World, 'zoneConfigs'>): ObservedZone[] {
  return contractZones(world)
    .filter(zone => zone.eventTypes.some(type => PPE_TYPES.includes(type)))
    .map(zone => ({ simZoneId: zone.simZoneId, contractId: zone.contractId, simCameraIds: zone.simCameraIds }))
}

function centroid(polygon: readonly (readonly [number, number])[]): [number, number] {
  const n = Math.max(1, polygon.length)
  return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n]
}

/** Cameras of the point whose range reaches the center of the polygon. When none reaches it, the panoramic cameras. */
export function camerasCovering(cameras: readonly CameraConfig[], polygon: readonly (readonly [number, number])[]): string[] {
  const [cx, cy] = centroid(polygon)
  const own = cameras.filter(camera => CONTRACT_CAMERA.test(camera.id))
  const near = own.filter(camera => Math.hypot(camera.x - cx, camera.y - cy) <= (camera.role === 'panoramic' ? CAMERA_RANGE_M.panoramic : CAMERA_RANGE_M.ptz))
  const picked = near.length > 0 ? near : own.filter(camera => camera.role === 'panoramic')
  return picked.slice(0, 8).map(camera => camera.id)
}

/**
 * World zones of a `cfg/zones` message. A zone the world knows (same contract id) keeps its world id, its cones, its
 * cameras, its event types and, when the contract kind did not change, its detector kind. A new zone gets the
 * defaults of its contract kind. Throws a `RangeError` without echoing the input when the message cannot apply.
 */
export function zonesFromConfig(config: ZonesConfig, current: readonly ZoneConfig[], cameras: readonly CameraConfig[]): ZoneConfig[] {
  if (config.zones.length > MAX_APPLIED_ZONES) throw new RangeError(`at most ${MAX_APPLIED_ZONES} zones`)
  const usedIds = new Set<string>()
  return config.zones.map(zone => {
    const known = current.find(z => z.contractId === zone.id)
    const simId = known?.id ?? zone.id.toLowerCase()
    if (usedIds.has(simId)) throw new RangeError('duplicate zone')
    usedIds.add(simId)
    const name = zone.name.replace(LABEL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || zone.id
    const keepKind = known?.contract?.kind === zone.kind
    return {
      id: simId,
      kind: keepKind && known !== undefined ? known.kind : DETECTOR_KIND[zone.kind],
      label: name,
      contractId: zone.id,
      contract: {
        kind: zone.kind,
        name,
        cameras: known?.contract?.cameras ?? camerasCovering(cameras, zone.polygon),
        eventTypes: [...(known?.contract?.eventTypes ?? DEFAULT_EVENT_TYPES[zone.kind])],
      },
      polygon: zone.polygon.map(([x, y]): [number, number] => [x, y]),
      cones: known?.cones ?? false,
    }
  })
}

const FINDING_TYPE: Readonly<Record<EventTypeId, FindingType>> = Object.fromEntries(
  Object.entries(EVENT_TYPE_MAP).map(([type, id]) => [id, type as FindingType]),
) as Record<EventTypeId, FindingType>

/** Detector rules of a `cfg/rules` message. Types the message does not list keep their defaults. */
export function rulesFromConfig(config: RulesConfig): DetectorRules {
  const rules: DetectorRules = { enabled: {}, severity: {} }
  for (const rule of config.rules) {
    const type = FINDING_TYPE[rule.eventTypeId]
    rules.enabled[type] = rule.enabled
    rules.severity[type] = (rule.severity === 'critical' ? 'critico' : 'no_critico') satisfies FindingSeverity
  }
  return rules
}

/** Cameras of the world as scenario cameras: the configured pose, with the current place of a moved camera. */
export function worldCameras(world: Pick<World, 'cameras'>, scenario: Scenario): CameraConfig[] {
  const out: CameraConfig[] = []
  for (const camera of world.cameras) {
    const configured = scenario.cameras.find(c => c.id === camera.id)
    const candidate = configured === undefined
      ? cameraSchema.safeParse({ id: camera.id, label: camera.label, x: camera.x, y: camera.y, height: camera.height, pan: camera.pan, tilt: camera.tilt, hfov: camera.hfov, limits: camera.limits, maxSpeed: camera.maxSpeed, role: camera.role, projection: camera.projection })
      : { success: true as const, data: { ...configured, x: camera.x, y: camera.y, height: camera.height, limits: { ...camera.limits } } }
    if (candidate.success) out.push(candidate.data)
  }
  return out
}

/** A text that changes when the cameras of the inventory change (added, removed, moved). */
export function cameraSignature(world: Pick<World, 'cameras'>): string {
  return world.cameras.map(c => `${c.id}:${c.x.toFixed(1)}:${c.y.toFixed(1)}:${c.height.toFixed(1)}`).join('|')
}

/** The contract `inventory` of a live point now: its cameras and the zones applied to its world. */
export function liveInventory(
  point: FaenaPoint,
  scenario: Scenario,
  world: Pick<World, 'cameras' | 'zoneConfigs'>,
  options: { zonesVersion: number, versions: { software: string, model: string, rules: string }, now: Date },
): Inventory {
  const cameras = worldCameras(world, scenario)
  const present = new Set(cameras.map(c => c.id))
  // A zone keeps only the cameras that still exist: the inventory refuses a zone camera that is not in the list.
  const zones = world.zoneConfigs.map(z => (z.contract === undefined ? z : { ...z, contract: { ...z.contract, cameras: z.contract.cameras.filter(id => present.has(id)) } }))
  const live: Scenario = { ...scenario, cameras, zones }
  const inventory = buildInventory({ ...point, versions: options.versions }, live, options.now)
  return { ...inventory, zonesVersion: inventory.activation === 'operating' ? options.zonesVersion : 0 }
}
