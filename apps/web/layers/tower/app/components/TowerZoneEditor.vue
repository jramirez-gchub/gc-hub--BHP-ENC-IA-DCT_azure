<script setup lang="ts">
import type { ZoneKind } from '../../shared/tower'
import type { Zone } from '../../shared/tower-config'
import { MAX_VERTICES, MIN_VERTICES } from '../../shared/tower-config'
import type { PlanExtent, SpatialCoverage } from '../../shared/tower-spatial'
import { fromPlan, labelAnchor, PLAN_SCALE, planSize, polygonPoints, sectorPath, toPlan } from '../../shared/tower-spatial'

/**
 * Polygon editor of P9 (P9-2). It draws on the plan of the point, in meters.
 * - Edit: drag a vertex. Click a midpoint to insert a vertex. Arrows move 1 m (0.1 m with Shift). Delete removes it.
 * - Draw: click adds a vertex. Double click, Enter or a click on the first vertex closes the zone. Esc cancels.
 */
const props = defineProps<{
  zones: Zone[]
  published: Zone[]
  selectedId: string | null
  drawing: boolean
  coverage?: SpatialCoverage[]
  pointId: string
  readonly?: boolean
}>()
const emit = defineEmits<{
  'select': [id: string]
  'update': [id: string, polygon: [number, number][]]
  'create': [polygon: [number, number][]]
  'cancel-draw': []
}>()

const uid = useId()
const extent: PlanExtent = { xMin: -50, xMax: 50, yMin: -50, yMax: 50 }
const size = planSize(extent)
const svg = ref<SVGSVGElement | null>(null)

const ZONE_CLASS: Record<ZoneKind, string> = {
  monitoring: 'fill-series-1/15 stroke-series-1',
  restricted: 'fill-status-warning/15 stroke-status-warning',
  exclusion: 'stroke-status-critical',
  operational_limit: 'fill-transparent stroke-muted-foreground',
}
const ZONE_DASH: Record<ZoneKind, string | undefined> = { monitoring: undefined, restricted: '9 5', exclusion: undefined, operational_limit: '2 5' }

const selected = computed(() => props.zones.find(z => z.id === props.selectedId) ?? null)
const reference = computed(() => props.published.find(z => z.id === props.selectedId) ?? null)
const others = computed(() => props.zones.filter(z => z.id !== props.selectedId))
const vertices = computed(() => (selected.value?.polygon ?? []).map(([x, y]) => toPlan(extent, x, y)))
const midpoints = computed(() => vertices.value.map((v, i) => {
  const next = vertices.value[(i + 1) % vertices.value.length]!
  return [(v[0] + next[0]) / 2, (v[1] + next[1]) / 2] as [number, number]
}))
const sectors = computed(() => (props.coverage ?? []).map(c => ({ id: c.cameraId, d: sectorPath(extent, { x: 0, y: 0 }, c) })))
const canAdd = computed(() => (selected.value?.polygon.length ?? 0) < MAX_VERTICES)
const canRemove = computed(() => (selected.value?.polygon.length ?? 0) > MIN_VERTICES)

function meters(e: { clientX: number, clientY: number }): [number, number] {
  const rect = svg.value?.getBoundingClientRect()
  if (!rect) return [0, 0]
  return fromPlan(extent, ((e.clientX - rect.left) / rect.width) * size.width, ((e.clientY - rect.top) / rect.height) * size.height)
}

// ---------------------------------------------------------------- edit vertices
const active = ref<number | null>(null)
let dragging: number | null = null
function setVertex(index: number, point: [number, number]) {
  if (!selected.value) return
  emit('update', selected.value.id, selected.value.polygon.map((p, i) => (i === index ? point : p)))
}
function onVertexDown(e: PointerEvent, index: number) {
  if (props.readonly || props.drawing) return
  dragging = index
  active.value = index
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
}
function onVertexMove(e: PointerEvent) {
  if (dragging !== null) setVertex(dragging, meters(e))
}
function onVertexUp(e: PointerEvent) {
  if (dragging !== null) (e.currentTarget as Element).releasePointerCapture(e.pointerId)
  dragging = null
}
function onVertexKey(e: KeyboardEvent, index: number) {
  if (props.readonly || !selected.value) return
  const step = e.shiftKey ? 0.1 : 1
  const point = selected.value.polygon[index]!
  const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }
  const move = moves[e.key]
  if (move) {
    e.preventDefault()
    const round = (n: number) => Math.round(n * 10) / 10
    setVertex(index, [round(Math.min(extent.xMax, Math.max(extent.xMin, point[0] + move[0]))), round(Math.min(extent.yMax, Math.max(extent.yMin, point[1] + move[1])))])
  }
  else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    removeVertex(index)
  }
}
function removeVertex(index: number) {
  if (!selected.value || !canRemove.value) return
  emit('update', selected.value.id, selected.value.polygon.filter((_, i) => i !== index))
  active.value = null
}
function insertVertex(index: number) {
  if (props.readonly || !selected.value || !canAdd.value) return
  const [px, py] = midpoints.value[index]!
  const polygon = [...selected.value.polygon]
  polygon.splice(index + 1, 0, fromPlan(extent, px, py))
  emit('update', selected.value.id, polygon)
  active.value = index + 1
}
defineExpose({ removeActive: () => active.value !== null && removeVertex(active.value), active })

