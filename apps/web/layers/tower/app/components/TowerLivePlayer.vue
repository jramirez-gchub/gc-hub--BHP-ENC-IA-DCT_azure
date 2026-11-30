<script setup lang="ts">
import { LoaderCircle, VideoOff } from '@lucide/vue'
import type { LiveSession } from '../../shared/tower'

/**
 * Live video of a camera over WebRTC (sim mode, ADR 0019). Shows the connection state and the remaining time
 * of the session in Spanish. The video element never gets a URL: only the media stream of the peer connection.
 */
const props = defineProps<{ session: LiveSession, label: string }>()

const video = ref<HTMLVideoElement | null>(null)
const { state, error, start } = useWhepPlayer()
const now = ref(Date.now())
let tick: ReturnType<typeof setInterval> | undefined

onMounted(() => {
  tick = setInterval(() => (now.value = Date.now()), 1000)
  if (video.value) void start(props.session.streamUrl, video.value)
})
onBeforeUnmount(() => clearInterval(tick))

/** Moving the element in the page (the control view reorders the cameras) pauses it: resume the stream. */
function resume() {
  if (state.value === 'playing') void video.value?.play().catch(() => undefined)
}

const remaining = computed(() => {
  const s = Math.max(0, Math.round((Date.parse(props.session.expiresAt) - now.value) / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})
</script>

<template>
  <div class="relative aspect-video w-full bg-black" :data-state="state" data-testid="live-player">
    <video ref="video" autoplay muted playsinline class="size-full" :aria-label="`Video en vivo de ${props.label}`" @pause="resume" />
    <div v-if="state === 'connecting' || state === 'idle'" class="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white">
      <LoaderCircle class="size-4 animate-spin" aria-hidden="true" /> {{ WHEP_STATE_LABELS[state] }}
    </div>
    <div v-else-if="state === 'failed'" class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-sm text-white" role="alert">
      <VideoOff class="size-5" aria-hidden="true" />
      {{ error ?? WHEP_STATE_LABELS.failed }}
    </div>
    <span class="absolute right-2 bottom-2 rounded-sm bg-black/60 px-1.5 py-0.5 text-[11px] text-white tabular-nums" aria-live="polite">
      {{ WHEP_STATE_LABELS[state] }} · quedan {{ remaining }}
    </span>
  </div>
</template>
