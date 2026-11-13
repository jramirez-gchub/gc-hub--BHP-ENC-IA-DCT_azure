/**
 * Rate functions of the statistical model (Fase 10). The history generator and the live director of the worlds
 * (`src/site/director.ts`) both use them, so the month of history and the live worlds follow the same profile.
 * Pure functions of the constants of `model.ts` and the point profile of `faena/faena.json`.
 */
import type { Condition, EventTypeId, ZoneKind } from '@gchub/edge-contract'
import type { PointProfile, ZoneProfile } from '../faena/schema.ts'
import {
  activityAt, BACKLIGHT_FROM_HOUR, BASE_OBSERVATIONS_PER_HOUR, DAY_SHIFT, DUST_CHANCE, DUST_EXTRA, EXCLUSION_ENTRY_RATE,
  HOURLY_RATE, isNight, NIGHT_EXTRA, NON_COMPLIANCE_RANGE, SHIFT_CHANGE_EXTRA, SHIFT_CHANGE_HOURS, SUNDAY_FACTOR, TELEMETRY,
} from './model.ts'

export type OtherEventType = Exclude<EventTypeId, 'no_helmet' | 'no_vest'>

/** Activity factor of a local hour (0 to 23) and weekday (0 = Sunday). */
export function activityFactor(hour: number, weekday: number): number {
  return activityAt(hour) * (weekday === 0 ? SUNDAY_FACTOR : 1)
}

/** Mean anonymous PPE observations per hour of a zone, at an activity factor. */
export function observationsPerHour(point: PointProfile, zone: ZoneProfile, activity: number): number {
  return BASE_OBSERVATIONS_PER_HOUR * point.traffic * zone.traffic * activity
}

/** Share of PPE non-compliance of a zone before the noise of the history and before the step of the point. */
export function nonComplianceBase(zone: ZoneProfile, hour: number, condition: Condition): number {
  const day = hour >= DAY_SHIFT.start && hour < DAY_SHIFT.end
  return zone.nonCompliance
    + (SHIFT_CHANGE_HOURS.includes(hour) ? SHIFT_CHANGE_EXTRA : 0)
    + (day ? 0 : NIGHT_EXTRA)
    + (condition === 'dust' ? DUST_EXTRA : 0)
}

/** Expected share of PPE non-compliance now (no noise), with the step of the point when it is active, clamped. */
export function nonComplianceRate(point: PointProfile, zone: ZoneProfile, hour: number, condition: Condition, stepActive: boolean): number {
  let rate = nonComplianceBase(zone, hour, condition)
  if (stepActive && point.complianceStep !== null) rate += point.complianceStep.delta
  return Math.max(NON_COMPLIANCE_RANGE.min, Math.min(NON_COMPLIANCE_RANGE.max, rate))
}

/** Hourly base rate of a non-PPE event type in a zone of this contract kind, before the zone factor and activity. */
export function eventBaseRate(type: OtherEventType, zoneKind: ZoneKind): number {
  return type === 'restricted_zone_entry' && zoneKind === 'exclusion' ? EXCLUSION_ENTRY_RATE : HOURLY_RATE[type]
}

/** Mean number of events of a non-PPE type per hour in a zone, at an activity factor. */
export function eventsPerHour(type: OtherEventType, zoneKind: ZoneKind, zone: ZoneProfile, activity: number): number {
  return eventBaseRate(type, zoneKind) * zone.eventRate * activity
}

/** Chance that a local hour is dusty at a point (afternoon wind and the dust factor of the point). */
export function dustChance(hour: number, dustFactor: number): number {
  return Math.min(DUST_CHANCE.max, (hour >= 13 && hour < 18 ? DUST_CHANCE.afternoon : DUST_CHANCE.other) * dustFactor)
}

/** Light of a local hour (with a fraction): night 20 to 07 h, dusk from 18 h (low sun), day otherwise. */
export function lightAt(hour: number): 'day' | 'dusk' | 'night' {
  if (isNight(Math.floor(hour))) return 'night'
  return hour >= BACKLIGHT_FROM_HOUR ? 'dusk' : 'day'
}

/** Solar power of the panels at a local hour, before haze: `sin(π (h − 7) / 13.5)` of the nominal peak. */
export function solarPowerW(hour: number, solarFactor: number): number {
  return hour > 7 && hour < 20.5 ? Math.max(0, Math.sin((Math.PI * (hour - 7)) / 13.5)) * TELEMETRY.solarPeakW * solarFactor : 0
}
