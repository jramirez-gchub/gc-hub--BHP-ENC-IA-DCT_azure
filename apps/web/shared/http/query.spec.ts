import { describe, expect, it } from 'vitest'
import { MAX_PAGE_SIZE, noQuerySchema, pageQuerySchema } from './query'

describe('query schemas', () => {
  it('accepts an empty query and rejects any parameter', () => {
    expect(noQuerySchema.safeParse({}).success).toBe(true)
    for (const query of [{ x: '1' }, { page: '1' }, { __proto__x: '1' }]) expect(noQuerySchema.safeParse(query).success).toBe(false)
  })

  it('pages with a default and a maximum page size', () => {
    expect(pageQuerySchema.parse({})).toEqual({ page: 1, pageSize: MAX_PAGE_SIZE })
    expect(pageQuerySchema.parse({ page: '2', pageSize: '10' })).toEqual({ page: 2, pageSize: 10 })
    for (const query of [{ pageSize: '101' }, { pageSize: '0' }, { page: '0' }, { page: 'a' }, { page: '1', x: '1' }]) {
      expect(pageQuerySchema.safeParse(query).success, JSON.stringify(query)).toBe(false)
    }
  })
})
