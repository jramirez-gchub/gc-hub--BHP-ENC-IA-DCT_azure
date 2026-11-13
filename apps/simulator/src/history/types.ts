/** Types of the history generator. */
import type { EventTypeId, Inventory, seed, ZoneKind } from '@gchub/edge-contract'
import { z } from 'zod'
import type { FaenaPoint, PointProfile, ZoneProfile } from '../faena/schema.ts'
import type { Scenario } from '../scenario/schema.ts'

export type SeedFinding = seed.SeedFinding
export type SeedObservations = seed.SeedObservations
export type SeedOutage = seed.SeedOutage
export type SeedTelemetry = seed.SeedTelemetry
export type SeedHealth = seed.SeedHealth
export type SeedIncident = seed.SeedIncident
export type SeedMaintenance = seed.SeedMaintenance
export type SeedAudit = seed.SeedAudit
export type SeedScope = seed.SeedScope
export type SeedManifest = seed.SeedManifest

/** Time frame of one generation. Epoch milliseconds. */
export interface HistoryWindow {
  readonly now: number
  readonly start: number
  readonly days: number
  readonly seed: number
  /** Model and rules before `switchAt`; the point versions after it. */
  readonly previous: { readonly model: string, readonly rules: string, readonly switchAt: number }
}

export interface ZoneInfo {
  readonly zoneId: string
  readonly kind: ZoneKind
  readonly name: string
  readonly polygon: readonly (readonly [number, number])[]
  /** Contract camera ids. */
  readonly cameraIds: readonly string[]
  readonly eventTypes: readonly EventTypeId[]
  /** A PPE zone: its observations are counted (`no_helmet` or `no_vest` is active). */
  readonly ppe: boolean
  readonly profile: ZoneProfile
}

export interface PointContext {
  readonly config: FaenaPoint
  readonly profile: PointProfile
  readonly scenario: Scenario
  readonly inventory: Inventory
  /** Position of the point among the operating points (0 for the first). */
  readonly index: number
  readonly activatedAt: number
  /** Start of the history of the point: the later of the window start and the activation. */
  readonly activeStart: number
  readonly zones: readonly ZoneInfo[]
}

export type OutageCause = 'link' | 'energy' | 'edge' | 'maintenance'

export interface OutageEvent {
  readonly pointId: string
  readonly start: number
  /** `null`: still going on at "now". */
  readonly end: number | null
  readonly cause: OutageCause
  readonly note: string
}

export interface CameraIncident {
  readonly pointId: string
  /** Contract camera id. */
  readonly cameraId: string
  readonly reason: 'video_loss' | 'image_too_dark' | 'image_too_blurry' | 'low_fps'
  readonly status: 'down' | 'degraded'
  readonly start: number
  readonly end: number
}

/**
 * What the evidence renderer needs to draw the "episode" of a historical finding (Fase 10.3). The simulator keeps it
 * for itself: it is not part of the seed and never goes to the cloud. PRIVACY: no worker identifier.
 */
export const findingRecipeSchema = z.strictObject({
  findingId: z.uuid(),
  pointId: z.string().regex(/^P-\d{2}$/),
  /** Scenario file of the live world of the point. */
  scenario: z.string().max(80),
  cameraId: z.string().max(16),
  simCameraId: z.string().max(32),
  zoneId: z.string().max(16),
  eventTypeId: z.string().max(40),
  condition: z.enum(['normal', 'backlight', 'dust', 'night']),
  capturedAt: z.string().max(40),
  /** Local hour of the capture with a fraction (14.5 = 14:30, America/Santiago). */
  localHour: z.number().min(0).max(24),
  location: z.strictObject({ x: z.number(), y: z.number() }),
  groupSize: z.number().int().min(1).max(20),
  /** Seed of the episode of this finding. */
  seed: z.number().int().min(0).max(0xffffffff),
})
export type FindingRecipe = z.output<typeof findingRecipeSchema>

/** One month of history in memory: the collections of the seed bundle plus the private evidence recipes. */
export interface History {
  readonly window: HistoryWindow
  readonly points: readonly string[]
  readonly inventory: readonly Inventory[]
  readonly findings: readonly SeedFinding[]
  readonly observations: readonly SeedObservations[]
  readonly outages: readonly SeedOutage[]
  readonly telemetry: readonly SeedTelemetry[]
  readonly health: readonly SeedHealth[]
  readonly incidents: readonly SeedIncident[]
  readonly maintenance: readonly SeedMaintenance[]
  readonly audit: readonly SeedAudit[]
  /** Initial point scope of the development users with a partial scope (`scopes.ndjson`). */
  readonly scopes: readonly SeedScope[]
  /** Not in the seed. One per finding, same order. */
  readonly recipes: readonly FindingRecipe[]
}
