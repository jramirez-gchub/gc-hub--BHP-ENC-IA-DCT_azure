import { requirePermission } from '~~/server/utils/authz'
import { kpisQuerySchema } from '../../../../shared/tower-kpis'
import { kpis, monthsWithData } from '../../../utils/tower-kpis'
import { audit, logScopeDenied, towerData, pointScope } from '../../../utils/tower-data'

/**
 * Data, formulas and evidence references of one month in an open format, JSON (P7-1, DAT-12).
 * The package has aggregates and record counts only. The export writes an audit entry.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  const { month } = await getValidatedQuery(event, kpisQuerySchema.parse)
  const ds = await towerData()
  const months = monthsWithData(ds)
  const selected = month ?? months[0]
  // The contract KPI are aggregates of every point. A user with a partial scope gets 404 (05_roles_permisos.md §3.3).
  if (!selected || !months.includes(selected)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  if (pointScope(ds, auth) !== 'all') {
    logScopeDenied(event, auth, 'full_scope')
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  const res = kpis(ds, selected)
  await audit(event, auth, 'kpi_export', { kind: 'kpis', id: res.month })
  setResponseHeaders(event, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="tower-kpi-${res.month}.json"`,
    'Cache-Control': 'no-store',
  })
  return {
    format: 'gchub.tower.kpi-package/1',
    month: res.month,
    status: res.status,
    closedAt: res.closedAt,
    generatedAt: res.generatedAt,
    simulated: res.simulated,
    source: res.source,
    period: res.period,
    formulas: res.formulas,
    kpis: { performance: res.performance, business: res.business },
    evidence: {
      latency: res.latency,
      availability: res.availability,
      campaigns: res.campaigns,
      records: { criticalFindings: res.latency.total, publishedLate: res.latency.late },
    },
  }
})
