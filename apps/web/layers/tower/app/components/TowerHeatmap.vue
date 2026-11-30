<script setup lang="ts">
import type { HeatHour, HeatRow } from '../../shared/tower-compliance'
import { heatBin } from '../../shared/tower-compliance'
import { fmtInt, fmtPct } from '../utils/tower-format'

/**
 * Zone x hour heat map of the non-compliance rate (P6-3). Sequential scale of one hue: a stronger
 * tone means more non-compliance. Cells with a low sample show a hatch and no percentage.
 * The value is also in the label of each cell, so color is not the only signal.
 */
const props = defineProps<{ rows: HeatRow[], bins: number[], minObservations: number, shiftChanges?: number[] }>()
const emit = defineEmits<{ cell: [row: HeatRow, hour: number] }>()

const changes = computed(() => props.shiftChanges ?? [8, 20])
const steps = computed(() => props.bins.length)
/** Mix of the two heat tokens of main.css. Class 0 = low, last class = high. */
const tone = (rate: number) => `color-mix(in oklch, var(--heat-high) ${(heatBin(rate, props.bins) / steps.value) * 100}%, var(--heat-low))`
const hh = (hour: number) => `${String(hour).padStart(2, '0')}:00`
const label = (row: HeatRow, h: HeatHour) =>
  h.lowSample || h.nonComplianceRate === null
    ? `${row.label}, ${hh(h.hour)}: menos de ${props.minObservations} observaciones (${fmtInt(h.observations)}). Sin porcentaje.`
    : `${row.label}, ${hh(h.hour)}: ${fmtPct(h.nonComplianceRate)} de incumplimiento en ${fmtInt(h.observations)} observaciones`

const hovered = ref<{ row: HeatRow, cell: HeatHour } | null>(null)
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="overflow-x-auto">
      <div class="flex min-w-[760px] flex-col gap-0.5" role="table" aria-label="Incumplimiento por zona y hora">
        <div v-for="row in props.rows" :key="row.zoneId" class="grid grid-cols-[11rem_repeat(24,minmax(0,1fr))] items-center gap-0.5" role="row">
          <span class="truncate pr-2 text-xs" role="rowheader">{{ row.label }}</span>
          <button
            v-for="cell in row.hours"
            :key="cell.hour"
            type="button"
            role="cell"
            class="h-8 rounded-[3px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :class="[
              (cell.lowSample || cell.nonComplianceRate === null) && 'border border-dashed border-muted-foreground bg-[repeating-linear-gradient(45deg,transparent_0_4px,var(--border)_4px_6px)]',
              changes.includes(cell.hour) && 'shadow-[-3px_0_0_var(--foreground)]',
            ]"
            :style="cell.lowSample || cell.nonComplianceRate === null ? undefined : { background: tone(cell.nonComplianceRate) }"
            :aria-label="label(row, cell)"
            :data-testid="`heat-${row.zoneId}-${cell.hour}`"
            :data-low="cell.lowSample"
            @click="emit('cell', row, cell.hour)"
            @pointerenter="hovered = { row, cell }"
            @pointerleave="hovered = null"
            @focus="hovered = { row, cell }"
            @blur="hovered = null"
          />
        </div>
        <div class="grid grid-cols-[11rem_repeat(24,minmax(0,1fr))] gap-0.5 text-[11px] text-muted-foreground tabular-nums" aria-hidden="true">
          <span />
          <span v-for="h in 24" :key="h">{{ (h - 1) % 2 === 0 ? String(h - 1).padStart(2, '0') : '' }}</span>
        </div>
      </div>
    </div>

    <p class="min-h-5 text-sm" aria-live="polite" data-testid="heat-readout">
      <template v-if="hovered">
        <span class="font-medium">{{ hovered.row.label }} · {{ hh(hovered.cell.hour) }}</span>
        <template v-if="hovered.cell.lowSample || hovered.cell.nonComplianceRate === null">
          · menos de {{ props.minObservations }} observaciones ({{ fmtInt(hovered.cell.observations) }}). Sin porcentaje.
        </template>
        <template v-else>
          · {{ fmtPct(hovered.cell.nonComplianceRate) }} de incumplimiento · {{ fmtInt(hovered.cell.observations) }} observaciones
        </template>
      </template>
      <span v-else class="text-muted-foreground">Pasa el cursor por una celda para ver el valor. Un clic abre Alertas con la zona y la hora.</span>
    </p>

    <ul class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Leyenda del mapa de calor">
      <li class="inline-flex items-center gap-1.5">
        Menos
        <span class="inline-flex gap-px">
          <span v-for="i in steps + 1" :key="i" class="h-3 w-5" :style="{ background: `color-mix(in oklch, var(--heat-high) ${((i - 1) / steps) * 100}%, var(--heat-low))` }" />
        </span>
        Más
      </li>
      <li>Cortes: {{ props.bins.join(' · ') }} % o más</li>
      <li class="inline-flex items-center gap-1.5">
        <span class="h-3 w-5 border border-dashed border-muted-foreground bg-[repeating-linear-gradient(45deg,transparent_0_4px,var(--border)_4px_6px)]" />Menos de {{ props.minObservations }} observaciones
      </li>
      <li class="inline-flex items-center gap-1.5">
        <span class="h-3.5 w-[3px] bg-foreground" />Cambio de turno
      </li>
    </ul>
  </div>
</template>
