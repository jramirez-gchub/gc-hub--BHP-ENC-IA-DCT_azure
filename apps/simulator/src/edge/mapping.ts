/**
 * Mapping between the ids of the simulator (Spanish, scenario-local) and the ids of the edge contract.
 * Pure functions. No I/O.
 */
import type { Condition, EventTypeId, Severity } from '@gchub/edge-contract'
import type { Finding, FindingSeverity, FindingType } from '../runtime/context.ts'
import type { LookName } from '../scenario/schema.ts'

export const EVENT_TYPE_MAP: Record<FindingType, EventTypeId> = {
  sin_casco: 'no_helmet',
  sin_chaleco: 'no_vest',
  ingreso_zona_restringida: 'restricted_zone_entry',
  interaccion_persona_vehiculo: 'person_vehicle_proximity',
  uso_celular_zona_prohibida: 'phone_in_prohibited_zone',
  uso_celular: 'phone_use',
}

export const SEVERITY_MAP: Record<FindingSeverity, Severity> = {
  critico: 'critical',
  no_critico: 'non_critical',
}

/** Ambient look of the world to the image condition of the contract. */
export const CONDITION_MAP: Record<LookName, Condition> = {
  day: 'normal',
  dusk: 'backlight',
  dust: 'dust',
  night: 'night',
}

const SIM_CAMERA = /^p(\d{2})-(?:ptz([1-3])|(top))$/

/**
 * Contract id of a simulator camera: `p01-ptz1` gives `P-01-PTZ-1`, `p01-top` gives `P-01-TOP`.
 * Decision: a camera that does not follow this form (for example one added in the console as `cam-x`)
 * has NO contract id. The edge skips it and logs one warning. Inventing an id would send findings,
 * evidence and PTZ commands to the wrong camera.
 * A camera of another point also maps to `null`.
 */
export function toContractCameraId(simCameraId: string, pointId: string): string | null {
  const match = SIM_CAMERA.exec(simCameraId)
  if (match === null) return null
  const id = match[3] === undefined ? `P-${match[1]}-PTZ-${match[2]}` : `P-${match[1]}-TOP`
  return id.startsWith(`${pointId}-`) ? id : null
}

/**
 * Confidence of a simulated detection. There is no AI. The value grows with the visible height of the
 * person box: 0.80 for a tiny box up to 0.95 from 200 px, rounded to 2 decimals. Stable per box size.
 */
export function confidenceFor(finding: Pick<Finding, 'boxes'>): number {
  const person = finding.boxes.find(box => box.kind === 'person')
  const height = person === undefined ? 0 : person.bbox[3]
  const value = 0.8 + 0.15 * Math.min(1, Math.max(0, height) / 200)
  return Math.round(value * 100) / 100
}
