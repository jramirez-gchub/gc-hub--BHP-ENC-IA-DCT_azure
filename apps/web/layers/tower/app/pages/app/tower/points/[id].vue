<script setup lang="ts">
import { Loader2, Radio, TriangleAlert } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { CameraDetail, LiveSession, OccupancyResponse, PointDetail, PointsResponse, PointStatus, TelemetryResponse } from '../../../../../shared/tower'
import { POINT_STATUS_LABELS, REVIEW_LABELS, ZONE_KIND_LABELS } from '../../../../../shared/tower'
import { fmtDateTime, fmtLatency, fmtPct, fmtTime } from '../../../../utils/tower-format'

definePageMeta({ title: 'Punto y cámaras', permission: 'tower:read' })

const route = useRoute()
const { can } = useCan()
const { $api } = useNuxtApp()
const id = computed(() => String(route.params.id))

const { data, status, error, refresh } = useApi<PointDetail>(() => `/api/tower/points/${id.value}`)
const { data: telemetry, refresh: refreshTelemetry } = useApi<TelemetryResponse>(() => `/api/tower/points/${id.value}/telemetry`, { query: { hours: 24 } })
// Occupancy map (ADR 0034): anonymous counts per cell, summed over the range, on the latest snapshot of the camera.
// Each camera has its own grid and frame: with 2 cameras or more the card offers a choice (the panoramic one by default).
const OCCUPANCY_RANGES = [{ value: '1', label: 'Última hora' }, { value: '24', label: 'Últimas 24 h' }] as const
const occupancyRange = ref<string>('1')
const occupancyCameraId = ref<string | null>(null)
const { data: occupancy, refresh: refreshOccupancy } = useApi<OccupancyResponse>(() => `/api/tower/points/${id.value}/occupancy?hours=${occupancyRange.value}${occupancyCameraId.value ? `&cameraId=${occupancyCameraId.value}` : ''}`)
const occupancyCamera = computed(() => {
  const cameras = data.value?.cameras ?? []
  return cameras.find(c => c.id === occupancy.value?.cameraId) ?? cameras.find(c => c.role === 'panoramic' && c.snapshot) ?? null
})
/** Cameras of the point with a grid in the range, in the order of the camera grid (panoramic first). */
const occupancyChoices = computed(() => {
  const withGrid = new Set(occupancy.value?.cameraIds ?? [])
  return (data.value?.cameras ?? []).filter(c => withGrid.has(c.id))
})
// A point change starts again from the default camera.
watch(id, () => { occupancyCameraId.value = null })
const { stale } = useStaleData(computed(() => data.value))

// Point selector: P-11 (real) and the simulated points are reachable without editing the URL.
const { data: fleet } = useApi<PointsResponse>('/api/tower/points')
const { isReal, isDimmed } = useRealPoints(computed(() => fleet.value ?? data.value))
const selectablePoints = computed(() => (fleet.value?.items ?? [])
  .filter(p => p.status !== 'not_activated')
  .sort((a, b) => Number(isReal(b.id)) - Number(isReal(a.id)) || a.id.localeCompare(b.id)))
const goToPoint = (value: unknown) => {
  if (typeof value === 'string' && value && value !== id.value) void navigateTo(`/app/tower/points/${value}`)
}

// Finding dialog: a recent finding opens here instead of leaving the point page.
const findingOpen = ref(false)
const findingId = ref<string | null>(null)
function openFinding(findingIdValue: string) {
  findingId.value = findingIdValue
  findingOpen.value = true
}

// Snapshots every 30 s (DIF-02). The query parameter avoids the browser cache.
const snapshotTick = ref(0)
let snapTimer: ReturnType<typeof setInterval> | undefined
let teleTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  snapTimer = setInterval(() => {
    snapshotTick.value++
    // The snapshot time and the camera state change with the live data of the edge (sim mode).
    void refresh()
  }, 30_000)
  teleTimer = setInterval(() => {
    void refreshTelemetry()
    void refreshOccupancy()
  }, 5 * 60_000)
})
onBeforeUnmount(() => {
  clearInterval(snapTimer)
  clearInterval(teleTimer)
  for (const cameraId of Object.keys(live.value)) void stopLive(cameraId, false)
})

