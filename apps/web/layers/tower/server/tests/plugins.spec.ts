// The Nitro plugins of the layer (server/tests/structure.spec.ts lists them):
// - tower-guard: the development sources never run in production (ADR 0020), and production needs the database
//   settings (ADR 0025). No flag changes this.
// - tower-store: with a database it starts the startup (persistence/startup.ts); without one it starts the seed loader,
//   only with a seed folder and never in production.
// - tower-edge: with a database it starts the ingestion only after the startup loaded the store.
import { rm } from 'node:fs/promises'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import type { EdgeIngestionOptions } from '../edge/runtime'
import type { TowerStartup } from '../persistence/startup'
import { enableSimMode } from './edge-helpers'

// The ingestion and the startup of the process are doubles here: the order of the plugin is what is tested.
const startEdgeIngestion = vi.fn(async (_options: EdgeIngestionOptions) => ({ stop: vi.fn(async () => undefined) }))
vi.mock('../edge/runtime', () => ({ startEdgeIngestion: (options: EdgeIngestionOptions) => startEdgeIngestion(options) }))
let fakeStartup: TowerStartup | null = null
vi.mock('../persistence/startup', async importOriginal => ({ ...(await importOriginal<object>()), ensureTowerStartup: () => fakeStartup }))

/** A startup whose `ready` the test resolves. */
function controlledStartup() {
  let resolve!: (ready: boolean) => void
  const ready = new Promise<boolean>(r => (resolve = r))
  const startup: TowerStartup = { phase: () => 'loading', ready, waitReady: async () => false, reload: vi.fn(async () => undefined), stop: vi.fn(() => resolve(false)) }
  return { startup, resolve }
}

const configuredDatabase = { host: 'mssql.test.invalid', port: 1433, name: 'gchub', user: 'gchub_app', password: 'not-a-secret-test-value', caFile: '' }

type Plugin = (nitroApp: { hooks: { hook: (name: string, fn: () => unknown) => void } }) => void
const nitroApp = () => {
  const hooks: string[] = []
  return { hooks, app: { hooks: { hook: (name: string) => void hooks.push(name) } } }
}

beforeAll(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.stubGlobal('defineNitroPlugin', (fn: Plugin) => fn)
})

const saved = { seedDir: testRuntimeConfig.tower.seedDir, mock: testRuntimeConfig.tower.mock, edge: { ...testRuntimeConfig.tower.edge }, database: { ...testRuntimeConfig.database } }
afterEach(() => {
  vi.unstubAllEnvs()
  testRuntimeConfig.tower.seedDir = saved.seedDir
  testRuntimeConfig.tower.mock = saved.mock
  Object.assign(testRuntimeConfig.tower.edge, saved.edge)
  Object.assign(testRuntimeConfig.database, saved.database)
  testRuntimeConfig.tower.defaultScope = 'all'
  fakeStartup = null
  startEdgeIngestion.mockClear()
})

async function guard(): Promise<Plugin> {
  return (await import('../plugins/tower-guard')).default as unknown as Plugin
}

describe('tower-guard', () => {
  it('refuses to start in production without the database settings, and names only the variables', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const plugin = await guard()
    testRuntimeConfig.tower.defaultScope = ''
    testRuntimeConfig.tower.seedDir = ''
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_DATABASE_HOST.*NODE_ENV=production/)
    // One missing value is enough. The error names the variables, never a value.
    Object.assign(testRuntimeConfig.database, configuredDatabase, { password: '' })
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_DATABASE_PASSWORD/)
    expect(() => plugin(nitroApp().app)).not.toThrow(configuredDatabase.host)
    Object.assign(testRuntimeConfig.database, configuredDatabase)
    expect(() => plugin(nitroApp().app)).not.toThrow()
  })

  it('refuses to start in production with the seed folder, the live ingestion or the old mock flag, also with a database', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const plugin = await guard()
    Object.assign(testRuntimeConfig.database, configuredDatabase)
    testRuntimeConfig.tower.defaultScope = ''
    testRuntimeConfig.tower.seedDir = '/seed'
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_TOWER_SEED_DIR/)
    testRuntimeConfig.tower.seedDir = ''
    testRuntimeConfig.tower.edge.enabled = true
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_TOWER_EDGE_ENABLED/)
    testRuntimeConfig.tower.edge.enabled = false
    testRuntimeConfig.tower.mock = true
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_TOWER_MOCK/)
    testRuntimeConfig.tower.mock = false
    testRuntimeConfig.tower.defaultScope = 'all'
    expect(() => plugin(nitroApp().app)).toThrow(/NUXT_TOWER_DEFAULT_SCOPE/)
    testRuntimeConfig.tower.defaultScope = ''
    expect(() => plugin(nitroApp().app)).not.toThrow()
  })

  it('lets the development sources start outside production, with or without a database', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    testRuntimeConfig.tower.edge.enabled = true
    testRuntimeConfig.tower.mock = true
    const plugin = await guard()
    expect(() => plugin(nitroApp().app)).not.toThrow()
  })
})

