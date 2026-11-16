import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { Incident } from '../../../../shared/ola1'
import { INCIDENT_COMPONENT_LABELS, incidentCreateSchema } from '../../../../shared/ola1'
import { audit, ola1State, pointInScope } from '../../../utils/ola1-data'

const SLA = { responseMinutes: 60, resolutionMinutes: 480 } // TBD-18 proposal

/** Registers a technical incident (OPS-11). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-incidents:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, incidentCreateSchema.parse)
  const { ds, inventory } = await pointInScope(body.pointId, auth, event)
  const state = ola1State()
  const opened = ds.now
  const incident: Incident = {
    id: `INC-${String(ds.incidents.length + state.incidents.length + 1).padStart(4, '0')}`,
    pointId: body.pointId,
    pointName: inventory.name,
    component: body.component,
    componentLabel: INCIDENT_COMPONENT_LABELS[body.component],
    title: body.description.split('.')[0]?.slice(0, 80) ?? body.description.slice(0, 80),
    note: body.description,
    openedAt: new Date(opened).toISOString(),
    status: 'open',
    resolvedAt: null,
    rootCause: null,
    correctiveAction: null,
    assignee: null,
    sla: {
      ...SLA,
      responseDueAt: new Date(opened + SLA.responseMinutes * 60_000).toISOString(),
      resolutionDueAt: new Date(opened + SLA.resolutionMinutes * 60_000).toISOString(),
      proposal: true,
      tbdId: 'TBD-18',
    },
    slaBreached: false,
    slaAtRisk: false,
  }
  state.incidents.unshift(incident)
  audit(event, auth, 'incident_create', { kind: 'incident', id: incident.id })
  setResponseStatus(event, 201)
  return incident
})
