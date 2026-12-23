/**
 * Application users of the history: the test users of the development IdP (`infra/idp/login.html`).
 * The IdP gives `sub` = the user name of the login form and `name` = the `name` claim. The app derives the initials
 * from the first letters of the first 2 words of the name (`ola1-mock.ts`, `userRef`).
 * PRIVACY: these are application users (reviewers and actors), never workers of the site (PR-4).
 */

export type DevRole = 'admin' | 'analyst' | 'viewer'

export interface DevUser {
  sub: string
  name: string
  initials: string
  role: DevRole
  /** Points the user can see, or `all`. Same scope as the app gives the user. */
  scope: 'all' | readonly string[]
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase() ?? '').join('') || '?'
}

const user = (sub: string, name: string, role: DevRole, scope: DevUser['scope']): DevUser => ({ sub, name, initials: initials(name), role, scope })

export const DEV_USERS = {
  admin: user('admin', 'Ana Admin', 'admin', 'all'),
  analyst: user('analista', 'Andrés Analista', 'analyst', 'all'),
  viewer: user('lector', 'Laura Lectora', 'viewer', 'all'),
  specialist: user('u-analyst-03', 'Especialista HSS 01', 'analyst', ['P-01', 'P-02']),
} as const satisfies Record<string, DevUser>

export const ALL_DEV_USERS: readonly DevUser[] = Object.values(DEV_USERS)

/** Reference of a user as the seed stores it. */
export function userRef(u: DevUser): { sub: string, name: string, initials: string } {
  return { sub: u.sub, name: u.name, initials: u.initials }
}

export function inScope(u: DevUser, pointId: string): boolean {
  return u.scope === 'all' || u.scope.includes(pointId)
}

/** Analysts who may review findings of the point. */
export function reviewersOf(pointId: string): DevUser[] {
  return ALL_DEV_USERS.filter(u => u.role === 'analyst' && inScope(u, pointId))
}

/**
 * Lines of `scopes.ndjson`: the users with a partial scope. A user with every point gets no line: the app gives it
 * its default scope. The audit line `user_scope_update` of the history is only text: the app never reads a scope
 * from it.
 */
export function seedScopes(): { sub: string, pointScope: string[] }[] {
  return ALL_DEV_USERS.flatMap(u => (u.scope === 'all' ? [] : [{ sub: u.sub, pointScope: [...u.scope].sort() }]))
}
