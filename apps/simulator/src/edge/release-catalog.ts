/**
 * Release catalog of the simulated site (edge update, ADR 0028). Development only.
 *
 * The simulator plays the software vendor: at startup, before the edges connect, it writes the artifacts of the
 * known releases and a `catalog.json` into `SIM_RELEASE_DIR` (volume `sim-releases`). The web app reads that folder
 * read-only: it offers these versions, publishes a signed `cfg/release` and serves the artifacts to the edges.
 *
 * Layout:
 *   <dir>/<artifact name>   deterministic bytes (software 2 MiB, models 1 MiB)
 *   <dir>/catalog.json      written last: {"generatedAt", "software": [{version, artifact}], "models": [{version, artifact}]}
 * An artifact is pseudo-random bytes derived only from its name (`artifactContent`): same name, same bytes,
 * same hash on every machine. A catalog that matches the expected one (and whose files are intact) is kept.
 */
import { createCipheriv, createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RELEASE_ARTIFACT_NAME } from '@gchub/edge-contract'
import { z } from 'zod'
import type { Logger } from '../runtime/context.ts'

export const RELEASE_CATALOG_FILE = 'catalog.json'
const MIB = 1024 * 1024

/** The versions the simulated vendor offers. The first of each list is the one the faena manifest reports at the start. */
export const RELEASE_VERSIONS = {
  software: [
    { version: 'sim-edge/0.1.0', name: 'sim-edge-0.1.0.tar', bytes: 2 * MIB },
    { version: 'sim-edge/0.2.0', name: 'sim-edge-0.2.0.tar', bytes: 2 * MIB },
  ],
  models: [
    { version: 'epp-v1.3', name: 'epp-v1.3.onnx', bytes: MIB },
    { version: 'epp-v1.4', name: 'epp-v1.4.onnx', bytes: MIB },
  ],
} as const

const artifactSchema = z.strictObject({
  name: z.string().regex(RELEASE_ARTIFACT_NAME),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().min(1),
})
const entrySchema = z.strictObject({ version: z.string().min(1).max(40), artifact: artifactSchema })
export const releaseCatalogSchema = z.strictObject({
  generatedAt: z.iso.datetime({ offset: true }),
  software: z.array(entrySchema).max(20),
  models: z.array(entrySchema).max(20),
})
export type ReleaseCatalog = z.infer<typeof releaseCatalogSchema>
export type CatalogEntry = z.infer<typeof entrySchema>

/**
 * Deterministic content of an artifact: the AES-256-CTR key stream (zero IV) of the key SHA-256(`gchub-sim-release:<name>`).
 * Pseudo-random, the same on every machine, and fast. Not a secret: anyone can compute it.
 */
export function artifactContent(name: string, bytes: number): Buffer {
  const key = createHash('sha256').update(`gchub-sim-release:${name}`).digest()
  const cipher = createCipheriv('aes-256-ctr', key, Buffer.alloc(16))
  return Buffer.concat([cipher.update(Buffer.alloc(bytes)), cipher.final()])
}

function entry(spec: { version: string, name: string, bytes: number }): { entry: CatalogEntry, content: Buffer } {
  const content = artifactContent(spec.name, spec.bytes)
  return {
    entry: { version: spec.version, artifact: { name: spec.name, sha256: createHash('sha256').update(content).digest('hex'), bytes: spec.bytes } },
    content,
  }
}

/** The expected entries (without `generatedAt`). Pure. */
export function expectedCatalog(): { software: CatalogEntry[], models: CatalogEntry[] } {
  return {
    software: RELEASE_VERSIONS.software.map(spec => entry(spec).entry),
    models: RELEASE_VERSIONS.models.map(spec => entry(spec).entry),
  }
}

function sha256File(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex')
  }
  catch {
    return null
  }
}

/** The stored catalog when it equals the expected one and every artifact file is intact, else `null`. */
function intactCatalog(dir: string, expected: { software: CatalogEntry[], models: CatalogEntry[] }): ReleaseCatalog | null {
  let stored: ReleaseCatalog
  try {
    stored = releaseCatalogSchema.parse(JSON.parse(readFileSync(join(dir, RELEASE_CATALOG_FILE), 'utf8')))
  }
  catch {
    return null
  }
  if (JSON.stringify({ software: stored.software, models: stored.models }) !== JSON.stringify(expected)) return null
  for (const item of [...expected.software, ...expected.models]) {
    const path = join(dir, item.artifact.name)
    try {
      if (statSync(path).size !== item.artifact.bytes) return null
    }
    catch {
      return null
    }
    if (sha256File(path) !== item.artifact.sha256) return null
  }
  return stored
}

function writeAtomic(path: string, content: Buffer | string): void {
  writeFileSync(`${path}.tmp`, content, { mode: 0o644 })
  renameSync(`${path}.tmp`, path)
}

export interface PrepareCatalogOptions {
  dir: string
  /** Time written into `generatedAt` of a new catalog. */
  now: Date
  log: Logger
}

/** Writes the artifacts and then `catalog.json`, unless an intact catalog is there. Returns the catalog and whether it was written. */
export function prepareReleaseCatalog(options: PrepareCatalogOptions): { catalog: ReleaseCatalog, written: boolean } {
  const expected = expectedCatalog()
  mkdirSync(options.dir, { recursive: true })
  const kept = intactCatalog(options.dir, expected)
  if (kept !== null) {
    options.log.info('release catalog kept', { software: kept.software.length, models: kept.models.length })
    return { catalog: kept, written: false }
  }
  for (const spec of [...RELEASE_VERSIONS.software, ...RELEASE_VERSIONS.models]) {
    writeAtomic(join(options.dir, spec.name), artifactContent(spec.name, spec.bytes))
  }
  const catalog: ReleaseCatalog = { generatedAt: options.now.toISOString(), ...expected }
  // Last: a reader that sees the catalog finds every artifact complete.
  writeAtomic(join(options.dir, RELEASE_CATALOG_FILE), `${JSON.stringify(catalog)}\n`)
  options.log.info('release catalog written', { software: catalog.software.length, models: catalog.models.length })
  return { catalog, written: true }
}
