/**
 * Link faults on top of Toxiproxy. Each fault names its toxics `sim-<fault>-<stream>`, so stopping one fault
 * never removes the toxics of another. A proxy that does not exist (`make sim` has the broker proxy only
 * in use) is skipped when the fault lists no explicit proxy.
 */
import { BROKER_PROXY } from './toxiproxy.ts'
import type { ProxyInfo, ToxicSpec, ToxiproxyClient } from './toxiproxy.ts'

export type ToxicKind = ToxicSpec['type']

export interface LinkState {
  configured: boolean
  reachable: boolean
  proxies: ProxyInfo[]
}

export class LinkFaults {
  readonly #client: ToxiproxyClient
  /** fault id -> proxies that got a toxic or were disabled by it. */
  readonly #touched = new Map<string, { toxic: Set<string>, disabled: Set<string> }>()

  constructor(client: ToxiproxyClient) {
    this.#client = client
  }

  async proxies(): Promise<ProxyInfo[]> {
    return this.#client.proxies()
  }

  async state(): Promise<LinkState> {
    try {
      return { configured: true, reachable: true, proxies: await this.#client.proxies() }
    }
    catch {
      return { configured: true, reachable: false, proxies: [] }
    }
  }

  /** Disables proxies (all, or only the broker): the connections close and new ones are refused. */
  async disable(fault: string, only?: readonly string[]): Promise<string[]> {
    const names = await this.#names(only)
    const touched = this.#set(fault)
    for (const name of names) {
      await this.#client.setEnabled(name, false)
      touched.disabled.add(name)
    }
    return names
  }

  async addToxic(fault: string, type: ToxicKind, attributes: Record<string, number>, only?: readonly string[]): Promise<string[]> {
    const names = await this.#names(only)
    const touched = this.#set(fault)
    for (const name of names) {
      for (const stream of ['upstream', 'downstream'] as const) {
        await this.#client.addToxic(name, { name: `sim-${fault}-${stream}`, type, stream, attributes })
      }
      touched.toxic.add(name)
    }
    return names
  }

  /** Undoes what `fault` did: removes its toxics and enables the proxies it disabled. Never throws on a missing item. */
  async clear(fault: string): Promise<void> {
    const touched = this.#touched.get(fault)
    this.#touched.delete(fault)
    if (touched === undefined) return
    let failure: unknown = null
    for (const name of touched.toxic) {
      try {
        for (const stream of ['upstream', 'downstream'] as const) await this.#client.removeToxic(name, `sim-${fault}-${stream}`)
      }
      catch (error) {
        failure = error
      }
    }
    for (const name of touched.disabled) {
      try {
        await this.#client.setEnabled(name, true)
      }
      catch (error) {
        failure = error
      }
    }
    if (failure !== null) throw failure
  }

  /**
   * Boot cleanup: a previous run may have been killed with the link cut. Enables every proxy and removes the toxics
   * that this simulator names (`sim-*`). Toxics of other tools stay.
   */
  async resetAll(): Promise<void> {
    for (const proxy of await this.#client.proxies()) {
      for (const toxic of proxy.toxics) if (toxic.name.startsWith('sim-')) await this.#client.removeToxic(proxy.name, toxic.name)
      if (!proxy.enabled) await this.#client.setEnabled(proxy.name, true)
    }
  }

  #set(fault: string): { toxic: Set<string>, disabled: Set<string> } {
    let set = this.#touched.get(fault)
    if (set === undefined) {
      set = { toxic: new Set(), disabled: new Set() }
      this.#touched.set(fault, set)
    }
    return set
  }

  async #names(only?: readonly string[]): Promise<string[]> {
    const all = (await this.#client.proxies()).map(p => p.name)
    if (only === undefined) return all
    return only.filter(name => all.includes(name))
  }
}

export { BROKER_PROXY }
