// Contract v2: `inventory` (what a point is and has) and `observations` (aggregated PPE counts).
// PRIVACY: `observations` carries counts only. No schema here has a place for a person or a tracking id.
// `occupancy` is also a count (people per grid cell over the period): no id and no route (ADR 0034).
import { z } from 'zod'
import {
  cameraIdSchema,
  conditionSchema,
  eventTypeIdSchema,
  pointIdOfCamera,
  pointIdOfZone,
  pointIdSchema,
  zoneIdSchema,
  zoneKindSchema,
} from './ids.ts'
import { eventSchema, isoTimeSchema, MESSAGE_TYPES } from './envelope.ts'

const versionText = z.string().min(1).max(40)
const nonNegInt = (max: number) => z.number().int().min(0).max(max)
/** Local meters, same range as `zonesConfigSchema`. Round to 0.1 m or 0.01 m to keep the message small. */
const meters = z.number().min(-10_000).max(10_000)
const point = z.tuple([meters, meters])

// ---------------------------------------------------------------- inventory
export const ACTIVATIONS = ['operating', 'not_activated', 'maintenance', 'relocating'] as const
export type Activation = (typeof ACTIVATIONS)[number]

export const CAMERA_ROLES = ['panoramic', 'ptz'] as const
export type CameraRole = (typeof CAMERA_ROLES)[number]
/** Camera code: `PAN-n` (panoramic) or `PTZ-n` (ptz), n from 1 to 8. */
export const CAMERA_CODE = /^(?:PAN|PTZ)-[1-8]$/
/** Role that goes with each code prefix. */
const ROLE_OF_PREFIX: Record<string, CameraRole> = { PAN: 'panoramic', PTZ: 'ptz' }
export const PLAN_FEATURE_KINDS = ['road', 'berm', 'bench', 'stockpile', 'structure', 'parking'] as const
export const PLAN_SHAPES = ['polygon', 'polyline'] as const

/** Maximum number of items of each list of the inventory. They keep the message under 64 KiB. */
export const INVENTORY_LIMITS = { cameras: 8, zones: 20, features: 80, presets: 16, featurePoints: 24, zonePoints: 32 } as const

const range = (lo: number, hi: number) => z.strictObject({ min: z.number().min(lo).max(hi), max: z.number().min(lo).max(hi) })
  .refine(value => value.min <= value.max, { message: 'min is greater than max' })

export const inventoryCameraSchema = z.strictObject({
  cameraId: cameraIdSchema,
  code: z.string().regex(CAMERA_CODE),
  role: z.enum(CAMERA_ROLES),
  label: z.string().trim().min(1).max(80),
  /** Position in the local frame of the point, in meters. */
  position: z.strictObject({ x: meters, y: meters, heightM: z.number().min(0).max(200) }),
  panDeg: z.number().min(-360).max(360),
  /** Elevation in degrees, positive UP (same convention as the PTZ command). */
  tiltDeg: z.number().min(-90).max(90),
  hfovDeg: z.number().min(1).max(180),
  rangeM: z.number().min(1).max(5000),
  ptz: z.strictObject({
    panRange: range(-360, 360),
    tiltRange: range(-90, 90),
    zoomRange: range(1, 40),
    presets: z.array(z.strictObject({ id: z.number().int().min(1).max(32), name: z.string().trim().min(1).max(60) })).max(INVENTORY_LIMITS.presets),
    homePreset: z.number().int().min(1).max(32).nullable(),
  }).optional(),
}).superRefine((value, ctx) => {
  if (value.cameraId !== `${pointIdOfCamera(value.cameraId)}-${value.code}`) {
    ctx.addIssue({ code: 'custom', message: 'cameraId does not end with code', path: ['code'] })
  }
  if (ROLE_OF_PREFIX[value.code.slice(0, 3)] !== value.role) {
    ctx.addIssue({ code: 'custom', message: 'code prefix does not match role (PAN is panoramic, PTZ is ptz)', path: ['role'] })
  }
  if ((value.role === 'ptz') !== (value.ptz !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'ptz block is required for role ptz and forbidden for role panoramic', path: ['ptz'] })
  }
})
export type InventoryCamera = z.infer<typeof inventoryCameraSchema>

