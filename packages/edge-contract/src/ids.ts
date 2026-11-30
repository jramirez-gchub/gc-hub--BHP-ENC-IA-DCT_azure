// Ids and enums of the contract. The values are copied from apps/web/layers/tower/shared/tower.ts.
// This package must not import from apps/. A drift test lives in the web app (ingestion phase).
import { z } from 'zod'

export const POINT_ID = /^P-\d{2}$/
export const ZONE_ID = /^Z-P\d{2}-[A-Z]{2,4}$/
export const CAMERA_ID = /^P-\d{2}-(?:PAN|PTZ)-[1-8]$/

export const SEVERITIES = ['critical', 'non_critical'] as const
export const EVENT_TYPE_IDS = [
  'no_helmet',
  'no_vest',
  'restricted_zone_entry',
  'person_vehicle_proximity',
  'phone_in_prohibited_zone',
  'phone_use',
] as const
export const CONDITIONS = ['normal', 'backlight', 'dust', 'night'] as const
export const ZONE_KINDS = ['monitoring', 'restricted', 'exclusion', 'operational_limit'] as const
export const INCIDENT_COMPONENTS = ['link', 'energy', 'edge', 'camera', 'platform'] as const

export type Severity = (typeof SEVERITIES)[number]
export type EventTypeId = (typeof EVENT_TYPE_IDS)[number]
export type Condition = (typeof CONDITIONS)[number]
export type ZoneKind = (typeof ZONE_KINDS)[number]
export type IncidentComponent = (typeof INCIDENT_COMPONENTS)[number]

export const pointIdSchema = z.string().max(8).regex(POINT_ID)
export const zoneIdSchema = z.string().max(16).regex(ZONE_ID)
export const cameraIdSchema = z.string().max(16).regex(CAMERA_ID)
export const severitySchema = z.enum(SEVERITIES)
export const eventTypeIdSchema = z.enum(EVENT_TYPE_IDS)
export const conditionSchema = z.enum(CONDITIONS)
export const zoneKindSchema = z.enum(ZONE_KINDS)

/** Point number of a camera id, for example `P-01-PAN-1` gives `P-01`. */
export function pointIdOfCamera(cameraId: string): string {
  return cameraId.slice(0, 4)
}

/** Point id inside a zone id, for example `Z-P01-ACC` gives `P-01`. */
export function pointIdOfZone(zoneId: string): string {
  return `P-${zoneId.slice(3, 5)}`
}
