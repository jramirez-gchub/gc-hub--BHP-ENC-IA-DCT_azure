<script setup lang="ts">
import { Plus } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import type { Severity } from '../../shared/tower'
import { SEVERITIES, SEVERITY_LABELS } from '../../shared/tower'
import type { EventRule, EventRulesResponse } from '../../shared/tower-config'

/** P9 · Reglas de eventos: event types with severity, rule, minimum confidence and state (P9-5). */
const { $api } = useNuxtApp()
const { data, error, refresh } = useApi<EventRulesResponse>('/api/tower/event-rules')

const editing = ref<EventRule | null>(null)
const form = reactive({ severity: 'critical' as Severity, minConfidence: 0.8, active: true, distanceM: 12 })
function open(rule: EventRule) {
  if (rule.draft) return
  editing.value = rule
  Object.assign(form, { severity: rule.severity, minConfidence: rule.minConfidence, active: rule.active, distanceM: rule.params?.distanceM ?? 12 })
}
const editOpen = computed({ get: () => editing.value !== null, set: (v) => { if (!v) editing.value = null } })
const confidenceError = computed(() => (form.minConfidence >= 0.5 && form.minConfidence <= 0.99 ? '' : 'Usa un valor entre 0,50 y 0,99.'))
const saving = ref(false)
async function save() {
  if (!editing.value || confidenceError.value) return
  saving.value = true
  try {
    await $api('/api/tower/event-rules', { method: 'PUT', body: { id: editing.value.id, severity: form.severity, minConfidence: form.minConfidence, active: form.active, ...(editing.value.params?.distanceM !== undefined ? { distanceM: form.distanceM } : {}) } })
    await refresh()
    editing.value = null
    toast.success('Regla guardada. El cambio queda en la auditoría.')
  }
  catch {
    toast.error('No se pudo guardar la regla.')
  }
  finally {
    saving.value = false
  }
}

const createOpen = ref(false)
const draft = reactive({ label: '', severity: 'critical' as Severity, rule: '' })
const draftValid = computed(() => draft.label.trim().length >= 3 && draft.rule.trim().length >= 10)
async function create() {
  if (!draftValid.value) return
  saving.value = true
  try {
    await $api('/api/tower/event-rules', { method: 'POST', body: { label: draft.label.trim(), severity: draft.severity, rule: draft.rule.trim() } })
    await refresh()
    createOpen.value = false
    Object.assign(draft, { label: '', severity: 'critical', rule: '' })
    toast.success('Tipo de evento creado como borrador. Queda inactivo hasta tener un modelo.')
  }
  catch {
    toast.error('No se pudo crear el tipo de evento. Revisa el nombre y la regla.')
  }
  finally {
    saving.value = false
  }
}
const pct = (n: number) => n.toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
</script>

