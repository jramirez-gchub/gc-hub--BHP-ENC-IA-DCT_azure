<script setup lang="ts">
import { Archive, Check, Download, MessageSquarePlus, Send, X } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { DismissReason, FindingDetail, PreserveReason } from '../../shared/tower'
import { DISMISS_REASON_LABELS, DISMISS_REASONS, ESCALATION_TARGETS, PRESERVE_REASON_LABELS, PRESERVE_REASONS, REVIEW_LABELS } from '../../shared/tower'
import { useEvidenceExport } from '../composables/useEvidenceExport'
import { fmtTime } from '../utils/tower-format'

/**
 * Human decision and evidence actions (P2-5, P2-7). The AI suggests; a person decides (RH-4).
 * The UI hides actions without permission; the server checks again.
 */
const props = defineProps<{ finding: FindingDetail, locked?: boolean }>()
const emit = defineEmits<{ updated: [detail: FindingDetail], conflict: [] }>()

const { can } = useCan()
const { $api } = useNuxtApp()
const busy = ref(false)
const dialog = ref<'dismiss' | 'escalate' | 'note' | 'export' | 'preserve' | null>(null)

const form = reactive({
  reason: '' as DismissReason | '',
  escalatedTo: ESCALATION_TARGETS[0] as string,
  note: '',
  exportReason: '',
  preserveReason: '' as PreserveReason | '',
})
function open(kind: NonNullable<typeof dialog.value>) {
  Object.assign(form, { reason: '', note: '', exportReason: '', preserveReason: '' })
  dialog.value = kind
}

const pending = computed(() => props.finding.review.status === 'pending' && !props.locked)
const statusCode = (error: unknown) => (error as { statusCode?: number })?.statusCode

async function post<T>(path: string, body: Record<string, unknown>): Promise<T | null> {
  busy.value = true
  try {
    // A plain string URL avoids the deep Nitro route typing of template literals.
    const url: string = `/api/tower/findings/${props.finding.id}/${path}`
    return (await $api<unknown>(url, { method: 'POST', body })) as T
  }
  catch (error) {
    if (statusCode(error) === 409) {
      toast.warning('Otra persona registró una decisión antes. Se muestra su decisión.')
      emit('conflict')
    }
    else if (statusCode(error) === 400) {
      toast.error('Revisa los campos del formulario.')
    }
    else {
      toast.error('No se pudo registrar la acción. Intenta de nuevo.')
    }
    return null
  }
  finally {
    busy.value = false
  }
}

async function decide(body: Record<string, unknown>, message: string) {
  const detail = await post<FindingDetail>('decision', body)
  dialog.value = null
  if (detail) {
    toast.success(message)
    emit('updated', detail)
  }
}

const confirm = () => decide({ decision: 'confirm' }, 'Hallazgo confirmado')
const dismiss = () => form.reason && decide({ decision: 'dismiss', reason: form.reason, note: form.note.trim() || undefined }, 'Hallazgo descartado')
const escalate = () => decide({ decision: 'escalate', escalatedTo: form.escalatedTo, note: form.note.trim() }, 'Hallazgo escalado a HSS')

async function addNote() {
  const detail = await post<FindingDetail>('notes', { note: form.note.trim() })
  if (detail) {
    dialog.value = null
    toast.success('Nota agregada')
    emit('updated', detail)
  }
}

const evidenceExport = useEvidenceExport()
const EXPORT_STAGE_TEXT = { image: 'Cargando la imagen…', record: 'Registrando la exportación…', file: 'Generando el archivo…' } as const
const exportProgress = computed(() => (evidenceExport.stage.value ? EXPORT_STAGE_TEXT[evidenceExport.stage.value] : null))

/** ADR 0021: the server records the export (reason, audit, id); the browser draws and downloads the watermarked file. */
async function exportEvidence() {
  busy.value = true
  try {
    const outcome = await evidenceExport.run(props.finding, form.exportReason.trim())
    if (!outcome.ok) {
      toast.error(outcome.message)
      if (outcome.stage === 'file') dialog.value = null
      return
    }
    dialog.value = null
    toast.success(`Archivo ${outcome.fileName} generado. La exportación ${outcome.exportId} (verificación ${outcome.verificationCode}) y el motivo quedan en la auditoría.`)
    await refreshDetail()
  }
  finally {
    busy.value = false
  }
}

