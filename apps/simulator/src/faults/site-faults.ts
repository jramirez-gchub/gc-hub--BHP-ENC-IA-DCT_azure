/**
 * Faults of one point of the site (Fase 10). Camera, edge and identity faults act on the world and the edge of the
 * point. Link faults act on the one link of the site (Toxiproxy): a single controller owns them for every point, so
 * a link fault started from any point is the same fault and every point shows it.
 */
import type { EdgeState, FaultController, FaultSnapshot } from './controller.ts'
import type { LinkState } from './link.ts'
import { FaultError } from './types.ts'
import type { ActiveFault, FaultDefinition, Params } from './types.ts'

/** What the routes and the script runner use. `FaultController` and `PointFaults` both have it. */
export interface FaultsApi {
  snapshot(): FaultSnapshot
  linkState(): Promise<LinkState>
  edgeState(): EdgeState
  validate(id: string, raw: unknown): { def: FaultDefinition, params: Params }
  start(id: string, raw?: unknown): Promise<ActiveFault | null>
  stop(id: string, raw?: unknown): Promise<void>
  stopAll(): Promise<number>
}

const MAX_HISTORY = 30

export class PointFaults implements FaultsApi {
  readonly #point: FaultController
  readonly #link: FaultController | null

  /** `point` has the faults of the point (no link group); `link` has only the link group, shared by every point. */
  constructor(point: FaultController, link: FaultController | null) {
    this.#point = point
    this.#link = link
  }

  get point(): FaultController { return this.#point }

  #owner(id: string): FaultController {
    if (this.#point.definition(id) !== undefined) return this.#point
    if (this.#link?.definition(id) !== undefined) return this.#link
    throw new FaultError('not_found', 'fault not found')
  }

  snapshot(): FaultSnapshot {
    const own = this.#point.snapshot()
    const link = this.#link?.snapshot()
    if (link === undefined) return own
    return {
      catalog: [...own.catalog, ...link.catalog],
      active: [...own.active, ...link.active],
      history: [...own.history, ...link.history].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_HISTORY),
    }
  }

  linkState(): Promise<LinkState> {
    return (this.#link ?? this.#point).linkState()
  }

  edgeState(): EdgeState {
    return this.#point.edgeState()
  }

  validate(id: string, raw: unknown): { def: FaultDefinition, params: Params } {
    return this.#owner(id).validate(id, raw)
  }

  start(id: string, raw: unknown = {}): Promise<ActiveFault | null> {
    return this.#owner(id).start(id, raw)
  }

  stop(id: string, raw: unknown = {}): Promise<void> {
    return this.#owner(id).stop(id, raw)
  }

  /** Stops the faults of the point and the link faults (the link is shared: they end for every point). */
  async stopAll(): Promise<number> {
    return (await this.#point.stopAll()) + (await this.#link?.stopAll() ?? 0)
  }
}
