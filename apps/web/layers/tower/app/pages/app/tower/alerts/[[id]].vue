<script setup lang="ts">
import { refDebounced } from '@vueuse/core'
import { ArrowLeft, Search, X } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { Condition, EventTypeId, FindingDetail, FindingListItem, FindingSort, FindingsPage, PointsResponse, ReviewStatus, Severity } from '../../../../../shared/tower'
import { CONDITION_LABELS, EVENT_TYPE_IDS, EVENT_TYPE_LABELS, REVIEW_LABELS, REVIEW_STATUSES, SEVERITY_LABELS, SHIFT_LABELS, ZONE_KIND_LABELS } from '../../../../../shared/tower'
import { episodeText } from '../../../../../shared/tower-episode'
import { fmtDateTime, fmtLatency, fmtTime, fmtTimeSeconds } from '../../../../utils/tower-format'

definePageMeta({ title: 'Alertas y revisión', permission: 'tower:read' })

const route = useRoute()
const router = useRouter()
const { $api } = useNuxtApp()
const { can } = useCan()
const filters = useTowerFilters('today')

// ---- P2-1 filters (in the URL)
const q = (key: string) => (typeof route.query[key] === 'string' ? (route.query[key] as string) : undefined)
const search = ref(q('q') ?? '')
const searchDebounced = refDebounced(search, 300)
watch(searchDebounced, value => filters.update({ q: value.trim() || undefined, page: undefined }))
const typeId = computed(() => (q('typeIds') as EventTypeId | undefined) ?? 'all')
const severity = computed(() => (q('severity') as Severity | undefined) ?? 'all')
const review = computed(() => (q('review') as ReviewStatus | undefined) ?? 'all')
const sort = computed(() => (q('sort') as FindingSort | undefined) ?? 'review_then_time')
const page = computed(() => Math.max(1, Number(q('page') ?? 1) || 1))
const PAGE_SIZE = 25

const setFilter = (key: string, value: string) => filters.update({ [key]: value === 'all' ? undefined : value, page: undefined })
// Chips for the filters that have no control in this screen.
const linkedFilters = computed(() => {
  const chips: { label: string, keys: string[] }[] = []
  if (q('zoneIds')) chips.push({ label: `Zona: ${q('zoneIds')}`, keys: ['zoneIds'] })
  if (q('hour')) chips.push({ label: `Hora: ${String(q('hour')).padStart(2, '0')}:00–${String(q('hour')).padStart(2, '0')}:59`, keys: ['hour'] })
  if (q('condition')) chips.push({ label: `Condición: ${CONDITION_LABELS[q('condition') as Condition] ?? q('condition')}`, keys: ['condition'] })
  if (q('latencyFrom') || q('latencyTo')) chips.push({ label: `Latencia: ${q('latencyFrom') ?? '0'}–${q('latencyTo') ?? '∞'} s`, keys: ['latencyFrom', 'latencyTo'] })
  return chips
})
function clearFilters() {
  search.value = ''
  void router.replace({ path: route.path, query: {} })
}

const listQuery = computed(() => ({
  ...filters.apiQuery.value,
  typeIds: typeId.value === 'all' ? undefined : typeId.value,
  severity: severity.value === 'all' ? undefined : severity.value,
  review: review.value === 'all' ? undefined : review.value,
  q: q('q'),
  // Filters that come from links of other screens (P6 heat map, P7 histogram).
  zoneIds: q('zoneIds'),
  hour: q('hour'),
  condition: q('condition'),
  latencyFrom: q('latencyFrom'),
  latencyTo: q('latencyTo'),
  sort: sort.value,
  page: page.value,
  pageSize: PAGE_SIZE,
}))
const { data, status, error, refresh } = useApi<FindingsPage>('/api/tower/findings', { query: listQuery })
const { data: fleet } = useApi<PointsResponse>('/api/tower/points')
const activePoints = computed(() => (fleet.value?.items ?? []).filter(p => p.status !== 'not_activated'))
const { stale } = useStaleData(computed(() => data.value))
const { isReal, isDimmed } = useRealPoints(computed(() => data.value))
const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / PAGE_SIZE)))

// ---- detail
const selectedId = computed(() => (typeof route.params.id === 'string' ? route.params.id : undefined))
const detail = ref<FindingDetail | null>(null)
const detailError = ref(false)
const detailLoading = ref(false)
async function loadDetail(id: string | undefined) {
  detailError.value = false
  if (!id) {
    detail.value = null
    return
  }
  detailLoading.value = true
  try {
    detail.value = await $api<FindingDetail>(`/api/tower/findings/${id}`)
  }
  catch {
    detail.value = null
    detailError.value = true
  }
  finally {
    detailLoading.value = false
  }
}
watch(selectedId, loadDetail, { immediate: true })

