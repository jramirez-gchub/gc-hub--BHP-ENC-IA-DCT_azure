<script setup lang="ts">
import { Check, Download, Play, Save } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { KpiStatus } from '../../../../shared/tower'
import type { Delivery, RecipientRole, Report, ReportDetail, ReportFormat, ReportsResponse, ReportType, SchedulesResponse } from '../../../../shared/tower-reports'
import { delayMinutes, DELIVERIES, DELIVERY_LABELS, RECIPIENT_LABELS, RECIPIENT_ROLES, REPORT_TYPE_HELP, REPORT_TYPE_LABELS, REPORT_TYPES, splitScheduleTime } from '../../../../shared/tower-reports'
import { downloadBlob } from '../../../utils/tower-download'
import { fmtDateTime, fmtInt, fmtPct } from '../../../utils/tower-format'

definePageMeta({ title: 'Reportes', permission: 'tower-reports:read' })

const route = useRoute()
const router = useRouter()
const { can } = useCan()
const { $api } = useNuxtApp()
const canSchedule = computed(() => can('tower-reports:schedule'))

// ---- P8-1 report type and delivery filter (in the URL)
const type = computed<ReportType>(() => ((REPORT_TYPES as readonly string[]).includes(String(route.query.type)) ? (route.query.type as ReportType) : 'daily'))
const delivery = computed<Delivery | 'all'>(() => ((DELIVERIES as readonly string[]).includes(String(route.query.delivery)) ? (route.query.delivery as Delivery) : 'all'))
const setDelivery = (value: string) => router.replace({ query: { ...route.query, delivery: value === 'all' ? undefined : value } })

const listQuery = computed(() => ({ type: type.value, delivery: delivery.value === 'all' ? undefined : delivery.value, pageSize: 50 }))
const { data, status, error, refresh } = useApi<ReportsResponse>('/api/tower/reports', { query: listQuery })
const { data: schedules, refresh: refreshSchedules } = useApi<SchedulesResponse>('/api/tower/report-schedules')
const { stale } = useStaleData(computed(() => data.value))
const now = computed(() => Date.parse(data.value?.generatedAt ?? new Date().toISOString()))

// ---- P8-2 delivery state: text, icon and color. "Late" is derived from the deadline.
function deliveryMark(r: Report): { status: KpiStatus, label: string } {
  if (r.delivery === 'tbd') return { status: 'tbd', label: `Por definir${r.tbdId ? ` (${r.tbdId})` : ''}` }
  const delay = delayMinutes(r, now.value)
  const delayText = delay === null ? '' : ` · ${delay >= 60 ? `${Math.floor(delay / 60)} h ${delay % 60} min` : `${delay} min`}`
  if (r.delivery === 'late') return { status: 'warning', label: `Atrasado${delayText}` }
  if (r.delivery === 'pending') return delay === null ? { status: 'neutral', label: r.onDemand ? 'En generación' : 'Pendiente' } : { status: 'warning', label: `Atrasado, sin generar${delayText}` }
  return { status: 'ok', label: r.onDemand ? 'Generado a pedido' : 'A tiempo' }
}
const periodText = (r: Report) => (r.periodFrom && r.periodTo ? `${fmtDateTime(r.periodFrom)} – ${fmtDateTime(r.periodTo)}` : 'Sin período')

// ---- P8-3 preview of the selected report
const selectedId = ref<string | null>(null)
const detail = ref<ReportDetail | null>(null)
const detailError = ref(false)
watch(() => data.value?.items, (items) => {
  if (!items?.some(r => r.id === selectedId.value)) selectedId.value = items?.find(r => r.generatedAt)?.id ?? items?.[0]?.id ?? null
}, { immediate: true })
watch([selectedId, () => data.value?.fullAccess], async ([id, full]) => {
  detail.value = null
  detailError.value = false
  if (!id || !full) return
  try {
    const loaded = await $api<ReportDetail>(`/api/tower/reports/${id}`)
    // A late answer of the report selected before must not replace the detail of the report selected now: the
    // download buttons use this detail.
    if (selectedId.value === id) detail.value = loaded
  }
  catch {
    if (selectedId.value === id) detailError.value = true
  }
}, { immediate: true })
const selected = computed(() => data.value?.items.find(r => r.id === selectedId.value) ?? null)

