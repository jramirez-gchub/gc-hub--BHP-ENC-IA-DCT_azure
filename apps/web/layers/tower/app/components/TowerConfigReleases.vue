<script setup lang="ts">
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import type { KpiStatus } from '../../shared/tower'
import type { EdgeRelease, ReleasesResponse, ReleaseStatus } from '../../shared/tower-releases'
import { RELEASE_PHASE_LABELS, RELEASE_STATUS_LABELS, releaseErrorLabel } from '../../shared/tower-releases'
import { fmtDateTime, fmtPct } from '../utils/tower-format'

/**
 * P9 · Versiones del borde (ADR 0028): the versions that each point runs, the desired release and its progress.
 * A user with `tower-config:write` publishes a release of the catalog. The server checks every rule again.
 */
const { $api } = useNuxtApp()
const { can } = useCan()
const { data, error, refresh } = useApi<ReleasesResponse>('/api/tower/releases')
const canPublish = computed(() => can('tower-config:write'))

/** Status colors: applied is "ok", an end with an error is a warning or critical, the rest is neutral. */
const STATUS_MARK: Record<ReleaseStatus, KpiStatus> = {
  pending_delivery: 'neutral',
  in_progress: 'neutral',
  applied: 'ok',
  rolled_back: 'warning',
  rejected: 'critical',
  failed: 'critical',
}
const progressText = (r: EdgeRelease | null) => (r?.progressPct === null || r?.progressPct === undefined ? '—' : fmtPct(r.progressPct))
const phaseText = (r: EdgeRelease) => (r.phase ? RELEASE_PHASE_LABELS[r.phase] : null)

// Poll every 10 s while a release is on its way (DIF-02 pattern of the point page). Stops when every release ended.
const active = computed(() => (data.value?.items ?? []).some(p => p.latest?.status === 'pending_delivery' || p.latest?.status === 'in_progress'))
let timer: ReturnType<typeof setInterval> | undefined
function stopPolling() {
  clearInterval(timer)
  timer = undefined
}
watch(active, (on) => {
  if (on && !timer) timer = setInterval(() => void refresh(), 10_000)
  else if (!on) stopPolling()
}, { immediate: true })
onBeforeUnmount(stopPolling)

