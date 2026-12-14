<script setup lang="ts">
import { History, PenLine, Save, Send, Trash2, Undo2 } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import type { EventTypeId, PointsResponse, ZoneKind } from '../../shared/tower'
import { EVENT_TYPE_IDS, EVENT_TYPE_LABELS, ZONE_KIND_LABELS, ZONE_KINDS } from '../../shared/tower'
import type { Zone, ZonesResponse, ZoneVersion, ZoneVersionsResponse } from '../../shared/tower-config'
import { MAX_VERTICES, zoneChanges } from '../../shared/tower-config'
import type { SpatialResponse } from '../../shared/tower-spatial'
import { fmtDateTime } from '../utils/tower-format'

/** P9 · Zonas y polígonos: editor, zone properties, draft, publication and history (P9-2 to P9-4). */
const route = useRoute()
const router = useRouter()
const { $api } = useNuxtApp()

const { data: fleet } = useApi<PointsResponse>('/api/tower/points')
const activePoints = computed(() => (fleet.value?.items ?? []).filter(p => p.activation === 'active'))
const pointId = computed(() => {
  const value = route.query.pointId
  return typeof value === 'string' && /^P-\d{2}$/.test(value) ? value : activePoints.value[0]?.id
})

// ---- server state and local working copy
const server = ref<ZonesResponse | null>(null)
const zones = ref<Zone[]>([])
const coverage = ref<SpatialResponse['coverage']>([])
const selectedId = ref<string | null>(null)
const loadError = ref(false)
const copy = (items: Zone[]): Zone[] => JSON.parse(JSON.stringify(items)) as Zone[]

function apply(res: ZonesResponse) {
  server.value = res
  zones.value = copy(res.items)
  if (!zones.value.some(z => z.id === selectedId.value)) selectedId.value = zones.value[0]?.id ?? null
}
async function load() {
  if (!pointId.value) return
  loadError.value = false
  try {
    const [res, plan] = await Promise.all([
      $api<ZonesResponse>('/api/tower/zones', { query: { pointId: pointId.value } }),
      $api<SpatialResponse>('/api/tower/spatial', { query: { pointId: pointId.value } }),
    ])
    coverage.value = plan.coverage
    apply(res)
  }
  catch {
    loadError.value = true
  }
}
watch(pointId, load, { immediate: true })

const selected = computed(() => zones.value.find(z => z.id === selectedId.value) ?? null)
const isDirty = (z: Zone) => JSON.stringify(z) !== JSON.stringify(server.value?.items.find(s => s.id === z.id))
const dirty = computed(() => zones.value.filter(isDirty))
/** Changes against the published version, with the edits that are not saved yet. */
const pending = computed(() => (server.value ? zoneChanges(server.value.published, zones.value) : []))

// ---- editor events
const drawing = ref(false)
const editor = ref<{ removeActive: () => void, active: number | null } | null>(null)
function onUpdate(id: string, polygon: [number, number][]) {
  const zone = zones.value.find(z => z.id === id)
  if (zone) zone.polygon = polygon
}
const busy = ref(false)
async function run(action: () => Promise<ZonesResponse>, done: string) {
  busy.value = true
  try {
    apply(await action())
    toast.success(done)
    return true
  }
  catch (error) {
    const status = (error as { statusCode?: number }).statusCode
    toast.error(status === 409 ? 'La acción no se puede aplicar en el estado actual.' : status === 400 ? 'Hay un dato inválido. Revisa el nombre y los vértices.' : 'No se pudo completar la acción.')
    return false
  }
  finally {
    busy.value = false
  }
}
const body = (z: Zone) => ({ name: z.name, kind: z.kind, polygon: z.polygon, activeEventTypeIds: z.activeEventTypeIds, schedule: z.schedule })

