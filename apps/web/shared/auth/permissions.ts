// Role -> permission matrix. The only copy: the server checks it in every handler (requirePermission).
// Ola 1 permissions: docs/dashboards/ola1/05_roles_permisos.md.
export const PERMISSIONS = [
  'ola1:read',
  'ola1-findings:review',
  'ola1-cameras:live',
  'ola1-cameras:ptz',
  'ola1-evidence:export',
  'ola1-evidence:preserve',
  'ola1-incidents:write',
  'ola1-reports:read',
  'ola1-reports:schedule',
  'ola1-config:write',
  'ola1-users:admin',
  'ola1-audit:read',
] as const
export type Permission = (typeof PERMISSIONS)[number]

const OLA1_VIEWER: readonly Permission[] = ['ola1:read', 'ola1-reports:read']
const OLA1_ANALYST: readonly Permission[] = [
  ...OLA1_VIEWER,
  'ola1-findings:review',
  'ola1-cameras:live',
  'ola1-cameras:ptz',
  'ola1-evidence:export',
  'ola1-incidents:write',
]
const OLA1_ADMIN: readonly Permission[] = [
  ...OLA1_ANALYST,
  'ola1-evidence:preserve',
  'ola1-reports:schedule',
  'ola1-config:write',
  'ola1-users:admin',
  'ola1-audit:read',
]

const ROLE_PERMISSIONS: ReadonlyMap<string, readonly Permission[]> = new Map([
  ['admin', OLA1_ADMIN],
  ['analyst', OLA1_ANALYST],
  ['viewer', OLA1_VIEWER],
])

/** Unknown roles grant nothing (deny by default). A Map avoids prototype keys like "__proto__". */
export function permissionsFor(roles: readonly string[] | undefined): Permission[] {
  const result = new Set<Permission>()
  for (const role of roles ?? []) {
    for (const permission of ROLE_PERMISSIONS.get(role) ?? []) result.add(permission)
  }
  return [...result]
}
