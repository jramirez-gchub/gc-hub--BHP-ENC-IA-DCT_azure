import { describe, expect, it } from 'vitest'
import { format, globToRegExp, loadImpactMap, selectAreas } from '../scripts/select-areas.ts'

const map = loadImpactMap()
const T = 'apps/web/layers/tower'
const pick = (...paths: string[]) => format(selectAreas(map, paths)).split('\n')[0]

describe('globToRegExp', () => {
  it.each([
    ['docs/**', 'docs/a/b.md', true],
    ['docs/**', 'docsx/a.md', false],
    ['*.md', 'README.md', true],
    ['*.md', 'docs/README.md', false],
    ['apps/web/**/tests/**', 'apps/web/server/tests/a.ts', true],
    ['apps/web/**/*.spec.ts', 'apps/web/a.spec.ts', true],
    [`${T}/app/pages/app/tower/points/[[]id[]].vue`, `${T}/app/pages/app/tower/points/[id].vue`, true],
    [`${T}/app/pages/app/tower/points/[[]id[]].vue`, `${T}/app/pages/app/tower/points/xidx.vue`, false],
  ])('%s matches %s: %s', (glob, path, expected) => {
    expect(globToRegExp(glob).test(path)).toBe(expected)
  })
})

describe('selectAreas', () => {
  it.each([
    [['docs/adr/0031.md', 'README.md'], 'areas=none'],
    [['apps/web/server/tests/api.spec.ts'], 'areas=none'],
    [['scripts/sim-e2e.sh', '.github/workflows/ci.yml'], 'areas=none'],
    [[`${T}/app/components/TowerTrace.vue`], 'areas=@p2'],
    // The finding dialog of P1 and P5 uses the decision bar of P2.
    [[`${T}/app/components/TowerDecisionBar.vue`], 'areas=@p1 @p2 @p5'],
    [[`${T}/app/pages/app/tower/points/[id].vue`, `${T}/app/pages/app/tower/reports.vue`], 'areas=@p5 @p8'],
    [[`${T}/server/api/tower/findings/[id]/decision.post.ts`], 'areas=@live @p1 @p2 @p5'],
    [[`${T}/app/components/TowerIncidentDialog.vue`], 'areas=@p4 @p5'],
    [['e2e/tests/p3-spatial.e2e.ts'], 'areas=@p3'],
    [['apps/simulator/src/world/types.ts'], 'areas=@live'],
    [[`${T}/app/components/TowerTopBar.vue`], 'areas=all'],
    [['apps/web/server/middleware/00.rate-limit.ts'], 'areas=all'],
    [['pnpm-lock.yaml'], 'areas=all'],
    [['e2e/fixtures/test.ts'], 'areas=all'],
    [[`${T}/server/store/store.ts`], 'areas=all'],
    [['carpeta-nueva/archivo.ts'], 'areas=all'],
    [['docs/a.md', `${T}/app/pages/app/tower/spatial.vue`, 'apps/web/package.json'], 'areas=all'],
    [[''], 'areas=none'],
  ])('%j selects %s', (paths, expected) => {
    expect(pick(...paths)).toBe(expected)
  })

  it('builds the grep of playwright from the tags', () => {
    expect(format({ kind: 'areas', areas: ['@p2', '@p5'] })).toBe('areas=@p2 @p5\ngrep=@p2\\b|@p5\\b\n')
    expect(format({ kind: 'all' })).toBe('areas=all\ngrep=\n')
  })
})
