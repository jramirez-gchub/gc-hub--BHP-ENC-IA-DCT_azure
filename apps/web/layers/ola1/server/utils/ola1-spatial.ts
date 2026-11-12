// P3 · Vista espacial (mock mode). Plan, zones, coverage, equipment and heat map come from
// fixtures/ola1/api/spatial.P-0N.json. Events come from the findings, with the filters of the request.
import { filterFindings, resolveWindow } from '../../shared/ola1-compute'
import type { PointScope } from '../../shared/ola1-compute'
import type { SpatialBase, SpatialQuery, SpatialResponse } from '../../shared/ola1-spatial'
import type { Ola1Dataset } from './ola1-mock'
import { publishedZones } from './ola1-config'
import { currentFinding, envelope } from './ola1-mock'

export function spatial(ds: Ola1Dataset, base: SpatialBase, q: SpatialQuery, scope: PointScope): SpatialResponse {
  const w = resolveWindow(q, ds.now, 'current_shift')
  const findings = filterFindings(ds.findings.map(currentFinding), w, { shift: q.shift, pointIds: [base.pointId], zoneIds: q.zoneIds }, scope)
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
  return {
    ...envelope(ds),
    pointId: base.pointId,
    pointName: ds.points.find(p => p.id === base.pointId)?.name ?? null,
    filters: { period: w.period, shift: q.shift, zoneIds: q.zoneIds ?? 'all' },
    period: { from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString(), label: w.label },
    plan: base.plan,
    point: base.point,
    // Published zones of P9. A draft is not visible here until it is published.
    zones: publishedZones(ds, base.pointId).map(z => ({ id: z.id, name: z.name, kind: z.kind, polygon: z.polygon })),
    coverage: base.coverage,
    equipment: base.equipment,
    events: findings.map(f => ({
      id: f.id,
      code: f.code,
      typeId: f.typeId,
      typeLabel: ds.eventTypes.get(f.typeId)?.label ?? f.typeId,
      severity: f.severity,
      capturedAt: f.capturedAt,
      x: f.location.x,
      y: f.location.y,
      reviewStatus: f.review.status,
      zoneId: f.zoneId,
      zoneName: ds.zonesById.get(f.zoneId)?.name ?? f.zoneId,
      cameraId: f.cameraId,
    })),
    heatmap: base.heatmap,
  }
}
