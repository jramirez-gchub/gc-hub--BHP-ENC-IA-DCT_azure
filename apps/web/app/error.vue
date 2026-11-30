<script setup lang="ts">
import type { NuxtError } from '#app'
import { correlationIdOf, errorViewOf } from '#shared/errors/error-view'
import { Button } from '@/components/ui/button'

/**
 * Error page of Nuxt. It renders outside the layouts and outside app.vue, so the theme comes from the plugin `theme.client.ts`.
 * It shows fixed copy per status. It never shows the message, the stack or the data of the error (AGENTS.md 5.6).
 */
const props = defineProps<{ error: NuxtError }>()

// The theme is applied by the plugin `theme.client.ts`.

const view = computed(() => errorViewOf(props.error.statusCode))
const correlationId = computed(() => correlationIdOf(props.error))
useHead({ title: () => `${view.value.title} · GC-HUB` })

// 401: the session ended. Same destination as the `$api` plugin.
if (view.value.kind === 'unauthorized') {
  void clearError({ redirect: '/login?error=session' })
}

const goHome = () => clearError({ redirect: '/app/tower' })
const goBack = () => {
  if (window.history.length > 1) window.history.back()
  else void clearError({ redirect: '/app/tower' })
}
const retry = () => reloadNuxtApp({ force: true })
</script>

<template>
  <div class="flex min-h-svh items-center justify-center bg-background p-4 text-foreground">
    <main class="flex w-full max-w-lg flex-col items-start gap-2.5 rounded-lg border bg-card p-6 text-card-foreground sm:p-8" data-testid="error-page">
      <AppLogo variant="mark" class="mb-1 h-10" />
      <p class="text-xs font-semibold tracking-[0.14em] uppercase" :class="view.kind === 'generic' ? 'text-status-critical' : 'text-muted-foreground'">
        {{ view.eyebrow }}
      </p>
      <h1 class="text-2xl leading-tight font-semibold">
        {{ view.title }}
      </h1>
      <p class="text-[15px] leading-normal text-muted-foreground">
        {{ view.description }}
      </p>
      <p v-if="view.kind === 'generic' && correlationId" class="rounded-sm bg-muted px-2.5 py-1 text-[13px] font-medium tabular-nums" data-testid="correlation-id">
        ID de correlación {{ correlationId }}
      </p>
      <div class="flex flex-wrap gap-2.5 pt-1.5">
        <Button v-if="view.kind === 'generic'" @click="retry">
          Reintentar
        </Button>
        <Button :variant="view.kind === 'generic' ? 'outline' : 'default'" @click="goHome">
          Volver al resumen
        </Button>
        <Button variant="outline" @click="goBack">
          Página anterior
        </Button>
      </div>
    </main>
  </div>
</template>