async function onCreate(polygon: [number, number][]) {
  drawing.value = false
  if (!pointId.value) return
  const before = new Set(zones.value.map(z => z.id))
  const name = `Z-Zona ${zones.value.length + 1}`
  const ok = await run(() => $api<ZonesResponse>('/api/tower/zones', { method: 'POST', body: { pointId: pointId.value, name, kind: 'monitoring', polygon, activeEventTypeIds: [], schedule: 'always' } }), 'Zona creada como borrador. Define su nombre, tipo y reglas.')
  if (ok) selectedId.value = zones.value.find(z => !before.has(z.id))?.id ?? selectedId.value
}
async function saveDraft() {
  let last: ZonesResponse | null = null
  busy.value = true
  try {
    for (const z of dirty.value) last = await $api<ZonesResponse>(`/api/tower/zones/${z.id}`, { method: 'PUT', body: body(z) })
    if (last) apply(last)
    toast.success('Borrador guardado. El punto sigue con la versión publicada.')
  }
  catch {
    toast.error('No se pudo guardar el borrador. Revisa el nombre y los vértices.')
  }
  finally {
    busy.value = false
  }
}

const deleteOpen = ref(false)
async function confirmDelete() {
  const zone = selected.value
  if (zone) await run(() => $api<ZonesResponse>(`/api/tower/zones/${zone.id}`, { method: 'DELETE' }), `Zona ${zone.name} eliminada en el borrador.`)
}
const discardOpen = ref(false)
const confirmDiscard = () => (server.value?.draft ? discardServerDraft() : load())
const discardServerDraft = () => run(() => $api<ZonesResponse>('/api/tower/zones/discard', { method: 'POST', body: { pointId: pointId.value } }), 'Borrador descartado.')

// ---- publish (P9-4)
const publishOpen = ref(false)
const reason = ref('')
async function publish() {
  const ok = await run(() => $api<ZonesResponse>('/api/tower/zones/publish', { method: 'POST', body: { pointId: pointId.value, reason: reason.value.trim() } }), server.value?.pointOnline ? 'Versión publicada y enviada al punto.' : 'Versión publicada. Queda pendiente de envío: el punto no tiene enlace.')
  if (ok) {
    publishOpen.value = false
    reason.value = ''
  }
}

// ---- history
const historyOpen = ref(false)
const versions = ref<ZoneVersion[]>([])
watch(historyOpen, async (open) => {
  if (!open || !pointId.value) return
  try {
    versions.value = (await $api<ZoneVersionsResponse>('/api/tower/zones/versions', { query: { pointId: pointId.value } })).items
  }
  catch {
    versions.value = []
  }
})
async function restore(version: number) {
  const ok = await run(() => $api<ZonesResponse>('/api/tower/zones/restore', { method: 'POST', body: { pointId: pointId.value, version } }), `La versión ${version} está en el borrador. Publica para aplicarla en el punto.`)
  if (ok) historyOpen.value = false
}

// ---- properties (P9-3)
const SCHEDULES = [{ value: 'always', label: 'Siempre' }, { value: '08:00-20:00', label: 'Turno día · 08:00–20:00' }, { value: '20:00-08:00', label: 'Turno noche · 20:00–08:00' }]
function toggleRule(type: EventTypeId, on: boolean) {
  if (!selected.value) return
  const set = new Set(selected.value.activeEventTypeIds)
  if (on) set.add(type)
  else set.delete(type)
  selected.value.activeEventTypeIds = EVENT_TYPE_IDS.filter(t => set.has(t))
}
const nameError = computed(() => (selected.value && !/^[\p{L}\d][\p{L}\d .·-]{2,39}$/u.test(selected.value.name.trim()) ? 'Usa de 3 a 40 letras, números, espacios, puntos o guiones.' : ''))
const camera = (id: string) => id.split('-').slice(2).join('-')
const deliveryLabel = computed(() => (server.value?.delivery === 'pending_delivery' ? 'pendiente de envío al punto' : 'entregada al punto'))
</script>

