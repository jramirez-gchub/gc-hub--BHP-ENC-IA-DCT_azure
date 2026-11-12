import { requirePermission } from '~~/server/utils/authz'
import { evidenceParamsSchema } from '../../../../../../shared/ola1'
import { liveEvidenceFile } from '../../../../../edge/live'
import { sendImage, sendVideo, syntheticMediaPath } from '../../../../../utils/ola1-media'
import { audit, findingInScope } from '../../../../../utils/ola1-mock'

/** Anonymized evidence. Every view writes an audit entry, thumbnails included (PR-4, 05 §4.4). */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1:read')
  const { id, kind } = await getValidatedRouterParams(event, evidenceParamsSchema.parse)
  const { finding } = await findingInScope(id, auth)
  audit(event, auth, `evidence_view_${kind}`, { kind: 'finding', id, code: finding.code })
  const title = `${finding.code} · ${finding.cameraId}`
  const subtitle = `Evidencia · ${finding.capturedAt.slice(0, 16).replace('T', ' ')} UTC`
  // Sim mode: the verified upload of the edge. Until it arrives: the placeholder image, or 404 for a clip.
  const live = liveEvidenceFile(id, kind)
  if (live.live) {
    if (kind === 'clip') {
      if (!live.file) throw createError({ statusCode: 404, statusMessage: 'Not found' })
      return sendVideo(event, live.file)
    }
    return sendImage(event, live.file, title, subtitle)
  }
  const source = finding.evidence.syntheticSource
  if (kind === 'clip') {
    const file = await syntheticMediaPath(source?.video)
    if (!file) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    return sendVideo(event, file)
  }
  return sendImage(event, await syntheticMediaPath(source?.thumbnail), title, subtitle)
})