// ---- P5-2 camera grid
// Cameras by role (ADR 0024): the panoramic cameras in a wide row, the PTZ cameras below. Works for 1 to 8 cameras.
const focused = ref<string | null>(null)
/** True while this user has the PTZ control: the chosen PTZ goes first and large. */
const controlling = ref(false)
const { user } = useUserSession()
const panoramic = computed(() => (data.value?.cameras ?? []).filter(c => c.role === 'panoramic'))
const ptzCameras = computed(() => (data.value?.cameras ?? []).filter(c => c.role === 'ptz'))
const selectedPtzId = ref<string | null>(null)
/** The PTZ to control: the chosen one, else the one this user already holds, else the first. */
const selectedPtz = computed(() => ptzCameras.value.find(c => c.id === selectedPtzId.value)
  ?? ptzCameras.value.find(c => c.ptz?.lockedBy?.sub === user.value?.sub)
  ?? ptzCameras.value[0])
const selectedPtzValue = computed({
  get: () => selectedPtz.value?.id ?? '',
  set: (value: string) => {
    if (value && !controlling.value) selectedPtzId.value = value
  },
})
const orderedPtz = computed(() => (controlling.value && selectedPtz.value ? [selectedPtz.value, ...ptzCameras.value.filter(c => c.id !== selectedPtz.value!.id)] : ptzCameras.value))
const focusedCamera = computed(() => (data.value?.cameras ?? []).find(c => c.id === focused.value))
const rows = computed(() => (focusedCamera.value && !controlling.value
  ? [{ key: 'focus', list: [focusedCamera.value], cols: '' }]
  : [
      { key: 'panoramic', list: panoramic.value, cols: panoramic.value.length > 1 ? 'sm:grid-cols-2' : '' },
      { key: 'ptz', list: orderedPtz.value, cols: controlling.value || ptzCameras.value.length >= 3 ? 'sm:grid-cols-3' : ptzCameras.value.length === 2 ? 'sm:grid-cols-2' : '' },
    ]))
function focus(camera: CameraDetail) {
  focused.value = camera.id
}

const live = ref<Record<string, LiveSession>>({})
const liveTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** Cameras with a live session request in flight: their button is disabled and a second click does nothing. */
const connecting = ref<Set<string>>(new Set())
/** The edge answers or fails in time, or the user waits at most this long (the edge timeout is 10 s plus network). */
const LIVE_REQUEST_TIMEOUT_MS = 15_000
const setConnecting = (cameraId: string, on: boolean) => {
  const next = new Set(connecting.value)
  if (on) next.add(cameraId)
  else next.delete(cameraId)
  connecting.value = next
}
async function startLive(camera: CameraDetail) {
  if (connecting.value.has(camera.id) || live.value[camera.id]) return
  setConnecting(camera.id, true)
  const controller = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, LIVE_REQUEST_TIMEOUT_MS)
  try {
    const session = await $api<LiveSession>(`/api/tower/cameras/${camera.id}/live-session`, { method: 'POST', signal: controller.signal })
    live.value = { ...live.value, [camera.id]: session }
    liveTimers.set(camera.id, setTimeout(() => void stopLive(camera.id, true), Date.parse(session.expiresAt) - Date.now()))
    toast.success(`Video en vivo de ${camera.code} por ${Math.round(camera.live.maxSessionSeconds / 60)} min`)
  }
  catch (error) {
    if (timedOut) {
      // The server may still open the session after the timeout: close it, so it does not stay reserved.
      void $api(`/api/tower/cameras/${camera.id}/live-session`, { method: 'DELETE' }).catch(() => {})
      toast.error('No se pudo abrir el video en vivo: el borde no respondió a tiempo.')
    }
    else {
      const reason = (error as { data?: { data?: { reason?: unknown } } })?.data?.data?.reason
      toast.error(typeof reason === 'string' && reason ? `No se pudo abrir el video en vivo: ${reason}.` : 'No se pudo abrir el video en vivo.')
    }
    void refresh()
  }
  finally {
    clearTimeout(timeout)
    setConnecting(camera.id, false)
  }
}
async function stopLive(cameraId: string, expired: boolean) {
  clearTimeout(liveTimers.get(cameraId))
  liveTimers.delete(cameraId)
  live.value = Object.fromEntries(Object.entries(live.value).filter(([key]) => key !== cameraId))
  try {
    await $api(`/api/tower/cameras/${cameraId}/live-session`, { method: 'DELETE' })
  }
  catch {
    // The session expires on the server anyway.
  }
  if (expired) toast.info('La sesión en vivo terminó. La cámara vuelve a snapshot.')
}
const snapshotUrl = (c: CameraDetail) => (c.snapshot ? `${c.snapshot.url}?t=${snapshotTick.value}` : null)

