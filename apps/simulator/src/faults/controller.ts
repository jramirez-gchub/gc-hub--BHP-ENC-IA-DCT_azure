/**
 * Fault controller: validates parameters, starts and stops faults, ends them by themselves at their duration.
 * The clock is injected (`env.now`) and `tick()` checks the durations: tests drive both. In the process, a timer
 * calls `tick()` twice a second.
 */
import { z } from 'zod'
import { CATALOG, CATALOG_BY_ID } from './catalog.ts'
import type { LinkState } from './link.ts'
import { FaultError } from './types.ts'
import type { ActiveFault, FaultDefinition, FaultEnv, FaultHistoryEntry, FaultId, FaultInfo, ParamSpec, Params } from './types.ts'

const CAMERA_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_HISTORY = 30

/** Strict schema of the parameters of a fault, built from its specs. `durationSec` is common. */
export function paramsSchema(def: FaultDefinition): z.ZodType<Params> {
  const shape: Record<string, z.ZodType> = {}
  for (const spec of def.params) shape[spec.name] = specSchema(spec)
  const { max } = def.duration
  shape.durationSec = def.duration.default === null ? z.number().int().min(1).max(max).optional() : z.number().int().min(1).max(max).default(def.duration.default)
  return z.strictObject(shape) as unknown as z.ZodType<Params>
}

function specSchema(spec: ParamSpec): z.ZodType {
  switch (spec.type) {
    case 'int': return z.number().int().min(spec.min).max(spec.max).default(spec.default)
    case 'camera': return z.string().regex(CAMERA_ID)
    case 'select': return z.enum(spec.options.map(o => o.value) as [string, ...string[]]).default(spec.default)
  }
}

interface Instance {
  key: string
  def: FaultDefinition
  params: Params
  startedAtMs: number
  endsAtMs: number | null
  ending: boolean
}

export interface EdgeState {
  enabled: boolean
  running: boolean
  bootId: string | null
  identity: string
  restarts: number
  mqttLatencyMs: number | null
  queued: number
  clockOffsetSec: number
  /** Edge update: versions that run, active slot, phase and sequence of the current or last release. `null` without edge. */
  release: { activeSoftware: string, activeModel: string, slot: 'a' | 'b' | null, phase: string | null, sequence: number | null } | null
}

export interface FaultSnapshot {
  catalog: FaultInfo[]
  active: ActiveFault[]
  history: FaultHistoryEntry[]
}

export class FaultController {
  readonly #env: FaultEnv
  readonly #defs: ReadonlyMap<FaultId, FaultDefinition>
  readonly #active = new Map<string, Instance>()
  readonly #history: FaultHistoryEntry[] = []
  readonly #listeners = new Set<() => void>()
  #timer: ReturnType<typeof setInterval> | null = null

  constructor(env: FaultEnv, definitions: readonly FaultDefinition[] = CATALOG) {
    this.#env = env
    this.#defs = definitions === CATALOG ? CATALOG_BY_ID : new Map(definitions.map(def => [def.id, def]))
  }

