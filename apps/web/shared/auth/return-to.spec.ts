import { describe, expect, it } from 'vitest'
import { safeReturnTo } from './return-to'

describe('safeReturnTo', () => {
  it.each(['/app', '/app/tower', '/app/tower/alerts'])('accepts internal path %s', (path) => {
    expect(safeReturnTo(path)).toBe(path)
  })

  it.each([
    'https://evil.example',
    '//evil.example/app',
    '/app//evil.example',
    '/login',
    '/app/../admin',
    '/app?x=1',
    'javascript:alert(1)',
    undefined,
    42,
    `/app/${'a'.repeat(300)}`,
  ])('rejects %s', (value) => {
    expect(safeReturnTo(value)).toBe('/app')
  })
})
