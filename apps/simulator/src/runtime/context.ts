/** Contracts between the modules of the simulator process. `src/main.ts` builds the context. */
import type { Inventory, RulesConfig, ZonesConfig } from '@gchub/edge-contract'
import type { SimConfig } from '../config.ts'
import type { PointProfile } from '../faena/schema.ts'
import type { EdgeControl } from '../edge/supervisor.ts'
import type { FaultsApi } from '../faults/site-faults.ts'
import type { DeliveryTracker } from '../faults/reconciliation.ts'
import type { ScriptRunner } from '../faults/scripts.ts'
import type { OnvifDevices } from '../onvif/devices.ts'
import type { CameraFeeds } from './feeds.ts'
import type { Simulation } from './simulation.ts'

export type FindingType =
  | 'sin_casco'
  | 'sin_chaleco'
  | 'ingreso_zona_restringida'
  | 'interaccion_persona_vehiculo'
  | 'uso_celular'
  | 'uso_celular_zona_prohibida'

export type FindingSeverity = 'critico' | 'no_critico'

/**
 * A safety finding of one camera. It never has an identifier of a person (PR-1, PR-6): the actor ids
 * of the world stay inside the detector.
 */
export interface Finding {
  /** UUID. */
  id: string
  type: FindingType
  severity: FindingSeverity
  point: string
  cameraId: string
  zoneId: string | null
  /** Simulated capture time, ISO 8601 with offset. */
  capturedAt: string
  tick: number
  status: 'open' | 'closed'
  closedAtTick: number | null
  /** Boxes at the capture tick, in pixels of `frame`. `bbox` is `[x, y, width, height]`, origin at the top left. */
  boxes: { kind: 'person' | 'vehicle', bbox: [number, number, number, number] }[]
  frame: { width: number, height: number }
  /** `true` when the file exists. Read it with `FindingsStore.evidencePath`. */
  evidence: { thumbnail: boolean, clip: boolean }
  /** Ground position of the subject at the capture tick, local meters (contract v0.2). Absent in old test data. */
  location?: { x: number, y: number }
  /** Anonymous number of people in the situation (the subject and the people near it with the same condition). */
  groupSize?: number
  /** Ground truth: visible pixels of the subject in the frame of `boxes` (from the id buffer). */
  subjectVisiblePx?: number
}

export interface FindingsStore {
  /** Newest first. */
  list(): readonly Finding[]
  get(id: string): Finding | undefined
  /** Absolute path of an evidence file, or `null` if it does not exist yet. */
  evidencePath(id: string, kind: 'thumbnail' | 'clip'): string | null
  /** Called when a finding opens, closes or gets evidence. Returns the function that removes the listener. */
  onChange(listener: (finding: Finding) => void): () => void
}

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void
  warn(message: string, fields?: Record<string, unknown>): void
  error(message: string, fields?: Record<string, unknown>): void
}

export interface SimContext {
  config: SimConfig
  /** Services of the point of this context (Fase 10): inventory, zones, rules, evidence on demand. */
  point?: PointServices
  /** The whole site: every point, for the routes that are not about one world (`/api/points`, truth). */
  site?: SiteView
  /** Life of the world (Fase 10). The console tells it which person or look it commanded. */
  director?: { hold(personId: number): void, holdAmbient(): void }
  simulation: Simulation
  feeds: CameraFeeds
  log: Logger
  /** Present when the detector is enabled. */
  findings?: FindingsStore
  /** Present when the simulated ONVIF devices run. Device-state API for fault injection. */
  onvif?: OnvifDevices
  /** Fault controller and script runner (Fase 7). */
  faults?: FaultsApi
  scripts?: ScriptRunner
  /** Reconciliation records and the edge owner. Present when the simulated edge runs. */
  delivery?: DeliveryTracker
  edge?: EdgeControl
}

/** What a point offers to its edge and to the control API. `src/site/` implements it. */
export interface PointServices {
  readonly pointId: string
  /** Contract `inventory` of the point now (cameras and applied zones). */
  inventory(): Inventory
  /** Contract zone id of a world zone id, or `null`. */
  zoneContractId(simZoneId: string | null): string | null
  /** Software, model and rules versions the edge reports. */
  versions(): { software: string, model: string, rules: string }
  /** Applies a validated `cfg/zones` to the world. Returns `null` when applied, or the reason it was refused. */
  applyZones(config: ZonesConfig): string | null
  /** Applies a validated `cfg/rules` to the detector. Returns `null` when applied, or the reason it was refused. */
  applyRules(config: RulesConfig): string | null
  /** Version of the zones and of the rules applied now (0 = none). */
  appliedVersions(): { zones: number, rules: number }
  /** Statistical profile of the point (battery, storage, link) from the site manifest, or `null`. */
  profile(): PointProfile | null
  /** Called by the edge when the inventory may have changed. */
  onInventoryChange(listener: () => void): () => void
  /**
   * Software and model versions of the release that runs on the edge (edge update), or `null`: those of the faena
   * manifest. `versions()` and the inventory report them. The edge publishes the inventory again itself.
   */
  setReleaseVersions?(versions: { software: string, model: string } | null): void
}

/** The site as the control API sees it. */
export interface SiteView {
  points(): SitePointInfo[]
  /** Context of an operating point, or `undefined`. */
  context(pointId: string): SimContext | undefined
  defaultPoint(): string | null
  /** Ground truth of the thumbnail of a finding (validation route), or `null` for an unknown id. */
  evidenceTruth?(findingId: string): Promise<object | 'busy' | null>
}

export interface SitePointInfo {
  pointId: string
  name: string
  front: string
  activation: 'operating' | 'not_activated'
  /** True when the point has a live world in this process. */
  world: boolean
  /** True when its edge runs in this process. */
  edge: boolean
}

/** A logger that adds fixed fields (for example the point) to every line. */
export function withFields(log: Logger, fields: Record<string, unknown>): Logger {
  return {
    info: (message, extra) => log.info(message, { ...fields, ...extra }),
    warn: (message, extra) => log.warn(message, { ...fields, ...extra }),
    error: (message, extra) => log.error(message, { ...fields, ...extra }),
  }
}

/** Structured logs: one JSON object per line. Never log tokens or passwords. */
export function createLogger(write: (line: string) => void = line => process.stdout.write(`${line}\n`)): Logger {
  const emit = (level: string, message: string, fields?: Record<string, unknown>) =>
    write(JSON.stringify({ level, time: new Date().toISOString(), message, ...fields }))
  return {
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  }
}
