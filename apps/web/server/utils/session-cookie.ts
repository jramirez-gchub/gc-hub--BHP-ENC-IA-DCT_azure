import type { H3Event } from 'h3'

/** Name of the session cookie of nuxt-auth-utils (`runtimeConfig.session.name`, `NUXT_SESSION_NAME`). */
export function sessionCookieName(): string {
  return (useRuntimeConfig().session as { name?: string } | undefined)?.name || 'nuxt-auth-session'
}

/**
 * True when the request sends a non-empty session cookie. Without it, the server must not read the session:
 * `getUserSession` (the session of `nuxt/server`) creates and seals a new session when there is no valid cookie, so a
 * read would give a session cookie to an anonymous client (AGENTS.md 5.1).
 */
export function hasSessionCookie(event: H3Event): boolean {
  return !!getCookie(event, sessionCookieName())
}