function select(f: FindingListItem) {
  void router.push({ path: `/app/tower/alerts/${f.id}`, query: route.query })
}

function onUpdated(updated: FindingDetail) {
  detail.value = updated
  if (data.value) {
    data.value = { ...data.value, items: data.value.items.map(i => (i.id === updated.id ? { ...i, reviewStatus: updated.review.status } : i)) }
  }
}

// ---- P2-2 keyboard J / K
function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return
  if (event.key !== 'j' && event.key !== 'k') return
  const items = data.value?.items ?? []
  if (!items.length) return
  const index = items.findIndex(i => i.id === selectedId.value)
  const next = event.key === 'j' ? Math.min(items.length - 1, index + 1) : Math.max(0, index - 1)
  const item = items[index === -1 ? 0 : next]
  if (item) select(item)
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

// ---- live updates
let refreshTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(refreshTimer))
useTowerStream({
  'finding.updated': (update) => {
    if (data.value) {
      data.value = { ...data.value, items: data.value.items.map(i => (i.id === update.id ? { ...i, reviewStatus: update.reviewStatus } : i)) }
    }
    if (detail.value?.id === update.id && detail.value.review.status !== update.reviewStatus) {
      toast.info(`${detail.value.code}: ${update.decidedBy?.name ?? 'otra persona'} registró una decisión.`)
      void loadDetail(update.id)
    }
  },
  'finding.created': () => {
    if (page.value !== 1) return
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => void refresh(), 1_500)
  },
})

const reviewTone = (s: ReviewStatus): 'warning' | 'muted' | 'ok' => (s === 'pending' ? 'warning' : s === 'dismissed' ? 'muted' : 'ok')
const sortBy = (value: FindingSort) => filters.update({ sort: value === 'review_then_time' ? undefined : value, page: undefined })
const goPage = (n: number) => filters.update({ page: n === 1 ? undefined : String(n) })
</script>

