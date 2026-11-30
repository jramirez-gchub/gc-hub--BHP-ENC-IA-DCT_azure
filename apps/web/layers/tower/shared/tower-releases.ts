// P9 · Versiones del borde (edge update, ADR 0028): types, labels and the publish schema.
// A release is the desired software and model version of one point. The cloud publishes it signed and retained on
// `cfg/release`; the edge reports its progress on `evt/update`. Every release keeps its own sequence per point.
import { z } from 'zod'
import type { Envelope, UserRef } from './tower'
import { POINT_ID } from './tower'
import { publishReasonSchema } from './tower-config'

export const RELEASE_STATUSES = ['pending_delivery', 'in_progress', 'applied', 'rolled_back', 'rejected', 'failed'] as const
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number]

/** Phases of `evt/update` (contract 2.1). Same list as `UPDATE_PHASES` of `@gchub/edge-contract`. */
export const RELEASE_PHASES = ['received', 'waiting', 'downloading', 'verifying', 'installing', 'health_check', 'applied', 'rolled_back', 'rejected', 'failed'] as const
export type ReleasePhase = (typeof RELEASE_PHASES)[number]

/** Error codes of `evt/update` (contract 2.1). Same list as `UPDATE_ERROR_CODES` of `@gchub/edge-contract`. */
export const RELEASE_ERROR_CODES = ['bad_signature', 'wrong_point', 'stale_sequence', 'low_battery', 'download_failed', 'hash_mismatch', 'storage_full', 'health_check_failed', 'internal'] as const
export type ReleaseErrorCode = (typeof RELEASE_ERROR_CODES)[number]

/** Statuses that end a release: the edge sends no more progress for it. */
export const FINAL_RELEASE_STATUSES: readonly ReleaseStatus[] = ['applied', 'rolled_back', 'rejected', 'failed']

export const RELEASE_STATUS_LABELS: Record<ReleaseStatus, string> = {
  pending_delivery: 'Pendiente de entrega',
  in_progress: 'En curso',
  applied: 'Aplicada',
  rolled_back: 'Revertida',
  rejected: 'Rechazada',
  failed: 'Fallida',
}

export const RELEASE_PHASE_LABELS: Record<ReleasePhase, string> = {
  received: 'Recibida',
  waiting: 'En espera',
  downloading: 'Descargando',
  verifying: 'Verificando',
  installing: 'Instalando',
  health_check: 'Comprobando salud',
  applied: 'Aplicada',
  rolled_back: 'Revertida',
  rejected: 'Rechazada',
  failed: 'Fallida',
}

export const RELEASE_ERROR_LABELS: Record<ReleaseErrorCode, string> = {
  bad_signature: 'Firma no válida',
  wrong_point: 'Punto incorrecto',
  stale_sequence: 'Secuencia antigua',
  low_battery: 'Batería baja',
  download_failed: 'Descarga fallida',
  hash_mismatch: 'Hash distinto',
  storage_full: 'Almacenamiento lleno',
  health_check_failed: 'Falla la comprobación de salud',
  internal: 'Error interno del borde',
}

export const releaseErrorLabel = (code: string | null): string | null => (code === null ? null : RELEASE_ERROR_LABELS[code as ReleaseErrorCode] ?? code)

export interface ReleaseArtifact {
  name: string
  sha256: string
  bytes: number
}

/** One release of one point. The newest release of a point is its desired version. */
export interface EdgeRelease {
  releaseId: string
  pointId: string
  /** Grows by 1 for each release of the point. The edge refuses a sequence that is not higher than its last one. */
  sequence: number
  softwareVersion: string
  modelVersion: string
  artifacts: { software: ReleaseArtifact, model: ReleaseArtifact }
  minBatteryPct: number
  publishedAt: string
  by: UserRef
  reason: string
  status: ReleaseStatus
  /** Last phase that the edge reported. Null until the first `evt/update`. */
  phase: ReleasePhase | null
  progressPct: number | null
  errorCode: ReleaseErrorCode | null
  updatedAt: string
}

/** A version of the release catalog (software or model). */
export interface CatalogVersion { version: string, bytes: number }

export interface ReleasePointView {
  pointId: string
  name: string | null
  online: boolean
  /** Versions that run now: the last state of the edge, or the inventory. */
  softwareVersion: string
  modelVersion: string
  /** The newest release (the desired version). Null when the point has none. */
  latest: EdgeRelease | null
  /** Up to 5 releases before the newest one, newest first. */
  history: EdgeRelease[]
}

export interface ReleasesResponse extends Envelope {
  /** The versions of the release catalog. Null when the server has no catalog: publishing then answers 503. */
  catalog: { software: CatalogVersion[], models: CatalogVersion[] } | null
  items: ReleasePointView[]
}

export const MAX_RELEASE_HISTORY_VIEW = 5
const version = z.string().trim().min(1).max(40)

export const releasePublishSchema = z.strictObject({
  pointIds: z.array(z.string().regex(POINT_ID)).min(1).max(10).refine(list => new Set(list).size === list.length, 'Duplicate point'),
  softwareVersion: version,
  modelVersion: version,
  minBatteryPct: z.number().int().min(0).max(100),
  reason: publishReasonSchema,
})
export type ReleasePublish = z.infer<typeof releasePublishSchema>
