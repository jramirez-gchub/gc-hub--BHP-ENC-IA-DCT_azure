// MQTT 5 client of the cloud identity (CN `cloud`), with mutual TLS. Behind a small interface,
// so the tests inject a fake broker. The URL comes only from the configuration (SSRF rule).
//
// PUBACK after the commit (ADR 0025 section 4). Checked in the source of `mqtt` 5.16.1:
// - `build/lib/handlers/publish.js` (`handlePublish`): for QoS 1 the library emits `message`, then calls
//   `client.handleMessage(packet, callback)`, and sends the PUBACK only inside `callback`. For QoS 0 it calls
//   `handleMessage(packet, done)` with the "next packet" function and sends nothing.
// - `build/lib/client.js` (`connect`, `work`, `nextTickWork`): the client handles one parsed packet at a time; the next
//   one (also a PINGRESP) waits until the handler calls `done`. While `callback` waits, the client reads nothing.
// - `build/lib/client.js` (`connect`): every connection gets a new packet pump. A `callback` of an earlier connection
//   would send its PUBACK on the new one, with a message id that the broker may have given to another message.
// `acknowledgeAfterIngest` overrides `handleMessage` and calls `callback` only when the ingestion allows it.
import mqtt from 'mqtt'
import type { IClientOptions, IPublishPacket } from 'mqtt'

export interface BrokerSettings {
  url: string
  ca: Buffer
  cert: Buffer
  key: Buffer
  filters: string[]
  /** Largest packet the broker may send to this client (MQTT 5 Maximum Packet Size). */
  maxPacketBytes: number
  clientId: string
}

export interface BrokerHandlers {
  /**
   * One message of the broker, in arrival order. The promise settles when the ingestion is done with the message:
   * `true` after its ingest step committed, or after a definitive rejection (invalid, duplicate, unknown point, refused
   * by the store: a redelivery would end the same way); then the client acknowledges it (PUBACK for QoS 1).
   * `false`: never acknowledge it on this connection. The ingestion stopped and closes the connection, so the broker
   * keeps the message and delivers it again on a later connection. The promise never rejects.
   */
  onMessage: (topic: string, payload: Uint8Array) => Promise<boolean>
  /** `detail` is an error code or name, never a message text. */
  onStatus: (status: 'connected' | 'disconnected' | 'error', detail?: string) => void
}

export interface PublishOptions {
  qos: 0 | 1
  retain: boolean
  /** MQTT 5 user properties. The detached JWS of a command goes here. */
  userProperties?: Record<string, string>
  correlationData?: Buffer
  responseTopic?: string
  /** MQTT 5 Message Expiry Interval, in seconds. */
  messageExpirySeconds?: number
}

export interface BrokerConnection {
  /** True while the client is connected to the broker. */
  connected: () => boolean
  /** Resolves when the broker confirmed the message (PUBACK for QoS 1). Rejects when not connected or on error. */
  publish: (topic: string, payload: string, options: PublishOptions) => Promise<void>
  close: () => Promise<void>
}

export type BrokerConnector = (settings: BrokerSettings, handlers: BrokerHandlers) => BrokerConnection

const BACKOFF_MIN_MS = 1000
const BACKOFF_MAX_MS = 30_000

/** Exponential backoff with up to 20 % jitter: 1 s, 2 s, 4 s … 30 s. Not a security value. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.max(0, Math.min(attempt, 10)))
  return Math.round(base * (1 + 0.2 * random()))
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string' || typeof code === 'number') return String(code).slice(0, 40)
  return error instanceof Error ? error.name : 'unknown'
}

/**
 * Persistent session, in seconds (ADR 0025 section 4): the broker keeps the unacknowledged QoS 1 messages while the
 * ingestion is stopped (database failure) or the app restarts. Mosquitto keeps at most `max_queued_messages` of them.
 */
export const SESSION_EXPIRY_SECONDS = 3600
/**
 * MQTT 5 Receive Maximum: at most this many unacknowledged QoS 1 messages on their way to this client. Mosquitto has
 * the same limit (`max_inflight_messages 20`, infra/sim/mosquitto.conf); the client states it so a broker setting
 * never raises it. With the client reading one packet at a time, they wait in the socket, not in the ingest chain.
 */
export const RECEIVE_MAXIMUM = 20
/**
 * QoS 0 messages (telemetry) are not under the flow control of the broker. Up to this many of them may wait in the
 * ingest chain without holding the client; the next one holds it until its step ends (back pressure, no drop).
 * Bound of the waiting QoS 0 payloads: 64 x 66 KiB (maximum packet) = about 4.2 MiB.
 */
export const MAX_PENDING_QOS0 = 64

