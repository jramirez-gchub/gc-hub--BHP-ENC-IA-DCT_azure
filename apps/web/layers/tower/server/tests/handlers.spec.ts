// Tests of every handler of the control tower API (ADR 0014): no session (401), no permission (403),
// object out of the point scope (404), invalid input (400) and the correct case.
// The cases are the rows of `handlers.cases.ts`. To add a handler, add a row there.
// This file checks the table against the handler sources. It needs no app and no store, so it has no hooks.
// The generated tests of each row are in handlers-rows-1/2/3.spec.ts; the special cases in handlers-more.spec.ts.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { fill, handlerFiles, routeOf } from '~~/server/tests/harness'
import { isMachineRequest } from '~~/server/utils/machine-routes'
import { HANDLER_CASES, MACHINE_HANDLER_CASES } from './handlers.cases'
import { API_DIR } from './handlers.shared'

describe('coverage of the control tower handlers', () => {
  const files = handlerFiles(API_DIR)

  it('has exactly one row of cases per handler file', () => {
    expect([...HANDLER_CASES, ...MACHINE_HANDLER_CASES].map(row => row.file).sort()).toEqual(files)
  })

  it.each(MACHINE_HANDLER_CASES)('$file: a machine handler authenticates first and has its own spec', async (row) => {
    const source = await readFile(join(API_DIR, row.file), 'utf8')
    const first = /defineEventHandler\(async \(event\)(?::[^=]+)? => \{\s+(\w+)\(event\)/.exec(source)
    expect(first?.[1], 'the token check must be the first instruction').toBe(row.auth)
    expect(source).not.toMatch(/requirePermission|pointScope\(/)
    expect(existsSync(fileURLToPath(new URL(row.spec, import.meta.url)))).toBe(true)
    // The session middleware skips exactly this route (server/utils/machine-routes.ts).
    const route = routeOf(row.file)
    expect(isMachineRequest(route.method.toUpperCase(), fill(route.path, { findingId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c', requestId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c', releaseId: '3f2b8c1e-5a7d-4e9b-8c3a-1d2e3f4a5b6c', kind: 'clip', name: 'sim-edge-0.2.0.tar' }))).toBe(true)
  })

  it('has no session handler on a machine route', () => {
    for (const row of HANDLER_CASES) {
      const route = routeOf(row.file)
      expect(route.path.startsWith('/api/edge/'), row.file).toBe(false)
    }
  })

  it.each(HANDLER_CASES)('$file: the row matches the handler source', async (row) => {
    const source = await readFile(join(API_DIR, row.file), 'utf8')
    // apps/web/AGENTS.md section 3: the permission check is the first instruction of the handler.
    const first = /defineEventHandler\(async \(event\)(?::[^=]+)? => \{\s+(?:const auth = )?requirePermission\(event, '([\w:-]+)'\)/.exec(source)
    expect(first?.[1], 'requirePermission must be the first instruction').toBe(row.permission)
    if (/readValidatedBody|getValidatedQuery|getValidatedRouterParams/.test(source)) {
      expect(row.invalid, 'the handler validates input: the row needs an `invalid` request').toBeDefined()
    }
    // `audit(event, …)` alone, or `auditChange(event, …)` committed with the action (persist then apply).
    if (/\baudit(?:Change)?\(event/.test(source)) {
      expect(row.audit, 'the handler writes audit: the row needs the `audit` action').toBeDefined()
    }
    const usesScope = /pointScope\(|InScope\(|requireFullScope\(|hasFullScope\(/.test(source)
    expect(usesScope, 'scope "none" is only for handlers that do not use the point scope').toBe(row.scope !== 'none')
    if (row.scope === 'object') expect(row.outOfScope, 'scope "object" needs an `outOfScope` request').toBeDefined()
    if (row.scope === 'full') expect(row.partialStatus, 'scope "full" needs `partialStatus`').toBeDefined()
    if (row.scope === 'none') expect(row.scopeNote, 'scope "none" needs a `scopeNote`').toBeTruthy()
    if (row.auditInOk === false) expect(row.auditNote, '`auditInOk: false` needs an `auditNote`').toBeTruthy()
  })

  // AGENTS.md 5.3: every handler validates its query, also a handler without query parameters (`noQuerySchema`).
  it.each([...HANDLER_CASES, ...MACHINE_HANDLER_CASES])('$file: validates the query', async (row) => {
    const source = await readFile(join(API_DIR, row.file), 'utf8')
    expect(source).toMatch(/getValidatedQuery\(event, \w+\.parse\)/)
  })

  // The generated tests (401, 403, 404, 400, correct case, privacy) of each row run in 1 of 3 files: none may be lost.
  it.each([0, 1, 2])('runs the generated tests of the rows with index modulo 3 = %i', async (k) => {
    const source = await readFile(fileURLToPath(new URL(`./handlers-rows-${k + 1}.spec.ts`, import.meta.url)), 'utf8')
    expect(source).toContain(`describeHandlerRows(HANDLER_CASES.filter((_, i) => i % 3 === ${k}))`)
    expect(source).toMatch(/^useHandlerSuite\(\)$/m)
  })
})

describe('no example files (ADR 0020)', () => {
  const SERVER = fileURLToPath(new URL('..', import.meta.url))
  const sources = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && /\.ts$/.test(e.name) && !e.parentPath.split(/[\\/]/).includes('tests') && !/\.spec\.ts$/.test(e.name))
    .map(e => join(e.parentPath, e.name))

  it('has no server code that reads the old example files or the synthetic media', () => {
    const offenders = sources(SERVER).filter(file => /fixtures\/tower|fixturesDir|syntheticSource|syntheticMediaDir|tower-media|mockNow|datasetTime/.test(readFileSync(file, 'utf8')))
    expect(offenders).toEqual([])
  })
})
