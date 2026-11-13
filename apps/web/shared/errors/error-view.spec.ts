import { describe, expect, it } from 'vitest'
import { correlationIdOf, errorKindOf, errorViewOf } from './error-view'

describe('errorKindOf', () => {
  it('maps the known statuses', () => {
    expect(errorKindOf(404)).toBe('not_found')
    expect(errorKindOf(403)).toBe('forbidden')
    expect(errorKindOf(401)).toBe('unauthorized')
  })

  it('treats anything else as generic', () => {
    for (const status of [500, 503, 400, undefined, null, '404']) expect(errorKindOf(status)).toBe('generic')
  })
})

describe('errorViewOf', () => {
  it('uses the design copy', () => {
    expect(errorViewOf(404).title).toBe('Esta página no existe')
    expect(errorViewOf(403).title).toBe('No tienes permiso para ver esta página')
    expect(errorViewOf(500)).toMatchObject({ eyebrow: 'Error 500', title: 'La aplicación tuvo un problema' })
  })

  it('does not label a non-server status as a server error', () => {
    expect(errorViewOf(undefined).eyebrow).toBe('Error')
  })
})

describe('correlationIdOf', () => {
  it('reads the id from data and from nested fetch data', () => {
    expect(correlationIdOf({ data: { correlationId: '7f3a91c2' } })).toBe('7f3a91c2')
    expect(correlationIdOf({ data: { data: { requestId: 'abcd-1234' } } })).toBe('abcd-1234')
  })

  it('returns null when there is none', () => {
    expect(correlationIdOf(null)).toBeNull()
    expect(correlationIdOf({})).toBeNull()
    expect(correlationIdOf({ data: null })).toBeNull()
  })

  it('ignores values that are not a short token', () => {
    expect(correlationIdOf({ data: { correlationId: '<img src=x>' } })).toBeNull()
    expect(correlationIdOf({ data: { correlationId: 'a'.repeat(65) } })).toBeNull()
    expect(correlationIdOf({ data: { correlationId: 12345678 } })).toBeNull()
  })
})
