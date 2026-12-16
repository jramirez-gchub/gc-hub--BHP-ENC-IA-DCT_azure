<script setup lang="ts">
import { Crosshair, RotateCcw, ZoomIn, ZoomOut } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { FindingDetail, FindingPathPoint } from '../../shared/tower'
import type { ZoomState } from '../../shared/tower-evidence-zoom'
import { CLICK_FACTOR, focusOn, panBy, ZOOM_MAX, ZOOM_MIN, ZOOM_RESET, ZOOM_STEP, zoomAt, zoomPercent } from '../../shared/tower-evidence-zoom'

/**
 * Enlarged evidence image with zoom and pan (P2-3). Buttons, click, mouse wheel, drag and keys.
 * The zoom enlarges the anonymized image that the edge sent: it has no control to remove the anonymization (PR-2).
 * The boxes are fractions of the image: they follow the zoom and keep the size of their border and of their label.
 */
const props = defineProps<{
  url: string
  alt: string
  boxes: FindingDetail['evidence']['boxes']
  showBoxes: boolean
  /** The path of the person during the episode (ADR 0034), drawn when `showPath` is on. */
  path?: FindingPathPoint[]
  showPath?: boolean
}>()

const viewport = ref<HTMLElement | null>(null)
const zoom = ref<ZoomState>({ ...ZOOM_RESET })
/** Width over height. The frame of the edge cameras until the image gives its own size. */
const ratio = ref(16 / 9)
/** The whole frame fits in the window: its height is 70 % of the window at most, and its width follows. */
const frameStyle = computed(() => ({ aspectRatio: String(ratio.value), width: `min(100%, calc(70dvh * ${ratio.value}))` }))
const dragging = ref(false)
/** The press of the main button that is down: its last position, its first position and if it is a drag. */
let press: { id: number, x: number, y: number, startX: number, startY: number, moved: boolean } | null = null
/** A press that moves more than this is a drag, not a click. */
const DRAG_START_PX = 4

/** The box of the finding: the first person box, else the first box. */
const target = computed(() => props.boxes.find(b => b.kind === 'person') ?? props.boxes[0] ?? null)
const enlarged = computed(() => zoom.value.scale > ZOOM_MIN)
const atMax = computed(() => zoom.value.scale >= ZOOM_MAX)
const level = computed(() => zoomPercent(zoom.value))
const imageStyle = computed(() => ({
  left: `${zoom.value.x * 100}%`,
  top: `${zoom.value.y * 100}%`,
  width: `${zoom.value.scale * 100}%`,
  height: `${zoom.value.scale * 100}%`,
}))

const targetStyle = computed(() => {
  const [x, y, w, h] = target.value?.bbox ?? [0, 0, 0, 0]
  return { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }
})

function onImageLoad(event: Event) {
  const image = event.target as HTMLImageElement
  if (image.naturalWidth > 0 && image.naturalHeight > 0) ratio.value = image.naturalWidth / image.naturalHeight
}

/** Position of a pointer in the viewport, in fractions. The centre when the viewport has no size. */
function pointOf(event: { clientX: number, clientY: number }): [number, number] {
  const rect = viewport.value?.getBoundingClientRect()
  if (!rect || rect.width <= 0 || rect.height <= 0) return [0.5, 0.5]
  return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]
}

const zoomBy = (factor: number) => { zoom.value = zoomAt(zoom.value, zoom.value.scale * factor) }
const reset = () => { zoom.value = { ...ZOOM_RESET } }
function focusTarget() {
  if (target.value) zoom.value = focusOn(target.value.bbox)
}

function onWheel(event: WheelEvent) {
  // A wheel step of a mouse is about 100: one step is a factor of about 1.2.
  const factor = Math.exp(-Math.max(-300, Math.min(300, event.deltaY)) * 0.0018)
  zoom.value = zoomAt(zoom.value, zoom.value.scale * factor, ...pointOf(event))
}

