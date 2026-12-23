<script setup lang="ts">
/** Short trend line in SVG. A null value leaves a gap (no interpolation). */
const props = withDefaults(defineProps<{ values: (number | null)[], width?: number, height?: number }>(), { width: 120, height: 28 })

const segments = computed(() => {
  const nums = props.values.filter((v): v is number => v !== null)
  if (nums.length < 2) return []
  const min = Math.min(...nums)
  const max = Math.max(...nums)
  const span = max - min || 1
  const step = props.width / Math.max(1, props.values.length - 1)
  const result: string[] = []
  let current: string[] = []
  props.values.forEach((v, i) => {
    if (v === null) {
      if (current.length > 1) result.push(current.join(' '))
      current = []
      return
    }
    const x = (i * step).toFixed(1)
    const y = (props.height - 2 - ((v - min) / span) * (props.height - 4)).toFixed(1)
    current.push(`${x},${y}`)
  })
  if (current.length > 1) result.push(current.join(' '))
  return result
})
</script>

<template>
  <svg :viewBox="`0 0 ${props.width} ${props.height}`" :width="props.width" :height="props.height" class="overflow-visible text-muted-foreground" aria-hidden="true">
    <polyline v-for="(points, i) in segments" :key="i" :points="points" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" />
  </svg>
</template>
