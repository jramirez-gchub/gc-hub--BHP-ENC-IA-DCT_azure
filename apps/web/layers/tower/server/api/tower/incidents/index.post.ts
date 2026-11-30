import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { Incident } from '../../../../shared/tower'
import { INCIDENT_COMPONENT_LABELS, incidentCreateSchema } from '../../../../shared/tower'
import { auditChange, nextIncidentId, pointInScope, requirePointInScopeNow, runAction } from '../../../utils/tower-data'

const SLA = { responseMinutes: 60, resolutionMinutes: 480 } // TBD-18 proposal

/**
 * Registers a technical incident (OPS-11). Persist then apply: the incident and its audit entry commit together. No
 * queue (nothing conflicts: the id is given out at once); the point scope is checked again right before the commit.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-incidents:write')
  await getValidatedQuery(event, noQuerySchema.parse)
  const body = await readValidatedBody(event, incidentCreateSchema.parse)
  const { ds, inventory } = await pointInScope(body.pointId, auth, event)
  const opened = ds.now
  const incident: Incident = {
    id: nextIncidentId(ds),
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
  await runAction(null, async (commit) => {
    await requirePointInScopeNow(ds, auth, body.pointId, event, `point:${body.pointId}`)
    await commit([
      { kind: 'incident.added', incident, healthKey: null },
      auditChange(event, auth, 'incident_create', { kind: 'incident', id: incident.id }),
    ])
  })
  setResponseStatus(event, 201)
  return incident
})
