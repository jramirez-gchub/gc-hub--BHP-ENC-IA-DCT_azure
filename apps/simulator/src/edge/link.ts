/**
 * The MQTT connection of the edge. `MqttLink` is the small surface the agent uses, so tests inject a fake.
 * `createMqttLink` is the real one: MQTT 5, mutual TLS 1.3, persistent session, Will, backoff reconnect.
 * The edge opens the connection. The cloud never connects to the edge.
 */
import { connect } from 'mqtt'
import type { IClientOptions, IPublishPacket, MqttClient } from 'mqtt'
import type { Logger } from '../runtime/context.ts'

export interface PublishOptions {
  qos: 0 | 1
  retain: boolean
  /** MQTT 5 correlation data. */
  correlationData?: Uint8Array
}

export interface IncomingMessage {
  topic: string
  payload: Uint8Array
  /** MQTT 5 user properties. A repeated name gives an array. */
  userProperties: Record<string, string | string[]>
  correlationData: Uint8Array | null
}

export interface MqttLink {
  readonly connected: boolean
  /** Resolves when the broker confirmed the message (PUBACK for QoS 1). Rejects on a lost connection or a timeout. */
  publish(topic: string, payload: string, options: PublishOptions): Promise<void>
  /** Rejects when the broker refuses a filter (ACL). */
  subscribe(filters: readonly string[]): Promise<void>
  /** Called after every (re)connect. */
  onConnect(handler: () => void): void
  /** Called when the connection closes. */
  onDisconnect(handler: () => void): void
  onMessage(handler: (message: IncomingMessage) => void): void
  /** Last measured round trip (PINGRESP or PUBACK) in ms, or `null` when it is older than 60 s. */
  latencyMs(): number | null
  /**
   * Clean disconnect: it does not trigger the Will. `force` drops the socket with no DISCONNECT, like a crash:
   * the broker then publishes the Will.
   */
  end(force?: boolean): Promise<void>
}

export interface MqttLinkOptions {
  url: string
  clientId: string
  tls: { ca: Buffer, cert: Buffer, key: Buffer }
  /** TLS server name the certificate must match. */
  serverName: string
  will: { topic: string, payload: string }
  log: Logger
  publishTimeoutMs?: number
  /** Backoff bounds in ms. */
  minBackoffMs?: number
  maxBackoffMs?: number
  now?: () => number
}

const PING_KEEPALIVE_SEC = 10
const LATENCY_MAX_AGE_MS = 60_000

export function createMqttLink(options: MqttLinkOptions): MqttLink {
  const now = options.now ?? (() => Date.now())
  const publishTimeout = options.publishTimeoutMs ?? 10_000
  const minBackoff = options.minBackoffMs ?? 1000
  const maxBackoff = options.maxBackoffMs ?? 30_000
  const connectHandlers: (() => void)[] = []
  const disconnectHandlers: (() => void)[] = []
  const messageHandlers: ((message: IncomingMessage) => void)[] = []
  const pending = new Set<(error: Error) => void>()
  let failures = 0
  let ended = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let pingSentAt = 0
  let latency: { ms: number, at: number } | null = null

  const clientOptions: IClientOptions = {
    protocolVersion: 5,
    clientId: options.clientId,
    clean: false,
    properties: { sessionExpiryInterval: 3600 },
    keepalive: PING_KEEPALIVE_SEC,
    connectTimeout: 10_000,
    // The link schedules its own reconnects with a backoff.
    reconnectPeriod: 0,
    rejectUnauthorized: true,
    servername: options.serverName,
    ca: options.tls.ca,
    cert: options.tls.cert,
    key: options.tls.key,
    will: { topic: options.will.topic, payload: Buffer.from(options.will.payload), qos: 1, retain: true },
  }
  // mqtt.js hands these options to tls.connect. The type of IClientOptions does not list `minVersion`.
  const tlsOnly: { minVersion: 'TLSv1.3' } = { minVersion: 'TLSv1.3' }
  const client: MqttClient = connect(options.url, { ...clientOptions, ...tlsOnly })

  const scheduleReconnect = (): void => {
    if (ended || retryTimer !== null) return
    const delay = Math.min(maxBackoff, minBackoff * 2 ** failures)
    failures++
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!ended) client.reconnect()
    }, delay)
    retryTimer.unref()
  }

  client.on('connect', () => {
    failures = 0
    for (const handler of connectHandlers) handler()
  })
  client.on('close', () => {
    for (const reject of [...pending]) reject(new Error('connection closed'))
    for (const handler of disconnectHandlers) handler()
    scheduleReconnect()
  })
  client.on('error', (error: Error) => {
    // The message of a TLS or network error names no secret.
    options.log.warn('mqtt error', { error: error.message })
  })
  client.on('packetsend', packet => { if (packet.cmd === 'pingreq') pingSentAt = now() })
  client.on('packetreceive', packet => {
    if (packet.cmd === 'pingresp' && pingSentAt > 0) latency = { ms: now() - pingSentAt, at: now() }
  })
  client.on('message', (topic: string, payload: Buffer, packet: IPublishPacket) => {
    const userProperties = packet.properties?.userProperties ?? {}
    const correlation = packet.properties?.correlationData
    for (const handler of messageHandlers) {
      handler({ topic, payload, userProperties, correlationData: correlation === undefined ? null : correlation })
    }
  })

  return {
    get connected() { return client.connected },
    publish(topic, payload, publishOptions) {
      return new Promise<void>((resolve, reject) => {
        if (!client.connected) {
          reject(new Error('not connected'))
          return
        }
        const startedAt = now()
        const fail = (error: Error): void => {
          clearTimeout(timer)
          pending.delete(fail)
          reject(error)
        }
        const timer = setTimeout(() => fail(new Error('publish timeout')), publishTimeout)
        pending.add(fail)
        client.publish(topic, payload, {
          qos: publishOptions.qos,
          retain: publishOptions.retain,
          ...(publishOptions.correlationData === undefined ? {} : { properties: { correlationData: Buffer.from(publishOptions.correlationData) } }),
        }, error => {
          clearTimeout(timer)
          pending.delete(fail)
          if (error) {
            reject(error)
            return
          }
          if (publishOptions.qos === 1) latency = { ms: now() - startedAt, at: now() }
          resolve()
        })
      })
    },
    subscribe(filters) {
      return new Promise<void>((resolve, reject) => {
        client.subscribe([...filters], { qos: 1 }, (error, granted) => {
          if (error) {
            reject(error)
            return
          }
          if ((granted ?? []).some(grant => grant.qos >= 128)) reject(new Error('subscription refused'))
          else resolve()
        })
      })
    },
    onConnect: handler => { connectHandlers.push(handler) },
    onDisconnect: handler => { disconnectHandlers.push(handler) },
    onMessage: handler => { messageHandlers.push(handler) },
    latencyMs: () => (latency !== null && now() - latency.at <= LATENCY_MAX_AGE_MS ? latency.ms : null),
    end(force = false) {
      ended = true
      if (retryTimer !== null) clearTimeout(retryTimer)
      return new Promise<void>(resolve => { client.end(force, {}, () => resolve()) })
    },
  }
}
