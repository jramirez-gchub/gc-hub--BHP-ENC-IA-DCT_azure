<script setup lang="ts">
import { BellOff, BellRing, ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { FindingListItem, HourlyBar, SummaryResponse } from '../../../../shared/tower'
import { REVIEW_LABELS } from '../../../../shared/tower'
import { KPI_DEFINITIONS } from '../../../utils/tower-definitions'
import { fmtLatency, fmtTime } from '../../../utils/tower-format'

definePageMeta({ title: 'Resumen operativo', permission: 'tower:read' })

const { wall } = useWallMode('/app/tower/points')
const filters = useTowerFilters('current_shift')
const { data, status, error, refresh } = useApi<SummaryResponse>('/api/tower/summary', { query: filters.apiQuery })
const { stale } = useStaleData(computed(() => data.value))
const sound = useAlertSound()
const { isReal, isDimmed } = useRealPoints(computed(() => data.value))
// A finding of the critical feed opens in a dialog: the dashboard stays in place.
const findingOpen = ref(false)
const findingId = ref<string | null>(null)
const findingReal = ref(false)
function openFinding(f: FindingListItem) {
  findingId.value = f.id
  findingReal.value = isReal(f.pointId)
  findingOpen.value = true
}

// Findings that arrived by SSE in the last 60 s get a red border (P1-3).
const newIds = ref(new Set<string>())
function markNew(id: string) {
  newIds.value = new Set(newIds.value).add(id)
  setTimeout(() => {
    const next = new Set(newIds.value)
    next.delete(id)
    newIds.value = next
  }, 60_000)
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined
const refreshSoon = () => {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => void refresh(), 1_500)
}
onBeforeUnmount(() => clearTimeout(refreshTimer))

useTowerStream({
  'finding.created': (finding) => {
    if (!data.value || finding.severity !== 'critical') return
    const feed = data.value.feed.filter(f => f.id !== finding.id)
    data.value = { ...data.value, feed: [{ ...finding, isNew: true }, ...feed].slice(0, 20) }
    markNew(finding.id)
    sound.play()
  },
  'finding.updated': (update) => {
    if (!data.value) return
    data.value = { ...data.value, feed: data.value.feed.map(f => (f.id === update.id ? { ...f, reviewStatus: update.reviewStatus } : f)) }
    refreshSoon()
  },
  'point.status': (point) => {
    if (!data.value) return
    data.value = { ...data.value, map: { ...data.value.map, points: data.value.map.points.map(p => (p.id === point.id ? { ...p, ...point } : p)) } }
  },
  'kpi.refreshed': () => refreshSoon(),
})

const activePoints = computed(() => (data.value?.map.points ?? []).filter(p => p.status !== 'not_activated'))
const attention = computed(() => (data.value?.health ?? []).filter(h => h.status !== 'ok'))
const healthy = computed(() => (data.value?.health ?? []).filter(h => h.status === 'ok'))

const reviewTone = (f: FindingListItem): 'warning' | 'muted' | 'ok' => (f.reviewStatus === 'pending' ? 'warning' : f.reviewStatus === 'dismissed' ? 'muted' : 'ok')
const isNew = (f: FindingListItem & { isNew: boolean }) => f.isNew || newIds.value.has(f.id)

function openHour(bar: HourlyBar) {
  const from = bar.hourStart
  const to = new Date(Date.parse(bar.hourStart) + 3_600_000).toISOString()
  void navigateTo({ path: '/app/tower/alerts', query: { period: 'custom', from, to } })
}
</script>

<template>
  <div class="flex flex-col gap-4" :class="wall && 'gap-6'">
    <TowerTopBar page="Resumen" :envelope="data" :points="activePoints" :stale="stale" :loading="status === 'pending'" @refresh="refresh()" />

    <div class="flex flex-wrap items-baseline gap-x-3">
      <h2 class="text-xl font-semibold" :class="wall && 'text-3xl'">
        Resumen operativo
      </h2>
      <span class="text-sm text-muted-foreground">{{ data?.period.label }}</span>
    </div>

    <TowerStaleBanner v-if="data && stale" :data-as-of="data.dataAsOf" />

    <section aria-label="Indicadores" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
      <template v-if="data">
        <TowerKpiTile v-for="tile in data.kpis" :key="tile.id" :tile="tile" :definition="KPI_DEFINITIONS[tile.id]" />
      </template>
      <TowerLoadError v-else-if="error" class="sm:col-span-2 lg:col-span-3 2xl:col-span-6" :error="error" :loading="status === 'pending'" @retry="refresh()" />
      <template v-else>
        <Skeleton v-for="i in 6" :key="i" class="h-32" />
      </template>
    </section>

    <div class="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Card class="gap-3 shadow-none">
        <CardHeader class="flex flex-row items-center justify-between">
          <CardTitle class="text-base">
            Mapa de puntos
          </CardTitle>
          <span class="text-xs text-muted-foreground">plano esquemático · estado en vivo</span>
        </CardHeader>
        <CardContent>
          <TowerPlanMap v-if="data" :points="data.map.points" />
          <TowerLoadError v-else-if="error" :error="error" :loading="status === 'pending'" @retry="refresh()" />
          <Skeleton v-else class="aspect-[620/330] w-full" />
        </CardContent>
      </Card>

      <Card class="gap-3 shadow-none">
        <CardHeader class="flex flex-row items-center justify-between gap-2">
          <CardTitle class="text-base">
            Alertas críticas
          </CardTitle>
          <div class="flex items-center gap-1">
            <Button variant="ghost" size="sm" :aria-pressed="sound.enabled.value" @click="sound.enabled.value = !sound.enabled.value">
              <BellRing v-if="sound.enabled.value" class="size-4" />
              <BellOff v-else class="size-4" />
              {{ sound.enabled.value ? 'Silenciar sonido' : 'Activar sonido' }}
            </Button>
            <Button variant="outline" size="sm" as-child>
              <NuxtLink :to="{ path: '/app/tower/alerts', query: { severity: 'critical', ...filters.apiQuery.value } }">
                Ver todas
              </NuxtLink>
            </Button>
          </div>
        </CardHeader>
        <CardContent class="px-0">
          <TowerLoadError v-if="error && !data" class="mx-6" :error="error" :loading="status === 'pending'" @retry="refresh()" />
          <p v-else-if="data && !data.feed.length" class="px-6 py-8 text-center text-sm text-muted-foreground">
            Sin hallazgos críticos en el período. Última verificación {{ fmtTime(data.generatedAt) }}.
          </p>
          <ul v-else class="max-h-[22rem] divide-y overflow-y-auto" data-testid="critical-feed">
            <li v-for="f in data?.feed ?? []" :key="f.id">
              <button
                type="button"
                data-testid="critical-feed-item"
                :data-new="isNew(f) ? 'true' : undefined"
                class="flex w-full items-center gap-3 border-l-4 px-4 py-2.5 text-left hover:bg-muted/50"
                :class="[isNew(f) ? 'border-l-status-critical bg-status-critical/5' : 'border-l-transparent', isDimmed(f.pointId) && 'opacity-60']"
                :data-real="isReal(f.pointId) ? 'true' : undefined"
                @click="openFinding(f)"
              >
                <span class="w-12 font-mono text-sm tabular-nums">{{ fmtTime(f.capturedAt) }}</span>
                <TowerEventTypeIcon :type-id="f.typeId" variant="tile" />
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-medium">{{ f.typeLabel }}</span>
                  <span class="block truncate text-xs text-muted-foreground">{{ f.pointId }} · {{ f.zoneName }} · {{ f.code }}<template v-if="isReal(f.pointId)"> · Datos reales · ZED Box</template><template v-else-if="isDimmed(f.pointId)"> · Datos simulados</template></span>
                </span>
                <span class="text-right text-xs">
                  <span :class="f.publishedOnTime === false ? 'text-status-critical' : 'text-muted-foreground'" class="block tabular-nums">
                    {{ f.publishedOnTime === false ? 'fuera de plazo · ' : '' }}{{ fmtLatency(f.latencySeconds) }}
                  </span>
                  <TowerStatusBadge :tone="reviewTone(f)" :label="REVIEW_LABELS[f.reviewStatus]" class="mt-0.5" />
                </span>
                <ChevronRight class="size-4 text-muted-foreground" />
              </button>
            </li>
          </ul>
        </CardContent>
      </Card>
    </div>

    <div class="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Card class="gap-3 shadow-none">
        <CardHeader>
          <CardTitle class="text-base">
            Hallazgos por hora
          </CardTitle>
        </CardHeader>
        <CardContent>
          <TowerHourlyBars v-if="data" :bars="data.hourly" :mode="data.hourlyMode" @select="openHour" />
          <TowerLoadError v-else-if="error" :error="error" :loading="status === 'pending'" @retry="refresh()" />
          <Skeleton v-else class="h-44 w-full" />
        </CardContent>
      </Card>

      <Card class="gap-3 shadow-none">
        <CardHeader class="flex flex-row items-center justify-between">
          <CardTitle class="text-base">
            Salud del sistema
          </CardTitle>
          <Button variant="outline" size="sm" as-child>
            <NuxtLink to="/app/tower/points">
              Abrir flota
            </NuxtLink>
          </Button>
        </CardHeader>
        <CardContent class="flex flex-col gap-1 px-3">
          <TowerLoadError v-if="error && !data" class="mx-3" :error="error" :loading="status === 'pending'" @retry="refresh()" />
          <NuxtLink
            v-for="h in attention"
            :key="h.component"
            :to="{ path: '/app/tower/points', query: { component: h.component } }"
            data-testid="health-row"
            class="flex items-start gap-3 rounded-md px-3 py-2 hover:bg-muted/50"
          >
            <TowerStatusBadge :tone="h.status === 'critical' ? 'critical' : 'warning'" :label="h.status === 'critical' ? 'Crítico' : 'Atención'" />
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-medium">{{ h.label }} · {{ h.value }}</span>
              <span class="block text-xs text-muted-foreground">{{ h.detail }}</span>
            </span>
          </NuxtLink>
          <p v-if="healthy.length" class="px-3 pt-1 text-xs text-muted-foreground">
            Normal: {{ healthy.map(h => h.label).join(' · ') }}
          </p>
        </CardContent>
      </Card>
    </div>
    <TowerFindingDialog v-model:open="findingOpen" :finding-id="findingId" :real="findingReal" @updated="refreshSoon()" />
  </div>
</template>
