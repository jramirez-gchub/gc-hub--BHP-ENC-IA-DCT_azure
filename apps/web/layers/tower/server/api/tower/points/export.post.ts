import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { POINT_STATUS_LABELS } from '../../../../shared/tower'
import { toCsv } from '../../../utils/tower-csv'
import { audit, towerData, pointScope } from '../../../utils/tower-data'
import { pointsList } from '../../../utils/tower-views'

/** Fleet table as CSV (P4-2). The export writes an audit entry. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower:read')
  await getValidatedQuery(event, noQuerySchema.parse)
  const ds = await towerData()
  const { items } = pointsList(ds, pointScope(ds, auth))
  const header = ['id', 'nombre', 'estado', 'motivo', 'camaras_en_linea', 'enlace', 'latencia_ms', 'bateria_pct', 'autonomia_dias', 'temp_borde_c', 'ultima_senal_utc', 'disponibilidad_mes_pct']
  const rows = items.map(p => [
    p.id, p.name, POINT_STATUS_LABELS[p.status], p.statusReason,
    p.cameras ? `${p.cameras.online}/${p.cameras.total}` : '', p.link?.type, p.link?.latencyMs,
    p.energy?.batterySocPct, p.energy?.autonomyDays, p.edge?.tempC, p.lastSignalAt, p.availabilityMonthPct,
  ])
  await audit(event, auth, 'fleet_export', { kind: 'fleet', id: 'points' })
  setResponseHeaders(event, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="tower-flota.csv"',
    'Cache-Control': 'no-store',
  })
  return toCsv([header, ...rows])
})
