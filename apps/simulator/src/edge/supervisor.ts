/**
 * Owns the running edge agent so that faults can stop it, start it again and change its identity.
 * `EdgeChaos` and the delivery records live here, so they survive a restart. Each start builds a new agent
 * with a new boot id; the outbox, the evidence jobs, the configuration and the release state persist on disk.
 * The update component asks for a restart after it installs or rolls back a release (`restartForRelease`).
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DeliveryTracker } from '../faults/reconciliation.ts'
import type { SimContext } from '../runtime/context.ts'
import { MODEL_VERSION, SOFTWARE_VERSION } from './agent.ts'
import type { EdgeAgent } from './agent.ts'
import { EdgeChaos } from './chaos.ts'
import { startEdge } from './index.ts'
import type { EdgeHandle, StartEdgeDeps } from './index.ts'
import { toContractCameraId } from './mapping.ts'
import { readUpdaterState, releaseViewOf } from './updater.ts'
import type { ReleaseView } from './updater.ts'

export const IDENTITIES = ['expired', 'wrong-point', 'unknown-ca'] as const
export type IdentityName = (typeof IDENTITIES)[number]

export interface EdgeControl {
  readonly chaos: EdgeChaos
  readonly running: boolean
  readonly identity: IdentityName | 'point'
  readonly restarts: number
  bootId(): string | null
  /** MQTT round trip in ms, or `null`. */
  linkLatencyMs(): number | null
  outboxLength(): number
  outboxDropped(): number
  stop(options: { crash: boolean }): Promise<void>
  start(): Promise<void>
  /** Restarts the edge with a test identity, or with the point identity (`null`). */
  useIdentity(name: IdentityName | null): Promise<void>
  identityAvailable(name: IdentityName): boolean
  publishRaw(payload: string): Promise<'sent' | 'refused' | 'edge_down'>
  reportStreamHealth(simCameraId: string, reason: 'low_fps' | null): void
  /**
   * Edge update: restarts the running edge so that the release of the active slot runs (clean stop, then a start with
   * resume, like `useIdentity`). Does nothing when the edge is stopped or closed.
   */
  restartForRelease(): Promise<void>
  /** Active release, slot and phase of the edge update. */
  release(): ReleaseView
}

export interface SupervisorOptions {
  ctx: SimContext
  delivery: DeliveryTracker
  chaos?: EdgeChaos
  /** Folder with the test identities (`<name>/{ca.crt,client.crt,client.key}`). Default `/pki/test`. */
  testIdentityDir?: string
  /** Replaces `startEdge` (tests). */
  start?: (ctx: SimContext, deps: StartEdgeDeps) => EdgeHandle
  /** A stop that takes longer is left behind (a graceful MQTT end waits for acknowledgements that may never come). Default 10 s. */
  closeTimeoutMs?: number
  deps?: StartEdgeDeps
}

export class EdgeSupervisor implements EdgeControl {
  readonly chaos: EdgeChaos
  readonly #o: SupervisorOptions
  #handle: EdgeHandle | null = null
  #identity: IdentityName | 'point' = 'point'
  #restarts = 0
  #busy: Promise<void> = Promise.resolve()
  #closed = false

  constructor(options: SupervisorOptions) {
    this.#o = options
    this.chaos = options.chaos ?? new EdgeChaos()
  }

