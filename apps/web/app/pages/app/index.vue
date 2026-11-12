<script setup lang="ts">
import { ROLE_LABELS } from '@/lib/format'

// The menu shows only Ola 1 (Torre de Control HSS, ADR 0012). Users with access go to P1.
// This page stays for users without Ola 1 access, so the redirect cannot loop.
definePageMeta({
  title: 'Inicio',
  middleware: () => {
    const { can } = useCan()
    if (can('ola1:read')) return navigateTo('/app/ola1', { replace: true })
  },
})

const { user } = useUserSession()
const roles = computed(() => (user.value?.roles ?? []).map(r => ROLE_LABELS[r] ?? r).join(', '))
</script>

<template>
  <div class="flex flex-col gap-6">
    <div>
      <h2 class="text-2xl font-semibold tracking-tight">
        Hola, {{ user?.name }}
      </h2>
      <p class="text-sm text-muted-foreground">
        Rol: {{ roles || 'sin rol' }}. Tu rol no tiene acceso a la Torre de Control HSS. Pide acceso al administrador.
      </p>
    </div>
    <ServiceStatus class="max-w-md" />
  </div>
</template>
