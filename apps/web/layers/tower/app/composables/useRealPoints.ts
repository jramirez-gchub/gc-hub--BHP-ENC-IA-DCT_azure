import type { Envelope } from '../../shared/tower'

/**
 * Real and simulated points (the server decides: `Envelope.realPointIds`). A simulated item is dimmed only when a real
 * point exists next to it. Without a real point everything is simulated and nothing is dimmed.
 */
export function useRealPoints(envelope: Ref<Envelope | null | undefined>) {
  const realIds = computed(() => new Set(envelope.value?.realPointIds ?? []))
  const hasReal = computed(() => realIds.value.size > 0)
  const isReal = (pointId: string | null | undefined) => !!pointId && realIds.value.has(pointId)
  /** True for a simulated item that appears together with real data. */
  const isDimmed = (pointId: string | null | undefined) => hasReal.value && !isReal(pointId)
  return { realIds, hasReal, isReal, isDimmed }
}
