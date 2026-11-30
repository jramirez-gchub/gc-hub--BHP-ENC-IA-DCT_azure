<script setup lang="ts">
import { cn } from 'cn'
import { Card } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { KpiTile } from '../../shared/tower'
import { KPI_STATUS_LABELS } from '../../shared/tower'
import { fmtKpiValue, STATUS_BORDER, STATUS_TEXT } from '../utils/tower-format'

/** KPI card with state border, value, sparkline and the definition on hover (P1-1, P4-1). */
const props = defineProps<{ tile: KpiTile, definition?: string, compact?: boolean }>()

const status = computed(() => props.tile.status ?? 'neutral')
</script>

<template>
  <Tooltip>
    <TooltipTrigger as-child>
      <component
        :is="props.tile.link ? resolveComponent('NuxtLink') : 'div'"
        :to="props.tile.link"
        class="group block rounded-[10px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :data-testid="`kpi-${props.tile.id}`"
      >
        <Card :class="cn('h-full gap-1 border-l-4 px-4 py-3 shadow-none transition-colors', STATUS_BORDER[status], props.tile.link && 'group-hover:bg-muted/40')">
          <div class="flex items-start justify-between gap-2">
            <p class="text-sm text-muted-foreground">
              {{ props.tile.label }}
            </p>
            <span v-if="status !== 'neutral'" :class="cn('text-xs font-medium', STATUS_TEXT[status])">{{ KPI_STATUS_LABELS[status] }}</span>
          </div>
          <p class="text-3xl font-semibold tabular-nums">
            {{ fmtKpiValue(props.tile) }}<span v-if="props.tile.unit === 'percent' && props.tile.value !== null" class="ml-0.5 text-base font-normal text-muted-foreground">%</span>
            <template v-if="props.tile.value2 !== undefined && props.tile.value2 !== null">
              <span class="text-base font-normal text-muted-foreground"> / </span>{{ fmtKpiValue({ value: props.tile.value2, unit: props.tile.unit }) }}<span v-if="props.tile.unit === 'percent'" class="ml-0.5 text-base font-normal text-muted-foreground">%</span>
            </template>
            <span v-if="props.tile.of !== undefined" class="text-base font-normal text-muted-foreground"> / {{ props.tile.of }}</span>
          </p>
          <p v-if="status === 'no_data' && props.tile.noDataReason" class="text-xs text-muted-foreground" data-testid="kpi-no-data-reason">
            {{ props.tile.noDataReason }}
          </p>
          <p v-else-if="props.tile.secondary" class="text-xs text-muted-foreground">
            {{ props.tile.secondary }}
          </p>
          <TowerSparkline v-if="!props.compact && props.tile.trend?.length" :values="props.tile.trend" class="mt-1 w-full" :width="160" :height="24" />
        </Card>
      </component>
    </TooltipTrigger>
    <TooltipContent class="max-w-64">
      <p class="font-medium">
        {{ props.tile.id }} · {{ props.tile.label }}
      </p>
      <p v-if="props.definition">
        {{ props.definition }}
      </p>
      <p v-if="props.tile.targetLabel || props.tile.target">
        Meta: {{ props.tile.targetLabel ?? `${props.tile.target}` }}
      </p>
    </TooltipContent>
  </Tooltip>
</template>
