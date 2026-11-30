<script setup lang="ts">
import { Pause, Play } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { fmtDateTime, fmtTime } from '../utils/tower-format'

/**
 * Timeline of P3 (P3-4). The window is incremental: the start is fixed and the end moves,
 * so the plan shows the events accumulated up to the chosen time. The bars show events per interval.
 */
const props = defineProps<{
  from: number
  to: number
  stepMs: number
  bins: number[]
  playing: boolean
}>()
const cursor = defineModel<number>({ required: true })
const emit = defineEmits<{ toggle: [] }>()

const long = computed(() => props.to - props.from > 36 * 3_600_000)
const fmt = (ms: number) => (long.value ? fmtDateTime(new Date(ms).toISOString()) : fmtTime(new Date(ms).toISOString()))
const max = computed(() => Math.max(1, ...props.bins))
const progress = computed(() => (props.to > props.from ? ((cursor.value - props.from) / (props.to - props.from)) * 100 : 100))

// The slider counts steps from the start. The last step is always the end of the period,
// also when the period is not a multiple of the step.
const steps = computed(() => Math.max(1, Math.ceil((props.to - props.from) / props.stepMs)))
const index = computed({
  get: () => (cursor.value >= props.to ? steps.value : Math.max(0, Math.floor((cursor.value - props.from) / props.stepMs))),
  set: (value: number) => (cursor.value = value >= steps.value ? props.to : props.from + value * props.stepMs),
})
</script>

<template>
  <div class="flex flex-wrap items-center gap-3" data-testid="time-scrubber">
    <Button variant="outline" size="sm" :aria-label="props.playing ? 'Pausar la línea de tiempo' : 'Reproducir la línea de tiempo'" @click="emit('toggle')">
      <Pause v-if="props.playing" class="size-4" />
      <Play v-else class="size-4" />
      {{ props.playing ? 'Pausar' : 'Reproducir' }}
    </Button>
    <slot />
    <output class="min-w-16 text-xl font-semibold tabular-nums" for="tower-timeline" data-testid="timeline-cursor">{{ fmt(cursor) }}</output>
    <div class="min-w-64 flex-1">
      <div class="relative h-8" aria-hidden="true">
        <div class="absolute inset-0 flex items-end gap-px">
          <div
            v-for="(count, i) in props.bins"
            :key="i"
            class="flex-1 rounded-t-xs"
            :class="((i + 0.5) / props.bins.length) * 100 <= progress ? 'bg-foreground/60' : 'bg-muted-foreground/25'"
            :style="{ height: `${count ? Math.max(8, (count / max) * 100) : 0}%` }"
          />
        </div>
      </div>
      <input
        id="tower-timeline"
        v-model.number="index"
        type="range"
        class="h-6 w-full cursor-pointer accent-primary"
        min="0"
        :max="steps"
        step="1"
        aria-label="Hora de la línea de tiempo"
        :aria-valuetext="fmt(cursor)"
      >
      <div class="flex justify-between text-xs text-muted-foreground">
        <span>{{ fmt(props.from) }}</span>
        <span>eventos acumulados hasta la hora elegida</span>
        <span>{{ fmt(props.to) }}</span>
      </div>
    </div>
  </div>
</template>
