/**
 * Typed, promise-based wrapper of the `onvif` npm client (agsh, MIT). It is the only source file that imports it
 * (the conformance spec also uses it directly).
 * The client is an independent ONVIF implementation, so it also checks the simulated devices.
 * Rules: HTTP Digest only (WS-Security off); every answer of the library is `unknown` and is validated here;
 * text values that the library writes into XML without escaping (preset names) are validated first.
 */
import { Agent } from 'node:http'
import type { ClientRequestArgs } from 'node:http'
import { createConnection } from 'node:net'
import type { NetConnectOpts, Socket } from 'node:net'
import { Cam } from 'onvif'
import { z } from 'zod'

/** Most bytes that one connection to a camera may deliver (headers and body). */
export const MAX_RESPONSE_BYTES = 64 * 1024
/** Longest life of one connection to a camera, ms. A long poll of PullMessages needs more than a normal call. */
export const MAX_RESPONSE_MS = 90_000

export interface OnvifClientOptions {
  /** Device service URL, for example http://127.0.0.1:8720/onvif/p01-ptz1/device_service */
  url: string
  username: string
  password: string
  /** Socket timeout of each request, ms. */
  timeoutMs: number
  /** Response size cap of one connection, bytes. Default 64 KiB. */
  maxResponseBytes?: number
  /** Total life cap of one connection, ms. Default 90 s. */
  maxResponseMs?: number
  /** Accept a Digest challenge that offers MD5 only. Default false: only SHA-256 is accepted. */
  allowMd5?: boolean
}

export interface DeviceInfo {
  manufacturer: string
  model: string
  firmwareVersion: string
  serialNumber: string
}

export interface PtzSpaceRange {
  name: string
  uri: string
  x: { min: number, max: number } | null
  y: { min: number, max: number } | null
}

export interface PtzStatus {
  x: number
  y: number
  zoom: number
  moving: boolean
}

export interface RawNotification {
  topic: string
  operation: string | null
  data: Record<string, string>
}

export class OnvifClientError extends Error {
  override name = 'OnvifClientError'
  /** True when the device answered with a SOAP fault (as opposed to a network error). */
  readonly fault: boolean
  constructor(message: string, fault: boolean) {
    super(message)
    this.fault = fault
  }
}

const PRESET_NAME = /^[A-Za-z0-9 _-]{1,32}$/
const TOKEN = /^[A-Za-z0-9._-]{1,64}$/

const deviceInfoSchema = z.looseObject({
  manufacturer: z.coerce.string().max(200),
  model: z.coerce.string().max(200),
  firmwareVersion: z.coerce.string().max(200),
  serialNumber: z.coerce.string().max(200),
})
const streamUriSchema = z.looseObject({ uri: z.string().max(500) })
const statusSchema = z.looseObject({
  position: z.looseObject({ x: z.number(), y: z.number(), zoom: z.number() }),
  moveStatus: z.looseObject({ panTilt: z.string().optional(), zoom: z.string().optional() }).optional(),
})
const rangeSchema = z.looseObject({ min: z.number(), max: z.number() })
const optionsSchema = z.looseObject({
  ptzspaces: z.array(z.looseObject({ name: z.string(), uri: z.string(), x: rangeSchema.optional(), y: rangeSchema.optional() })).max(64),
})
const timesSchema = z.looseObject({ currentTime: z.date(), terminationTime: z.date() })
const simpleItem = z.looseObject({ $: z.looseObject({ Name: z.coerce.string(), Value: z.coerce.string() }) })
const notificationSchema = z.looseObject({
  topic: z.looseObject({ _: z.string().max(300) }),
  message: z.looseObject({
    message: z.looseObject({
      $: z.looseObject({ PropertyOperation: z.string().optional() }).optional(),
      data: z.looseObject({ simpleItem: z.union([simpleItem, z.array(simpleItem).max(16)]) }).optional(),
    }),
  }),
})
const pullSchema = timesSchema.extend({ notificationMessage: z.unknown().optional() })

