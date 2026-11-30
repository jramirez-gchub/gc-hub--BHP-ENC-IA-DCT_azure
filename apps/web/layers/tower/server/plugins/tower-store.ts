// Store of the tower layer, started at boot so the data is in memory before the first request:
// - with a database (`NUXT_DATABASE_*`, ADR 0025): the startup checks the schema, imports the development seed once,
//   loads the store from the database and opens the gate of `towerData()` (persistence/startup.ts);
// - without one (the unit tests): the loader of the development seed keeps the history in memory (ADR 0020). Off
//   without NUXT_TOWER_SEED_DIR, and never in production (tower-guard.ts stops the server, `seedStartDecision` refuses
//   again).
// It runs in every server process: reviewed with server/tests/structure.spec.ts.
import { ensureTowerStartup } from '../persistence/startup'
import { sourceConfig } from '../store/config'
import { ensureSeedLoader } from '../store/loader'
import { seedLog } from '../store/seed'

export default defineNitroPlugin((nitroApp) => {
  if (sourceConfig().legacyMock) seedLog('mock_flag_ignored', { settings: 'NUXT_TOWER_MOCK', note: 'deprecated since ADR 0020' })
  const startup = ensureTowerStartup()
  if (startup) {
    nitroApp.hooks.hook('close', () => startup.stop())
    return
  }
  const loader = ensureSeedLoader()
  if (loader) nitroApp.hooks.hook('close', () => loader.stop())
})
