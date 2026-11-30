<script setup lang="ts">
import type { ConfigTab } from '../../../../../shared/ola1-config'
import { CONFIG_TAB_LABELS, CONFIG_TABS } from '../../../../../shared/ola1-config'

definePageMeta({
  title: 'Ola 1 · Configuración',
  permission: 'ola1-config:write',
  validate: route => (CONFIG_TABS as readonly string[]).includes(String(route.params.tab)),
})

const route = useRoute()
const { can } = useCan()
const tab = computed(() => route.params.tab as ConfigTab)
// The server checks each permission again. The tabs without permission are hidden here.
const TAB_PERMISSION = { zones: 'ola1-config:write', rules: 'ola1-config:write', users: 'ola1-users:admin', models: 'ola1:read', releases: 'ola1:read', audit: 'ola1-audit:read' } as const
const tabs = computed(() => CONFIG_TABS.filter(t => can(TAB_PERMISSION[t])))
</script>

<template>
  <div class="flex flex-col gap-4">
    <Ola1TopBar page="Configuración" :periods="[]" :show-shift="false" />
    <div>
      <h2 class="text-xl font-semibold">
        Configuración
      </h2>
      <p class="text-sm text-muted-foreground">
        Cada cambio crea una versión. El punto aplica solo la versión publicada. Cada cambio queda en la auditoría.
      </p>
    </div>

    <nav class="flex flex-wrap gap-1 border-b" aria-label="Pestañas de configuración">
      <NuxtLink
        v-for="t in tabs"
        :key="t"
        :to="`/app/ola1/config/${t}`"
        class="-mb-px border-b-2 px-3.5 py-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :class="tab === t ? 'border-foreground font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
        :aria-current="tab === t ? 'page' : undefined"
        :data-testid="`config-tab-${t}`"
      >
        {{ CONFIG_TAB_LABELS[t] }}
      </NuxtLink>
    </nav>

    <Ola1ConfigZones v-if="tab === 'zones'" />
    <Ola1ConfigRules v-else-if="tab === 'rules'" />
    <Ola1ConfigUsers v-else-if="tab === 'users'" />
    <Ola1ConfigModels v-else-if="tab === 'models'" />
    <Ola1ConfigReleases v-else-if="tab === 'releases'" />
    <Ola1ConfigAudit v-else-if="tab === 'audit'" />
  </div>
</template>
