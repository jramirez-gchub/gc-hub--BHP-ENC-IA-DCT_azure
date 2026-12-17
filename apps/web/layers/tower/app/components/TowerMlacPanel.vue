<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { toast } from 'vue-sonner'
import type { MlacState } from '../../shared/tower'
import { failedMlacRequirements, MLAC_REQUIREMENT_LABELS } from '../../shared/tower'

/** MLAC: automatic calibration between the panoramic camera and the PTZ. It takes minutes on the edge. */
const props = defineProps<{ cameraId: string, lockedByOther: boolean }>()
// The page hides the video of the calibrating cameras.
const emit = defineEmits<{ running: [running: boolean] }>()
const { $api } = useNuxtApp()
const POLL_MS = 5_000
/** While a requirement fails: the page notices when it is fixed. */
const BLOCKED_POLL_MS = 15_000

const state = ref<MlacState | null>(null)
const busy = ref(false)
const problem = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
let alive = true

const url = computed(() => `/api/tower/cameras/${props.cameraId}/mlac`)
const running = computed(() => state.value?.state === 'running')
/** The requirements of the edge, and the one only the tower knows. */
const checklist = computed(() => [
  ...(state.value?.requirements ?? []).map(r => ({ id: r.id as string, ok: r.ok, label: MLAC_REQUIREMENT_LABELS[r.id] })),
  { id: 'ptz_free', ok: !props.lockedByOther, label: 'Nadie más controla la PTZ' },
])
const ready = computed(() => !!state.value && !failedMlacRequirements(state.value).length && !props.lockedByOther)
const reasonOf = (error: unknown) => {
  const reason = (error as { data?: { data?: { reason?: unknown } } })?.data?.data?.reason
  return typeof reason === 'string' && reason ? reason : 'No se pudo consultar la calibración.'
}
const STAGES = { capturing: 'Capturando imágenes', matching: 'Buscando coincidencias', checking: 'Comprobando' } as const
const RESULTS = { idle: 'Sin calibración en curso', done: 'Calibración terminada', failed: 'La calibración falló', cancelled: 'Calibración cancelada' } as const
const summary = computed(() => {
  const s = state.value
  if (!s) return ''
  if (s.state !== 'running') return RESULTS[s.state]
  const progress = s.stageTotal > 0 ? ` ${s.stageDone}/${s.stageTotal}` : ''
  return `${s.stage ? STAGES[s.stage] : 'Calibrando'}${progress} · ${Math.floor(s.elapsedSec / 60)} min`
})

function schedule() {
  clearTimeout(timer)
  if (alive && (running.value || !ready.value)) timer = setTimeout(refresh, running.value ? POLL_MS : BLOCKED_POLL_MS)
}

async function request(action?: 'start' | 'cancel') {
  try {
    state.value = await $api<MlacState>(url.value, action ? { method: 'POST', body: { action } } : {})
    problem.value = ''
  }
  catch (error) {
    problem.value = reasonOf(error)
    if (action) toast.error(problem.value)
  }
  schedule()
}
const refresh = () => request()

async function act(action: 'start' | 'cancel') {
  busy.value = true
  clearTimeout(timer)
  await request(action)
  busy.value = false
}

watch(running, value => emit('running', value))

onMounted(refresh)
onBeforeUnmount(() => {
  emit('running', false)
  alive = false
  clearTimeout(timer)
})
</script>

<template>
  <div class="flex flex-col gap-2 border-t pt-3" data-testid="mlac-panel">
    <p class="text-sm font-medium">
      Calibración automática (MLAC)
    </p>
    <p class="text-xs text-muted-foreground">
      Relaciona la panorámica con la PTZ para apuntar con un clic. Mueve la PTZ durante varios minutos.
    </p>
    <p v-if="state" class="text-xs" data-testid="mlac-state">
      {{ summary }} · {{ state.points }} puntos guardados<span v-if="state.message"> · {{ state.message }}</span>
    </p>
    <ul v-if="state && !running" class="flex flex-col gap-0.5 text-xs" data-testid="mlac-requirements">
      <li v-for="item in checklist" :key="item.id" :class="item.ok ? 'text-muted-foreground' : 'text-status-warning'">
        {{ item.ok ? '✓' : '✗' }} {{ item.label }}
      </li>
    </ul>
    <p v-if="problem" class="text-xs text-status-warning">
      {{ problem }}
    </p>
    <div class="flex gap-2">
      <Button v-if="running" size="sm" variant="outline" :disabled="busy" @click="act('cancel')">
        Cancelar calibración
      </Button>
      <Button v-else size="sm" variant="outline" :disabled="busy || !ready" @click="act('start')">
        Calibrar
      </Button>
    </div>
  </div>
</template>
