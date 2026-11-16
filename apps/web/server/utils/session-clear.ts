import { destroyServerSession } from './session-store'

/** The server session id of a cookie session, or null when the cookie has none. */
export function sessionIdOf(session: { secure?: { sid?: unknown } } | undefined): string | null {
  const sid = session?.secure?.sid
  return typeof sid === 'string' && sid ? sid : null
}

/**
 * `clear` hook of nuxt-auth-utils: runs on every `clearUserSession`, also in its own `DELETE /api/_auth/session`
 * route, which only expires the cookie. It destroys the server session of the cookie too, so the cookie cannot be
 * replayed until the TTL of Valkey (AGENTS.md 5.1). A cookie without a session id has nothing to destroy.
 */
export async function destroySessionOnClear(session: { secure?: { sid?: unknown } } | undefined): Promise<void> {
  const sid = sessionIdOf(session)
  if (sid) await destroyServerSession(sid)
}

/**
 * A new login over an active session (OIDC callback): the new cookie replaces the old one, so the server session of
 * the old cookie is destroyed too. Else a copy of the old cookie stays valid until the TTL of Valkey (AGENTS.md 5.1).
 */
export async function destroyReplacedSession(previous: { secure?: { sid?: unknown } } | undefined, newSid: string): Promise<void> {
  const sid = sessionIdOf(previous)
  if (sid && sid !== newSid) await destroyServerSession(sid)
}
