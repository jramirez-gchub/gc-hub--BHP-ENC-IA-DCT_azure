<script setup lang="ts">
import type { LatencyBucket } from '../../shared/tower-kpis'
import { histogramPosition } from '../../shared/tower-kpis'
import { fmtInt } from '../utils/tower-format'

/**
 * Publication latency histogram (P7-3). One bucket edge is exactly at the limit, so no bar mixes
 * on-time and late events. Median and p95 come from the server: they are computed from the records.
 */
const props = defineProps<{ buckets: LatencyBucket[], thresholdSeconds: number, medianSeconds: number, p95Seconds: number }>()
const emit = defineEmits<{ bucket: [bucket: LatencyBucket] }>()

const W = 560
const H = 250
const PAD = { top: 44, bottom: 44, left: 12, right: 12 }
const plotW = W - PAD.left - PAD.right
const base = H - PAD.bottom
const slot = computed(() => plotW / Math.max(1, props.buckets.length))
const max = computed(() => Math.max(1, ...props.buckets.map(b => b.count)))
const height = (count: number) => (count ? Math.max(2, (count / max.value) * (base - PAD.top)) : 0)
const at = (seconds: number) => PAD.left + histogramPosition(props.buckets, seconds) * plotW
const hovered = ref<number | null>(null)
</script>

<template>
  <div>
    <svg :viewBox="`0 0 ${W} ${H}`" class="h-auto w-full" role="group" aria-label="Histograma de latencia de publicación">
      <line :x1="PAD.left" :x2="W - PAD.right" :y1="base" :y2="base" class="stroke-border" />
      <g
        v-for="(b, i) in props.buckets"
        :key="b.label"
        role="button"
        tabindex="0"
        class="cursor-pointer outline-none [&:focus-visible>rect.hit]:stroke-ring"
        :aria-label="`${b.label} segundos: ${fmtInt(b.count)} eventos, ${b.onTime ? 'en plazo' : 'fuera de plazo'}. Abrir en Alertas.`"
        :data-testid="`latency-${b.fromSeconds}`"
        @click="emit('bucket', b)"
        @keydown.enter.prevent="emit('bucket', b)"
        @keydown.space.prevent="emit('bucket', b)"
        @pointerenter="hovered = i"
        @pointerleave="hovered = null"
      >
        <rect class="hit" :x="PAD.left + i * slot + 2" :y="PAD.top" :width="slot - 4" :height="base - PAD.top" fill="transparent" stroke-width="2" />
        <rect
          :x="PAD.left + i * slot + slot * 0.14" :width="slot * 0.72"
          :y="base - height(b.count)" :height="height(b.count)"
          :class="b.onTime ? 'fill-series-1' : 'fill-status-critical'" :opacity="hovered === null || hovered === i ? 1 : 0.6"
        />
        <text :x="PAD.left + (i + 0.5) * slot" :y="base - height(b.count) - 6" text-anchor="middle" class="fill-foreground text-[12px] tabular-nums">{{ fmtInt(b.count) }}</text>
        <text :x="PAD.left + (i + 0.5) * slot" :y="base + 16" text-anchor="middle" class="fill-muted-foreground text-[11px] tabular-nums">{{ b.label }}</text>
      </g>
      <text :x="W / 2" :y="H - 6" text-anchor="middle" class="fill-muted-foreground text-[11px]">segundos entre la captura y la publicación</text>

      <g pointer-events="none">
        <line :x1="at(props.medianSeconds)" :x2="at(props.medianSeconds)" y1="18" :y2="base" class="stroke-muted-foreground" stroke-dasharray="4 4" />
        <text :x="at(props.medianSeconds) + 4" y="14" class="fill-muted-foreground text-[11px]">mediana {{ props.medianSeconds }} s</text>
        <line :x1="at(props.p95Seconds)" :x2="at(props.p95Seconds)" y1="32" :y2="base" class="stroke-muted-foreground" stroke-dasharray="4 4" />
        <text :x="at(props.p95Seconds) - 4" y="28" text-anchor="end" class="fill-muted-foreground text-[11px]">p95 {{ props.p95Seconds }} s</text>
        <line :x1="at(props.thresholdSeconds)" :x2="at(props.thresholdSeconds)" y1="18" :y2="base + 4" class="stroke-foreground" stroke-width="2" />
        <text :x="at(props.thresholdSeconds) + 6" y="28" class="fill-foreground text-[12px] font-semibold">Límite {{ props.thresholdSeconds / 60 }} min</text>
      </g>
    </svg>
    <ul class="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <li class="inline-flex items-center gap-1.5">
        <span class="size-2.5 rounded-sm bg-series-1" />En plazo (hasta {{ props.thresholdSeconds }} s)
      </li>
      <li class="inline-flex items-center gap-1.5">
        <span class="size-2.5 rounded-sm bg-status-critical" />Fuera de plazo
      </li>
      <li>La mediana y el p95 se calculan desde los registros, no desde las barras.</li>
    </ul>
    <table class="sr-only">
      <caption>Latencia de publicación por rango</caption>
      <thead><tr><th>Rango en segundos</th><th>Eventos</th><th>En plazo</th></tr></thead>
      <tbody>
        <tr v-for="b in props.buckets" :key="b.label">
          <td>{{ b.label }}</td><td>{{ b.count }}</td><td>{{ b.onTime ? 'Sí' : 'No' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
