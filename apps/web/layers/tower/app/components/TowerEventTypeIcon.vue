<script setup lang="ts">
import { Fence, HardHat, PhoneOff, Shirt, Smartphone, TriangleAlert, Truck } from '@lucide/vue'
import { cn } from 'cn'
import type { Component } from 'vue'
import type { EventTypeId } from '../../shared/tower'

/**
 * Icon of an event type (shared/tower-catalog.ts). The same icon in every screen.
 * The icon is decorative: the text of the type is always next to it, so the icon is never the only signal.
 * Its color is neutral: the status colors are for the safety state only (apps/web/AGENTS.md 6.1).
 * `tile`: a 32 px square for the rows of a list. `inline`: a 16 px icon next to the text.
 */
const props = withDefaults(defineProps<{ typeId: string, variant?: 'tile' | 'inline' }>(), { variant: 'inline' })

/** One icon for each type. A new type without an icon fails the type check. */
const ICON: Record<EventTypeId, Component> = {
  no_helmet: HardHat,
  no_vest: Shirt,
  restricted_zone_entry: Fence,
  person_vehicle_proximity: Truck,
  phone_in_prohibited_zone: PhoneOff,
  phone_use: Smartphone,
}
/** A rule created in P9 has its own id and no icon of its own. */
const icon = computed<Component>(() => (Object.hasOwn(ICON, props.typeId) ? ICON[props.typeId as EventTypeId] : TriangleAlert))
</script>

<template>
  <span
    :class="cn(
      'inline-flex shrink-0 items-center justify-center text-muted-foreground',
      props.variant === 'tile' && 'size-8 rounded-md bg-muted',
    )"
    data-testid="event-type-icon"
    :data-type="props.typeId"
    aria-hidden="true"
  >
    <component :is="icon" class="size-4" />
  </span>
</template>
