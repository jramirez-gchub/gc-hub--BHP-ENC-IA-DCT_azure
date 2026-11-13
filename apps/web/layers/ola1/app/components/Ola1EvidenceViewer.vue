<script setup lang="ts">
import { ChevronLeft, ChevronRight, Expand, Film, ImageIcon, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import type { EvidenceStatus, FindingDetail } from '../../shared/ola1'

/**
 * Anonymized evidence with detection boxes (P2-3). The image arrives anonymized from the edge.
 * There is no control to remove the anonymization (PR-2).
 * The file may still be on the edge (ADR 0020): the viewer asks GET .../evidence/:kind/status, shows "Evidencia en
 * camino…" while the edge sends it, and asks again after `retryAfterSeconds`. The boxes come with the file.
 */
const props = defineProps<{ finding: FindingDetail }>()
const { $api } = useNuxtApp()

type View
  = | { state: 'loading' }
    | { state: 'ready', url: string, boxes: FindingDetail['evidence']['boxes'] }
    | { state: 'pending', reason: string }
    | { state: 'error', reason: string }

/** At most this many polls of one file (about 1 min with Retry-After 2 s). */
const MAX_POLLS = 30
const showBoxes = ref(true)
const mode = ref<'image' | 'clip'>('image')
const expanded = ref(false)
const clipError = ref(false)
const video = ref<HTMLVideoElement | null>(null)
const views = reactive<Record<'image' | 'clip', View>>({ image: { state: 'loading' }, clip: { state: 'loading' } })
/** One counter per kind: a new load or a new finding stops the older poll of that kind. */
const generations = { image: 0, clip: 0 }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function load(kind: 'image' | 'clip') {
  const run = ++generations[kind]
  const id = props.finding.id
  views[kind] = { state: 'loading' }
  for (let poll = 0; poll < MAX_POLLS; poll++) {
    let status: EvidenceStatus | null = null
    let error: EvidenceStatus | null = null
    try {
      status = await $api<EvidenceStatus>(`/api/ola1/findings/${id}/evidence/${kind}/status`)
    }
    catch (e) {
      const data = (e as { data?: unknown }).data
      error = data && typeof data === 'object' && 'state' in data ? data as EvidenceStatus : null
      if (!error) {
        if (run === generations[kind]) views[kind] = { state: 'error', reason: 'No se pudo cargar la evidencia.' }
        return
      }
    }
    if (run !== generations[kind] || id !== props.finding.id) return
    const answer = status ?? error!
    if (answer.state === 'ready' && answer.url) {
      views[kind] = { state: 'ready', url: answer.url, boxes: answer.boxes }
      return
    }
    if (answer.state !== 'pending') {
      views[kind] = { state: 'error', reason: answer.reason ?? 'La evidencia no está disponible.' }
      return
    }
    views[kind] = { state: 'pending', reason: answer.reason ?? 'Evidencia en camino…' }
    await sleep(Math.max(1, answer.retryAfterSeconds ?? 2) * 1000)
    if (run !== generations[kind]) return
  }
  views[kind] = { state: 'error', reason: 'La evidencia no llegó a tiempo. Intenta de nuevo.' }
}

watch(() => props.finding.id, () => {
  generations.clip++
  mode.value = 'image'
  clipError.value = false
  views.clip = { state: 'loading' }
  void load('image')
}, { immediate: true })
watch(mode, (m) => {
  if (m === 'clip' && views.clip.state !== 'ready') void load('clip')
})
onBeforeUnmount(() => {
  generations.image++
  generations.clip++
})

const current = computed(() => views[mode.value])
const imageView = computed(() => views.image)
const boxes = computed(() => (views.image.state === 'ready' ? views.image.boxes : []))
const imageUrl = computed(() => (views.image.state === 'ready' ? views.image.url : ''))
const clipUrl = computed(() => (views.clip.state === 'ready' ? views.clip.url : undefined))

const FRAME = 1 / 15 // 15 fps at the edge
function step(direction: 1 | -1) {
  if (!video.value) return
  video.value.pause()
  video.value.currentTime = Math.max(0, video.value.currentTime + direction * FRAME)
}
/** A person box belongs to the finding (red). A vehicle box is context (dashed, series color). */
const BOX_CLASS: Record<'person' | 'vehicle', string> = { person: 'border-status-critical', vehicle: 'border-dashed border-series-1' }
const BOX_LABEL_CLASS: Record<'person' | 'vehicle', string> = { person: 'bg-status-critical', vehicle: 'bg-series-1' }
const boxStyle = (b: FindingDetail['evidence']['boxes'][number]) => ({
  left: `${b.bbox[0] * 100}%`,
  top: `${b.bbox[1] * 100}%`,
  width: `${b.bbox[2] * 100}%`,
  height: `${b.bbox[3] * 100}%`,
})
</script>

<template>
  <div class="flex flex-col gap-2">
    <div v-if="current.state !== 'ready'" class="flex aspect-video flex-col items-center justify-center gap-2 rounded-[10px] border border-dashed px-4 text-center text-sm text-muted-foreground" role="status" aria-live="polite" data-testid="evidence-state" :data-state="current.state">
      <template v-if="current.state === 'loading' || current.state === 'pending'">
        <span>Evidencia en camino…</span>
        <span class="text-xs">El punto envía {{ mode === 'clip' ? 'el clip' : 'la imagen' }}. Tarda unos segundos.</span>
      </template>
      <template v-else>
        <span>{{ current.reason }}</span>
        <Button size="sm" variant="outline" @click="load(mode)">
          <RotateCcw class="size-4" /> Reintentar
        </Button>
      </template>
    </div>
    <div v-else class="relative overflow-hidden rounded-[10px] border bg-muted">
      <template v-if="mode === 'image'">
        <img :src="imageUrl" :alt="`Evidencia anonimizada de ${props.finding.code}`" class="aspect-video w-full object-cover" data-testid="evidence-image">
        <template v-if="showBoxes">
          <div
            v-for="(b, i) in boxes"
            :key="i"
            class="absolute border-2"
            :class="BOX_CLASS[b.kind]"
            :style="boxStyle(b)"
            :title="b.label"
          >
            <!-- Persons (the subject and the rest of the group) are part of the finding: red, with the label of the finding. A vehicle is context: its own style and label. -->
            <span
              class="absolute rounded-sm px-1 text-[10px] font-medium whitespace-nowrap text-background"
              :class="[b.bbox[0] > 0.75 ? 'right-0' : 'left-0', b.bbox[1] < 0.1 ? 'top-0' : '-top-5', BOX_LABEL_CLASS[b.kind]]"
            >{{ b.label }}</span>
          </div>
        </template>
      </template>
      <template v-else>
        <p v-if="clipError" class="flex aspect-video items-center justify-center text-sm text-muted-foreground">
          No se pudo reproducir el clip.
        </p>
        <video v-else ref="video" :src="clipUrl" controls autoplay muted playsinline class="aspect-video w-full bg-black" @error="clipError = true" />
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
      <span v-if="mode === 'image' && showBoxes && imageView.state === 'ready'" class="inline-flex items-center gap-3 text-xs text-muted-foreground">
        <span class="inline-flex items-center gap-1"><span class="size-2.5 rounded-xs border-2 border-status-critical" /> Hallazgo</span>
        <span class="inline-flex items-center gap-1"><span class="size-2.5 rounded-xs border-2 border-dashed border-series-1" /> Equipo móvil</span>
      </span>
      <span v-if="mode === 'image'" class="inline-flex items-center gap-2 text-sm text-muted-foreground" title="Las zonas sobre la imagen llegan con el editor de P9 (Fase 2).">
        <Switch :model-value="false" disabled /> Zonas
      </span>
      <Button size="sm" variant="ghost" class="ml-auto" :disabled="imageView.state !== 'ready'" @click="expanded = true">
        <Expand class="size-4" /> Ampliar
      </Button>
    </div>

    <Dialog v-model:open="expanded">
      <DialogContent class="sm:max-w-5xl">
        <DialogTitle>{{ props.finding.code }} · {{ props.finding.typeLabel }}</DialogTitle>
        <DialogDescription>Imagen anonimizada en el borde. Tu vista queda en la auditoría.</DialogDescription>
        <div class="relative overflow-hidden rounded-md">
          <img :src="imageUrl" :alt="`Evidencia anonimizada de ${props.finding.code}`" class="w-full">
          <template v-if="showBoxes">
            <div v-for="(b, i) in boxes" :key="i" class="absolute border-2" :class="BOX_CLASS[b.kind]" :style="boxStyle(b)" />
          </template>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
