// P7 · KPI del servicio (mock mode). Monthly files of fixtures/ola1/api/kpis.YYYY-MM.json.
import type { PointScope } from '../../shared/ola1-compute'
import { DAY, inScope, localDayStart } from '../../shared/ola1-compute'
import type { KpisBase, KpisResponse } from '../../shared/ola1-kpis'
import { KPI_FORMULAS } from '../../shared/ola1-kpis'
import type { Ola1Dataset } from './ola1-mock'
import { envelope } from './ola1-mock'

/** Local start of a month "YYYY-MM" and of the next month, in UTC ms. */
export function monthRange(month: string): { from: number, to: number } {
  const [year, m] = month.split('-').map(Number) as [number, number]
  const start = (y: number, mm: number) => localDayStart(Date.UTC(y, mm - 1, 1, 12))
  return { from: start(year, m), to: m === 12 ? start(year + 1, 1) : start(year, m + 1) }
}

/** Monthly KPI. The per-point values show only the points inside the user scope. */
export function kpis(ds: Ola1Dataset, base: KpisBase, scope: PointScope): KpisResponse {
  const range = monthRange(base.month)
  const end = base.status === 'closed' ? range.to : Math.min(range.to, ds.now)
  return {
    ...envelope(ds),
    ...base,
    months: [...ds.api.kpis.keys()].sort().reverse(),
    // Custom periods of the other screens have a limit of 60 days: a month always fits.
    period: { from: new Date(range.from).toISOString(), to: new Date(Math.max(range.from + DAY, end)).toISOString() },
    performance: base.performance.map(k => ({
      ...k,
      ...(k.byPoint ? { byPoint: k.byPoint.filter(p => inScope(scope, p.pointId)) } : {}),
      ...(k.detail ? { detail: k.detail.filter(id => inScope(scope, id)) } : {}),
    })),
    availability: { ...base.availability, byPoint: base.availability.byPoint.filter(p => inScope(scope, p.pointId)) },
    formulas: KPI_FORMULAS,
  }
}
