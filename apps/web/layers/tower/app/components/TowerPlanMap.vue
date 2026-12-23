<script setup lang="ts">
import type { MapPoint, PointStatus } from '../../shared/tower'
import { POINT_STATUS_LABELS } from '../../shared/tower'
import { fmtTime } from '../utils/tower-format'

/** Schematic plan, 620 x 330 units (04_contrato_api.md §4.2). Not-activated points use a dashed border. */
const props = defineProps<{ points: MapPoint[] }>()

const STROKE: Record<PointStatus, string> = {
  operating: 'stroke-status-ok',
  attention: 'stroke-status-warning',
  offline: 'stroke-status-critical',
  maintenance: 'stroke-status-warning',
  relocating: 'stroke-status-muted',
  not_activated: 'stroke-status-muted',
}
const hovered = ref<MapPoint | null>(null)
const label = (p: MapPoint) => p.id.replace('P-', '')

function open(p: MapPoint) {
  if (p.status !== 'not_activated') void navigateTo(`/app/tower/points/${p.id}`)
}
</script>

<template>
  <div class="relative">
    <svg viewBox="0 0 620 330" class="h-auto w-full rounded-md bg-muted/30" role="img" aria-label="Plano esquemático de puntos de monitoreo">
      <defs>
        <pattern id="tower-grid" width="31" height="33" patternUnits="userSpaceOnUse">
          <path d="M 31 0 L 0 0 0 33" fill="none" class="stroke-border" stroke-width="0.6" />
        </pattern>
      </defs>
      <rect width="620" height="330" fill="url(#tower-grid)" />
      <path d="M -10 300 C 150 250, 330 150, 640 60" fill="none" class="stroke-muted-foreground/25" stroke-width="16" stroke-linecap="round" />
      <ellipse cx="110" cy="80" rx="60" ry="38" fill="none" class="stroke-muted-foreground/40" stroke-dasharray="3 3" />
      <text x="110" y="132" text-anchor="middle" class="fill-muted-foreground text-[10px]">Rajo (referencia)</text>
      <g
        v-for="p in props.points"
        :key="p.id"
        :transform="`translate(${p.mapPosition.x} ${p.mapPosition.y})`"
        :class="[p.status === 'not_activated' ? 'cursor-default' : 'cursor-pointer', 'outline-none [&:focus-visible>rect]:stroke-ring [&:focus-visible>rect]:stroke-[3]']"
        :tabindex="p.status === 'not_activated' ? -1 : 0"
        role="button"
        :aria-label="`${p.id} · ${POINT_STATUS_LABELS[p.status]}`"
        @click="open(p)"
        @keydown.enter="open(p)"
        @mouseenter="hovered = p"
        @mouseleave="hovered = null"
        @focus="hovered = p"
        @blur="hovered = null"
      >
        <circle v-if="p.status === 'offline'" r="22" class="fill-status-critical/15" />
        <rect
          x="-17" y="-11" width="34" height="22" rx="6"
          :class="['fill-card', STROKE[p.status]]"
          :stroke-width="p.status === 'not_activated' ? 1 : 2"
          :stroke-dasharray="p.status === 'not_activated' ? '3 3' : undefined"
        />
        <text y="4" text-anchor="middle" :class="['text-[11px] font-semibold', p.status === 'not_activated' ? 'fill-muted-foreground' : 'fill-foreground']">{{ label(p) }}</text>
      </g>
    </svg>
    <div
      v-if="hovered"
      class="pointer-events-none absolute z-10 w-56 rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-sm"
      :style="{ left: `${(hovered.mapPosition.x / 620) * 100}%`, top: `${(hovered.mapPosition.y / 330) * 100}%`, transform: 'translate(-50%, 18px)' }"
    >
      <p class="font-medium">
        {{ hovered.id }} · {{ POINT_STATUS_LABELS[hovered.status] }}
      </p>
      <p v-if="hovered.name" class="text-muted-foreground">
        {{ hovered.name }}
      </p>
      <p v-if="hovered.statusReason" class="text-muted-foreground">
        {{ hovered.statusReason }}
      </p>
      <p v-if="hovered.lastSignalAt">
        Última señal {{ fmtTime(hovered.lastSignalAt) }}
      </p>
    </div>
    <ul class="mt-2 flex flex-wrap gap-3 text-xs text-muted-foreground" aria-label="Leyenda">
      <li class="inline-flex items-center gap-1.5"><span class="size-2.5 rounded-sm border-2 border-status-ok" />Operando</li>
      <li class="inline-flex items-center gap-1.5"><span class="size-2.5 rounded-sm border-2 border-status-warning" />Atención</li>
      <li class="inline-flex items-center gap-1.5"><span class="size-2.5 rounded-sm border-2 border-status-critical" />Sin enlace</li>
      <li class="inline-flex items-center gap-1.5"><span class="size-2.5 rounded-sm border border-dashed border-status-muted" />No activado</li>
    </ul>
  </div>
</template>