// One press of the main button is a click or a drag. It is a drag after the pointer moves more than DRAG_START_PX.
// A click zooms at once, on the release: it does not wait for a second click.
function onPointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  press = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false }
  viewport.value?.setPointerCapture(event.pointerId)
}
function onPointerMove(event: PointerEvent) {
  if (!press || press.id !== event.pointerId) return
  if (!press.moved) {
    if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) <= DRAG_START_PX) return
    press.moved = true
    dragging.value = enlarged.value
  }
  const rect = viewport.value?.getBoundingClientRect()
  if (!rect || rect.width <= 0 || rect.height <= 0) return
  zoom.value = panBy(zoom.value, (event.clientX - press.x) / rect.width, (event.clientY - press.y) / rect.height)
  press.x = event.clientX
  press.y = event.clientY
}
function onPointerUp(event: PointerEvent) {
  if (!press || press.id !== event.pointerId) return
  const click = !press.moved
  press = null
  dragging.value = false
  if (click) zoom.value = zoomAt(zoom.value, zoom.value.scale * (event.shiftKey ? 1 / CLICK_FACTOR : CLICK_FACTOR), ...pointOf(event))
}
function onPointerCancel(event: PointerEvent) {
  if (!press || press.id !== event.pointerId) return
  press = null
  dragging.value = false
}

const PAN_KEYS: Record<string, [number, number]> = { ArrowLeft: [0.1, 0], ArrowRight: [-0.1, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }
function onKeydown(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey) return
  const pan = PAN_KEYS[event.key]
  if (pan) zoom.value = panBy(zoom.value, pan[0], pan[1])
  else if (event.key === '+' || event.key === '=') zoomBy(ZOOM_STEP)
  else if (event.key === '-') zoomBy(1 / ZOOM_STEP)
  else if (event.key === '0') reset()
  else return
  event.preventDefault()
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <!-- `touch-none`: a drag on a touch screen moves the image, not the page. -->
    <div
      ref="viewport"
      class="relative mx-auto touch-none overflow-hidden rounded-md bg-muted outline-none select-none focus-visible:ring-2 focus-visible:ring-ring"
      :class="dragging ? 'cursor-grabbing' : atMax ? 'cursor-grab' : 'cursor-zoom-in'"
      :style="frameStyle"
      tabindex="0"
      role="group"
      aria-label="Imagen con zoom. Un clic acerca. Teclas: más y menos cambian el zoom, cero lo restablece, las flechas mueven la imagen."
      data-testid="evidence-zoom"
      :data-scale="zoom.scale.toFixed(2)"
      @wheel.prevent="onWheel"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @keydown="onKeydown"
    >
      <div class="absolute" :style="imageStyle">
        <img :src="props.url" :alt="props.alt" class="size-full" draggable="false" @load="onImageLoad">
        <TowerEvidenceBoxes v-if="props.showBoxes" :boxes="props.boxes" />
        <TowerEvidencePath v-if="props.showPath && props.path" :path="props.path" />
        <!-- Marks the box that "Acercar al hallazgo" shows. It has no size of its own on the screen. -->
        <span v-if="target" class="pointer-events-none absolute" :style="targetStyle" data-testid="evidence-zoom-target" aria-hidden="true" />
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <Button size="icon-sm" variant="outline" aria-label="Alejar" :disabled="!enlarged" @click="zoomBy(1 / ZOOM_STEP)">
        <ZoomOut class="size-4" />
      </Button>
      <span class="w-14 text-center text-sm tabular-nums" role="status" aria-label="Nivel de zoom" data-testid="evidence-zoom-level">{{ level }}</span>
      <Button size="icon-sm" variant="outline" aria-label="Acercar" :disabled="atMax" @click="zoomBy(ZOOM_STEP)">
        <ZoomIn class="size-4" />
      </Button>
      <Button size="sm" variant="outline" :disabled="!enlarged" @click="reset">
        <RotateCcw class="size-4" /> Restablecer
      </Button>
      <Button v-if="target" size="sm" variant="outline" @click="focusTarget">
        <Crosshair class="size-4" /> Acercar al hallazgo
      </Button>
      <span class="ml-auto text-xs text-muted-foreground">Clic: acerca (con Mayús, aleja). Rueda: acerca o aleja. Arrastra para mover.</span>
    </div>
  </div>
</template>
