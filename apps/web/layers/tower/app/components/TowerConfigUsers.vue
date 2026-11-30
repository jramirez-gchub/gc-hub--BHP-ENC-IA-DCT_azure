<script setup lang="ts">
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { ScopedUser, UsersResponse } from '../../shared/tower-config'

/** P9 · Usuarios y roles: IdP roles (read only) and point scope per user (05_roles_permisos.md §3). */
const { $api } = useNuxtApp()
const { data, refresh, error } = useApi<UsersResponse>('/api/tower/users')
const ROLE_LABELS: Record<string, string> = { admin: 'Administrador', analyst: 'Analista', viewer: 'Lector' }

const editing = ref<ScopedUser | null>(null)
const all = ref(true)
const picked = ref<string[]>([])
function open(user: ScopedUser) {
  editing.value = user
  all.value = user.pointScope === 'all'
  picked.value = user.pointScope === 'all' ? [] : [...user.pointScope]
}
const editOpen = computed({ get: () => editing.value !== null, set: (v) => { if (!v) editing.value = null } })
function toggle(id: string) {
  picked.value = picked.value.includes(id) ? picked.value.filter(p => p !== id) : [...picked.value, id].sort()
}
const saving = ref(false)
async function save() {
  if (!editing.value) return
  saving.value = true
  try {
    await $api(`/api/tower/users/${encodeURIComponent(editing.value.sub)}/scope`, { method: 'PUT', body: { pointScope: all.value ? 'all' : picked.value } })
    await refresh()
    editing.value = null
    toast.success('Alcance guardado. Aplica desde la próxima petición del usuario.')
  }
  catch {
    toast.error('No se pudo guardar el alcance.')
  }
  finally {
    saving.value = false
  }
}
const scopeText = (u: ScopedUser) => (u.pointScope === 'all' ? 'Todos los puntos' : u.pointScope.length ? u.pointScope.join(' · ') : 'Ningún punto')
</script>

<template>
  <Card class="gap-2 shadow-none">
    <CardHeader>
      <CardTitle class="text-base">
        Usuarios y roles
      </CardTitle>
      <p class="text-sm text-muted-foreground">
        {{ data?.note ?? 'Los roles vienen del IdP. La plataforma solo guarda el alcance por punto.' }}
      </p>
    </CardHeader>
    <CardContent>
      <TowerLoadError v-if="error && error.statusCode !== 403" :error="error" @retry="refresh()" />
      <p v-else-if="error" class="py-8 text-center text-sm text-muted-foreground">
        No tienes permiso para ver los usuarios.
      </p>
      <Table v-else-if="data">
        <TableHeader>
          <TableRow>
            <TableHead>Usuario</TableHead>
            <TableHead>Rol del IdP</TableHead>
            <TableHead>Alcance por punto</TableHead>
            <TableHead><span class="sr-only">Acción</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="u in data.items" :key="u.sub" :data-testid="`user-${u.sub}`">
            <TableCell>
              <span class="font-medium">{{ u.name }}</span>
              <span class="block font-mono text-xs text-muted-foreground">{{ u.sub }}</span>
            </TableCell>
            <TableCell>
              <span class="flex flex-wrap gap-1">
                <TowerStatusBadge v-for="r in u.roles" :key="r" tone="muted" :label="ROLE_LABELS[r] ?? r" />
              </span>
            </TableCell>
            <TableCell>
              <TowerStatusMark :status="u.pointScope === 'all' ? 'ok' : u.pointScope.length ? 'warning' : 'critical'" :label="scopeText(u)" />
            </TableCell>
            <TableCell class="text-right">
              <Button variant="ghost" size="sm" :aria-label="`Cambiar el alcance de ${u.name}`" @click="open(u)">
                Cambiar alcance
              </Button>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <Skeleton v-else class="h-64 w-full" />
      <p class="mt-2 text-xs text-muted-foreground">
        Un usuario sin alcance definido no ve ningún punto. Un recurso fuera del alcance responde "no encontrado".
      </p>
    </CardContent>

    <Dialog v-model:open="editOpen">
      <DialogContent class="sm:max-w-md" data-testid="scope-dialog">
        <DialogHeader>
          <DialogTitle>Alcance de {{ editing?.name }}</DialogTitle>
          <DialogDescription>El rol no cambia aquí. El alcance define qué puntos ve el usuario.</DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-3" @submit.prevent="save">
          <fieldset class="grid gap-2">
            <legend class="sr-only">
              Alcance por punto
            </legend>
            <label class="flex items-center gap-2 text-sm">
              <input v-model="all" type="radio" :value="true" class="size-4 accent-primary"> Todos los puntos
            </label>
            <label class="flex items-center gap-2 text-sm">
              <input v-model="all" type="radio" :value="false" class="size-4 accent-primary"> Solo estos puntos
            </label>
            <ul v-if="!all" class="ml-6 grid gap-1.5">
              <li v-for="p in data?.points ?? []" :key="p.id">
                <label class="flex items-center gap-2 text-sm">
                  <input type="checkbox" class="size-4 accent-primary" :checked="picked.includes(p.id)" @change="toggle(p.id)">
                  <span class="font-mono text-xs">{{ p.id }}</span> {{ p.name }}
                </label>
              </li>
            </ul>
          </fieldset>
          <p v-if="!all && !picked.length" class="text-sm text-status-warning">
            Sin puntos elegidos, el usuario no ve ningún punto.
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" @click="editing = null">
              Cancelar
            </Button>
            <Button type="submit" :disabled="saving" data-testid="scope-save">
              Guardar alcance
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </Card>
</template>
