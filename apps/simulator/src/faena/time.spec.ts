import { describe, expect, it } from 'vitest'
import { isoUtc, localDayAt, localHour, localParts, zonedTime } from './time.ts'

// America/Santiago in 2026: UTC-3 until 2026-04-05 03:00Z, UTC-4 until 2026-09-06 04:00Z, then UTC-3 again.
describe('site local time', () => {
  it('reads the local hour, weekday and offset on both sides of a DST change', () => {
    expect(localParts(Date.parse('2026-09-06T03:30:00Z'))).toMatchObject({ day: 5, hour: 23, offsetMin: -240, weekday: 6 })
    expect(localParts(Date.parse('2026-09-06T04:00:00Z'))).toMatchObject({ day: 6, hour: 1, offsetMin: -180, weekday: 0 })
    expect(localHour(Date.parse('2026-11-10T18:30:00Z'))).toBe(15.5)
    expect(localHour(Date.parse('2026-07-10T18:30:00Z'))).toBe(14.5)
  })

  it('converts a local wall time to an instant, also in the gap and in the repeated hour', () => {
    expect(isoUtc(zonedTime(2026, 11, 10, 15))).toBe('2026-11-10T18:00:00Z')
    expect(isoUtc(zonedTime(2026, 7, 10, 15))).toBe('2026-07-10T19:00:00Z')
    // 00:30 of 2026-09-06 does not exist: it moves forward by the gap to 01:30 (UTC-3).
    expect(isoUtc(zonedTime(2026, 9, 6, 0, 30))).toBe('2026-09-06T04:30:00Z')
    // 23:30 of 2026-04-04 happens twice: the first instant (UTC-3).
    expect(isoUtc(zonedTime(2026, 4, 4, 23, 30))).toBe('2026-04-05T02:30:00Z')
  })

  it('moves by calendar days, not by 24 h, across a DST change', () => {
    const now = Date.parse('2026-09-08T15:00:00Z')
    expect(isoUtc(localDayAt(now, -5, 9))).toBe('2026-09-03T13:00:00Z')
    expect(isoUtc(localDayAt(now, -1, 9))).toBe('2026-09-07T12:00:00Z')
  })
})