  /** Checks durations twice a second. */
  startTimer(periodMs = 500): void {
    if (this.#timer !== null) return
    this.#timer = setInterval(() => { void this.tick() }, periodMs)
    this.#timer.unref()
  }

  dispose(): void {
    if (this.#timer !== null) clearInterval(this.#timer)
    this.#timer = null
  }

  /** Called after every start, stop or expiry. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  definition(id: string): FaultDefinition | undefined {
    return this.#defs.get(id as FaultId)
  }

  catalog(): FaultInfo[] {
    return [...this.#defs.values()].map(def => {
      const reason = def.unavailable?.(this.#env) ?? null
      return {
        id: def.id,
        group: def.group,
        label: def.label,
        description: def.description,
        expect: def.expect,
        params: def.params,
        duration: def.duration,
        instant: def.instant === true,
        available: reason === null,
        unavailableReason: reason,
      }
    })
  }

  active(): ActiveFault[] {
    const now = this.#env.now()
    return [...this.#active.values()].map(instance => ({
      key: instance.key,
      id: instance.def.id,
      label: instance.def.label,
      group: instance.def.group,
      params: instance.params,
      startedAt: new Date(instance.startedAtMs).toISOString(),
      endsAt: instance.endsAtMs === null ? null : new Date(instance.endsAtMs).toISOString(),
      remainingSec: instance.endsAtMs === null ? null : Math.max(0, Math.ceil((instance.endsAtMs - now) / 1000)),
      detail: instance.def.detail?.(instance.params, this.#env) ?? null,
    }))
  }

  /** State of the link (Toxiproxy proxies and toxics). */
  async linkState(): Promise<LinkState> {
    return this.#env.link === undefined ? { configured: false, reachable: false, proxies: [] } : this.#env.link.state()
  }

  /** State of the simulated edge for the console. */
  edgeState(): EdgeState {
    const edge = this.#env.edge
    if (edge === undefined) return { enabled: false, running: false, bootId: null, identity: 'point', restarts: 0, mqttLatencyMs: null, queued: 0, clockOffsetSec: 0, release: null }
    return {
      enabled: true,
      running: edge.running,
      bootId: edge.bootId(),
      identity: edge.identity,
      restarts: edge.restarts,
      mqttLatencyMs: edge.linkLatencyMs(),
      queued: edge.outboxLength(),
      clockOffsetSec: Math.round(edge.chaos.clockOffsetMs / 1000),
      release: edge.release(),
    }
  }

  history(): FaultHistoryEntry[] {
    return [...this.#history]
  }

  snapshot(): FaultSnapshot {
    return { catalog: this.catalog(), active: this.active(), history: this.history() }
  }

  /** Validates the parameters of a fault without starting it. Throws `FaultError`. */
  validate(id: string, raw: unknown): { def: FaultDefinition, params: Params } {
    const def = this.#defs.get(id as FaultId)
    if (def === undefined) throw new FaultError('not_found', 'fault not found')
    const parsed = paramsSchema(def).safeParse(raw)
    if (!parsed.success) throw new FaultError('invalid_argument', 'invalid fault parameters')
    return { def, params: parsed.data }
  }

  async start(id: string, raw: unknown = {}): Promise<ActiveFault | null> {
    const { def, params } = this.validate(id, raw)
    const reason = def.unavailable?.(this.#env) ?? null
    if (reason !== null) throw new FaultError('unavailable', reason)
    const key = def.key?.(params) ?? def.id
    if (this.#active.has(key)) throw new FaultError('conflict', 'the fault is already active')
    for (const other of def.conflicts ?? []) {
      if ([...this.#active.values()].some(i => i.def.id === other)) throw new FaultError('conflict', `the fault conflicts with ${other}`)
    }
    const startedAtMs = this.#env.now()
    const seconds = typeof params.durationSec === 'number' ? params.durationSec : null
    const instance: Instance = { key, def, params, startedAtMs, endsAtMs: seconds === null ? null : startedAtMs + seconds * 1000, ending: false }
    let detail: string | void
    try {
      // Reserve the key first so that a second start during the await sees the fault as active.
      if (def.instant !== true) this.#active.set(key, instance)
      detail = await def.start(params, this.#env)
    }
    catch (error) {
      this.#active.delete(key)
      this.#note(def.id, 'failed', null)
      // Best effort: undo what a half-started fault did.
      await def.stop(params, this.#env).catch(() => undefined)
      this.#env.log.warn('fault failed to start', { fault: def.id, error: error instanceof Error ? error.message : 'unknown' })
      if (error instanceof FaultError) throw error
      throw new FaultError('unavailable', 'the fault could not start')
    }
    this.#note(def.id, 'started', detail ?? null)
    this.#env.log.info('fault started', { fault: def.id, key })
    this.#emit()
    if (def.instant === true) return null
    return this.active().find(a => a.key === key) ?? null
  }

  /** Stops one fault. For a camera fault, `raw.cameraId` picks the camera when several are active. */
  async stop(id: string, raw: unknown = {}): Promise<void> {
    const def = this.#defs.get(id as FaultId)
    if (def === undefined) throw new FaultError('not_found', 'fault not found')
    const parsed = z.strictObject({ cameraId: z.string().regex(CAMERA_ID).optional() }).safeParse(raw)
    if (!parsed.success) throw new FaultError('invalid_argument', 'invalid parameters')
    const matches = [...this.#active.values()].filter(i => i.def.id === id && (parsed.data.cameraId === undefined || i.params.cameraId === parsed.data.cameraId))
    if (matches.length === 0) throw new FaultError('not_found', 'the fault is not active')
    if (matches.length > 1) throw new FaultError('conflict', 'several instances are active: name the camera')
    await this.#end(matches[0] as Instance, 'stopped')
  }

  /** Stops every active fault. Returns how many it stopped. */
  async stopAll(): Promise<number> {
    const all = [...this.#active.values()]
    for (const instance of all) await this.#end(instance, 'stopped')
    return all.length
  }

  /** Ends the faults whose time is over or that are done. */
  async tick(): Promise<void> {
    const now = this.#env.now()
    for (const instance of [...this.#active.values()]) {
      const over = instance.endsAtMs !== null && now >= instance.endsAtMs
      if (over || instance.def.done?.(instance.params, this.#env) === true) await this.#end(instance, 'expired')
    }
  }

  async #end(instance: Instance, event: 'stopped' | 'expired'): Promise<void> {
    if (instance.ending || !this.#active.has(instance.key)) return
    instance.ending = true
    this.#active.delete(instance.key)
    try {
      await instance.def.stop(instance.params, this.#env)
      this.#note(instance.def.id, event, null)
    }
    catch (error) {
      this.#note(instance.def.id, 'failed', 'stop')
      // The link may stay cut or slowed: fall back to a full cleanup when no other link fault is active.
      if (instance.def.group === 'link' && ![...this.#active.values()].some(i => i.def.group === 'link')) {
        await this.#env.link?.resetAll().catch(() => undefined)
      }
      this.#env.log.warn('fault failed to stop', { fault: instance.def.id, error: error instanceof Error ? error.message : 'unknown' })
    }
    this.#env.log.info('fault ended', { fault: instance.def.id, reason: event })
    this.#emit()
  }

  #note(id: FaultId, event: FaultHistoryEntry['event'], detail: string | null): void {
    this.#history.unshift({ id, at: new Date(this.#env.now()).toISOString(), event, detail })
    if (this.#history.length > MAX_HISTORY) this.#history.length = MAX_HISTORY
  }

  #emit(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      }
      catch {
        // A listener never breaks the controller.
      }
    }
  }
}
