<script setup lang="ts">
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { KpiStatus } from '../../shared/tower'
import type { ModelsResponse } from '../../shared/tower-config'
import { fmtDateTime } from '../utils/tower-format'

/** P9 · Modelos y versiones: active version per point and history (IA-11). Read only. */
const { data, error, refresh } = useApi<ModelsResponse>('/api/tower/models')
const STATUS: Record<string, { status: KpiStatus, label: string }> = {
  active: { status: 'ok', label: 'Activo' },
  retired: { status: 'neutral', label: 'Retirado' },
  scheduled: { status: 'tbd', label: 'Programado · sin aprobar' },
}
/** An unknown state shows its own text: the list of states can grow. */
const statusOf = (value: string) => STATUS[value] ?? { status: 'neutral' as const, label: value }
const KIND: Record<string, string> = { detector: 'Detector', anonymizer: 'Anonimizador' }
</script>

<template>
  <div class="grid gap-4 xl:grid-cols-2">
    <Card class="gap-2 shadow-none">
      <CardHeader>
        <CardTitle class="text-base">
          Versión activa por punto
        </CardTitle>
        <p class="text-sm text-muted-foreground">
          Modelo de detección y versión de reglas que aplica cada punto.
        </p>
      </CardHeader>
      <CardContent>
        <Table v-if="data">
          <TableHeader>
            <TableRow>
              <TableHead>Punto</TableHead>
              <TableHead>Modelo</TableHead>
              <TableHead>Reglas</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="p in data.byPoint" :key="p.pointId">
              <TableCell>
                <span class="font-mono text-xs">{{ p.pointId }}</span> · {{ p.name }}
              </TableCell>
              <TableCell class="font-mono text-xs">
                {{ p.modelVersion }}
              </TableCell>
              <TableCell class="font-mono text-xs">
                {{ p.rulesVersion }}
              </TableCell>
            </TableRow>
            <TableRow v-if="!data.byPoint.length">
              <TableCell colspan="3" class="py-6 text-center text-muted-foreground">
                Sin puntos con modelo activo.
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <TowerLoadError v-else-if="error" :error="error" @retry="refresh()" />
        <Skeleton v-else class="h-40 w-full" />
      </CardContent>
    </Card>

    <Card class="gap-2 shadow-none">
      <CardHeader>
        <CardTitle class="text-base">
          Versiones de reglas
        </CardTitle>
        <p class="text-sm text-muted-foreground">
          Cada publicación de reglas crea una versión.
        </p>
      </CardHeader>
      <CardContent>
        <ul v-if="data" class="flex flex-col gap-2 text-sm">
          <li v-if="!data.rules.length" class="text-muted-foreground">
            Sin versiones de reglas.
          </li>
          <li v-for="r in data.rules" :key="r.id" class="flex items-center justify-between rounded-md border px-3 py-2">
            <span class="font-mono text-xs">{{ r.id }}</span>
            <TowerStatusMark :status="r.status === 'active' ? 'ok' : 'neutral'" :label="r.status === 'active' ? 'Activa' : 'Retirada'" />
          </li>
        </ul>
        <TowerLoadError v-else-if="error" :error="error" @retry="refresh()" />
        <Skeleton v-else class="h-24 w-full" />
      </CardContent>
    </Card>

    <Card class="gap-2 shadow-none xl:col-span-2">
      <CardHeader>
        <CardTitle class="text-base">
          Historial de modelos
        </CardTitle>
        <p class="text-sm text-muted-foreground">
          Cada hallazgo guarda la versión del modelo y de las reglas que lo detectó.
        </p>
      </CardHeader>
      <CardContent>
        <Table v-if="data">
          <TableHeader>
            <TableRow>
              <TableHead>Modelo</TableHead>
              <TableHead>Tipo</TableHead>
              <TableHead>Estado</TableHead>
              <TableHead>Activo desde</TableHead>
              <TableHead>Activo hasta</TableHead>
              <TableHead>Aprobado por BHP</TableHead>
              <TableHead>Puntos</TableHead>
              <TableHead>Notas</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="m in data.items" :key="m.id">
              <TableCell class="font-mono text-xs font-medium">
                {{ m.id }}
              </TableCell>
              <TableCell>{{ KIND[m.kind] ?? m.kind }}</TableCell>
              <TableCell><TowerStatusMark :status="statusOf(m.status).status" :label="statusOf(m.status).label" /></TableCell>
              <TableCell class="tabular-nums">
                {{ fmtDateTime(m.activeFrom) }}
              </TableCell>
              <TableCell class="tabular-nums">
                {{ fmtDateTime(m.activeTo) }}
              </TableCell>
              <TableCell>{{ m.approvedByBhp === null ? 'Sin datos' : m.approvedByBhp ? 'Sí' : 'No' }}</TableCell>
              <TableCell class="font-mono text-xs">
                {{ m.points?.join(' · ') || '—' }}
              </TableCell>
              <TableCell class="max-w-sm whitespace-normal">
                {{ m.notes }}
              </TableCell>
            </TableRow>
            <TableRow v-if="!data.items.length">
              <TableCell colspan="8" class="py-6 text-center text-muted-foreground">
                Sin modelos en el historial.
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <TowerLoadError v-else-if="error" :error="error" @retry="refresh()" />
        <Skeleton v-else class="h-40 w-full" />
      </CardContent>
    </Card>
  </div>
</template>
