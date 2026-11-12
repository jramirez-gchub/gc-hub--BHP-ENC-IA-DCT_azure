import { describe, expect, it } from 'vitest'
import { PERMISSIONS, permissionsFor } from './permissions'

describe('permissionsFor', () => {
  it('gives admin every permission', () => {
    expect(permissionsFor(['admin']).sort()).toEqual([...PERMISSIONS].sort())
  })

  it('gives viewer read only', () => {
    expect(permissionsFor(['viewer']).sort()).toEqual(['ola1-reports:read', 'ola1:read'])
  })

  it('gives analyst the Ola 1 review and camera permissions, without admin ones', () => {
    const analyst = permissionsFor(['analyst'])
    expect(analyst).toEqual(expect.arrayContaining(['ola1-findings:review', 'ola1-cameras:ptz', 'ola1-evidence:export']))
    for (const adminOnly of ['ola1-evidence:preserve', 'ola1-config:write', 'ola1-users:admin', 'ola1-audit:read', 'ola1-reports:schedule']) {
      expect(analyst).not.toContain(adminOnly)
    }
  })

  // Expected role matrix.
  const VIEWER = ['ola1:read', 'ola1-reports:read']
  const ANALYST = [...VIEWER, 'ola1-findings:review', 'ola1-cameras:live', 'ola1-cameras:ptz', 'ola1-evidence:export', 'ola1-incidents:write']
  const ADMIN = [...ANALYST, 'ola1-evidence:preserve', 'ola1-reports:schedule', 'ola1-config:write', 'ola1-users:admin', 'ola1-audit:read']
  it.each([['viewer', VIEWER], ['analyst', ANALYST], ['admin', ADMIN]])('gives %s exactly its permissions', (role, expected) => {
    expect(permissionsFor([role]).sort()).toEqual([...expected].sort())
  })

  it('denies unknown roles and prototype keys', () => {
    expect(permissionsFor(['root', '__proto__', 'constructor', 'toString'])).toEqual([])
  })

  it('handles missing roles', () => {
    expect(permissionsFor(undefined)).toEqual([])
  })
})