describe('tower-store', () => {
  it('with a database, starts the startup and not the seed loader, and stops the startup on close', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    Object.assign(testRuntimeConfig.database, configuredDatabase)
    const { startup } = controlledStartup()
    fakeStartup = startup
    const plugin = (await import('../plugins/tower-store')).default as unknown as Plugin
    const closers: (() => unknown)[] = []
    plugin({ hooks: { hook: (_name: string, fn: () => unknown) => void closers.push(fn) } })
    expect(closers).toHaveLength(1)
    // The seed loader never starts with a database (ADR 0025 section 10: no reload of the seed).
    const { ensureSeedLoader } = await import('../store/loader')
    expect(ensureSeedLoader()).toBeNull()
    await closers[0]!()
    expect(startup.stop).toHaveBeenCalledOnce()
  })

  it('starts the seed loader with a seed folder outside production, and stops it on close', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const plugin = (await import('../plugins/tower-store')).default as unknown as Plugin
    const { hooks, app } = nitroApp()
    plugin(app)
    expect(hooks).toEqual(['close'])
  })

  it('never starts the loader in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.resetModules()
    const plugin = (await import('../plugins/tower-store')).default as unknown as Plugin
    const { hooks, app } = nitroApp()
    plugin(app)
    expect(hooks).toEqual([])
  })
})

describe('the startup options of the process', () => {
  it('has none without a database, imports the seed in development, and never in production', async () => {
    const { towerStartupOptions } = await vi.importActual<typeof import('../persistence/startup')>('../persistence/startup')
    vi.stubEnv('NODE_ENV', 'development')
    expect(towerStartupOptions()).toBeNull()
    Object.assign(testRuntimeConfig.database, configuredDatabase)
    expect(towerStartupOptions()?.seed).toEqual({ dir: testRuntimeConfig.tower.seedDir, waitMs: testRuntimeConfig.tower.seedWaitSeconds * 1000 })
    testRuntimeConfig.tower.seedDir = ''
    expect(towerStartupOptions()?.seed).toBeNull()
    testRuntimeConfig.tower.seedDir = saved.seedDir
    vi.stubEnv('NODE_ENV', 'production')
    expect(towerStartupOptions()?.seed).toBeNull()
  })
})

describe('tower-edge', () => {
  async function edgePlugin(): Promise<{ closers: (() => unknown)[] }> {
    const plugin = (await import('../plugins/tower-edge')).default as unknown as Plugin
    const closers: (() => unknown)[] = []
    plugin({ hooks: { hook: (_name: string, fn: () => unknown) => void closers.push(fn) } })
    return { closers }
  }

  it('with a database, connects the ingestion only after the load, and gives it the reload of the startup', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const evidenceDir = await enableSimMode()
    try {
      const { startup, resolve } = controlledStartup()
      fakeStartup = startup
      const { closers } = await edgePlugin()
      await new Promise(r => setTimeout(r, 20))
      expect(startEdgeIngestion).not.toHaveBeenCalled()
      resolve(true)
      await vi.waitFor(() => expect(startEdgeIngestion).toHaveBeenCalledOnce())
      expect(startEdgeIngestion.mock.calls[0]![0].reloadFromDatabase).toBe(startup.reload)
      // The probe stays the default (`dbPing`).
      expect(startEdgeIngestion.mock.calls[0]![0].probeDatabase).toBeUndefined()
      await closers[0]!()
    }
    finally {
      await rm(evidenceDir, { recursive: true, force: true })
    }
  })

  it('never connects when the server closes before the load', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const evidenceDir = await enableSimMode()
    try {
      const { startup } = controlledStartup()
      fakeStartup = startup
      const { closers } = await edgePlugin()
      await closers[0]!()
      expect(startup.stop).toHaveBeenCalled()
      await new Promise(r => setTimeout(r, 20))
      expect(startEdgeIngestion).not.toHaveBeenCalled()
    }
    finally {
      await rm(evidenceDir, { recursive: true, force: true })
    }
  })

  it('without a database, connects at once with no reload (the seed loader fills the memory)', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const evidenceDir = await enableSimMode()
    try {
      const { closers } = await edgePlugin()
      await vi.waitFor(() => expect(startEdgeIngestion).toHaveBeenCalledOnce())
      expect(startEdgeIngestion.mock.calls[0]![0].reloadFromDatabase).toBeUndefined()
      await closers[0]!()
    }
    finally {
      await rm(evidenceDir, { recursive: true, force: true })
    }
  })
})
