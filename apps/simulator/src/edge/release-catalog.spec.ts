import { createHash } from 'node:crypto'
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RELEASE_ARTIFACT_NAME } from '@gchub/edge-contract'
import { artifactContent, prepareReleaseCatalog, RELEASE_CATALOG_FILE, releaseCatalogSchema } from './release-catalog.ts'
import { silentLogger, tempDir } from './test-support.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function dir(): string {
  const d = tempDir()
  dirs.push(d)
  return join(d, 'releases')
}

const NOW = new Date('2026-11-30T12:00:00.000Z')

describe('release catalog', () => {
  it('writes the agreed shape with the installed and the new versions, and files that match it', () => {
    const d = dir()
    const { catalog, written } = prepareReleaseCatalog({ dir: d, now: NOW, log: silentLogger() })
    expect(written).toBe(true)
    const stored: unknown = JSON.parse(readFileSync(join(d, RELEASE_CATALOG_FILE), 'utf8'))
    expect(releaseCatalogSchema.parse(stored)).toEqual(catalog)
    expect(Object.keys(stored as object)).toEqual(['generatedAt', 'software', 'models'])
    expect(catalog.generatedAt).toBe(NOW.toISOString())
    expect(catalog.software.map(s => [s.version, s.artifact.name, s.artifact.bytes])).toEqual([
      ['sim-edge/0.1.0', 'sim-edge-0.1.0.tar', 2 * 1024 * 1024],
      ['sim-edge/0.2.0', 'sim-edge-0.2.0.tar', 2 * 1024 * 1024],
    ])
    expect(catalog.models.map(s => [s.version, s.artifact.name, s.artifact.bytes])).toEqual([
      ['epp-v1.3', 'epp-v1.3.onnx', 1024 * 1024],
      ['epp-v1.4', 'epp-v1.4.onnx', 1024 * 1024],
    ])
    for (const item of [...catalog.software, ...catalog.models]) {
      expect(item.artifact.name).toMatch(RELEASE_ARTIFACT_NAME)
      const bytes = readFileSync(join(d, item.artifact.name))
      expect(bytes.length).toBe(item.artifact.bytes)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(item.artifact.sha256)
    }
    // Different artifacts have different content.
    expect(new Set([...catalog.software, ...catalog.models].map(i => i.artifact.sha256)).size).toBe(4)
  })

  it('is deterministic across folders and idempotent in one folder', () => {
    const a = dir()
    const b = dir()
    const first = prepareReleaseCatalog({ dir: a, now: NOW, log: silentLogger() }).catalog
    const other = prepareReleaseCatalog({ dir: b, now: new Date('2027-01-01T00:00:00.000Z'), log: silentLogger() }).catalog
    expect(other.software).toEqual(first.software)
    expect(other.models).toEqual(first.models)
    const mtime = statSync(join(a, RELEASE_CATALOG_FILE)).mtimeMs
    const again = prepareReleaseCatalog({ dir: a, now: new Date('2027-01-01T00:00:00.000Z'), log: silentLogger() })
    expect(again.written).toBe(false)
    expect(again.catalog.generatedAt).toBe(NOW.toISOString())
    expect(statSync(join(a, RELEASE_CATALOG_FILE)).mtimeMs).toBe(mtime)
    expect(artifactContent('epp-v1.4.onnx', 100)).toEqual(artifactContent('epp-v1.4.onnx', 100))
  })

  it('writes everything again when an artifact is damaged or the catalog is not the expected one', () => {
    const d = dir()
    const { catalog } = prepareReleaseCatalog({ dir: d, now: NOW, log: silentLogger() })
    const model = catalog.models[1]!.artifact
    const bytes = readFileSync(join(d, model.name))
    bytes[10] = (bytes[10] ?? 0) ^ 0xff
    writeFileSync(join(d, model.name), bytes)
    expect(prepareReleaseCatalog({ dir: d, now: NOW, log: silentLogger() }).written).toBe(true)
    expect(createHash('sha256').update(readFileSync(join(d, model.name))).digest('hex')).toBe(model.sha256)
    writeFileSync(join(d, RELEASE_CATALOG_FILE), '{"generatedAt":"2026-01-01T00:00:00.000Z","software":[],"models":[]}')
    expect(prepareReleaseCatalog({ dir: d, now: NOW, log: silentLogger() }).written).toBe(true)
  })
})
