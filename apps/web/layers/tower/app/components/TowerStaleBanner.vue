<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { fmtTime } from '../utils/tower-format'

defineProps<{ dataAsOf: string }>()
</script>

<template>
  <Alert class="border-status-warning/50 bg-card text-status-warning dark:bg-status-warning/10">
    <TriangleAlert />
    <AlertTitle>Dato desactualizado. Último cálculo {{ fmtTime(dataAsOf) }}.</AlertTitle>
    <AlertDescription class="text-foreground/80">
      Los indicadores tienen más de 30 min. Pulsa "Actualizar" o revisa el estado de la plataforma.
    </AlertDescription>
  </Alert>
</template>