<template>
  <div class="flex flex-col gap-4">
    <TowerTopBar page="Alertas" :envelope="data" default-period="today" :points="activePoints" :stale="stale" :loading="status === 'pending'" @refresh="refresh(); loadDetail(selectedId)" />
    <TowerStaleBanner v-if="data && stale" :data-as-of="data.dataAsOf" />

    <div class="flex flex-wrap items-center gap-2" :class="selectedId && 'max-xl:hidden'">
      <div class="relative">
        <Search class="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input v-model="search" placeholder="Buscar ID (H-02670)" maxlength="20" class="h-8 w-48 pl-8" aria-label="Buscar por ID de hallazgo" />
      </div>
      <Select :model-value="typeId" @update:model-value="v => setFilter('typeIds', String(v))">
        <SelectTrigger size="sm" class="w-56" aria-label="Tipo">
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
      <Select :model-value="severity" @update:model-value="v => setFilter('severity', String(v))">
        <SelectTrigger size="sm" class="w-44" aria-label="Severidad">
          <span class="text-muted-foreground">Severidad</span><SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">
            Todas
          </SelectItem>
          <SelectItem value="critical">
            Crítico
          </SelectItem>
          <SelectItem value="non_critical">
            No crítico
          </SelectItem>
        </SelectContent>
      </Select>
      <Select :model-value="review" @update:model-value="v => setFilter('review', String(v))">
        <SelectTrigger size="sm" class="w-48" aria-label="Revisión">
          <span class="text-muted-foreground">Revisión</span><SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">
            Todas
          </SelectItem>
          <SelectItem v-for="r in REVIEW_STATUSES" :key="r" :value="r">
            {{ REVIEW_LABELS[r] }}
          </SelectItem>
        </SelectContent>
      </Select>
      <Button variant="ghost" size="sm" @click="clearFilters">
        Limpiar filtros
      </Button>
    </div>
    <ul v-if="linkedFilters.length" class="flex flex-wrap gap-2" aria-label="Filtros que vienen de otra pantalla">
      <li v-for="f in linkedFilters" :key="f.label">
        <Button variant="outline" size="sm" class="h-7 rounded-full" :aria-label="`Quitar el filtro ${f.label}`" @click="filters.update({ ...Object.fromEntries(f.keys.map(k => [k, undefined])), page: undefined })">
          {{ f.label }} <X class="size-3.5" />
        </Button>
      </li>
    </ul>

    <div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] 2xl:grid-cols-[minmax(0,1fr)_minmax(0,32rem)]">
      <!-- P2-2 list -->
      <Card class="gap-2 shadow-none" :class="selectedId && 'max-xl:hidden'">
        <CardHeader class="flex flex-row flex-wrap items-baseline justify-between gap-2">
          <CardTitle class="text-base">
            Hallazgos
          </CardTitle>
          <span v-if="data" class="text-xs text-muted-foreground">
            {{ data.counts.critical }} críticos · {{ data.counts.nonCritical }} no críticos · {{ data.counts.pending }} pendientes · J / K para navegar
          </span>
        </CardHeader>
        <CardContent class="px-0">
          <TowerLoadError v-if="error && !data" class="mx-4" :error="error" :loading="status === 'pending'" @retry="refresh()" />
          <Table v-else data-testid="findings-table">
            <TableHeader>
              <TableRow>
                <TableHead class="pl-4">
                  ID
                </TableHead>
                <TableHead>
                  <button class="hover:text-foreground" :class="sort === 'captured_desc' && 'text-foreground'" @click="sortBy('captured_desc')">
                    Captura ↓
                  </button>
                </TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead class="max-2xl:hidden">
                  Punto · zona
                </TableHead>
                <TableHead class="max-2xl:hidden">
                  <button class="hover:text-foreground" :class="sort === 'latency_desc' && 'text-foreground'" @click="sortBy('latency_desc')">
                    Latencia ↓
                  </button>
                </TableHead>
                <TableHead class="pr-4">
                  <button class="hover:text-foreground" :class="sort === 'review_then_time' && 'text-foreground'" @click="sortBy('review_then_time')">
                    Estado ↓
                  </button>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow
                v-for="f in data?.items ?? []"
                :key="f.id"
                data-testid="finding-row"
                class="cursor-pointer"
                :class="isDimmed(f.pointId) && f.id !== selectedId && 'opacity-60'"
                :data-real="isReal(f.pointId) ? 'true' : undefined"
                :data-state="f.id === selectedId ? 'selected' : undefined"
                @click="select(f)"
              >
                <TableCell class="pl-4 font-mono text-xs">
                  {{ f.code }}<span v-if="f.groupSize > 1" class="ml-1 text-muted-foreground">· {{ f.groupSize }} cámaras</span>
                </TableCell>
                <TableCell class="tabular-nums">
                  {{ fmtTime(f.capturedAt) }}
                </TableCell>
                <TableCell class="whitespace-normal">
                  <span class="flex items-center gap-1.5">
                    <TowerEventTypeIcon :type-id="f.typeId" />
                    <span>{{ f.typeLabel }}</span>
                    <TowerRealBadge v-if="isReal(f.pointId)" label="Real · ZED Box" />
                    <TowerStatusBadge v-else-if="isDimmed(f.pointId)" tone="simulated" label="Datos simulados" />
                  </span>
                  <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <TowerStatusBadge :tone="f.severity === 'critical' ? 'critical' : 'warning'" :label="SEVERITY_LABELS[f.severity]" />
                    <span class="text-xs text-muted-foreground 2xl:hidden">
                      {{ f.pointId }} · {{ f.zoneName }} · <span :class="f.publishedOnTime === false && 'text-status-critical'">{{ fmtLatency(f.latencySeconds) }}</span>
                    </span>
                  </span>
                </TableCell>
                <TableCell class="text-muted-foreground max-2xl:hidden">
                  {{ f.pointId }} · {{ f.zoneName }}
                </TableCell>
                <TableCell class="tabular-nums max-2xl:hidden" :class="f.publishedOnTime === false ? 'text-status-critical' : ''">
                  {{ fmtLatency(f.latencySeconds) }}
                </TableCell>
                <TableCell class="pr-4">
                  <TowerStatusBadge :tone="reviewTone(f.reviewStatus)" :label="REVIEW_LABELS[f.reviewStatus]" />
                </TableCell>
              </TableRow>
              <TableRow v-if="data && !data.items.length">
                <TableCell colspan="6" class="py-8 text-center text-muted-foreground">
                  Sin hallazgos con estos filtros.
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <div v-if="!(error && !data)" class="flex items-center justify-between px-4 pt-3 text-sm text-muted-foreground">
            <span>Página {{ page }} de {{ pages }} · {{ data?.total ?? 0 }} hallazgos</span>
            <div class="flex gap-2">
              <Button variant="outline" size="sm" :disabled="page <= 1" @click="goPage(page - 1)">
                Anterior
              </Button>
              <Button variant="outline" size="sm" :disabled="page >= pages" @click="goPage(page + 1)">
                Siguiente
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <!-- P2-3 to P2-7 detail -->
      <Card class="gap-3 shadow-none" :class="!selectedId && 'max-xl:hidden'">
        <CardHeader class="flex flex-row items-center gap-2">
          <Button v-if="selectedId" variant="ghost" size="icon-sm" class="xl:hidden" aria-label="Volver a la lista" @click="router.push({ path: '/app/tower/alerts', query: route.query })">
            <ArrowLeft class="size-4" />
          </Button>
          <CardTitle class="flex items-center gap-2 text-base" data-testid="finding-detail-title">
            <TowerEventTypeIcon v-if="detail" :type-id="detail.typeId" />
            {{ detail ? `${detail.code} · ${detail.typeLabel}` : 'Detalle del hallazgo' }}
          </CardTitle>
          <TowerStatusBadge v-if="detail" class="ml-auto" :tone="reviewTone(detail.review.status)" :label="REVIEW_LABELS[detail.review.status]" />
        </CardHeader>
        <CardContent class="flex flex-col gap-4">
          <p v-if="!selectedId" class="py-10 text-center text-sm text-muted-foreground">
            Elige un hallazgo de la lista para ver la evidencia y registrar una decisión.
          </p>
          <p v-else-if="detailError" class="py-10 text-center text-sm text-muted-foreground">
            El hallazgo no existe o no está en tu alcance.
          </p>
          <Skeleton v-else-if="detailLoading && !detail" class="aspect-video w-full" />
          <template v-else-if="detail">
            <TowerRealBadge v-if="isReal(detail.pointId)" class="self-start" />
            <TowerStatusBadge v-else-if="isDimmed(detail.pointId)" class="self-start" tone="simulated" label="Datos simulados" />
            <TowerEvidenceViewer :finding="detail" />

            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="finding-metadata">
              <dt class="text-muted-foreground">
                Regla
              </dt><dd>{{ detail.typeRule }}</dd>
              <dt class="text-muted-foreground">
                Zona
              </dt><dd>{{ detail.pointId }} · {{ detail.zoneName }} · {{ ZONE_KIND_LABELS[detail.zoneKind] }}</dd>
              <dt class="text-muted-foreground">
                Captura
              </dt><dd class="tabular-nums">
                {{ fmtDateTime(detail.capturedAt) }} ({{ fmtTimeSeconds(detail.capturedAt) }}) · turno {{ SHIFT_LABELS[detail.shift].toLowerCase() }}
              </dd>
              <dt class="text-muted-foreground">
                Duración
              </dt><dd class="tabular-nums" data-testid="finding-duration">
                {{ episodeText(detail).text }}
              </dd>
              <dt class="text-muted-foreground">
                Publicación
              </dt><dd class="tabular-nums" :class="detail.publishedOnTime === false && 'text-status-critical'">
                {{ fmtTimeSeconds(detail.publishedAt) }} · {{ fmtLatency(detail.latencySeconds) }}{{ detail.publishedOnTime === false ? ' · fuera de plazo' : '' }}{{ detail.queuedLocally ? ' · en cola local' : '' }}
              </dd>
              <dt class="text-muted-foreground">
                Condición
              </dt><dd>{{ CONDITION_LABELS[detail.condition] }} · confianza {{ Math.round(detail.confidence * 100) }} %</dd>
              <dt class="text-muted-foreground">
                Versión
              </dt><dd>
                <NuxtLink v-if="can('tower-config:write')" to="/app/tower/config/models" class="underline-offset-2 hover:underline">
                  Modelo {{ detail.modelVersion }} · reglas {{ detail.rulesVersion }}
                </NuxtLink>
                <span v-else>Modelo {{ detail.modelVersion }} · reglas {{ detail.rulesVersion }}</span>
              </dd>
              <dt class="text-muted-foreground">
                Posición
              </dt><dd class="tabular-nums">
                x {{ detail.location.x }} m · y {{ detail.location.y }} m · {{ detail.location.lat }}, {{ detail.location.lon }}
              </dd>
              <dt class="text-muted-foreground">
                Retención
              </dt><dd>{{ detail.preserved ? 'Preservada' : `Hasta ${fmtDateTime(detail.retentionUntil)}` }}</dd>
            </dl>

            <TowerDecisionBar :finding="detail" @updated="onUpdated" @conflict="loadDetail(detail.id)" />

            <div>
              <h3 class="mb-2 text-sm font-medium">
                Trazabilidad
              </h3>
              <TowerTrace :trace="detail.trace" />
            </div>
          </template>
        </CardContent>
      </Card>
    </div>
  </div>
</template>
