import { dbConfigured } from '~~/server/utils/db'
import { edgeConfig } from '../edge/config'
import { sourceConfig } from '../store/config'

// ADR 0020: the development sources of the control tower data (the seed of the simulator and the live ingestion of the
// simulated edges) never run in production. The server stops at startup when one of them is set with
// NODE_ENV=production. There is no flag to allow it. `NUXT_TOWER_MOCK` has no effect since ADR 0020 and is still refused.
// ADR 0025 section 9: in production the database is the record of the data. The server does not start without its
// settings (only the names of the variables are in the error, never a value).
export default defineNitroPlugin(() => {
  if (process.env.NODE_ENV !== 'production') return
  if (!dbConfigured()) {
    throw new Error('NUXT_DATABASE_HOST, NUXT_DATABASE_NAME, NUXT_DATABASE_USER and NUXT_DATABASE_PASSWORD are required with NODE_ENV=production (ADR 0025).')
  }
  const source = sourceConfig()
  if (source.legacyMock) {
    throw new Error('NUXT_TOWER_MOCK=true is not allowed with NODE_ENV=production (ADR 0011, ADR 0020).')
  }
  if (source.seedDir) {
    throw new Error('NUXT_TOWER_SEED_DIR is not allowed with NODE_ENV=production (ADR 0020).')
  }
  // A default scope of every point is a development convenience. In production a user without a scope gets no point.
  if (source.defaultScope === 'all') {
    throw new Error('NUXT_TOWER_DEFAULT_SCOPE=all is not allowed with NODE_ENV=production (deny by default, ADR 0020).')
  }
  if (edgeConfig().enabled) {
    throw new Error('NUXT_TOWER_EDGE_ENABLED=true is not allowed with NODE_ENV=production (04_contrato_api.md §8).')
  }
})