// ---- publish
const publishOpen = ref(false)
const softwareVersion = ref('')
const modelVersion = ref('')
const pointIds = ref<string[]>([])
const minBatteryPct = ref(40)
const reason = ref('')
const busy = ref(false)
function openPublish() {
  softwareVersion.value = data.value?.catalog?.software.at(-1)?.version ?? ''
  modelVersion.value = data.value?.catalog?.models.at(-1)?.version ?? ''
  pointIds.value = []
  minBatteryPct.value = 40
  reason.value = ''
  publishOpen.value = true
}
function togglePoint(id: string) {
  pointIds.value = pointIds.value.includes(id) ? pointIds.value.filter(p => p !== id) : [...pointIds.value, id].sort()
}
const batteryValid = computed(() => Number.isInteger(minBatteryPct.value) && minBatteryPct.value >= 0 && minBatteryPct.value <= 100)
const ready = computed(() => !!softwareVersion.value && !!modelVersion.value && pointIds.value.length > 0 && batteryValid.value && reason.value.trim().length >= 5)
async function publish() {
  if (!ready.value) return
  busy.value = true
  try {
    await $api<ReleasesResponse>('/api/tower/releases/publish', {
      method: 'POST',
      body: { pointIds: pointIds.value, softwareVersion: softwareVersion.value, modelVersion: modelVersion.value, minBatteryPct: minBatteryPct.value, reason: reason.value.trim() },
    })
    publishOpen.value = false
    await refresh()
    toast.success('Versión publicada. El borde informa el avance.')
  }
  catch {
    toast.error('No se pudo publicar la versión.')
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <Card class="gap-2 shadow-none">
    <CardHeader class="flex flex-row flex-wrap items-start justify-between gap-2">
      <div>
        <CardTitle class="text-base">
          Versiones del borde
        </CardTitle>
        <p class="text-sm text-muted-foreground">
          Versión de software y de modelo de cada punto. El borde instala una versión publicada y informa el avance.
        </p>
      </div>
      <Button v-if="canPublish" size="sm" :disabled="!data?.catalog" data-testid="releases-publish" @click="openPublish">
        Publicar versión
      </Button>
    </CardHeader>
    <CardContent>
      <TowerLoadError v-if="error" :error="error" @retry="refresh()" />
      <template v-else-if="data">
        <p v-if="!data.catalog" class="mb-2 text-sm text-muted-foreground" data-testid="releases-no-catalog">
          Sin catálogo de versiones. No se puede publicar una versión.
        </p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Punto</TableHead>
              <TableHead>Software actual</TableHead>
              <TableHead>Modelo actual</TableHead>
              <TableHead>Versión deseada</TableHead>
              <TableHead>Estado</TableHead>
              <TableHead>Avance</TableHead>
              <TableHead>Error</TableHead>
              <TableHead>Publicada por</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="p in data.items" :key="p.pointId" :data-testid="`release-row-${p.pointId}`">
              <TableCell>
                <span class="font-mono text-xs">{{ p.pointId }}</span> · {{ p.name }}
                <span v-if="!p.online" class="block text-xs text-muted-foreground">Sin enlace</span>
              </TableCell>
              <TableCell class="font-mono text-xs">
                {{ p.softwareVersion }}
              </TableCell>
              <TableCell class="font-mono text-xs">
                {{ p.modelVersion }}
              </TableCell>
              <TableCell class="font-mono text-xs">
                <template v-if="p.latest">
                  {{ p.latest.softwareVersion }} · {{ p.latest.modelVersion }}
                  <span class="block text-muted-foreground">secuencia {{ p.latest.sequence }}</span>
                </template>
                <span v-else class="text-muted-foreground">—</span>
              </TableCell>
              <TableCell>
                <template v-if="p.latest">
                  <TowerStatusMark :status="STATUS_MARK[p.latest.status]" :label="RELEASE_STATUS_LABELS[p.latest.status]" />
                  <span v-if="phaseText(p.latest)" class="block text-xs text-muted-foreground">{{ phaseText(p.latest) }}</span>
                </template>
                <span v-else class="text-muted-foreground">Sin versión publicada</span>
              </TableCell>
              <TableCell class="tabular-nums">
                {{ progressText(p.latest) }}
              </TableCell>
              <TableCell>
                {{ releaseErrorLabel(p.latest?.errorCode ?? null) ?? '—' }}
              </TableCell>
              <TableCell class="text-xs">
                <template v-if="p.latest">
                  {{ p.latest.by.name }}
                  <span class="block text-muted-foreground tabular-nums">{{ fmtDateTime(p.latest.publishedAt) }}</span>
                </template>
                <span v-else class="text-muted-foreground">—</span>
              </TableCell>
            </TableRow>
            <TableRow v-if="!data.items.length">
              <TableCell colspan="8" class="py-6 text-center text-muted-foreground">
                Sin puntos activos en tu alcance.
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>

        <details v-if="data.items.some(p => p.history.length)" class="mt-4 rounded-md border px-3 py-2" data-testid="releases-history">
          <summary class="cursor-pointer text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            Historial de versiones
          </summary>
          <ul class="mt-2 flex flex-col gap-2 text-sm">
            <template v-for="p in data.items" :key="p.pointId">
              <li v-for="r in p.history" :key="r.releaseId" class="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
                <span>
                  <span class="font-mono text-xs">{{ p.pointId }} · secuencia {{ r.sequence }}</span>
                  <span class="block font-mono text-xs">{{ r.softwareVersion }} · {{ r.modelVersion }}</span>
                  <span class="block text-xs text-muted-foreground">{{ fmtDateTime(r.publishedAt) }} · {{ r.by.name }} · {{ r.reason }}</span>
                </span>
                <span class="text-right">
                  <TowerStatusMark :status="STATUS_MARK[r.status]" :label="RELEASE_STATUS_LABELS[r.status]" />
                  <span v-if="r.errorCode" class="block text-xs text-muted-foreground">{{ releaseErrorLabel(r.errorCode) }}</span>
                </span>
              </li>
            </template>
          </ul>
        </details>
      </template>
      <Skeleton v-else class="h-64 w-full" />
      <p class="mt-2 text-xs text-muted-foreground">
        El borde descarga e instala solo con la carga de batería mínima. Si la comprobación de salud falla, vuelve a la versión anterior.
      </p>
    </CardContent>

    <Dialog v-model:open="publishOpen">
      <DialogContent class="sm:max-w-lg" data-testid="release-publish-dialog">
        <DialogHeader>
          <DialogTitle>Publicar una versión del borde</DialogTitle>
          <DialogDescription>
            Cada punto elegido recibe la versión firmada. Un punto sin enlace la recibe cuando se conecta otra vez.
          </DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-3" @submit.prevent="publish">
          <div class="grid gap-1.5">
            <Label for="release-software">Software</Label>
            <Select v-model="softwareVersion">
              <SelectTrigger id="release-software" class="w-full" data-testid="release-software">
                <SelectValue placeholder="Elige una versión de software" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="v in data?.catalog?.software ?? []" :key="v.version" :value="v.version">
                  {{ v.version }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="grid gap-1.5">
            <Label for="release-model">Modelo</Label>
            <Select v-model="modelVersion">
              <SelectTrigger id="release-model" class="w-full" data-testid="release-model">
                <SelectValue placeholder="Elige una versión de modelo" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="v in data?.catalog?.models ?? []" :key="v.version" :value="v.version">
                  {{ v.version }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <fieldset class="grid gap-1.5">
            <legend class="mb-1 text-sm font-medium">
              Puntos
            </legend>
            <label v-for="p in data?.items ?? []" :key="p.pointId" class="flex items-center gap-2 text-sm">
              <input type="checkbox" class="size-4 accent-primary" :checked="pointIds.includes(p.pointId)" :data-testid="`release-point-${p.pointId}`" @change="togglePoint(p.pointId)">
              <span class="font-mono text-xs">{{ p.pointId }}</span> {{ p.name }}
            </label>
          </fieldset>
          <div class="grid gap-1.5">
            <Label for="release-battery">Carga mínima de batería (%)</Label>
            <Input id="release-battery" v-model.number="minBatteryPct" type="number" min="0" max="100" step="1" required class="w-32" data-testid="release-battery" />
          </div>
          <div class="grid gap-1.5">
            <Label for="release-reason">Motivo (obligatorio)</Label>
            <Textarea id="release-reason" v-model="reason" rows="3" maxlength="500" required placeholder="Ejemplo: modelo con mejor detección de casco en polvo." data-testid="release-reason" />
            <p class="text-xs text-muted-foreground">
              El motivo queda en el historial y en la auditoría.
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" @click="publishOpen = false">
              Cancelar
            </Button>
            <Button type="submit" :disabled="busy || !ready" data-testid="release-publish-confirm">
              Publicar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </Card>
</template>