/** The part of an MQTT.js client that `acknowledgeAfterIngest` uses. A test passes a fake client. */
export interface AckClient {
  connected: boolean
  handleMessage: (packet: IPublishPacket, callback: (error?: Error) => void) => void
  on: ((event: 'message', listener: (topic: string, payload: Buffer, packet: IPublishPacket) => void) => unknown)
    & ((event: 'close', listener: () => void) => unknown)
}

/**
 * Overrides `client.handleMessage` (ADR 0025 section 4): the client acknowledges a message only after the ingestion
 * settled it with `true`. A `callback` is never called when the connection closed or changed since the message
 * arrived: the PUBACK of an old message id must not reach a new connection.
 */
export function acknowledgeAfterIngest(client: AckClient, onMessage: BrokerHandlers['onMessage']): void {
  // The topic as the library resolved it (an MQTT 5 topic alias leaves `packet.topic` empty).
  const topics = new WeakMap<IPublishPacket, string>()
  let generation = 0
  let pendingQos0 = 0
  client.on('message', (topic, _payload, packet) => {
    topics.set(packet, topic)
  })
  client.on('close', () => {
    generation++
  })
  client.handleMessage = (packet, callback) => {
    const topic = topics.get(packet) ?? String(packet.topic)
    topics.delete(packet)
    const payload = typeof packet.payload === 'string' ? Buffer.from(packet.payload) : packet.payload
    const arrived = generation
    const release = (ack: boolean) => {
      if (ack && generation === arrived && client.connected) callback()
    }
    const settled = onMessage(topic, payload).catch(() => false)
    if (packet.qos === 0 && pendingQos0 < MAX_PENDING_QOS0) {
      pendingQos0++
      void settled.finally(() => pendingQos0--)
      callback()
      return
    }
    void settled.then(release)
  }
}

export const connectMqtt: BrokerConnector = (settings, handlers) => {
  const options: IClientOptions & { minVersion: 'TLSv1.3' } = {
    protocolVersion: 5,
    clientId: settings.clientId,
    // Persistent session: the broker keeps the unacknowledged QoS 1 messages while the app reconnects.
    clean: false,
    properties: { sessionExpiryInterval: SESSION_EXPIRY_SECONDS, receiveMaximum: RECEIVE_MAXIMUM, maximumPacketSize: settings.maxPacketBytes },
    keepalive: 30,
    connectTimeout: 10_000,
    // Reconnection with backoff is done below.
    reconnectPeriod: 0,
    resubscribe: false,
    ca: settings.ca,
    cert: settings.cert,
    key: settings.key,
    rejectUnauthorized: true,
    // TLS 1.3 (02_propuesta_protocolo_seguridad.md §7). Passed to tls.connect.
    minVersion: 'TLSv1.3',
  }
  const client = mqtt.connect(settings.url, options)
  let closed = false
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  client.on('connect', () => {
    attempt = 0
    handlers.onStatus('connected')
    client.subscribe(settings.filters, { qos: 1 }, (error, granted) => {
      if (error || granted?.some(grant => grant.qos === 128)) handlers.onStatus('error', error ? errorCode(error) : 'subscribe_refused')
    })
  })
  acknowledgeAfterIngest(client, handlers.onMessage)
  client.on('error', error => handlers.onStatus('error', errorCode(error)))
  client.on('close', () => {
    handlers.onStatus('disconnected')
    if (closed || timer) return
    timer = setTimeout(() => {
      timer = undefined
      if (!closed) client.reconnect()
    }, backoffDelay(attempt++))
    timer.unref?.()
  })

  return {
    connected: () => client.connected,
    publish: (topic, payload, publishOptions) => new Promise<void>((resolve, reject) => {
      if (!client.connected) {
        reject(new Error('not_connected'))
        return
      }
      const properties = {
        ...(publishOptions.userProperties ? { userProperties: publishOptions.userProperties } : {}),
        ...(publishOptions.correlationData ? { correlationData: publishOptions.correlationData } : {}),
        ...(publishOptions.responseTopic ? { responseTopic: publishOptions.responseTopic } : {}),
        ...(publishOptions.messageExpirySeconds ? { messageExpiryInterval: publishOptions.messageExpirySeconds } : {}),
      }
      client.publish(topic, payload, { qos: publishOptions.qos, retain: publishOptions.retain, properties }, (error) => {
        if (error) reject(new Error(errorCode(error)))
        else resolve()
      })
    }),
    close: () => new Promise<void>((resolve) => {
      closed = true
      if (timer) clearTimeout(timer)
      // force=true: do not wait for in-flight acks. The persistent session keeps unacked messages.
      client.end(true, {}, () => resolve())
    }),
  }
}
