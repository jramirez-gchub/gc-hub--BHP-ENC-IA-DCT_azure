<script setup lang="ts">
import { ArrowUpRight, ChevronLeft, ChevronRight, Download } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { BusinessKpi, KpisResponse, LatencyBucket, PerformanceKpi } from '../../../../shared/tower-kpis'
import { countByStatus, kpiMargin, MONTH } from '../../../../shared/tower-kpis'
import { downloadText } from '../../../utils/tower-download'
import { fmtDateTime, fmtInt, fmtPct } from '../../../utils/tower-format'

definePageMeta({ title: 'Desempeño del servicio', permission: 'tower:read' })

const route = useRoute()
const router = useRouter()
const { $api } = useNuxtApp()

// ---- P7-1 month (in the URL). Without a month, the server sends the newest one.
const month = computed(() => (typeof route.query.month === 'string' && MONTH.test(route.query.month) ? route.query.month : undefined))
const query = computed(() => ({ month: month.value }))
const { data, status, error, refresh } = useApi<KpisResponse>('/api/tower/kpis', { query })
const { stale } = useStaleData(computed(() => data.value))

const monthFormat = new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', month: 'long', year: 'numeric' })
const monthLabel = (m: string) => {
  const text = monthFormat.format(new Date(`${m}-15T12:00:00Z`))
  return text.charAt(0).toUpperCase() + text.slice(1)
}
const setMonth = (m: string) => router.replace({ query: { ...route.query, month: m } })
// `months` is newest first: the next index is the previous month.
const index = computed(() => data.value?.months.indexOf(data.value.month) ?? -1)
const older = computed(() => data.value?.months[index.value + 1])
const newer = computed(() => (index.value > 0 ? data.value?.months[index.value - 1] : undefined))

// ---- summary and tables
const counts = computed(() => countByStatus(data.value?.performance ?? []))
const withStatus = computed(() => counts.value.ok + counts.value.warning + counts.value.critical)
const ids = (s: 'warning' | 'critical' | 'tbd' | 'no_data') => [...new Set((data.value?.performance ?? []).filter(k => k.status === s).map(k => k.id))].join(' · ')
const withoutValue = computed(() => (data.value?.performance ?? []).filter(k => k.status === 'tbd' || k.status === 'no_data').length)

type AnyKpi = PerformanceKpi | BusinessKpi
function valueText(k: AnyKpi): string {
  if ('valueText' in k && k.valueText) return k.valueText
  if (k.status === 'no_data') return 'Sin datos'
  if (k.value === null) return '—'
  if (k.unit === 'percent') return fmtPct(k.value)
  if (k.unit === 'seconds') return `${fmtInt(k.value)} s`
  if (k.unit === 'minutes') return `${fmtInt(k.value)} min`
  return fmtInt(k.value)
}
function marginText(k: AnyKpi): { text: string, good: boolean } | null {
  // A KPI with two targets shows the margin of the target that fails (KPI-16: maximum data age).
  if ('target2' in k && k.target2 !== undefined && k.value2 !== undefined && k.value2 !== null && k.value2 > k.target2) {
    return { text: `+${fmtInt(k.value2 - k.target2)} min`, good: false }
  }
  const m = kpiMargin(k)
  if (!m) return null
  const sign = m.delta > 0 ? '+' : m.delta < 0 ? '−' : '±'
  const amount = Math.abs(m.delta).toLocaleString('es-CL', { maximumFractionDigits: 1 })
  return { text: `${sign}${amount}${k.unit === 'percent' ? ' pts' : ''}`, good: m.lowerIsBetter ? m.delta <= 0 : m.delta >= 0 }
}
function subText(k: PerformanceKpi): string {
  const parts: string[] = []
  if (k.status === 'no_data' && k.noDataReason) return k.noDataReason
  if (k.detail?.length) parts.push(k.detail.join(', '))
  if (k.medianSeconds !== undefined) parts.push(`mediana ${k.medianSeconds} s · p95 ${k.p95Seconds} s · ${fmtInt(k.events)} eventos`)
  if (k.value2 !== undefined && k.value2 !== null) parts.push(`edad máxima del dato ${k.value2} min${k.target2 ? ` · meta ${k.target2} min` : ''}`)
  if (k.source?.startsWith('campaign:')) parts.push(`campaña ${k.source.slice(9)}`)
  if (k.note) parts.push(k.note)
  return parts.join(' · ')
}
const rowKey = (k: PerformanceKpi) => k.key ?? k.id

