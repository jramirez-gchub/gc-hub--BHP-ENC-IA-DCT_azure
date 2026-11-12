import { requirePermission } from '~~/server/utils/authz'
import { complianceQuerySchema } from '../../../../../shared/ola1-compliance'
import { compliance } from '../../../../utils/ola1-compliance'
import { toCsv } from '../../../../utils/ola1-csv'
import { audit, ola1Dataset, pointScope } from '../../../../utils/ola1-mock'

/**
 * Aggregated compliance data as CSV (P6-1, DAT-12). Same filters as the screen. Only aggregates by
 * zone and hour: the export has no person-level data (PR-1). The export writes an audit entry.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const query = await getValidatedQuery(event, complianceQuerySchema.parse)
  const ds = await ola1Dataset()
  const res = compliance(ds, query, pointScope(ds, auth))
  const rows: unknown[][] = [
    ['seccion', 'punto', 'zona', 'hora_local', 'observaciones', 'incumplimiento_pct', 'cumplimiento_pct', 'muestra_baja'],
    ...res.byZone.map(z => ['zona', z.pointId, z.zoneName, '', z.observations, z.complianceRate === null ? '' : Math.round((100 - z.complianceRate) * 10) / 10, z.complianceRate, '']),
    ...res.heatmap.rows.flatMap(r => r.hours.map(h => ['zona_hora', r.pointId, r.label.split(' · ')[1] ?? r.zoneId, h.hour, h.observations, h.lowSample ? '' : h.nonComplianceRate, '', h.lowSample ? 'si' : 'no'])),
  ]
  audit(event, auth, 'compliance_export', { kind: 'analytics', id: 'compliance' })
  setResponseHeaders(event, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="ola1-cumplimiento.csv"',
    'Cache-Control': 'no-store',
  })
  return toCsv(rows)
})