<template>
  <div class="flex flex-col gap-4">
    <Card class="shadow-none">
      <CardContent class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-3">
          <Select v-if="activePoints.length" :model-value="pointId" @update:model-value="v => router.replace({ query: { ...route.query, pointId: String(v) } })">
            <SelectTrigger size="sm" class="w-72" aria-label="Punto">
              <span class="text-muted-foreground">Punto</span><SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="p in activePoints" :key="p.id" :value="p.id">
                {{ p.id }} · {{ p.name }}
              </SelectItem>
            </SelectContent>
          </Select>
          <template v-if="server">
            <TowerStatusMark :status="server.delivery === 'delivered' ? 'ok' : 'warning'" :label="`Publicada: versión ${server.publishedVersion} · ${deliveryLabel}`" data-testid="zones-published" />
            <TowerStatusMark v-if="pending.length" status="warning" :label="`Borrador: versión ${server.publishedVersion + 1} · ${pending.length} ${pending.length === 1 ? 'cambio' : 'cambios'} sin publicar`" data-testid="zones-draft" />
            <TowerStatusMark v-if="!server.pointOnline" status="critical" label="Punto sin enlace" />
          </template>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" @click="historyOpen = true">
            <History class="size-4" /> Ver historial
          </Button>
          <Button variant="ghost" size="sm" :disabled="busy || (!server?.draft && !dirty.length)" @click="discardOpen = true">
            <Undo2 class="size-4" /> Descartar borrador
          </Button>
          <Button variant="outline" size="sm" :disabled="busy || !dirty.length || !!nameError" data-testid="zones-save" @click="saveDraft">
            <Save class="size-4" /> Guardar borrador
          </Button>
          <Button size="sm" :disabled="busy || !server?.draft || dirty.length > 0" :title="dirty.length ? 'Guarda el borrador antes de publicar.' : undefined" data-testid="zones-publish" @click="publishOpen = true">
            <Send class="size-4" /> Publicar en el punto
          </Button>
        </div>
      </CardContent>
    </Card>

    <p v-if="loadError" class="rounded-md border px-3 py-8 text-center text-sm text-muted-foreground">
      No se pudieron cargar las zonas del punto.
    </p>
    <div v-else-if="server && pointId" class="grid gap-4 xl:grid-cols-[16rem_minmax(0,1fr)_20rem]">
      <Card class="gap-3 shadow-none">
        <CardHeader class="flex flex-row items-center justify-between">
          <CardTitle class="text-base">
            Zonas
          </CardTitle>
          <span class="text-xs text-muted-foreground tabular-nums">{{ zones.length }}</span>
        </CardHeader>
        <CardContent class="flex flex-col gap-2">
          <ul class="flex flex-col gap-1.5">
            <li v-for="z in zones" :key="z.id">
              <button
                type="button"
                class="flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                :class="z.id === selectedId ? 'border-muted-foreground bg-muted font-medium' : 'hover:bg-muted/50'"
                :aria-pressed="z.id === selectedId"
                :data-testid="`zone-item-${z.id}`"
                @click="selectedId = z.id"
              >
                <span class="min-w-0">
                  <span class="block truncate">{{ z.name }}</span>
                  <span class="block text-xs font-normal text-muted-foreground">{{ ZONE_KIND_LABELS[z.kind].replace('Zona de ', '').replace('Zona ', '') }} · {{ z.polygon.length }} vértices</span>
                </span>
                <TowerStatusBadge v-if="isDirty(z)" tone="warning" label="Sin guardar" />
                <TowerStatusBadge v-else-if="z.draftVersion" tone="warning" label="Borrador" />
              </button>
            </li>
          </ul>
          <Button :variant="drawing ? 'secondary' : 'outline'" size="sm" :disabled="busy" data-testid="zones-draw" @click="drawing = !drawing">
            <PenLine class="size-4" /> {{ drawing ? 'Cancelar dibujo' : 'Dibujar polígono' }}
          </Button>
          <p class="text-xs text-muted-foreground">
            Clic agrega un vértice. Doble clic o Enter cierra la zona. Esc cancela.
          </p>
        </CardContent>
      </Card>

      <Card class="gap-3 shadow-none">
        <CardHeader class="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle class="text-base">
              Editor de polígonos
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              Plano del punto en metros. La cobertura de las cámaras sirve de referencia.
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" :disabled="!selected || drawing || (selected?.polygon.length ?? 0) <= 3" @click="editor?.removeActive()">
              Eliminar vértice
            </Button>
            <Button variant="outline" size="sm" :disabled="!selected || drawing || busy" data-testid="zones-delete" @click="deleteOpen = true">
              <Trash2 class="size-4" /> Eliminar zona
            </Button>
          </div>
        </CardHeader>
        <CardContent class="flex flex-col gap-2">
          <TowerZoneEditor
            ref="editor"
            class="mx-auto w-full max-w-[44rem]"
            :zones="zones" :published="server.published" :selected-id="selectedId" :drawing="drawing" :coverage="coverage" :point-id="pointId"
            @select="id => (selectedId = id)" @update="onUpdate" @create="onCreate" @cancel-draw="drawing = false"
          />
          <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Ayuda del editor">
            <li class="inline-flex items-center gap-1.5">
              <span class="size-3 rounded-[3px] bg-foreground" />Vértice: arrastra para mover
            </li>
            <li class="inline-flex items-center gap-1.5">
              <span class="size-2.5 rounded-full border-2 border-foreground" />Punto medio: clic inserta un vértice
            </li>
            <li class="inline-flex items-center gap-1.5">
              <span class="w-5 border-t border-dashed border-muted-foreground" />Versión publicada
            </li>
            <li>Flechas: mueven 1 m (0,1 m con Mayús). Supr: elimina el vértice.</li>
          </ul>
          <p class="text-xs text-muted-foreground">
            El editor usa el plano del punto. El dibujo sobre la imagen de la cámara necesita la calibración de cada cámara (por definir).
          </p>
        </CardContent>
      </Card>

      <div class="flex flex-col gap-4">
        <Card class="gap-3 shadow-none">
          <CardHeader class="flex flex-row items-center justify-between">
            <CardTitle class="text-base">
              Propiedades de la zona
            </CardTitle>
            <TowerStatusBadge v-if="selected && (isDirty(selected) || selected.draftVersion)" tone="warning" label="Borrador" />
          </CardHeader>
          <CardContent>
            <form v-if="selected" class="flex flex-col gap-3" @submit.prevent="saveDraft">
              <div class="grid gap-1.5">
                <Label for="zone-name">Nombre</Label>
                <Input id="zone-name" v-model="selected.name" maxlength="40" :aria-invalid="!!nameError" />
                <p v-if="nameError" class="text-xs text-destructive" role="alert">
                  {{ nameError }}
                </p>
              </div>
              <div class="grid gap-1.5">
                <Label for="zone-kind">Tipo de zona</Label>
                <Select :model-value="selected.kind" @update:model-value="v => { selected!.kind = v as ZoneKind; selected!.kindLabel = ZONE_KIND_LABELS[v as ZoneKind] }">
                  <SelectTrigger id="zone-kind" class="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="k in ZONE_KINDS" :key="k" :value="k">
                      {{ ZONE_KIND_LABELS[k] }}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <fieldset class="grid gap-2">
                <legend class="mb-2 text-sm font-medium">
                  Reglas activas en la zona
                </legend>
                <label v-for="t in EVENT_TYPE_IDS" :key="t" class="flex items-center justify-between gap-3 text-sm">
                  <span class="flex items-center gap-2">
                    <TowerEventTypeIcon :type-id="t" />
                    {{ EVENT_TYPE_LABELS[t] }}
                  </span>
                  <Switch :model-value="selected.activeEventTypeIds.includes(t)" :data-testid="`rule-${t}`" @update:model-value="on => toggleRule(t, on)" />
                </label>
              </fieldset>
              <div class="grid gap-1.5">
                <Label for="zone-schedule">Horario</Label>
                <Select v-model="selected.schedule">
                  <SelectTrigger id="zone-schedule" class="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="s in SCHEDULES" :key="s.value" :value="s.value">
                      {{ s.label }}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <dl class="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1 text-sm">
                <dt class="text-muted-foreground">
                  Cámaras
                </dt>
                <dd>{{ selected.cameraIds.map(camera).join(' · ') || '—' }}</dd>
                <dt class="text-muted-foreground">
                  Vértices
                </dt>
                <dd class="tabular-nums">
                  {{ selected.polygon.length }} (máximo {{ MAX_VERTICES }})
                </dd>
              </dl>
            </form>
            <p v-else class="py-4 text-sm text-muted-foreground">
              Elige una zona o dibuja un polígono nuevo.
            </p>
          </CardContent>
        </Card>

        <Card class="gap-2 shadow-none" data-testid="zones-pending">
          <CardHeader>
            <CardTitle class="text-base">
              Cambios sin publicar
            </CardTitle>
          </CardHeader>
          <CardContent class="flex flex-col gap-2">
            <ol v-if="pending.length" class="flex list-decimal flex-col gap-1 pl-5 text-sm">
              <li v-for="c in pending" :key="c">
                {{ c }}
              </li>
            </ol>
            <p v-else class="text-sm text-muted-foreground">
              Sin cambios. El borrador es igual a la versión publicada.
            </p>
            <p class="text-xs text-muted-foreground">
              Publicar pide un motivo. Si el punto no tiene enlace, la versión queda "Pendiente de envío".
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
    <Skeleton v-else class="h-96 w-full" />

    <Dialog v-model:open="publishOpen">
      <DialogContent class="sm:max-w-lg" data-testid="publish-dialog">
        <DialogHeader>
          <DialogTitle>Publicar la versión {{ (server?.publishedVersion ?? 0) + 1 }} en {{ pointId }}</DialogTitle>
          <DialogDescription>
            El punto aplica estos cambios. {{ server?.pointOnline ? 'La versión se envía al borde ahora.' : 'El punto no tiene enlace: la versión queda pendiente de envío.' }}
          </DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-3" @submit.prevent="publish">
          <ol class="flex list-decimal flex-col gap-1 rounded-md border bg-muted/40 py-2 pr-3 pl-8 text-sm">
            <li v-for="c in server?.draft?.changes ?? []" :key="c">
              {{ c }}
            </li>
          </ol>
          <div class="grid gap-1.5">
            <Label for="publish-reason">Motivo (obligatorio)</Label>
            <Textarea id="publish-reason" v-model="reason" rows="3" maxlength="500" required placeholder="Ejemplo: ajuste del borde por avance del frente." />
            <p class="text-xs text-muted-foreground">
              El motivo queda en el historial y en la auditoría.
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" @click="publishOpen = false">
              Cancelar
            </Button>
            <Button type="submit" :disabled="busy || reason.trim().length < 5" data-testid="publish-confirm">
              Publicar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <AlertDialog v-model:open="deleteOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Eliminar la zona {{ selected?.name }}?</AlertDialogTitle>
          <AlertDialogDescription>
            La zona sale del borrador. El punto la mantiene hasta que publiques una versión nueva.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction data-testid="delete-confirm" @click="confirmDelete">
            Eliminar zona
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog v-model:open="discardOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Descartar el borrador de {{ pointId }}?</AlertDialogTitle>
          <AlertDialogDescription>
            Se pierden {{ pending.length }} {{ pending.length === 1 ? 'cambio' : 'cambios' }} sin publicar. La versión publicada no cambia.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction data-testid="discard-confirm" @click="confirmDiscard">
            Descartar borrador
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <Sheet v-model:open="historyOpen">
      <SheetContent class="w-full gap-0 overflow-y-auto sm:max-w-md" data-testid="zones-history">
        <SheetHeader>
          <SheetTitle>Historial de versiones · {{ pointId }}</SheetTitle>
          <SheetDescription>Cada publicación crea una versión que no cambia. Restaurar copia una versión al borrador.</SheetDescription>
        </SheetHeader>
        <ol class="flex flex-col gap-3 px-4 pb-6">
          <li v-for="v in versions" :key="v.version" class="rounded-md border p-3 text-sm">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium">Versión {{ v.version }}</span>
              <TowerStatusMark v-if="v.status === 'draft'" status="warning" label="Borrador" />
              <TowerStatusMark v-else-if="v.status === 'pending_delivery'" status="warning" label="Pendiente de envío" />
              <TowerStatusMark v-else-if="v.version === server?.publishedVersion" status="ok" label="Publicada" />
            </div>
            <p v-if="v.publishedAt" class="text-xs text-muted-foreground">
              {{ fmtDateTime(v.publishedAt) }} · {{ v.by.name }}
            </p>
            <p v-if="v.reason" class="mt-1">
              {{ v.reason }}
            </p>
            <ul class="mt-1 list-disc pl-5 text-muted-foreground">
              <li v-for="c in v.changes" :key="c">
                {{ c }}
              </li>
            </ul>
            <Button v-if="v.restorable" variant="outline" size="sm" class="mt-2" :disabled="busy" @click="restore(v.version)">
              Volver a esta versión
            </Button>
            <p v-else-if="v.status !== 'draft' && v.version !== server?.publishedVersion" class="mt-2 text-xs text-muted-foreground">
              Sin copia de las zonas de esta versión en el modo simulado.
            </p>
          </li>
        </ol>
      </SheetContent>
    </Sheet>
  </div>
</template>
