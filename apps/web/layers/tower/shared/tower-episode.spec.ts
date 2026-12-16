import { describe, expect, it } from 'vitest'
import { episodeText, fmtEpisodeDuration } from './tower-episode'

const base = { typeId: 'no_helmet' as const, capturedAt: '2026-12-15T16:05:00.000Z', closedAt: null, evidence: { clipSeconds: 0 } }

describe('fmtEpisodeDuration', () => {
  it('writes seconds, minutes with seconds, and hours with minutes', () => {
    expect(fmtEpisodeDuration(45)).toBe('45 s')
    expect(fmtEpisodeDuration(252)).toBe('4 min 12 s')
    expect(fmtEpisodeDuration(3 * 3600 + 5 * 60 + 9)).toBe('3 h 05 min')
  })
  it('rounds down and treats a bad value as 0 s', () => {
    expect(fmtEpisodeDuration(59.9)).toBe('59 s')
    expect(fmtEpisodeDuration(-3)).toBe('0 s')
    expect(fmtEpisodeDuration(Number.NaN)).toBe('0 s')
  })
})

describe('episodeText', () => {
  it('says how long a closed episode lasted, by type', () => {
    const closed = { ...base, closedAt: '2026-12-15T16:09:12.000Z' }
    expect(episodeText(closed)).toEqual({ kind: 'closed', seconds: 252, text: 'Sin casco durante 4 min 12 s' })
    expect(episodeText({ ...closed, typeId: 'no_vest' }).text).toBe('Sin chaleco durante 4 min 12 s')
    expect(episodeText({ ...closed, typeId: 'restricted_zone_entry' }).text).toBe('Episodio de 4 min 12 s')
  })
  it('shows the start of an open episode in the Santiago clock', () => {
    // 16:05 UTC is 13:05 in Santiago in December (UTC-3).
    expect(episodeText(base)).toEqual({ kind: 'open', text: 'Sin casco, en curso desde 13:05' })
    expect(episodeText({ ...base, typeId: 'restricted_zone_entry' }).text).toBe('En curso desde 13:05')
  })
  it('keeps the clip text for a point event and never writes "Clip de 0 s"', () => {
    expect(episodeText({ ...base, closedAt: base.capturedAt, evidence: { clipSeconds: 10 } })).toEqual({ kind: 'point', text: 'Clip de 10 s' })
    expect(episodeText({ ...base, closedAt: base.capturedAt }).text).toBe('Evento puntual')
    expect(episodeText({ ...base, evidence: { clipSeconds: 10 } }).text).toBe('Clip de 10 s')
  })
})