const FORMAT_LABELS: Record<ReportFormat, string> = { pdf: 'PDF', xlsx: 'XLSX', mp4: 'MP4' }
async function download(format: ReportFormat) {
  if (!detail.value) return
  try {
    const blob = await $api<Blob>(`/api/tower/reports/${detail.value.id}/download`, { query: { format }, responseType: 'blob' })
    downloadBlob(`${detail.value.id}.${format}`, blob)
    toast.success(`Descarga lista: ${detail.value.id}.${format}. La descarga queda en la auditoría.`)
  }
  catch (error) {
    // 429: the server builds each file, with a budget per user and minute.
    const status = (error as { statusCode?: unknown } | null)?.statusCode
    toast.error(status === 429 ? 'Descargaste muchos reportes en poco tiempo. Espera un minuto e intenta de nuevo.' : 'No se pudo descargar el reporte.')
  }
}

// ---- P8-4 schedule of the selected type
const schedule = computed(() => schedules.value?.items.find(s => s.type === type.value) ?? null)
const form = reactive({ day: '', hour: '', language: 'es' as 'es' | 'en', recipients: [] as string[], publishToSharePoint: false, active: false })
watch(schedule, (s) => {
  const time = splitScheduleTime(s?.time ?? null)
  Object.assign(form, { day: time.day, hour: time.hour, language: s?.language ?? 'es', recipients: [...(s?.recipients ?? [])], publishToSharePoint: s?.publishToSharePoint ?? false, active: s?.active ?? false })
}, { immediate: true })
const editable = computed(() => canSchedule.value && !!schedule.value && !schedule.value.tbdId)
function toggleRecipient(role: RecipientRole) {
  form.recipients = form.recipients.includes(role) ? form.recipients.filter(r => r !== role) : [...form.recipients, role]
}
const formError = computed(() => {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.hour)) return 'Escribe la hora con el formato HH:MM.'
  if (!form.recipients.length) return 'Elige al menos un perfil de destinatarios.'
  return ''
})
const saving = ref(false)
async function saveSchedule() {
  if (formError.value || !schedule.value) return
  saving.value = true
  try {
    await $api('/api/tower/report-schedules', {
      method: 'PUT',
      body: { type: type.value, time: form.day ? `${form.day} ${form.hour}` : form.hour, language: form.language, recipients: form.recipients, publishToSharePoint: form.publishToSharePoint, active: form.active },
    })
    await refreshSchedules()
    toast.success('Programación guardada. Aplica desde el próximo ciclo.')
  }
  catch {
    toast.error('No se pudo guardar la programación.')
  }
  finally {
    saving.value = false
  }
}
const generating = ref(false)
let poll: ReturnType<typeof setTimeout> | undefined
async function generateNow() {
  generating.value = true
  try {
    await $api('/api/tower/reports/generate', { method: 'POST', body: { type: type.value } })
    toast.success('Reporte en generación. Aparece en la lista en unos segundos.')
    await refresh()
    clearTimeout(poll)
    poll = setTimeout(() => void refresh(), 5_000)
  }
  catch {
    toast.error('No se pudo generar el reporte.')
  }
  finally {
    generating.value = false
  }
}
onBeforeUnmount(() => clearTimeout(poll))
</script>

