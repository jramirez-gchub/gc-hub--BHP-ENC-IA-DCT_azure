<script setup lang="ts">
import { ChevronLeft, ChevronRight, Clock, Expand, FileX2, Film, ImageIcon, RotateCcw, Unplug } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import type { EvidenceStatus, FindingDetail } from '../../shared/tower'
import type { EvidenceProblem } from '../../shared/tower-evidence'
import { evidenceProblem } from '../../shared/tower-evidence'

/**
 * Anonymized evidence with detection boxes (P2-3). The image arrives anonymized from the edge.
 * There is no control to remove the anonymization (PR-2).
 * The file may still be on the edge (ADR 0020): the viewer asks GET .../evidence/:kind/status, shows "Evidencia en
 * camino…" while the edge sends it (202), and asks again after `retryAfterSeconds`. 404, 410, 409, 429 and 503 have
 * their own texts (`evidenceProblem`). The boxes come with the file.
 * "Ampliar" opens the image in a dialog with zoom and pan (`TowerEvidenceZoom`).
 * Zones are not drawn on the image: they are polygons of the plan in meters, and no message gives their position in
 * the frame of a camera.
 */
const props = defineProps<{ finding: FindingDetail }>()
const { $api } = useNuxtApp()

type View
  = | { state: 'loading' }
    | { state: 'ready', url: string, boxes: FindingDetail['evidence']['boxes'] }
    | { state: 'pending' }
    | { state: 'problem', problem: EvidenceProblem }

/** At most this many polls of one file (about 1 min with Retry-After 2 s). */
const MAX_POLLS = 30
const showBoxes = ref(true)
/** The path of the person during the episode (ADR 0034). Off by default: the boxes are the first thing to see. */
const showPath = ref(false)
const path = computed(() => props.finding.path ?? [])
const mode = ref<'image' | 'clip'>('image')
const expanded = ref(false)
const clipError = ref(false)
/** False until the <img> has decoded: the skeleton stays in its place, so the layout does not move. */
const imageLoaded = ref(false)
/**
 * Width / height of the photo once decoded. The frame takes it, so the whole photo shows and the boxes (normalized
 * on the full photo) land on the people: a 16:9 frame with `object-cover` cut a 180 degree panorama (3.4:1) to its
 * middle half and moved every box.
 */
const imageAspect = ref<number | null>(null)
function onImageLoad(event: Event) {
  const img = event.target as HTMLImageElement
  imageAspect.value = img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : null
  imageLoaded.value = true
}
const imageBroken = ref(false)
const video = ref<HTMLVideoElement | null>(null)
const views = reactive<Record<'image' | 'clip', View>>({ image: { state: 'loading' }, clip: { state: 'loading' } })
/** One counter per kind: a new load or a new finding stops the older poll of that kind. */
const generations = { image: 0, clip: 0 }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const statusOf = (e: unknown) => {
  const code = (e as { statusCode?: unknown } | null)?.statusCode
  return typeof code === 'number' ? code : null
}

