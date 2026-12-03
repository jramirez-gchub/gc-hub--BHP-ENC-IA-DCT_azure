// Shared part of the handler tests (ADR 0014): the app, the hooks, the request helpers and the generated tests of
// each row of `handlers.cases.ts`. Vitest runs test files in parallel, so the rows are split over 3 files.
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { permissionsFor } from '#shared/auth/permissions'
import type { Permission } from '#shared/auth/permissions'
import { createHandlerApp, fill, request, routeOf } from '~~/server/tests/harness'
import type { TestFetch, TestResponse, TestUser } from '~~/server/tests/harness'
import { testRuntimeConfig } from '~~/server/tests/runtime-config'
import { findPersonFields } from '../../shared/tower-compute'
import { towerState } from '../utils/tower-data'
import type { CaseRequest, HandlerCase } from './handlers.cases'
import { SCOPED_POINTS, USERS } from './handlers.cases'
import { resetTowerState, resetTowerStore, writableTowerState } from './state'


export const API_DIR = fileURLToPath(new URL('../api', import.meta.url))
/**
 * The points that are not in the scope of the scoped test users (P-03 to P-10). The points without activation
 * (P-05 to P-10) are outside a partial scope too: a user sees only the points of the scope (05_roles_permisos.md §3).
 */
export const OUT_OF_SCOPE_POINT = /\bP-(?:0[3-9]|10)\b/

let fetch: TestFetch
/** The app of the real handlers. `useHandlerSuite()` builds it in `beforeAll`: call this in a test or a later hook. */
export function handlerFetch(): TestFetch {
  return fetch
}

/** Registers the hooks of a handler test file: the app, a fresh store and state per test, the default config. */
export function useHandlerSuite(): void {
beforeAll(async () => {
  // The handlers write security and audit log lines with console.info. Keep the test output clean.
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  fetch = (await createHandlerApp(API_DIR)).fetch
})

beforeEach(async () => {
  await resetTowerStore()
  resetTowerState()
  writableTowerState().scopes.set(USERS.scopedAdmin.sub, [...SCOPED_POINTS])
})

afterEach(() => {
  testRuntimeConfig.tower.defaultScope = 'all'
  testRuntimeConfig.tower.seedDir = SEED_DIR_DEFAULT
})
}

export const SEED_DIR_DEFAULT = testRuntimeConfig.tower.seedDir

export const has = (user: TestUser, permission: Permission) => permissionsFor(user.roles).includes(permission)
/** The role with the fewest permissions that has `permission`, with every point in scope. */
export function userWith(permission: Permission): TestUser {
  return [USERS.viewer, USERS.analyst, USERS.admin].find(user => has(user, permission))!
}
/** The role with the most permissions that does not have `permission`. */
export function userWithout(permission: Permission): TestUser {
  return [USERS.analyst, USERS.viewer, USERS.noRoles].find(user => !has(user, permission))!
}
/** A user with `permission` and a partial point scope (P-01 and P-02). */
export function scopedUserWith(permission: Permission): TestUser {
  return has(USERS.scopedAnalyst, permission) ? USERS.scopedAnalyst : USERS.scopedAdmin
}

export function send(row: HandlerCase, part: CaseRequest, as: TestUser | null): Promise<TestResponse> {
  const route = routeOf(row.file)
  return request(fetch, { method: route.method.toUpperCase(), path: fill(route.path, part.params), query: part.query, body: part.body, as })
}

/** Runs the `setup` of the row and then the correct request. */
export async function sendOk(row: HandlerCase, as: TestUser): Promise<TestResponse> {
  const call = (user: TestUser, method: string, path: string, body?: unknown) => request(fetch, { as: user, method, path, body })
  const changes = await row.ok.setup?.({ fetch, call, user: as })
  const part = { ...row.ok, ...changes }
  if (!row.ok.stream) return send(row, part, as)
  // An SSE response ends only when the stream closes: wait for the stream, then close it.
  const pending = send(row, part, as)
  await vi.waitFor(() => expect(towerState().streamClosers.get(as.sub)?.size).toBe(1))
  for (const close of towerState().streamClosers.get(as.sub) ?? []) close()
  return pending
}


export function describeHandlerRows(rows: readonly HandlerCase[]): void {
  describe.each(rows)('$file', (row) => {
    const okStatus = row.ok.status ?? 200

    it('answers 401 without a session', async () => {
      expect((await send(row, row.ok, null)).status).toBe(401)
    })

    it(`answers 403 without the permission ${row.permission}`, async () => {
      expect((await send(row, row.ok, userWithout(row.permission))).status).toBe(403)
    })

    it(`answers ${okStatus} in the correct case`, async () => {
      const user = userWith(row.permission)
      const res = await sendOk(row, user)
      expect(res.status).toBe(okStatus)
      row.ok.check?.(res)
      // PR-1: no response has data of a person.
      if (res.json !== undefined) expect([...findPersonFields(res.json)]).toEqual([])
      if (row.audit && row.auditInOk !== false) {
        const entry = towerState().audit.find(e => e.action === row.audit)
        expect(entry, `audit entry "${row.audit}"`).toBeDefined()
        expect(entry?.user.sub).toBe(user.sub)
      }
    })

    if (row.invalid) {
      it('answers 400 with invalid input', async () => {
        expect((await send(row, row.invalid!, userWith(row.permission))).status).toBe(400)
      })
    }

    if (row.scope === 'object') {
      it('answers 404 for an object out of the point scope, and works inside the scope', async () => {
        const user = scopedUserWith(row.permission)
        expect((await send(row, row.outOfScope!, user)).status).toBe(404)
        expect((await sendOk(row, user)).status).toBe(okStatus)
      })
    }
    else if (row.scope === 'full') {
      it(`answers ${row.partialStatus} to a user with a partial point scope`, async () => {
        expect((await sendOk(row, scopedUserWith(row.permission))).status).toBe(row.partialStatus)
      })
    }
    else if (row.scope === 'filtered') {
      it('gives a user with a partial point scope no data of other points', async () => {
        const res = await sendOk(row, scopedUserWith(row.permission))
        expect(res.status).toBe(okStatus)
        expect(res.text).not.toMatch(OUT_OF_SCOPE_POINT)
      })
    }
  })
}
