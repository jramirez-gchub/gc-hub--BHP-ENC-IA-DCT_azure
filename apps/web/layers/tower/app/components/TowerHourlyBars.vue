<script setup lang="ts">
import type { HourlyBar } from '../../shared/tower'

/** Stacked bars: critical and non-critical findings per hour (P1-4). A table gives the same data to screen readers. */
const props = defineProps<{ bars: HourlyBar[], mode: 'hours' | 'hour_of_day' }>()
const emit = defineEmits<{ select: [bar: HourlyBar] }>()

const W = 600
const H = 160
const PAD = { top: 8, bottom: 22, left: 26 }
const max = computed(() => Math.max(1, ...props.bars.map(b => b.critical + b.nonCritical)))
const slot = computed(() => (W - PAD.left) / Math.max(1, props.bars.length))
const y = (v: number) => PAD.top + (H - PAD.top - PAD.bottom) * (1 - v / max.value)
const hovered = ref<number | null>(null)
const ticks = computed(() => [0, Math.round(max.value / 2), max.value])
</script>

<template>
  <div class="relative">
    <svg :viewBox="`0 0 ${W} ${H}`" class="h-44 w-full" role="img" aria-label="Hallazgos por hora">
      <g v-for="t in ticks" :key="t">
        <line :x1="PAD.left" :x2="W" :y1="y(t)" :y2="y(t)" class="stroke-border" stroke-width="0.6" />
        <text :x="PAD.left - 4" :y="y(t) + 3" text-anchor="end" class="fill-muted-foreground text-[10px] tabular-nums">{{ t }}</text>
      </g>
      <g
        v-for="(b, i) in props.bars"
        :key="i"
        :class="b.future || props.mode === 'hour_of_day' ? '' : 'cursor-pointer'"
        data-testid="hourly-bar"
        :data-selectable="!b.future && props.mode === 'hours' ? 'true' : 'false'"
        @mouseenter="hovered = i"
        @mouseleave="hovered = null"
        @click="!b.future && props.mode === 'hours' && emit('select', b)"
      >
        <rect :x="PAD.left + i * slot" :y="PAD.top" :width="slot" :height="H - PAD.top - PAD.bottom" :class="hovered === i ? 'fill-muted/60' : 'fill-transparent'" />
        <rect
          :x="PAD.left + i * slot + slot * 0.2" :width="slot * 0.6"
          :y="y(b.nonCritical + b.critical)" :height="y(b.critical) - y(b.nonCritical + b.critical)"
          class="fill-series-2"
        />
        <rect
          :x="PAD.left + i * slot + slot * 0.2" :width="slot * 0.6"
          :y="y(b.critical)" :height="y(0) - y(b.critical)"
          class="fill-series-1"
        />
        <rect v-if="b.inProgress" :x="PAD.left + i * slot + slot * 0.2" :width="slot * 0.6" :y="PAD.top" :height="H - PAD.top - PAD.bottom" fill="none" class="stroke-muted-foreground" stroke-dasharray="2 2" />
        <text :x="PAD.left + i * slot + slot / 2" :y="H - 6" text-anchor="middle" :class="['fill-muted-foreground text-[10px] tabular-nums', b.future && 'italic']">{{ b.label }}</text>
      </g>
    </svg>
    <div
      v-if="hovered !== null && props.bars[hovered]"
      class="pointer-events-none absolute top-0 z-10 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm"
      :style="{ left: `${((PAD.left + (hovered + 0.5) * slot) / W) * 100}%`, transform: 'translateX(-50%)' }"
    >
      <p class="font-medium">
        {{ props.bars[hovered]!.label }}:00 {{ props.bars[hovered]!.inProgress ? '(en curso)' : '' }}
      </p>
      <p>Críticos: {{ props.bars[hovered]!.critical }}</p>
      <p>No críticos: {{ props.bars[hovered]!.nonCritical }}</p>
    </div>
    <div class="mt-1 flex gap-4 text-xs text-muted-foreground">
      <span class="inline-flex items-center gap-1.5"><span class="size-2.5 rounded-sm bg-series-1" />Críticos</span>
      <span class="inline-flex items-center gap-1.5"><span class="size-2.5 rounded-sm bg-series-2" />No críticos</span>
      <span v-if="props.mode === 'hour_of_day'">Suma por hora del día en el período</span>
    </div>
    <table class="sr-only">
      <caption>Hallazgos por hora</caption>
      <thead><tr><th>Hora</th><th>Críticos</th><th>No críticos</th></tr></thead>
      <tbody>
        <tr v-for="(b, i) in props.bars" :key="i">
          <td>{{ b.label }}:00</td><td>{{ b.critical }}</td><td>{{ b.nonCritical }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