<template>
  <Card class="gap-2 shadow-none">
    <CardHeader class="flex flex-row flex-wrap items-start justify-between gap-2">
      <div>
        <CardTitle class="text-base">
          Reglas de eventos
        </CardTitle>
        <p class="text-sm text-muted-foreground">
          Tipos de evento, severidad, confianza mínima y estado. Elige "Editar" para cambiar una regla.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <TowerStatusBadge v-if="data?.status === 'proposal'" tone="warning" :label="`Lista propuesta · por acordar (${data.tbdId})`" />
        <Button variant="outline" size="sm" data-testid="rule-add" @click="createOpen = true">
          <Plus class="size-4" /> Agregar tipo de evento
        </Button>
      </div>
    </CardHeader>
    <CardContent>
      <p v-if="data?.note" class="mb-2 text-sm text-muted-foreground">
        {{ data.note }}
      </p>
      <Table v-if="data">
        <TableHeader>
          <TableRow>
            <TableHead>Tipo de evento</TableHead>
            <TableHead>Severidad</TableHead>
            <TableHead>Regla</TableHead>
            <TableHead class="text-right">
              Confianza mínima
            </TableHead>
            <TableHead>Estado</TableHead>
            <TableHead><span class="sr-only">Acción</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="r in data.items" :key="r.id" :data-testid="`rule-row-${r.id}`">
            <TableCell class="font-medium whitespace-normal">
              <span class="flex items-center gap-1.5">
                <TowerEventTypeIcon :type-id="r.id" />
                <span>{{ r.label }}</span>
              </span>
              <span class="block text-xs font-normal text-muted-foreground">{{ r.requirementIds.join(' · ') }}</span>
            </TableCell>
            <TableCell><TowerStatusBadge :tone="r.severity === 'critical' ? 'critical' : 'muted'" :label="SEVERITY_LABELS[r.severity]" /></TableCell>
            <TableCell class="max-w-md whitespace-normal">
              {{ r.rule }}<template v-if="r.params?.distanceM !== undefined">
                · distancia: {{ r.params.distanceM }} m
              </template>
            </TableCell>
            <TableCell class="text-right tabular-nums">
              {{ pct(r.minConfidence) }}
            </TableCell>
            <TableCell>
              <TowerStatusMark v-if="r.draft" status="tbd" label="Borrador · sin modelo" />
              <TowerStatusMark v-else :status="r.active ? 'ok' : 'neutral'" :label="r.active ? 'Activa' : 'Inactiva'" />
            </TableCell>
            <TableCell class="text-right">
              <Button v-if="!r.draft" variant="ghost" size="sm" :aria-label="`Editar la regla ${r.label}`" @click="open(r)">
                Editar
              </Button>
            </TableCell>
          </TableRow>
          <TableRow v-if="!data.items.length">
            <TableCell colspan="6" class="py-8 text-center text-muted-foreground">
              Sin reglas de eventos.
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <TowerLoadError v-else-if="error" :error="error" @retry="refresh()" />
      <Skeleton v-else class="h-64 w-full" />
    </CardContent>

    <Dialog v-model:open="editOpen">
      <DialogContent class="sm:max-w-md" data-testid="rule-dialog">
        <DialogHeader>
          <DialogTitle>{{ editing?.label }}</DialogTitle>
          <DialogDescription>{{ editing?.rule }}</DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-3" @submit.prevent="save">
          <div class="grid gap-1.5">
            <Label for="rule-severity">Severidad</Label>
            <Select v-model="form.severity">
              <SelectTrigger id="rule-severity" class="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="s in SEVERITIES" :key="s" :value="s">
                  {{ SEVERITY_LABELS[s] }}
                </SelectItem>
              </SelectContent>
            </Select>
            <p class="text-xs text-muted-foreground">
              Un evento crítico se publica en 2 min o menos. Un evento no crítico va solo al reporte diario.
            </p>
          </div>
          <div class="grid gap-1.5">
            <Label for="rule-confidence">Confianza mínima (0,50 a 0,99)</Label>
            <Input id="rule-confidence" v-model.number="form.minConfidence" type="number" min="0.5" max="0.99" step="0.01" required />
            <p v-if="confidenceError" class="text-xs text-destructive" role="alert">
              {{ confidenceError }}
            </p>
          </div>
          <div v-if="editing?.params?.distanceM !== undefined" class="grid gap-1.5">
            <Label for="rule-distance">Distancia en metros (1 a 50)</Label>
            <Input id="rule-distance" v-model.number="form.distanceM" type="number" min="1" max="50" step="1" required />
          </div>
          <label class="flex items-center justify-between gap-3 text-sm">
            Regla activa
            <Switch v-model="form.active" />
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" @click="editing = null">
              Cancelar
            </Button>
            <Button type="submit" :disabled="saving || !!confidenceError" data-testid="rule-save">
              Guardar regla
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="createOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Agregar tipo de evento</DialogTitle>
          <DialogDescription>El tipo nuevo queda en borrador e inactivo. Necesita un modelo que lo detecte.</DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-3" @submit.prevent="create">
          <div class="grid gap-1.5">
            <Label for="new-rule-label">Nombre (3 a 60 caracteres)</Label>
            <Input id="new-rule-label" v-model="draft.label" maxlength="60" required />
          </div>
          <div class="grid gap-1.5">
            <Label for="new-rule-severity">Severidad</Label>
            <Select v-model="draft.severity">
              <SelectTrigger id="new-rule-severity" class="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="s in SEVERITIES" :key="s" :value="s">
                  {{ SEVERITY_LABELS[s] }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="grid gap-1.5">
            <Label for="new-rule-text">Regla (10 a 200 caracteres)</Label>
            <Textarea id="new-rule-text" v-model="draft.rule" rows="3" maxlength="200" required placeholder="Ejemplo: persona sin arnés sobre 1,8 m de altura." />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" @click="createOpen = false">
              Cancelar
            </Button>
            <Button type="submit" :disabled="saving || !draftValid">
              Crear borrador
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </Card>
</template>
