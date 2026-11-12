<script setup lang="ts">
import { TooltipProvider } from '@/components/ui/tooltip'

useHead({ title: 'Torre de Control · Ola 1' })
</script>

<!-- Videowall mode (?pantalla=muro): no navigation, larger text. -->
<template>
  <TooltipProvider>
    <main class="min-h-svh bg-background p-6 text-lg">
      <slot />
    </main>
  </TooltipProvider>
</template>
