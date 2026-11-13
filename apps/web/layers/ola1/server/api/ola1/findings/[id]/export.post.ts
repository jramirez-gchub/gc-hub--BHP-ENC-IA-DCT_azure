import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { EvidenceExport } from '../../../../../shared/ola1'
import { exportBodySchema, findingIdParamsSchema } from '../../../../../shared/ola1'
import { exportFileName, exporterRoleLabel } from '../../../../../shared/ola1-evidence'
import { addTrace, audit, findingInScope, nextExportId, userRef } from '../../../../utils/ola1-data'

/**
 * Evidence export with a reason (PR-5, DAT-11, ADR 0021). The server writes the export record first: a new export id,
 * the trace step and the audit entry `evidence_export` with the id and the reason. The browser then draws the file with
 * the still image (GET .../evidence/image), the boxes, the watermark with the id and the footer band. The answer has the
 * role of the user, never the name (PR-1).
 */
export default defineEventHandler(async (event): Promise<EvidenceExport> => {
  const auth = requirePermission(event, 'ola1-evidence:export')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { reason } = await readValidatedBody(event, exportBodySchema.parse)
  const { ds, finding } = await findingInScope(id, auth, event)
  const exportedAt = new Date(ds.now).toISOString()
  const exportId = nextExportId(ds.now)
  addTrace(id, { step: 'exported', label: `Evidencia exportada · ${exportId}`, at: exportedAt, actor: { kind: 'user', ...userRef(auth) } })
  audit(event, auth, 'evidence_export', { kind: 'finding', id, code: finding.code, exportId }, reason)
  return {
    exportId,
    findingId: id,
    findingCode: finding.code,
    exportedAt,
    exporterRole: exporterRoleLabel(auth.user.roles),
    fileName: exportFileName(finding.code, exportId),
  }
})