export const inventoryZoneSchema = z.strictObject({
  zoneId: zoneIdSchema,
  kind: zoneKindSchema,
  name: z.string().trim().min(1).max(80),
  /** Vertices `[x, y]` in meters, in the local frame of the point. */
  polygon: z.array(point).min(3).max(INVENTORY_LIMITS.zonePoints),
  cameraIds: z.array(cameraIdSchema).max(INVENTORY_LIMITS.cameras),
  activeEventTypeIds: z.array(eventTypeIdSchema).max(6),
})
export type InventoryZone = z.infer<typeof inventoryZoneSchema>

export const planFeatureSchema = z.strictObject({
  kind: z.enum(PLAN_FEATURE_KINDS),
  label: z.string().trim().min(1).max(60).optional(),
  shape: z.enum(PLAN_SHAPES),
  points: z.array(point).min(2).max(INVENTORY_LIMITS.featurePoints),
}).superRefine((value, ctx) => {
  if (value.shape === 'polygon' && value.points.length < 3) {
    ctx.addIssue({ code: 'custom', message: 'a polygon needs 3 points or more', path: ['points'] })
  }
})
export type PlanFeature = z.infer<typeof planFeatureSchema>

export const sitePlanSchema = z.strictObject({
  extent: z.strictObject({ minX: meters, minY: meters, maxX: meters, maxY: meters }),
  features: z.array(planFeatureSchema).max(INVENTORY_LIMITS.features),
}).refine(value => value.extent.minX < value.extent.maxX && value.extent.minY < value.extent.maxY, { message: 'extent is empty', path: ['extent'] })
export type SitePlan = z.infer<typeof sitePlanSchema>

export const inventorySchema = z.strictObject({
  pointId: pointIdSchema,
  name: z.string().trim().min(1).max(80),
  front: z.string().trim().min(1).max(80),
  activation: z.enum(ACTIVATIONS),
  activatedAt: isoTimeSchema.nullable(),
  location: z.strictObject({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }),
  softwareVersion: versionText,
  modelVersion: versionText,
  rulesVersion: versionText,
  cameras: z.array(inventoryCameraSchema).min(1).max(INVENTORY_LIMITS.cameras),
  /** Version of the zones the list below describes. 0 means the edge has no zones. */
  zonesVersion: nonNegInt(1_000_000_000),
  zones: z.array(inventoryZoneSchema).max(INVENTORY_LIMITS.zones),
  plan: sitePlanSchema.optional(),
}).superRefine((value, ctx) => {
  const cameraIds = new Set<string>()
  value.cameras.forEach((camera, index) => {
    if (pointIdOfCamera(camera.cameraId) !== value.pointId) {
      ctx.addIssue({ code: 'custom', message: 'cameraId is not in pointId', path: ['cameras', index, 'cameraId'] })
    }
    if (cameraIds.has(camera.cameraId)) {
      ctx.addIssue({ code: 'custom', message: 'duplicate cameraId', path: ['cameras', index, 'cameraId'] })
    }
    cameraIds.add(camera.cameraId)
  })
  if (value.cameras.length > 0 && !value.cameras.some(camera => camera.role === 'panoramic')) {
    ctx.addIssue({ code: 'custom', message: 'a point needs at least 1 panoramic camera', path: ['cameras'] })
  }
  const zoneIds = new Set<string>()
  value.zones.forEach((zone, index) => {
    if (pointIdOfZone(zone.zoneId) !== value.pointId) {
      ctx.addIssue({ code: 'custom', message: 'zoneId is not in pointId', path: ['zones', index, 'zoneId'] })
    }
    if (zoneIds.has(zone.zoneId)) {
      ctx.addIssue({ code: 'custom', message: 'duplicate zoneId', path: ['zones', index, 'zoneId'] })
    }
    zoneIds.add(zone.zoneId)
    zone.cameraIds.forEach((cameraId, cameraIndex) => {
      if (!cameraIds.has(cameraId)) {
        ctx.addIssue({ code: 'custom', message: 'zone camera is not in cameras', path: ['zones', index, 'cameraIds', cameraIndex] })
      }
    })
  })
  if ((value.activation === 'not_activated') !== (value.activatedAt === null)) {
    ctx.addIssue({ code: 'custom', message: 'activatedAt is null only when the point is not activated', path: ['activatedAt'] })
  }
})
export type Inventory = z.infer<typeof inventorySchema>