  get running(): boolean { return this.#handle !== null }
  get identity(): IdentityName | 'point' { return this.#identity }
  get restarts(): number { return this.#restarts }
  get agent(): EdgeAgent | null { return this.#handle?.agent ?? null }

  bootId(): string | null { return this.#handle?.agent.bootId ?? null }
  linkLatencyMs(): number | null { return this.#handle?.agent.linkLatencyMs() ?? null }
  outboxLength(): number { return this.#handle?.agent.outbox.length ?? 0 }
  /** Dropped events of the current run of the agent. */
  outboxDropped(): number { return this.#handle?.agent.outbox.dropped ?? 0 }

  identityAvailable(name: IdentityName): boolean {
    return existsSync(join(this.#testDir(), name, 'client.crt'))
  }

  #testDir(): string {
    return this.#o.testIdentityDir ?? '/pki/test'
  }

  /** Serializes start and stop calls: two faults never race on the agent. */
  #serial(task: () => Promise<void>): Promise<void> {
    const next = this.#busy.then(task, task)
    this.#busy = next.catch(() => undefined)
    return next
  }

  /** First start (process boot). Not a restart. */
  begin(): void {
    if (this.#handle !== null) return
    this.#handle = this.#launch(false)
  }

  #launch(resume: boolean): EdgeHandle {
    const start = this.#o.start ?? startEdge
    return start(this.#o.ctx, {
      ...this.#o.deps,
      chaos: this.chaos,
      delivery: this.#o.delivery,
      resume,
      restart: () => { void this.restartForRelease() },
      ...(this.#identity === 'point' ? {} : { identityDir: join(this.#testDir(), this.#identity) }),
    })
  }

  stop(options: { crash: boolean }): Promise<void> {
    return this.#serial(async () => {
      const handle = this.#handle
      if (handle === null) return
      this.#handle = null
      await this.#closeBounded(handle, { crash: options.crash })
    })
  }

  /**
   * Waits for the old agent to stop, but not forever: a graceful MQTT end waits for the acknowledgement of every
   * message in flight. After a link cut that acknowledgement may never come, and a fault start would hang with it.
   */
  async #closeBounded(handle: EdgeHandle, options?: { crash?: boolean }): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const gaveUp = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), this.#o.closeTimeoutMs ?? 10_000) })
    const result = await Promise.race([handle.close(options).then(() => 'closed' as const, () => 'closed' as const), gaveUp])
    clearTimeout(timer)
    if (result === 'timeout') this.#o.ctx.log.warn('edge stop timed out: the old agent is left behind', { point: this.#o.ctx.config.edge?.point })
  }

  start(): Promise<void> {
    return this.#serial(() => {
      if (this.#handle === null && !this.#closed) {
        this.#handle = this.#launch(true)
        this.#restarts++
      }
      return Promise.resolve()
    })
  }

  useIdentity(name: IdentityName | null): Promise<void> {
    return this.#serial(async () => {
      if (this.#closed) return
      const wanted = name ?? 'point'
      if (wanted === this.#identity && this.#handle !== null) return
      const handle = this.#handle
      this.#handle = null
      // A clean stop: the old agent says goodbye with its own identity.
      if (handle !== null) await this.#closeBounded(handle)
      this.#identity = wanted
      this.#handle = this.#launch(true)
      this.#restarts++
    })
  }

  restartForRelease(): Promise<void> {
    return this.#serial(async () => {
      const handle = this.#handle
      // A fault stopped the edge: the release goes on when it starts again.
      if (this.#closed || handle === null) return
      this.#handle = null
      await this.#closeBounded(handle)
      if (this.#closed) return
      this.#handle = this.#launch(true)
      this.#restarts++
    })
  }

  release(): ReleaseView {
    const agent = this.agent
    if (agent !== null) return agent.releaseView()
    const point = this.#o.ctx.point
    const base = point === undefined ? { software: SOFTWARE_VERSION, model: MODEL_VERSION } : point.versions()
    return releaseViewOf(readUpdaterState(this.#o.ctx.config.dataDir), base)
  }

  async publishRaw(payload: string): Promise<'sent' | 'refused' | 'edge_down'> {
    const agent = this.agent
    if (agent === null) return 'edge_down'
    return agent.publishRaw('finding', payload)
  }

  reportStreamHealth(simCameraId: string, reason: 'low_fps' | null): void {
    const point = this.#o.ctx.config.edge?.point
    if (point === undefined) return
    const contractId = toContractCameraId(simCameraId, point)
    if (contractId !== null) this.agent?.reportStreamHealth(contractId, reason)
  }

  async close(): Promise<void> {
    this.#closed = true
    await this.stop({ crash: false })
  }
}
