/**
 * Scenario schema. Every object is strict (unknown fields are rejected) and every list and number has limits.
 * Units: meters, seconds and degrees. X east, Y north, Z up. Headings and pan: 0 = north, clockwise.
 */
import { EVENT_TYPE_IDS, pointIdOfZone, ZONE_KINDS as CONTRACT_ZONE_KINDS } from '@gchub/edge-contract'
import { z } from 'zod'

export const LOOK_NAMES = ['day', 'dusk', 'night', 'dust'] as const
export const VEHICLE_KINDS = [
  'haul_truck', 'excavator', 'pickup', 'articulated_truck', 'wheel_loader', 'dozer', 'grader', 'water_truck', 'roller',
  'bus', 'fuel_truck',
] as const
/** Vehicles with a dump body: they can take part in a loading cycle. */
export const TRUCK_KINDS = ['haul_truck', 'articulated_truck'] as const
/**
 * Zone kinds of the simulated detector. `exclusion` fires a restricted entry, `no_phone` turns phone use into a
 * prohibited zone finding, `transit` and `monitoring` fire nothing (a `monitoring` zone is where PPE is observed).
 */
export const ZONE_KINDS = ['exclusion', 'transit', 'no_phone', 'monitoring'] as const
export const PERSON_FLAGS = ['helmet', 'vest', 'phone'] as const
export const PROP_KINDS = [
  'cone', 'container', 'light_tower', 'sign', 'speed_sign', 'delineator', 'barrier', 'wheel_chock', 'toilet', 'generator',
  'boulder',
] as const
/** What a person carries. It changes only the drawing, never the detector rules. */
export const PERSON_ROLES = ['worker', 'flagger', 'surveyor', 'rodman'] as const
export const PILE_MATERIALS = ['waste', 'ore', 'muck'] as const

/** Limits shared with the world commands. */
export const LIMITS = {
  coord: 2000,
  maxPersons: 64,
  maxVehicles: 16,
  maxCameras: 16,
  maxZones: 32,
  maxProps: 256,
  maxTimeline: 256,
  maxRoutePoints: 64,
  maxPolygonPoints: 64,
  maxActorId: 4000,
  maxTerrainSide: 480,
  maxLoadingCycles: 4,
  maxCycleTrucks: 8,
  minVisibilityM: 10,
  maxVisibilityM: 10000,
} as const

