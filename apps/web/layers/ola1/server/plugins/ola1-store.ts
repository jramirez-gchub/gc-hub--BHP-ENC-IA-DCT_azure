// Store of the Ola 1 layer (ADR 0020): starts the loader of the development seed at boot, so the history is in memory
// before the first request. Off without NUXT_OLA1_SEED_DIR, and never in production (ola1-guard.ts stops the server,
// `seedStartDecision` refuses again). It runs in every server process: reviewed with server/tests/structure.spec.ts.
import { sourceConfig } from '../store/config'
import { ensureSeedLoader } from '../store/loader'
import { seedLog } from '../store/seed'

export default defineNitroPlugin((nitroApp) => {
  if (sourceConfig().legacyMock) seedLog('mock_flag_ignored', { settings: 'NUXT_OLA1_MOCK', note: 'deprecated since ADR 0020' })
  const loader = ensureSeedLoader()
  if (loader) nitroApp.hooks.hook('close', () => loader.stop())
})