// ---- evidence panel (P7-2 "Ver")
const selected = ref<AnyKpi | null>(null)
const evidenceOpen = computed({ get: () => selected.value !== null, set: (open) => { if (!open) selected.value = null } })
const monthQuery = computed(() => ({ period: 'custom', from: data.value?.period.from, to: data.value?.period.to }))
const evidenceLinks = computed(() => {
  const k = selected.value
  if (!k || !data.value) return []
  const links: { label: string, to: Record<string, unknown> }[] = []
  if (k.id === 'KPI-15') links.push({ label: `Ver los ${fmtInt(data.value.latency.late)} eventos fuera de plazo en Alertas`, to: { path: '/app/tower/alerts', query: { ...monthQuery.value, severity: 'critical', latencyFrom: data.value.latency.thresholdSeconds, sort: 'latency_desc' } } })
  if (k.id === 'KPI-12') links.push({ label: 'Ver los hallazgos descartados en Alertas', to: { path: '/app/tower/alerts', query: { ...monthQuery.value, review: 'dismissed' } } })
  if (k.id === 'KPI-11' || k.id === 'KPI-04' || k.id === 'KPI-07') links.push({ label: 'Abrir la flota de puntos', to: { path: '/app/tower/points' } })
  if (k.id === 'KPI-05') links.push({ label: 'Abrir los reportes', to: { path: '/app/tower/reports' } })
  return links
})

// ---- P7-3 and P7-4 links
function openBucket(b: LatencyBucket) {
  void navigateTo({ path: '/app/tower/alerts', query: { ...monthQuery.value, severity: 'critical', latencyFrom: b.fromSeconds, latencyTo: b.toSeconds ?? undefined, sort: 'latency_desc' } })
}
const availabilityRows = computed(() => [
  ...(data.value?.availability.byPoint ?? []).map(p => ({ id: p.pointId, label: p.pointId, value: p.value, target: p.target })),
  ...(data.value ? [{ id: 'aggregated', label: 'Agregada', value: data.value.availability.aggregated.value, target: data.value.availability.aggregated.target, emphasis: true }] : []),
])
const CAMPAIGN_STATUS = { planned: { status: 'tbd', label: 'Planificada' }, running: { status: 'warning', label: 'En curso' }, closed: { status: 'ok', label: 'Cerrada' } } as const

