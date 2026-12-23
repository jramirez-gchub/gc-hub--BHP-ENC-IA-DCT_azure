/**
 * Light edge of a point that is not activated (Fase 10). It has no world, no camera and no detector. It connects with
 * the certificate of its point, publishes its retained `state` and its retained `inventory` (`not_activated`, no
 * cameras, no zones) on every connect, and a state heartbeat every 60 s. It sends through a disk outbox, so the
 * sequence of its source keeps growing across restarts. It subscribes to nothing: a command to it gets no answer, and
 * it never receives a release (`cfg/release`, edge update): its versions stay the ones of the faena manifest.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildTopic, edgeSource, eventSchemaForTopic, makeEvent, makeWillEvent, MESSAGE_TYPES, TOPIC_SPECS } from '@gchub/edge-contract'
import type { EdgeState, Inventory, TopicKind } from '@gchub/edge-contract'
import { createMqttLink } from '../edge/link.ts'
import type { MqttLink } from '../edge/link.ts'
import { Outbox } from '../edge/outbox.ts'
import type { OutboxClass } from '../edge/outbox.ts'
import type { Logger } from '../runtime/context.ts'

export const LIGHT_HEARTBEAT_MS = 60_000

export interface LightEdgeOptions {
  pointId: string
  /** Contract `inventory` of the point (built from the site manifest). */
  inventory: () => Inventory
  versions: { software: string, model: string, rules: string }
  /** Folder of the outbox of this point. */
  dataDir: string
  log: Logger
  clock?: () => Date
  /** Replaces the real MQTT link (tests). */
  link?: MqttLink
  /** Real link: broker URL and the identity folder of the point. */
  mqttUrl?: string
  tlsDir?: string
}

export class LightEdge {
  readonly #o: LightEdgeOptions
  readonly #link: MqttLink
  readonly #outbox: Outbox
  readonly #clock: () => Date
  readonly #bootId = randomUUID()
  readonly #bootMonotonic = performance.now()
  #timer: ReturnType<typeof setInterval> | null = null
  #draining = false
  #stopping = false

  constructor(options: LightEdgeOptions) {
    this.#o = options
    this.#clock = options.clock ?? (() => new Date())
    this.#outbox = new Outbox({ dir: join(options.dataDir, 'edge', 'outbox'), maxItems: 200, log: options.log })
    if (options.link !== undefined) this.#link = options.link
    else {
      if (options.mqttUrl === undefined || options.tlsDir === undefined) throw new Error('light edge needs a broker URL and an identity')
      const read = (name: string): Buffer => readFileSync(join(options.tlsDir as string, name))
      this.#link = createMqttLink({
        url: options.mqttUrl,
        clientId: options.pointId,
        tls: { ca: read('ca.crt'), cert: read('client.crt'), key: read('client.key') },
        serverName: new URL(options.mqttUrl).hostname,
        will: { topic: buildTopic(options.pointId, 'state'), payload: JSON.stringify(makeWillEvent(options.pointId)) },
        log: options.log,
      })
    }
  }

  get connected(): boolean { return this.#link.connected }
  get pending(): number { return this.#outbox.length }

  start(options: { intervals?: boolean } = {}): void {
    this.#link.onConnect(() => {
      this.#publishState(true)
      this.#publishInventory()
    })
    if (options.intervals !== false) {
      this.#timer = setInterval(() => { if (this.#link.connected) this.#publishState(true) }, LIGHT_HEARTBEAT_MS)
      this.#timer.unref()
    }
    if (this.#link.connected) {
      this.#publishState(true)
      this.#publishInventory()
    }
  }

  async stop(): Promise<void> {
    if (this.#stopping) return
    if (this.#timer !== null) clearInterval(this.#timer)
    this.#publishState(false)
    await this.drain()
    this.#stopping = true
    await this.#link.end()
  }

  #publishState(online: boolean): void {
    const state: EdgeState = {
      online,
      softwareVersion: this.#o.versions.software,
      modelVersion: this.#o.versions.model,
      rulesVersion: this.#o.versions.rules,
      zonesVersion: 0,
      bootId: this.#bootId,
      uptimeSec: Math.floor((performance.now() - this.#bootMonotonic) / 1000),
      cameras: [],
      queuedEvents: this.#outbox.length,
    }
    this.#emit('state', 'state', MESSAGE_TYPES.state, state)
  }

  #publishInventory(): void {
    this.#emit('inventory', 'inventory', MESSAGE_TYPES.inventory, this.#o.inventory())
  }

  #emit(cls: OutboxClass, kind: TopicKind, type: string, data: unknown): void {
    if (this.#stopping) return
    const time = this.#clock().toISOString()
    const check = eventSchemaForTopic(kind)?.safeParse(makeEvent({ type, source: edgeSource(this.#o.pointId), data, seq: 1, time, sentAt: time }))
    if (check === undefined || !check.success) {
      this.#o.log.error('event rejected by the contract schema', { type })
      return
    }
    // A newer state or inventory replaces a pending one of the same class: only the last retained value matters.
    for (const item of this.#outbox.list()) if (item.class === cls) this.#outbox.ack(item.seq)
    const spec = TOPIC_SPECS[kind]
    this.#outbox.enqueue({ class: cls, topic: buildTopic(this.#o.pointId, kind), qos: spec.qos, retain: spec.retain, type, time, correlation: null, data })
    void this.drain()
  }

  /** Sends the pending events in order while the link is up. */
  async drain(): Promise<void> {
    if (this.#draining) return
    this.#draining = true
    try {
      while (this.#link.connected) {
        const item = this.#outbox.peek()
        if (item === undefined) return
        const event = makeEvent({ type: item.type, source: edgeSource(this.#o.pointId), data: item.data, seq: item.seq, id: item.id, time: item.time, sentAt: this.#clock().toISOString() })
        try {
          await this.#link.publish(item.topic, JSON.stringify(event), { qos: item.qos, retain: item.retain })
        }
        catch {
          return
        }
        this.#outbox.ack(item.seq)
      }
    }
    finally {
      this.#draining = false
    }
  }
}
