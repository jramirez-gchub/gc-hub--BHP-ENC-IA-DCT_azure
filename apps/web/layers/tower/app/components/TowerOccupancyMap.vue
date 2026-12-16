<script setup lang="ts">
import type { OccupancyResponse } from '../../shared/tower'
import { hasOccupancy, occupancyScale } from '../../shared/tower-occupancy'

/**
 * Anonymous occupancy map of a camera over its latest snapshot (ADR 0034). Each cell is the count of people that stood
 * there during the range; there is no id and no path of anybody in it. The grid has the aspect of the frame, so a cell
 * lands on the same part of the snapshot that the edge counted. Without people it says "Sin datos" (a simulator or an
 * older edge does not send the grid).
 */
const props = defineProps<{ occupancy: OccupancyResponse | null, imageUrl: string | null, alt: string }>()

const ready = computed(() => hasOccupancy(props.occupancy))
const scale = computed(() => occupancyScale(props.occupancy?.cells ?? []))
const aspect = computed(() => {
  const f = props.occupancy?.frame
  return f && f.width > 0 && f.height > 0 ? f.width / f.height : 21 / 9
})
const gridStyle = computed(() => ({
  gridTemplateColumns: `repeat(${props.occupancy?.cols ?? 1}, minmax(0, 1fr))`,
  gridTemplateRows: `repeat(${props.occupancy?.rows ?? 1}, minmax(0, 1fr))`,
}))
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="occupancy-map" :data-state="ready ? 'ready' : 'empty'">
    <div class="relative overflow-hidden rounded-[10px] border bg-muted" :style="{ aspectRatio: String(aspect) }">
      <img v-if="props.imageUrl" :src="props.imageUrl" :alt="props.alt" class="absolute inset-0 size-full object-cover">
      <div v-if="ready" class="absolute inset-0 grid" :style="gridStyle" role="img" :aria-label="`Mapa de calor: ${scale.total} presencias contadas`">
        <div
          v-for="(a, i) in scale.alpha"
          :key="i"
          class="bg-status-critical"
          :style="{ opacity: a }"
          :data-cell="i"
          :data-count="props.occupancy!.cells[i]"
        />
      </div>
      <div v-else class="absolute inset-0 flex items-center justify-center bg-background/60 px-4 text-center text-sm text-muted-foreground" data-testid="occupancy-empty">
        Sin datos en este rango
      </div>
    </div>
    <div v-if="ready" class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="occupancy-legend">
      <span>Menos presencia</span>
      <span class="h-2.5 w-32 rounded-full border bg-linear-to-r from-status-critical/10 to-status-critical" aria-hidden="true" />
      <span>Más presencia</span>
      <span class="ml-auto tabular-nums">Máximo {{ scale.max }} por celda · {{ props.occupancy!.periods }} períodos</span>
    </div>
  </div>
</template>
