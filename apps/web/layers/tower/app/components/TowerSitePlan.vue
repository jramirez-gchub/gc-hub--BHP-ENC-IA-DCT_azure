<script setup lang="ts">
import { Minus, Plus, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { Severity, ZoneKind } from '../../shared/tower'
import { REVIEW_LABELS, SEVERITY_LABELS, ZONE_KIND_LABELS } from '../../shared/tower'
import type { SpatialBase, SpatialEvent } from '../../shared/tower-spatial'
import { labelAnchor, PLAN_SCALE, planSize, polygonPoints, sectorPath, toPlan } from '../../shared/tower-spatial'
import { fmtTime } from '../utils/tower-format'

export type PlanLayer = 'zones' | 'coverage' | 'events' | 'heatmap'

/**
 * 2D plan of one point in meters (P3-1 to P3-3, P3-6). North is up. The base is the site plan of the `inventory`
 * (roads, berms, benches, stockpiles, structures). Layers: zones, camera coverage, events and heat map. There is no
 * equipment layer: the contract has no vehicle positions. Zoom with the buttons or the wheel, pan with drag or the
 * arrow keys.
 * Every state uses color and shape: critical = diamond, non-critical = circle, pending = filled.
 */
const props = defineProps<{
  plan: SpatialBase
  events: SpatialEvent[]
  layers: Record<PlanLayer, boolean>
  selectedId: string | null
  highlightZoneIds?: string[]
}>()
const emit = defineEmits<{ select: [id: string | null] }>()

const uid = useId()
const extent = computed(() => props.plan.plan.extent)
const size = computed(() => planSize(extent.value))

// ---------------------------------------------------------------- view (pan and zoom)
const view = reactive({ x: 0, y: 0, w: 600, h: 600 })
const MAX_ZOOM = 8
function reset() {
  Object.assign(view, { x: 0, y: 0, w: size.value.width, h: size.value.height })
}
watch(() => props.plan.pointId, reset, { immediate: true })

/** Size of 1 screen-constant unit in plan units. Marks keep their size when the user zooms. */
const k = computed(() => view.w / size.value.width)
const zoomLevel = computed(() => size.value.width / view.w)

function clamp() {
  view.x = Math.min(Math.max(view.x, 0), size.value.width - view.w)
  view.y = Math.min(Math.max(view.y, 0), size.value.height - view.h)
}
function zoomAt(factor: number, cx = view.x + view.w / 2, cy = view.y + view.h / 2) {
  const w = Math.min(size.value.width, Math.max(size.value.width / MAX_ZOOM, view.w / factor))
  const ratio = w / view.w
  view.x = cx - (cx - view.x) * ratio
  view.y = cy - (cy - view.y) * ratio
  view.w = w
  view.h = (w * size.value.height) / size.value.width
  clamp()
}

const svg = ref<SVGSVGElement | null>(null)
function toPlanUnits(clientX: number, clientY: number): [number, number] {
  const rect = svg.value?.getBoundingClientRect()
  if (!rect) return [view.x, view.y]
  return [view.x + ((clientX - rect.left) / rect.width) * view.w, view.y + ((clientY - rect.top) / rect.height) * view.h]
}
/** The wheel zooms only with Ctrl or when the plan has the focus. If not, the page scrolls. */
function onWheel(e: WheelEvent) {
  const focused = svg.value?.contains(document.activeElement) ?? false
  if (!e.ctrlKey && !e.metaKey && !focused) return
  e.preventDefault()
  const [cx, cy] = toPlanUnits(e.clientX, e.clientY)
  zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, cx, cy)
}

// Drag to pan. A short move is a click, so markers stay clickable.
let drag: { id: number, x: number, y: number, moved: boolean } | null = null
const panning = ref(false)
function onPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
}
function onPointerMove(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  const rect = svg.value?.getBoundingClientRect()
  if (!rect) return
  const dx = e.clientX - drag.x
  const dy = e.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 4) return
  if (!drag.moved) {
    drag.moved = true
    panning.value = true
    svg.value?.setPointerCapture(e.pointerId)
  }
  view.x -= (dx / rect.width) * view.w
  view.y -= (dy / rect.height) * view.h
  drag.x = e.clientX
  drag.y = e.clientY
  clamp()
}
function onPointerUp(e: PointerEvent) {
  if (drag?.moved) svg.value?.releasePointerCapture(e.pointerId)
  // The click event comes after pointerup: keep the flag until then.
  setTimeout(() => (panning.value = false))
  drag = null
}
function onKey(e: KeyboardEvent) {
  const step = view.w * 0.1
  const moves: Record<string, () => void> = {
    'ArrowLeft': () => (view.x -= step),
    'ArrowRight': () => (view.x += step),
    'ArrowUp': () => (view.y -= step),
    'ArrowDown': () => (view.y += step),
    '+': () => zoomAt(1.25),
    '-': () => zoomAt(0.8),
    '0': reset,
  }
  const move = moves[e.key]
  if (!move) return
  e.preventDefault()
  move()
  clamp()
}

