<script setup lang="ts">
import { ArrowUpRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { PointsResponse } from '../../../../shared/tower'
import { REVIEW_LABELS, SEVERITY_LABELS, ZONE_KIND_LABELS } from '../../../../shared/tower'
import type { SpatialResponse } from '../../../../shared/tower-spatial'
import { timeBins, timelineStepMs } from '../../../../shared/tower-spatial'
import type { PlanLayer } from '../../../components/TowerSitePlan.vue'
import { fmtDateTime, fmtTime } from '../../../utils/tower-format'

definePageMeta({ title: 'Vista espacial', permission: 'tower:read' })

const route = useRoute()
const filters = useTowerFilters('current_shift')

// One point per plan. The point lives in the URL (?pointId=), like the other filters.
const { data: fleet } = useApi<PointsResponse>('/api/tower/points')
const activePoints = computed(() => (fleet.value?.items ?? []).filter(p => p.activation === 'active'))
const pointId = computed(() => {
  const value = route.query.pointId
  if (typeof value === 'string' && /^P-\d{2}$/.test(value)) return value
  return activePoints.value[0]?.id
})
const zoneIds = computed(() => (typeof route.query.zoneIds === 'string' ? route.query.zoneIds : undefined))

const query = computed(() => ({
  pointId: pointId.value,
  period: filters.apiQuery.value.period,
  from: filters.apiQuery.value.from,
  to: filters.apiQuery.value.to,
  shift: filters.apiQuery.value.shift,
  zoneIds: zoneIds.value,
}))
const { data, status, error, refresh, execute } = useApi<SpatialResponse>('/api/tower/spatial', { query, immediate: false, watch: false })
watch(query, (q) => {
  if (q.pointId) void execute()
}, { immediate: true, deep: true })
const { stale } = useStaleData(computed(() => data.value))
useTowerStream({ 'finding.created': () => void refresh(), 'finding.updated': () => void refresh() })

// ---------------------------------------------------------------- layers (P3-2)
const LAYERS: { key: PlanLayer, label: string }[] = [
  { key: 'zones', label: 'Zonas' },
  { key: 'coverage', label: 'Cobertura' },
  { key: 'events', label: 'Eventos' },
  { key: 'heatmap', label: 'Mapa de calor' },
]
// The heat map starts off: with every layer on, the plan is hard to read.
const activeLayers = ref<PlanLayer[]>(['zones', 'coverage', 'events'])
const layers = computed(() => Object.fromEntries(LAYERS.map(l => [l.key, activeLayers.value.includes(l.key)])) as Record<PlanLayer, boolean>)

// ---------------------------------------------------------------- timeline (P3-4)
const range = computed(() => ({ from: Date.parse(data.value?.period.from ?? ''), to: Date.parse(data.value?.period.to ?? '') }))
const stepMs = computed(() => timelineStepMs(range.value.from, range.value.to))
const cursor = ref(0)
watch(() => [data.value?.period.from, data.value?.period.to], () => (cursor.value = range.value.to), { immediate: true })

const times = computed(() => (data.value?.events ?? []).map(e => Date.parse(e.capturedAt)))
const bins = computed(() => timeBins(times.value, range.value.from, range.value.to, 48))
const visible = computed(() => (data.value?.events ?? []).filter(e => Date.parse(e.capturedAt) <= cursor.value))
const listed = computed(() => [...visible.value].reverse())

// Playback: 15 min per second (1 h per second in periods longer than 36 h).
const playing = ref(false)
let timer: ReturnType<typeof setInterval> | undefined
function stop() {
  playing.value = false
  clearInterval(timer)
}
function toggle() {
  if (playing.value) return stop()
  if (cursor.value >= range.value.to) cursor.value = range.value.from
  playing.value = true
  timer = setInterval(() => {
    cursor.value = Math.min(range.value.to, cursor.value + stepMs.value)
    if (cursor.value >= range.value.to) stop()
  }, 1000)
}
onBeforeUnmount(stop)

// ---------------------------------------------------------------- selection (P3-5)
const selectedId = ref<string | null>(null)
const selected = computed(() => visible.value.find(e => e.id === selectedId.value) ?? null)
watch(pointId, () => (selectedId.value = null))
const selectedZone = computed(() => data.value?.zones.find(z => z.id === selected.value?.zoneId))
const fmtMeters = (n: number) => `${n.toLocaleString('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} m`
const tone = (s: string) => (s === 'pending' ? 'warning' : s === 'dismissed' ? 'muted' : s === 'escalated' ? 'critical' : 'ok')

const rowRefs = new Map<string, HTMLElement>()
function onPlanSelect(id: string | null) {
  selectedId.value = id
  if (id) void nextTick(() => rowRefs.get(id)?.scrollIntoView({ block: 'nearest' }))
}
const highlightZones = computed(() => zoneIds.value?.split(',') ?? [])
</script>

<template>
  <div class="flex flex-col gap-4">
    <TowerTopBar page="Vista espacial" :envelope="data" default-period="current_shift" :show-shift="false" :stale="stale" :loading="status === 'pending'" @refresh="refresh()">
      <template #filters>
        <Select v-if="activePoints.length" :model-value="pointId" @update:model-value="v => filters.update({ pointId: String(v), zoneIds: undefined })">
          <SelectTrigger size="sm" class="w-72" aria-label="Punto">
            <span class="text-muted-foreground">Punto</span><SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="p in activePoints" :key="p.id" :value="p.id">
              {{ p.id }} · {{ p.name }}
            </SelectItem>
          </SelectContent>
        </Select>
        <Button v-if="zoneIds" variant="ghost" size="sm" @click="filters.update({ zoneIds: undefined })">
          Quitar filtro de zona
        </Button>
      </template>
    </TowerTopBar>

    <div>
      <h2 class="text-xl font-semibold">
        Vista espacial
      </h2>
      <p class="text-sm text-muted-foreground">
        Dónde ocurren los hallazgos respecto de las zonas, la cobertura de las cámaras y los equipos. Plano 2D en metros.
      </p>
    </div>
    <TowerStaleBanner v-if="data && stale" :data-as-of="data.dataAsOf" />

    <Card v-if="error && !data" class="shadow-none">
      <CardContent v-if="error.statusCode === 404" class="py-10 text-center text-sm text-muted-foreground">
        El punto no existe o está fuera de tu alcance.
      </CardContent>
      <CardContent v-else>
        <TowerLoadError :error="error" :loading="status === 'pending'" @retry="refresh()" />
      </CardContent>
    </Card>
    <Card v-else-if="fleet && !activePoints.length" class="shadow-none">
      <CardContent class="py-10 text-center text-sm text-muted-foreground">
        No hay puntos activados dentro de tu alcance.
      </CardContent>
    </Card>

    <div v-else class="grid gap-4 xl:grid-cols-[minmax(0,44rem)_minmax(0,1fr)]">
      <Card class="gap-3 shadow-none">
        <CardHeader class="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle class="text-base">
              Plano de {{ data?.pointId ?? pointId }}
            </CardTitle>
            <p v-if="data" class="text-sm text-muted-foreground">
              {{ data.pointName }} · {{ data.plan.extent.xMax - data.plan.extent.xMin }} m × {{ data.plan.extent.yMax - data.plan.extent.yMin }} m · {{ data.period.label }}
            </p>
          </div>
          <ToggleGroup v-model="activeLayers" type="multiple" variant="outline" size="sm" aria-label="Capas del plano" class="flex-wrap">
            <ToggleGroupItem v-for="l in LAYERS" :key="l.key" :value="l.key" class="px-3" :data-testid="`layer-${l.key}`">
              {{ l.label }}
            </ToggleGroupItem>
          </ToggleGroup>
        </CardHeader>
        <CardContent class="flex flex-col gap-3">
          <template v-if="data">
            <TowerSitePlan class="mx-auto w-full max-w-[44rem]" :plan="data" :events="visible" :layers="layers" :selected-id="selectedId" :highlight-zone-ids="highlightZones" @select="onPlanSelect" />

            <ul class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Leyenda">
              <li class="inline-flex items-center gap-1.5">
                <svg width="14" height="14" aria-hidden="true"><rect x="2" y="2" width="10" height="10" transform="rotate(45 7 7)" class="fill-status-critical" /></svg>Crítico pendiente
              </li>
              <li class="inline-flex items-center gap-1.5">
                <svg width="14" height="14" aria-hidden="true"><rect x="3" y="3" width="8" height="8" transform="rotate(45 7 7)" class="fill-card stroke-status-critical" stroke-width="2" /></svg>Crítico revisado
              </li>
              <li class="inline-flex items-center gap-1.5">
                <svg width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" class="fill-card stroke-status-warning" stroke-width="2" /></svg>No crítico
              </li>
              <li class="inline-flex items-center gap-1.5">
                <span class="h-2.5 w-4 border-2 border-series-1 bg-series-1/15" />Zona de monitoreo
              </li>
              <li class="inline-flex items-center gap-1.5">
                <span class="h-2.5 w-4 border-2 border-dashed border-status-warning bg-status-warning/15" />Zona restringida
              </li>
              <li class="inline-flex items-center gap-1.5">
                <span class="h-2.5 w-4 border-2 border-status-critical bg-[repeating-linear-gradient(45deg,transparent_0_3px,var(--status-critical)_3px_4px)]" />Zona de exclusión
              </li>
              <li class="inline-flex items-center gap-1.5">
                <span class="h-2.5 w-4 border border-dashed border-muted-foreground bg-foreground/5" />Cobertura de cámara
              </li>
              <li v-if="layers.heatmap" class="inline-flex items-center gap-1.5">
                <span class="h-2.5 w-4 bg-series-2/60" />Densidad de hallazgos · 30 días
              </li>
            </ul>
            <p class="text-xs text-muted-foreground">
              Arrastra el plano para moverlo. Para acercar, usa los botones o la rueda del mouse con Ctrl.
            </p>

            <div class="border-t pt-3">
              <TowerTimeScrubber v-model="cursor" :from="range.from" :to="range.to" :step-ms="stepMs" :bins="bins" :playing="playing" @toggle="toggle">
                <ToggleGroup type="single" variant="outline" size="sm" :model-value="filters.shift.value" aria-label="Turno de la línea de tiempo" @update:model-value="v => v && filters.setShift(v as 'all' | 'day' | 'night')">
                  <ToggleGroupItem value="all" class="px-3">
                    Todos
                  </ToggleGroupItem>
                  <ToggleGroupItem value="day" class="px-3">
                    Día
                  </ToggleGroupItem>
                  <ToggleGroupItem value="night" class="px-3">
                    Noche
                  </ToggleGroupItem>
                </ToggleGroup>
              </TowerTimeScrubber>
            </div>
          </template>
          <Skeleton v-else class="aspect-square w-full" />
        </CardContent>
      </Card>

      <div class="flex flex-col gap-4">
        <Card class="gap-2 shadow-none">
          <CardHeader class="flex flex-row items-center justify-between gap-2">
            <CardTitle class="text-base">
              Eventos en el plano
            </CardTitle>
            <span v-if="data" class="text-xs text-muted-foreground tabular-nums" data-testid="visible-count">{{ visible.length }} de {{ data.events.length }}</span>
          </CardHeader>
          <CardContent class="flex flex-col gap-2">
            <p v-if="data && !data.events.length" class="py-6 text-center text-sm text-muted-foreground">
              Sin eventos en el período. Cambia el período o el turno.
            </p>
            <p v-else-if="data && !visible.length" class="py-6 text-center text-sm text-muted-foreground">
              Sin eventos hasta la hora elegida. Mueve la línea de tiempo.
            </p>
            <ul v-else class="-mx-2 flex max-h-[420px] flex-col overflow-y-auto" aria-label="Eventos visibles en el plano">
              <li
                v-for="e in listed"
                :key="e.id"
                :ref="el => { if (el) rowRefs.set(e.id, el as HTMLElement); else rowRefs.delete(e.id) }"
                class="flex items-center gap-2 rounded-md px-2"
                :class="e.id === selectedId && 'bg-muted'"
              >
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-3 py-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  :aria-pressed="e.id === selectedId"
                  @click="selectedId = e.id === selectedId ? null : e.id"
                >
                  <span class="w-11 shrink-0 text-sm tabular-nums">{{ fmtTime(e.capturedAt) }}</span>
                  <TowerEventTypeIcon :type-id="e.typeId" variant="tile" />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-sm font-medium">{{ e.typeLabel }}</span>
                    <span class="block truncate text-xs text-muted-foreground">{{ e.zoneName }} · {{ e.code }}<template v-if="e.severity !== 'critical'"> · {{ SEVERITY_LABELS[e.severity] }}</template></span>
                  </span>
                  <TowerStatusBadge :tone="tone(e.reviewStatus)" :label="REVIEW_LABELS[e.reviewStatus]" />
                </button>
                <Button as-child variant="ghost" size="sm">
                  <NuxtLink :to="`/app/tower/alerts/${e.id}`" :aria-label="`Revisar ${e.code} en Alertas`">
                    Revisar
                  </NuxtLink>
                </Button>
              </li>
            </ul>
          </CardContent>
        </Card>

        <Card v-if="selected" class="gap-2 shadow-none" data-testid="selected-event">
          <CardHeader class="flex flex-row items-center justify-between gap-2">
            <CardTitle class="flex items-center gap-2 text-base">
              <TowerEventTypeIcon :type-id="selected.typeId" />
              {{ selected.code }} · {{ selected.typeLabel }}
            </CardTitle>
            <TowerStatusBadge :tone="selected.severity === 'critical' ? 'critical' : 'warning'" :label="SEVERITY_LABELS[selected.severity]" />
          </CardHeader>
          <CardContent class="flex flex-col gap-3">
            <dl class="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
              <dt class="text-muted-foreground">
                Zona
              </dt>
              <dd>{{ selected.zoneName }}<template v-if="selectedZone"> · {{ ZONE_KIND_LABELS[selectedZone.kind] }}</template></dd>
              <dt class="text-muted-foreground">
                Captura
              </dt>
              <dd class="tabular-nums">
                {{ fmtDateTime(selected.capturedAt) }}
              </dd>
              <dt class="text-muted-foreground">
                Posición
              </dt>
              <dd class="tabular-nums">
                x {{ fmtMeters(selected.x) }} · y {{ fmtMeters(selected.y) }}
              </dd>
              <dt class="text-muted-foreground">
                Cámara
              </dt>
              <dd>{{ selected.cameraId.split('-').slice(2).join('-') }}</dd>
              <dt class="text-muted-foreground">
                Revisión
              </dt>
              <dd>{{ REVIEW_LABELS[selected.reviewStatus] }}<template v-if="selected.reviewStatus === 'pending'">. Una persona debe decidir.</template></dd>
            </dl>
            <Button as-child>
              <NuxtLink :to="`/app/tower/alerts/${selected.id}`">
                Revisar en Alertas <ArrowUpRight class="size-4" />
              </NuxtLink>
            </Button>
          </CardContent>
        </Card>
        <Card v-else-if="data?.events.length" class="shadow-none">
          <CardContent class="py-6 text-center text-sm text-muted-foreground">
            Elige un evento en el plano o en la lista para ver su detalle.
          </CardContent>
        </Card>
      </div>
    </div>
  </div>
</template>
