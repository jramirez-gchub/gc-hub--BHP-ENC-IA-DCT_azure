<script setup lang="ts">
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Home, Lock, Minus, Plus, Unlock } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import type { PtzCommand, PtzState } from '../../shared/tower'

/** PTZ control of the chosen PTZ camera (P5-3). One user at a time; every movement is audited. */
const props = defineProps<{ cameraId: string, ptz: PtzState }>()
const emit = defineEmits<{ update: [ptz: PtzState], control: [taken: boolean] }>()

const { $api } = useNuxtApp()
const { user } = useUserSession()
const state = ref<PtzState>(props.ptz)
watch(() => props.ptz, value => (state.value = value))
const busy = ref(false)
const now = ref(Date.now())
let tick: ReturnType<typeof setInterval> | undefined
onMounted(() => (tick = setInterval(() => (now.value = Date.now()), 1_000)))
onBeforeUnmount(() => clearInterval(tick))

const mine = computed(() => state.value.lockedBy?.sub === user.value?.sub)
const lockedByOther = computed(() => !!state.value.lockedBy && !mine.value)
const remaining = computed(() => {
  if (!state.value.lockExpiresAt) return ''
  const s = Math.max(0, Math.round((Date.parse(state.value.lockExpiresAt) - now.value) / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})
watch(remaining, (value) => {
  if (mine.value && value === '00:00') {
    state.value = { ...state.value, lockedBy: null, lockExpiresAt: null }
    emit('control', false)
  }
})
// The page arranges the cameras around the chosen PTZ while this user has the control.
onMounted(() => {
  if (mine.value) emit('control', true)
})

const base = computed(() => `/api/tower/cameras/${props.cameraId}/ptz`)
const code = (e: unknown) => (e as { statusCode?: number })?.statusCode
const data = (e: unknown) => (e as { data?: { data?: { lockedBy?: PtzState['lockedBy'], lockExpiresAt?: string } } })?.data?.data

async function lock(take: boolean) {
  busy.value = true
  try {
    state.value = await $api<PtzState>(`${base.value}/lock`, { method: take ? 'POST' : 'DELETE' })
    emit('update', state.value)
    emit('control', take)
    toast.success(take ? 'Tienes el control de la cámara PTZ por 5 min' : 'Control liberado. La cámara vuelve a vigilancia.')
  }
  catch (error) {
    if (code(error) === 423) {
      const info = data(error)
      state.value = { ...state.value, lockedBy: info?.lockedBy ?? null, lockExpiresAt: info?.lockExpiresAt ?? null }
      toast.warning(`La cámara está en uso por ${info?.lockedBy?.name ?? 'otra persona'}.`)
    }
    else {
      toast.error('No se pudo cambiar el control de la cámara.')
    }
  }
  finally {
    busy.value = false
  }
}

const sending = ref(false)
async function send(command: PtzCommand) {
  sending.value = true
  try {
    // The server answers the new state. Sim mode: the position the edge read back from the camera.
    state.value = await $api<PtzState>(`${base.value}/command`, { method: 'POST', body: command })
    emit('update', state.value)
  }
  catch (error) {
    const reason = (error as { data?: { data?: { reason?: unknown } } })?.data?.data?.reason
    if (code(error) === 423) toast.error('Otra persona tiene el control.')
    else if (typeof reason === 'string' && reason) toast.error(reason)
    else toast.error('No se pudo mover la cámara.')
  }
  finally {
    sending.value = false
  }
}
// A click on the panoramic image of the page (only with the control).
defineExpose({
  aim: (point: { x: number, y: number }) => {
    if (mine.value && !sending.value) void send({ action: 'aim', ...point })
  },
})
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="ptz-pad">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="text-sm">
        <span v-if="mine" class="font-medium text-status-ok">Control tuyo · {{ remaining }}</span>
        <span v-else-if="lockedByOther" class="font-medium text-status-warning">En uso por {{ state.lockedBy?.initials }} · {{ remaining }}</span>
        <span v-else class="text-muted-foreground">Cámara en posición de vigilancia</span>
      </p>
      <Button v-if="mine" size="sm" variant="outline" :disabled="busy" @click="lock(false)">
        <Unlock class="size-4" /> Liberar control
      </Button>
      <Button v-else size="sm" :disabled="busy" @click="lock(true)">
        <Lock class="size-4" /> {{ lockedByOther ? 'Pedir control' : 'Tomar control' }}
      </Button>
    </div>
    <div class="flex flex-wrap items-center gap-4">
      <div class="grid grid-cols-3 gap-1" aria-label="Dirección">
        <span />
        <Button size="icon-sm" variant="outline" :disabled="!mine || sending" aria-label="Arriba" @click="send({ action: 'move', panDelta: 0, tiltDelta: 5 })">
          <ArrowUp class="size-4" />
        </Button>
        <span />
        <Button size="icon-sm" variant="outline" :disabled="!mine || sending" aria-label="Izquierda" @click="send({ action: 'move', panDelta: -10, tiltDelta: 0 })">
          <ArrowLeft class="size-4" />
        </Button>
        <Button size="icon-sm" variant="outline" :disabled="!mine || sending" aria-label="HOME" @click="send({ action: 'home' })">
          <Home class="size-4" />
        </Button>
        <Button size="icon-sm" variant="outline" :disabled="!mine || sending" aria-label="Derecha" @click="send({ action: 'move', panDelta: 10, tiltDelta: 0 })">
          <ArrowRight class="size-4" />
        </Button>
        <span />
        <Button size="icon-sm" variant="outline" :disabled="!mine || sending" aria-label="Abajo" @click="send({ action: 'move', panDelta: 0, tiltDelta: -5 })">
          <ArrowDown class="size-4" />
        </Button>
        <span />
      </div>
      <div class="flex flex-col gap-1">
        <Button size="sm" variant="outline" :disabled="!mine || sending" @click="send({ action: 'zoom', zoomDelta: 1 })">
          <Plus class="size-4" /> Zoom
        </Button>
        <Button size="sm" variant="outline" :disabled="!mine || sending" @click="send({ action: 'zoom', zoomDelta: -1 })">
          <Minus class="size-4" /> Zoom
        </Button>
      </div>
      <div class="flex flex-col gap-1">
        <span class="text-xs text-muted-foreground">Presets</span>
        <div class="flex flex-wrap gap-1">
          <Button v-for="p in state.presets" :key="p.id" size="xs" variant="secondary" :disabled="!mine || sending" @click="send({ action: 'preset', presetId: p.id })">
            {{ p.name }}
          </Button>
        </div>
      </div>
    </div>
    <p class="text-xs text-muted-foreground tabular-nums">
      <span data-testid="ptz-position">Pan {{ state.position.panDeg }}° · tilt {{ state.position.tiltDeg }}° · zoom {{ state.position.zoom }}×</span> · cada movimiento queda en la auditoría
    </p>
  </div>
</template>
