<script setup lang="ts">
import { cn } from 'cn'

/** State badge: always text plus color (01_principios.md §4). */
const props = defineProps<{ tone: 'ok' | 'warning' | 'critical' | 'muted' | 'simulated' | 'real' | 'neutral', label: string }>()

const TONE: Record<typeof props.tone, string> = {
  ok: 'border-status-ok/40 bg-card text-status-ok dark:bg-status-ok/10',
  warning: 'border-status-warning/50 bg-card text-status-warning dark:bg-status-warning/10',
  critical: 'border-status-critical/40 bg-card text-status-critical dark:bg-status-critical/10',
  muted: 'border-border bg-muted text-muted-foreground',
  simulated: 'border-dashed border-status-warning text-status-warning',
  real: 'border-brand-live/60 bg-card text-brand-live dark:bg-brand-live/10',
  neutral: 'border-border text-foreground',
}
</script>

<template>
  <span :class="cn('inline-flex w-fit items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONE[props.tone])">
    {{ props.label }}
  </span>
</template>
