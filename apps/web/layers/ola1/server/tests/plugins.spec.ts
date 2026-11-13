// The Nitro plugins of the layer (server/tests/structure.spec.ts lists them):
// - ola1-guard: the development sources never run in production (ADR 0020). No flag changes this.
// - ola1-store: starts the seed loader at boot, only with a seed folder and never in production.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'

type Plugin = (nitroApp: { hooks: { hook: (name: string, fn: () => unknown) => void } }) => void
const nitroApp = () => {
  const hooks: string[] = []
  return { hooks, app: { hooks: { hook: (name: string) => void hooks.push(name) } } }
}

beforeAll(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.stubGlobal('defineNitroPlugin', (fn: Plugin) => fn)
})

const saved = { seedDir: testRuntimeConfig.ola1.seedDir, mock: testRuntimeConfig.ola1.mock, enabled: testRuntimeConfig.ola1.edge.enabled }
afterEach(() => {
  vi.unstubAllEnvs()
  testRuntimeConfig.ola1.seedDir = saved.seedDir
  testRuntimeConfig.ola1.mock = saved.mock
  testRuntimeConfig.ola1.edge.enabled = saved.enabled
  testRuntimeConfig.ola1.defaultScope = 'all'
})

async function guard(): Promise<Plugin> {
  return (await import('../plugins/ola1-guard')).default as unknown as Plugin
}

describe('ola1-guard', () => {
  it('refuses to start in production with the seed folder, the live ingestion or the old mock flag', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const plugin = await guard()
    testRuntimeConfig.ola1.defaultScope = ''
    testRuntimeConfig.ola1.seedDir = '/seed'
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_OLA1_SEED_DIR/)
    testRuntimeConfig.ola1.seedDir = ''
    testRuntimeConfig.ola1.edge.enabled = true
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_OLA1_EDGE_ENABLED/)
    testRuntimeConfig.ola1.edge.enabled = false
    testRuntimeConfig.ola1.mock = true
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_OLA1_MOCK/)
    testRuntimeConfig.ola1.mock = false
    testRuntimeConfig.ola1.defaultScope = 'all'
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_OLA1_DEFAULT_SCOPE/)
    testRuntimeConfig.ola1.defaultScope = ''
    expect(() => plugin(nitroApp().app)).not.toThrow()
  })

  it('lets the development sources start outside production', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    testRuntimeConfig.ola1.edge.enabled = true
    testRuntimeConfig.ola1.mock = true
    const plugin = await guard()
    expect(() => plugin(nitroApp().app)).not.toThrow()
  })
})

describe('ola1-store', () => {
  it('starts the seed loader with a seed folder outside production, and stops it on close', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const plugin = (await import('../plugins/ola1-store')).default as unknown as Plugin
    const { hooks, app } = nitroApp()
    plugin(app)
    expect(hooks).toEqual(['close'])
  })

  it('never starts the loader in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.resetModules()
    const plugin = (await import('../plugins/ola1-store')).default as unknown as Plugin
    const { hooks, app } = nitroApp()
    plugin(app)
    expect(hooks).toEqual([])
  })
})
