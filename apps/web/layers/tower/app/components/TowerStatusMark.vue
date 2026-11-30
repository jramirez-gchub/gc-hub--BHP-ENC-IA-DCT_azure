<script setup lang="ts">
import { CircleCheck, CircleDashed, CircleSlash, CircleX, Minus, TriangleAlert } from '@lucide/vue'
import { cn } from 'cn'
import type { KpiStatus } from '../../shared/tower'
import { KPI_STATUS_LABELS } from '../../shared/tower'
import { STATUS_TEXT } from '../utils/tower-format'

/** KPI state with icon, color and text. Color is never the only signal (WCAG 1.4.1). */
const props = defineProps<{ status: KpiStatus, label?: string }>()
const ICON = { ok: CircleCheck, warning: TriangleAlert, critical: CircleX, tbd: CircleDashed, neutral: Minus, no_data: CircleSlash } as const
</script>

<template>
  <span :class="cn('inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap', props.status === 'tbd' || props.status === 'no_data' ? 'text-muted-foreground' : STATUS_TEXT[props.status])" :data-status="props.status">
    <component :is="ICON[props.status]" class="size-4 shrink-0" aria-hidden="true" />
    {{ props.label ?? KPI_STATUS_LABELS[props.status] }}
  </span>
</template>
