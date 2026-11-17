/**
 * HTTP server of the simulated ONVIF devices. One server answers for every camera of the worlds (one world per
 * operating point since Fase 10; camera ids are unique across points) under
 * `/onvif/<cameraId>/{device,media,ptz,events}_service`. A camera added or removed at run time appears or
 * disappears at once. SOAP 1.2 only, HTTP Digest by default, strict input limits.
 */
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Logger } from '../runtime/context.ts'
import type { Simulation } from '../runtime/simulation.ts'
import { OnvifAuth } from './auth.ts'
import type { DeviceIdentity, OpContext, Operation, ServiceName, ServiceSettings } from './context.ts'
import { DEVICE_OPERATIONS } from './device-service.ts'
import { OnvifDevices } from './devices.ts'
import type { DigestAlgorithm } from './digest.ts'
import { EVENT_OPERATIONS } from './event-service.ts'
import { MEDIA_OPERATIONS } from './media-service.ts'
import { PTZ_OPERATIONS } from './ptz-service.ts'
import { PullPointManager } from './pullpoint.ts'
import { faultEnvelope, faults, parseSoapRequest, SoapFault, soapEnvelope } from './soap.ts'
import { XML_LIMITS } from './xml.ts'

export interface OnvifServerOptions {
  host: string
  port: number
  username: string
  password: string
  allowWsse: boolean
  digestAlgorithms: readonly DigestAlgorithm[]
  /** RTSP base of the media server, without credentials. */
  rtspBase: string
  width: number
  height: number
  log: Logger
  /** Wall clock in ms (tests). */
  now?: () => number
}

export interface OnvifServerHandle {
  readonly port: number
  /** Device-state API of the first world: `setCameraCondition`, `setDeviceOptions`. */
  readonly devices: OnvifDevices
  /** Device-state API of each world, in the order of the simulations. */
  readonly deviceSets: readonly OnvifDevices[]
  close(): Promise<void>
}

export const DEVICE_IDENTITY: DeviceIdentity = {
  manufacturer: 'GC-HUB Simulador',
  model: 'SIM-PTZ-1 (sintetico)',
  firmwareVersion: 'sim-onvif/0.1.0',
  hardwareId: 'SIMULATED',
}

const REALM = 'gchub-sim-onvif'
const ROUTE = /^\/onvif\/([a-z0-9][a-z0-9-]{0,39})\/(device|media|ptz|events)_service(?:\/pullpoint\/([A-Za-z0-9_-]{22}))?$/
const HOST_HEADER = /^(?:[A-Za-z0-9.-]{1,253}|\[[0-9A-Fa-f:.]{2,45}\])(?::\d{1,5})?$/
const OPERATIONS: readonly Operation[] = [...DEVICE_OPERATIONS, ...MEDIA_OPERATIONS, ...PTZ_OPERATIONS, ...EVENT_OPERATIONS]
const BY_NAME = new Map<string, Operation>()
for (const op of OPERATIONS) {
  const key = `${op.ns}|${op.local}`
  if (BY_NAME.has(key)) throw new Error(`duplicate ONVIF operation ${op.local}`)
  BY_NAME.set(key, op)
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number) {
    super(String(status))
    this.status = status
  }
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? '0')
    if (!Number.isFinite(declared) || declared > XML_LIMITS.maxBytes) {
      reject(new HttpError(413))
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > XML_LIMITS.maxBytes) {
        reject(new HttpError(413))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks, size)))
    req.on('error', reject)
  })
}

function send(res: ServerResponse, status: number, body: string, headers: Record<string, string | string[]> = {}): void {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, {
    'Content-Type': 'application/soap+xml; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Cache-Control': 'no-store',
    ...headers,
  })
  res.end(body)
}

function sendEmpty(res: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, { 'Content-Length': 0, ...headers })
  res.end()
}