type Callback = (err: Error | null, data?: unknown) => void

function wrapError(error: Error): OnvifClientError {
  const fault = error.message.startsWith('ONVIF SOAP Fault')
  // Library messages carry no credentials. Keep them short.
  return new OnvifClientError(error.message.slice(0, 200), fault)
}

/**
 * HTTP agent that limits what a camera can make this process do. The `onvif` library buffers a whole response with
 * no limit and then runs a regular expression over it that is quadratic in the number of `xmlns` attributes (1 MB
 * of them blocked the event loop for 37 s). The agent counts the bytes of each connection and destroys it above the
 * cap, so the library never gets the body. A timer limits the total life of the connection (slow-drip answers).
 * It never reuses a connection (`keepAlive: false`), so one connection is one request.
 */
class BoundedAgent extends Agent {
  readonly #maxBytes: number
  readonly #maxMs: number
  readonly #onViolation: (error: Error) => void

  constructor(maxBytes: number, maxMs: number, onViolation: (error: Error) => void) {
    super({ keepAlive: false, maxSockets: 4 })
    this.#maxBytes = maxBytes
    this.#maxMs = maxMs
    this.#onViolation = onViolation
  }

  // Same as the default of `http.Agent`: `net.createConnection` with the request options. The agent takes the returned socket.
  override createConnection(options: ClientRequestArgs): Socket {
    const socket = createConnection(options as NetConnectOpts)
    let received = 0
    const violate = (message: string): void => {
      // The library never calls back when a response is cut in the middle: tell the client first.
      this.#onViolation(new Error(message))
      socket.destroy()
    }
    socket.on('data', (chunk: Buffer) => {
      received += chunk.length
      if (received > this.#maxBytes) violate('camera response too large')
    })
    const timer = setTimeout(() => violate('camera response too slow'), this.#maxMs)
    timer.unref()
    socket.once('close', () => clearTimeout(timer))
    return socket
  }
}

/** Digest algorithms that the client accepts: SHA-256 (and MD5 only when `allowMd5` is set). */
function acceptedChallenges(challenges: readonly string[], allowMd5: boolean): string[] {
  return challenges.filter((challenge) => {
    const algorithm = /(?:^|[\s,])algorithm=(?:"([^"]{1,32})"|([A-Za-z0-9-]{1,32}))/i.exec(challenge)
    // No `algorithm` means MD5 (RFC 7616).
    const name = (algorithm?.[1] ?? algorithm?.[2] ?? 'MD5').toUpperCase()
    return name === 'SHA-256' || (allowMd5 && name === 'MD5')
  })
}

export class OnvifClient {
  readonly #cam: Cam
  readonly #agent: Agent
  readonly #pending = new Set<(error: OnvifClientError) => void>()

