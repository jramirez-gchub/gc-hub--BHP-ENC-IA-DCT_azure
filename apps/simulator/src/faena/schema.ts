/**
 * Schema of the site manifest (`faena/faena.json`): the 10 monitoring points of the simulated site.
 * An operating point has a live world (a scenario file) and a statistical profile for the history generator.
 * A point that is not activated publishes only its inventory. Strict objects and limits everywhere.
 */
import { pointIdSchema, zoneIdSchema } from '@gchub/edge-contract'
import { z } from 'zod'

export const FAENA_POINT_COUNT = 10
export const FAENA_ACTIVATIONS = ['operating', 'not_activated'] as const
export const ONGOING_OUTAGE_CAUSES = ['link', 'energy', 'edge'] as const
export const CAMERA_CODES = ['PTZ-1', 'PTZ-2', 'PTZ-3', 'TOP'] as const
export const CAMERA_INCIDENT_REASONS = ['video_loss', 'image_too_dark', 'image_too_blurry', 'low_fps'] as const

const label = (max: number) => z.string().trim().min(1).max(max)
const version = z.string().min(1).max(40)
const ratio = z.number().min(0).max(1)

export const zoneProfileSchema = z.strictObject({
  /** Multiplier of the base observation count of a PPE zone (people seen per hour). */
  traffic: z.number().min(0).max(5),
  /** Baseline share of PPE non-compliance of the observations (0.04 = 4 %). */
  nonCompliance: z.number().min(0).max(0.5),
  /** Multiplier of the hourly rates of the other event types (1 = the rates of the model). */
  eventRate: z.number().min(0).max(5),
})
export type ZoneProfile = z.output<typeof zoneProfileSchema>

export const pointProfileSchema = z.strictObject({
  /** Multiplier of the observation count of every PPE zone of the point. */
  traffic: z.number().min(0).max(5),
  /** Multiplier of the chance of a dusty hour. */
  dust: z.number().min(0).max(5),
  /** Share of the nominal solar power the panels give (dust on the panels lowers it). */
  solarFactor: ratio,
  /** Battery charge at the start of the last 24 h of telemetry. */
  batteryStartPct: z.number().min(0).max(100),
  linkLatencyMs: z.number().min(1).max(2000),
  edgeTempC: z.number().min(0).max(90),
  storageUsedPct: z.number().min(0).max(100),
  zones: z.record(zoneIdSchema, zoneProfileSchema),
  /** Number of past outages of each cause in the window, placed by the generator. */
  outages: z.strictObject({
    link: z.number().int().min(0).max(6),
    energy: z.number().int().min(0).max(3),
    edge: z.number().int().min(0).max(3),
  }),
  /** An outage that is still going on at "now". */
  ongoingOutage: z.strictObject({
    cause: z.enum(ONGOING_OUTAGE_CAUSES),
    minutesAgo: z.number().int().min(5).max(600),
    note: label(500),
  }).nullable(),
  /** A step change of the PPE non-compliance (for example after a safety talk). */
  complianceStep: z.strictObject({
    daysAgo: z.number().int().min(1).max(60),
    delta: z.number().min(-0.2).max(0.2),
  }).nullable(),
  /** The battery is low at "now" (open energy incident and degraded energy health). */
  batteryLow: z.boolean(),
  /** Camera incidents of the last 7 days (camera health and an incident). */
  cameraIncidents: z.array(z.strictObject({
    camera: z.enum(CAMERA_CODES),
    reason: z.enum(CAMERA_INCIDENT_REASONS),
  })).max(4),
})
export type PointProfile = z.output<typeof pointProfileSchema>

export const faenaPointSchema = z.strictObject({
  pointId: pointIdSchema,
  name: label(80),
  front: label(80),
  location: z.strictObject({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }),
  activation: z.enum(FAENA_ACTIVATIONS),
  /** Days between the activation (09:00 local time) and "now". Relative, so the dates follow "now". */
  activatedDaysAgo: z.number().int().min(0).max(3650).nullable(),
  /** File name in `scenarios/` of the live world of the point. */
  scenario: z.string().max(80).regex(/^[a-z0-9][a-z0-9-]*\.json$/).nullable(),
  /** Version of the zones the edge applied. 0 when the point has no zones. */
  zonesVersion: z.number().int().min(0).max(1000),
  /** Preset names of the TOP camera. The first one is the home preset. */
  presets: z.array(label(60)).max(16),
  versions: z.strictObject({ software: version, model: version, rules: version }),
  note: label(200).nullable(),
  profile: pointProfileSchema.nullable(),
}).superRefine((point, ctx) => {
  const operating = point.activation === 'operating'
  for (const key of ['activatedDaysAgo', 'scenario', 'profile'] as const) {
    if (operating !== (point[key] !== null)) {
      ctx.addIssue({ code: 'custom', message: `${key} is set only when the point is operating`, path: [key] })
    }
  }
  if (operating !== (point.zonesVersion > 0)) {
    ctx.addIssue({ code: 'custom', message: 'zonesVersion is 0 only when the point is not activated', path: ['zonesVersion'] })
  }
  if (operating && point.presets.length === 0) ctx.addIssue({ code: 'custom', message: 'an operating point needs presets', path: ['presets'] })
  for (const zoneId of Object.keys(point.profile?.zones ?? {})) {
    if (!zoneId.startsWith(`Z-${point.pointId.replace('-', '')}-`)) {
      ctx.addIssue({ code: 'custom', message: 'zone is not in the point', path: ['profile', 'zones', zoneId] })
    }
  }
})
export type FaenaPoint = z.output<typeof faenaPointSchema>

export const faenaSchema = z.strictObject({
  version: z.literal(1),
  siteId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  name: label(80),
  timeZone: z.literal('America/Santiago'),
  /** Model and rules before the switch to the current versions, `switchDaysAgo` days before "now". */
  previousVersions: z.strictObject({ model: version, rules: version, switchDaysAgo: z.number().int().min(1).max(60) }),
  points: z.array(faenaPointSchema).length(FAENA_POINT_COUNT),
}).superRefine((faena, ctx) => {
  faena.points.forEach((point, index) => {
    const expected = `P-${String(index + 1).padStart(2, '0')}`
    if (point.pointId !== expected) ctx.addIssue({ code: 'custom', message: `expected ${expected}`, path: ['points', index, 'pointId'] })
  })
})
export type FaenaManifest = z.output<typeof faenaSchema>
