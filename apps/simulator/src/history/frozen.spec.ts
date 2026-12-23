import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadFaena } from '../faena/load.ts'
import { generateHistory } from './generate.ts'
import { serializeSeedBundle } from './write.ts'

/** Frozen bundle of the app tests (`fixtures/seed`). Regenerate it with the command of its README. */
const FROZEN = { now: '2026-11-10T15:00:00-03:00', days: 30, seed: 1 } as const
const DIR = fileURLToPath(new URL('../../../../fixtures/seed/', import.meta.url))

describe('frozen seed bundle', () => {
  it('is byte-identical to what the generator gives today', async () => {
    const bundle = serializeSeedBundle(generateHistory({ faena: await loadFaena(), now: new Date(FROZEN.now), days: FROZEN.days, seed: FROZEN.seed }))
    const onDisk = readdirSync(DIR).filter(name => name !== 'README.md').sort()
    expect(onDisk).toEqual([...bundle.files.keys()].sort())
    for (const [name, text] of bundle.files) {
      // A failure here means the generator, the faena or a scenario changed: regenerate the bundle (fixtures/seed/README.md).
      expect(readFileSync(`${DIR}${name}`, 'utf8') === text, name).toBe(true)
    }
  })
})
