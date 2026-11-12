<script setup lang="ts">
import { ChevronLeft, ChevronRight, Expand, Film, ImageIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import type { FindingDetail } from '../../shared/ola1'

/**
 * Anonymized evidence with detection boxes (P2-3). The image arrives anonymized from the edge.
 * There is no control to remove the anonymization (PR-2).
 */
const props = defineProps<{ finding: FindingDetail }>()

const showBoxes = ref(true)
const mode = ref<'image' | 'clip'>('image')
const expanded = ref(false)
const clipError = ref(false)
const video = ref<HTMLVideoElement | null>(null)
watch(() => props.finding.id, () => {
  mode.value = 'image'
  clipError.value = false
})

const FRAME = 1 / 15 // 15 fps at the edge
function step(direction: 1 | -1) {
  if (!video.value) return
  video.value.pause()
  video.value.currentTime = Math.max(0, video.value.currentTime + direction * FRAME)
}
const boxStyle = (b: FindingDetail['evidence']['boxes'][number]) => ({
  left: `${b.bbox[0] * 100}%`,
  top: `${b.bbox[1] * 100}%`,
  width: `${b.bbox[2] * 100}%`,
  height: `${b.bbox[3] * 100}%`,
})
</script>

<template>
  <div class="flex flex-col gap-2">
    <div v-if="!props.finding.evidence.complete" class="flex aspect-video items-center justify-center rounded-[10px] border border-dashed text-sm text-muted-foreground">
      Evidencia en camino. El punto envía la imagen cuando vuelve el enlace.
    </div>
    <div v-else class="relative overflow-hidden rounded-[10px] border bg-muted">
      <template v-if="mode === 'image'">
        <img :src="props.finding.evidence.imageUrl" :alt="`Evidencia anonimizada de ${props.finding.code}`" class="aspect-video w-full object-cover" data-testid="evidence-image">
        <template v-if="showBoxes">
          <div
            v-for="(b, i) in props.finding.evidence.boxes"
            :key="i"
            class="absolute border-2"
            :class="b.ok ? 'border-status-ok' : 'border-status-critical'"
            :style="boxStyle(b)"
            :title="b.label"
          >
            <!-- Only the finding boxes have a label. Green labels overlap on crowded frames. -->
            <span
              v-if="!b.ok"
              class="absolute -top-5 rounded-sm bg-status-critical px-1 text-[10px] font-medium whitespace-nowrap text-white"
              :class="b.bbox[0] > 0.75 ? 'right-0' : 'left-0'"
            >{{ b.label }}</span>
          </div>
        </template>
      </template>
      <template v-else>
        <p v-if="clipError" class="flex aspect-video items-center justify-center text-sm text-muted-foreground">
          Clip no disponible en este entorno.
        </p>
        <video v-else ref="video" :src="props.finding.evidence.clipUrl ?? undefined" controls autoplay muted playsinline class="aspect-video w-full bg-black" @error="clipError = true" />
      </template>
      <span class="absolute bottom-2 left-2 rounded-sm bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
        {{ props.finding.pointId }} · {{ props.finding.cameraId.split('-').slice(2).join('-') }} · anonimizada en el borde
      </span>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <Button size="sm" :variant="mode === 'image' ? 'secondary' : 'outline'" @click="mode = 'image'">
        <ImageIcon class="size-4" /> Imagen
      </Button>
      <Button size="sm" :variant="mode === 'clip' ? 'secondary' : 'outline'" :disabled="!props.finding.evidence.clipUrl" @click="mode = 'clip'">
        <Film class="size-4" /> Clip ±10 s
      </Button>
      <Button v-if="mode === 'clip'" size="icon-sm" variant="ghost" aria-label="Cuadro anterior" @click="step(-1)">
        <ChevronLeft class="size-4" />
      </Button>
      <Button v-if="mode === 'clip'" size="icon-sm" variant="ghost" aria-label="Cuadro siguiente" @click="step(1)">
        <ChevronRight class="size-4" />
      </Button>
      <label v-if="mode === 'image'" class="ml-1 inline-flex items-center gap-2 text-sm">
        <Switch v-model="showBoxes" /> Cajas
      </label>
      <span v-if="mode === 'image' && showBoxes && props.finding.evidence.complete" class="inline-flex items-center gap-3 text-xs text-muted-foreground">
        <span class="inline-flex items-center gap-1"><span class="size-2.5 rounded-xs border-2 border-status-critical" /> Hallazgo</span>
        <span class="inline-flex items-center gap-1"><span class="size-2.5 rounded-xs border-2 border-status-ok" /> Persona con EPP</span>
      </span>
      <span v-if="mode === 'image'" class="inline-flex items-center gap-2 text-sm text-muted-foreground" title="Las zonas sobre la imagen llegan con el editor de P9 (Fase 2).">
        <Switch :model-value="false" disabled /> Zonas
      </span>
      <Button size="sm" variant="ghost" class="ml-auto" @click="expanded = true">
        <Expand class="size-4" /> Ampliar
      </Button>
    </div>

    <Dialog v-model:open="expanded">
      <DialogContent class="sm:max-w-5xl">
        <DialogTitle>{{ props.finding.code }} · {{ props.finding.typeLabel }}</DialogTitle>
        <DialogDescription>Imagen anonimizada en el borde. Tu vista queda en la auditoría.</DialogDescription>
        <div class="relative overflow-hidden rounded-md">
          <img :src="props.finding.evidence.imageUrl" :alt="`Evidencia anonimizada de ${props.finding.code}`" class="w-full">
          <template v-if="showBoxes">
            <div v-for="(b, i) in props.finding.evidence.boxes" :key="i" class="absolute border-2" :class="b.ok ? 'border-status-ok' : 'border-status-critical'" :style="boxStyle(b)" />
          </template>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
