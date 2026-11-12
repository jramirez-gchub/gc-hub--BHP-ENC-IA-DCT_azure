/** Contracts between the modules of the simulator process. `src/main.ts` builds the context. */
import type { SimConfig } from '../config.ts'
import type { EdgeControl } from '../edge/supervisor.ts'
import type { FaultController } from '../faults/controller.ts'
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
  simulation: Simulation
  feeds: CameraFeeds
  log: Logger
  /** Present when the detector is enabled. */
  findings?: FindingsStore
  /** Present when the simulated ONVIF devices run. Device-state API for fault injection. */
  onvif?: OnvifDevices
  /** Fault controller and script runner (Fase 7). */
  faults?: FaultController
  scripts?: ScriptRunner
  /** Reconciliation records and the edge owner. Present when the simulated edge runs. */
  delivery?: DeliveryTracker
  edge?: EdgeControl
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