export async function startOnvifServer(simulations: Simulation | readonly Simulation[], options: OnvifServerOptions): Promise<OnvifServerHandle> {
  const now = options.now ?? (() => Date.now())
  const pullpoints = new PullPointManager(now)
  const list = Array.isArray(simulations) ? simulations : [simulations as Simulation]
  if (list.length === 0) throw new Error('the ONVIF server needs one world or more')
  const deviceSets = list.map(simulation => new OnvifDevices(simulation, pullpoints, now))
  const devicesOf = (cameraId: string): OnvifDevices | undefined => deviceSets.find(set => set.has(cameraId))
  const auth = new OnvifAuth({
    username: options.username,
    password: options.password,
    realm: REALM,
    allowWsse: options.allowWsse,
    digestAlgorithms: options.digestAlgorithms,
    now,
  })
  const settings: ServiceSettings = {
    rtspBase: options.rtspBase,
    allowWsse: options.allowWsse,
    identity: DEVICE_IDENTITY,
    width: options.width,
    height: options.height,
    fps: 15,
    bitrateKbps: 1100,
  }
  const log = options.log
  const sweep = setInterval(() => pullpoints.sweep(), 5000)
  sweep.unref()

  const handle = async (req: IncomingMessage, res: ServerResponse, port: number): Promise<void> => {
    const url = req.url ?? ''
    const route = ROUTE.exec(url)
    if (route === null) return sendEmpty(res, 404)
    if (req.method !== 'POST') return sendEmpty(res, 405, { Allow: 'POST' })
    const cameraId = route[1] ?? ''
    const service: ServiceName = route[3] !== undefined ? 'pullpoint' : (route[2] as Exclude<ServiceName, 'pullpoint'>)
    if (route[3] !== undefined && route[2] !== 'events') return sendEmpty(res, 404)
    const devices = devicesOf(cameraId)
    if (devices === undefined) return sendEmpty(res, 404)
    if (devices.options(cameraId).unreachable) {
      req.socket.destroy()
      return
    }
    const contentType = (req.headers['content-type'] ?? '').toLowerCase()
    if (!contentType.startsWith('application/soap+xml')) return sendEmpty(res, 415)
    const body = await readBody(req)
    const delay = devices.options(cameraId).delayMs
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
    if (devices.options(cameraId).unreachable) {
      req.socket.destroy()
      return
    }

    const request = parseSoapRequest(body)
    const op = BY_NAME.get(`${request.operation.ns}|${request.operation.local}`)
    if (op === undefined || !op.services.includes(service)) throw faults.actionNotSupported()
    // A fixed camera has no PTZ service: the standard fault of an optional action not implemented.
    if (service === 'ptz' && devices.world.getCamera(cameraId)?.role === 'panoramic') throw faults.actionNotSupported()

    if (op.public !== true) {
      const client = req.socket.remoteAddress ?? 'unknown'
      const decision = auth.check({
        client,
        method: 'POST',
        uri: url,
        authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
        header: request.header,
        deviceNowMs: devices.deviceNow(cameraId),
      })
      if (!decision.ok) {
        if (decision.kind === 'challenge') {
          if (decision.failure) log.warn('onvif authentication failed', { cameraId, client, method: 'digest' })
          return send(res, 401, faultEnvelope(faults.notAuthorized()), { 'WWW-Authenticate': auth.digest.challenge(decision.stale) })
        }
        if (decision.kind === 'locked') {
          log.warn('onvif client locked out', { cameraId, client, retryAfterSec: decision.retryAfterSec })
          return send(res, 401, faultEnvelope(faults.notAuthorized()), { 'Retry-After': String(decision.retryAfterSec) })
        }
        log.warn('onvif authentication failed', { cameraId, client, method: 'wsse' })
        return send(res, 400, faultEnvelope(faults.notAuthorized()))
      }
    }

    const aborts: (() => void)[] = []
    res.on('close', () => {
      if (!res.writableEnded) for (const abort of aborts) abort()
    })
    const host = req.headers.host
    const baseUrl = `http://${host !== undefined && HOST_HEADER.test(host) ? host : `${options.host === '0.0.0.0' ? '127.0.0.1' : options.host}:${port}`}`
    const ctx: OpContext = {
      cameraId,
      baseUrl,
      operation: request.operation,
      header: request.header,
      devices,
      pullpoints,
      settings,
      subscriptionId: route[3] ?? null,
      onAbort: callback => { aborts.push(callback) },
    }
    let response
    try {
      response = await op.handler(ctx)
    }
    catch (error) {
      // A long poll ended because the device became unreachable: drop the connection, do not answer.
      if (devices.options(cameraId).unreachable) {
        req.socket.destroy()
        return
      }
      throw error
    }
    if (devices.options(cameraId).unreachable) {
      req.socket.destroy()
      return
    }
    send(res, 200, soapEnvelope(response))
  }

  const server: Server = createServer((req, res) => {
    const address = server.address() as AddressInfo | null
    handle(req, res, address?.port ?? options.port).catch((error: unknown) => {
      if (error instanceof HttpError) return sendEmpty(res, error.status)
      if (error instanceof SoapFault) return send(res, error.httpStatus, faultEnvelope(error))
      log.error('onvif request failed', { error: error instanceof Error ? error.message : 'unknown' })
      send(res, 500, faultEnvelope(new SoapFault('Receiver', ['Action'], 'Internal error')))
    })
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 120_000
  server.keepAliveTimeout = 5_000
  server.maxHeadersCount = 50
  server.maxConnections = 128

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const port = (server.address() as AddressInfo).port
  log.info('onvif devices listening', {
    host: options.host,
    port,
    digest: options.digestAlgorithms.join(','),
    wsse: options.allowWsse,
    rtspBase: options.rtspBase,
  })

  return {
    port,
    devices: deviceSets[0] as OnvifDevices,
    deviceSets,
    close: async () => {
      clearInterval(sweep)
      pullpoints.closeAll()
      for (const devices of deviceSets) devices.dispose()
      await new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}
