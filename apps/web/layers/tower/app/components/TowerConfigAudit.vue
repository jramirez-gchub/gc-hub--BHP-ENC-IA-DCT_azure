<script setup lang="ts">
import { Download } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { AuditResponse, AuditRow } from '../../shared/tower-config'
import { downloadText } from '../utils/tower-download'
import { fmtDateTime, fmtInt } from '../utils/tower-format'

/** P9 · Auditoría: accesses, evidence views, exports, PTZ and configuration changes (PR-4, DAT-11). */
const route = useRoute()
const router = useRouter()
const { $api } = useNuxtApp()

const q = (key: string) => (typeof route.query[key] === 'string' ? (route.query[key] as string) : undefined)
const action = computed(() => q('action') ?? 'all')
const user = computed(() => q('user') ?? 'all')
const result = computed(() => q('result') ?? 'all')
const page = computed(() => Math.max(1, Number(q('page') ?? 1) || 1))
const set = (key: string, value: string) => router.replace({ query: { ...route.query, [key]: value === 'all' ? undefined : value, page: undefined } })
const setPage = (value: number) => router.replace({ query: { ...route.query, page: value > 1 ? String(value) : undefined } })

const filters = computed(() => ({ action: q('action'), user: q('user'), result: q('result') }))
const query = computed(() => ({ ...filters.value, page: page.value, pageSize: 25 }))
const { data, error, refresh } = useApi<AuditResponse>('/api/tower/audit', { query })
const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / 25)))
const hasFilter = computed(() => action.value !== 'all' || user.value !== 'all' || result.value !== 'all')

const ROLE_LABELS: Record<string, string> = { admin: 'Administrador', analyst: 'Analista', viewer: 'Lector' }
const roleText = (role: string) => role.split(',').map(r => ROLE_LABELS[r] ?? r).join(', ')
const targetText = (row: AuditRow) => (row.target ? `${row.target.code ?? row.target.id}${row.target.version !== undefined ? ` · v${row.target.version}` : ''}${row.target.exportId ? ` · ${row.target.exportId}` : ''}${row.target.verificationCode ? ` · verificación ${row.target.verificationCode}` : ''}` : '—')

async function exportCsv() {
  try {
    const csv = await $api<string>('/api/tower/audit/export', { method: 'POST', query: filters.value, responseType: 'text' })
    downloadText('tower-auditoria.csv', csv)
    toast.success('Auditoría exportada con los filtros actuales. La exportación queda en la auditoría.')
  }
  catch {
    toast.error('No se pudo exportar la auditoría.')
  }
}
</script>

<template>
  <Card class="gap-2 shadow-none">
    <CardHeader class="flex flex-row flex-wrap items-start justify-between gap-2">
      <div>
        <CardTitle class="text-base">
          Auditoría
        </CardTitle>
        <p class="text-sm text-muted-foreground">
          Accesos, vistas de evidencia, exportaciones, PTZ y cambios de configuración.
          <template v-if="data">
            {{ fmtInt(data.total) }} registros.
          </template>
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <Select :model-value="action" @update:model-value="v => set('action', String(v))">
          <SelectTrigger size="sm" class="w-60" aria-label="Acción">
            <span class="text-muted-foreground">Acción</span><SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              Todas
            </SelectItem>
            <SelectItem v-for="a in data?.actions ?? []" :key="a.id" :value="a.id">
              {{ a.label }}
            </SelectItem>
          </SelectContent>
        </Select>
        <Select :model-value="user" @update:model-value="v => set('user', String(v))">
          <SelectTrigger size="sm" class="w-56" aria-label="Usuario">
            <span class="text-muted-foreground">Usuario</span><SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              Todos
            </SelectItem>
            <SelectItem v-for="u in data?.users ?? []" :key="u.sub" :value="u.sub">
              {{ u.name }}
            </SelectItem>
          </SelectContent>
        </Select>
        <Select :model-value="result" @update:model-value="v => set('result', String(v))">
          <SelectTrigger size="sm" class="w-44" aria-label="Resultado">
            <span class="text-muted-foreground">Resultado</span><SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              Todos
            </SelectItem>
            <SelectItem value="ok">
              Correcto
            </SelectItem>
            <SelectItem value="denied">
              Denegado
            </SelectItem>
          </SelectContent>
        </Select>
        <Button v-if="hasFilter" variant="ghost" size="sm" @click="router.replace({ query: {} })">
          Limpiar filtros
        </Button>
        <Button variant="outline" size="sm" :disabled="!data" data-testid="audit-export" @click="exportCsv">
          <Download class="size-4" /> Exportar CSV
        </Button>
      </div>
    </CardHeader>
    <CardContent>
      <TowerLoadError v-if="error && error.statusCode !== 403" :error="error" @retry="refresh()" />
      <p v-else-if="error" class="py-8 text-center text-sm text-muted-foreground">
        No tienes permiso para ver la auditoría.
      </p>
      <Table v-else-if="data">
        <TableHeader>
          <TableRow>
            <TableHead>Fecha y hora</TableHead>
            <TableHead>Acción</TableHead>
            <TableHead>Usuario</TableHead>
            <TableHead>Rol</TableHead>
            <TableHead>Objeto</TableHead>
            <TableHead>Motivo</TableHead>
            <TableHead>Resultado</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="row in data.items" :key="row.id" data-testid="audit-row">
            <TableCell class="tabular-nums">
              {{ fmtDateTime(row.at) }}
            </TableCell>
            <TableCell>
              {{ row.actionLabel }}
              <TowerStatusBadge v-if="row.source === 'seed'" class="ml-1" tone="simulated" label="historial simulado" data-testid="audit-seed-tag" />
            </TableCell>
            <TableCell>{{ row.user.name }}</TableCell>
            <TableCell><TowerStatusBadge tone="muted" :label="roleText(row.role)" /></TableCell>
            <TableCell class="font-mono text-xs">
              {{ targetText(row) }}
            </TableCell>
            <TableCell class="max-w-xs whitespace-normal">
              {{ row.reason ?? '—' }}
            </TableCell>
            <TableCell><TowerStatusMark :status="row.result === 'ok' ? 'ok' : 'critical'" :label="row.result === 'ok' ? 'Correcto' : 'Denegado'" /></TableCell>
          </TableRow>
          <TableRow v-if="!data.items.length">
            <TableCell colspan="7" class="py-8 text-center text-muted-foreground">
              Sin registros para estos filtros.
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <Skeleton v-else class="h-96 w-full" />
      <div v-if="data" class="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p class="text-xs text-muted-foreground">
          Página {{ page }} de {{ pages }}. La exportación tiene las mismas columnas y los mismos filtros, más la columna "origen".
          Una fila "historial simulado" viene de la semilla de desarrollo: no es una acción de esta plataforma.
        </p>
        <div class="flex gap-2">
          <Button variant="outline" size="sm" :disabled="page <= 1" @click="setPage(page - 1)">
            Anterior
          </Button>
          <Button variant="outline" size="sm" :disabled="page >= pages" @click="setPage(page + 1)">
            Siguiente
          </Button>
        </div>
      </div>
    </CardContent>
  </Card>
</template>
