import { beforeEach, describe, expect, it, vi } from 'vitest'
import { destroySessionOnClear } from '../utils/session-clear'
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
