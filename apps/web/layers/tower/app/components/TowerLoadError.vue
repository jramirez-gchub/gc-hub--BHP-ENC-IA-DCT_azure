<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { loadErrorReason } from '../../shared/tower-load-error'

/**
 * Data error inside a card. The rest of the screen stays in use. The reason comes from the status code only:
 * the message of the server is never shown (AGENTS.md 5.6).
 */
const props = withDefaults(defineProps<{ error: unknown, loading?: boolean }>(), { loading: false })
const emit = defineEmits<{ retry: [] }>()

const reason = computed(() => loadErrorReason(props.error))
// Time of the last attempt: the moment the error arrived.
const attemptedAt = ref(new Date())
watch(() => props.error, () => (attemptedAt.value = new Date()))
const attemptText = computed(() => new Intl.DateTimeFormat('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false }).format(attemptedAt.value))
</script>

<template>
  <div
    role="alert"
    class="flex flex-col items-start justify-center gap-2 rounded-md border border-status-warning bg-card p-4 dark:bg-status-warning/10"
    data-testid="load-error"
  >
    <p class="flex items-center gap-2 text-[15px] font-semibold text-status-warning">
      <TriangleAlert class="size-4" aria-hidden="true" />
      No pudimos cargar estos datos
    </p>
    <p class="text-[13px] text-foreground">
      {{ reason }} Último intento: {{ attemptText }}.
    </p>
    <Button variant="outline" size="sm" :disabled="props.loading" @click="emit('retry')">
      Reintentar
    </Button>
  </div>
</template>
