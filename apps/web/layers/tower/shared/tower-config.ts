// P9 · Configuración: schemas, DTO types and the zone diff (04_contrato_api.md §4.10).
// Each change creates a version. The point applies only the published version.
import { z } from 'zod'
import type { Envelope, EventTypeId, Page, Severity, UserRef, ZoneKind } from './tower'
import { EVENT_TYPE_IDS, EVENT_TYPE_LABELS, MAX_PAGE_SIZE, POINT_ID, SEVERITIES, ZONE_ID, ZONE_KIND_LABELS, ZONE_KINDS } from './tower'

export const CONFIG_TABS = ['zones', 'rules', 'users', 'models', 'releases', 'audit'] as const
export type ConfigTab = (typeof CONFIG_TABS)[number]
export const CONFIG_TAB_LABELS: Record<ConfigTab, string> = {
  zones: 'Zonas y polígonos',
  rules: 'Reglas de eventos',
  users: 'Usuarios y roles',
  models: 'Modelos y versiones',
  releases: 'Versiones del borde',
  audit: 'Auditoría',
}

// ---------------------------------------------------------------- zones
/** Same limit as a zone of the contract `inventory` (32 vertices). */
export const MAX_VERTICES = 32
export const MIN_VERTICES = 3
/**
 * A vertex can be up to 1000 m from the point. The plan of the `inventory` covers a few hundred meters (the zones of
 * the simulated site reach 150 m). The contract accepts ±10 000 m; this limit keeps a typo out.
 */