// ---- P5-4 telemetry
const series = computed(() => {
  const s = telemetry.value?.samples ?? []
  return {
    battery: s.map(x => ({ at: x.at, value: x.batterySocPct })),
    solar: s.map(x => ({ at: x.at, value: x.solarW })),
    latency: s.map(x => ({ at: x.at, value: x.linkLatencyMs })),
    temp: s.map(x => ({ at: x.at, value: x.edgeTempC })),
    cpu: s.map(x => ({ at: x.at, value: x.cpuPct })),
    gpu: s.map(x => ({ at: x.at, value: x.gpuPct })),
    framesVideo: s.map(x => ({ at: x.at, value: x.framesVideo })),
    framesAnalyzed: s.map(x => ({ at: x.at, value: x.framesAnalyzed })),
  }
})
/** Mean ms per analysed frame of the newest sample that has it. */
const inferenceNow = computed(() => [...(telemetry.value?.samples ?? [])].reverse().find(x => x.inferenceMs !== null)?.inferenceMs ?? null)

const tone = (s: PointStatus) => ({ operating: 'ok', attention: 'warning', offline: 'critical', maintenance: 'warning', relocating: 'muted', not_activated: 'muted' } as const)[s]
/** The PTZ control moves the chosen PTZ only: show its live video, so the user sees the movement. */
let liveOpenedByControl = false
function onPtzControl(taken: boolean) {
  const camera = selectedPtz.value
  controlling.value = taken && !!camera
  if (!camera) return
  if (!taken) {
    // Back to the state before the control: close the live video only if the control opened it.
    if (liveOpenedByControl && live.value[camera.id]) void stopLive(camera.id, false)
    liveOpenedByControl = false
    return
  }
  if (live.value[camera.id]) return
  if (camera.live.available && can('tower-cameras:live')) {
    liveOpenedByControl = true
    void startLive(camera)
  }
  else {
    toast.info('El control mueve la PTZ elegida. Su video en vivo no está disponible ahora.')
  }
}
/** Click to move: with the control, on the first panoramic of a real point (only a real edge has the calibration). */
const ptzPad = ref<{ aim: (point: { x: number, y: number }) => void } | null>(null)
const canAim = (camera: CameraDetail) => controlling.value && isReal(id.value) && camera.id === panoramic.value[0]?.id
/** While MLAC runs, the panoramic and the chosen PTZ show a notice instead of their image. */
const calibrating = ref(false)
const isCalibrating = (camera: CameraDetail) => calibrating.value && (camera.id === panoramic.value[0]?.id || camera.id === selectedPtz.value?.id)
function onCalibration(running: boolean) {
  calibrating.value = running
  if (!running) return
  for (const camera of data.value?.cameras ?? []) {
    if (isCalibrating(camera) && live.value[camera.id]) void stopLive(camera.id, false)
  }
}
const incidentOpen = ref(false)
</script>

