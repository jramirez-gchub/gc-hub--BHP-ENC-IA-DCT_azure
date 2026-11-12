/** Rules on the world state. They return conditions; visibility per camera is decided by the detector. */
import type { FindingSeverity, FindingType } from '../runtime/context.ts'
import type { World } from '../world/world.ts'
import { pointInZone } from '../world/zones.ts'

/** Distance (meters) under which a person near a moving vehicle is a finding. */
export const VEHICLE_DISTANCE_M = 12

export const SEVERITY: Readonly<Record<FindingType, FindingSeverity>> = {
  sin_casco: 'critico',
  sin_chaleco: 'critico',
  ingreso_zona_restringida: 'critico',
  uso_celular_zona_prohibida: 'critico',
  interaccion_persona_vehiculo: 'critico',
  uso_celular: 'no_critico',
}

/** A rule that is true for one person. `personId` and `vehicleId` are actor ids: they stay inside the detector. */
export interface Condition {
  type: FindingType
  personId: number
  zoneId: string | null
  vehicleId: number | null
}

export function evaluateRules(world: World): Condition[] {
  const out: Condition[] = []
  // Only a vehicle that travels counts. The swing of an excavator is covered by its exclusion zone.
  const movingVehicles = world.vehicles.filter(v => v.moved)
  for (const person of world.persons) {
    const personId = person.id
    if (!person.helmet) out.push({ type: 'sin_casco', personId, zoneId: null, vehicleId: null })
    if (!person.vest) out.push({ type: 'sin_chaleco', personId, zoneId: null, vehicleId: null })
    const zone = world.zones.find(z => z.kind === 'exclusion' && pointInZone(z, person.x, person.y))
    if (zone) out.push({ type: 'ingreso_zona_restringida', personId, zoneId: zone.id, vehicleId: null })
    if (person.phone) {
      const noPhone = world.zones.find(z => z.kind === 'no_phone' && pointInZone(z, person.x, person.y))
      if (noPhone) out.push({ type: 'uso_celular_zona_prohibida', personId, zoneId: noPhone.id, vehicleId: null })
      else out.push({ type: 'uso_celular', personId, zoneId: null, vehicleId: null })
    }
    let nearest: number | null = null
    let best = VEHICLE_DISTANCE_M
    for (const vehicle of movingVehicles) {
      const d = Math.hypot(vehicle.x - person.x, vehicle.y - person.y)
      if (d < best) {
        best = d
        nearest = vehicle.id
      }
    }
    if (nearest !== null) out.push({ type: 'interaccion_persona_vehiculo', personId, zoneId: null, vehicleId: nearest })
  }
  return out
}
