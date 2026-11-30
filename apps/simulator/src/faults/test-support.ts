/** Helpers of the fault specs. Imported only by `*.spec.ts` files. */
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { EdgeChaos } from '../edge/chaos.ts'
import type { EdgeControl, IdentityName } from '../edge/supervisor.ts'
import type { ReleaseView } from '../edge/updater.ts'
import { silentLogger } from '../edge/test-support.ts'
import { makeSimulation } from '../edge/test-support.ts'
import type { FeedMode } from '../runtime/feeds.ts'
import type { CameraConditions, DeviceOptions } from '../onvif/devices.ts'
import { LinkFaults } from './link.ts'
import { createToxiproxyClient } from './toxiproxy.ts'
import type { FaultEnv } from './types.ts'

export const TOKEN = 'toxiproxy-test-token-0123456789'

interface FakeProxy { name: string, listen: string, upstream: string, enabled: boolean, toxics: { name: string, type: string, stream: string, toxicity: number, attributes: Record<string, number> }[] }

/** A fake Toxiproxy HTTP API with the routes the client uses. It checks the bearer token. */
export class FakeToxiproxy {
  readonly proxies = new Map<string, FakeProxy>()
  readonly requests: { method: string, path: string, body: unknown, auth: string | undefined }[] = []
  #server: Server | null = null
  url = ''

  constructor(names: string[] = ['mqtt', 'web', 'relay']) {
    for (const name of names) this.proxies.set(name, { name, listen: `10.0.0.2:${1000 + this.proxies.size}`, upstream: `cloud-${name}:1`, enabled: true, toxics: [] })
  }

  async listen(): Promise<void> {
    this.#server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        const body: unknown = text === '' ? undefined : JSON.parse(text)
        const path = req.url ?? ''
        this.requests.push({ method: req.method ?? '', path, body, auth: req.headers.authorization })
        const send = (status: number, payload: unknown): void => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(payload ?? {}))
        }
        if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' })
        if (req.method === 'GET' && path === '/proxies') return send(200, Object.fromEntries(this.proxies))
        const toxic = /^\/proxies\/([a-z0-9_-]+)\/toxics(?:\/([a-z0-9_-]+))?$/.exec(path)
        const proxy = /^\/proxies\/([a-z0-9_-]+)$/.exec(path)
        if (proxy !== null && req.method === 'POST') {
          const target = this.proxies.get(proxy[1] as string)
          if (target === undefined) return send(404, {})
          target.enabled = (body as { enabled: boolean }).enabled
          return send(200, target)
        }
        if (toxic !== null) {
          const target = this.proxies.get(toxic[1] as string)
          if (target === undefined) return send(404, {})
          if (req.method === 'POST') {
            target.toxics.push(body as FakeProxy['toxics'][number])
            return send(200, body)
          }
          if (req.method === 'DELETE') {
            const index = target.toxics.findIndex(t => t.name === toxic[2])
            if (index < 0) return send(404, {})
            target.toxics.splice(index, 1)
            return send(204, {})
          }
        }
        return send(404, {})
      })
    })
    await new Promise<void>(resolve => this.#server?.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.#server?.address() as AddressInfo).port}`
  }

  async close(): Promise<void> {
    await new Promise<void>(resolve => { this.#server?.close(() => resolve()); this.#server?.closeAllConnections() })
  }

  link(token = TOKEN): LinkFaults {
    return new LinkFaults(createToxiproxyClient({ baseUrl: this.url, token }))
  }
}

export class FakeEdge implements EdgeControl {
  readonly chaos = new EdgeChaos()
  running = true
  identity: IdentityName | 'point' = 'point'
  restarts = 0
  readonly calls: string[] = []
  readonly raw: string[] = []
  readonly stream: [string, string | null][] = []
  available = new Set<IdentityName>(['expired', 'wrong-point', 'unknown-ca'])
  rawAnswer: 'sent' | 'refused' | 'edge_down' = 'sent'
  bootId(): string | null { return this.running ? 'boot-1' : null }
  linkLatencyMs(): number | null { return 12 }
  outboxLength(): number { return 3 }
  outboxDropped(): number { return 0 }
  stop(options: { crash: boolean }): Promise<void> { this.calls.push(`stop:${options.crash ? 'crash' : 'clean'}`); this.running = false; return Promise.resolve() }
  start(): Promise<void> { this.calls.push('start'); this.running = true; this.restarts++; return Promise.resolve() }
  useIdentity(name: IdentityName | null): Promise<void> { this.calls.push(`identity:${name ?? 'point'}`); this.identity = name ?? 'point'; return Promise.resolve() }
  identityAvailable(name: IdentityName): boolean { return this.available.has(name) }
  publishRaw(payload: string): Promise<'sent' | 'refused' | 'edge_down'> { this.raw.push(payload); return Promise.resolve(this.rawAnswer) }
  reportStreamHealth(simCameraId: string, reason: 'low_fps' | null): void { this.stream.push([simCameraId, reason]) }
  restartForRelease(): Promise<void> { this.calls.push('restart:release'); this.restarts++; return Promise.resolve() }
  release(): ReleaseView { return { activeSoftware: 'sim-edge/0.1.0', activeModel: 'epp-v1.3', slot: null, phase: null, sequence: null } }
}

export interface Rig {
  env: FaultEnv
  edge: FakeEdge
  clock: { now: number }
  modes: Map<string, FeedMode>
  device: { conditions: Map<string, Partial<CameraConditions>>, options: Map<string, Partial<DeviceOptions>> }
}

/** A fault environment with fakes. `link` is optional: pass a `LinkFaults` of a `FakeToxiproxy`. */
export function makeEnv(link?: LinkFaults): Rig {
  const sim = makeSimulation()
  const edge = new FakeEdge()
  const clock = { now: Date.parse('2026-11-12T10:00:00Z') }
  const modes = new Map<string, FeedMode>()
  const device: Rig['device'] = { conditions: new Map(), options: new Map() }
  const env: FaultEnv = {
    now: () => clock.now,
    simulation: sim,
    feeds: { setMode: (id, mode) => { modes.set(id, mode) } },
    onvif: {
      setCameraCondition: (id, c) => { device.conditions.set(id, { ...device.conditions.get(id), ...c }) },
      setDeviceOptions: (id, o) => { device.options.set(id, { ...device.options.get(id), ...o }) },
    },
    edge,
    log: silentLogger(),
    ...(link === undefined ? {} : { link }),
  }
  return { env, edge, clock, modes, device }
}
