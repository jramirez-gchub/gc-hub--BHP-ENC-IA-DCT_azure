// Test helpers of the edge update (ADR 0028): a release catalog with artifact files in a temp folder.
// Only *.spec.ts files and the case table import this module. It never reaches a build (tests folder).
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import { resetReleaseCatalogCache } from '../edge/release-catalog'

/** Test bytes only: not a real artifact. */
export const SOFTWARE_BYTES = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7) % 256))
export const MODEL_BYTES = Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 13) % 256))
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export const SOFTWARE = 'sim-edge/0.2.0'
export const MODEL = 'epp-v1.4'
export const SOFTWARE_FILE = 'sim-edge-0.2.0.tar'
export const MODEL_FILE = 'epp-v1.4.onnx'

/** A valid publish body for the catalog of `useTestReleaseCatalog`. */
export const releaseBody = (pointIds: string[], extra: Record<string, unknown> = {}) => ({ pointIds, softwareVersion: SOFTWARE, modelVersion: MODEL, minBatteryPct: 40, reason: 'Versión de prueba del borde.', ...extra })

/**
 * Writes `catalog.json` and the 2 artifact files to a new temp folder, and points `tower.releaseDir` to it. Gives the
 * folder.
 */
export function useTestReleaseCatalog(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tower-releases-'))
  writeFileSync(join(dir, SOFTWARE_FILE), SOFTWARE_BYTES)
  writeFileSync(join(dir, MODEL_FILE), MODEL_BYTES)
  const catalog = {
    generatedAt: new Date().toISOString(),
    software: [
      { version: 'sim-edge/0.1.0', artifact: { name: 'sim-edge-0.1.0.tar', sha256: 'a'.repeat(64), bytes: 10 } },
      { version: SOFTWARE, artifact: { name: SOFTWARE_FILE, sha256: sha256(SOFTWARE_BYTES), bytes: SOFTWARE_BYTES.byteLength } },
    ],
    models: [
      { version: MODEL, artifact: { name: MODEL_FILE, sha256: sha256(MODEL_BYTES), bytes: MODEL_BYTES.byteLength } },
    ],
  }
  writeFileSync(join(dir, 'catalog.json'), JSON.stringify(catalog))
  testRuntimeConfig.tower.releaseDir = dir
  resetReleaseCatalogCache()
  return dir
}

/** No catalog: `tower.releaseDir` empty. */
export function clearTestReleaseCatalog(): void {
  testRuntimeConfig.tower.releaseDir = ''
  resetReleaseCatalogCache()
}