  constructor(options: OnvifClientOptions) {
    const url = new URL(options.url)
    if (url.protocol !== 'http:' || url.username !== '' || url.password !== '') throw new RangeError('device URL must be http without credentials')
    this.#agent = new BoundedAgent(
      options.maxResponseBytes ?? MAX_RESPONSE_BYTES,
      options.maxResponseMs ?? MAX_RESPONSE_MS,
      error => this.#abortPending(error),
    )
    this.#cam = new Cam({
      hostname: url.hostname,
      port: url.port === '' ? 80 : Number(url.port),
      path: url.pathname,
      username: options.username,
      password: options.password,
      useWSSecurity: false,
      autoconnect: false,
      preserveAddress: true,
      timeout: options.timeoutMs,
      agent: this.#agent,
    })
    // The library builds the Digest answer here and lets the camera choose the hash. Refuse a weak challenge.
    const digestAuth = this.#cam.digestAuth.bind(this.#cam)
    const allowMd5 = options.allowMd5 === true
    this.#cam.digestAuth = (challenges, request) => {
      const accepted = acceptedChallenges(challenges, allowMd5)
      if (accepted.length === 0) throw new Error('digest algorithm below the minimum')
      return digestAuth(accepted, request)
    }
  }

  /** A camera broke a transport limit: fail every call that waits for an answer. */
  #abortPending(error: Error): void {
    const wrapped = wrapError(error)
    for (const reject of [...this.#pending]) reject(wrapped)
  }

  #call(run: (cb: Callback) => void): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const abort = (error: OnvifClientError): void => {
        this.#pending.delete(abort)
        reject(error)
      }
      this.#pending.add(abort)
      try {
        run((err, data) => {
          this.#pending.delete(abort)
          if (err !== null && err !== undefined) reject(wrapError(err))
          else resolve(data)
        })
      }
      catch (error) {
        this.#pending.delete(abort)
        reject(error instanceof Error ? wrapError(error) : new OnvifClientError('client error', false))
      }
    })
  }

  /** GetSystemDateAndTime, GetServices (Media2 detection), GetProfiles and GetVideoSources. */
  async connect(): Promise<void> {
    // The library calls back with `false`, `null` or an Error.
    await this.#call(cb => this.#cam.connect(err => cb(err instanceof Error ? err : null)))
    if (this.#cam.activeSource === undefined) throw new OnvifClientError('the device has no usable media profile', false)
  }

  get media2(): boolean {
    return this.#cam.media2Support === true
  }

  get ptzConfigurationToken(): string | null {
    return this.#cam.activeSource?.ptz?.token ?? null
  }

  async deviceInformation(): Promise<DeviceInfo> {
    return deviceInfoSchema.parse(await this.#call(cb => this.#cam.getDeviceInformation(cb)))
  }

  async streamUri(): Promise<string> {
    const { uri } = streamUriSchema.parse(await this.#call(cb => this.#cam.getStreamUri({ protocol: 'RTSP' }, cb)))
    return uri
  }

  /** True when the media profile carries a PTZ configuration. A fixed camera has none. */
  get hasPtz(): boolean {
    return this.ptzConfigurationToken !== null
  }

  /** The spaces of the PTZ configuration, or null when the camera has no PTZ. */
  async ptzSpaces(): Promise<PtzSpaceRange[] | null> {
    const token = this.ptzConfigurationToken
    if (token === null) return null
    if (!TOKEN.test(token)) throw new OnvifClientError('the PTZ configuration token is not valid', false)
    const options = optionsSchema.parse(await this.#call(cb => this.#cam.getConfigurationOptions(token, cb)))
    return options.ptzspaces.map(s => ({ name: s.name, uri: s.uri, x: s.x ?? null, y: s.y ?? null }))
  }

  async status(): Promise<PtzStatus> {
    const s = statusSchema.parse(await this.#call(cb => this.#cam.getStatus({}, cb)))
    const moving = s.moveStatus?.panTilt === 'MOVING' || s.moveStatus?.zoom === 'MOVING'
    return { x: s.position.x, y: s.position.y, zoom: s.position.zoom, moving }
  }

  async absoluteMove(target: { x?: number, y?: number, zoom?: number }): Promise<void> {
    const panTilt = target.x !== undefined && target.y !== undefined
    const zoom = target.zoom !== undefined
    if (!panTilt && !zoom) return
    for (const value of [target.x, target.y, target.zoom]) if (value !== undefined && !Number.isFinite(value)) throw new RangeError('invalid position')
    await this.#call(cb => this.#cam.absoluteMove({
      x: target.x ?? 0,
      y: target.y ?? 0,
      zoom: target.zoom ?? 0,
      onlySendPanTilt: panTilt && !zoom,
      onlySendZoom: zoom && !panTilt,
    }, cb))
  }

  async continuousMove(velocity: { x: number, y: number, zoom: number }, timeoutMs: number): Promise<void> {
    for (const value of [velocity.x, velocity.y, velocity.zoom, timeoutMs]) if (!Number.isFinite(value)) throw new RangeError('invalid velocity')
    await this.#call(cb => this.#cam.continuousMove({ ...velocity, timeout: Math.round(timeoutMs) }, cb))
  }

  async stop(): Promise<void> {
    await this.#call(cb => this.#cam.stop({ panTilt: true, zoom: true }, cb))
  }

  async gotoPreset(token: string): Promise<void> {
    if (!TOKEN.test(token)) throw new RangeError('invalid preset token')
    await this.#call(cb => this.#cam.gotoPreset({ preset: token }, cb))
  }

  /** Returns the token of the new preset. */
  async setPreset(name: string): Promise<string> {
    if (!PRESET_NAME.test(name)) throw new RangeError('invalid preset name')
    const data = await this.#call(cb => this.#cam.setPreset({ presetName: name }, cb))
    const parsed = z.array(z.looseObject({ setPresetResponse: z.array(z.looseObject({ presetToken: z.array(z.string()) })) })).parse(data)
    const token = parsed[0]?.setPresetResponse[0]?.presetToken[0]
    if (token === undefined || !TOKEN.test(token)) throw new OnvifClientError('invalid SetPreset answer', false)
    return token
  }

  async presets(): Promise<{ token: string, name: string }[]> {
    const data = z.record(z.string(), z.looseObject({ $: z.looseObject({ token: z.coerce.string() }) }))
      .parse(await this.#call(cb => this.#cam.getPresets({}, cb)))
    return Object.entries(data).map(([name, p]) => ({ token: p.$.token, name }))
  }

  async gotoHome(): Promise<void> {
    await this.#call(cb => this.#cam.gotoHomePosition({}, cb))
  }

  /** Creates a pull-point subscription. Returns its termination time (local clock, ms). */
  async createPullPoint(): Promise<number> {
    const t = timesSchema.parse(await this.#call(cb => this.#cam.createPullPointSubscription(cb)))
    return Date.now() + (t.terminationTime.getTime() - t.currentTime.getTime())
  }

  /** Long poll (the library asks for up to 1 min). Returns the messages and the new termination time. */
  async pull(limit: number): Promise<{ messages: RawNotification[], terminationAt: number }> {
    const p = pullSchema.parse(await this.#call(cb => this.#cam.pullMessages({ messageLimit: limit }, cb)))
    const list = p.notificationMessage === undefined ? [] : Array.isArray(p.notificationMessage) ? p.notificationMessage : [p.notificationMessage]
    const messages: RawNotification[] = []
    for (const raw of list.slice(0, 100)) {
      const n = notificationSchema.safeParse(raw)
      if (!n.success) continue
      const items = n.data.message.message.data?.simpleItem
      const data: Record<string, string> = {}
      for (const item of items === undefined ? [] : Array.isArray(items) ? items : [items]) data[item.$.Name] = item.$.Value
      messages.push({ topic: n.data.topic._.trim(), operation: n.data.message.message.$?.PropertyOperation ?? null, data })
    }
    return { messages, terminationAt: Date.now() + (p.terminationTime.getTime() - p.currentTime.getTime()) }
  }

  async renew(): Promise<number> {
    const t = timesSchema.parse(await this.#call(cb => this.#cam.renew({}, cb)))
    return Date.now() + (t.terminationTime.getTime() - t.currentTime.getTime())
  }

  async unsubscribe(): Promise<void> {
    // The library writes the headers of each request into the shared subscription address object. A pending
    // PullMessages and this Unsubscribe would then share the Digest state and the second one fails with 401.
    // A private copy of the address avoids that race.
    const subscription: unknown = this.#cam.events.subscription
    const reference = z.looseObject({ subscriptionReference: z.looseObject({ address: z.looseObject({}) }) }).safeParse(subscription)
    if (reference.success) reference.data.subscriptionReference.address = { ...reference.data.subscriptionReference.address }
    await this.#call(cb => this.#cam.unsubscribe(cb, true))
  }

  /** Closes the sockets of the requests that use the client agent. */
  destroy(): void {
    this.#agent.destroy()
  }
}
