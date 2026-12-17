import { describe, expect, it } from 'vitest'
import { PERMISSIONS, permissionsFor } from './permissions'

describe('permissionsFor', () => {
  it('gives admin every permission', () => {
    expect(permissionsFor(['admin']).sort()).toEqual([...PERMISSIONS].sort())
  })

  it('gives viewer read only', () => {
    expect(permissionsFor(['viewer']).sort()).toEqual(['tower-reports:read', 'tower:read'])
  })

  it('gives analyst the control tower review and camera permissions, without admin ones', () => {
    const analyst = permissionsFor(['analyst'])
    expect(analyst).toEqual(expect.arrayContaining(['tower-findings:review', 'tower-cameras:ptz', 'tower-evidence:export']))
    for (const adminOnly of ['tower-cameras:calibrate', 'tower-evidence:preserve', 'tower-config:write', 'tower-users:admin', 'tower-audit:read', 'tower-reports:schedule']) {
      expect(analyst).not.toContain(adminOnly)
    }
  })

  // Expected role matrix.
  const VIEWER = ['tower:read', 'tower-reports:read']
  const ANALYST = [...VIEWER, 'tower-findings:review', 'tower-cameras:live', 'tower-cameras:ptz', 'tower-evidence:export', 'tower-incidents:write']
  const ADMIN = [...ANALYST, 'tower-cameras:calibrate', 'tower-evidence:preserve', 'tower-reports:schedule', 'tower-config:write', 'tower-users:admin', 'tower-audit:read']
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