<template>
  <div class="flex flex-col gap-4">
    <TowerTopBar :page="`Punto ${id}`" :envelope="data" :point-real="data?.real" :periods="[]" :show-shift="false" :stale="stale" :loading="status === 'pending'" @refresh="refresh(); refreshTelemetry()" />

    <div v-if="selectablePoints.length" class="flex flex-wrap items-center gap-2" data-testid="point-selector">
      <span id="point-selector-label" class="text-sm text-muted-foreground">Punto</span>
      <Select :model-value="id" @update:model-value="goToPoint">
        <SelectTrigger size="sm" class="w-80" aria-labelledby="point-selector-label">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="p in selectablePoints" :key="p.id" :value="p.id" :class="isDimmed(p.id) && 'opacity-60'">
            {{ p.id }} · {{ p.name }} · {{ isReal(p.id) ? 'Datos reales · ZED Box' : 'Datos simulados' }}
          </SelectItem>
        </SelectContent>
      </Select>
    </div>

    <TowerLoadError v-if="error && error.statusCode !== 404" :error="error" :loading="status === 'pending'" @retry="refresh()" />
    <p v-else-if="error" class="py-10 text-center text-sm text-muted-foreground">
      El punto no existe, no está activado o no está en tu alcance.
      <NuxtLink to="/app/tower/points" class="underline">
        Volver a la flota
      </NuxtLink>
    </p>

    <template v-else-if="data">
      <TowerStaleBanner v-if="stale" :data-as-of="data.dataAsOf" />
      <!-- P5-1 header -->
      <Card class="gap-2 shadow-none">
        <CardContent class="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-xl font-semibold">
                {{ data.id }} · {{ data.name }}
              </h2>
              <TowerStatusBadge :tone="tone(data.status)" :label="POINT_STATUS_LABELS[data.status]" />
              <TowerRealBadge v-if="data.real" />
              <TowerStatusBadge v-else-if="data.liveSource === 'simulated_edge'" tone="simulated" label="Reporta desde el borde simulado" data-testid="live-source-badge" />
            </div>
            <p v-if="data.statusReason" class="text-sm text-muted-foreground">
              {{ data.statusReason }}
            </p>
            <p class="mt-1 text-xs text-muted-foreground tabular-nums">
              Activado {{ fmtDateTime(data.activatedAt) }} · software {{ data.edge?.softwareVersion }} · modelo {{ data.edge?.modelVersion }} · reglas {{ data.edge?.rulesVersion }}
              · {{ data.location?.lat }}, {{ data.location?.lon }} · disponibilidad del mes {{ fmtPct(data.availabilityMonthPct) }}
            </p>
            <p class="mt-1 text-xs text-muted-foreground">
              Zonas: {{ data.zones.map(z => `${z.name} (${ZONE_KIND_LABELS[z.kind].toLowerCase()})`).join(' · ') }}
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" as-child>
              <NuxtLink :to="{ path: '/app/tower/config/zones', query: { pointId: data.id } }">
                Ver zonas del punto
              </NuxtLink>
            </Button>
            <Button v-if="can('tower-incidents:write')" variant="outline" size="sm" @click="incidentOpen = true">
              <TriangleAlert class="size-4" /> Reportar falla
            </Button>
          </div>
        </CardContent>
      </Card>

      <div class="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <!-- P5-2 cameras -->
        <Card class="gap-3 shadow-none">
          <CardHeader class="flex flex-row items-center justify-between">
            <CardTitle class="text-base">
              Cámaras
            </CardTitle>
            <span v-if="controlling" class="text-xs text-muted-foreground" data-testid="cameras-control-mode">
              Vista de control: PTZ elegida ampliada
            </span>
            <Button v-else-if="focusedCamera" variant="outline" size="sm" data-testid="cameras-show-all" @click="focused = null">
              Ver todas las cámaras
            </Button>
          </CardHeader>
          <CardContent class="flex flex-col gap-3" data-testid="cameras-grid">
            <template v-for="row in rows" :key="row.key">
              <div v-if="row.list.length" class="grid gap-3" :class="row.cols" :data-testid="`cameras-row-${row.key}`">
                <div v-for="c in row.list" :key="c.id" class="overflow-hidden rounded-[10px] border" :class="controlling && c.id === selectedPtz?.id && 'ring-2 ring-primary/60 sm:col-span-3'" :data-testid="`camera-${c.code}`">
                  <div class="relative bg-muted">
                    <TowerLivePlayer v-if="live[c.id]?.transport === 'webrtc'" :session="live[c.id]!" :label="c.label" />
                    <button v-else-if="c.snapshot" type="button" class="block w-full" :aria-label="`Ampliar ${c.label}`" @click="focus(c)">
                      <img :src="snapshotUrl(c) ?? undefined" :alt="`Snapshot anonimizado de ${c.label}`" class="w-full object-cover" :class="[c.role === 'panoramic' ? 'aspect-[21/9]' : 'aspect-video', !c.online && 'opacity-50 grayscale']">
                    </button>
                    <div v-else class="flex w-full items-center justify-center text-sm text-muted-foreground" :class="c.role === 'panoramic' ? 'aspect-[21/9]' : 'aspect-video'" :data-testid="`camera-${c.code}-no-image`">
                      Sin imagen
                    </div>
                    <TowerAimOverlay v-if="canAim(c) && !isCalibrating(c)" @aim="ptzPad?.aim($event)" />
                    <div v-if="isCalibrating(c)" class="absolute inset-0 flex items-center justify-center bg-black text-sm text-white" role="status" data-testid="camera-calibrating">
                      Calibración en proceso
                    </div>
                    <span class="pointer-events-none absolute top-2 left-2 rounded-sm bg-black/60 px-1.5 py-0.5 text-[11px] text-white">{{ c.code }} · {{ live[c.id] ? 'EN VIVO' : c.snapshot ? `snapshot ${fmtTime(c.snapshot.at)}` : 'sin snapshot' }}{{ controlling && c.id === selectedPtz?.id ? ' · control tuyo' : '' }}</span>
                  </div>
                  <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <span class="text-muted-foreground">
                      {{ c.label }} · {{ c.role === 'panoramic' ? `${c.fovDeg}° fija` : `pan ${c.panDeg}°` }} · {{ c.rangeM }} m
                      <span v-if="!c.live.available && c.live.reasonUnavailable" class="text-status-warning" :data-testid="`camera-${c.code}-unavailable`"> · {{ c.live.reasonUnavailable }}</span>
                    </span>
                    <template v-if="can('tower-cameras:live')">
                      <Button v-if="live[c.id]" size="xs" variant="outline" @click="stopLive(c.id, false)">
                        Volver a snapshot
                      </Button>
                      <Button v-else size="xs" variant="outline" :disabled="!c.live.available || connecting.has(c.id) || isCalibrating(c)" :aria-busy="connecting.has(c.id)" :title="c.live.reasonUnavailable ?? 'Video en vivo anonimizado'" :data-testid="`camera-${c.code}-live`" @click="startLive(c)">
                        <Loader2 v-if="connecting.has(c.id)" class="size-3 animate-spin" />
                        <Radio v-else class="size-3 text-brand-live" />
                        {{ connecting.has(c.id) ? 'Conectando…' : 'En vivo' }}
                      </Button>
                    </template>
                  </div>
                </div>
              </div>
            </template>
          </CardContent>
          <p class="px-6 text-xs text-muted-foreground">
            El video en vivo también llega anonimizado (TBD-04). Máximo 5 min por sesión.
          </p>
        </Card>

        <div class="flex flex-col gap-4">
          <!-- P5-3 PTZ -->
          <Card v-if="selectedPtz?.ptz && can('tower-cameras:ptz')" class="gap-3 shadow-none">
            <CardHeader>
              <CardTitle class="text-base">
                Control de una cámara PTZ
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div v-if="ptzCameras.length > 1" class="mb-3 flex flex-wrap items-center gap-2">
                <span id="ptz-selector-label" class="text-xs text-muted-foreground">PTZ a controlar</span>
                <ToggleGroup v-model="selectedPtzValue" type="single" variant="outline" size="sm" aria-labelledby="ptz-selector-label" :disabled="controlling" data-testid="ptz-selector">
                  <ToggleGroupItem v-for="c in ptzCameras" :key="c.id" :value="c.id" :aria-label="`Controlar ${c.code}`">
                    {{ c.code }}
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              <p class="mb-3 text-xs text-muted-foreground">
                El control mueve la PTZ que elijas ({{ selectedPtz.code }}).<template v-if="isReal(id)"> Con el control, un clic en la panorámica apunta la PTZ a ese lugar.</template> Las otras cámaras mantienen su posición de vigilancia. Al tomar el control, esa PTZ se amplía y se abre su video en vivo. Al liberar el control, la vista vuelve a su estado anterior.
              </p>
              <TowerPtzPad v-if="selectedPtz.online" :key="selectedPtz.id" ref="ptzPad" :camera-id="selectedPtz.id" :ptz="selectedPtz.ptz" @control="onPtzControl" />
              <p v-else class="text-sm text-muted-foreground">
                Sin enlace. El control no está disponible.
              </p>
              <TowerMlacPanel v-if="selectedPtz.online && isReal(id) && can('tower-cameras:calibrate')" :key="`mlac-${selectedPtz.id}`" class="mt-3" :camera-id="selectedPtz.id" :locked-by-other="!!selectedPtz.ptz.lockedBy && selectedPtz.ptz.lockedBy.sub !== user?.sub" @running="onCalibration" />
            </CardContent>
          </Card>

          <!-- P5-5 recent findings -->
          <Card class="gap-2 shadow-none">
            <CardHeader class="flex flex-row items-center justify-between">
              <CardTitle class="text-base">
                Hallazgos recientes
              </CardTitle>
              <Button variant="outline" size="sm" as-child>
                <NuxtLink :to="{ path: '/app/tower/alerts', query: { pointIds: data.id } }">
                  Ver en Alertas
                </NuxtLink>
              </Button>
            </CardHeader>
            <CardContent class="px-0">
              <ul class="divide-y">
                <li v-for="f in data.recentFindings" :key="f.id">
                  <button type="button" class="flex w-full items-center gap-3 px-4 py-2 text-left text-sm hover:bg-muted/50" :class="isDimmed(data.id) && 'opacity-60'" data-testid="recent-finding" @click="openFinding(f.id)">
                    <span class="w-24 font-mono text-xs tabular-nums">{{ fmtDateTime(f.capturedAt) }}</span>
                    <TowerEventTypeIcon :type-id="f.typeId" />
                    <span class="min-w-0 flex-1 truncate">{{ f.typeLabel }} · {{ f.zoneName }}</span>
                    <span class="text-xs text-muted-foreground tabular-nums">{{ fmtLatency(f.latencySeconds) }}</span>
                    <TowerStatusBadge :tone="f.reviewStatus === 'pending' ? 'warning' : f.reviewStatus === 'dismissed' ? 'muted' : 'ok'" :label="REVIEW_LABELS[f.reviewStatus]" />
                  </button>
                </li>
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>

      <!-- Occupancy map: anonymous heat map of where people stood (ADR 0034) -->
      <Card class="gap-3 shadow-none" data-testid="occupancy-card">
        <CardHeader class="flex flex-row items-center justify-between gap-2">
          <CardTitle class="text-base">
            Mapa de calor
          </CardTitle>
          <div class="flex flex-wrap items-center gap-2">
            <ToggleGroup v-if="occupancyChoices.length > 1" :model-value="occupancy?.cameraId ?? undefined" type="single" variant="outline" size="sm" aria-label="Cámara del mapa de calor" data-testid="occupancy-camera" @update:model-value="(v: unknown) => { if (typeof v === 'string' && v) occupancyCameraId = v }">
              <ToggleGroupItem v-for="c in occupancyChoices" :key="c.id" :value="c.id" :aria-label="`Mapa de calor de ${c.label}`">
                {{ c.code }}
              </ToggleGroupItem>
            </ToggleGroup>
            <ToggleGroup :model-value="occupancyRange" type="single" variant="outline" size="sm" aria-label="Rango del mapa de calor" data-testid="occupancy-range" @update:model-value="(v: unknown) => { if (typeof v === 'string' && v) occupancyRange = v }">
              <ToggleGroupItem v-for="r in OCCUPANCY_RANGES" :key="r.value" :value="r.value">
                {{ r.label }}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        </CardHeader>
        <CardContent>
          <TowerOccupancyMap
            v-if="occupancy"
            :occupancy="occupancy"
            :image-url="occupancyCamera?.snapshot ? `${occupancyCamera.snapshot.url}?t=${snapshotTick}` : null"
            :alt="`Snapshot anonimizado de ${occupancyCamera?.label ?? 'la cámara'}`"
          />
          <Skeleton v-else class="aspect-[21/9] w-full" />
          <p class="mt-2 text-xs text-muted-foreground">
            Cuenta anónima de presencias por celda. No identifica a nadie ni guarda recorridos.
          </p>
        </CardContent>
      </Card>

      <!-- P5-4 telemetry -->
      <Card class="gap-3 shadow-none">
        <CardHeader class="flex flex-row items-center justify-between">
          <CardTitle class="text-base">
            Telemetría 24 h
          </CardTitle>
          <span class="text-xs text-muted-foreground">cada 5 min · las franjas rojas son intervalos sin datos</span>
        </CardHeader>
        <CardContent v-if="telemetry" class="grid gap-4 md:grid-cols-2">
          <TowerLineChart title="Batería" unit="%" :points="series.battery" :min="0" :max="100" :limit="{ value: telemetry.limits.batteryLowPct, label: `Bajo ${telemetry.limits.batteryLowPct} %` }" />
          <TowerLineChart title="Generación solar" unit="W" :points="series.solar" :min="0" />
          <TowerLineChart title="Latencia del enlace" unit="ms" :points="series.latency" :min="0" />
          <TowerLineChart title="Temperatura del borde" unit="°C" :points="series.temp" :limit="{ value: telemetry.limits.edgeTempMaxC, label: `Máx. ${telemetry.limits.edgeTempMaxC} °C` }" />
          <TowerLineChart title="CPU y GPU del borde" unit="%" :points="series.cpu" label="CPU" :second="{ label: 'GPU', points: series.gpu }" :min="0" :max="100" />
          <TowerLineChart
            title="Cuadros procesados" unit="cuadros" :points="series.framesVideo" label="Video" :second="{ label: 'Analizados', points: series.framesAnalyzed }" :min="0"
            :current="inferenceNow === null ? 'sin datos' : `${inferenceNow} ms por cuadro`"
          />
        </CardContent>
        <CardContent v-else>
          <Skeleton class="h-56 w-full" />
        </CardContent>
      </Card>

      <Card v-if="data.maintenance.length" class="gap-2 shadow-none">
        <CardHeader>
          <CardTitle class="text-base">
            Mantenciones del punto
          </CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-1 text-sm">
          <p v-for="m in data.maintenance" :key="m.id">
            <span class="tabular-nums">{{ fmtDateTime(m.start) }} – {{ fmtTime(m.end) }}</span> · {{ m.title }}
            <span class="text-muted-foreground">· {{ m.impact }}</span>
          </p>
        </CardContent>
      </Card>

      <TowerFindingDialog v-model:open="findingOpen" :finding-id="findingId" :real="data.real" @updated="refresh()" />
      <TowerIncidentDialog v-model:open="incidentOpen" :points="[{ id: data.id, name: data.name }]" :point-id="data.id" />
    </template>
    <Skeleton v-else class="h-96 w-full" />
  </div>
</template>
