<script setup lang="ts">
import { ShieldCheck } from '@lucide/vue'
</script>

<template>
  <!-- PR-3: visible on every screen, cannot be closed. -->
  <div class="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[10px] border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground" role="note" aria-label="Reglas de uso">
    <span class="inline-flex items-center gap-1.5"><ShieldCheck class="size-3.5" />Imágenes anonimizadas en el origen</span>
    <span>Uso preventivo. No disciplinario.</span>
    <span>La IA sugiere. Una persona decide.</span>
    <span class="ml-auto">Su acceso queda registrado.</span>
  </div>
</template>
