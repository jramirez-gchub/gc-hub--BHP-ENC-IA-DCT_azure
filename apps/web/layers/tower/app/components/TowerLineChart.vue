<script setup lang="ts">
import { fmtTime } from '../utils/tower-format'

/**
 * Line chart in SVG (P5-4). A null value is a gap without data: the line breaks and is not
 * interpolated (04_contrato_api.md §4.6). Optional limit line. A table gives the same data.
 */
const props = defineProps<{
  title: string
  unit: string
  points: { at: string, value: number | null }[]
  limit?: { value: number, label: string }
  min?: number
  max?: number
}>()

const W = 420
const H = 130
const PAD = { top: 12, bottom: 20, left: 36, right: 6 }
const values = computed(() => props.points.map(p => p.value).filter((v): v is number => v !== null))
const lo = computed(() => props.min ?? Math.min(...values.value, props.limit?.value ?? Infinity))
const hi = computed(() => props.max ?? Math.max(...values.value, props.limit?.value ?? -Infinity))
const x = (i: number) => PAD.left + (i / Math.max(1, props.points.length - 1)) * (W - PAD.left - PAD.right)
const y = (v: number) => PAD.top + (1 - (v - lo.value) / (hi.value - lo.value || 1)) * (H - PAD.top - PAD.bottom)

const paths = computed(() => {
  const result: string[] = []
  let d = ''
  props.points.forEach((p, i) => {
    if (p.value === null) {
      if (d) result.push(d)
      d = ''
      return
    }
    d += `${d ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`
  })
  if (d) result.push(d)
  return result
})
const gaps = computed(() => {
  const result: { from: number, to: number }[] = []
  let start = -1
  props.points.forEach((p, i) => {
    if (p.value === null && start < 0) start = i
    if (p.value !== null && start >= 0) {
      result.push({ from: start, to: i - 1 })
      start = -1
    }
  })
  if (start >= 0) result.push({ from: start, to: props.points.length - 1 })
  return result
})
const labels = computed(() => {
  const n = props.points.length
  return n ? [0, Math.floor(n / 2), n - 1].map(i => ({ i, text: fmtTime(props.points[i]?.at) })) : []
})
const hovered = ref<number | null>(null)
const last = computed(() => [...props.points].reverse().find(p => p.value !== null))

function onMove(event: MouseEvent) {
  const svg = event.currentTarget as SVGSVGElement
  const rect = svg.getBoundingClientRect()
  const rel = ((event.clientX - rect.left) / rect.width) * W
  const i = Math.round(((rel - PAD.left) / (W - PAD.left - PAD.right)) * (props.points.length - 1))
  hovered.value = Math.min(props.points.length - 1, Math.max(0, i))
}
</script>

<template>
  <figure class="flex flex-col gap-1">
    <figcaption class="flex items-baseline justify-between text-sm">
      <span class="font-medium">{{ props.title }}</span>
      <span class="text-xs text-muted-foreground tabular-nums">
        <template v-if="hovered !== null && props.points[hovered]">
          {{ fmtTime(props.points[hovered]!.at) }} · {{ props.points[hovered]!.value === null ? 'sin datos' : `${props.points[hovered]!.value} ${props.unit}` }}
        </template>
        <template v-else-if="last">Actual: {{ last.value }} {{ props.unit }}</template>
      </span>
    </figcaption>
    <svg :viewBox="`0 0 ${W} ${H}`" class="h-32 w-full" role="img" :aria-label="props.title" @mousemove="onMove" @mouseleave="hovered = null">
      <rect v-for="(g, i) in gaps" :key="`g${i}`" :x="x(g.from)" :y="PAD.top" :width="Math.max(2, x(g.to) - x(g.from))" :height="H - PAD.top - PAD.bottom" class="fill-status-critical/10" />
      <text :x="PAD.left - 4" :y="y(hi) + 3" text-anchor="end" class="fill-muted-foreground text-[11px] tabular-nums">{{ Math.round(hi) }}</text>
      <text :x="PAD.left - 4" :y="y(lo) + 3" text-anchor="end" class="fill-muted-foreground text-[11px] tabular-nums">{{ Math.round(lo) }}</text>
      <line :x1="PAD.left" :x2="W - PAD.right" :y1="y(lo)" :y2="y(lo)" class="stroke-border" stroke-width="0.6" />
      <g v-if="props.limit">
        <line :x1="PAD.left" :x2="W - PAD.right" :y1="y(props.limit.value)" :y2="y(props.limit.value)" class="stroke-status-warning" stroke-dasharray="4 3" stroke-width="1" />
        <text :x="W - PAD.right" :y="y(props.limit.value) - 3" text-anchor="end" class="fill-status-warning text-[11px]">{{ props.limit.label }}</text>
      </g>
      <path v-for="(d, i) in paths" :key="i" :d="d" fill="none" class="stroke-series-1" stroke-width="1.5" stroke-linejoin="round" />
      <line v-if="hovered !== null" :x1="x(hovered)" :x2="x(hovered)" :y1="PAD.top" :y2="H - PAD.bottom" class="stroke-muted-foreground" stroke-width="0.6" />
      <text v-for="l in labels" :key="l.i" :x="x(l.i)" :y="H - 4" :text-anchor="l.i === 0 ? 'start' : l.i === props.points.length - 1 ? 'end' : 'middle'" class="fill-muted-foreground text-[11px] tabular-nums">{{ l.text }}</text>
    </svg>
    <table class="sr-only">
      <caption>{{ props.title }}</caption>
      <tbody>
        <tr v-for="(p, i) in props.points.filter((_, k) => k % 12 === 0)" :key="i">
          <td>{{ fmtTime(p.at) }}</td><td>{{ p.value ?? 'sin datos' }}</td>
        </tr>
      </tbody>
    </table>
  </figure>
</template>
