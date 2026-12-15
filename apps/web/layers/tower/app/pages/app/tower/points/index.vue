<script setup lang="ts">
import { Download, Plus } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { IncidentsResponse, MaintenanceResponse, PointRow, PointsResponse, PointStatus } from '../../../../../shared/tower'
import { POINT_STATUS_LABELS, POINT_STATUSES } from '../../../../../shared/tower'
import { KPI_DEFINITIONS } from '../../../../utils/tower-definitions'
import { downloadText } from '../../../../utils/tower-download'
import { fmtDateTime, fmtInt, fmtPct, fmtTime } from '../../../../utils/tower-format'

definePageMeta({ title: 'Flota de puntos', permission: 'tower:read' })

const route = useRoute()
const router = useRouter()
const { can } = useCan()
const { $api } = useNuxtApp()
const { wall } = useWallMode('/app/tower')

const { data, status, error, refresh } = useApi<PointsResponse>('/api/tower/points')
const { data: incidents, refresh: refreshIncidents } = useApi<IncidentsResponse>('/api/tower/incidents')
const { data: maintenance } = useApi<MaintenanceResponse>('/api/tower/maintenance')
const { stale } = useStaleData(computed(() => data.value))
const { isReal, isDimmed } = useRealPoints(computed(() => data.value))

// Telemetry every 60 s (P4 refresh rule).
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => (timer = setInterval(() => void refresh(), 60_000)))
onBeforeUnmount(() => clearInterval(timer))
useTowerStream({ 'point.status': () => void refresh() })

// Status filter. P1 health rows link here with ?component=.
const COMPONENT_STATUS: Record<string, PointStatus> = { link: 'offline', cameras: 'offline', energy: 'attention' }
const statusFilter = computed<PointStatus | 'all'>(() => {
  const s = route.query.status
  if (typeof s === 'string' && (POINT_STATUSES as readonly string[]).includes(s)) return s as PointStatus
  const c = route.query.component
  return typeof c === 'string' && COMPONENT_STATUS[c] ? COMPONENT_STATUS[c] : 'all'
})
const setStatus = (value: string) => router.replace({ query: value === 'all' ? {} : { status: value } })

type SortKey = 'id' | 'status' | 'battery' | 'availability'
const sortKey = ref<SortKey>('id')
const STATUS_ORDER: Record<PointStatus, number> = { offline: 0, attention: 1, maintenance: 2, relocating: 3, operating: 4, not_activated: 5 }
const rows = computed(() => {
  const items = (data.value?.items ?? []).filter(p => statusFilter.value === 'all' || p.status === statusFilter.value)
  const by: Record<SortKey, (a: PointRow, b: PointRow) => number> = {
    id: (a, b) => a.id.localeCompare(b.id),
    status: (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status],
    battery: (a, b) => (a.energy?.batterySocPct ?? 999) - (b.energy?.batterySocPct ?? 999),
    availability: (a, b) => (a.availabilityMonthPct ?? 999) - (b.availabilityMonthPct ?? 999),
  }
  // Real points first, then the chosen order (the sort is stable).
  return [...items].sort(by[sortKey.value]).sort((a, b) => Number(isReal(b.id)) - Number(isReal(a.id)))
})
const activePoints = computed(() => (data.value?.items ?? []).filter(p => p.status !== 'not_activated'))
const openIncidents = computed(() => (incidents.value?.items ?? []).filter(i => i.status !== 'resolved'))

const tone = (s: PointStatus) => ({ operating: 'ok', attention: 'warning', offline: 'critical', maintenance: 'warning', relocating: 'muted', not_activated: 'muted' } as const)[s]
const open = (p: PointRow) => p.status !== 'not_activated' && navigateTo(`/app/tower/points/${p.id}`)

function slaLeft(dueAt: string): string {
  const ms = Date.parse(dueAt) - Date.parse(data.value?.generatedAt ?? new Date().toISOString())
  if (ms <= 0) return 'SLA vencido'
  const h = Math.floor(ms / 3_600_000)
  const m = Math.round((ms % 3_600_000) / 60_000)
  return `${h} h ${m} min`
}

