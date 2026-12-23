// Tests of the handler test harness itself (ADR 0014).
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import * as h3 from 'h3'
import { describe, expect, it } from 'vitest'
import { authFor, fill, routeOf } from './harness'

describe('routeOf', () => {
  it('converts a handler file path like Nitro', () => {
    expect(routeOf('tower/findings/index.get.ts')).toMatchObject({ method: 'get', path: '/api/tower/findings' })
    expect(routeOf('tower/findings/[id]/index.get.ts')).toMatchObject({ method: 'get', path: '/api/tower/findings/:id' })
    expect(routeOf('tower/findings/[id]/evidence/[kind].get.ts')).toMatchObject({ method: 'get', path: '/api/tower/findings/:id/evidence/:kind' })
    expect(routeOf('tower/zones/[id].delete.ts')).toMatchObject({ method: 'delete', path: '/api/tower/zones/:id' })
    expect(routeOf('tower/users/[sub]/scope.put.ts')).toMatchObject({ method: 'put', path: '/api/tower/users/:sub/scope' })
    expect(routeOf('files/[...path].ts')).toMatchObject({ method: 'all', path: '/api/files/**:path' })
    expect(routeOf('health.get.ts')).toMatchObject({ method: 'get', path: '/api/health' })
  })
})

describe('fill', () => {
  it('replaces and encodes the route params', () => {
    expect(fill('/api/tower/findings/:id/evidence/:kind', { id: 'a b', kind: 'image' })).toBe('/api/tower/findings/a%20b/evidence/image')
    expect(() => fill('/api/tower/points/:id')).toThrow('Missing route param "id"')
  })
})

describe('authFor', () => {
  it('gives the permissions of the real matrix, and none for an unknown role', () => {
    expect(authFor({ sub: 'u1', name: 'Uno', roles: ['viewer'] }).permissions).toEqual(['tower:read', 'tower-reports:read'])
    expect(authFor({ sub: 'u2', name: 'Dos', roles: ['root'] }).permissions).toEqual([])
  })
})

describe('h3 of the tests', () => {
  it('is the h3 copy of Nitro, and apps/web has no h3 dependency of its own', async () => {
    // nuxt -> @nuxt/nitro-server -> nitropack -> h3 (same chain as the alias of vitest.config.ts)
    const fromNuxt = createRequire(createRequire(import.meta.url).resolve('nuxt/package.json'))
    const fromNitroServer = createRequire(fromNuxt.resolve('@nuxt/nitro-server/package.json'))
    const fromNitro = createRequire(fromNitroServer.resolve('nitropack/package.json'))
    const nitroH3 = await import(/* @vite-ignore */ join(dirname(fromNitro.resolve('h3/package.json')), 'dist/index.mjs')) as typeof h3
    expect(h3.createApp).toBe(nitroH3.createApp)
    // A direct dependency would hold back the h3 patches of production (ADR 0014).
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as Record<string, Record<string, string> | undefined>
    expect(pkg.dependencies?.h3 ?? pkg.devDependencies?.h3).toBeUndefined()
  })
})
