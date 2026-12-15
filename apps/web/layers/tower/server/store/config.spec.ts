// Which points a real device feeds: only the configured list decides (never the data of a device).
import { describe, expect, it } from 'vitest'
import { DEFAULT_REAL_POINT_IDS, parseRealPointIds } from './config'

describe('parseRealPointIds', () => {
  it('defaults to P-11 when the setting is not a string', () => {
    expect(parseRealPointIds(undefined)).toEqual([...DEFAULT_REAL_POINT_IDS])
    expect(DEFAULT_REAL_POINT_IDS).toEqual(['P-11'])
  })
  it('reads a comma separated list, trims, upper-cases and drops duplicates and bad ids', () => {
    expect(parseRealPointIds(' p-11, P-12 ,P-11,xx,P-1')).toEqual(['P-11', 'P-12'])
  })
  it('an empty string means no real point', () => {
    expect(parseRealPointIds('')).toEqual([])
  })
})
