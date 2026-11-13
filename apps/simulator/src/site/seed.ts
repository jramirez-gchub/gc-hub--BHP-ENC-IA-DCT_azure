/**
 * Development seed at startup (Fase 10, ADR 0020): one month of history, written before the edges connect, plus the
 * private evidence recipes in memory (for `evidence.fetch`). A complete seed younger than `maxAgeMin` minutes with
 * the same seed and window is reused; the recipes are then generated again for its "now" (same input, same output).
 * The log carries counts, never contents.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { seed as seedContract } from '@gchub/edge-contract'
import type { Faena } from '../faena/load.ts'
import { DEFAULT_HISTORY_DAYS, generateHistory, writeSeedBundle } from '../history/index.ts'
import type { FindingRecipe, History } from '../history/index.ts'
import type { Logger } from '../runtime/context.ts'

export interface PreparedSeed {
  /** Recipes of the historical findings, by point and finding id. */
  readonly recipes: ReadonlyMap<string, ReadonlyMap<string, FindingRecipe>>
  /** Battery of the last telemetry sample of each operating point (the live edge goes on from it). */
  readonly batteryPct: ReadonlyMap<string, number>
  readonly reused: boolean
  readonly now: string
  readonly counts: Readonly<Record<string, number>>
}

export interface PrepareSeedOptions {
  faena: Faena
  dir: string
  /** 0: always write a new seed. */
  maxAgeMin: number
  seed: number
  now: Date
  days?: number
  log: Logger
}

async function reusable(options: PrepareSeedOptions, days: number): Promise<Date | null> {
  if (options.maxAgeMin <= 0) return null
  let text: string
  try {
    text = await readFile(join(options.dir, seedContract.SEED_MANIFEST_FILE), 'utf8')
  }
  catch {
    return null
  }
  const parsed = seedContract.parseSeedManifest(text)
  if (!parsed.ok || parsed.value.complete !== true) return null
  const manifest = parsed.value
  const age = options.now.getTime() - Date.parse(manifest.now)
  if (manifest.seed !== options.seed || manifest.windowDays !== days || !(age >= 0 && age < options.maxAgeMin * 60_000)) return null
  // A seed of an older generator has no `scopes.ndjson` (counts.scopes): write a new one, never reuse it.
  if (manifest.counts.scopes === undefined) return null
  return new Date(manifest.now)
}

function index(history: History): Pick<PreparedSeed, 'recipes' | 'batteryPct'> {
  const recipes = new Map<string, Map<string, FindingRecipe>>()
  for (const recipe of history.recipes) {
    let byId = recipes.get(recipe.pointId)
    if (byId === undefined) {
      byId = new Map()
      recipes.set(recipe.pointId, byId)
    }
    byId.set(recipe.findingId, recipe)
  }
  const batteryPct = new Map<string, number>()
  // Telemetry is sorted by time: the last sample of a point wins.
  for (const sample of history.telemetry) if (sample.batteryPct !== null) batteryPct.set(sample.pointId, sample.batteryPct)
  return { recipes, batteryPct }
}

export async function prepareSeed(options: PrepareSeedOptions): Promise<PreparedSeed> {
  const days = options.days ?? DEFAULT_HISTORY_DAYS
  const started = performance.now()
  const reuseAt = await reusable(options, days)
  const history = generateHistory({ faena: options.faena, now: reuseAt ?? options.now, days, seed: options.seed })
  let counts: Record<string, number>
  if (reuseAt === null) {
    const written = await writeSeedBundle(options.dir, history)
    counts = { ...written.manifest.counts }
  }
  else {
    counts = { findings: history.findings.length, observations: history.observations.length, telemetry: history.telemetry.length }
  }
  const now = new Date(history.window.now).toISOString()
  options.log.info(reuseAt === null ? 'seed written' : 'seed reused', { ...counts, recipes: history.recipes.length, ms: Math.round(performance.now() - started) })
  return { ...index(history), reused: reuseAt !== null, now, counts }
}
