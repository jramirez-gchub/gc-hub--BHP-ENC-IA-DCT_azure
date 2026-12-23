import type { Permission } from '#shared/auth/permissions'
import { permissionsFor } from '#shared/auth/permissions'

/** UI-only permission check. The server always checks again (AGENTS.md 5.2). */
export function useCan() {
  const { user } = useUserSession()
  const permissions = computed(() => permissionsFor(user.value?.roles))
  const can = (permission: Permission) => permissions.value.includes(permission)
  return { can, permissions }
}
