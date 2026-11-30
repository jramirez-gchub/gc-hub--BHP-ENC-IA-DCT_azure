<script setup lang="ts">
import type { FindingDetail } from '../../shared/tower'

/**
 * Detection boxes over the evidence image, with their labels (P2-3). Positions are fractions of the frame.
 * A person box belongs to the finding (red). A vehicle box is context (dashed, series color, "Equipo móvil").
 */
const props = defineProps<{ boxes: FindingDetail['evidence']['boxes'] }>()

const BOX_CLASS: Record<'person' | 'vehicle', string> = { person: 'border-status-critical', vehicle: 'border-dashed border-series-1' }
const LABEL_CLASS: Record<'person' | 'vehicle', string> = { person: 'bg-status-critical', vehicle: 'bg-series-1' }
const boxStyle = (b: FindingDetail['evidence']['boxes'][number]) => ({
  left: `${b.bbox[0] * 100}%`,
  top: `${b.bbox[1] * 100}%`,
  width: `${b.bbox[2] * 100}%`,
  height: `${b.bbox[3] * 100}%`,
})
</script>

<template>
  <div
    v-for="(b, i) in props.boxes"
    :key="i"
    class="absolute border-2"
    :class="BOX_CLASS[b.kind]"
    :style="boxStyle(b)"
    :title="b.label"
    data-testid="evidence-box"
  >
    <!-- Same placement as the exported file: above the box, inside it at the top edge, right-aligned near the right edge. -->
    <span
      class="absolute rounded-sm px-1 text-[10px] font-medium whitespace-nowrap text-background"
      :class="[b.bbox[0] > 0.75 ? 'right-0' : 'left-0', b.bbox[1] < 0.1 ? 'top-0' : '-top-5', LABEL_CLASS[b.kind]]"
    >{{ b.label }}</span>
  </div>
</template>
