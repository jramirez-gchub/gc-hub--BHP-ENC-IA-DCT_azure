import { requirePermission } from '~~/server/utils/authz'
import { complianceQuerySchema } from '../../../../../shared/tower-compliance'
import { compliance } from '../../../../utils/tower-compliance'
import { toCsv } from '../../../../utils/tower-csv'
import { audit, towerData, pointScope } from '../../../../utils/tower-data'

/**
 * Aggregated compliance data as CSV (P6-1, DAT-12). Same filters as the screen. Only aggregates by
 * zone and hour: the export has no person-level data (PR-1). The export writes an audit entry.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  const query = await getValidatedQuery(event, complianceQuerySchema.parse)
  const ds = await towerData()
  const res = compliance(ds, query, pointScope(ds, auth))
  const rows: unknown[][] = [
    ['seccion', 'punto', 'zona', 'hora_local', 'observaciones', 'incumplimiento_pct', 'cumplimiento_pct', 'muestra_baja'],
    ...res.byZone.map(z => ['zona', z.pointId, z.zoneName, '', z.observations, z.complianceRate === null ? '' : Math.round((100 - z.complianceRate) * 10) / 10, z.complianceRate, '']),
    ...res.heatmap.rows.flatMap(r => r.hours.map(h => ['zona_hora', r.pointId, r.label.split(' · ')[1] ?? r.zoneId, h.hour, h.observations, h.lowSample ? '' : h.nonComplianceRate, '', h.lowSample ? 'si' : 'no'])),
  ]
  await audit(event, auth, 'compliance_export', { kind: 'analytics', id: 'compliance' })
  setResponseHeaders(event, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="tower-cumplimiento.csv"',
    'Cache-Control': 'no-store',
  })
  return toCsv(rows)
})
