import { describe, expect, it } from 'vitest'
import { declaredIds, matrixIds } from '../scripts/coverage.ts'

describe('requirement IDs of the browser tests', () => {
  it('exist in docs/requerimientos/ola1/matriz_trazabilidad.csv', () => {
    const known = new Set(matrixIds())
    const unknown = [...declaredIds().keys()].filter(id => !known.has(id))
    expect(unknown, 'req() uses an ID that the matrix does not have').toEqual([])
  })
})
