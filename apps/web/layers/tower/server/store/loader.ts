// Start of the seed loader of this server process, WITHOUT a database (the unit tests): the history stays in memory and
// a new bundle of the simulator replaces the store. The plugin `tower-store.ts` starts it at boot; `towerData()` starts
// it on the first request too, so the handler tests do not need Nitro plugins.
// With a database the loader never starts: the startup imports the seed once (persistence/startup.ts, ADR 0025).
import { dbConfigured } from '~~/server/utils/db'
import { isProduction, seedStartDecision, sourceConfig } from './config'
import type { SeedLoader } from './seed'
import { seedLog, startSeedLoader } from './seed'
import { towerStore, swapTowerStore } from './store'

let loader: SeedLoader | null = null
let refusedLogged = false

/** Starts the seed loader once. Returns null when no seed folder is configured, in production, or with a database. */
export function ensureSeedLoader(): SeedLoader | null {
  if (loader) return loader
  if (dbConfigured()) return null
  const cfg = sourceConfig()
  const decision = seedStartDecision(cfg, { production: isProduction() })
  if (!decision.start) {
    if (decision.reason === 'production' && !refusedLogged) {
      refusedLogged = true
      seedLog('seed_refused', { reason: 'production', settings: 'NUXT_TOWER_SEED_DIR' })
    }
    return null
  }
  // The simulator rewrites the bundle at every start: a new complete bundle replaces the store (new history). The swap
  // closes the open SSE streams and forgets the evidence fetches of the old store (`onTowerStoreSwapped`).
  loader = startSeedLoader(towerStore(), { dir: cfg.seedDir, waitMs: cfg.seedWaitSeconds * 1000, onReplace: next => swapTowerStore(next) })
  return loader
}

/** Tests: forget the loader (the next call starts a new one). */
export function forgetSeedLoader(): void {
  loader?.stop()
  loader = null
}
