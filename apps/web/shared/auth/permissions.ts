// Role -> permission matrix. The only copy: the server checks it in every handler (requirePermission).
// Torre de Control HSS permissions: docs/dashboards/tower/05_roles_permisos.md.
export const PERMISSIONS = [
  'tower:read',
  'tower-findings:review',
  'tower-cameras:live',
  'tower-cameras:ptz',
  'tower-cameras:calibrate',
  'tower-evidence:export',
  'tower-evidence:preserve',
  'tower-incidents:write',
  'tower-reports:read',
  'tower-reports:schedule',
  'tower-config:write',
  'tower-users:admin',
  'tower-audit:read',
] as const
export type Permission = (typeof PERMISSIONS)[number]

const TOWER_VIEWER: readonly Permission[] = ['tower:read', 'tower-reports:read']
const TOWER_ANALYST: readonly Permission[] = [
  ...TOWER_VIEWER,
  'tower-findings:review',
  'tower-cameras:live',
  'tower-cameras:ptz',
  'tower-evidence:export',
  'tower-incidents:write',
]
const TOWER_ADMIN: readonly Permission[] = [
  ...TOWER_ANALYST,
  'tower-cameras:calibrate',
  'tower-evidence:preserve',
  'tower-reports:schedule',
  'tower-config:write',
  'tower-users:admin',
  'tower-audit:read',
]

const ROLE_PERMISSIONS: ReadonlyMap<string, readonly Permission[]> = new Map([
  ['admin', TOWER_ADMIN],
  ['analyst', TOWER_ANALYST],
  ['viewer', TOWER_VIEWER],
])

/** Unknown roles grant nothing (deny by default). A Map avoids prototype keys like "__proto__". */
export function permissionsFor(roles: readonly string[] | undefined): Permission[] {
  const result = new Set<Permission>()
  for (const role of roles ?? []) {
    for (const permission of ROLE_PERMISSIONS.get(role) ?? []) result.add(permission)
  }
  return [...result]
}