async function load(kind: 'image' | 'clip') {
  const run = ++generations[kind]
  const id = props.finding.id
  views[kind] = { state: 'loading' }
  if (kind === 'image') {
    imageLoaded.value = false
    imageBroken.value = false
  }
  for (let poll = 0; poll < MAX_POLLS; poll++) {
    let answer: EvidenceStatus
    try {
      answer = await $api<EvidenceStatus>(`/api/tower/findings/${id}/evidence/${kind}/status`)
    }
    catch (e) {
      if (run !== generations[kind] || id !== props.finding.id) return
      const data = (e as { data?: unknown }).data
      const field = (name: 'reason' | 'code'): string | null => data && typeof data === 'object' && name in data && typeof (data as Record<string, unknown>)[name] === 'string' ? (data as Record<string, string>)[name]! : null
      views[kind] = { state: 'problem', problem: evidenceProblem(statusOf(e), field('reason'), field('code')) }
      return
    }
    if (run !== generations[kind] || id !== props.finding.id) return
    if (answer.state === 'ready' && answer.url) {
      views[kind] = { state: 'ready', url: answer.url, boxes: answer.boxes }
      return
    }
    views[kind] = { state: 'pending' }
    await sleep(Math.max(1, answer.retryAfterSeconds ?? 2) * 1000)
    if (run !== generations[kind]) return
  }
  views[kind] = { state: 'problem', problem: evidenceProblem(202) }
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
const problem = computed(() => (current.value.state === 'problem' ? current.value.problem : null))
const PROBLEM_ICON = { not_found: FileX2, gone: FileX2, unavailable: Unplug, edge_offline: Unplug, rate_limited: Clock, timeout: Clock, error: RotateCcw } as const

const FRAME = 1 / 15 // 15 fps at the edge
function step(direction: 1 | -1) {
  if (!video.value) return
  video.value.pause()
  video.value.currentTime = Math.max(0, video.value.currentTime + direction * FRAME)
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <!-- Skeleton with the 16:9 frame of the edge cameras: the final image takes the same place. -->
    <div v-if="current.state === 'loading' || current.state === 'pending'" class="relative aspect-video overflow-hidden rounded-[10px] border" role="status" aria-live="polite" data-testid="evidence-state" :data-state="current.state">
      <Skeleton class="absolute inset-0 rounded-none" />
      <div class="relative flex h-full flex-col items-center justify-center gap-1 px-4 text-center text-sm text-muted-foreground">
        <template v-if="current.state === 'pending'">
          <span class="font-medium text-foreground">Evidencia en camino…</span>
          <span class="text-xs">El punto envía {{ mode === 'clip' ? 'el clip' : 'la imagen' }}. Tarda unos segundos.</span>
        </template>
        <span v-else class="sr-only">Cargando evidencia…</span>
      </div>
    </div>

    <div v-else-if="problem" class="flex aspect-video flex-col items-center justify-center gap-2 rounded-[10px] border border-dashed px-4 text-center text-sm" role="status" aria-live="polite" data-testid="evidence-state" data-state="problem" :data-problem="problem.kind">
      <component :is="PROBLEM_ICON[problem.kind]" class="size-6 text-muted-foreground" aria-hidden="true" />
      <span class="font-medium">{{ problem.title }}</span>
      <span class="max-w-md text-xs text-muted-foreground">{{ problem.detail }}</span>
      <Button v-if="problem.retry" size="sm" variant="outline" @click="load(mode)">
        <RotateCcw class="size-4" /> Reintentar
      </Button>
    </div>

    <div
      v-else
      class="relative overflow-hidden rounded-[10px] border bg-muted"
      :class="{ 'aspect-video': mode !== 'image' || imageAspect === null }"
      :style="mode === 'image' && imageAspect !== null ? { aspectRatio: String(imageAspect) } : undefined"
    >
      <template v-if="mode === 'image'">
        <Skeleton v-if="!imageLoaded && !imageBroken" class="absolute inset-0 rounded-none" />
        <p v-if="imageBroken" class="flex h-full items-center justify-center text-sm text-muted-foreground">
          No se pudo mostrar la imagen.
        </p>
        <img
          v-else
          :src="imageUrl"
          :alt="`Evidencia anonimizada de ${props.finding.code}`"
          class="size-full object-cover"
          data-testid="evidence-image"
          @load="onImageLoad"
          @error="imageBroken = true"
        >
        <TowerEvidenceBoxes v-if="showBoxes && imageLoaded" :boxes="boxes" />
        <TowerEvidencePath v-if="showPath && imageLoaded" :path="path" />
      </template>
      <template v-else>
        <p v-if="clipError" class="flex h-full items-center justify-center text-sm text-muted-foreground">
          No se pudo reproducir el clip.
        </p>
        <video v-else ref="video" :src="clipUrl" controls autoplay muted playsinline class="size-full bg-black" @error="clipError = true" />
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
        <Switch v-model="showBoxes" /> Recuadros
      </label>
      <label v-if="mode === 'image' && path.length > 0" class="inline-flex items-center gap-2 text-sm" data-testid="evidence-path-toggle">
        <Switch v-model="showPath" /> Recorrido
      </label>
      <span v-if="mode === 'image' && showPath && path.length > 0 && imageView.state === 'ready'" class="inline-flex items-center gap-3 text-xs text-muted-foreground">
        <span class="inline-flex items-center gap-1"><span class="size-2.5 rounded-full bg-status-ok" /> Inicio</span>
        <span class="inline-flex items-center gap-1"><span class="size-2.5 rounded-full bg-status-critical" /> Fin</span>
      </span>
      <span v-if="mode === 'image' && showBoxes && imageView.state === 'ready'" class="inline-flex items-center gap-3 text-xs text-muted-foreground">
        <span class="inline-flex items-center gap-1"><span class="size-2.5 rounded-xs border-2 border-status-critical" /> Hallazgo</span>
        <span class="inline-flex items-center gap-1"><span class="size-2.5 rounded-xs border-2 border-dashed border-series-1" /> Equipo móvil</span>
      </span>
      <Button size="sm" variant="ghost" class="ml-auto" :disabled="imageView.state !== 'ready' || imageBroken" @click="expanded = true">
        <Expand class="size-4" /> Ampliar
      </Button>
    </div>

    <Dialog v-model:open="expanded">
      <DialogContent class="sm:max-w-5xl">
        <DialogTitle>{{ props.finding.code }} · {{ props.finding.typeLabel }}</DialogTitle>
        <DialogDescription>Imagen anonimizada en el borde. Tu vista queda en la auditoría.</DialogDescription>
        <TowerEvidenceZoom :url="imageUrl" :alt="`Evidencia anonimizada de ${props.finding.code}`" :boxes="boxes" :show-boxes="showBoxes" :path="path" :show-path="showPath" />
      </DialogContent>
    </Dialog>
  </div>
</template>
