import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { destroyReplacedSession, destroySessionOnClear } from '../utils/session-clear'
import { destroyServerSession } from '../utils/session-store'

vi.mock('../utils/session-store', () => ({ destroyServerSession: vi.fn() }))

describe('destroySessionOnClear (clear hook of nuxt-auth-utils)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('destroys the server session of the cookie', async () => {
    await destroySessionOnClear({ secure: { sid: 'sid-1' } })
    expect(destroyServerSession).toHaveBeenCalledExactlyOnceWith('sid-1')
  })

  it.each([undefined, {}, { secure: {} }, { secure: { sid: '' } }, { secure: { sid: 42 } }])('does nothing without a valid session id (%j)', async (session) => {
    await destroySessionOnClear(session)
    expect(destroyServerSession).not.toHaveBeenCalled()
  })
})

describe('destroyReplacedSession (new login over an active session)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('destroys the server session of the previous cookie', async () => {
    await destroyReplacedSession({ secure: { sid: 'old-sid' } }, 'new-sid')
    expect(destroyServerSession).toHaveBeenCalledExactlyOnceWith('old-sid')
  })

  it('never destroys the new session', async () => {
    await destroyReplacedSession({ secure: { sid: 'same-sid' } }, 'same-sid')
    expect(destroyServerSession).not.toHaveBeenCalled()
  })

  it.each([undefined, {}, { secure: {} }, { secure: { sid: '' } }, { secure: { sid: 42 } }])('does nothing without a previous session id (%j)', async (previous) => {
    await destroyReplacedSession(previous, 'new-sid')
    expect(destroyServerSession).not.toHaveBeenCalled()
  })

  it('runs in the OIDC callback before the new cookie is written', () => {
    const source = readFileSync(new URL('../routes/auth/callback.get.ts', import.meta.url), 'utf8')
    const destroy = source.indexOf('await destroyReplacedSession(previous, sid)')
    expect(destroy).toBeGreaterThan(source.indexOf('hasSessionCookie(event) ? await getUserSession(event)'))
    expect(destroy).toBeLessThan(source.indexOf('await replaceUserSession('))
  })
})
