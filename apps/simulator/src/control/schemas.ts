/** Zod schemas of every input of the control API. All objects are strict and every number is bounded. */
import { z } from 'zod'
import {
  actorIdSchema, cameraIdSchema, cameraPatchSchema, cameraSchema, LIMITS, lookNameSchema, PERSON_FLAGS, visibilitySchema,
} from '../scenario/schema.ts'

export { cameraPatchSchema, cameraSchema }

export const noBody = z.strictObject({})

export const loginBody = z.strictObject({ token: z.string().min(1).max(512) })
export const scenarioBody = z.strictObject({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) })
export const lookBody = z.strictObject({ name: lookNameSchema, visibilityM: visibilitySchema.optional() })

const velocity = z.number().min(-1).max(1)
export const ptzBody = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('continuous'),
    panVel: velocity.default(0),
    tiltVel: velocity.default(0),
    zoomVel: velocity.default(0),
    timeoutSec: z.number().min(0.05).max(600).default(1),
  }),
  z.strictObject({
    mode: z.literal('absolute'),
    pan: z.number().min(-180).max(180).optional(),
    tilt: z.number().min(-90).max(90).optional(),
    hfov: z.number().min(1).max(170).optional(),
  }),
  z.strictObject({ mode: z.literal('stop') }),
])

export const flagBody = z.strictObject({ flag: z.enum(PERSON_FLAGS), value: z.boolean() })
const coord = z.number().min(-LIMITS.coord).max(LIMITS.coord)
export const gotoBody = z.strictObject({ x: coord, y: coord })
export const enterZoneBody = z.strictObject({ zoneId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) })

export const actorIdParam = z.strictObject({ id: z.string().regex(/^\d{1,4}$/).transform(Number).pipe(actorIdSchema) })
export const cameraIdParam = z.strictObject({ id: cameraIdSchema })
export const findingIdParam = z.strictObject({ id: z.uuid() })
/** Point of a world route (Fase 10). Absent: the first operating point. */
export const pointQuery = z.strictObject({ point: z.string().regex(/^P-\d{2}$/).optional() })

/** A number in a query string. Plain decimals only. */
const queryNumber = (min: number, max: number) =>
  z.string().regex(/^-?\d{1,6}(\.\d{1,6})?$/).transform(Number).pipe(z.number().min(min).max(max))

export const PREVIEW_MIN_W = 160
export const PREVIEW_MAX_W = 960
const previewWidth = z.string().regex(/^\d{3}$/).transform(Number).pipe(z.number().int().min(PREVIEW_MIN_W).max(PREVIEW_MAX_W))

export const frameQuery = z.strictObject({ w: previewWidth.default(320) })
export const viewQuery = z.strictObject({
  x: queryNumber(-2000, 2000),
  y: queryNumber(-2000, 2000),
  height: queryNumber(0.5, 500),
  pan: queryNumber(-360, 360),
  tilt: queryNumber(-90, 90),
  hfov: queryNumber(1, 180),
  /** `panorama` allows an hfov up to 180. */
  projection: z.enum(['pinhole', 'panorama']).optional(),
  w: previewWidth.default(640),
}).refine(q => q.hfov <= 170 || q.projection === 'panorama', { message: 'hfov above 170 needs projection panorama', path: ['hfov'] })
