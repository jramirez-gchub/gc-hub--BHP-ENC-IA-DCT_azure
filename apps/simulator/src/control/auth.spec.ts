import { describe, expect, it } from 'vitest'
import { checkCredentials, SESSION_LIFETIME_MS, SessionStore, sessionCookie, sessionIdOf } from './auth.ts'

const TOKEN = 'a-test-token-that-is-long-enough'

function store(max?: number): { sessions: SessionStore, advance: (ms: number) => void } {
  let now = 1_000_000
  return { sessions: new SessionStore(() => now, SESSION_LIFETIME_MS, max), advance: (ms) => { now += ms } }
}

describe('SessionStore', () => {
  it('accepts a new session, then rejects it after revoke', () => {
    const { sessions } = store()
    const id = sessions.create()
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(checkCredentials(TOKEN, undefined, `sim_session=${id}`, sessions)).toBe('ok')
    sessions.revoke(id)
    expect(checkCredentials(TOKEN, undefined, `sim_session=${id}`, sessions)).toBe('bad')
  })

  it('rejects a session after the 12 h server-side lifetime', () => {
    const { sessions, advance } = store()
    const id = sessions.create()
    advance(SESSION_LIFETIME_MS - 1)
    expect(sessions.valid(id)).toBe(true)
    advance(1)
    expect(sessions.valid(id)).toBe(false)
    expect(sessions.size).toBe(0)
  })

  it('gives each login a different id that does not contain the token', () => {
    const { sessions } = store()
    const a = sessions.create()
    const b = sessions.create()
    expect(a).not.toBe(b)
    expect(sessionCookie(a)).not.toContain(TOKEN)
    expect(sessionCookie(a)).toMatch(/HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200/)
  })

  it('is bounded: the oldest session is dropped when the store is full', () => {
    const { sessions } = store(3)
    const ids = [sessions.create(), sessions.create(), sessions.create(), sessions.create()]
    expect(sessions.size).toBe(3)
    expect(sessions.valid(ids[0] as string)).toBe(false)
    expect(sessions.valid(ids[3] as string)).toBe(true)
  })

  it('reports none without credentials and bad for an unknown cookie', () => {
    const { sessions } = store()
    expect(checkCredentials(TOKEN, undefined, undefined, sessions)).toBe('none')
    expect(checkCredentials(TOKEN, undefined, 'sim_session=abc', sessions)).toBe('bad')
    expect(sessionIdOf('x=1; sim_session=abc')).toBe('abc')
  })
})
