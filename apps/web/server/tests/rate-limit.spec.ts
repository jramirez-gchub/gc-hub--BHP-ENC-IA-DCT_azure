import { describe, expect, it } from 'vitest'
import { DEFAULT_RATE_LIMITS, MAX_API_RATE_LIMIT, rateLimits } from '../utils/rate-limit'

// ADR 0031: only the `api` limit is configurable, and only up (300 to 5000). Production does not set it.
describe('rate limits', () => {
  it('keeps the defaults without configuration', () => {
    expect(rateLimits(undefined)).toEqual({ auth: 20, api: 300, edge: 240 })
    expect(rateLimits({})).toEqual(DEFAULT_RATE_LIMITS)
  })

  it('accepts a higher api limit up to the maximum', () => {
    expect(rateLimits({ api: 3000 }).api).toBe(3000)
    expect(rateLimits({ api: '3000' }).api).toBe(3000)
    expect(rateLimits({ api: MAX_API_RATE_LIMIT }).api).toBe(MAX_API_RATE_LIMIT)
  })

  it.each([299, 0, -1, 5001, 1e9, 300.5, 'abc', '', null, true])('keeps 300 for the invalid or lower value %s', (api) => {
    expect(rateLimits({ api }).api).toBe(300)
  })

  it('never changes the auth and edge limits', () => {
    expect(rateLimits({ api: 3000, auth: 9999, edge: 9999 })).toEqual({ auth: 20, api: 3000, edge: 240 })
  })
})
