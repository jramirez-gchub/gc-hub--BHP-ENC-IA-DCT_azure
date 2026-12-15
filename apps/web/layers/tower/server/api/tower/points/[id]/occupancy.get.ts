import { requirePermission } from '~~/server/utils/authz'
import type { OccupancyResponse } from '../../../../../shared/tower'
import { occupancyQuerySchema, pointIdParamsSchema } from '../../../../../shared/tower'
import { envelope, pointInScope } from '../../../../utils/tower-data'

/**
 * Anonymous occupancy of a point (ADR 0034): the grids of counts per cell of the last `hours` hours, summed. A cell holds
 * how many times a person stood there; no id and no path of anybody is in it. Without data (a simulator, an older edge)
 * the grid is empty (`cols` and `rows` 0): the card of the point shows "sin datos".
 */
export default defineEventHandler(async (event): Promise<OccupancyResponse> => {
  const auth = requirePermission(event, 'tower:read')
  const { id } = await getValidatedRouterParams(event, pointIdParamsSchema.parse)
  const { hours } = await getValidatedQuery(event, occupancyQuerySchema.parse)
  const { ds } = await pointInScope(id, auth, event)
  const from = ds.now - hours * 3_600_000
  const sum = ds.occupancyOf(id, from, ds.now)
  return {
    ...envelope(ds),
    pointId: id,
    cameraId: sum?.cameraId ?? null,
    hours,
    from: new Date(from).toISOString(),
    to: new Date(ds.now).toISOString(),
    cols: sum?.cols ?? 0,
    rows: sum?.rows ?? 0,
    frame: sum?.frame ?? null,
    cells: sum?.cells ?? [],
    periods: sum?.periods ?? 0,
  }
})