// ---------------------------------------------------------------- draw a new polygon
const draft = ref<[number, number][]>([])
const cursor = ref<[number, number] | null>(null)
watch(() => props.drawing, () => {
  draft.value = []
  cursor.value = null
})
function finish() {
  if (draft.value.length >= MIN_VERTICES) emit('create', draft.value)
  else emit('cancel-draw')
  draft.value = []
}
function onCanvasClick(e: MouseEvent) {
  if (!props.drawing) return
  // The second click of a double click does not add a vertex.
  if (e.detail > 1) return
  if (draft.value.length < MAX_VERTICES) draft.value = [...draft.value, meters(e)]
}
function onCanvasKey(e: KeyboardEvent) {
  if (!props.drawing) return
  if (e.key === 'Enter') finish()
  if (e.key === 'Escape') {
    draft.value = []
    emit('cancel-draw')
  }
}
const draftPoints = computed(() => draft.value.map(([x, y]) => toPlan(extent, x, y)))
const rubber = computed(() => [...draftPoints.value, ...(cursor.value ? [toPlan(extent, cursor.value[0], cursor.value[1])] : [])].map(p => p.join(',')).join(' '))
const fmt = (n: number) => n.toLocaleString('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
</script>

<template>
  <div class="relative overflow-hidden rounded-md border bg-muted/30">
    <svg
      ref="svg"
      :viewBox="`0 0 ${size.width} ${size.height}`"
      class="block aspect-square w-full touch-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      :class="props.drawing ? 'cursor-crosshair' : ''"
      role="group"
      :tabindex="props.drawing ? 0 : -1"
      :aria-label="props.drawing ? `Dibujo de una zona nueva en ${props.pointId}: ${draft.length} vértices. Enter cierra la zona. Escape cancela.` : `Editor de zonas de ${props.pointId}: ${props.zones.length} zonas.`"
      data-testid="zone-editor"
      @click="onCanvasClick"
      @dblclick="props.drawing && finish()"
      @keydown="onCanvasKey"
      @pointermove="props.drawing && (cursor = meters($event))"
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
      <path v-for="s in sectors" :key="s.id" :d="s.d" class="fill-foreground/5 stroke-muted-foreground" stroke-dasharray="3 4" />

      <g v-for="z in others" :key="z.id" :class="!props.drawing && 'cursor-pointer'" opacity="0.5" @click="!props.drawing && emit('select', z.id)">
        <polygon :points="polygonPoints(extent, z.polygon)" :class="ZONE_CLASS[z.kind]" :fill="z.kind === 'exclusion' ? `url(#${uid}-hatch)` : undefined" stroke-width="2" :stroke-dasharray="ZONE_DASH[z.kind]" />
        <text :x="labelAnchor(extent, z.polygon)[0] + 2" :y="Math.max(14, labelAnchor(extent, z.polygon)[1] - 7)" class="fill-muted-foreground text-[11px]">{{ z.name }}</text>
      </g>

      <template v-if="selected">
        <polygon v-if="reference" :points="polygonPoints(extent, reference.polygon)" fill="none" class="stroke-muted-foreground" stroke-width="1.5" stroke-dasharray="4 4" />
        <polygon :points="polygonPoints(extent, selected.polygon)" :class="ZONE_CLASS[selected.kind]" :fill="selected.kind === 'exclusion' ? `url(#${uid}-hatch)` : undefined" stroke-width="3" :stroke-dasharray="ZONE_DASH[selected.kind]" />
        <text :x="labelAnchor(extent, selected.polygon)[0] + 2" :y="Math.max(14, labelAnchor(extent, selected.polygon)[1] - 9)" class="fill-foreground text-[12px] font-semibold" paint-order="stroke" stroke="var(--background)" stroke-width="3">{{ selected.name }}</text>

        <template v-if="!props.readonly && !props.drawing">
          <g
            v-for="(m, i) in midpoints"
            v-show="canAdd"
            :key="`m${i}`"
            role="button"
            tabindex="0"
            class="cursor-copy outline-none [&:focus-visible>circle.mark]:stroke-ring"
            :aria-label="`Insertar un vértice después del vértice ${i + 1}`"
            :data-testid="`midpoint-${i}`"
            @click.stop="insertVertex(i)"
            @keydown.enter.prevent="insertVertex(i)"
          >
            <circle :cx="m[0]" :cy="m[1]" r="12" fill="transparent" />
            <circle class="mark fill-card stroke-foreground" :cx="m[0]" :cy="m[1]" r="5" stroke-width="1.5" />
          </g>
          <g
            v-for="(v, i) in vertices"
            :key="`v${i}`"
            role="button"
            tabindex="0"
            class="cursor-move outline-none [&:focus-visible>rect.mark]:stroke-ring"
            :aria-label="`Vértice ${i + 1} de ${vertices.length}: x ${fmt(selected.polygon[i]![0])} m, y ${fmt(selected.polygon[i]![1])} m. Flechas para mover. Suprimir para eliminar.`"
            :data-testid="`vertex-${i}`"
            @pointerdown.stop="onVertexDown($event, i)"
            @pointermove="onVertexMove"
            @pointerup="onVertexUp"
            @pointercancel="onVertexUp"
            @click.stop="active = i"
            @focus="active = i"
            @keydown="onVertexKey($event, i)"
          >
            <!-- Hit target of 28 px around a 14 px mark. -->
            <rect :x="v[0] - 14" :y="v[1] - 14" width="28" height="28" fill="transparent" />
            <rect class="mark" :class="active === i ? 'fill-series-1 stroke-foreground' : 'fill-foreground stroke-background'" :x="v[0] - 7" :y="v[1] - 7" width="14" height="14" rx="3" stroke-width="2" />
          </g>
        </template>
      </template>

      <g v-if="props.drawing">
        <polyline :points="rubber" fill="none" class="stroke-series-1" stroke-width="2.5" stroke-dasharray="6 4" />
        <g v-for="(p, i) in draftPoints" :key="i">
          <circle v-if="i === 0 && draft.length >= MIN_VERTICES" :cx="p[0]" :cy="p[1]" r="12" class="cursor-pointer fill-series-1/30 stroke-series-1" data-testid="draw-close" @click.stop="finish" />
          <rect :x="p[0] - 5" :y="p[1] - 5" width="10" height="10" rx="2" class="fill-series-1 stroke-background" stroke-width="1.5" pointer-events="none" />
        </g>
      </g>

      <circle :cx="size.width / 2" :cy="size.height / 2" r="6" class="fill-foreground" pointer-events="none" />
      <text :x="size.width / 2 + 10" :y="size.height / 2 + 16" class="fill-muted-foreground text-[11px]" pointer-events="none">Carro {{ props.pointId }}</text>
    </svg>

    <p v-if="props.drawing" class="absolute top-2 left-2 rounded-md border bg-background px-2 py-1 text-xs" role="status">
      Zona nueva: {{ draft.length }} {{ draft.length === 1 ? 'vértice' : 'vértices' }}. Clic agrega un vértice. Doble clic o Enter cierra. Esc cancela.
    </p>
    <p v-else-if="selected && active !== null && selected.polygon[active]" class="absolute top-2 left-2 rounded-md border bg-background px-2 py-1 text-xs tabular-nums" data-testid="vertex-readout">
      Vértice {{ active + 1 }}: x {{ fmt(selected.polygon[active]![0]) }} m · y {{ fmt(selected.polygon[active]![1]) }} m
    </p>
    <div class="pointer-events-none absolute inset-x-2 bottom-2 text-[11px]">
      <div class="h-1.5 w-1/5 border-x-2 border-b-2 border-foreground" />
      <span class="inline-block rounded-sm bg-card/85 px-1 font-medium text-muted-foreground">20 m</span>
    </div>
  </div>
</template>
