// Typed catalog of the event types of the control tower (P9-5) and of their default rules. Before ADR 0020 it was a fixture
// JSON. The list is a proposal: BHP and GC-HUB agree it in H0 (TBD-02). User changes stay in the state of the server.
import type { EventTypeId, Severity } from './tower'
import { EVENT_TYPE_LABELS } from './tower'

export interface EventTypeDefinition {
  id: EventTypeId
  label: string
  severity: Severity
  /** Rule in Spanish, shown in P2 and P9. */
  rule: string
  minConfidence: number
  active: boolean
  requirementIds: string[]
  params?: Record<string, number>
}

export const EVENT_TYPE_CATALOG: readonly EventTypeDefinition[] = [
  { id: 'no_helmet', label: EVENT_TYPE_LABELS.no_helmet, severity: 'critical', rule: 'Persona sin casco durante 3 s o más en zona de monitoreo', minConfidence: 0.8, active: true, requirementIds: ['DET-02'] },
  { id: 'no_vest', label: EVENT_TYPE_LABELS.no_vest, severity: 'critical', rule: 'Persona sin chaleco durante 3 s o más en zona de monitoreo', minConfidence: 0.8, active: true, requirementIds: ['DET-02'] },
  { id: 'restricted_zone_entry', label: EVENT_TYPE_LABELS.restricted_zone_entry, severity: 'critical', rule: 'Centro de la persona dentro de un polígono restringido o de exclusión', minConfidence: 0.7, active: true, requirementIds: ['DET-04', 'DET-06'] },
  { id: 'person_vehicle_proximity', label: EVENT_TYPE_LABELS.person_vehicle_proximity, severity: 'critical', rule: 'Distancia menor que 12 m con un equipo en movimiento', minConfidence: 0.7, active: true, requirementIds: ['DET-07', 'TBD-03'], params: { distanceM: 12 } },
  { id: 'phone_in_prohibited_zone', label: EVENT_TYPE_LABELS.phone_in_prohibited_zone, severity: 'critical', rule: 'Uso de celular dentro de una zona marcada como prohibida', minConfidence: 0.75, active: true, requirementIds: ['DET-08', 'TBD-03'] },
  { id: 'phone_use', label: EVENT_TYPE_LABELS.phone_use, severity: 'non_critical', rule: 'Uso de celular fuera de zona prohibida. Va solo al reporte diario.', minConfidence: 0.75, active: true, requirementIds: ['DET-08', 'PUB-03'] },
]

/** State of the list of event types (P9-5). */
export const EVENT_RULES_META = {
  status: 'proposal',
  tbdId: 'TBD-02',
  note: 'Lista de eventos críticos propuesta. BHP y GC-HUB la acuerdan en H0.',
} as const
