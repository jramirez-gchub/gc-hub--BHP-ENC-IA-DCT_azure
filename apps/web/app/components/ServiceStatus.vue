<script setup lang="ts">
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const { data, status } = useApi<Record<'web' | 'cache' | 'db', 'ok' | 'error'>>('/api/health')
const ROWS = [
  { key: 'web', label: 'Nuxt (web y BFF)' },
  { key: 'cache', label: 'Valkey (sesiones)' },
  { key: 'db', label: 'Base de datos' },
] as const
</script>

<template>
  <Card>
    <CardHeader>
      <CardTitle>Estado de los servicios</CardTitle>
      <CardDescription>Validación del stack en este entorno.</CardDescription>
    </CardHeader>
    <CardContent class="grid gap-3">
      <div v-for="row in ROWS" :key="row.key" class="flex items-center justify-between text-sm">
        <span>{{ row.label }}</span>
        <Badge v-if="status === 'pending'" variant="outline">
          Comprobando
        </Badge>
        <Badge v-else-if="data?.[row.key] === 'ok'" variant="outline" class="border-status-ok/40 bg-card text-status-ok dark:bg-status-ok/10">
          Operativo
        </Badge>
        <Badge v-else variant="destructive">
          Con error
        </Badge>
      </div>
    </CardContent>
  </Card>
</template>
