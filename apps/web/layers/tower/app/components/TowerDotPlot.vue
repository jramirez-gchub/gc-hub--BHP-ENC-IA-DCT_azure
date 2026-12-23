<script setup lang="ts">
import { fmtPct } from '../utils/tower-format'

/**
 * Value against a target on a shared axis (P7-4). The axis does not start at zero, so the value
 * is a point and not a bar: a cut bar exaggerates small differences. Shape and text give the state.
 */
const props = defineProps<{
  rows: { id: string, label: string, value: number | null, target: number, emphasis?: boolean }[]
  clickable?: boolean
}>()
const emit = defineEmits<{ row: [id: string] }>()

const lo = computed(() => {
  const all = props.rows.flatMap(r => (r.value === null ? [r.target] : [r.value, r.target]))
  return Math.min(90, Math.floor((Math.min(...all) - 1) / 5) * 5)
})
const pos = (value: number) => `${Math.min(100, Math.max(0, ((value - lo.value) / (100 - lo.value)) * 100))}%`
const ticks = computed(() => [lo.value, (lo.value + 100) / 2, 100])
const meets = (r: { value: number | null, target: number }) => r.value !== null && r.value >= r.target
</script>

<template>
  <div class="flex flex-col gap-1">
    <div class="grid grid-cols-[5.5rem_minmax(0,1fr)_10rem] items-end gap-3 text-[11px] text-muted-foreground tabular-nums" aria-hidden="true">
      <span />
      <span class="relative h-4">
        <span v-for="t in ticks" :key="t" class="absolute -translate-x-1/2 whitespace-nowrap" :style="{ left: pos(t) }">{{ t.toLocaleString('es-CL') }} %</span>
      </span>
      <span />
    </div>
    <component
      :is="props.clickable && !row.emphasis ? 'button' : 'div'"
      v-for="row in props.rows"
      :key="row.id"
      :type="props.clickable && !row.emphasis ? 'button' : undefined"
      class="grid grid-cols-[5.5rem_minmax(0,1fr)_10rem] items-center gap-3 rounded-md py-2 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      :class="[props.clickable && !row.emphasis && 'hover:bg-muted/50', row.emphasis && 'mt-1 border-t pt-3 font-medium']"
      :data-testid="`dot-${row.id}`"
      @click="props.clickable && !row.emphasis && emit('row', row.id)"
    >
      <span class="truncate" :class="row.emphasis ? '' : 'font-mono text-xs'">{{ row.label }}</span>
      <span class="relative h-5" aria-hidden="true">
        <span class="absolute inset-x-0 top-1/2 h-px bg-border" />
        <span class="absolute top-0 h-5 w-0.5 -translate-x-1/2 bg-foreground" :style="{ left: pos(row.target) }" />
        <template v-if="row.value !== null">
          <span v-if="meets(row)" class="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-status-ok" :style="{ left: pos(row.value) }" />
          <span v-else class="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-status-critical" :style="{ left: pos(row.value) }" />
        </template>
      </span>
      <span class="text-right tabular-nums">
        <span class="font-medium">{{ fmtPct(row.value) }}</span>
        <span :class="['block text-xs whitespace-nowrap', row.value === null ? 'text-muted-foreground' : meets(row) ? 'text-status-ok' : 'text-status-critical']">
          {{ row.value === null ? 'sin dato' : meets(row) ? 'cumple' : 'no cumple' }} · meta {{ row.target }} %
        </span>
      </span>
    </component>
    <ul class="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <li class="inline-flex items-center gap-1.5">
        <span class="size-2.5 rounded-full bg-status-ok" />Cumple
      </li>
      <li class="inline-flex items-center gap-1.5">
        <span class="size-2 rotate-45 bg-status-critical" />No cumple
      </li>
      <li class="inline-flex items-center gap-1.5">
        <span class="h-3.5 w-0.5 bg-foreground" />Meta
      </li>
      <li>Eje de {{ lo }} a 100 %.</li>
    </ul>
  </div>
</template>
