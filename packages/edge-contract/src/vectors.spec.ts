// Conformance vectors shared with the Python edge (apps/edge/tests/test_vectors.py). The real TypeScript contract
// gives the verdict of every vector, so a vector can never say something the contract does not.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateEvent, validateNdjson } from '../scripts/validate-events.ts'

interface Vector {
  name: string
  topic: string
  event: unknown
  valid: boolean
}

const folder = new URL('../vectors/', import.meta.url)
const files = readdirSync(folder).filter(name => name.endsWith('.json')).sort()

describe('conformance vectors', () => {
  it('has one file per message the edge sends', () => {
    expect(files).toEqual(['evidence.json', 'finding.json', 'health.json', 'inventory.json', 'observations.json', 'state.json', 'telemetry.json'])
  })

  for (const file of files) {
    const vectors = JSON.parse(readFileSync(new URL(file, folder), 'utf8')) as Vector[]

    describe(file, () => {
      it('has unique names and both verdicts', () => {
        expect(new Set(vectors.map(vector => vector.name)).size).toBe(vectors.length)
        expect(vectors.some(vector => vector.valid)).toBe(true)
        expect(vectors.some(vector => !vector.valid)).toBe(true)
      })

      for (const vector of vectors) {
        it(`${vector.valid ? 'accepts' : 'rejects'}: ${vector.name}`, () => {
          expect(validateEvent(vector.topic, vector.event).ok).toBe(vector.valid)
        })
      }
    })
  }
})

describe('validateNdjson', () => {
  const [valid] = (JSON.parse(readFileSync(new URL('state.json', folder), 'utf8')) as Vector[]).filter(vector => vector.valid)

  it('accepts a payload as text or as an object', () => {
    const text = [
      JSON.stringify({ topic: valid.topic, payload: JSON.stringify(valid.event) }),
      JSON.stringify({ topic: valid.topic, payload: valid.event }),
    ].join('\n')
    expect(validateNdjson(text, 'x')).toMatchObject({ failures: 0, total: 2 })
  })

  it('counts a bad line, a bad topic and a cloud topic as failures', () => {
    const text = [
      '{nope',
      JSON.stringify({ topic: 'gchub/v2/P-11/nope', payload: valid.event }),
      JSON.stringify({ topic: 'gchub/v2/P-11/cfg/zones', payload: valid.event }),
    ].join('\n')
    expect(validateNdjson(text, 'x')).toMatchObject({ failures: 3, total: 3 })
  })
})