// ---------------------------------------------------------------- marks
const ZONE_CLASS: Record<ZoneKind, string> = {
  monitoring: 'fill-series-1/15 stroke-series-1',
  restricted: 'fill-status-warning/15 stroke-status-warning',
  exclusion: 'stroke-status-critical',
  operational_limit: 'fill-transparent stroke-muted-foreground',
}
const ZONE_DASH: Record<ZoneKind, string | undefined> = { monitoring: undefined, restricted: '9 5', exclusion: undefined, operational_limit: '2 5' }

const zones = computed(() => props.plan.zones.map(z => ({
  ...z,
  points: polygonPoints(extent.value, z.polygon),
  anchor: labelAnchor(extent.value, z.polygon),
  highlighted: props.highlightZoneIds?.includes(z.id) ?? false,
})))
const sectors = computed(() => props.plan.coverage.map(c => ({
  ...c,
  d: sectorPath(extent.value, { x: c.x, y: c.y }, c),
  label: toPlan(extent.value, c.x + c.rangeM * 0.42 * Math.cos((c.panDeg * Math.PI) / 180), c.y + c.rangeM * 0.42 * Math.sin((c.panDeg * Math.PI) / 180)),
})))
/** Site plan features: neutral tones, polygons filled lightly, polylines as lines. */
const FEATURE_CLASS: Record<string, string> = {
  road: 'stroke-muted-foreground/60',
  berm: 'stroke-muted-foreground/50',
  bench: 'stroke-muted-foreground/40',
  stockpile: 'fill-muted-foreground/15 stroke-muted-foreground/50',
  structure: 'fill-muted-foreground/25 stroke-muted-foreground/60',
  parking: 'fill-muted-foreground/10 stroke-muted-foreground/40',
}
const features = computed(() => props.plan.plan.features.map((f, i) => ({
  key: `${f.kind}-${i}`,
  ...f,
  points: polygonPoints(extent.value, f.points),
  className: FEATURE_CLASS[f.kind] ?? 'stroke-muted-foreground/40',
})))
const heatMax = computed(() => Math.max(1, ...props.plan.heatmap.cells.map(c => c.count)))
const cells = computed(() => props.plan.heatmap.cells.map((c) => {
  const [x, y] = toPlan(extent.value, c.x, c.y + c.size)
  return { x, y, size: c.size * PLAN_SCALE, count: c.count, opacity: 0.1 + 0.6 * (c.count / heatMax.value) }
}))
const origin = computed(() => toPlan(extent.value, props.plan.point.x, props.plan.point.y))
// The selected event is drawn last, over the others.
const markers = computed(() => props.events
  .map(e => ({ ...e, at: toPlan(extent.value, e.x, e.y), selected: e.id === props.selectedId }))
  .sort((a, b) => Number(a.selected) - Number(b.selected)))

const eventLabel = (e: SpatialEvent) => `${e.code}, ${e.typeLabel}, ${SEVERITY_LABELS[e.severity]}, ${REVIEW_LABELS[e.reviewStatus]}, ${fmtTime(e.capturedAt)}, ${e.zoneName}`
// Pending = filled. Reviewed = outline. The shape gives the severity.
const MARKER: Record<Severity, { pending: string, reviewed: string }> = {
  critical: { pending: 'fill-status-critical stroke-background', reviewed: 'fill-card stroke-status-critical' },
  non_critical: { pending: 'fill-status-warning stroke-background', reviewed: 'fill-card stroke-status-warning' },
}
const markerClass = (e: SpatialEvent) => MARKER[e.severity][e.reviewStatus === 'pending' ? 'pending' : 'reviewed']

