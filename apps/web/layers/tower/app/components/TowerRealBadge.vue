<script setup lang="ts">
/** Mark of the data that a real device produces (ZED Box `hss-edge`). Text plus color, like every state badge. */
withDefaults(defineProps<{ label?: string }>(), { label: 'Datos reales · ZED Box' })
</script>

<template>
  <TowerStatusBadge tone="real" :label="label" data-testid="real-badge" />
</template>
