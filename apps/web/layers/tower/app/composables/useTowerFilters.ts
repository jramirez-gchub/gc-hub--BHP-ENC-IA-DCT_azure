import type { LocationQueryValue } from 'vue-router'
import type { Period } from '../../shared/tower'
import { PERIODS } from '../../shared/tower'

const first = (value: LocationQueryValue | LocationQueryValue[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? undefined

/**
 * Global filters of the control tower screens (period, shift, points). They live in the URL query,
 * so a link or a reload keeps the same view (03_pantallas.md, controles globales).
 */
export function useTowerFilters(defaultPeriod: Period) {
  const route = useRoute()
  const router = useRouter()

  const period = computed<Period>(() => {
    const value = first(route.query.period)
    return (PERIODS as readonly string[]).includes(value ?? '') ? (value as Period) : defaultPeriod
  })
  const from = computed(() => first(route.query.from))
  const to = computed(() => first(route.query.to))
  const shift = computed<'all' | 'day' | 'night'>(() => {
    const value = first(route.query.shift)
    return value === 'day' || value === 'night' ? value : 'all'
  })
  const pointIds = computed<string[]>(() => (first(route.query.pointIds) ?? '').split(',').filter(id => /^P-\d{2}$/.test(id)))

  function update(patch: Record<string, string | undefined>) {
    const query: Record<string, string> = {}
    for (const [key, value] of Object.entries({ ...route.query, ...patch })) {
      const v = Array.isArray(value) ? value[0] : value
      if (typeof v === 'string' && v !== '') query[key] = v
    }
    void router.replace({ query })
  }

  const setPeriod = (value: Period, range?: { from: string, to: string }) =>
    update({ period: value === defaultPeriod ? undefined : value, from: range?.from, to: range?.to })
  const setShift = (value: 'all' | 'day' | 'night') => update({ shift: value === 'all' ? undefined : value })
  const setPoints = (ids: string[]) => update({ pointIds: ids.length ? ids.join(',') : undefined })

  /** Query for the API: only the common filters, without UI-only keys. */
  const apiQuery = computed(() => ({
    period: period.value,
    from: period.value === 'custom' ? from.value : undefined,
    to: period.value === 'custom' ? to.value : undefined,
    shift: shift.value === 'all' ? undefined : shift.value,
    pointIds: pointIds.value.length ? pointIds.value.join(',') : undefined,
  }))

  return { period, from, to, shift, pointIds, apiQuery, setPeriod, setShift, setPoints, update }
}