export const VERTEX_LIMIT_M = 1000
export const SCHEDULE = /^(?:always|(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d)$/

const coordinate = z.number().min(-VERTEX_LIMIT_M).max(VERTEX_LIMIT_M).transform(n => Math.round(n * 10) / 10)
const zoneFields = {
  name: z.string().trim().min(3).max(40).regex(/^[\p{L}\d][\p{L}\d .·-]*$/u),
  kind: z.enum(ZONE_KINDS),
  polygon: z.array(z.tuple([coordinate, coordinate])).min(MIN_VERTICES).max(MAX_VERTICES),
  activeEventTypeIds: z.array(z.enum(EVENT_TYPE_IDS)).max(EVENT_TYPE_IDS.length).refine(list => new Set(list).size === list.length, 'Duplicate event type'),
  schedule: z.string().regex(SCHEDULE),
}
export const zoneUpdateSchema = z.strictObject(zoneFields)
export const zoneCreateSchema = z.strictObject({ pointId: z.string().regex(POINT_ID), ...zoneFields })
export type ZoneUpdate = z.infer<typeof zoneUpdateSchema>
export type ZoneCreate = z.infer<typeof zoneCreateSchema>
export const zoneIdParamsSchema = z.strictObject({ id: z.string().regex(ZONE_ID) })
export const zonesQuerySchema = z.strictObject({ pointId: z.string().regex(POINT_ID) })
/** Reason of a publication (PR-5): zones and edge releases (shared/tower-releases.ts). */
export const publishReasonSchema = z.string().trim().min(5).max(500)
const reason = publishReasonSchema
export const zonePublishSchema = z.strictObject({ pointId: z.string().regex(POINT_ID), reason })
export const zoneDiscardSchema = z.strictObject({ pointId: z.string().regex(POINT_ID) })
export const zoneRestoreSchema = z.strictObject({ pointId: z.string().regex(POINT_ID), version: z.number().int().min(0).max(100_000) })

export interface Zone {
  id: string
  pointId: string
  name: string
  kind: ZoneKind
  kindLabel: string
  polygon: [number, number][]
  cameraIds: string[]
  activeEventTypeIds: EventTypeId[]
  schedule: string
  publishedVersion: number
  draftVersion: number | null
  referenceImageUrl: string
}
export type ZoneDelivery = 'delivered' | 'pending_delivery'
export interface ZoneVersion {
  version: number
  pointId: string
  publishedAt: string | null
  by: UserRef
  reason: string | null
  status?: 'draft' | ZoneDelivery
  changes: string[]
  /** True if the server has the zones of this version and can restore them. */
  restorable?: boolean
}
export interface ZonesResponse extends Envelope {
  pointId: string
  items: Zone[]
  /** Zones of the published version. The editor draws them as a dashed reference. */
  published: Zone[]
  publishedVersion: number
  delivery: ZoneDelivery
  draft: { version: number, changes: string[] } | null
  pointOnline: boolean
}
export interface ZoneVersionsResponse extends Envelope { pointId: string, items: ZoneVersion[] }

type ZoneShape = Pick<Zone, 'id' | 'name' | 'kind' | 'polygon' | 'activeEventTypeIds' | 'schedule'>

/** Human-readable changes between the published zones and the draft (publish dialog and history). */
export function zoneChanges(published: readonly ZoneShape[], draft: readonly ZoneShape[]): string[] {
  const changes: string[] = []
  const before = new Map(published.map(z => [z.id, z]))
  const after = new Map(draft.map(z => [z.id, z]))
  for (const z of draft) {
    const old = before.get(z.id)
    if (!old) {
      changes.push(`Crea la zona ${z.name} (${ZONE_KIND_LABELS[z.kind].toLowerCase()}, ${z.polygon.length} vértices)`)
      continue
    }
    if (old.name !== z.name) changes.push(`Cambia el nombre de ${old.name} a ${z.name}`)
    if (old.kind !== z.kind) changes.push(`Cambia el tipo de ${z.name} a ${ZONE_KIND_LABELS[z.kind].toLowerCase()}`)
    if (old.polygon.length !== z.polygon.length) {
      const diff = z.polygon.length - old.polygon.length
      changes.push(`${diff > 0 ? 'Agrega' : 'Quita'} ${Math.abs(diff)} ${Math.abs(diff) === 1 ? 'vértice' : 'vértices'} ${diff > 0 ? 'a' : 'de'} ${z.name}`)
    }
    else {
      const moved = z.polygon.filter((p, i) => p[0] !== old.polygon[i]?.[0] || p[1] !== old.polygon[i]?.[1]).length
      if (moved) changes.push(`Edita ${moved} ${moved === 1 ? 'vértice' : 'vértices'} de ${z.name}`)
    }
    for (const type of z.activeEventTypeIds) if (!old.activeEventTypeIds.includes(type)) changes.push(`Activa "${EVENT_TYPE_LABELS[type]}" en ${z.name}`)
    for (const type of old.activeEventTypeIds) if (!z.activeEventTypeIds.includes(type)) changes.push(`Desactiva "${EVENT_TYPE_LABELS[type]}" en ${z.name}`)
    if (old.schedule !== z.schedule) changes.push(`Cambia el horario de ${z.name} a ${z.schedule === 'always' ? 'siempre' : z.schedule}`)
  }
  for (const z of published) if (!after.has(z.id)) changes.push(`Elimina la zona ${z.name}`)
  return changes
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/**
 * Zone id from its name: "Z-P01-" plus 2 to 4 letters. `taken` avoids duplicates: first the 3 letters of the name, then
 * those letters plus one letter (26 ids), then the first 2 letters plus two letters (676 ids). Many zones with the same
 * start of the name never run out of ids before the limit of zones per point.
 */
export function zoneIdFor(pointId: string, name: string, taken: ReadonlySet<string>): string {
  const prefix = `Z-${pointId.replace('-', '')}-`
  const letters = name.normalize('NFD').replace(/[^A-Za-z]/g, '').replace(/^Z/i, '').toUpperCase()
  const base = (letters.slice(0, 3) || 'ZON').padEnd(2, 'X')
  if (!taken.has(prefix + base)) return prefix + base
  for (const suffix of LETTERS) {
    const candidate = prefix + base.slice(0, 3) + suffix
    if (!taken.has(candidate)) return candidate
  }
  for (const first of LETTERS) {
    for (const second of LETTERS) {
      const candidate = prefix + base.slice(0, 2) + first + second
      if (!taken.has(candidate)) return candidate
    }
  }
  throw new Error('No free zone id')
}

// ---------------------------------------------------------------- event rules
export interface EventRule {
  id: string
  label: string
  severity: Severity
  rule: string
  minConfidence: number
  active: boolean
  requirementIds: string[]
  params?: Record<string, number>
  /** New use case created in P9. It has no detector yet. */
  draft?: boolean
}
export interface EventRulesResponse extends Envelope { status: string, tbdId: string, note: string, items: EventRule[] }
export const eventRuleUpdateSchema = z.strictObject({
  id: z.enum(EVENT_TYPE_IDS),
  severity: z.enum(SEVERITIES),
  minConfidence: z.number().min(0.5).max(0.99).transform(n => Math.round(n * 100) / 100),
  active: z.boolean(),
  /** Only the proximity rule has a parameter (distance in meters, TBD-03). */
  distanceM: z.number().int().min(1).max(50).optional(),
})
export const eventRuleCreateSchema = z.strictObject({
  label: z.string().trim().min(3).max(60).regex(/^[\p{L}\d][\p{L}\d ,.·()-]*$/u),
  severity: z.enum(SEVERITIES),
  rule: z.string().trim().min(10).max(200),
})

// ---------------------------------------------------------------- users, models, audit
export interface ScopedUser extends UserRef { roles: string[], pointScope: 'all' | string[] }
export interface UsersResponse extends Envelope { items: ScopedUser[], note: string, points: { id: string, name: string | null }[] }
export const userSubParamsSchema = z.strictObject({ sub: z.string().regex(/^[\w.@-]{1,64}$/) })
export const userScopeSchema = z.strictObject({
  pointScope: z.union([z.literal('all'), z.array(z.string().regex(POINT_ID)).max(10).refine(list => new Set(list).size === list.length, 'Duplicate point')]),
})

/** `approvedByBhp`: null while the approval has no source ("Sin datos"). */
export interface ModelVersion { id: string, kind: string, status: string, activeFrom: string | null, activeTo: string | null, approvedByBhp: boolean | null, notes: string, points?: string[] }
export interface ModelsResponse extends Envelope {
  items: ModelVersion[]
  rules: { id: string, status: string }[]
  byPoint: { pointId: string, name: string | null, modelVersion: string, rulesVersion: string }[]
}

export interface AuditRow {
  id: string
  at: string
  action: string
  actionLabel: string
  user: UserRef
  role: string
  /** `exportId` and `verificationCode`: id and verification code of an evidence export, printed in the file (ADR 0021). */
  target: { kind: string, id: string, code?: string, version?: number, exportId?: string, verificationCode?: string } | null
  reason: string | null
  result: 'ok' | 'denied'
  /** `seed`: a line of the simulated history (development seed). `live`: an action of this server process. */
  source: 'seed' | 'live'
}
export interface AuditResponse extends Page<AuditRow> {
  actions: { id: string, label: string }[]
  users: UserRef[]
}
export const auditQuerySchema = z.strictObject({
  // A known audit action only (AUDIT_ACTION_LABELS): an unknown filter answers 400, not an empty list.
  action: z.string().regex(/^[a-z_.]{2,40}$/).refine(isAuditAction, 'Unknown audit action').optional(),
  user: z.string().regex(/^[\w.@-]{1,64}$/).optional(),
  result: z.enum(['ok', 'denied']).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(50),
})
export type AuditQuery = z.infer<typeof auditQuerySchema>

/** Labels of the audit actions. Unknown actions show their id. */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'login': 'Inicio de sesión',
  'finding.view': 'Ver evidencia',
  'finding.decide': 'Decisión sobre hallazgo',
  'finding.export': 'Exportar evidencia',
  'finding.preserve': 'Preservar evidencia',
  'camera.live.start': 'Iniciar video en vivo',
  'camera.ptz.lock': 'Tomar control PTZ',
  'zone.publish': 'Publicar versión de zonas',
  'report.download': 'Descargar reporte',
  'fleet.export': 'Exportar flota CSV',
  'evidence_request': 'Pedir evidencia al borde',
  'evidence_view_image': 'Ver evidencia (imagen)',
  'evidence_view_clip': 'Ver evidencia (clip)',
  'evidence_view_thumbnail': 'Ver evidencia (miniatura)',
  'fleet_export': 'Exportar flota CSV',
  'compliance_export': 'Exportar analítica de cumplimiento',
  'kpi_export': 'Exportar datos y evidencia de KPI',
  'report_download': 'Descargar reporte',
  'report_generate': 'Generar reporte a pedido',
  'report_schedule_update': 'Cambiar programación de reporte',
  'zone_draft_save': 'Guardar borrador de zona',
  'zone_draft_discard': 'Descartar borrador de zonas',
  'zone_publish': 'Publicar versión de zonas',
  'zone_restore': 'Restaurar versión de zonas',
  'release_publish': 'Publicar versión del borde',
  'event_rule_update': 'Cambiar regla de evento',
  'event_rule_create': 'Crear tipo de evento (borrador)',
  'user_scope_update': 'Cambiar alcance de usuario',
  'audit_export': 'Exportar auditoría',
  'audit_view': 'Ver auditoría',
  'report_view': 'Ver reporte',
  'evidence_export': 'Exportar evidencia',
  'evidence_preserve': 'Preservar evidencia',
  'finding_confirmed': 'Confirmar hallazgo',
  'finding_dismissed': 'Descartar hallazgo',
  'finding_escalated': 'Escalar hallazgo',
  'finding_note': 'Agregar nota a hallazgo',
  'incident_create': 'Registrar incidente',
  'live_session_start': 'Iniciar video en vivo',
  'live_session_end': 'Terminar video en vivo',
  'ptz_lock': 'Tomar control PTZ',
  'ptz_release': 'Liberar control PTZ',
  'ptz_move': 'Mover cámara PTZ',
  'ptz_zoom': 'Zoom de cámara PTZ',
  'ptz_preset': 'Ir a preset PTZ',
  'ptz_home': 'Cámara PTZ a posición de vigilancia',
  'ptz_aim': 'Apuntar PTZ en la panorámica',
  'mlac_start': 'Iniciar calibración MLAC',
  'mlac_cancel': 'Cancelar calibración MLAC',
}
export const auditActionLabel = (action: string) => AUDIT_ACTION_LABELS[action] ?? action
/** True for an action of the audit log: the ones that the server writes and the ones of the seed history. */
export function isAuditAction(action: string): boolean {
  return Object.hasOwn(AUDIT_ACTION_LABELS, action)
}