const coord = z.number().min(-LIMITS.coord).max(LIMITS.coord)
export const point2Schema = z.tuple([coord, coord])
const channel = z.number().int().min(0).max(255)
export const rgbSchema = z.tuple([channel, channel, channel])
export const actorIdSchema = z.number().int().min(1).max(LIMITS.maxActorId)
export const cameraIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
const objectIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
/** Text drawn by the OSD: only the characters of the embedded 5x7 font. */
export const osdTextSchema = z.string().min(1).max(32).regex(/^[A-Za-z0-9 .:\-/_()#]+$/)
const labelSchema = z.string().min(1).max(80).regex(/^[\p{L}\p{N} .,:\-/_()#]+$/u)
const degrees = z.number().min(-360).max(360)
const panDeg = z.number().min(-180).max(180)
const tiltDeg = z.number().min(-90).max(90)
const hfovDeg = z.number().min(1).max(170)
/** Field of view of a `panorama` camera: two rectilinear halves, up to 180 degrees in all. */
export const PANORAMA_MAX_HFOV = 180
const panoramaHfovDeg = z.number().min(1).max(PANORAMA_MAX_HFOV)
export const CAMERA_ROLES = ['ptz', 'panoramic'] as const
export const CAMERA_PROJECTIONS = ['pinhole', 'panorama'] as const
const speedDeg = z.number().min(0.1).max(720)
export const lookNameSchema = z.enum(LOOK_NAMES)
export const visibilitySchema = z.number().min(LIMITS.minVisibilityM).max(LIMITS.maxVisibilityM)

export const routeSchema = z.strictObject({
  points: z.array(point2Schema).min(1).max(LIMITS.maxRoutePoints),
  loop: z.boolean().default(false),
  /** Mean wait at each waypoint. The world draws the real wait from the seed (0.5x to 1.5x). */
  pauseSec: z.number().min(0).max(600).default(0),
})

export const personSchema = z.strictObject({
  id: actorIdSchema,
  route: routeSchema,
  /** Walking speed in m/s. The world varies it by +-10 % from the seed. */
  speed: z.number().min(0).max(4).default(1.3),
  heading: degrees.optional(),
  helmet: z.boolean().default(true),
  vest: z.boolean().default(true),
  phone: z.boolean().default(false),
  role: z.enum(PERSON_ROLES).default('worker'),
  colors: z.strictObject({
    helmet: rgbSchema.optional(),
    vest: rgbSchema.optional(),
    shirt: rgbSchema.optional(),
    pants: rgbSchema.optional(),
  }).optional(),
})

export const vehicleSchema = z.strictObject({
  id: actorIdSchema,
  kind: z.enum(VEHICLE_KINDS),
  route: routeSchema,
  /** Travel speed in m/s. */
  speed: z.number().min(0).max(25).default(0),
  heading: degrees.optional(),
  color: rgbSchema.optional(),
  /** Excavator only: cab swing relative to the tracks, as center +- amplitude with a period. */
  swing: z.strictObject({
    centerDeg: degrees,
    amplitudeDeg: z.number().min(0).max(180),
    periodSec: z.number().min(1).max(600),
  }).optional(),
  /** Trucks only: initial fill of the dump body, 0 to 1. */
  load: z.number().min(0).max(1).optional(),
  /** Pickup only: whip pole (3 m or more) with a flag. */
  whip: z.boolean().default(true),
  /** Water truck only: the spray is on while the truck travels. */
  spray: z.boolean().default(true),
  /** Grader and dozer: the blade is down while the vehicle travels. */
  bladeDown: z.boolean().default(true),
}).refine(v => v.swing === undefined || v.kind === 'excavator', { message: 'swing is only valid for an excavator', path: ['swing'] })
  .refine(v => v.load === undefined || (TRUCK_KINDS as readonly string[]).includes(v.kind), { message: 'load is only valid for a truck', path: ['load'] })

/**
 * What the edge publishes about a zone in the contract `inventory` (Fase 10): kind, display name, cameras that cover it
 * and the event types its rules enable. The detector does not read it: it uses the simulator `kind` of the zone.
 */
export const zoneContractSchema = z.strictObject({
  kind: z.enum(CONTRACT_ZONE_KINDS),
  name: labelSchema,
  /** Simulator camera ids (for example `p01-ptz2`) that cover the zone. */
  cameras: z.array(cameraIdSchema).min(1).max(8),
  eventTypes: z.array(z.enum(EVENT_TYPE_IDS)).max(EVENT_TYPE_IDS.length),
})

export const zoneSchema = z.strictObject({
  id: objectIdSchema,
  kind: z.enum(ZONE_KINDS),
  label: labelSchema.optional(),
  /** Id of the zone in the edge contract (for example `Z-P01-EXE`). Findings in a zone without it report no zone. */
  contractId: z.string().max(16).regex(/^Z-P\d{2}-[A-Z]{2,4}$/).optional(),
  /** Contract metadata of the zone. Needs `contractId`. */
  contract: zoneContractSchema.optional(),
  polygon: z.array(point2Schema).min(3).max(LIMITS.maxPolygonPoints).optional(),
  circle: z.strictObject({
    x: coord,
    y: coord,
    radius: z.number().min(0.5).max(300),
    sides: z.number().int().min(6).max(LIMITS.maxPolygonPoints).default(16),
  }).optional(),
  /** Place a cone on every vertex of the zone polygon. */
  cones: z.boolean().default(false),
}).refine(zone => (zone.polygon === undefined) !== (zone.circle === undefined), { message: 'use exactly one of polygon or circle' })
  .refine(zone => zone.contract === undefined || zone.contractId !== undefined, { message: 'contract needs contractId', path: ['contract'] })

export const cameraLimitsSchema = z.strictObject({
  panMin: panDeg,
  panMax: panDeg,
  tiltMin: tiltDeg,
  tiltMax: tiltDeg,
  hfovMin: panoramaHfovDeg,
  hfovMax: panoramaHfovDeg,
}).refine(l => l.panMin <= l.panMax && l.tiltMin <= l.tiltMax && l.hfovMin <= l.hfovMax, { message: 'each limit needs min <= max' })

export const cameraMaxSpeedSchema = z.strictObject({
  /** Degrees per second. */
  pan: speedDeg,
  tilt: speedDeg,
  /** Field of view change in degrees per second. */
  zoom: speedDeg,
})

export const cameraSchema = z.strictObject({
  id: cameraIdSchema,
  label: osdTextSchema,
  x: coord,
  y: coord,
  height: z.number().min(0.5).max(200),
  pan: panDeg,
  /** Positive values look down. */
  tilt: tiltDeg,
  hfov: panoramaHfovDeg,
  limits: cameraLimitsSchema,
  maxSpeed: cameraMaxSpeedSchema,
  /** `panoramic` is a fixed camera without PTZ: the limits must hold one pose. */
  role: z.enum(CAMERA_ROLES).default('ptz'),
  /** `panorama` renders two rectilinear halves (hfov / 2 each) side by side. */
  projection: z.enum(CAMERA_PROJECTIONS).default('pinhole'),
})
  .refine(c => c.projection === 'panorama' || (c.hfov <= 170 && c.limits.hfovMax <= 170), { message: 'hfov above 170 needs projection panorama', path: ['hfov'] })
  .refine(c => c.role === 'ptz' || (c.limits.panMin === c.limits.panMax && c.limits.tiltMin === c.limits.tiltMax && c.limits.hfovMin === c.limits.hfovMax), { message: 'a panoramic camera is fixed: min and max limits must be equal', path: ['limits'] })

/** Fields that `World.updateCamera` accepts. Pose changes are immediate. */
export const cameraPatchSchema = z.strictObject({
  label: osdTextSchema.optional(),
  x: coord.optional(),
  y: coord.optional(),
  height: z.number().min(0.5).max(200).optional(),
  pan: panDeg.optional(),
  tilt: tiltDeg.optional(),
  hfov: hfovDeg.optional(),
  limits: cameraLimitsSchema.optional(),
  maxSpeed: cameraMaxSpeedSchema.optional(),
})

const extentSchema = z.strictObject({
  minX: coord,
  maxX: coord,
  minY: coord,
  maxY: coord,
}).refine(e => e.maxX - e.minX >= 8 && e.maxY - e.minY >= 8, { message: 'extent must be at least 8 m per side' })
  .refine(e => e.maxX - e.minX <= LIMITS.maxTerrainSide && e.maxY - e.minY <= LIMITS.maxTerrainSide, { message: `extent must be at most ${LIMITS.maxTerrainSide} m per side` })

export const terrainSchema = z.strictObject({
  extent: extentSchema,
  roads: z.array(z.strictObject({
    points: z.array(point2Schema).min(2).max(32),
    width: z.number().min(2).max(60),
  })).max(16).default([]),
  berms: z.array(z.strictObject({
    from: point2Schema,
    to: point2Schema,
    height: z.number().min(0.3).max(10),
    width: z.number().min(1).max(20).default(2.5),
  })).max(32).default([]),
  /** Random piles inside a box (legacy form). They are drawn with the angle of repose. */
  stockpiles: z.array(z.strictObject({
    minX: coord,
    maxX: coord,
    minY: coord,
    maxY: coord,
    count: z.number().int().min(0).max(64),
    maxHeight: z.number().min(1).max(30).default(16),
  })).max(8).default([]),
  /**
   * Bench walls of the pit. `from` -> `to` is the toe line of the lowest bench; the benches rise on the left side
   * of that direction. The top level continues as a flat plateau of `topDepth` meters.
   */
  benches: z.array(z.strictObject({
    from: point2Schema,
    to: point2Schema,
    height: z.number().min(3).max(20).default(12),
    bermWidth: z.number().min(2).max(40).default(7),
    faceAngleDeg: z.number().min(35).max(85).default(68),
    count: z.number().int().min(1).max(6).default(3),
    topDepth: z.number().min(0).max(1000).default(150),
  })).max(8).default([]),
  /** Straight haul ramps from `from` (at `fromZ`) to `to` (at `toZ`), with a safety berm on both edges. */
  ramps: z.array(z.strictObject({
    from: point2Schema,
    to: point2Schema,
    fromZ: z.number().min(0).max(120).default(0),
    toZ: z.number().min(0).max(120),
    width: z.number().min(4).max(60).default(26),
    bermHeight: z.number().min(0).max(4).default(2.4),
  }).refine(r => Math.abs(r.toZ - r.fromZ) <= 0.15 * Math.hypot(r.to[0] - r.from[0], r.to[1] - r.from[1]), { message: 'ramp grade must be at most 15 %' })).max(8).default([]),
  /**
   * Piles of loose material with the angle of repose: a cone, or an elongated dump when `length` > 0.
   * The top is flat when the slope from `radius` at `slopeDeg` reaches `height` before the center.
   */
  piles: z.array(z.strictObject({
    x: coord,
    y: coord,
    radius: z.number().min(1).max(150),
    height: z.number().min(0.5).max(60),
    length: z.number().min(0).max(400).default(0),
    rotationDeg: degrees.default(0),
    slopeDeg: z.number().min(25).max(45).default(37),
    material: z.enum(PILE_MATERIALS).default('waste'),
  })).max(32).default([]),
  /** Scenery beyond the terrain: a ring of distant ridges and an optional volcano at a bearing. */
  horizon: z.strictObject({
    mountains: z.boolean().default(true),
    volcanoBearingDeg: degrees.optional(),
  }).optional(),
})

export const propSchema = z.strictObject({
  kind: z.enum(PROP_KINDS),
  x: coord,
  y: coord,
  rotationDeg: degrees.default(0),
  color: rgbSchema.optional(),
})

const spotSchema = z.strictObject({ x: coord, y: coord, headingDeg: degrees })

/**
 * Loading cycle: the trucks queue at `queue`, back into `spot`, get `passes` bucket loads from the excavator,
 * leave along `exit`, dump at its last point when `dumpAtExitEnd`, and return along `circuit` to the queue.
 * A truck first follows its own scenario route, then joins the cycle at the start of `circuit`.
 * A `send_vehicle_to` command takes a truck out of the cycle for the rest of the run.
 */
export const loadingCycleSchema = z.strictObject({
  id: objectIdSchema,
  excavator: actorIdSchema,
  trucks: z.array(actorIdSchema).min(1).max(LIMITS.maxCycleTrucks),
  spot: spotSchema,
  queue: point2Schema,
  exit: z.array(point2Schema).min(1).max(32),
  circuit: z.array(point2Schema).min(1).max(32),
  dumpAtExitEnd: z.boolean().default(false),
  passes: z.number().int().min(1).max(8).default(4),
  passSec: z.number().min(6).max(90).default(16),
  dumpSec: z.number().min(6).max(120).default(24),
  /** Bearing of the digging face from the excavator, degrees from north. */
  faceBearingDeg: degrees,
  reverseSpeed: z.number().min(0.5).max(6).default(2.2),
})

export const lookSchema = z.strictObject({
  name: lookNameSchema,
  visibilityM: visibilitySchema.optional(),
})

export const timelineActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set_person_flag'), actor: actorIdSchema, flag: z.enum(PERSON_FLAGS), value: z.boolean() }),
  z.strictObject({ type: z.literal('send_person_to'), actor: actorIdSchema, x: coord, y: coord }),
  z.strictObject({ type: z.literal('send_vehicle_to'), actor: actorIdSchema, x: coord, y: coord }),
  z.strictObject({ type: z.literal('set_look'), look: lookNameSchema, visibilityM: visibilitySchema.optional() }),
  z.strictObject({ type: z.literal('ptz_absolute'), camera: cameraIdSchema, pan: panDeg.optional(), tilt: tiltDeg.optional(), hfov: hfovDeg.optional() }),
])

export const timelineEntrySchema = z.strictObject({
  /** Seconds of world time. */
  at: z.number().min(0).max(86400),
  action: timelineActionSchema,
})

const START_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/

export const scenarioSchema = z.strictObject({
  version: z.literal(1),
  id: objectIdSchema,
  title: labelSchema,
  /** Monitoring point, `P-01` to `P-10`. */
  point: z.string().regex(/^P-\d{2}$/),
  /** Wall time shown by the OSD at world time 0, with an explicit offset. */
  startTime: z.string().regex(START_TIME_RE).refine(s => Number.isFinite(Date.parse(s)), { message: 'invalid date' }),
  look: lookSchema,
  terrain: terrainSchema,
  props: z.array(propSchema).max(LIMITS.maxProps).default([]),
  zones: z.array(zoneSchema).max(LIMITS.maxZones).default([]),
  persons: z.array(personSchema).max(LIMITS.maxPersons).default([]),
  vehicles: z.array(vehicleSchema).max(LIMITS.maxVehicles).default([]),
  cameras: z.array(cameraSchema).min(1).max(LIMITS.maxCameras),
  timeline: z.array(timelineEntrySchema).max(LIMITS.maxTimeline).default([]),
  loading: z.array(loadingCycleSchema).max(LIMITS.maxLoadingCycles).default([]),
}).superRefine((s, ctx) => {
  const personIds = new Set<number>()
  const vehicleIds = new Set<number>()
  s.persons.forEach((p, i) => {
    if (personIds.has(p.id)) ctx.addIssue({ code: 'custom', message: 'duplicate actor id', path: ['persons', i, 'id'] })
    personIds.add(p.id)
  })
  s.vehicles.forEach((v, i) => {
    if (personIds.has(v.id) || vehicleIds.has(v.id)) ctx.addIssue({ code: 'custom', message: 'duplicate actor id', path: ['vehicles', i, 'id'] })
    vehicleIds.add(v.id)
  })
  const cameraIds = new Set<string>()
  s.cameras.forEach((c, i) => {
    if (cameraIds.has(c.id)) ctx.addIssue({ code: 'custom', message: 'duplicate camera id', path: ['cameras', i, 'id'] })
    cameraIds.add(c.id)
  })
  const zoneIds = new Set<string>()
  const contractIds = new Set<string>()
  s.zones.forEach((z, i) => {
    if (zoneIds.has(z.id)) ctx.addIssue({ code: 'custom', message: 'duplicate zone id', path: ['zones', i, 'id'] })
    zoneIds.add(z.id)
    if (z.contractId !== undefined) {
      // One simulator zone per contract zone: two zones with one id would merge two polygons in the app.
      if (contractIds.has(z.contractId)) ctx.addIssue({ code: 'custom', message: 'duplicate contractId', path: ['zones', i, 'contractId'] })
      contractIds.add(z.contractId)
      if (pointIdOfZone(z.contractId) !== s.point) ctx.addIssue({ code: 'custom', message: 'contractId is not in the scenario point', path: ['zones', i, 'contractId'] })
    }
    z.contract?.cameras.forEach((camera, k) => {
      if (!cameraIds.has(camera)) ctx.addIssue({ code: 'custom', message: 'unknown camera', path: ['zones', i, 'contract', 'cameras', k] })
    })
  })
  s.timeline.forEach((entry, i) => {
    const a = entry.action
    const path = ['timeline', i, 'action']
    if ((a.type === 'set_person_flag' || a.type === 'send_person_to') && !personIds.has(a.actor)) {
      ctx.addIssue({ code: 'custom', message: 'unknown person', path })
    }
    if (a.type === 'send_vehicle_to' && !vehicleIds.has(a.actor)) ctx.addIssue({ code: 'custom', message: 'unknown vehicle', path })
    if (a.type === 'ptz_absolute' && !cameraIds.has(a.camera)) ctx.addIssue({ code: 'custom', message: 'unknown camera', path })
  })
  const kindOf = new Map(s.vehicles.map(v => [v.id, v.kind]))
  const cycled = new Set<number>()
  const excavators = new Set<number>()
  s.loading.forEach((cycle, i) => {
    if (kindOf.get(cycle.excavator) !== 'excavator') ctx.addIssue({ code: 'custom', message: 'loading cycle needs an excavator', path: ['loading', i, 'excavator'] })
    if (excavators.has(cycle.excavator)) ctx.addIssue({ code: 'custom', message: 'excavator already in a loading cycle', path: ['loading', i, 'excavator'] })
    excavators.add(cycle.excavator)
    cycle.trucks.forEach((id, k) => {
      const kind = kindOf.get(id)
      if (kind === undefined || !(TRUCK_KINDS as readonly string[]).includes(kind)) ctx.addIssue({ code: 'custom', message: 'loading cycle needs a truck', path: ['loading', i, 'trucks', k] })
      if (cycled.has(id)) ctx.addIssue({ code: 'custom', message: 'truck already in a loading cycle', path: ['loading', i, 'trucks', k] })
      cycled.add(id)
    })
  })
})

export type Scenario = z.output<typeof scenarioSchema>
export type ScenarioInput = z.input<typeof scenarioSchema>
export type CameraRole = (typeof CAMERA_ROLES)[number]
export type CameraProjection = (typeof CAMERA_PROJECTIONS)[number]
export type CameraConfig = z.output<typeof cameraSchema>
export type CameraConfigInput = z.input<typeof cameraSchema>
export type CameraPatch = z.input<typeof cameraPatchSchema>
export type CameraLimits = z.output<typeof cameraLimitsSchema>
export type CameraMaxSpeed = z.output<typeof cameraMaxSpeedSchema>
export type PersonConfig = z.output<typeof personSchema>
export type VehicleConfig = z.output<typeof vehicleSchema>
export type ZoneConfig = z.output<typeof zoneSchema>
export type ZoneContract = z.output<typeof zoneContractSchema>
export type PropConfig = z.output<typeof propSchema>
export type TerrainConfig = z.output<typeof terrainSchema>
export type LoadingCycleConfig = z.output<typeof loadingCycleSchema>
export type PersonRole = (typeof PERSON_ROLES)[number]
export type PileMaterial = (typeof PILE_MATERIALS)[number]
export type TimelineAction = z.output<typeof timelineActionSchema>
export type TimelineEntry = z.output<typeof timelineEntrySchema>
export type Point2 = z.output<typeof point2Schema>
export type Rgb = z.output<typeof rgbSchema>
export type LookName = (typeof LOOK_NAMES)[number]
export type VehicleKind = (typeof VEHICLE_KINDS)[number]
export type ZoneKind = (typeof ZONE_KINDS)[number]
export type PersonFlag = (typeof PERSON_FLAGS)[number]
export type PropKind = (typeof PROP_KINDS)[number]
