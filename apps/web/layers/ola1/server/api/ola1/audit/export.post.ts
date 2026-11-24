import { requirePermission } from '~~/server/utils/authz'
import { auditQuerySchema } from '../../../../shared/ola1-config'
import { auditRows, filterAudit } from '../../../utils/ola1-config'
import { toCsv } from '../../../utils/ola1-csv'
import { audit, ola1Data, requireFullScope } from '../../../utils/ola1-data'

const MAX_ROWS = 5000

/** Filtered audit log as CSV, with the same columns as the table plus the source of each row. The export writes an audit entry. */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-audit:read')
  const query = await getValidatedQuery(event, auditQuerySchema.parse)
  const ds = await ola1Data()
  requireFullScope(ds, auth, event)
  const rows = filterAudit(auditRows(ds), query).slice(0, MAX_ROWS)
  await audit(event, auth, 'audit_export', { kind: 'audit', id: 'log' })
  setResponseHeaders(event, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="ola1-auditoria.csv"',
    'Cache-Control': 'no-store',
  })
  return toCsv([
    ['fecha_utc', 'accion', 'usuario', 'rol', 'objeto', 'motivo', 'resultado', 'origen'],
    ...rows.map(r => [r.at, r.actionLabel, r.user.name, r.role, r.target ? [r.target.code ?? r.target.id, r.target.exportId, r.target.verificationCode && `verificación ${r.target.verificationCode}`].filter(Boolean).join(' · ') : '', r.reason, r.result === 'ok' ? 'Correcto' : 'Denegado', r.source === 'seed' ? 'Historial simulado' : 'Plataforma']),
  ])
})
