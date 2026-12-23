<script setup lang="ts">
import { safeReturnTo } from '#shared/auth/return-to'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'

definePageMeta({ layout: 'auth' })
useHead({ title: 'Iniciar sesión · GC-HUB' })

const ERRORS: Record<string, string> = {
  state: 'La solicitud de inicio de sesión no es válida. Intenta de nuevo.',
  expired: 'La solicitud de inicio de sesión expiró. Intenta de nuevo.',
  auth: 'El proveedor de identidad rechazó el inicio de sesión.',
  session: 'Tu sesión terminó. Inicia sesión de nuevo.',
}

const route = useRoute()
const error = computed(() => ERRORS[String(route.query.error ?? '')])
const loginHref = computed(() => `/auth/login?returnTo=${encodeURIComponent(safeReturnTo(route.query.returnTo))}`)
</script>

<template>
  <Card class="w-full max-w-sm">
    <CardHeader class="items-center text-center">
      <AppLogo variant="lockup" class="mx-auto mb-2 h-12" />
      <CardTitle class="text-xl">
        Torre de Control HSS
      </CardTitle>
      <CardDescription>Panel de administración</CardDescription>
    </CardHeader>
    <CardContent class="flex flex-col gap-4">
      <p v-if="error" role="alert" class="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
        {{ error }}
      </p>
      <Button as-child class="w-full">
        <a :href="loginHref" data-testid="login-button">Iniciar sesión con SSO</a>
      </Button>
    </CardContent>
    <CardFooter>
      <p class="text-center text-xs text-muted-foreground">
        Acceso con la cuenta corporativa (OIDC). En desarrollo se usa un IdP local con usuarios de prueba.
      </p>
    </CardFooter>
  </Card>
</template>
