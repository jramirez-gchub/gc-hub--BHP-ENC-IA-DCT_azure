/** Helpers of the ONVIF specs. Imported only by `*.spec.ts` files. */
import { createHash, randomBytes } from 'node:crypto'
import { request } from 'node:http'
import type { Logger } from '../runtime/context.ts'
import { Simulation } from '../runtime/simulation.ts'
import { p01Demo } from '../testing/fixtures.ts'
import type { DigestAlgorithm } from './digest.ts'
import { startOnvifServer } from './server.ts'
import type { OnvifServerHandle, OnvifServerOptions } from './server.ts'
import { NS } from './soap.ts'
import { parseXml } from './xml.ts'
import type { XmlElement } from './xml.ts'

/** Random credentials per run: no fixed secret in the tests. */
export function testCredentials(): { username: string, password: string } {
  return { username: 'edge', password: randomBytes(24).toString('base64url') }
}

export function quietLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = []
  return { warnings, info() {}, warn: message => { warnings.push(message) }, error() {} }
}

export interface DeviceRig {
  sim: Simulation
  server: OnvifServerHandle
  port: number
  username: string
  password: string
  log: ReturnType<typeof quietLogger>
  close(): Promise<void>
}

export async function startDevice(options: Partial<OnvifServerOptions> & { sim?: Simulation } = {}): Promise<DeviceRig> {
  const sim = options.sim ?? new Simulation({ scenario: p01Demo(), seed: 1, onError: error => { throw error } })
  const { username, password } = testCredentials()
  const log = quietLogger()
  const server = await startOnvifServer(sim, {
    host: '127.0.0.1',
    port: 0,
    username,
    password,
    allowWsse: false,
    digestAlgorithms: ['SHA-256'],
    rtspBase: 'rtsp://mediamtx:8554',
    width: 1280,
    height: 720,
    log,
    ...options,
  })
  return {
    sim,
    server,
    port: server.port,
    username: options.username ?? username,
    password: options.password ?? password,
    log,
    close: async () => {
      sim.pause()
      await server.close()
    },
  }
}

export interface HttpResult {
  status: number
  headers: Record<string, string | string[] | undefined>
  rawHeaders: string[]
  body: string
}

export function post(port: number, path: string, body: string, headers: Record<string, string> = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      agent: false,
      headers: { 'Content-Type': 'application/soap+xml; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...headers },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

export function challenges(result: HttpResult): Map<DigestAlgorithm, { realm: string, nonce: string }> {
  const map = new Map<DigestAlgorithm, { realm: string, nonce: string }>()
  for (let i = 0; i < result.rawHeaders.length; i += 2) {
    if (result.rawHeaders[i]?.toLowerCase() !== 'www-authenticate') continue
    const value = result.rawHeaders[i + 1] ?? ''
    const algorithm = /algorithm=([A-Z0-9-]+)/.exec(value)?.[1] as DigestAlgorithm | undefined
    const realm = /realm="([^"]*)"/.exec(value)?.[1]
    const nonce = /nonce="([^"]*)"/.exec(value)?.[1]
    if (algorithm !== undefined && realm !== undefined && nonce !== undefined) map.set(algorithm, { realm, nonce })
  }
  return map
}

export function digestHeader(input: {
  username: string
  password: string
  realm: string
  nonce: string
  uri: string
  algorithm: DigestAlgorithm
  nc?: number
  cnonce?: string
  method?: string
}): string {
  const h = (value: string): string => createHash(input.algorithm === 'MD5' ? 'md5' : 'sha256').update(value).digest('hex')
  const nc = (input.nc ?? 1).toString(16).padStart(8, '0')
  const cnonce = input.cnonce ?? 'abcdef0123456789'
  const ha1 = h(`${input.username}:${input.realm}:${input.password}`)
  const ha2 = h(`${input.method ?? 'POST'}:${input.uri}`)
  const response = h(`${ha1}:${input.nonce}:${nc}:${cnonce}:auth:${ha2}`)
  return `Digest username="${input.username}", realm="${input.realm}", nonce="${input.nonce}", uri="${input.uri}", algorithm=${input.algorithm}, qop=auth, nc=${nc}, cnonce="${cnonce}", response="${response}"`
}

export function envelope(body: string, header = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="${NS.env}" xmlns:tt="${NS.tt}">${header === '' ? '' : `<s:Header>${header}</s:Header>`}<s:Body>${body}</s:Body></s:Envelope>`
}

/** Sends a SOAP request with Digest (challenge, then the answer). */
export async function soap(rig: Pick<DeviceRig, 'port' | 'username' | 'password'>, path: string, body: string, options: { algorithm?: DigestAlgorithm, password?: string, header?: string } = {}): Promise<HttpResult> {
  const xml = envelope(body, options.header)
  const first = await post(rig.port, path, xml)
  if (first.status !== 401) return first
  const challenge = challenges(first).get(options.algorithm ?? 'SHA-256')
  if (challenge === undefined) return first
  return post(rig.port, path, xml, {
    Authorization: digestHeader({ username: rig.username, password: options.password ?? rig.password, realm: challenge.realm, nonce: challenge.nonce, uri: path, algorithm: options.algorithm ?? 'SHA-256' }),
  })
}

/** Body of the response: the first child of env:Body. */
export function responseBody(result: HttpResult): XmlElement {
  const root = parseXml(result.body)
  const body = root.children.find(c => c.ns === NS.env && c.local === 'Body')
  const first = body?.children[0]
  if (first === undefined) throw new Error(`no body in ${result.body.slice(0, 200)}`)
  return first
}

/** Depth-first search of the first element with this local name. */
export function find(element: XmlElement, local: string): XmlElement | undefined {
  if (element.local === local) return element
  for (const c of element.children) {
    const hit = find(c, local)
    if (hit !== undefined) return hit
  }
  return undefined
}

export function findAll(element: XmlElement, local: string, out: XmlElement[] = []): XmlElement[] {
  if (element.local === local) out.push(element)
  for (const c of element.children) findAll(c, local, out)
  return out
}

/** Fault subcodes of a fault response, for example ['ter:InvalidArgVal', 'ter:NoProfile']. */
export function faultCodes(result: HttpResult): string[] {
  const fault = responseBody(result)
  if (fault.local !== 'Fault') return []
  return findAll(fault, 'Value').map(v => v.text.trim())
}

export const path = (camera: string, service: 'device' | 'media' | 'ptz' | 'events'): string => `/onvif/${camera}/${service}_service`
