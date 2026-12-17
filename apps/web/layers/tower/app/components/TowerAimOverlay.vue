<script setup lang="ts">
import { framePoint } from '../../shared/tower-aim'

/**
 * Layer over the panoramic image or video: a click points the PTZ there. It reads the size of the media next to it.
 * Pointer only: the arrows of the PTZ pad are the keyboard way to move the camera.
 */
const emit = defineEmits<{ aim: [point: { x: number, y: number }] }>()

function onClick(event: MouseEvent) {
  const media = (event.currentTarget as HTMLElement).parentElement?.querySelector('video, img')
  if (!(media instanceof HTMLVideoElement || media instanceof HTMLImageElement)) return
  const rect = media.getBoundingClientRect()
  const size = media instanceof HTMLVideoElement
    ? { width: media.videoWidth, height: media.videoHeight }
    : { width: media.naturalWidth, height: media.naturalHeight }
  const point = framePoint(
    { offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top },
    rect,
    size,
    getComputedStyle(media).objectFit === 'cover' ? 'cover' : 'contain',
  )
  if (point) emit('aim', point)
}
</script>

<template>
  <div class="absolute inset-0 cursor-crosshair" data-testid="ptz-aim" title="Clic para apuntar la PTZ" @click="onClick" />
</template>
