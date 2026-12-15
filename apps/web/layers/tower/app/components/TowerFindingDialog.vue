<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import type { FindingDetail } from '../../shared/tower'
import { REVIEW_LABELS, SEVERITY_LABELS, ZONE_KIND_LABELS } from '../../shared/tower'
import { episodeText } from '../../shared/tower-episode'
import { fmtDateTime, fmtLatency } from '../utils/tower-format'

/**
 * Finding in a dialog (image plus key fields) so the list behind it stays in place. It loads the same detail as the
 * page of P2 (`GET /api/tower/findings/:id`) and shows its evidence with `TowerEvidenceViewer`. The decision (confirm,
 * dismiss, escalate, note) is taken here with the same `TowerDecisionBar` as the page; "Ver detalle" opens the full page
 * (trace, export). `updated` tells the page behind to read its list again.
 */
const props = defineProps<{ findingId: string | null, real?: boolean }>()
const emit = defineEmits<{ updated: [detail: FindingDetail] }>()
const open = defineModel<boolean>('open', { default: false })

const { $api } = useNuxtApp()
const detail = ref<FindingDetail | null>(null)
const loading = ref(false)
const failed = ref(false)
/** A late answer of an older finding never replaces the current one. */
let generation = 0

async function load(id: string) {
  const run = ++generation
  loading.value = true
  failed.value = false
  detail.value = null
  try {
    const result = await $api<FindingDetail>(`/api/tower/findings/${id}`)
    if (run === generation) detail.value = result
  }
  catch {
    if (run === generation) failed.value = true
  }
  finally {
    if (run === generation) loading.value = false
  }
}
watch(() => [open.value, props.findingId] as const, ([isOpen, id]) => {
  if (isOpen && id) void load(id)
  else generation++
}, { immediate: true })

function onUpdated(updated: FindingDetail) {
  detail.value = updated
  emit('updated', updated)
}

const reviewTone = (s: FindingDetail['review']['status']) => (s === 'pending' ? 'warning' : s === 'dismissed' ? 'muted' : 'ok')
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="finding-dialog">
      <DialogHeader>
        <DialogTitle class="flex flex-wrap items-center gap-2">
          <TowerEventTypeIcon v-if="detail" :type-id="detail.typeId" />
          {{ detail ? `${detail.code} · ${detail.typeLabel}` : 'Hallazgo' }}
          <TowerRealBadge v-if="detail && props.real" />
          <TowerStatusBadge v-else-if="detail" tone="simulated" label="Datos simulados" />
        </DialogTitle>
        <DialogDescription>Evidencia anonimizada y datos del hallazgo.</DialogDescription>
      </DialogHeader>

      <p v-if="failed" class="py-10 text-center text-sm text-muted-foreground" data-testid="finding-dialog-error">
        El hallazgo no existe o no está en tu alcance.
      </p>
      <Skeleton v-else-if="loading || !detail" class="aspect-video w-full" />
      <template v-else>
        <TowerEvidenceViewer :finding="detail" />
        <dl class="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5 text-sm" data-testid="finding-dialog-fields">
          <dt class="text-muted-foreground">
            Tipo
          </dt>
          <dd>{{ detail.typeLabel }} · {{ SEVERITY_LABELS[detail.severity] }}</dd>
          <dt class="text-muted-foreground">
            Zona
          </dt>
          <dd>{{ detail.pointId }} · {{ detail.zoneName }} · {{ ZONE_KIND_LABELS[detail.zoneKind] }}</dd>
          <dt class="text-muted-foreground">
            Hora
          </dt>
          <dd class="tabular-nums">
            {{ fmtDateTime(detail.capturedAt) }}
          </dd>
          <dt class="text-muted-foreground">
            Duración
          </dt>
          <dd class="tabular-nums">
            {{ episodeText(detail).text }} · publicado en {{ fmtLatency(detail.latencySeconds) }}
          </dd>
          <dt class="text-muted-foreground">
            Estado
          </dt>
          <dd><TowerStatusBadge :tone="reviewTone(detail.review.status)" :label="REVIEW_LABELS[detail.review.status]" /></dd>
        </dl>
        <TowerDecisionBar :finding="detail" @updated="onUpdated" @conflict="props.findingId && load(props.findingId)" />
        <div class="flex justify-end">
          <Button as-child variant="outline" size="sm">
            <NuxtLink :to="`/app/tower/alerts/${detail.id}`" data-testid="finding-dialog-detail-link" @click="open = false">
              Ver detalle
            </NuxtLink>
          </Button>
        </div>
      </template>
    </DialogContent>
  </Dialog>
</template>
