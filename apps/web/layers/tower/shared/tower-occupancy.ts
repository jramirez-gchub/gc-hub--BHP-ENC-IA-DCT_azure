// Scale of the occupancy map (ADR 0034). The cells are counts of people per grid cell: one dense cell of a corridor
// would hide the rest on a linear scale, so the intensity follows the square root of the count. Pure: tested without a DOM.
import type { OccupancyResponse } from './tower'

/** Smallest opacity of a cell with people: a visible tint, not a ghost. */
export const OCCUPANCY_MIN_ALPHA = 0.12
/** Largest opacity: the photo still shows under the hottest cell. */
export const OCCUPANCY_MAX_ALPHA = 0.8

export interface OccupancyScale {
  /** Highest count of any cell. 0 when nobody was seen. */
  max: number
  /** Sum of the counts. */
  total: number
  /** Opacity of each cell, 0 for an empty one. Same order as `cells`. */
  alpha: number[]
}

export function occupancyScale(cells: readonly number[]): OccupancyScale {
  let max = 0
  let total = 0
  for (const c of cells) {
    if (c > max) max = c
    total += c
  }
  const alpha = cells.map((c) => {
    if (c <= 0 || max <= 0) return 0
    return OCCUPANCY_MIN_ALPHA + (OCCUPANCY_MAX_ALPHA - OCCUPANCY_MIN_ALPHA) * Math.sqrt(c / max)
  })
  return { max, total, alpha }
}

/** True when there is a grid with at least one person in it. A response without a grid, or all zeros, shows "sin datos". */
export function hasOccupancy(o: Pick<OccupancyResponse, 'cols' | 'rows' | 'cells'> | null | undefined): boolean {
  return !!o && o.cols > 0 && o.rows > 0 && o.cells.length === o.cols * o.rows && o.cells.some(c => c > 0)
}
