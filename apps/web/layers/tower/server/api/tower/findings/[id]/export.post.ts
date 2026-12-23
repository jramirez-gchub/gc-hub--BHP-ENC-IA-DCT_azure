import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import type { EvidenceExport } from '../../../../../shared/tower'
import { exportBodySchema, findingIdParamsSchema } from '../../../../../shared/tower'
import { exportFileName, exporterRoleLabel } from '../../../../../shared/tower-evidence'
import { auditChange, commitExport, findingInScope, requirePointInScopeNow, userRef } from '../../../../utils/tower-data'
import { exportCodeKeyFromConfig, exportVerificationCode } from '../../../../utils/tower-export-code'

/**
 * Evidence export with a reason (PR-5, DAT-11, ADR 0021). The server writes the export record first: a new export id,
 * a verification code that only the server can compute (HMAC with a key derived from the app secret), the trace step
 * and the audit entry `evidence_export` with the id, the code and the reason. The trace step has no id: every user with
 * the finding in scope reads the trace. The browser then draws the file with the still image (GET .../evidence/image),
 * the boxes, the watermark and the footer band with the id and the code. The answer has the role of the user, never
 * the name (PR-1).
 * Persist then apply: the next export sequence, the trace step and the audit entry commit together (`commitExport`).
 * The point scope is checked again inside the export queue, right before the commit.
 */
export default defineEventHandler(async (event): Promise<EvidenceExport> => {
  const auth = requirePermission(event, 'tower-evidence:export')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { id } = await getValidatedRouterParams(event, findingIdParamsSchema.parse)
  const { reason } = await readValidatedBody(event, exportBodySchema.parse)
  const { ds, finding } = await findingInScope(id, auth, event)
  // Before any record: without the app secret the export fails with a generic 500 and writes nothing.
  const key = exportCodeKeyFromConfig()
  const exportedAt = new Date(ds.now).toISOString()
  const { exportId, verificationCode } = await commitExport(ds.now, async (exportId) => {
    await requirePointInScopeNow(ds, auth, finding.pointId, event, `finding:${id}`)
    const verificationCode = exportVerificationCode(key, { exportId, findingId: id, sub: auth.user.sub, exportedAt })
    return {
      changes: [
        { kind: 'trace.added', findingId: id, entry: { step: 'exported', label: 'Evidencia exportada', at: exportedAt, actor: { kind: 'user', ...userRef(auth) } } },
        auditChange(event, auth, 'evidence_export', { kind: 'finding', id, code: finding.code, exportId, verificationCode }, reason, 'ok', exportedAt),
      ],
      result: { exportId, verificationCode },
    }
  })
  return {
    exportId,
    verificationCode,
    findingId: id,
    findingCode: finding.code,
    exportedAt,
    exporterRole: exporterRoleLabel(auth.user.roles),
    fileName: exportFileName(finding.code, exportId),
  }
})
