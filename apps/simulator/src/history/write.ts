/**
 * Writes a history as a seed bundle (`seed` schemas of `@gchub/edge-contract`): one NDJSON file per collection, every
 * line validated with `seedLine`, then `manifest.json` with `complete: true` LAST (written to a temporary name and
 * renamed, so a reader never sees a complete manifest before the files are there).
 * The evidence recipes are private to the simulator: they go to a separate file OUTSIDE the seed folder.
 */
import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, isAbsolute } from 'node:path'
import { seed } from '@gchub/edge-contract'
import { isoUtc } from '../faena/time.ts'
import { findingRecipeSchema } from './types.ts'
import type { History, SeedManifest } from './types.ts'

type CountKey = seed.SeedFileSpec['key']

export interface SerializedBundle {
  /** File name -> content (NDJSON with a final newline, or the manifest JSON). */
  readonly files: ReadonlyMap<string, string>
  readonly manifest: SeedManifest
}

function rows(history: History, key: CountKey): readonly unknown[] {
  switch (key) {
    case 'inventory': return history.inventory
    case 'findings': return history.findings
    case 'observations': return history.observations
    case 'outages': return history.outages
    case 'telemetry': return history.telemetry
    case 'incidents': return history.incidents
    case 'maintenance': return history.maintenance
    case 'audit': return history.audit
    case 'health': return history.health
    case 'scopes': return history.scopes
  }
}

/** Serializes and validates every line. Throws `RangeError` on an invalid record or a file over its limit. */
export function serializeSeedBundle(history: History): SerializedBundle {
  const files = new Map<string, string>()
  const counts: Partial<Record<CountKey, number>> = {}
  for (const spec of seed.seedFiles) {
    const list = rows(history, spec.key)
    const text = list.length === 0 ? '' : `${list.map(record => seed.seedLine(spec.schema, record, spec.maxLineBytes)).join('\n')}\n`
    if (Buffer.byteLength(text, 'utf8') > spec.maxBytes) throw new RangeError(`${spec.name} is larger than its limit`)
    files.set(spec.name, text)
    counts[spec.key] = list.length
  }
  const manifest: SeedManifest = {
    seedVersion: seed.SEED_VERSION,
    // Deterministic: the bundle of the same inputs is the same, byte for byte.
    generatedAt: isoUtc(history.window.now),
    now: isoUtc(history.window.now),
    windowDays: history.window.days,
    seed: history.window.seed,
    timeZone: seed.SEED_TIME_ZONE,
    points: [...history.points],
    counts: {
      inventory: counts.inventory ?? 0,
      findings: counts.findings ?? 0,
      observations: counts.observations ?? 0,
      outages: counts.outages ?? 0,
      telemetry: counts.telemetry ?? 0,
      incidents: counts.incidents ?? 0,
      maintenance: counts.maintenance ?? 0,
      audit: counts.audit ?? 0,
      health: counts.health ?? 0,
      scopes: counts.scopes ?? 0,
    },
    complete: true,
  }
  const manifestText = `${seed.seedLine(seed.seedManifestSchema, manifest, seed.SEED_MAX_MANIFEST_BYTES)}\n`
  files.set(seed.SEED_MANIFEST_FILE, manifestText)
  return { files, manifest }
}

/**
 * Writes the bundle into `dir` (created when missing). Removes an old manifest first, writes every NDJSON file, then
 * the manifest last. Returns the manifest and the size of each file in bytes.
 */
export async function writeSeedBundle(dir: string, history: History): Promise<{ manifest: SeedManifest, bytes: Record<string, number> }> {
  const bundle = serializeSeedBundle(history)
  await mkdir(dir, { recursive: true })
  const manifestPath = join(dir, seed.SEED_MANIFEST_FILE)
  await rm(manifestPath, { force: true })
  const bytes: Record<string, number> = {}
  for (const [name, text] of bundle.files) {
    if (name === seed.SEED_MANIFEST_FILE) continue
    const tmp = join(dir, `.${name}.tmp`)
    await writeFresh(tmp, text, 0o644)
    await rename(tmp, join(dir, name))
    bytes[name] = Buffer.byteLength(text, 'utf8')
  }
  const manifestText = bundle.files.get(seed.SEED_MANIFEST_FILE) ?? ''
  const tmp = join(dir, `.${seed.SEED_MANIFEST_FILE}.tmp`)
  await writeFresh(tmp, manifestText, 0o644)
  await rename(tmp, manifestPath)
  bytes[seed.SEED_MANIFEST_FILE] = Buffer.byteLength(manifestText, 'utf8')
  return { manifest: bundle.manifest, bytes }
}

/** Writes a new temporary file: removes an old one first and never follows an existing link (`wx`). */
async function writeFresh(path: string, text: string, mode: number): Promise<void> {
  await rm(path, { force: true })
  await writeFile(path, text, { mode, flag: 'wx' })
}

/** Real path of an existing path, or of its nearest existing parent plus the rest (links resolved). */
async function realOrParent(path: string): Promise<string> {
  const absolute = resolve(path)
  try {
    return await realpath(absolute)
  } catch {
    const parent = dirname(absolute)
    return parent === absolute ? absolute : join(await realOrParent(parent), relative(parent, absolute))
  }
}

/** True when `path` is `dir` or inside it. */
export function isInside(path: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** NDJSON of the evidence recipes, one validated line per finding. */
export function serializeRecipes(history: History): string {
  return history.recipes.map(recipe => JSON.stringify(findingRecipeSchema.parse(recipe))).join('\n') + (history.recipes.length > 0 ? '\n' : '')
}

/**
 * Writes the private recipes file. Refuses a path inside the seed folder: the recipes never go to the cloud.
 */
export async function writeRecipes(path: string, history: History, seedDir: string): Promise<number> {
  if (isInside(path, seedDir)) throw new RangeError('the recipes file must be outside the seed folder')
  const text = serializeRecipes(history)
  await mkdir(dirname(path), { recursive: true })
  // Check again with links resolved: a symbolic link must not put the recipes inside the seed folder.
  if (isInside(await realOrParent(path), await realOrParent(seedDir))) throw new RangeError('the recipes file must be outside the seed folder')
  const tmp = `${path}.tmp`
  await writeFresh(tmp, text, 0o600)
  await rename(tmp, path)
  return Buffer.byteLength(text, 'utf8')
}