async function exportPackage() {
  if (!data.value) return
  try {
    const pack = await $api<Record<string, unknown>>('/api/tower/kpis/export', { method: 'POST', query: { month: data.value.month } })
    downloadText(`tower-kpi-${data.value.month}.json`, JSON.stringify(pack, null, 2), 'application/json')
    toast.success('Paquete exportado. La exportación queda en la auditoría.')
  }
  catch {
    toast.error('No se pudo exportar. Intenta de nuevo.')
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <TowerTopBar page="Desempeño" :envelope="data" :periods="[]" :show-shift="false" :stale="stale" :loading="status === 'pending'" @refresh="refresh()">
      <template #filters>
        <div class="inline-flex items-center gap-1" role="group" aria-label="Mes de evaluación">
          <Button variant="outline" size="icon-sm" aria-label="Mes anterior" :disabled="!older" @click="older && setMonth(older)">
            <ChevronLeft class="size-4" />
          </Button>
          <Select v-if="data" :model-value="data.month" @update:model-value="v => setMonth(String(v))">
            <SelectTrigger size="sm" class="w-44" aria-label="Mes">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-if="!data.months.includes(data.month)" :value="data.month">
                {{ monthLabel(data.month) }}
              </SelectItem>
              <SelectItem v-for="m in data.months" :key="m" :value="m">
                {{ monthLabel(m) }}
              </SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon-sm" aria-label="Mes siguiente" :disabled="!newer" @click="newer && setMonth(newer)">
            <ChevronRight class="size-4" />
          </Button>
        </div>
        <template v-if="data">
          <TowerStatusBadge v-if="data.status === 'closed'" tone="muted" :label="`Mes cerrado el ${fmtDateTime(data.closedAt)} · valores fijos`" data-testid="month-status" />
          <TowerStatusBadge v-else tone="warning" label="Mes abierto · valores provisionales" data-testid="month-status" />
        </template>
      </template>
    </TowerTopBar>

    <div class="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 class="text-xl font-semibold">
          Desempeño del servicio
        </h2>
        <p class="text-sm text-muted-foreground">
          KPI contractuales contra su meta. {{ data?.source ?? 'Fuente: telemetría de la solución.' }}
        </p>
      </div>
      <Button variant="outline" size="sm" :disabled="!data" data-testid="kpi-export" @click="exportPackage">
        <Download class="size-4" /> Exportar datos y evidencia
      </Button>
    </div>
    <TowerStaleBanner v-if="data && stale" :data-as-of="data.dataAsOf" />

    <Card v-if="error && !data" class="shadow-none">
      <CardContent v-if="error.statusCode === 404" class="py-10 text-center text-sm text-muted-foreground">
        No hay KPI para ese mes, o tu alcance no incluye todos los puntos. Los KPI contractuales cubren todos los puntos.
      </CardContent>
      <CardContent v-else class="py-6">
        <TowerLoadError :error="error" :loading="status === 'pending'" @retry="refresh()" />
      </CardContent>
    </Card>

    <template v-else>
      <section aria-label="Resumen del mes" class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <template v-if="data">
          <Card class="gap-1 border-l-4 border-l-status-ok px-4 py-3 shadow-none" data-testid="count-ok">
            <p class="text-sm text-muted-foreground">
              Cumplen
            </p>
            <p class="text-3xl font-semibold tabular-nums">
              {{ counts.ok }}<span class="text-base font-normal text-muted-foreground"> de {{ withStatus }}</span>
            </p>
            <p class="text-xs text-muted-foreground">
              KPI de desempeño con meta definida
            </p>
          </Card>
          <Card class="gap-1 border-l-4 px-4 py-3 shadow-none" :class="counts.warning ? 'border-l-status-warning' : 'border-l-transparent'">
            <p class="text-sm text-muted-foreground">
              En riesgo
            </p>
            <p class="text-3xl font-semibold tabular-nums">
              {{ counts.warning }}
            </p>
            <p class="text-xs text-muted-foreground">
              {{ ids('warning') || 'ninguno' }}
            </p>
          </Card>
          <Card class="gap-1 border-l-4 px-4 py-3 shadow-none" :class="counts.critical ? 'border-l-status-critical' : 'border-l-transparent'">
            <p class="text-sm text-muted-foreground">
              No cumplen
            </p>
            <p class="text-3xl font-semibold tabular-nums">
              {{ counts.critical }}
            </p>
            <p class="text-xs text-muted-foreground">
              {{ ids('critical') || 'ninguno' }}
            </p>
          </Card>
          <Card class="gap-1 border-l-4 border-l-transparent px-4 py-3 shadow-none">
            <p class="text-sm text-muted-foreground">
              Meta por definir · sin datos
            </p>
            <p class="text-3xl font-semibold tabular-nums">
              {{ withoutValue }}
            </p>
            <p class="text-xs text-muted-foreground">
              {{ [ids('tbd'), ids('no_data')].filter(Boolean).join(' · ') || 'ninguno' }}{{ withoutValue ? ' · no cuentan en el cumplimiento' : '' }}
            </p>
          </Card>
        </template>
        <template v-else>
          <Skeleton v-for="i in 4" :key="i" class="h-24" />
        </template>
      </section>

      <Card class="gap-2 shadow-none">
        <CardHeader>
          <CardTitle class="text-base">
            KPI de desempeño
          </CardTitle>
          <p class="text-sm text-muted-foreground">
            KPI-10 a KPI-17. Valor del mes, meta, margen contra la meta y tendencia de 6 meses.
          </p>
        </CardHeader>
        <CardContent>
          <Table v-if="data">
            <TableHeader>
              <TableRow>
                <TableHead>KPI</TableHead>
                <TableHead>Indicador</TableHead>
                <TableHead class="text-right">
                  Valor
                </TableHead>
                <TableHead>Meta</TableHead>
                <TableHead class="text-right">
                  Margen
                </TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Tendencia 6 meses</TableHead>
                <TableHead><span class="sr-only">Evidencia</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="k in data.performance" :key="rowKey(k)" :data-testid="`kpi-row-${rowKey(k)}`">
                <TableCell class="font-mono text-xs">
                  {{ k.id }}
                </TableCell>
                <TableCell class="max-w-md whitespace-normal">
                  {{ k.label }}
                  <span v-if="subText(k)" class="block text-xs text-muted-foreground">{{ subText(k) }}</span>
                </TableCell>
                <TableCell class="text-right font-medium tabular-nums">
                  {{ valueText(k) }}
                </TableCell>
                <TableCell class="tabular-nums">
                  {{ k.targetLabel ?? '—' }}
                </TableCell>
                <TableCell class="text-right tabular-nums" :class="marginText(k) && (marginText(k)!.good ? 'text-status-ok' : 'text-status-critical')">
                  {{ marginText(k)?.text ?? '—' }}
                </TableCell>
                <TableCell><TowerStatusMark :status="k.status ?? 'neutral'" /></TableCell>
                <TableCell>
                  <span v-if="k.history?.length" class="inline-block" :title="k.history.map(v => fmtPct(v)).join(' · ')">
                    <TowerSparkline :values="k.history" :width="110" :height="26" />
                    <span class="sr-only">{{ k.history.map(v => fmtPct(v)).join(', ') }}</span>
                  </span>
                  <span v-else class="text-xs text-muted-foreground">sin historial</span>
                </TableCell>
                <TableCell class="text-right">
                  <Button variant="ghost" size="sm" :aria-label="`Ver la evidencia de ${k.id}: ${k.label}`" @click="selected = k">
                    Ver
                  </Button>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Skeleton v-else class="h-80 w-full" />
        </CardContent>
      </Card>

      <div class="grid gap-4 xl:grid-cols-2">
        <Card class="gap-3 shadow-none">
          <CardHeader class="flex flex-row flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle class="text-base">
                Latencia de publicación
              </CardTitle>
              <p v-if="data" class="text-sm text-muted-foreground">
                {{ fmtInt(data.latency.total) }} hallazgos críticos del mes. Un clic en una barra abre los eventos del rango.
              </p>
            </div>
            <div v-if="data" class="flex flex-wrap gap-2">
              <TowerStatusBadge :tone="data.latency.onTimePct >= 95 ? 'ok' : 'critical'" :label="`${fmtPct(data.latency.onTimePct)} en plazo`" />
              <TowerStatusBadge tone="muted" :label="`${fmtInt(data.latency.late)} fuera de plazo`" />
            </div>
          </CardHeader>
          <CardContent>
            <TowerHistogram v-if="data" :buckets="data.latency.histogram" :threshold-seconds="data.latency.thresholdSeconds" :median-seconds="data.latency.medianSeconds" :p95-seconds="data.latency.p95Seconds" @bucket="openBucket" />
            <Skeleton v-else class="h-60 w-full" />
          </CardContent>
        </Card>

        <Card class="gap-3 shadow-none">
          <CardHeader>
            <CardTitle class="text-base">
              Disponibilidad por punto
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              Meta por punto 95 %. Meta agregada 97 %. Un clic en un punto abre su detalle.
            </p>
          </CardHeader>
          <CardContent>
            <TowerDotPlot v-if="data" :rows="availabilityRows" clickable @row="id => navigateTo(`/app/tower/points/${id}`)" />
            <Skeleton v-else class="h-60 w-full" />
          </CardContent>
        </Card>
      </div>

      <div class="grid gap-4 xl:grid-cols-2">
        <Card id="campanas" class="gap-2 shadow-none">
          <CardHeader>
            <CardTitle class="text-base">
              Campañas de validación IA
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              Muestra etiquetada. Es la medida oficial de KPI-12 y KPI-13.
            </p>
          </CardHeader>
          <CardContent>
            <Table v-if="data">
              <TableHeader>
                <TableRow>
                  <TableHead>Campaña</TableHead>
                  <TableHead class="text-right">
                    Muestra
                  </TableHead>
                  <TableHead>Etiquetado</TableHead>
                  <TableHead class="text-right">
                    Precisión
                  </TableHead>
                  <TableHead class="text-right">
                    Detección
                  </TableHead>
                  <TableHead>Estado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-if="!data.campaigns.length">
                  <TableCell colspan="6" class="text-sm whitespace-normal text-muted-foreground" data-testid="campaigns-no-data">
                    <TowerStatusMark status="no_data" />
                    <span class="mt-1 block">{{ data.campaignsNote ?? 'Sin campañas registradas.' }}</span>
                  </TableCell>
                </TableRow>
                <TableRow v-for="c in data.campaigns" :key="c.id">
                  <TableCell>{{ c.label }}</TableCell>
                  <TableCell class="text-right tabular-nums">
                    {{ fmtInt(c.sample) }}
                  </TableCell>
                  <TableCell>{{ c.labeledBy ?? '—' }}</TableCell>
                  <TableCell class="text-right tabular-nums">
                    {{ fmtPct(c.precision) }}
                  </TableCell>
                  <TableCell class="text-right tabular-nums">
                    {{ fmtPct(c.detection) }}
                  </TableCell>
                  <TableCell>
                    <TowerStatusMark :status="CAMPAIGN_STATUS[c.status].status" :label="c.closedAt ? `Cerrada · ${fmtDateTime(c.closedAt)}` : CAMPAIGN_STATUS[c.status].label" />
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
            <Skeleton v-else class="h-32 w-full" />
            <p class="mt-2 text-xs text-muted-foreground">
              La precisión y la detección se informan siempre con el tamaño de la muestra. El método de la campaña está por definir (TBD-17).
            </p>
          </CardContent>
        </Card>

        <Card class="gap-2 shadow-none">
          <CardHeader>
            <CardTitle class="text-base">
              KPI de negocio
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              KPI-01 a KPI-07.
            </p>
          </CardHeader>
          <CardContent>
            <Table v-if="data">
              <TableHeader>
                <TableRow>
                  <TableHead>KPI</TableHead>
                  <TableHead>Indicador</TableHead>
                  <TableHead class="text-right">
                    Valor
                  </TableHead>
                  <TableHead>Meta</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead><span class="sr-only">Evidencia</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="k in data.business" :key="k.id" :data-testid="`kpi-row-${k.id}`">
                  <TableCell class="font-mono text-xs">
                    {{ k.id }}
                  </TableCell>
                  <TableCell class="whitespace-normal">
                    {{ k.label }}
                    <span v-if="k.status === 'no_data' && k.noDataReason" class="block text-xs text-muted-foreground">{{ k.noDataReason }}</span>
                    <span v-else-if="k.note || k.tbdId" class="block text-xs text-muted-foreground">{{ [k.note, k.tbdId && `SLA propuesto (${k.tbdId})`].filter(Boolean).join(' · ') }}</span>
                  </TableCell>
                  <TableCell class="text-right font-medium tabular-nums">
                    {{ valueText(k) }}
                  </TableCell>
                  <TableCell class="tabular-nums">
                    {{ k.targetLabel ?? '—' }}
                  </TableCell>
                  <TableCell><TowerStatusMark :status="k.status ?? 'neutral'" /></TableCell>
                  <TableCell class="text-right">
                    <Button variant="ghost" size="sm" :aria-label="`Ver la evidencia de ${k.id}: ${k.label}`" @click="selected = k">
                      Ver
                    </Button>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
            <Skeleton v-else class="h-64 w-full" />
          </CardContent>
        </Card>
      </div>
    </template>

    <Sheet v-model:open="evidenceOpen">
      <SheetContent class="w-full gap-0 overflow-y-auto sm:max-w-md" data-testid="kpi-evidence">
        <SheetHeader v-if="selected">
          <SheetTitle>{{ selected.id }} · {{ selected.label }}</SheetTitle>
          <SheetDescription>Evidencia del KPI en {{ data ? monthLabel(data.month).toLowerCase() : 'el mes' }}.</SheetDescription>
        </SheetHeader>
        <div v-if="selected && data" class="flex flex-col gap-4 px-4 pb-6 text-sm">
          <dl class="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2">
            <dt class="text-muted-foreground">
              Valor
            </dt>
            <dd class="font-medium tabular-nums">
              {{ valueText(selected) }}
            </dd>
            <dt class="text-muted-foreground">
              Meta
            </dt>
            <dd class="tabular-nums">
              {{ selected.targetLabel ?? '—' }}
            </dd>
            <dt class="text-muted-foreground">
              Estado
            </dt>
            <dd><TowerStatusMark :status="selected.status ?? 'neutral'" /></dd>
            <dt class="text-muted-foreground">
              Fórmula
            </dt>
            <dd>{{ data.formulas[selected.id] ?? 'Sin fórmula registrada.' }}</dd>
            <dt class="text-muted-foreground">
              Fuente
            </dt>
            <dd>{{ data.source }}</dd>
            <template v-if="selected.status === 'no_data' && selected.noDataReason">
              <dt class="text-muted-foreground">
                Sin datos
              </dt>
              <dd>{{ selected.noDataReason }}</dd>
            </template>
            <template v-if="selected.note">
              <dt class="text-muted-foreground">
                Nota
              </dt>
              <dd>{{ selected.note }}</dd>
            </template>
            <dt class="text-muted-foreground">
              Mes
            </dt>
            <dd>{{ data.status === 'closed' ? `Cerrado el ${fmtDateTime(data.closedAt)}. Un recálculo crea una versión nueva.` : 'Abierto. El valor cambia hasta el cierre.' }}</dd>
          </dl>

          <div v-if="'byPoint' in selected && selected.byPoint?.length">
            <p class="mb-1 font-medium">
              Registros de origen por punto
            </p>
            <ul class="flex flex-col gap-1">
              <li v-for="p in selected.byPoint" :key="p.pointId" class="flex items-center justify-between rounded-md border px-3 py-1.5">
                <NuxtLink :to="`/app/tower/points/${p.pointId}`" class="font-mono text-xs underline-offset-2 hover:underline">{{ p.pointId }}</NuxtLink>
                <span class="tabular-nums">{{ fmtPct(p.value) }} · meta {{ p.target }} %</span>
              </li>
            </ul>
          </div>
          <div v-if="selected.id === 'KPI-15'">
            <p class="mb-1 font-medium">
              Registros de origen
            </p>
            <p>{{ fmtInt(data.latency.total) }} hallazgos críticos. {{ fmtInt(data.latency.late) }} fuera de plazo. Mediana {{ data.latency.medianSeconds }} s. Percentil 95: {{ data.latency.p95Seconds }} s.</p>
          </div>

          <ul v-if="evidenceLinks.length" class="flex flex-col gap-2">
            <li v-for="l in evidenceLinks" :key="l.label">
              <Button as-child variant="outline" size="sm" class="w-full justify-between">
                <NuxtLink :to="l.to">
                  {{ l.label }} <ArrowUpRight class="size-4" />
                </NuxtLink>
              </Button>
            </li>
          </ul>
          <p class="text-xs text-muted-foreground">
            El paquete "Exportar datos y evidencia" incluye los datos, las fórmulas y los conteos de registros de este mes.
          </p>
        </div>
      </SheetContent>
    </Sheet>
  </div>
</template>