// ---------------------------------------------------------------- observations
/** Longest period an `observations` message may cover, in minutes. */
export const MAX_OBSERVATION_PERIOD_MIN = 60
const countMax = 1_000_000

/** Largest side of the occupancy grid, in cells. */
export const MAX_OCCUPANCY_SIDE = 64
/** Largest count of one occupancy cell. */
export const MAX_OCCUPANCY_CELL = 10_000_000

/**
 * Anonymous occupancy of one camera over one period: how many person-samples had their feet in each cell of a
 * `cols` x `rows` grid laid over the frame (`cells`, row by row from the top left, so `cells[row * cols + col]`).
 * PRIVACY: counts only. No id, no route, no time inside the period: it cannot tell one person from another.
 */
export const occupancySchema = z.strictObject({
  cameraId: cameraIdSchema,
  cols: z.number().int().min(1).max(MAX_OCCUPANCY_SIDE),
  rows: z.number().int().min(1).max(MAX_OCCUPANCY_SIDE),
  /** Pixels of the frame the grid covers. */
  frame: z.strictObject({ width: z.number().int().min(1).max(16384), height: z.number().int().min(1).max(16384) }),
  cells: z.array(nonNegInt(MAX_OCCUPANCY_CELL)).min(1).max(MAX_OCCUPANCY_SIDE * MAX_OCCUPANCY_SIDE),
})
export type Occupancy = z.infer<typeof occupancySchema>

/**
 * Aggregated PPE observation counts of one zone for one closed period.
 * An observation is anonymous: the edge counts it and forgets it. There is no list of ids.
 */
export const observationsSchema = z.strictObject({
  pointId: pointIdSchema,
  zoneId: zoneIdSchema,
  periodStart: isoTimeSchema,
  periodEnd: isoTimeSchema,
  condition: conditionSchema,
  /** Anonymous observation count (denominator of PPE compliance). */
  observations: nonNegInt(countMax),
  compliant: nonNegInt(countMax),
  noHelmet: nonNegInt(countMax),
  noVest: nonNegInt(countMax),
  /** The edge could not observe part of the period (camera or link down). */
  dataGap: z.boolean(),
  /**
   * Contract v0.2. Optional: anonymous occupancy of the camera of the zone in this period. The edge attaches it to
   * the first zone of the camera only, so the sum over the zones of a point never counts a person twice.
   */
  occupancy: occupancySchema.optional(),
}).superRefine((value, ctx) => {
  if (pointIdOfZone(value.zoneId) !== value.pointId) {
    ctx.addIssue({ code: 'custom', message: 'zoneId is not in pointId', path: ['zoneId'] })
  }
  if (value.occupancy !== undefined) {
    if (pointIdOfCamera(value.occupancy.cameraId) !== value.pointId) {
      ctx.addIssue({ code: 'custom', message: 'cameraId is not in pointId', path: ['occupancy', 'cameraId'] })
    }
    if (value.occupancy.cells.length !== value.occupancy.cols * value.occupancy.rows) {
      ctx.addIssue({ code: 'custom', message: 'cells length is not cols x rows', path: ['occupancy', 'cells'] })
    }
  }
  const minutes = (Date.parse(value.periodEnd) - Date.parse(value.periodStart)) / 60_000
  if (!(minutes >= 1 && minutes <= MAX_OBSERVATION_PERIOD_MIN)) {
    ctx.addIssue({ code: 'custom', message: 'period must last 1 to 60 minutes', path: ['periodEnd'] })
  }
  if (value.compliant > value.observations) {
    ctx.addIssue({ code: 'custom', message: 'compliant is greater than observations', path: ['compliant'] })
  }
  if (value.noHelmet + value.noVest > value.observations * 2) {
    ctx.addIssue({ code: 'custom', message: 'noHelmet + noVest is greater than observations x 2', path: ['noVest'] })
  }
})
export type Observations = z.infer<typeof observationsSchema>

export const inventoryEventSchema = eventSchema(MESSAGE_TYPES.inventory, inventorySchema)
export const observationsEventSchema = eventSchema(MESSAGE_TYPES.observations, observationsSchema)
