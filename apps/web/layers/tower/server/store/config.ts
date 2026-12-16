// Configuration of the data source of the tower layer (ADR 0020). This folder is not scanned by Nitro: nothing here
// becomes an auto-import of the handlers. Never log a value of this configuration: only the names of the settings.
//
// Sources of data (development only, both simulated):
// - the development seed (`NUXT_TOWER_SEED_DIR`): one month of history written by the simulator;
// - the live ingestion of the simulated edges (`NUXT_TOWER_EDGE_*`, server/edge/config.ts).
// Without any source the API answers 503. The server refuses to start with a source in production (tower-guard.ts).

export interface SourceConfig {
  /** Folder of the seed bundle. Empty: no seed. */
  seedDir: string
  /** At startup the app waits this long for `manifest.json` with `complete: true`. Then it starts empty and retries. */
  seedWaitSeconds: number
  /** Point scope of a user without a stored scope: `all` or empty (no point, deny by default). */
  defaultScope: 'all' | ''
  /** Deprecated. `NUXT_TOWER_MOCK` has no effect since ADR 0020. The guard still refuses it in production. */
  legacyMock: boolean
  /** Ids of the points that a real device feeds (`NUXT_TOWER_REAL_POINT_IDS`, comma separated). Default: `P-11`. */
  realPointIds: string[]
}

/** The real point of development: the `hss-edge` of a ZED Box (ADR 0033). */
export const DEFAULT_REAL_POINT_IDS: readonly string[] = ['P-11']

interface RawConfig {
  tower?: { seedDir?: unknown, seedWaitSeconds?: unknown, defaultScope?: unknown, mockDefaultScope?: unknown, mock?: unknown, realPointIds?: unknown }
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
// Nuxt parses "true" from the environment as a boolean. A string "true" counts too.
const flag = (value: unknown) => value === true || value === 'true'

export const DEFAULT_SEED_WAIT_SECONDS = 60

/** `P-11, P-12` -> `['P-11', 'P-12']`. Only well formed point ids count. An unset value gives the default. */
export function parseRealPointIds(value: unknown): string[] {
  if (typeof value !== 'string') return [...DEFAULT_REAL_POINT_IDS]
  return [...new Set(value.split(',').map(s => s.trim().toUpperCase()).filter(s => /^P-\d{2}$/.test(s)))]
}

/** Typed copy of `runtimeConfig.tower` (data source part), with defaults. */
export function sourceConfig(): SourceConfig {
  const raw = (useRuntimeConfig() as RawConfig).tower ?? {}
  const wait = Number(raw.seedWaitSeconds)
  // `NUXT_TOWER_DEFAULT_SCOPE` replaces `NUXT_TOWER_MOCK_DEFAULT_SCOPE`. The old name still works (deprecated).
  const scope = text(raw.defaultScope) || text(raw.mockDefaultScope)
  return {
    seedDir: text(raw.seedDir),
    seedWaitSeconds: Number.isInteger(wait) && wait >= 0 && wait <= 3600 ? wait : DEFAULT_SEED_WAIT_SECONDS,
    defaultScope: scope === 'all' ? 'all' : '',
    legacyMock: flag(raw.mock),
    realPointIds: parseRealPointIds(raw.realPointIds),
  }
}

export type SeedStartDecision
  = | { start: false, reason: 'disabled' }
    | { start: false, reason: 'production' }
    | { start: true }

/** Decides if the seed loader may start. Pure. Never in production: there is no flag to change this. */
export function seedStartDecision(cfg: Pick<SourceConfig, 'seedDir'>, env: { production: boolean }): SeedStartDecision {
  if (!cfg.seedDir) return { start: false, reason: 'disabled' }
  if (env.production) return { start: false, reason: 'production' }
  return { start: true }
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production'
}
