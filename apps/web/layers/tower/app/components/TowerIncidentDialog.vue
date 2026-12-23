<script setup lang="ts">
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { Incident, IncidentComponent } from '../../shared/tower'
import { INCIDENT_COMPONENT_LABELS, INCIDENT_COMPONENTS } from '../../shared/tower'

/** Register a technical incident (P4-4, P5-1 "Reportar falla"). */
const props = defineProps<{ points: { id: string, name: string | null }[], pointId?: string }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ created: [incident: Incident] }>()

const { $api } = useNuxtApp()
const form = reactive({ pointId: '', component: 'link' as IncidentComponent, description: '' })
const busy = ref(false)
watch(open, (value) => {
  if (value) Object.assign(form, { pointId: props.pointId ?? props.points[0]?.id ?? '', component: 'link', description: '' })
})

async function submit() {
  busy.value = true
  try {
    const incident = await $api<Incident>('/api/tower/incidents', { method: 'POST', body: { ...form, description: form.description.trim() } })
    toast.success(`Incidente ${incident.id} registrado`)
    open.value = false
    emit('created', incident)
  }
  catch {
    toast.error('No se pudo registrar el incidente. Revisa los campos.')
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Registrar incidente técnico</DialogTitle>
        <DialogDescription>El incidente queda abierto con el SLA propuesto (TBD-18).</DialogDescription>
      </DialogHeader>
      <form class="flex flex-col gap-3" @submit.prevent="submit">
        <div class="grid gap-1.5">
          <Label for="incident-point">Punto</Label>
          <Select v-model="form.pointId">
            <SelectTrigger id="incident-point" class="w-full">
              <SelectValue placeholder="Elige un punto" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="p in props.points" :key="p.id" :value="p.id">
                {{ p.id }} · {{ p.name }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="grid gap-1.5">
          <Label for="incident-component">Componente</Label>
          <Select v-model="form.component">
            <SelectTrigger id="incident-component" class="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="c in INCIDENT_COMPONENTS" :key="c" :value="c">
                {{ INCIDENT_COMPONENT_LABELS[c] }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="grid gap-1.5">
          <Label for="incident-description">Descripción</Label>
          <Textarea id="incident-description" v-model="form.description" minlength="10" maxlength="1000" placeholder="Qué falla, desde cuándo y qué ves. Mínimo 10 caracteres." />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" @click="open = false">
            Cancelar
          </Button>
          <Button type="submit" :disabled="busy || !form.pointId || form.description.trim().length < 10">
            Registrar incidente
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
