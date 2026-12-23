<script setup lang="ts">
/**
 * GC-HUB logo, inline SVG. Colors come from the CSS custom properties --logo-arc, --logo-disc and
 * --logo-word (main.css), so one markup serves both themes. `lockup` = isotype + wordmark.
 * `mark` = isotype only. The "OUTSOURCING" tagline is not part of the app.
 */
const props = withDefaults(defineProps<{ variant?: 'lockup' | 'mark' }>(), { variant: 'lockup' })
</script>

<template>
  <svg
    :viewBox="props.variant === 'lockup' ? '0 0 360 110' : '0 0 158 110'"
    :class="props.variant === 'lockup' ? 'aspect-[360/110]' : 'aspect-[158/110]'"
    role="img"
    :aria-label="props.variant === 'lockup' ? 'GC-HUB' : 'GC-HUB, isotipo'"
    xmlns="http://www.w3.org/2000/svg"
  >
    <g fill="none" stroke="var(--logo-arc)" stroke-width="9">
      <path d="M56 8A47 47 0 0 0 9 55A47 47 0 0 0 56 102" />
      <path d="M51.5 27V106.5" />
      <path d="M118 8A47 47 0 0 0 71 55A47 47 0 0 0 118 102" />
    </g>
    <circle cx="120" cy="55" r="33" fill="var(--logo-disc)" />
    <path
      d="M102 48V62M110 48V62M102 55H110M116 48V60.4H124V48M130 49.6H137.5V60.4H130ZM130 55H137.5"
      fill="none"
      stroke="#FFFFFF"
      stroke-width="3.2"
      stroke-linejoin="round"
    />
    <g
      v-if="props.variant === 'lockup'"
      transform="translate(172 38.5) scale(.33)"
      fill="none"
      stroke="var(--logo-word)"
      stroke-width="22"
      stroke-linejoin="round"
    >
      <path d="M81 34V11H11V89H81V50H46" />
      <path d="M185 34V11H115V89H185V66" />
      <path d="M216 50H260" />
      <path d="M287 0V100M357 0V100M287 50H357" />
      <path d="M391 0V89H461V0" />
      <path d="M495 11H562V89H495ZM495 50H562" />
    </g>
  </svg>
</template>
