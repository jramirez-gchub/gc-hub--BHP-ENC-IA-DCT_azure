/** Helpers of the edge specs. Imported only by `*.spec.ts` files. */
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eventSchemaForTopic, parseTopic } from '@gchub/edge-contract'
import type { Finding, FindingsStore, Logger } from '../runtime/context.ts'
import { Simulation } from '../runtime/simulation.ts'
import { p01Demo } from '../testing/fixtures.ts'
import type { IncomingMessage, MqttLink, PublishOptions } from './link.ts'

export interface Published { topic: string, payload: string, options: PublishOptions }

export class FakeLink implements MqttLink {
  connected = false
  readonly published: Published[] = []
  readonly subscribed: string[][] = []
  /** The next `publish` calls reject. */
  failPublish = false
  readonly #connect: (() => void)[] = []
  readonly #disconnect: (() => void)[] = []
  readonly #message: ((message: IncomingMessage) => void)[] = []

  publish(topic: string, payload: string, options: PublishOptions): Promise<void> {
    if (!this.connected || this.failPublish) return Promise.reject(new Error('not connected'))
    this.published.push({ topic, payload, options })
    return Promise.resolve()
  }

  subscribe(filters: readonly string[]): Promise<void> {
    this.subscribed.push([...filters])
    return Promise.resolve()
  }

  onConnect(handler: () => void): void { this.#connect.push(handler) }
  onDisconnect(handler: () => void): void { this.#disconnect.push(handler) }
  onMessage(handler: (message: IncomingMessage) => void): void { this.#message.push(handler) }
  latencyMs(): number | null { return 12.5 }
  end(): Promise<void> { this.connected = false; return Promise.resolve() }

  connect(): void {
    this.connected = true
    for (const handler of this.#connect) handler()
  }

  disconnect(): void {
    this.connected = false
    for (const handler of this.#disconnect) handler()
  }

  deliver(topic: string, payload: string, userProperties: Record<string, string | string[]> = {}, correlationData: Uint8Array | null = null): void {
    for (const handler of this.#message) handler({ topic, payload: Buffer.from(payload), userProperties, correlationData })
  }

  /** Parsed envelopes published on a topic kind, in publish order. */
  events(kind: string): { seq: number, id: string, time: string, sentat: string, data: Record<string, unknown> }[] {
    return this.published
      .filter(p => parseTopic(p.topic)?.kind === kind)
      .map(p => JSON.parse(p.payload) as { seq: number, id: string, time: string, sentat: string, data: Record<string, unknown> })
  }
}

/** Every published payload must pass the contract schema of its topic. Returns the number checked. */
export function expectAllValid(link: FakeLink): number {
  for (const p of link.published) {
    const topic = parseTopic(p.topic)
    if (topic === null) throw new Error(`unknown topic ${p.topic}`)
    const schema = eventSchemaForTopic(topic.kind, topic.command)
    const result = schema?.safeParse(JSON.parse(p.payload))
    if (result === undefined || !result.success) throw new Error(`invalid payload on ${p.topic}: ${JSON.stringify(result?.error?.issues.slice(0, 3))}`)
  }
  return link.published.length
}

export class FakeFindings implements FindingsStore {
  readonly #listeners = new Set<(finding: Finding) => void>()
  readonly paths = new Map<string, string>()
  /** Findings that `get` returns. */
  readonly items = new Map<string, Finding>()
  list(): readonly Finding[] { return [] }
  get(id: string): Finding | undefined { return this.items.get(id) }
  evidencePath(id: string, kind: 'thumbnail' | 'clip'): string | null { return this.paths.get(`${id}/${kind}`) ?? null }
  onChange(listener: (finding: Finding) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  emit(finding: Finding): void {
    for (const listener of this.#listeners) listener(finding)
  }
}

export function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: randomUUID(),
    type: 'sin_casco',
    severity: 'no_critico',
    point: 'P-01',
    cameraId: 'p01-ptz1',
    zoneId: 'excavadora',
    capturedAt: '2031-01-01T08:00:00-04:00',
    tick: 100,
    status: 'open',
    closedAtTick: null,
    boxes: [{ kind: 'person', bbox: [100, 100, 40, 120] }],
    frame: { width: 1280, height: 720 },
    evidence: { thumbnail: false, clip: false },
    ...overrides,
  }
}

export function silentLogger(): Logger & { warnings: string[], errors: string[] } {
  const warnings: string[] = []
  const errors: string[] = []
  return { warnings, errors, info() {}, warn: message => { warnings.push(message) }, error: message => { errors.push(message) } }
}

export function makeSimulation(): Simulation {
  return new Simulation({ scenario: p01Demo(), seed: 1, onError: error => { throw error } })
}

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'sim-edge-'))
}

/** Fake edge wall clock that tests move by hand. */
export function fakeClock(startIso = '2026-11-12T10:00:00.000Z'): { now: () => Date, advance: (ms: number) => void } {
  let ms = Date.parse(startIso)
  return { now: () => new Date(ms), advance: (delta: number) => { ms += delta } }
}