function select(e: SpatialEvent) {
  if (panning.value) return
  emit('select', e.id === props.selectedId ? null : e.id)
}

const hovered = ref<(SpatialEvent & { at: number[] }) | null>(null)
const tooltipStyle = computed(() => {
  const h = hovered.value
  if (!h) return {}
  return { left: `${((h.at[0]! - view.x) / view.w) * 100}%`, top: `${((h.at[1]! - view.y) / view.h) * 100}%` }
})

// Scale bar: the largest round length that takes at most 25 % of the width.
const scaleBar = computed(() => {
  const meters = [50, 20, 10, 5, 2, 1].find(m => (m * PLAN_SCALE) / view.w <= 0.25) ?? 1
  return { meters, widthPct: ((meters * PLAN_SCALE) / view.w) * 100 }
})
</script>

<template>
  <div class="relative overflow-hidden rounded-md border bg-muted/30">
    <svg
      ref="svg"
      :viewBox="`${view.x} ${view.y} ${view.w} ${view.h}`"
      :style="{ aspectRatio: `${size.width} / ${size.height}` }"
      class="block w-full touch-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      :class="panning ? 'cursor-grabbing' : 'cursor-grab'"
      role="group"
      tabindex="0"
      :aria-label="`Plano de ${props.plan.pointId}: ${props.plan.zones.length} zonas, ${props.plan.coverage.length} cámaras con cobertura y ${props.events.length} eventos. Usa las flechas para mover y las teclas + y − para acercar.`"
      data-testid="site-plan"
      @wheel="onWheel"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @keydown="onKey"
    >
      <defs>
        <pattern :id="`${uid}-grid`" :width="10 * PLAN_SCALE" :height="10 * PLAN_SCALE" patternUnits="userSpaceOnUse">
          <path :d="`M${10 * PLAN_SCALE} 0H0V${10 * PLAN_SCALE}`" fill="none" class="stroke-border" stroke-width="1" />
        </pattern>
        <pattern :id="`${uid}-hatch`" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="8" class="stroke-status-critical" stroke-width="2" opacity="0.5" />
        </pattern>
      </defs>
      <rect :width="size.width" :height="size.height" :fill="`url(#${uid}-grid)`" />

      <g data-layer="plan" aria-hidden="true">
        <template v-for="f in features" :key="f.key">
          <polygon v-if="f.shape === 'polygon'" :points="f.points" :class="f.className" :stroke-width="1.5 * k">
            <title>{{ f.label ?? f.kind }}</title>
          </polygon>
          <polyline v-else :points="f.points" fill="none" :class="f.className" :stroke-width="(f.kind === 'road' ? 6 : 2) * k" stroke-linecap="round">
            <title>{{ f.label ?? f.kind }}</title>
          </polyline>
        </template>
      </g>

      <g v-if="props.layers.heatmap" data-layer="heatmap">
        <rect v-for="(c, i) in cells" :key="i" :x="c.x" :y="c.y" :width="c.size" :height="c.size" class="fill-series-2" :opacity="c.opacity">
          <title>{{ c.count }} hallazgos en {{ props.plan.heatmap.period === '30d' ? '30 días' : props.plan.heatmap.period }}</title>
        </rect>
      </g>

      <g v-if="props.layers.coverage" data-layer="coverage">
        <g v-for="s in sectors" :key="s.cameraId">
          <path :d="s.d" class="fill-foreground/5 stroke-muted-foreground" stroke-dasharray="3 4" :stroke-width="k" />
          <text :x="s.label[0]" :y="s.label[1]" text-anchor="middle" class="fill-muted-foreground" :font-size="11 * k">{{ s.cameraId.split('-').slice(2).join('-') }}</text>
        </g>
      </g>

      <g v-if="props.layers.zones" data-layer="zones">
        <g v-for="z in zones" :key="z.id">
          <polygon
            :points="z.points"
            :class="ZONE_CLASS[z.kind]"
            :fill="z.kind === 'exclusion' ? `url(#${uid}-hatch)` : undefined"
            :stroke-width="(z.highlighted ? 4 : 2) * k"
            :stroke-dasharray="ZONE_DASH[z.kind]"
          >
            <title>{{ z.name }} · {{ ZONE_KIND_LABELS[z.kind] }}</title>
          </polygon>
          <text :x="z.anchor[0] + 2 * k" :y="Math.max(14 * k, z.anchor[1] - 7 * k)" class="fill-foreground font-semibold" :font-size="12 * k" paint-order="stroke" stroke="var(--background)" :stroke-width="3 * k">{{ z.name }}</text>
        </g>
      </g>

      <g>
        <circle :cx="origin[0]" :cy="origin[1]" :r="6 * k" class="fill-foreground" />
        <text :x="origin[0] + 10 * k" :y="origin[1] + 16 * k" class="fill-muted-foreground" :font-size="11 * k">Carro {{ props.plan.pointId }}</text>
      </g>

      <g v-if="props.layers.events" data-layer="events">
        <g
          v-for="m in markers"
          :key="m.id"
          role="button"
          tabindex="0"
          class="cursor-pointer outline-none [&:focus-visible>.ring]:opacity-100"
          :aria-label="eventLabel(m)"
          :aria-pressed="m.selected"
          :data-testid="`plan-event-${m.code}`"
          @click.stop="select(m)"
          @keydown.enter.prevent.stop="select(m)"
          @keydown.space.prevent.stop="select(m)"
          @pointerenter="hovered = m"
          @pointerleave="hovered = null"
          @focus="hovered = m"
          @blur="hovered = null"
        >
          <!-- Hit target of 28 px and focus ring. -->
          <circle :cx="m.at[0]" :cy="m.at[1]" :r="14 * k" fill="transparent" />
          <circle :cx="m.at[0]" :cy="m.at[1]" :r="14 * k" fill="none" class="ring stroke-ring opacity-0" :stroke-width="2 * k" />
          <circle v-if="m.selected" :cx="m.at[0]" :cy="m.at[1]" :r="13 * k" fill="none" class="stroke-foreground" :stroke-width="2 * k" />
          <rect
            v-if="m.severity === 'critical'"
            :x="-6 * k" :y="-6 * k" :width="12 * k" :height="12 * k"
            :transform="`translate(${m.at[0]} ${m.at[1]}) rotate(45)`"
            :class="markerClass(m)" :stroke-width="2.2 * k"
          />
          <circle v-else :cx="m.at[0]" :cy="m.at[1]" :r="6.5 * k" :class="markerClass(m)" :stroke-width="2.2 * k" />
        </g>
      </g>
    </svg>

    <div
      v-if="hovered"
      class="pointer-events-none absolute z-10 w-max max-w-56 -translate-x-1/2 translate-y-4 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm"
      :style="tooltipStyle"
    >
      <p class="font-medium">
        {{ hovered.code }} · {{ hovered.typeLabel }}
      </p>
      <p>{{ fmtTime(hovered.capturedAt) }} · {{ hovered.zoneName }} · {{ REVIEW_LABELS[hovered.reviewStatus] }}</p>
    </div>

    <div class="absolute top-2 right-2 flex gap-1" role="group" aria-label="Controles de vista">
      <Button variant="outline" size="icon-sm" class="bg-background" aria-label="Acercar" :disabled="zoomLevel >= MAX_ZOOM" @click="zoomAt(1.25)">
        <Plus class="size-4" />
      </Button>
      <Button variant="outline" size="icon-sm" class="bg-background" aria-label="Alejar" :disabled="zoomLevel <= 1" @click="zoomAt(0.8)">
        <Minus class="size-4" />
      </Button>
      <Button variant="outline" size="sm" class="bg-background" :disabled="zoomLevel <= 1" @click="reset">
        <RotateCcw class="size-4" /> Restablecer
      </Button>
    </div>

    <div class="pointer-events-none absolute bottom-2 left-2 w-1/2 text-[11px]">
      <div class="h-1.5 border-x-2 border-b-2 border-foreground" :style="{ width: `${scaleBar.widthPct * 2}%` }" />
      <span class="inline-block rounded-sm bg-card/85 px-1 font-medium text-muted-foreground">{{ scaleBar.meters }} m</span>
    </div>
    <div class="pointer-events-none absolute right-3 bottom-2 flex flex-col items-center rounded-sm bg-card/85 px-1 text-[11px] font-medium text-muted-foreground" aria-hidden="true">
      <svg width="16" height="22" viewBox="0 0 16 22"><path d="M8 0L15 20L8 15L1 20Z" class="fill-foreground" /></svg>
      N
    </div>
  </div>
</template>
