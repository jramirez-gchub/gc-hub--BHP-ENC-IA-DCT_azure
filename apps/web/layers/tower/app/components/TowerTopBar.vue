<script setup lang="ts">
import { CalendarRange, MapPin, RefreshCw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { Envelope, Period } from '../../shared/tower'
import { MAX_CUSTOM_DAYS, PERIOD_LABELS } from '../../shared/tower'
import { fmtDateTime, fmtTime } from '../utils/tower-format'

/** Global controls (03_pantallas.md): breadcrumb, period, shift, points, freshness and simulated mark. */
const props = withDefaults(defineProps<{
  page: string
  envelope?: Envelope | null
  defaultPeriod?: Period
  periods?: Period[]
  showShift?: boolean
  points?: { id: string, name: string | null }[]
  stale?: boolean
  loading?: boolean
  /** The screen shows one real point (ZED Box): it is not "Datos simulados". */
  pointReal?: boolean
}>(), {
  envelope: null,
  defaultPeriod: 'current_shift',
  periods: () => ['current_shift', 'today', '7d', '30d', 'custom'],
  showShift: true,
  points: () => [],
  stale: false,
  loading: false,
  pointReal: false,
})
const emit = defineEmits<{ refresh: [] }>()

const filters = useTowerFilters(props.defaultPeriod)

// Custom range: datetime-local inputs in the browser time zone (the users work in Chile).
const customOpen = ref(false)
const customFrom = ref('')
const customTo = ref('')
const customError = ref('')
function applyCustom() {
  const from = new Date(customFrom.value)
  const to = new Date(customTo.value)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
    customError.value = 'Elige un inicio anterior al fin.'
    return
  }
  if (to.getTime() - from.getTime() > MAX_CUSTOM_DAYS * 86_400_000) {
    customError.value = `El rango máximo es ${MAX_CUSTOM_DAYS} días (retención).`
    return
  }
  customError.value = ''
  customOpen.value = false
  filters.setPeriod('custom', { from: from.toISOString(), to: to.toISOString() })
}

function onPeriod(value: unknown) {
  if (typeof value !== 'string' || !value) return
  if (value === 'custom') {
    customOpen.value = true
    return
  }
  filters.setPeriod(value as Period)
}

const selected = computed(() => new Set(filters.pointIds.value))
function togglePoint(id: string) {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  filters.setPoints([...next].sort())
}
const pointLabel = computed(() => (selected.value.size ? [...selected.value].join(', ') : 'Todos'))
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <nav aria-label="Ruta" class="flex items-center gap-1.5 text-sm text-muted-foreground">
        <NuxtLink to="/app/tower" class="hover:text-foreground">
          Torre de Control HSS
        </NuxtLink>
        <span>/</span>
        <span class="font-medium text-foreground">{{ props.page }}</span>
      </nav>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <TowerRealBadge v-if="props.pointReal || props.envelope?.realPointIds?.length" />
        <TowerStatusBadge v-if="props.envelope?.simulated && !props.pointReal" tone="simulated" label="Datos simulados" data-testid="simulated-badge" />
        <span v-if="props.envelope" class="inline-flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="data-as-of">
          <span :class="['size-2 rounded-full', props.stale ? 'bg-status-warning' : 'bg-status-ok']" aria-hidden="true" />
          Último cálculo {{ fmtTime(props.envelope.dataAsOf) }}
        </span>
        <Button variant="ghost" size="sm" :disabled="props.loading" @click="emit('refresh')">
          <RefreshCw :class="['size-4', props.loading && 'animate-spin']" />
          Actualizar
        </Button>
      </div>
    </div>

    <div v-if="props.periods.length || props.showShift || props.points.length || $slots.filters" class="flex flex-wrap items-center gap-2">
      <Popover v-if="props.periods.length" v-model:open="customOpen">
        <PopoverAnchor as-child>
          <span class="inline-flex">
            <ToggleGroup type="single" variant="outline" size="sm" :model-value="filters.period.value" aria-label="Período" @update:model-value="onPeriod">
              <ToggleGroupItem v-for="p in props.periods" :key="p" :value="p" class="px-3 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:hover:bg-primary/90 data-[state=on]:hover:text-primary-foreground">
                <CalendarRange v-if="p === 'custom'" class="size-4" />
                {{ PERIOD_LABELS[p] }}
              </ToggleGroupItem>
            </ToggleGroup>
          </span>
        </PopoverAnchor>
        <PopoverContent class="w-80" align="start">
          <form class="flex flex-col gap-3" @submit.prevent="applyCustom">
            <p class="text-sm font-medium">
              Período personalizado (máximo {{ MAX_CUSTOM_DAYS }} días)
            </p>
            <div class="grid gap-1.5">
              <Label for="tower-from">Inicio</Label>
              <Input id="tower-from" v-model="customFrom" type="datetime-local" required />
            </div>
            <div class="grid gap-1.5">
              <Label for="tower-to">Fin</Label>
              <Input id="tower-to" v-model="customTo" type="datetime-local" required />
            </div>
            <p v-if="customError" class="text-sm text-destructive">
              {{ customError }}
            </p>
            <Button type="submit" size="sm">
              Aplicar período
            </Button>
          </form>
        </PopoverContent>
      </Popover>

      <Select v-if="props.showShift" :model-value="filters.shift.value" @update:model-value="v => filters.setShift(v as 'all' | 'day' | 'night')">
        <SelectTrigger size="sm" class="w-36" aria-label="Turno">
          <span class="text-muted-foreground">Turno</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">
            Todos
          </SelectItem>
          <SelectItem value="day">
            Día
          </SelectItem>
          <SelectItem value="night">
            Noche
          </SelectItem>
        </SelectContent>
      </Select>

      <Popover v-if="props.points.length">
        <PopoverTrigger as-child>
          <Button variant="outline" size="sm" aria-label="Puntos">
            <MapPin class="size-4" />
            <span class="text-muted-foreground">Punto</span>
            {{ pointLabel }}
          </Button>
        </PopoverTrigger>
        <PopoverContent class="w-72" align="start">
          <p class="mb-2 text-sm font-medium">
            Puntos activados
          </p>
          <ul class="flex flex-col gap-1">
            <li v-for="p in props.points" :key="p.id">
              <label class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted">
                <input type="checkbox" class="size-4 accent-primary" :checked="selected.has(p.id)" @change="togglePoint(p.id)">
                <span class="font-mono text-xs">{{ p.id }}</span>
                <span class="truncate text-muted-foreground">{{ p.name }}</span>
              </label>
            </li>
          </ul>
          <Button v-if="selected.size" variant="ghost" size="sm" class="mt-2 w-full" @click="filters.setPoints([])">
            Todos los puntos
          </Button>
        </PopoverContent>
      </Popover>

      <!-- Screen filters (P3 point, P6 analysis filters, P7 month). -->
      <slot name="filters" />

      <span v-if="filters.period.value === 'custom' && filters.from.value" class="text-xs text-muted-foreground">
        {{ fmtDateTime(filters.from.value) }} – {{ fmtDateTime(filters.to.value) }}
      </span>
    </div>

    <TowerPrivacyStrip />
  </div>
</template>