/** The export adds a step to the trace: read the detail again to show it. A failure keeps the old detail. */
async function refreshDetail() {
  try {
    const url: string = `/api/tower/findings/${props.finding.id}`
    emit('updated', await $api<FindingDetail>(url))
  }
  catch {
    // The file and the audit entry exist already; the trace updates on the next load.
  }
}

async function preserve() {
  if (!form.preserveReason) return
  const detail = await post<FindingDetail>('preserve', { reason: form.preserveReason, note: form.note.trim() || undefined })
  if (detail) {
    dialog.value = null
    toast.success('Evidencia preservada')
    emit('updated', detail)
  }
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div v-if="props.finding.review.status !== 'pending'" class="rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="decision-summary">
      <p class="font-medium">
        {{ REVIEW_LABELS[props.finding.review.status] }}
        <span v-if="props.finding.review.reason"> · {{ DISMISS_REASON_LABELS[props.finding.review.reason] }}</span>
        <span v-if="props.finding.review.escalatedTo"> · {{ props.finding.review.escalatedTo }}</span>
      </p>
      <p class="text-xs text-muted-foreground">
        Decisión de {{ props.finding.review.decidedBy?.name ?? '—' }} a las {{ fmtTime(props.finding.review.decidedAt) }}.
        Los botones de decisión quedan bloqueados.
      </p>
      <p v-if="props.finding.review.note" class="mt-1 text-xs">
        {{ props.finding.review.note }}
      </p>
    </div>

    <div v-if="can('tower-findings:review')" class="flex flex-wrap gap-2" data-testid="decision-buttons">
      <Button :disabled="!pending || busy" @click="confirm">
        <Check class="size-4" /> Confirmar hallazgo
      </Button>
      <Button variant="outline" :disabled="!pending || busy" @click="open('dismiss')">
        <X class="size-4" /> Descartar
      </Button>
      <Button variant="outline" :disabled="!pending || busy" @click="open('escalate')">
        <Send class="size-4" /> Escalar a HSS BHP
      </Button>
      <Button variant="ghost" :disabled="busy" @click="open('note')">
        <MessageSquarePlus class="size-4" /> Agregar nota
      </Button>
    </div>

    <div v-if="can('tower-evidence:export') || can('tower-evidence:preserve')" class="flex flex-wrap gap-2 border-t pt-3">
      <Button v-if="can('tower-evidence:export')" variant="outline" size="sm" :disabled="busy" @click="open('export')">
        <Download class="size-4" /> Exportar evidencia
      </Button>
      <Button v-if="can('tower-evidence:preserve')" variant="outline" size="sm" :disabled="busy || props.finding.preserved" @click="open('preserve')">
        <Archive class="size-4" /> {{ props.finding.preserved ? 'Evidencia preservada' : 'Preservar evidencia' }}
      </Button>
    </div>

    <Dialog :open="dialog !== null" @update:open="v => !v && (dialog = null)">
      <DialogContent class="sm:max-w-md">
        <template v-if="dialog === 'dismiss'">
          <DialogHeader>
            <DialogTitle>Descartar {{ props.finding.code }}</DialogTitle>
            <DialogDescription>Elige un motivo. El descarte queda con tu usuario y la hora.</DialogDescription>
          </DialogHeader>
          <div class="grid gap-1.5">
            <Label for="dismiss-reason">Motivo</Label>
            <Select v-model="form.reason">
              <SelectTrigger id="dismiss-reason" class="w-full">
                <SelectValue placeholder="Elige un motivo" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="r in DISMISS_REASONS" :key="r" :value="r">
                  {{ DISMISS_REASON_LABELS[r] }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="grid gap-1.5">
            <Label for="dismiss-note">Nota (opcional)</Label>
            <Textarea id="dismiss-note" v-model="form.note" maxlength="1000" />
          </div>
          <DialogFooter>
            <Button variant="outline" @click="dialog = null">
              Cancelar
            </Button>
            <Button :disabled="!form.reason || busy" @click="dismiss">
              Descartar hallazgo
            </Button>
          </DialogFooter>
        </template>

        <template v-else-if="dialog === 'escalate'">
          <DialogHeader>
            <DialogTitle>Escalar {{ props.finding.code }} a HSS BHP</DialogTitle>
            <DialogDescription>
              El hallazgo queda en estado "Escalada a HSS", con el destinatario y tu nota. La decisión queda en la trazabilidad y en la auditoría.
              La plataforma no envía correos ni avisos: comunica el escalamiento al destinatario por el canal de tu turno.
            </DialogDescription>
          </DialogHeader>
          <div class="grid gap-1.5">
            <Label for="escalate-to">Destinatario</Label>
            <Select v-model="form.escalatedTo">
              <SelectTrigger id="escalate-to" class="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="t in ESCALATION_TARGETS" :key="t" :value="t">
                  {{ t }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="grid gap-1.5">
            <Label for="escalate-note">Nota</Label>
            <Textarea id="escalate-note" v-model="form.note" maxlength="1000" placeholder="Qué debe hacer el destinatario" />
          </div>
          <DialogFooter>
            <Button variant="outline" @click="dialog = null">
              Cancelar
            </Button>
            <Button :disabled="!form.note.trim() || busy" @click="escalate">
              Escalar hallazgo
            </Button>
          </DialogFooter>
        </template>

        <template v-else-if="dialog === 'note'">
          <DialogHeader>
            <DialogTitle>Agregar nota a {{ props.finding.code }}</DialogTitle>
            <DialogDescription>La nota queda en la trazabilidad. No escribas datos de personas.</DialogDescription>
          </DialogHeader>
          <Textarea v-model="form.note" maxlength="1000" aria-label="Nota" />
          <DialogFooter>
            <Button variant="outline" @click="dialog = null">
              Cancelar
            </Button>
            <Button :disabled="!form.note.trim() || busy" @click="addNote">
              Agregar nota
            </Button>
          </DialogFooter>
        </template>

        <template v-else-if="dialog === 'export'">
          <DialogHeader>
            <DialogTitle>Exportar evidencia de {{ props.finding.code }}</DialogTitle>
            <DialogDescription>
              Tu navegador genera una imagen JPEG con la imagen anonimizada, sus recuadros, una marca de agua con el código de exportación y una franja con el hallazgo, tu rol y la hora.
              La exportación, el código y el motivo quedan en la auditoría.
            </DialogDescription>
          </DialogHeader>
          <p v-if="props.finding.evidence.clipUrl" class="text-sm text-muted-foreground" data-testid="export-clip-note">
            Este hallazgo tiene un clip. La exportación incluye solo la imagen fija: el clip no se exporta.
          </p>
          <div class="grid gap-1.5">
            <Label for="export-reason">Motivo</Label>
            <Input id="export-reason" v-model="form.exportReason" maxlength="500" :disabled="busy" placeholder="Ejemplo: investigación del incidente INC-0008" />
          </div>
          <p v-if="exportProgress" class="text-sm text-muted-foreground" role="status" aria-live="polite">
            {{ exportProgress }}
          </p>
          <DialogFooter>
            <Button variant="outline" @click="dialog = null">
              Cancelar
            </Button>
            <Button :disabled="form.exportReason.trim().length < 5 || busy" @click="exportEvidence">
              Generar archivo
            </Button>
          </DialogFooter>
        </template>

        <template v-else-if="dialog === 'preserve'">
          <DialogHeader>
            <DialogTitle>Preservar evidencia de {{ props.finding.code }}</DialogTitle>
            <DialogDescription>La evidencia no se elimina a los 60 días. La acción queda en la auditoría.</DialogDescription>
          </DialogHeader>
          <div class="grid gap-1.5">
            <Label for="preserve-reason">Motivo</Label>
            <Select v-model="form.preserveReason">
              <SelectTrigger id="preserve-reason" class="w-full">
                <SelectValue placeholder="Elige un motivo" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="r in PRESERVE_REASONS" :key="r" :value="r">
                  {{ PRESERVE_REASON_LABELS[r] }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" @click="dialog = null">
              Cancelar
            </Button>
            <Button :disabled="!form.preserveReason || busy" @click="preserve">
              Preservar evidencia
            </Button>
          </DialogFooter>
        </template>
      </DialogContent>
    </Dialog>
  </div>
</template>
