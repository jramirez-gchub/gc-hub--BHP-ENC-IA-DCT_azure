/**
 * Client of the Toxiproxy HTTP API (the link between the site and the cloud, Fase 7).
 * The URL comes from the configuration (`SIM_LINK_URL`), never from a request. The token, when set, goes in the
 * `Authorization: Bearer` header and is never logged. Toxiproxy handles TCP only: no UDP fault goes through it.
 */
import { z } from 'zod'

export const BROKER_PROXY = 'mqtt'

export class LinkError extends Error {
  override name = 'LinkError'
}

export interface ToxicInfo {
  name: string
  type: string
  stream: string
  toxicity: number
  attributes: Record<string, unknown>
}

export interface ProxyInfo {
  name: string
  listen: string
  upstream: string
  enabled: boolean
  toxics: ToxicInfo[]
}

export interface ToxicSpec {
  name: string
  type: 'latency' | 'bandwidth' | 'reset_peer' | 'slow_close'
  stream: 'upstream' | 'downstream'
  attributes: Record<string, number>
}

export interface ToxiproxyClient {
  proxies(): Promise<ProxyInfo[]>
  setEnabled(proxy: string, enabled: boolean): Promise<void>
  addToxic(proxy: string, toxic: ToxicSpec): Promise<void>
  /** A toxic that does not exist is not an error. */
  removeToxic(proxy: string, name: string): Promise<void>
}

export type FetchLike = (url: string, init: { method: string, headers: Record<string, string>, body?: string, signal: AbortSignal }) => Promise<{ status: number, text(): Promise<string> }>

const proxiesSchema = z.record(z.string(), z.looseObject({
  name: z.string().max(64),
  listen: z.string().max(100),
  upstream: z.string().max(200),
  enabled: z.boolean(),
  toxics: z.array(z.looseObject({
    name: z.string().max(100),
    type: z.string().max(40),
    stream: z.string().max(20),
    toxicity: z.number(),
    attributes: z.record(z.string(), z.unknown()).default({}),
  })).default([]),
}))

const PROXY_NAME = /^[a-z0-9_-]{1,32}$/
const TOXIC_NAME = /^[a-z0-9_-]{1,64}$/

export interface ToxiproxyOptions {
  baseUrl: string
  token?: string
  fetch?: FetchLike
  timeoutMs?: number
}

export function createToxiproxyClient(options: ToxiproxyOptions): ToxiproxyClient {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init))
  const base = options.baseUrl.replace(/\/+$/, '')
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number, text: string }> => {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (options.token !== undefined) headers.Authorization = `Bearer ${options.token}`
    try {
      const response = await doFetch(`${base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
      })
      return { status: response.status, text: await response.text() }
    }
    catch {
      throw new LinkError('the link controller does not answer')
    }
  }
  const expect = (status: number, allowed: number[]): void => {
    if (!allowed.includes(status)) throw new LinkError(`the link controller answered ${status}`)
  }
  const proxyName = (name: string): string => {
    if (!PROXY_NAME.test(name)) throw new RangeError('invalid proxy name')
    return name
  }
  return {
    async proxies() {
      const { status, text } = await call('GET', '/proxies')
      expect(status, [200])
      const parsed = proxiesSchema.safeParse(JSON.parse(text))
      if (!parsed.success) throw new LinkError('unexpected answer of the link controller')
      return Object.values(parsed.data).map(p => ({ name: p.name, listen: p.listen, upstream: p.upstream, enabled: p.enabled, toxics: p.toxics }))
    },
    async setEnabled(proxy, enabled) {
      const { status } = await call('POST', `/proxies/${proxyName(proxy)}`, { enabled })
      expect(status, [200])
    },
    async addToxic(proxy, toxic) {
      if (!TOXIC_NAME.test(toxic.name)) throw new RangeError('invalid toxic name')
      const { status } = await call('POST', `/proxies/${proxyName(proxy)}/toxics`, { ...toxic, toxicity: 1 })
      expect(status, [200, 201])
    },
    async removeToxic(proxy, name) {
      if (!TOXIC_NAME.test(name)) throw new RangeError('invalid toxic name')
      const { status } = await call('DELETE', `/proxies/${proxyName(proxy)}/toxics/${name}`)
      expect(status, [200, 204, 404])
    },
  }
}
