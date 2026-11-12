/**
 * Scenario schema. Every object is strict (unknown fields are rejected) and every list and number has limits.
 * Units: meters, seconds and degrees. X east, Y north, Z up. Headings and pan: 0 = north, clockwise.
 */
import { z } from 'zod'

export const LOOK_NAMES = ['day', 'dusk', 'night', 'dust'] as const
export const VEHICLE_KINDS = ['haul_truck', 'excavator', 'pickup'] as const
export const ZONE_KINDS = ['exclusion', 'transit', 'no_phone'] as const
export const PERSON_FLAGS = ['helmet', 'vest', 'phone'] as const
export const PROP_KINDS = ['cone', 'container', 'light_tower', 'sign'] as const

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
}).refine(v => v.swing === undefined || v.kind === 'excavator', { message: 'swing is only valid for an excavator', path: ['swing'] })

export const zoneSchema = z.strictObject({
  id: objectIdSchema,
  kind: z.enum(ZONE_KINDS),
  label: labelSchema.optional(),
  /** Id of the zone in the edge contract (for example `Z-P01-EXE`). Findings in a zone without it report no zone. */
  contractId: z.string().max(16).regex(/^Z-P\d{2}-[A-Z]{2,4}$/).optional(),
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

export const cameraLimitsSchema = z.strictObject({
  panMin: panDeg,
  panMax: panDeg,
  tiltMin: tiltDeg,
  tiltMax: tiltDeg,
  hfovMin: hfovDeg,
  hfovMax: hfovDeg,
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
  hfov: hfovDeg,
  limits: cameraLimitsSchema,
  maxSpeed: cameraMaxSpeedSchema,
})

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
  stockpiles: z.array(z.strictObject({
    minX: coord,
    maxX: coord,
    minY: coord,
    maxY: coord,
    count: z.number().int().min(0).max(64),
    maxHeight: z.number().min(1).max(30).default(16),
  })).max(8).default([]),
})

export const propSchema = z.strictObject({
  kind: z.enum(PROP_KINDS),
  x: coord,
  y: coord,
  rotationDeg: degrees.default(0),
  color: rgbSchema.optional(),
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
  s.zones.forEach((z, i) => {
    if (zoneIds.has(z.id)) ctx.addIssue({ code: 'custom', message: 'duplicate zone id', path: ['zones', i, 'id'] })
    zoneIds.add(z.id)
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
})

export type Scenario = z.output<typeof scenarioSchema>
export type ScenarioInput = z.input<typeof scenarioSchema>
export type CameraConfig = z.output<typeof cameraSchema>
export type CameraConfigInput = z.input<typeof cameraSchema>
export type CameraPatch = z.input<typeof cameraPatchSchema>
export type CameraLimits = z.output<typeof cameraLimitsSchema>
export type CameraMaxSpeed = z.output<typeof cameraMaxSpeedSchema>
export type PersonConfig = z.output<typeof personSchema>
export type VehicleConfig = z.output<typeof vehicleSchema>
export type ZoneConfig = z.output<typeof zoneSchema>
export type PropConfig = z.output<typeof propSchema>
export type TerrainConfig = z.output<typeof terrainSchema>
export type TimelineAction = z.output<typeof timelineActionSchema>
export type TimelineEntry = z.output<typeof timelineEntrySchema>
export type Point2 = z.output<typeof point2Schema>
export type Rgb = z.output<typeof rgbSchema>
export type LookName = (typeof LOOK_NAMES)[number]
export type VehicleKind = (typeof VEHICLE_KINDS)[number]
export type ZoneKind = (typeof ZONE_KINDS)[number]
export type PersonFlag = (typeof PERSON_FLAGS)[number]
export type PropKind = (typeof PROP_KINDS)[number]
