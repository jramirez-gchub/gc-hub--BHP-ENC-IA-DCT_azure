import { destroyServerSession } from './session-store'

/**
 * `clear` hook of nuxt-auth-utils: runs on every `clearUserSession`, also in its own `DELETE /api/_auth/session`
 * route, which only expires the cookie. It destroys the server session of the cookie too, so the cookie cannot be
 * replayed until the TTL of Valkey (AGENTS.md 5.1). A cookie without a session id has nothing to destroy.
 */
export async function destroySessionOnClear(session: { secure?: { sid?: unknown } } | undefined): Promise<void> {
  const sid = session?.secure?.sid
  if (typeof sid === 'string' && sid) await destroyServerSession(sid)
}
