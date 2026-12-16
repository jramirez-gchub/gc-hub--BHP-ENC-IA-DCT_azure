<script setup lang="ts">
import type { FindingPathPoint } from '../../shared/tower'

/**
 * The path of the person of the finding during the episode, over the evidence image (ADR 0034). Points are fractions of
 * the frame, the same space as the boxes. The line is an SVG polyline (it stretches with the frame, the stroke does not);
 * the start (green) and the end (red) are HTML dots, so they stay round whatever the aspect of the photo. The path is
 * anonymous: it belongs to the finding, there is no id of a person behind it.
 */
const props = defineProps<{ path: FindingPathPoint[] }>()

const points = computed(() => props.path.map(p => `${p.x},${p.y}`).join(' '))
const first = computed(() => props.path[0] ?? null)
const last = computed(() => (props.path.length > 1 ? props.path[props.path.length - 1]! : null))
const dot = (p: FindingPathPoint) => ({ left: `${p.x * 100}%`, top: `${p.y * 100}%` })
</script>

<template>
  <div v-if="props.path.length > 0" class="pointer-events-none absolute inset-0" data-testid="evidence-path" :data-points="props.path.length">
    <svg v-if="props.path.length > 1" class="absolute inset-0 size-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
      <polyline :points="points" fill="none" stroke="white" stroke-opacity="0.85" stroke-width="5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
      <polyline :points="points" fill="none" class="stroke-status-warning" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
    </svg>
    <span v-if="first" class="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-status-ok" :style="dot(first)" title="Inicio del recorrido" data-testid="evidence-path-start" />
    <span v-if="last" class="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-status-critical" :style="dot(last)" title="Fin del recorrido" data-testid="evidence-path-end" />
  </div>
</template>