<template>
  <div class="flex flex-col gap-4">
    <TowerTopBar page="Reportes" :envelope="data" :periods="[]" :show-shift="false" :stale="stale" :loading="status === 'pending'" @refresh="refresh(); refreshSchedules()" />

    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 class="text-xl font-semibold">
          Reportes
        </h2>
        <p class="text-sm text-muted-foreground">
          Reportes automáticos y su estado de entrega. Cada descarga queda en la auditoría.
        </p>
      </div>
      <Card v-if="data" class="min-w-64 gap-1 border-l-4 px-4 py-3 shadow-none" :class="(data.kpi.value ?? 0) >= data.kpi.target ? 'border-l-status-ok' : 'border-l-status-critical'" data-testid="kpi-05">
        <div class="flex items-start justify-between gap-2">
          <p class="text-sm text-muted-foreground">
            Reportes en plazo · KPI-05
          </p>
          <TowerStatusMark :status="(data.kpi.value ?? 0) >= data.kpi.target ? 'ok' : 'critical'" class="text-xs" />
        </div>
        <p class="text-3xl font-semibold tabular-nums">
          {{ fmtPct(data.kpi.value) }}
        </p>
        <p class="text-xs text-muted-foreground">
          meta {{ data.kpi.target }} % · {{ data.kpi.onTime }} de {{ data.kpi.committed }} comprometidos
        </p>
      </Card>
    </div>
    <TowerStaleBanner v-if="data && stale" :data-as-of="data.dataAsOf" />

    <nav class="flex flex-wrap gap-1 border-b" aria-label="Tipos de reporte">
      <NuxtLink
        v-for="t in REPORT_TYPES"
        :key="t"
        :to="{ query: { type: t === 'daily' ? undefined : t } }"
        class="-mb-px border-b-2 px-3.5 py-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :class="type === t ? 'border-foreground font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
        :aria-current="type === t ? 'page' : undefined"
        :data-testid="`tab-${t}`"
      >
        {{ REPORT_TYPE_LABELS[t] }}<span v-if="data" class="ml-1.5 text-xs text-muted-foreground tabular-nums">{{ t === 'timelapse' ? 'por definir' : data.countsByType[t] }}</span>
      </NuxtLink>
    </nav>

    <p v-if="data && !data.fullAccess" class="rounded-md border border-status-warning/50 bg-status-warning/10 px-3 py-2 text-sm" role="note" data-testid="reports-scope-note">
      Los reportes cubren todos los puntos. Tu alcance no incluye todos los puntos. Por eso ves la lista, pero no el contenido ni las descargas.
    </p>

    <Card v-if="type === 'timelapse'" class="shadow-none" data-testid="timelapse-tbd">
      <CardContent class="flex flex-col items-center gap-2 py-12 text-center">
        <TowerStatusMark status="tbd" label="Por definir (TBD-14)" />
        <p class="max-w-lg text-sm text-muted-foreground">
          El time-lapse por paquete de construcción necesita un acuerdo sobre la frecuencia de captura y el tamaño del video. Esta pestaña muestra los videos después de ese acuerdo.
        </p>
      </CardContent>
    </Card>

    <div v-else class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <Card class="gap-2 shadow-none">
        <CardHeader class="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle class="text-base">
              Reportes generados
            </CardTitle>
            <p class="text-sm text-muted-foreground">
              {{ REPORT_TYPE_HELP[type] }}
            </p>
          </div>
          <Select :model-value="delivery" @update:model-value="v => setDelivery(String(v))">
            <SelectTrigger size="sm" class="w-44" aria-label="Estado de entrega">
              <span class="text-muted-foreground">Entrega</span><SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">
                Todas
              </SelectItem>
              <SelectItem v-for="d in DELIVERIES.filter(x => x !== 'tbd')" :key="d" :value="d">
                {{ DELIVERY_LABELS[d] }}
              </SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent>
          <TowerLoadError v-if="error && !data" :error="error" :loading="status === 'pending'" @retry="refresh()" />
          <Table v-else-if="data">
            <TableHeader>
              <TableRow>
                <TableHead>Reporte</TableHead>
                <TableHead>Generado</TableHead>
                <TableHead>Plazo</TableHead>
                <TableHead>Entrega</TableHead>
                <TableHead>Formatos</TableHead>
                <TableHead><span class="sr-only">Acción</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="r in data.items" :key="r.id" :class="r.id === selectedId && 'bg-muted/60'" :data-testid="`report-${r.id}`">
                <TableCell class="whitespace-normal">
                  <span class="font-medium">{{ r.label }}</span>
                  <span class="block text-xs text-muted-foreground">
                    {{ periodText(r) }}<template v-if="r.summary"> · {{ fmtInt(r.summary.critical) }} críticos · {{ fmtInt(r.summary.nonCritical) }} no críticos · {{ fmtPct(r.summary.complianceRate) }}</template>
                  </span>
                </TableCell>
                <TableCell class="tabular-nums">
                  {{ fmtDateTime(r.generatedAt) }}
                </TableCell>
                <TableCell class="tabular-nums">
                  {{ fmtDateTime(r.dueAt) }}
                </TableCell>
                <TableCell><TowerStatusMark :status="deliveryMark(r).status" :label="deliveryMark(r).label" /></TableCell>
                <TableCell class="text-xs">
                  {{ r.formats.map(f => FORMAT_LABELS[f]).join(' · ') }}
                </TableCell>
                <TableCell class="text-right">
                  <Button :variant="r.id === selectedId ? 'secondary' : 'ghost'" size="sm" :aria-label="`Ver ${r.label}`" :aria-pressed="r.id === selectedId" @click="selectedId = r.id">
                    Ver
                  </Button>
                </TableCell>
              </TableRow>
              <TableRow v-if="!data.items.length">
                <TableCell colspan="6" class="py-8 text-center text-muted-foreground">
                  Sin reportes para este filtro.
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Skeleton v-else class="h-80 w-full" />
          <p v-if="data" class="mt-2 text-xs text-muted-foreground">
            {{ data.items.length }} de {{ data.total }} reportes. "Generado" es distinto de "entregado". El KPI cuenta solo los reportes generados antes del plazo.
          </p>
        </CardContent>
      </Card>

      <div class="flex flex-col gap-4">
        <Card class="gap-3 shadow-none" data-testid="report-preview">
          <CardHeader class="flex flex-row items-center justify-between gap-2">
            <CardTitle class="text-base">
              Vista previa
            </CardTitle>
            <TowerStatusMark v-if="selected" :status="deliveryMark(selected).status" :label="deliveryMark(selected).label" />
          </CardHeader>
          <CardContent class="flex flex-col gap-3">
            <template v-if="detail">
              <div>
                <p class="font-medium">
                  {{ detail.label }}
                </p>
                <p class="text-xs text-muted-foreground">
                  {{ periodText(detail) }} · generado {{ fmtDateTime(detail.generatedAt) }} · {{ detail.languages.map(l => (l === 'es' ? 'español' : 'inglés')).join(' y ') }}
                </p>
              </div>
              <dl v-if="detail.summary" class="grid grid-cols-3 gap-2 text-center">
                <div class="rounded-md border border-l-4 border-l-status-critical px-2 py-1.5">
                  <dt class="text-xs text-muted-foreground">
                    Críticos
                  </dt>
                  <dd class="text-xl font-semibold tabular-nums">
                    {{ fmtInt(detail.summary.critical) }}
                  </dd>
                </div>
                <div class="rounded-md border px-2 py-1.5">
                  <dt class="text-xs text-muted-foreground">
                    No críticos
                  </dt>
                  <dd class="text-xl font-semibold tabular-nums">
                    {{ fmtInt(detail.summary.nonCritical) }}
                  </dd>
                </div>
                <div class="rounded-md border px-2 py-1.5">
                  <dt class="text-xs text-muted-foreground">
                    Cumplimiento
                  </dt>
                  <dd class="text-xl font-semibold tabular-nums">
                    {{ fmtPct(detail.summary.complianceRate) }}
                  </dd>
                </div>
              </dl>
              <ol class="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
                <li v-for="s in detail.sections" :key="s.id">
                  <span class="font-medium">{{ s.title }}</span> <span class="text-muted-foreground">· {{ s.text }}</span>
                </li>
              </ol>
              <div class="flex flex-wrap items-center gap-2">
                <Button v-for="(d, i) in detail.downloads" :key="d.format" :variant="i === 0 ? 'default' : 'outline'" size="sm" :data-testid="`download-${d.format}`" @click="download(d.format)">
                  <Download class="size-4" /> Descargar {{ FORMAT_LABELS[d.format] }}
                </Button>
                <TowerStatusBadge v-if="detail.sharepoint" tone="muted" label="Copia en SharePoint" />
                <span v-if="!detail.downloads.length" class="text-sm text-muted-foreground">El reporte todavía no tiene archivos.</span>
              </div>
            </template>
            <p v-else-if="data && !data.fullAccess" class="py-6 text-center text-sm text-muted-foreground">
              La vista previa necesita acceso a todos los puntos.
            </p>
            <p v-else-if="detailError" class="py-6 text-center text-sm text-muted-foreground">
              No se pudo cargar la vista previa.
            </p>
            <p v-else-if="data && !data.items.length" class="py-6 text-center text-sm text-muted-foreground">
              Elige un reporte de la lista.
            </p>
            <Skeleton v-else class="h-48 w-full" />
          </CardContent>
        </Card>

        <Card class="gap-3 shadow-none" data-testid="report-schedule">
          <CardHeader class="flex flex-row items-center justify-between gap-2">
            <CardTitle class="text-base">
              Programación · {{ REPORT_TYPE_LABELS[type].toLowerCase() }}
            </CardTitle>
            <TowerStatusBadge v-if="schedule" :tone="schedule.active ? 'ok' : 'muted'" :label="schedule.active ? 'Activa' : 'Inactiva'" />
          </CardHeader>
          <CardContent>
            <form v-if="schedule" class="flex flex-col gap-3" @submit.prevent="saveSchedule">
              <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)] gap-2">
                <div class="grid gap-1.5">
                  <Label for="schedule-hour">Hora</Label>
                  <Input id="schedule-hour" v-model="form.hour" type="time" required :disabled="!editable" />
                </div>
                <div class="grid gap-1.5">
                  <Label for="schedule-zone">Zona horaria</Label>
                  <Input id="schedule-zone" :model-value="schedule.timeZone" readonly disabled />
                </div>
                <div class="grid gap-1.5">
                  <Label for="schedule-language">Idioma</Label>
                  <Select v-model="form.language" :disabled="!editable">
                    <SelectTrigger id="schedule-language" class="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="es">
                        Español
                      </SelectItem>
                      <SelectItem value="en">
                        Inglés
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <p v-if="form.day" class="text-xs text-muted-foreground">
                Día de envío: {{ form.day }}.
              </p>
              <fieldset class="grid gap-1.5">
                <legend class="mb-1.5 text-sm font-medium">
                  Destinatarios por perfil
                </legend>
                <div class="flex flex-wrap gap-1.5">
                  <Button
                    v-for="role in RECIPIENT_ROLES"
                    :key="role"
                    type="button"
                    size="sm"
                    class="h-8 rounded-full"
                    :variant="form.recipients.includes(role) ? 'default' : 'outline'"
                    :aria-pressed="form.recipients.includes(role)"
                    :disabled="!editable"
                    @click="toggleRecipient(role)"
                  >
                    <Check v-if="form.recipients.includes(role)" class="size-3.5" aria-hidden="true" />
                    {{ RECIPIENT_LABELS[role] }}
                  </Button>
                </div>
                <p class="text-xs text-muted-foreground">
                  Los destinatarios son perfiles. No se escriben nombres de personas.
                </p>
              </fieldset>
              <p class="rounded-md border bg-muted/50 px-3 py-2 text-xs text-muted-foreground" data-testid="schedule-delivery-note">
                Esta versión guarda la programación. El envío a los destinatarios y la copia en SharePoint no están conectados.
              </p>
              <label class="flex items-center justify-between gap-3 text-sm">
                Publicar copia en SharePoint
                <Switch v-model="form.publishToSharePoint" :disabled="!editable" />
              </label>
              <label class="flex items-center justify-between gap-3 text-sm">
                Programación activa
                <Switch v-model="form.active" :disabled="!editable" />
              </label>
              <p v-if="editable && formError" class="text-sm text-destructive" role="alert">
                {{ formError }}
              </p>
              <div v-if="canSchedule" class="flex flex-wrap gap-2">
                <Button type="submit" size="sm" :disabled="!editable || !!formError || saving" data-testid="schedule-save">
                  <Save class="size-4" /> Guardar programación
                </Button>
                <Button type="button" variant="outline" size="sm" :disabled="!editable || generating" data-testid="generate-now" @click="generateNow">
                  <Play class="size-4" /> Generar ahora
                </Button>
              </div>
              <p class="text-xs text-muted-foreground">
                {{ canSchedule ? 'La programación aplica desde el próximo ciclo. El cambio queda en la auditoría.' : 'Solo el administrador puede cambiar la programación.' }}
              </p>
            </form>
            <p v-else-if="schedules" class="py-4 text-sm text-muted-foreground">
              Este tipo de reporte no tiene programación propia. Se genera con el reporte {{ type === 'hss_events' ? 'semanal' : 'mensual' }}.
            </p>
            <Skeleton v-else class="h-40 w-full" />
          </CardContent>
        </Card>
      </div>
    </div>
  </div>
</template>
