<script setup lang="ts">
import type { ConfigTab } from '../../../../../shared/tower-config'
import { CONFIG_TAB_LABELS, CONFIG_TABS } from '../../../../../shared/tower-config'

definePageMeta({
  title: 'Configuración',
  permission: 'tower-config:write',
  validate: route => (CONFIG_TABS as readonly string[]).includes(String(route.params.tab)),
})

const route = useRoute()
const { can } = useCan()
const tab = computed(() => route.params.tab as ConfigTab)
// The server checks each permission again. The tabs without permission are hidden here.
const TAB_PERMISSION = { zones: 'tower-config:write', rules: 'tower-config:write', users: 'tower-users:admin', models: 'tower:read', releases: 'tower:read', audit: 'tower-audit:read' } as const
const tabs = computed(() => CONFIG_TABS.filter(t => can(TAB_PERMISSION[t])))
</script>

<template>
  <div class="flex flex-col gap-4">
    <TowerTopBar page="Configuración" :periods="[]" :show-shift="false" />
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
        :to="`/app/tower/config/${t}`"
        class="-mb-px border-b-2 px-3.5 py-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :class="tab === t ? 'border-foreground font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
        :aria-current="tab === t ? 'page' : undefined"
        :data-testid="`config-tab-${t}`"
      >
        {{ CONFIG_TAB_LABELS[t] }}
      </NuxtLink>
    </nav>

    <TowerConfigZones v-if="tab === 'zones'" />
    <TowerConfigRules v-else-if="tab === 'rules'" />
    <TowerConfigUsers v-else-if="tab === 'users'" />
    <TowerConfigModels v-else-if="tab === 'models'" />
    <TowerConfigReleases v-else-if="tab === 'releases'" />
    <TowerConfigAudit v-else-if="tab === 'audit'" />
  </div>
</template>
