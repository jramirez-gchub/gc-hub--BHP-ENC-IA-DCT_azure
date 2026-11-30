<script setup lang="ts">
import { fmtPct } from '../utils/tower-format'

/**
 * Line chart with up to 2 series and a reference line (P6-4). Each series has its own color and
 * its own mark shape. A null value is a gap. A table gives the same data to screen readers.
 */
const props = defineProps<{
  title: string
  labels: string[]
  series: { key: string, label: string, values: (number | null)[], shape: 'circle' | 'square', tone: 1 | 2 }[]
  reference?: { value: number, label: string }
}>()

const W = 560
const H = 220
const PAD = { top: 16, bottom: 30, left: 44, right: 12 }
const all = computed(() => props.series.flatMap(s => s.values).filter((v): v is number => v !== null))
const lo = computed(() => Math.floor(Math.min(...all.value, props.reference?.value ?? Infinity) - 1))
const hi = computed(() => Math.ceil(Math.max(...all.value, props.reference?.value ?? -Infinity) + 1))
const x = (i: number) => (props.labels.length < 2 ? (PAD.left + W - PAD.right) / 2 : PAD.left + 12 + (i / (props.labels.length - 1)) * (W - PAD.left - PAD.right - 24))
const y = (v: number) => PAD.top + (1 - (v - lo.value) / (hi.value - lo.value || 1)) * (H - PAD.top - PAD.bottom)
const ticks = computed(() => [lo.value, (lo.value + hi.value) / 2, hi.value])

function paths(values: (number | null)[]): string[] {
  const result: string[] = []
  let d = ''
  values.forEach((v, i) => {
    if (v === null) {
      if (d) result.push(d)
      d = ''
      return
    }
    d += `${d ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`
  })
  if (d) result.push(d)
  return result
}
const STROKE = { 1: 'stroke-series-1', 2: 'stroke-series-2' } as const
const FILL = { 1: 'fill-series-1', 2: 'fill-series-2' } as const
const BG = { 1: 'bg-series-1', 2: 'bg-series-2' } as const
// With many points the labels of the x axis are thinned.
const labelEvery = computed(() => Math.max(1, Math.ceil(props.labels.length / 8)))
const hovered = ref<number | null>(null)
</script>

<template>
  <div class="relative">
    <svg :viewBox="`0 0 ${W} ${H}`" class="h-auto w-full" role="img" :aria-label="props.title" @pointerleave="hovered = null">
      <g v-for="t in ticks" :key="t">
        <line :x1="PAD.left" :x2="W - PAD.right" :y1="y(t)" :y2="y(t)" class="stroke-border" stroke-width="1" />
        <text :x="PAD.left - 6" :y="y(t) + 4" text-anchor="end" class="fill-muted-foreground text-[11px] tabular-nums">{{ t.toLocaleString('es-CL') }} %</text>
      </g>
      <g v-if="props.reference">
        <line :x1="PAD.left" :x2="W - PAD.right" :y1="y(props.reference.value)" :y2="y(props.reference.value)" class="stroke-muted-foreground" stroke-width="1.2" stroke-dasharray="5 4" />
        <text :x="W - PAD.right - 4" :y="y(props.reference.value) - 5" text-anchor="end" class="fill-muted-foreground text-[11px]">{{ props.reference.label }}</text>
      </g>
      <g v-for="s in props.series" :key="s.key">
        <path v-for="(d, i) in paths(s.values)" :key="i" :d="d" fill="none" :class="STROKE[s.tone]" stroke-width="2" stroke-linejoin="round" />
        <template v-for="(v, i) in s.values" :key="i">
          <template v-if="v !== null && props.labels.length <= 31">
            <circle v-if="s.shape === 'circle'" :cx="x(i)" :cy="y(v)" :r="hovered === i ? 5 : 3.5" :class="FILL[s.tone]" />
            <rect v-else :x="x(i) - (hovered === i ? 5 : 3.5)" :y="y(v) - (hovered === i ? 5 : 3.5)" :width="hovered === i ? 10 : 7" :height="hovered === i ? 10 : 7" :class="FILL[s.tone]" />
          </template>
        </template>
      </g>
      <text v-for="(l, i) in props.labels" v-show="i % labelEvery === 0" :key="i" :x="x(i)" :y="H - 8" text-anchor="middle" class="fill-muted-foreground text-[11px]">{{ l }}</text>
      <!-- Hover targets, one column per point. -->
      <rect
        v-for="(l, i) in props.labels" :key="`h${i}`"
        :x="x(i) - (W - PAD.left - PAD.right) / props.labels.length / 2" :y="PAD.top"
        :width="(W - PAD.left - PAD.right) / props.labels.length" :height="H - PAD.top - PAD.bottom"
        fill="transparent" @pointerenter="hovered = i"
      />
    </svg>
    <div
      v-if="hovered !== null"
      class="pointer-events-none absolute top-0 z-10 w-max -translate-x-1/2 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm"
      :style="{ left: `${(x(hovered) / W) * 100}%` }"
    >
      <p class="font-medium">
        {{ props.labels[hovered] }}
      </p>
      <p v-for="s in props.series" :key="s.key">
        {{ s.label }}: {{ fmtPct(s.values[hovered]) }}
      </p>
    </div>
    <ul class="mt-1 flex flex-wrap gap-4 text-xs text-muted-foreground">
      <li v-for="s in props.series" :key="s.key" class="inline-flex items-center gap-1.5">
        <span :class="['size-2.5', BG[s.tone], s.shape === 'circle' && 'rounded-full']" />{{ s.label }}
      </li>
      <li v-if="props.reference" class="inline-flex items-center gap-1.5">
        <span class="w-5 border-t border-dashed border-muted-foreground" />Referencia
      </li>
    </ul>
    <table class="sr-only">
      <caption>{{ props.title }}</caption>
      <thead><tr><th>Día</th><th v-for="s in props.series" :key="s.key">{{ s.label }}</th></tr></thead>
      <tbody>
        <tr v-for="(l, i) in props.labels" :key="i">
          <td>{{ l }}</td><td v-for="s in props.series" :key="s.key">{{ fmtPct(s.values[i]) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
