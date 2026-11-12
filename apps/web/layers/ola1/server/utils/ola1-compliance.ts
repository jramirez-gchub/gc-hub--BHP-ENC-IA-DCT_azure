// P6 · Analítica de cumplimiento (mock mode). Aggregates of dataset/observation-buckets.json and
// dataset/findings.json. Same rules as scripts/ola1-fixtures/generate.mjs -> analytics(days),
// plus the filters of the request. A breakdown ignores the filter of its own dimension,
// so the user can change that filter from the table.
import type { Condition, KpiTile, Shift } from '../../shared/ola1'
import { CONDITION_LABELS, CONDITIONS } from '../../shared/ola1'
import type { ComplianceQuery, ComplianceResponse, HeatRow } from '../../shared/ola1-compliance'
import { COMPLIANCE_REFERENCE, HEAT_BINS, MIN_OBSERVATIONS } from '../../shared/ola1-compliance'
import type { DatasetBucket, DatasetFinding, PointScope } from '../../shared/ola1-compute'
import { DAY, inScope, localDayStart, localHour, localParts, pct, round1, statusAgainst } from '../../shared/ola1-compute'
import type { Ola1Dataset } from './ola1-mock'
import { currentFinding, envelope } from './ola1-mock'

const es = (value: number | null) => (value === null ? '—' : String(value).replace('.', ','))
const two = (n: number) => String(n).padStart(2, '0')
function localDate(ms: number): string {
  const p = localParts(ms)
  return `${p.year}-${two(p.month)}-${two(p.day)}`
}
const dayLabel = new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'short' })

/** Period in whole local days: "7d" is today and the 6 days before. */
export function complianceWindow(q: Pick<ComplianceQuery, 'period' | 'from' | 'to'>, now: number): { from: number, to: number, days: number, period: string, label: string } {
  const period = q.period ?? '7d'
  if (period === 'custom') {
    const from = Date.parse(q.from ?? '')
    const to = Math.min(Date.parse(q.to ?? ''), now)
    return { from, to, days: Math.max(1, Math.ceil((to - from) / DAY)), period, label: `${dayLabel.format(from)} – ${dayLabel.format(to)}` }
  }
  const days = period === 'today' ? 1 : period === '7d' ? 7 : 30
  const from = localDayStart(now) - (days - 1) * DAY
  return { from, to: now, days, period, label: days === 1 ? `Hoy · ${dayLabel.format(now)}` : `${dayLabel.format(from)} – ${dayLabel.format(now)}` }
}

/** Which PPE element counts. With one PPE type in the filter, only that element counts. */
type EppMode = 'both' | 'no_helmet' | 'no_vest'
function eppMode(q: ComplianceQuery): EppMode {
  const epp = (q.typeIds ?? []).filter(t => t === 'no_helmet' || t === 'no_vest')
  return epp.length === 1 ? (epp[0] as EppMode) : 'both'
}

function tally(buckets: readonly DatasetBucket[], mode: EppMode) {
  let observations = 0
  let compliant = 0
  for (const b of buckets) {
    observations += b.observations
    compliant += mode === 'both' ? b.compliant : b.observations - (mode === 'no_helmet' ? b.noHelmet : b.noVest)
  }
  return { observations, compliant, nonCompliance: observations - compliant, rate: pct(compliant, observations) }
}

type Skip = 'zone' | 'condition' | 'type'

/** Time of a bucket and its local hour. Computed once per bucket: the time zone conversion is slow. */
const bucketTime = new WeakMap<DatasetBucket, { at: number, hour: number }>()
function timeOf(bucket: DatasetBucket): { at: number, hour: number } {
  let time = bucketTime.get(bucket)
  if (!time) {
    const at = Date.parse(bucket.hourStart)
    time = { at, hour: localHour(at) }
    bucketTime.set(bucket, time)
  }
  return time
}

