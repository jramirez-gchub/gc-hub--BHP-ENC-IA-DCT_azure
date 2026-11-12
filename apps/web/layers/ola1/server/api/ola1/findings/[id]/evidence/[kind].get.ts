import { requirePermission } from '~~/server/utils/authz'
import { evidenceParamsSchema } from '../../../../../../shared/ola1'
import { sendImage, sendVideo, syntheticMediaPath } from '../../../../../utils/ola1-media'
import { audit, findingInScope } from '../../../../../utils/ola1-mock'

/** Anonymized evidence. Every view writes an audit entry, thumbnails included (PR-4, 05 §4.4). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { id, kind } = await getValidatedRouterParams(event, evidenceParamsSchema.parse)
  const { finding } = await findingInScope(id, auth)
  const source = finding.evidence.syntheticSource
  audit(event, auth, `evidence_view_${kind}`, { kind: 'finding', id, code: finding.code })
  if (kind === 'clip') {
    const file = await syntheticMediaPath(source?.video)
    if (!file) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    return sendVideo(event, file)
  }
  return sendImage(event, await syntheticMediaPath(source?.thumbnail), `${finding.code} · ${finding.cameraId}`, `Evidencia · ${finding.capturedAt.slice(0, 16).replace('T', ' ')} UTC`)
})
