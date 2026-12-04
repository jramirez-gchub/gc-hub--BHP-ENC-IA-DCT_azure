import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadImpactMap, ruleOf } from '../scripts/select-areas.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const map = loadImpactMap()
const files = (dir: string): string[] => readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => relative(ROOT, join(entry.parentPath, entry.name)))

describe('impact map (ADR 0031)', () => {
  // Every screen file and every handler of the layer has its own rule: a new file must say which areas it changes.
  const screenFiles = [
    ...files('apps/web/layers/tower/app'),
    ...files('apps/web/layers/tower/server/api'),
  ].filter(path => !/\.spec\.ts$/.test(path))

  it.each(screenFiles)('%s has a rule of its own', (path) => {
    const rule = ruleOf(map, path)
    expect(rule, 'add the file to e2e/impact-map.json').toBeDefined()
    expect(rule?.fallback, 'the fallback rule of the server folder does not count: add the file to e2e/impact-map.json').toBeFalsy()
  })

  // Every declared area has at least one browser test: a selection never runs an empty set of tests.
  const testSources = files('e2e/tests').filter(path => path.endsWith('.e2e.ts')).map(path => readFileSync(join(ROOT, path), 'utf8'))
  it.each(map.areas)('area %s has at least one browser test', (area) => {
    expect(testSources.some(source => new RegExp(`tag: (?:\\[[^\\]]*)?'${area}'`).test(source)), `add a test with the tag ${area}`).toBe(true)
  })

  it('uses only the declared areas', () => {
    for (const rule of map.rules) {
      if (Array.isArray(rule.areas)) for (const area of rule.areas) expect(map.areas).toContain(area)
    }
  })
})
