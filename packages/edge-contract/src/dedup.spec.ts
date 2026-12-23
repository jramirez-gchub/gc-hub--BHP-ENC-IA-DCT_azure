import { describe, expect, it } from 'vitest'
import { SeenSet, SequenceGapDetector } from './dedup.ts'

describe('SeenSet', () => {
  it('detects a repeated source and id, per source', () => {
    const set = new SeenSet()
    expect(set.seen('gchub/edge/P-01', 'a')).toBe(false)
    expect(set.seen('gchub/edge/P-01', 'a')).toBe(true)
    expect(set.seen('gchub/edge/P-02', 'a')).toBe(false)
  })

  it('is bounded: the oldest pair leaves first', () => {
    const set = new SeenSet(2)
    set.seen('s', '1')
    set.seen('s', '2')
    set.seen('s', '3')
    expect(set.size).toBe(2)
    expect(set.seen('s', '1')).toBe(false)
    expect(() => new SeenSet(0)).toThrow()
  })
})

describe('SequenceGapDetector', () => {
  it('reports first, in order, gap, duplicate and reordered', () => {
    const d = new SequenceGapDetector()
    expect(d.observe('a', 1)).toEqual({ kind: 'first', seq: 1 })
    expect(d.observe('a', 2)).toEqual({ kind: 'in_order', seq: 2 })
    expect(d.observe('a', 5)).toEqual({ kind: 'gap', seq: 5, expected: 3, missing: 2 })
    expect(d.observe('a', 5)).toEqual({ kind: 'duplicate', seq: 5 })
    expect(d.observe('a', 3)).toEqual({ kind: 'reordered', seq: 3, highest: 5 })
    expect(d.observe('a', 6)).toEqual({ kind: 'in_order', seq: 6 })
  })

  it('tracks each source apart', () => {
    const d = new SequenceGapDetector()
    d.observe('a', 10)
    expect(d.observe('b', 1)).toEqual({ kind: 'first', seq: 1 })
    expect(d.observe('a', 11)).toEqual({ kind: 'in_order', seq: 11 })
  })

  it('ignores sequence 0 and bad numbers without throwing', () => {
    const d = new SequenceGapDetector()
    expect(d.observe('a', 0).kind).toBe('ignored')
    expect(d.observe('a', -3).kind).toBe('ignored')
    expect(d.observe('a', Number.NaN).kind).toBe('ignored')
    expect(d.observe('a', 1.5).kind).toBe('ignored')
  })

  it('is bounded in the number of sources', () => {
    const d = new SequenceGapDetector(2)
    d.observe('a', 1)
    d.observe('b', 1)
    d.observe('c', 1)
    expect(d.observe('a', 7)).toEqual({ kind: 'first', seq: 7 })
  })
})
