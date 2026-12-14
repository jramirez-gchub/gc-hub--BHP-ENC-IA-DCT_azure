<script setup lang="ts">
import { Download, ExternalLink } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { PointsResponse } from '../../../../shared/tower'
import { CONDITION_LABELS, CONDITIONS, EVENT_TYPE_IDS, EVENT_TYPE_LABELS } from '../../../../shared/tower'
import type { ComplianceResponse, HeatRow } from '../../../../shared/tower-compliance'
import { COMPLIANCE_PERIODS, DISMISSAL_REVIEW_PCT } from '../../../../shared/tower-compliance'
import { KPI_DEFINITIONS } from '../../../utils/tower-definitions'
import { downloadText } from '../../../utils/tower-download'
import { fmtInt, fmtPct } from '../../../utils/tower-format'

definePageMeta({ title: 'Cumplimiento EPP', permission: 'tower:read' })

const route = useRoute()
const router = useRouter()
const { $api } = useNuxtApp()
const filters = useTowerFilters('7d')
// P1 links here with its own period. "Turno actual" has no analytics view: the closest period is "Hoy".
if (route.query.period === 'current_shift') await navigateTo({ path: route.path, query: { ...route.query, period: 'today' } }, { replace: true })

// ---- P6-1 analysis filters (in the URL, with the global filters)
const q = (key: string) => (typeof route.query[key] === 'string' ? (route.query[key] as string) : undefined)
const zoneId = computed(() => q('zoneIds') ?? 'all')
const typeId = computed(() => q('typeIds') ?? 'all')
const condition = computed(() => q('condition') ?? 'all')
const setFilter = (key: 'zoneIds' | 'typeIds' | 'condition', value: string) => filters.update({ [key]: value === 'all' ? undefined : value })
const toggleFilter = (key: 'zoneIds' | 'typeIds' | 'condition', value: string) => setFilter(key, q(key) === value ? 'all' : value)
const hasAnalysisFilter = computed(() => zoneId.value !== 'all' || typeId.value !== 'all' || condition.value !== 'all')

const query = computed(() => ({ ...filters.apiQuery.value, zoneIds: q('zoneIds'), typeIds: q('typeIds'), condition: q('condition') }))
const { data, status, error, refresh } = useApi<ComplianceResponse>('/api/tower/analytics/compliance', { query })
const { data: fleet } = useApi<PointsResponse>('/api/tower/points')
const { stale } = useStaleData(computed(() => data.value))
const activePoints = computed(() => (fleet.value?.items ?? []).filter(p => p.activation === 'active').map(p => ({ id: p.id, name: p.name })))

// ---- P6-2 tiles. A tile with a behaviour type applies that filter to the screen.
const TILE_TYPE: Record<string, string> = { 'IND-05': 'restricted_zone_entry', 'IND-06': 'person_vehicle_proximity' }
const tiles = computed(() => (data.value?.kpis ?? []).map((tile) => {
  const type = TILE_TYPE[tile.id]
  return type ? { ...tile, link: router.resolve({ path: route.path, query: { ...route.query, typeIds: type } }).fullPath } : tile
}))

// ---- P6-3 heat map -> P2 with zone and hour
function openCell(row: HeatRow, hour: number) {
  void navigateTo({ path: '/app/tower/alerts', query: { period: filters.period.value, from: query.value.from, to: query.value.to, shift: query.value.shift, zoneIds: row.zoneId, hour: String(hour), typeIds: q('typeIds'), condition: q('condition') } })
}

// ---- P6-4 daily chart
const dayFormat = new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', weekday: 'short', day: 'numeric' })
const dayLabels = computed(() => (data.value?.daily ?? []).map(d => dayFormat.format(new Date(`${d.date}T12:00:00Z`))))
const dailySeries = computed(() => [
  { key: 'day', label: 'Turno día', values: (data.value?.daily ?? []).map(d => d.dayRate), shape: 'circle' as const, tone: 1 as const },
  { key: 'night', label: 'Turno noche', values: (data.value?.daily ?? []).map(d => d.nightRate), shape: 'square' as const, tone: 2 as const },
])

// ---- P6-5 and P6-6
const typeMax = computed(() => Math.max(1, ...(data.value?.byType ?? []).map(t => t.count)))
const needsReview = (rate: number | null) => rate !== null && rate > DISMISSAL_REVIEW_PCT

