// MQTT 5 client of the cloud identity (CN `cloud`), with mutual TLS. Behind a small interface,
// so the tests inject a fake broker. The URL comes only from the configuration (SSRF rule).
import mqtt from 'mqtt'
import type { IClientOptions } from 'mqtt'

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
  onMessage: (topic: string, payload: Uint8Array) => void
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

export const connectMqtt: BrokerConnector = (settings, handlers) => {
  const options: IClientOptions & { minVersion: 'TLSv1.3' } = {
    protocolVersion: 5,
    clientId: settings.clientId,
    // Persistent session: the broker keeps QoS 1 messages while the app reconnects (10 min).
    clean: false,
    properties: { sessionExpiryInterval: 600, maximumPacketSize: settings.maxPacketBytes },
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
  client.on('message', (topic, payload) => handlers.onMessage(topic, payload))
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
