// Unit tests of the pure helpers of the SQL Server client (ADR 0025). No database needed.
import { describe, expect, it, vi } from 'vitest'
import { isTransientDbError, withDbRetry } from '../utils/db'

describe('isTransientDbError', () => {
  it.each([40613, 40197, 40501, 49918, 49919, 49920, 4060, 10928, 10929, 10053, 10054, 10060, 233])('treats the server error number %i as transient', (number) => {
    expect(isTransientDbError(Object.assign(new Error('x'), { number }))).toBe(true)
  })

  it.each(['ESOCKET', 'ETIMEOUT', 'ECLOSE', 'ECONNRESET'])('treats the tedious code %s as transient', (code) => {
    expect(isTransientDbError(Object.assign(new Error('x'), { code }))).toBe(true)
  })

  it('trusts the isTransient flag of a tedious connection error and looks at the cause', () => {
    expect(isTransientDbError(Object.assign(new Error('x'), { isTransient: true }))).toBe(true)
    expect(isTransientDbError(new Error('wrapper', { cause: Object.assign(new Error('x'), { code: 'ESOCKET' }) }))).toBe(true)
  })

  it.each([new Error('x'), Object.assign(new Error('x'), { number: 547 }), Object.assign(new Error('x'), { code: 'ELOGIN' }), null, undefined, 'ESOCKET', 233])('does not retry %o', (error) => {
    expect(isTransientDbError(error)).toBe(false)
  })
})

describe('withDbRetry', () => {
  const transient = () => Object.assign(new Error('x'), { code: 'ETIMEOUT' })

  it('returns the result without a retry', async () => {
    const fn = vi.fn().mockResolvedValue('ok')
    expect(await withDbRetry(fn)).toBe('ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('retries a transient error with a growing delay', async () => {
    vi.useFakeTimers()
    try {
      const fn = vi.fn().mockRejectedValueOnce(transient()).mockRejectedValueOnce(transient()).mockResolvedValue('ok')
      const result = withDbRetry(fn)
      await vi.advanceTimersByTimeAsync(199)
      expect(fn).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(fn).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(399)
      expect(fn).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(await result).toBe('ok')
      expect(fn).toHaveBeenCalledTimes(3)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('gives up after the attempts and rethrows the last error', async () => {
    const fn = vi.fn().mockRejectedValue(transient())
    await expect(withDbRetry(fn, { attempts: 2, baseDelayMs: 1 })).rejects.toThrow('x')
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('does not retry a permanent error', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('constraint'))
    await expect(withDbRetry(fn, { baseDelayMs: 1 })).rejects.toThrow('constraint')
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
