import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('.', import.meta.url))
// Determinism rule (AGENTS.md): no host clock and no unseeded random numbers in the world or the renderer.
const FORBIDDEN = [/Math\.random\s*\(/, /Date\.now\s*\(/, /new Date\(\s*\)/, /performance\.now\s*\(/]

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return sources(p)
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [p] : []
  })
}

describe('determinism rule', () => {
  it.each(['world', 'render', 'faena', 'history'])('src/%s uses no host clock and no Math.random', folder => {
    const files = sources(join(SRC, folder))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const re of FORBIDDEN) expect(re.test(text), `${file} matches ${re}`).toBe(false)
    }
  })
})
