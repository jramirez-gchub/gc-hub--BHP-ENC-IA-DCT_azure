<script setup lang="ts">
import { Separator } from '@/components/ui/separator'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'

const route = useRoute()
const title = computed(() => route.meta.title ?? 'GC-HUB')
useHead({ title: () => `${title.value} · GC-HUB` })
</script>

<template>
  <SidebarProvider>
    <AppSidebar />
    <!-- min-w-0: wide tables scroll inside their card instead of widening the page. -->
    <SidebarInset class="min-w-0">
      <header class="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <SidebarTrigger class="-ml-1" />
        <Separator orientation="vertical" class="mr-2 data-[orientation=vertical]:h-4" />
        <h1 class="text-sm font-medium">
          {{ title }}
        </h1>
      </header>
      <main class="flex flex-1 flex-col gap-6 p-4 md:p-6">
        <slot />
      </main>
    </SidebarInset>
  </SidebarProvider>
</template>