export function compliance(ds: Ola1Dataset, q: ComplianceQuery, scope: PointScope): ComplianceResponse {
  const w = complianceWindow(q, ds.now)
  const mode = eppMode(q)
  // Compliance exists only in zones where the helmet rule is active.
  const eppZones = ds.zones.filter(z => z.activeEventTypeIds.includes('no_helmet') && inScope(scope, z.pointId) && (!q.pointIds?.length || q.pointIds.includes(z.pointId)))
  const eppZoneIds = new Set(eppZones.map(z => z.id))

  const common = (item: { pointId: string, zoneId: string, shift: Shift, condition: Condition }, skip?: Skip) =>
    inScope(scope, item.pointId)
    && (q.shift === 'all' || item.shift === q.shift)
    && (!q.pointIds?.length || q.pointIds.includes(item.pointId))
    && (skip === 'zone' || !q.zoneIds?.length || q.zoneIds.includes(item.zoneId))
    && (skip === 'condition' || !q.condition || item.condition === q.condition)
  const bucketsIn = (from: number, to: number, skip?: Skip) => ds.buckets.filter((b) => {
    const { at } = timeOf(b)
    return at >= from && at < to && eppZoneIds.has(b.zoneId) && common(b, skip)
  })
  const published = ds.findings.map(currentFinding).filter(f => f.publishedAt !== null)
  const findingsIn = (skip?: Skip): DatasetFinding[] => published.filter((f) => {
    const at = Date.parse(f.capturedAt)
    return at >= w.from && at < w.to && common(f, skip) && (skip === 'type' || !q.typeIds?.length || q.typeIds.includes(f.typeId))
  })

  const bs = bucketsIn(w.from, w.to)
  const prev = bucketsIn(w.from - w.days * DAY, w.from)
  const fs = findingsIn()
  const c = tally(bs, mode)
  const cp = tally(prev, mode)
  const eppFindings = findingsIn('type').filter(f => (mode === 'both' ? f.typeId === 'no_helmet' || f.typeId === 'no_vest' : f.typeId === mode))
  const reviewed = eppFindings.filter(f => f.review.status !== 'pending')
  const dismissed = reviewed.filter(f => f.review.status === 'dismissed')
  const day = tally(bs.filter(b => b.shift === 'day'), mode)
  const night = tally(bs.filter(b => b.shift === 'night'), mode)

  // One pass over the buckets: groups by zone and hour, and by day and shift.
  const byZoneHour = new Map<string, DatasetBucket[]>()
  const dayCount = Math.max(1, Math.ceil((w.to - w.from) / DAY))
  const byDay: { all: DatasetBucket[], day: DatasetBucket[], night: DatasetBucket[] }[] = Array.from({ length: dayCount }, () => ({ all: [], day: [], night: [] }))
  for (const b of bs) {
    const { at, hour } = timeOf(b)
    const cellKey = `${b.zoneId}|${hour}`
    const cell = byZoneHour.get(cellKey)
    if (cell) cell.push(b)
    else byZoneHour.set(cellKey, [b])
    const slot = byDay[Math.floor((at - w.from) / DAY)]
    if (slot) {
      slot.all.push(b)
      slot[b.shift].push(b)
    }
  }

  const rowZones = eppZones.filter(z => !q.zoneIds?.length || q.zoneIds.includes(z.id))
  const heat: HeatRow[] = rowZones.map(z => ({
    pointId: z.pointId,
    zoneId: z.id,
    label: `${z.pointId} · ${z.name}`,
    hours: Array.from({ length: 24 }, (_, hour) => {
      const cc = tally(byZoneHour.get(`${z.id}|${hour}`) ?? [], mode)
      return { hour, observations: cc.observations, nonComplianceRate: cc.rate === null ? null : round1(100 - cc.rate), lowSample: cc.observations < MIN_OBSERVATIONS }
    }),
  }))

  const daily: ComplianceResponse['daily'] = []
  const dailyAll: (number | null)[] = []
  byDay.forEach((slot, i) => {
    daily.push({ date: localDate(w.from + i * DAY), dayRate: tally(slot.day, mode).rate, nightRate: tally(slot.night, mode).rate, observations: tally(slot.all, mode).observations })
    dailyAll.push(tally(slot.all, mode).rate)
  })

  const typeFindings = findingsIn('type')
  const byType = [...ds.eventTypes.values()]
    .map(e => ({ typeId: e.id, label: e.label, severity: e.severity, count: typeFindings.filter(f => f.typeId === e.id).length }))
    .sort((a, b) => b.count - a.count)

  const conditionFindings = findingsIn('condition')
  const byCondition = CONDITIONS.map((condition) => {
    const ff = conditionFindings.filter(f => f.condition === condition)
    const rv = ff.filter(f => f.review.status !== 'pending')
    return { condition, label: CONDITION_LABELS[condition], findings: ff.length, dismissedRate: pct(rv.filter(f => f.review.status === 'dismissed').length, rv.length) }
  })

  const zoneBuckets = bucketsIn(w.from, w.to, 'zone')
  const zoneFindings = findingsIn('zone')
  const byZone = eppZones.map((z) => {
    const zb = zoneBuckets.filter(b => b.zoneId === z.id)
    const cc = tally(zb, mode)
    const trend: (number | null)[] = []
    for (let d = Math.max(w.from, ds.now - 7 * DAY); d < w.to; d += DAY) {
      const start = localDayStart(d)
      trend.push(tally(zb.filter((b) => {
        const { at } = timeOf(b)
        return at >= start && at < start + DAY
      }), mode).rate)
    }
    return {
      zoneId: z.id,
      zoneName: z.name,
      pointId: z.pointId,
      complianceRate: cc.rate,
      trend,
      observations: cc.observations,
      nonCompliance: cc.nonCompliance,
      restrictedEntriesAtPoint: zoneFindings.filter(f => f.pointId === z.pointId && f.typeId === 'restricted_zone_entry').length,
    }
  }).sort((a, b) => (a.complianceRate ?? 101) - (b.complianceRate ?? 101))

  const delta = c.rate !== null && cp.rate !== null ? round1(c.rate - cp.rate) : null
  const gap = day.rate !== null && night.rate !== null ? round1(day.rate - night.rate) : null
  const kpis: KpiTile[] = [
    { id: 'IND-03', label: 'Cumplimiento EPP', value: c.rate, unit: 'percent', ...(delta === null ? {} : { deltaPts: delta }), secondary: delta === null ? 'sin período anterior para comparar' : `${delta >= 0 ? '▲' : '▼'} ${es(Math.abs(delta))} pts vs período anterior`, trend: dailyAll, status: statusAgainst(c.rate, COMPLIANCE_REFERENCE, 90), target: COMPLIANCE_REFERENCE, targetLabel: `ref. ${COMPLIANCE_REFERENCE} % (BHP define)` },
    { id: 'IND-09', label: 'Observaciones', value: c.observations, unit: 'count', secondary: 'personas detectadas, sin identificar' },
    { id: 'IND-04', label: 'Incumplimientos EPP', value: eppFindings.length, unit: 'count', secondary: `${es(pct(reviewed.length, eppFindings.length))} % revisados · ${es(pct(dismissed.length, reviewed.length))} % descartados`, status: eppFindings.length ? 'critical' : 'neutral' },
    { id: 'IND-08', label: 'Día vs noche', value: day.rate, value2: night.rate, unit: 'percent', secondary: gap === null ? 'sin datos de los dos turnos' : gap >= 0 ? `la noche baja ${es(gap)} pts` : `la noche sube ${es(-gap)} pts` },
    { id: 'IND-05', label: 'Ingresos a zona restringida', value: fs.filter(f => f.typeId === 'restricted_zone_entry').length, unit: 'count' },
    { id: 'IND-06', label: 'Persona-equipo móvil', value: fs.filter(f => f.typeId === 'person_vehicle_proximity').length, unit: 'count', secondary: 'a menos de 12 m', tbdId: 'TBD-03' },
  ]

  return {
    ...envelope(ds),
    filters: { period: w.period, shift: q.shift, pointIds: q.pointIds ?? 'all', zoneIds: q.zoneIds ?? 'all', typeIds: q.typeIds ?? 'all', condition: q.condition ?? 'all' },
    period: { from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString(), label: w.label },
    kpis,
    heatmap: { metric: 'nonComplianceRate', unit: 'percent', bins: [...HEAT_BINS], minObservations: MIN_OBSERVATIONS, rows: heat },
    daily,
    reference: { compliance: COMPLIANCE_REFERENCE, label: `ref. ${COMPLIANCE_REFERENCE} % (BHP define)` },
    byType,
    byCondition,
    byZone,
    privacy: { aggregation: 'zone_shift_hour', personLevelData: false },
  }
}