// ---- P6-7 zone table: bar from 80 to 100 %, with the reference mark
const BAR_MIN = 80
const barPct = (rate: number | null) => (rate === null ? 0 : Math.min(100, Math.max(0, ((rate - BAR_MIN) / (100 - BAR_MIN)) * 100)))
const barTone = (rate: number | null) => (rate === null ? 'bg-status-muted' : rate >= (data.value?.reference.compliance ?? 95) ? 'bg-status-ok' : rate >= 90 ? 'bg-status-warning' : 'bg-status-critical')
const planLink = (zone: { pointId: string, zoneId: string }) => ({ path: '/app/tower/spatial', query: { pointId: zone.pointId, zoneIds: zone.zoneId, period: filters.period.value === 'custom' ? undefined : filters.period.value } })

async function exportCsv() {
  try {
    const csv = await $api<string>('/api/tower/analytics/compliance/export', { method: 'POST', query: query.value, responseType: 'text' })
    downloadText('tower-cumplimiento.csv', csv)
    toast.success('Datos agregados exportados. La exportación queda en la auditoría.')
  }
  catch {
    toast.error('No se pudo exportar. Intenta de nuevo.')
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <TowerTopBar page="Cumplimiento EPP" :envelope="data" default-period="7d" :periods="[...COMPLIANCE_PERIODS]" :points="activePoints" :stale="stale" :loading="status === 'pending'" @refresh="refresh()">
      <template #filters>
        <Select :model-value="zoneId" @update:model-value="v => setFilter('zoneIds', String(v))">
          <SelectTrigger size="sm" class="w-52" aria-label="Zona">
            <span class="text-muted-foreground">Zona</span><SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              Todas
            </SelectItem>
            <SelectItem v-for="z in data?.byZone ?? []" :key="z.zoneId" :value="z.zoneId">
              {{ z.pointId }} · {{ z.zoneName }}
            </SelectItem>
          </SelectContent>
        </Select>
        <Select :model-value="typeId" @update:model-value="v => setFilter('typeIds', String(v))">
          <SelectTrigger size="sm" class="w-52" aria-label="Tipo de EPP o conducta">
            <span class="text-muted-foreground">Tipo</span><SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              Todos
            </SelectItem>
            <SelectItem v-for="t in EVENT_TYPE_IDS" :key="t" :value="t">
              <span class="flex items-center gap-2">
                <TowerEventTypeIcon :type-id="t" />
                {{ EVENT_TYPE_LABELS[t] }}
              </span>
            </SelectItem>
          </SelectContent>
        </Select>
        <Select :model-value="condition" @update:model-value="v => setFilter('condition', String(v))">
          <SelectTrigger size="sm" class="w-52" aria-label="Condición de captura">
            <span class="text-muted-foreground">Condición</span><SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              Todas
            </SelectItem>
            <SelectItem v-for="c in CONDITIONS" :key="c" :value="c">
              {{ CONDITION_LABELS[c] }}
            </SelectItem>
          </SelectContent>
        </Select>
        <Button v-if="hasAnalysisFilter" variant="ghost" size="sm" @click="filters.update({ zoneIds: undefined, typeIds: undefined, condition: undefined })">
          Limpiar filtros
        </Button>
      </template>
    </TowerTopBar>

    <div class="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 class="text-xl font-semibold">
          Cumplimiento EPP y conductas
        </h2>
        <p class="text-sm text-muted-foreground">
          <template v-if="data">
            {{ data.period.label }} ·
          </template>
          Agregado por zona, turno, hora y condición. Esta pantalla no tiene datos por persona.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled title="Por definir: depende de la decisión sobre Power BI (VIS-06).">
          <ExternalLink class="size-4" /> Abrir en Power BI
        </Button>
        <Button variant="outline" size="sm" :disabled="!data" data-testid="compliance-export" @click="exportCsv">
          <Download class="size-4" /> Exportar CSV
        </Button>
      </div>
    </div>
    <TowerStaleBanner v-if="data && stale" :data-as-of="data.dataAsOf" />

    <Card v-if="error && !data" class="shadow-none">
      <CardContent class="py-6">
        <TowerLoadError :error="error" :loading="status === 'pending'" @retry="refresh()" />
      </CardContent>
    </Card>

    <template v-else>
      <section aria-label="Indicadores del período" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <template v-if="data">
          <TowerKpiTile v-for="tile in tiles" :key="tile.id" :tile="tile" :definition="KPI_DEFINITIONS[tile.id]" />
        </template>
        <template v-else>
          <Skeleton v-for="i in 6" :key="i" class="h-28" />
        </template>
      </section>

      <Card class="gap-3 shadow-none">
        <CardHeader>
          <CardTitle class="text-base">
            Incumplimiento por zona y hora
          </CardTitle>
          <p class="text-sm text-muted-foreground">
            Porcentaje de observaciones con incumplimiento. Un tono más intenso indica más incumplimiento. Turno día 08:00–20:00.
          </p>
        </CardHeader>
        <CardContent>
          <TowerHeatmap v-if="data?.heatmap.rows.length" :rows="data.heatmap.rows" :bins="data.heatmap.bins" :min-observations="data.heatmap.minObservations" @cell="openCell" />
          <p v-else-if="data" class="py-8 text-center text-sm text-muted-foreground">
            Sin zonas con regla de EPP para estos filtros.
          </p>
          <Skeleton v-else class="h-52 w-full" />
        </CardContent>
      </Card>

      <div class="grid gap-4 xl:grid-cols-3">
        <Card class="gap-3 shadow-none">
          <CardHeader>
            <CardTitle class="text-base">
              Cumplimiento diario por turno
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              Casco y chaleco · {{ data?.reference.label ?? 'referencia 95 %' }}
            </p>
          </CardHeader>
          <CardContent>
            <TowerSeriesChart
              v-if="data?.daily.length"
              title="Cumplimiento diario por turno"
              :labels="dayLabels"
              :series="dailySeries"
              :reference="{ value: data.reference.compliance, label: `ref. ${data.reference.compliance} %` }"
            />
            <Skeleton v-else class="h-52 w-full" />
          </CardContent>
        </Card>

        <Card class="gap-3 shadow-none">
          <CardHeader>
            <CardTitle class="text-base">
              Hallazgos por tipo
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              Total del período. Un clic filtra la pantalla por el tipo.
            </p>
          </CardHeader>
          <CardContent>
            <ul v-if="data" class="flex flex-col gap-1">
              <li v-for="t in data.byType" :key="t.typeId">
                <button
                  type="button"
                  class="grid w-full grid-cols-[minmax(0,1.3fr)_minmax(0,1.6fr)_3rem] items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  :class="typeId === t.typeId && 'bg-muted'"
                  :aria-pressed="typeId === t.typeId"
                  :data-testid="`type-${t.typeId}`"
                  @click="toggleFilter('typeIds', t.typeId)"
                >
                  <span class="min-w-0">
                    <span class="block leading-snug">{{ t.label }}</span>
                    <span v-if="t.severity !== 'critical'" class="text-xs text-muted-foreground">No crítico</span>
                  </span>
                  <span class="h-2.5 rounded-sm bg-muted">
                    <span class="block h-full min-w-0.5 rounded-sm bg-series-1" :style="{ width: `${(t.count / typeMax) * 100}%` }" />
                  </span>
                  <span class="text-right font-medium tabular-nums">{{ fmtInt(t.count) }}</span>
                </button>
              </li>
            </ul>
            <Skeleton v-else class="h-52 w-full" />
          </CardContent>
        </Card>

        <Card class="gap-3 shadow-none">
          <CardHeader>
            <CardTitle class="text-base">
              Por condición de captura
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              Un descarte alto indica que el modelo o la regla necesita un ajuste.
            </p>
          </CardHeader>
          <CardContent>
            <ul v-if="data" class="flex flex-col gap-1">
              <li v-for="c in data.byCondition" :key="c.condition">
                <button
                  type="button"
                  class="grid w-full grid-cols-[minmax(0,1.2fr)_3rem_minmax(0,1.4fr)] items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  :class="condition === c.condition && 'bg-muted'"
                  :aria-pressed="condition === c.condition"
                  :data-testid="`condition-${c.condition}`"
                  @click="toggleFilter('condition', c.condition)"
                >
                  <span class="min-w-0">
                    <span class="block truncate">{{ c.label }}</span>
                    <span v-if="needsReview(c.dismissedRate)" class="text-xs font-medium text-status-warning">Revisar modelo o regla</span>
                  </span>
                  <span class="text-right font-medium tabular-nums">{{ fmtInt(c.findings) }}</span>
                  <span class="flex items-center gap-2">
                    <span class="h-2.5 flex-1 rounded-sm bg-muted">
                      <span class="block h-full rounded-sm" :class="needsReview(c.dismissedRate) ? 'bg-status-warning' : 'bg-status-muted'" :style="{ width: `${Math.min(100, (c.dismissedRate ?? 0) * 4)}%` }" />
                    </span>
                    <span class="w-14 text-right text-xs tabular-nums">{{ fmtPct(c.dismissedRate) }}</span>
                  </span>
                </button>
              </li>
            </ul>
            <Skeleton v-else class="h-52 w-full" />
            <p class="mt-2 text-xs text-muted-foreground">
              Columnas: hallazgos y porcentaje de descartados entre los revisados. La marca aparece sobre {{ DISMISSAL_REVIEW_PCT }} %.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card class="gap-2 shadow-none">
        <CardHeader class="flex flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle class="text-base">
              Comparación por zona
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              De menor a mayor cumplimiento. No existe una vista por persona.
            </p>
          </div>
          <TowerStatusBadge tone="muted" label="Agregación: zona · turno · hora" />
        </CardHeader>
        <CardContent>
          <Table v-if="data">
            <TableHeader>
              <TableRow>
                <TableHead>Zona</TableHead>
                <TableHead>Cumplimiento</TableHead>
                <TableHead>Tendencia 7 días</TableHead>
                <TableHead class="text-right">
                  Observaciones
                </TableHead>
                <TableHead class="text-right">
                  Incumplimientos
                </TableHead>
                <TableHead class="text-right">
                  Ingresos restringidos del punto
                </TableHead>
                <TableHead><span class="sr-only">Acción</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="z in data.byZone" :key="z.zoneId" :class="zoneId === z.zoneId && 'bg-muted/60'" :data-testid="`zone-${z.zoneId}`">
                <TableCell>
                  <span class="font-mono text-xs">{{ z.pointId }}</span> · {{ z.zoneName }}
                </TableCell>
                <TableCell>
                  <span class="flex items-center gap-2">
                    <span class="relative h-2.5 w-28 rounded-sm bg-muted" aria-hidden="true">
                      <span class="block h-full rounded-sm" :class="barTone(z.complianceRate)" :style="{ width: `${barPct(z.complianceRate)}%` }" />
                      <span class="absolute -top-1 h-4.5 w-0.5 bg-foreground" :style="{ left: `${barPct(data.reference.compliance)}%` }" />
                    </span>
                    <span class="font-medium tabular-nums">{{ fmtPct(z.complianceRate) }}</span>
                  </span>
                </TableCell>
                <TableCell>
                  <span class="inline-block" :title="z.trend.map(v => fmtPct(v)).join(' · ')"><TowerSparkline :values="z.trend" :width="110" :height="26" /></span>
                  <span class="sr-only">{{ z.trend.map(v => fmtPct(v)).join(', ') }}</span>
                </TableCell>
                <TableCell class="text-right tabular-nums">
                  {{ fmtInt(z.observations) }}
                </TableCell>
                <TableCell class="text-right tabular-nums">
                  {{ fmtInt(z.nonCompliance) }}
                </TableCell>
                <TableCell class="text-right tabular-nums">
                  {{ fmtInt(z.restrictedEntriesAtPoint) }}
                </TableCell>
                <TableCell class="text-right">
                  <Button as-child variant="ghost" size="sm">
                    <NuxtLink :to="planLink(z)" :aria-label="`Ver ${z.zoneName} en el plano`">
                      Ver en plano
                    </NuxtLink>
                  </Button>
                </TableCell>
              </TableRow>
              <TableRow v-if="!data.byZone.length">
                <TableCell colspan="7" class="py-8 text-center text-muted-foreground">
                  Sin zonas dentro de tu alcance.
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Skeleton v-else class="h-40 w-full" />
          <p class="mt-2 text-xs text-muted-foreground">
            La marca vertical es la referencia de {{ data?.reference.compliance ?? 95 }} %. La barra muestra el rango {{ BAR_MIN }}–100 %.
          </p>
        </CardContent>
      </Card>
    </template>
  </div>
</template>
