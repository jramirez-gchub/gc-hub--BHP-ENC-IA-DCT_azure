<script setup lang="ts">
import type { TraceEntry } from '../../shared/tower'
import { fmtDateTime, fmtTimeSeconds } from '../utils/tower-format'

/** Traceability timeline from capture to report (P2-6, PUB-09). */
const props = defineProps<{ trace: TraceEntry[] }>()

const actor = (e: TraceEntry) => (e.actor.kind === 'user' ? (e.actor.name ?? e.actor.sub ?? 'Usuario') : (e.actor.id ?? 'Sistema'))
const detail = (e: TraceEntry) => (e.detail ? Object.entries(e.detail).map(([k, v]) => `${k}: ${String(v)}`).join(' · ') : '')
</script>

<template>
  <ol class="relative ml-2 border-l pl-5" data-testid="finding-trace">
    <li v-for="(e, i) in props.trace" :key="i" class="relative pb-3 last:pb-0" :title="detail(e) || undefined">
      <span class="absolute top-1.5 -left-[25px] size-2.5 rounded-full border-2 border-background" :class="e.actor.kind === 'user' ? 'bg-series-1' : 'bg-muted-foreground'" />
      <p class="text-sm break-words">
        {{ e.label }}
      </p>
      <p class="text-xs text-muted-foreground tabular-nums">
        <time :datetime="e.at" :title="fmtDateTime(e.at)">{{ fmtTimeSeconds(e.at) }}</time> · {{ actor(e) }}
        <span v-if="detail(e)"> · {{ detail(e) }}</span>
      </p>
    </li>
  </ol>
</template>