async function exportCsv() {
  try {
    const csv = await $api<string>('/api/tower/points/export', { method: 'POST', responseType: 'text' })
    downloadText('tower-flota.csv', csv)
    toast.success('Tabla exportada. La exportación queda en la auditoría.')
  }
  catch {
    toast.error('No se pudo exportar la tabla.')
  }
}
const incidentOpen = ref(false)
</script>

<template>
  <div class="flex flex-col gap-4">
    <TowerTopBar page="Flota" :envelope="data" :periods="[]" :show-shift="false" :stale="stale" :loading="status === 'pending'" @refresh="refresh(); refreshIncidents()" />
    <h2 class="text-xl font-semibold" :class="wall && 'text-3xl'">
      Flota de puntos de monitoreo
    </h2>
    <TowerStaleBanner v-if="data && stale" :data-as-of="data.dataAsOf" />

    <section aria-label="Indicadores de flota" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
      <template v-if="data">
        <TowerKpiTile v-for="tile in data.kpis" :key="tile.id" :tile="tile" :definition="KPI_DEFINITIONS[tile.id]" />
      </template>
      <TowerLoadError v-else-if="error" class="sm:col-span-2 lg:col-span-3 2xl:col-span-6" :error="error" :loading="status === 'pending'" @retry="refresh()" />
      <template v-else>
        <Skeleton v-for="i in 6" :key="i" class="h-28" />
      </template>
    </section>

    <Card class="gap-2 shadow-none">
      <CardHeader class="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle class="text-base">
          Tabla de flota
        </CardTitle>
        <div class="flex flex-wrap items-center gap-2">
          <Select :model-value="statusFilter" @update:model-value="v => setStatus(String(v))">
            <SelectTrigger size="sm" class="w-44" aria-label="Estado">
              <span class="text-muted-foreground">Estado</span><SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">
                Todos
              </SelectItem>
              <SelectItem v-for="s in POINT_STATUSES" :key="s" :value="s">
                {{ POINT_STATUS_LABELS[s] }}
              </SelectItem>
            </SelectContent>
          </Select>
          <Select v-model="sortKey">
            <SelectTrigger size="sm" class="w-44" aria-label="Orden">
              <span class="text-muted-foreground">Orden</span><SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="id">
                Punto
              </SelectItem>
              <SelectItem value="status">
                Estado
              </SelectItem>
              <SelectItem value="battery">
                Batería
              </SelectItem>
              <SelectItem value="availability">
                Disponibilidad
              </SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" @click="exportCsv">
            <Download class="size-4" /> Exportar CSV
          </Button>
        </div>
      </CardHeader>
      <CardContent class="px-0">
        <TowerLoadError v-if="error && !data" class="mx-4" :error="error" :loading="status === 'pending'" @retry="refresh()" />
        <p v-else-if="data && !activePoints.length" class="px-4 pb-2 text-sm text-muted-foreground">
          No hay puntos activados dentro de tu alcance.
        </p>
        <Table v-if="!(error && !data)" data-testid="fleet-table">
          <TableHeader>
            <TableRow>
              <TableHead class="pl-4">
                Punto
              </TableHead>
              <TableHead>Estado</TableHead>
              <TableHead class="max-md:hidden">
                Cámaras
              </TableHead>
              <TableHead class="max-md:hidden">
                Enlace
              </TableHead>
              <TableHead>Batería</TableHead>
              <TableHead class="max-lg:hidden">
                Autonomía
              </TableHead>
              <TableHead class="max-lg:hidden">
                Borde
              </TableHead>
              <TableHead class="max-md:hidden">
                Última señal
              </TableHead>
              <TableHead class="pr-4 max-md:hidden">
                Disp. mes
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="p in rows" :key="p.id" :class="[p.status !== 'not_activated' && 'cursor-pointer', p.status !== 'not_activated' && isDimmed(p.id) && 'opacity-60']" :data-real="isReal(p.id) ? 'true' : undefined" @click="open(p)">
              <TableCell class="pl-4">
                <span class="font-mono text-xs">{{ p.id }}</span>
                <span class="block max-w-48 truncate text-xs text-muted-foreground">{{ p.name ?? 'Sin activar' }}</span>
                <TowerRealBadge v-if="isReal(p.id)" class="mt-0.5" />
                <TowerStatusBadge v-else-if="isDimmed(p.id) && p.status !== 'not_activated'" class="mt-0.5" tone="simulated" label="Datos simulados" />
              </TableCell>
              <TableCell>
                <TowerStatusBadge :tone="tone(p.status)" :label="POINT_STATUS_LABELS[p.status]" />
                <span v-if="p.statusReason && p.status !== 'not_activated'" class="mt-0.5 block max-w-56 truncate text-xs text-muted-foreground" :title="p.statusReason">{{ p.statusReason }}</span>
              </TableCell>
              <template v-if="p.status === 'not_activated'">
                <TableCell colspan="7" class="text-xs whitespace-normal text-muted-foreground">
                  Sin telemetría. Punto sin activar: solo informa su inventario.
                </TableCell>
              </template>
              <template v-else>
                <TableCell class="tabular-nums max-md:hidden">
                  {{ p.cameras?.online ?? '—' }} / {{ p.cameras?.total ?? 4 }}
                </TableCell>
                <TableCell class="max-md:hidden">
                  {{ p.status === 'offline' ? 'Sin enlace' : p.link?.label ?? 'Sin datos' }}
                  <span v-if="p.link?.latencyMs !== null && p.link?.latencyMs !== undefined" class="text-xs text-muted-foreground"> · {{ p.link.latencyMs }} ms</span>
                </TableCell>
                <TableCell class="tabular-nums" :class="(p.energy?.batterySocPct ?? 100) < 25 && 'text-status-warning'">
                  {{ p.energy?.batterySocPct === null || p.energy?.batterySocPct === undefined ? '—' : `${p.energy.batterySocPct} %` }}
                </TableCell>
                <TableCell class="tabular-nums max-lg:hidden">
                  <span v-if="p.energy?.autonomyDays !== null && p.energy?.autonomyDays !== undefined">{{ p.energy.autonomyDays }} días</span>
                  <span v-else class="text-muted-foreground" title="La autonomía estimada no tiene fuente en el contrato todavía (TBD-05).">Sin datos</span>
                </TableCell>
                <TableCell class="tabular-nums max-lg:hidden">
                  {{ p.edge?.tempC ?? '—' }} °C · {{ p.edge?.inferenceFps ?? '—' }} fps
                </TableCell>
                <TableCell class="tabular-nums max-md:hidden">
                  {{ fmtTime(p.lastSignalAt) }}
                  <span v-if="p.queuedEvents" class="block text-xs text-status-warning">{{ p.queuedEvents }} en cola</span>
                </TableCell>
                <TableCell class="pr-4 tabular-nums max-md:hidden" :class="(p.availabilityMonthPct ?? 100) < 95 && 'text-status-critical'">
                  {{ fmtPct(p.availabilityMonthPct) }}
                </TableCell>
              </template>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card class="gap-3 shadow-none">
      <CardHeader>
        <CardTitle class="text-base">
          Última imagen de cada punto
        </CardTitle>
      </CardHeader>
      <CardContent class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <NuxtLink v-for="p in activePoints" :key="p.id" :to="`/app/tower/points/${p.id}`" class="group overflow-hidden rounded-[10px] border" :class="isDimmed(p.id) && 'opacity-60'">
          <img
            v-if="p.lastSnapshot"
            :src="p.lastSnapshot.url"
            :alt="`Último snapshot anonimizado de ${p.id}`"
            loading="lazy"
            class="aspect-video w-full object-cover"
            :class="p.lastSnapshot.stale && 'opacity-50 grayscale'"
          >
          <div v-else class="flex aspect-video w-full items-center justify-center bg-muted text-sm text-muted-foreground">
            Sin imagen
          </div>
          <div class="flex items-center justify-between px-3 py-2 text-xs">
            <span class="font-medium">{{ p.id }} · {{ p.lastSnapshot?.cameraId.split('-').slice(2).join('-') }}<template v-if="isReal(p.id)"> · Datos reales · ZED Box</template></span>
            <span :class="p.lastSnapshot?.stale ? 'text-status-warning' : 'text-muted-foreground'">
              {{ p.lastSnapshot?.stale ? 'Imagen antigua · ' : '' }}{{ fmtTime(p.lastSnapshot?.at) }}
            </span>
          </div>
        </NuxtLink>
      </CardContent>
    </Card>

    <div class="grid gap-4 lg:grid-cols-2">
      <Card class="gap-2 shadow-none">
        <CardHeader class="flex flex-row items-center justify-between">
          <CardTitle class="text-base">
            Incidentes técnicos abiertos
          </CardTitle>
          <Button v-if="can('tower-incidents:write')" size="sm" variant="outline" @click="incidentOpen = true">
            <Plus class="size-4" /> Registrar incidente
          </Button>
        </CardHeader>
        <CardContent class="flex flex-col gap-2">
          <p v-if="!openIncidents.length" class="text-sm text-muted-foreground">
            Sin incidentes abiertos.
          </p>
          <details v-for="i in openIncidents" :key="i.id" class="rounded-md border px-3 py-2">
            <summary class="flex cursor-pointer flex-wrap items-center gap-2 text-sm">
              <span class="font-mono text-xs">{{ i.id }}</span>
              <span class="font-medium">{{ i.title }}</span>
              <span class="text-muted-foreground">{{ i.pointId }} · {{ i.componentLabel }}</span>
              <TowerStatusBadge class="ml-auto" :tone="i.slaAtRisk ? 'warning' : 'neutral'" :label="`Resolución: ${slaLeft(i.sla.resolutionDueAt)}`" />
            </summary>
            <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 text-xs">
              <dt class="text-muted-foreground">
                Apertura
              </dt><dd>{{ fmtDateTime(i.openedAt) }}</dd>
              <dt class="text-muted-foreground">
                Responsable
              </dt><dd>{{ i.assignee?.name ?? 'Sin asignar' }}</dd>
              <dt class="text-muted-foreground">
                Causa
              </dt><dd>{{ i.rootCause ?? i.note ?? 'En análisis' }}</dd>
              <dt class="text-muted-foreground">
                Acción
              </dt><dd>{{ i.correctiveAction ?? 'Por definir' }}</dd>
              <dt class="text-muted-foreground">
                SLA
              </dt><dd>Respuesta {{ i.sla.responseMinutes }} min · resolución {{ fmtInt(i.sla.resolutionMinutes / 60) }} h · propuesta ({{ i.sla.tbdId }})</dd>
            </dl>
          </details>
        </CardContent>
      </Card>

      <Card class="gap-2 shadow-none">
        <CardHeader>
          <CardTitle class="text-base">
            Mantenciones programadas
          </CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-2">
          <p v-if="maintenance && !maintenance.items.length" class="text-sm text-muted-foreground">
            Sin mantenciones programadas.
          </p>
          <details v-for="m in maintenance?.items ?? []" :key="m.id" class="rounded-md border px-3 py-2">
            <summary class="flex cursor-pointer flex-wrap items-center gap-2 text-sm">
              <span class="font-mono text-xs">{{ m.pointId }}</span>
              <span class="font-medium">{{ m.title }}</span>
              <span class="ml-auto text-xs text-muted-foreground tabular-nums">{{ fmtDateTime(m.start) }} – {{ fmtTime(m.end) }}</span>
            </summary>
            <p class="mt-2 text-xs text-muted-foreground">
              {{ m.impact }} {{ m.excludedFromAvailability ? 'No cuenta como indisponibilidad.' : '' }}
            </p>
          </details>
        </CardContent>
      </Card>
    </div>

    <TowerIncidentDialog v-model:open="incidentOpen" :points="activePoints" @created="refreshIncidents(); refresh()" />
  </div>
</template>
