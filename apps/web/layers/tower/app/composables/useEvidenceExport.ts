import type { EvidenceExport, EvidenceStatus, FindingDetail } from '../../shared/tower'
import { evidenceExportResponseSchema } from '../../shared/tower'
import { evidenceProblem, exportTexts } from '../../shared/tower-evidence'
import { downloadBlob } from '../utils/tower-download'
import { renderEvidenceExport } from '../utils/tower-evidence-export'

export type ExportStage = 'image' | 'record' | 'file'
export type ExportOutcome
  = | { ok: true, exportId: string, verificationCode: string, fileName: string }
    | { ok: false, stage: ExportStage, message: string, exportId?: string }

/** Polls of the status while the image is on its way (about 10 s with Retry-After 2 s). */
const MAX_POLLS = 5
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const statusOf = (error: unknown): number | null => {
  const e = error as { statusCode?: unknown, status?: unknown } | null
  const code = e?.statusCode ?? e?.status
  return typeof code === 'number' ? code : null
}
const fieldOf = (error: unknown, field: 'reason' | 'code'): string | null => {
  const data = (error as { data?: unknown } | null)?.data
  return data && typeof data === 'object' && field in data && typeof (data as Record<string, unknown>)[field] === 'string' ? (data as Record<string, string>)[field]! : null
}

/**
 * Watermarked export of the still image of a finding (ADR 0021), in 3 steps:
 * 1. Load the still image from the app (status endpoint, then the file). Without the image, no export record and no file.
 * 2. POST .../export: the server validates the reason, writes the audit entry and returns the export id.
 * 3. Draw the file in the browser (canvas) and download it. A clip is never exported.
 */
export function useEvidenceExport() {
  const { $api } = useNuxtApp()
  const stage = ref<ExportStage | null>(null)

  async function loadImage(findingId: string): Promise<{ bitmap: ImageBitmap, boxes: FindingDetail['evidence']['boxes'] } | { message: string }> {
    const statusUrl: string = `/api/tower/findings/${findingId}/evidence/image/status`
    let ready: EvidenceStatus | null = null
    for (let poll = 0; poll < MAX_POLLS && !ready; poll++) {
      let answer: EvidenceStatus
      try {
        answer = await $api<EvidenceStatus>(statusUrl)
      }
      catch (error) {
        const p = evidenceProblem(statusOf(error), fieldOf(error, 'reason'), fieldOf(error, 'code'))
        return { message: `${p.title}. ${p.detail}` }
      }
      if (answer.state === 'ready' && answer.url) ready = answer
      else await sleep(Math.max(1, answer.retryAfterSeconds ?? 2) * 1000)
    }
    if (!ready?.url) {
      const p = evidenceProblem(202)
      return { message: `${p.title}. ${p.detail}` }
    }
    try {
      const fileUrl: string = ready.url
      const res = await $api.raw<Blob>(fileUrl, { responseType: 'blob' })
      const blob = res._data
      // A 202 here means the file left the cloud between the 2 requests: it is on its way again.
      if (res.status !== 200 || !blob || !blob.type.startsWith('image/')) {
        const p = evidenceProblem(res.status === 200 ? null : res.status)
        return { message: `${p.title}. ${p.detail}` }
      }
      return { bitmap: await createImageBitmap(blob), boxes: ready.boxes }
    }
    catch (error) {
      const p = evidenceProblem(statusOf(error), fieldOf(error, 'reason'), fieldOf(error, 'code'))
      return { message: `${p.title}. ${p.detail}` }
    }
  }

  async function run(finding: FindingDetail, reason: string): Promise<ExportOutcome> {
    stage.value = 'image'
    try {
      const image = await loadImage(finding.id)
      if ('message' in image) return { ok: false, stage: 'image', message: `No se generó el archivo. ${image.message}` }
      try {
        stage.value = 'record'
        let record: EvidenceExport
        try {
          const url: string = `/api/tower/findings/${finding.id}/export`
          record = evidenceExportResponseSchema.parse(await $api<unknown>(url, { method: 'POST', body: { reason } }))
        }
        catch (error) {
          const status = statusOf(error)
          const message = status === 400
            ? 'Revisa el motivo: escribe entre 5 y 500 caracteres.'
            : status === 403
              ? 'No tienes permiso para exportar evidencia.'
              : status === 404
                ? 'El hallazgo no existe o está fuera de tu alcance.'
                : 'No se pudo registrar la exportación. No se generó el archivo.'
          return { ok: false, stage: 'record', message }
        }
        stage.value = 'file'
        try {
          const texts = exportTexts({ finding, exportId: record.exportId, verificationCode: record.verificationCode, exporterRole: record.exporterRole, exportedAt: record.exportedAt })
          const blob = await renderEvidenceExport(image.bitmap, image.boxes, texts)
          downloadBlob(record.fileName, blob)
          return { ok: true, exportId: record.exportId, verificationCode: record.verificationCode, fileName: record.fileName }
        }
        catch {
          return { ok: false, stage: 'file', exportId: record.exportId, message: `La exportación ${record.exportId} quedó en la auditoría, pero el navegador no generó el archivo. Intenta de nuevo.` }
        }
      }
      finally {
        image.bitmap.close()
      }
    }
    finally {
      stage.value = null
    }
  }

  return { run, stage: readonly(stage) }
}
