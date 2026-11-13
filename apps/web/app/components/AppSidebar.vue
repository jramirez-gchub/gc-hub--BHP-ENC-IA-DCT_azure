<script setup lang="ts">
import type { Component } from 'vue'
import { Cctv, ChartLine, ChevronsUpDown, FileText, Gauge, HardHat, LogOut, Map as MapIcon, Moon, RadioTower, Settings, Sun, TriangleAlert } from '@lucide/vue'
import { toast } from 'vue-sonner'
import type { Permission } from '#shared/auth/permissions'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar'
import { initials, ROLE_LABELS } from '@/lib/format'

interface NavItem { title: string, to: string, icon: Component, permission?: Permission }

// Ola 1 · Torre de Control HSS (docs/dashboards/ola1). P9 is visible only with ola1-config:write.
const OLA1_NAV: NavItem[] = [
  { title: 'P1 · Resumen', to: '/app/ola1', icon: Gauge, permission: 'ola1:read' },
  { title: 'P2 · Alertas', to: '/app/ola1/alerts', icon: TriangleAlert, permission: 'ola1:read' },
  { title: 'P3 · Vista espacial', to: '/app/ola1/spatial', icon: MapIcon, permission: 'ola1:read' },
  { title: 'P4 · Flota', to: '/app/ola1/points', icon: RadioTower, permission: 'ola1:read' },
  { title: 'P5 · Punto y cámaras', to: '/app/ola1/points/P-01', icon: Cctv, permission: 'ola1:read' },
  { title: 'P6 · Cumplimiento EPP', to: '/app/ola1/compliance', icon: HardHat, permission: 'ola1:read' },
  { title: 'P7 · Desempeño', to: '/app/ola1/performance', icon: ChartLine, permission: 'ola1:read' },
  { title: 'P8 · Reportes', to: '/app/ola1/reports', icon: FileText, permission: 'ola1-reports:read' },
  { title: 'P9 · Configuración', to: '/app/ola1/config/zones', icon: Settings, permission: 'ola1-config:write' },
]

const route = useRoute()
const { user, fetch: refreshSession } = useUserSession()
const { can } = useCan()
const ola1Items = computed(() => OLA1_NAV.filter(item => !item.permission || can(item.permission)))
const isActive = (to: string) => {
  if (to === '/app/ola1' || to === '/app/ola1/points') return route.path === to
  if (to.startsWith('/app/ola1/points/')) return route.path.startsWith('/app/ola1/points/')
  if (to.startsWith('/app/ola1/config')) return route.path.startsWith('/app/ola1/config')
  return route.path.startsWith(to)
}
// Theme preference stays in this browser (class "dark" on <html>).
const dark = useTheme()

async function logout() {
  try {
    const { redirectTo } = await $fetch<{ redirectTo: string }>('/auth/logout', { method: 'POST' })
    await refreshSession()
    await navigateTo(redirectTo, { external: redirectTo.startsWith('http') })
  }
  catch {
    toast.error('No se pudo cerrar la sesión. Intenta de nuevo.')
  }
}
</script>

<template>
  <Sidebar collapsible="icon">
    <SidebarHeader>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" as-child>
            <NuxtLink to="/app/ola1">
              <!-- The wrapper keeps the menu button from forcing its 1rem icon size on the logo. -->
              <span class="flex shrink-0 items-center">
                <AppLogo variant="mark" class="h-8 group-data-[collapsible=icon]:h-5" />
              </span>
              <div class="grid flex-1 gap-0.5 text-left leading-tight group-data-[collapsible=icon]:hidden">
                <span class="truncate text-sm font-semibold">Torre de Control HSS</span>
                <span class="truncate text-[0.6875rem] font-semibold tracking-widest text-muted-foreground uppercase">GC-HUB · Ola 1</span>
              </div>
            </NuxtLink>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarHeader>

    <SidebarContent>
      <SidebarGroup v-if="ola1Items.length">
        <SidebarGroupLabel>Ola 1 · Torre HSS</SidebarGroupLabel>
        <SidebarMenu>
          <SidebarMenuItem v-for="item in ola1Items" :key="item.to">
            <SidebarMenuButton as-child :is-active="isActive(item.to)" :tooltip="item.title">
              <NuxtLink :to="item.to">
                <component :is="item.icon" />
                <span>{{ item.title }}</span>
              </NuxtLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
    </SidebarContent>

    <SidebarFooter>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <SidebarMenuButton size="lg" data-testid="user-menu">
                <Avatar class="size-8 rounded-lg">
                  <AvatarFallback class="rounded-lg">
                    {{ initials(user?.name) }}
                  </AvatarFallback>
                </Avatar>
                <div class="grid flex-1 text-left text-sm leading-tight">
                  <span class="truncate font-medium">{{ user?.name }}</span>
                  <span class="truncate text-xs text-muted-foreground">{{ user?.email }}</span>
                </div>
                <ChevronsUpDown class="ml-auto size-4" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="w-56" side="right" align="end">
              <DropdownMenuLabel class="flex flex-wrap gap-1 font-normal">
                <Badge v-for="role in user?.roles ?? []" :key="role" variant="secondary">
                  {{ ROLE_LABELS[role] ?? role }}
                </Badge>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem @select="dark = !dark">
                <Sun v-if="dark" />
                <Moon v-else />
                {{ dark ? 'Tema claro' : 'Tema oscuro' }}
              </DropdownMenuItem>
              <DropdownMenuItem @select="logout">
                <LogOut />
                Cerrar sesión
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarFooter>
    <SidebarRail />
  </Sidebar>
</template>
