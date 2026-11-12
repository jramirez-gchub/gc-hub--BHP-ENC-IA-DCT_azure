import type { Permission } from '#shared/auth/permissions'

declare module '#app' {
  interface PageMeta {
    title?: string
    permission?: Permission
  }
}

/** UX only: redirects. The server enforces authentication and permissions. */
export default defineNuxtRouteMiddleware((to) => {
  const { loggedIn } = useUserSession()
  if (to.path.startsWith('/app')) {
    if (!loggedIn.value) return navigateTo({ path: '/login', query: { returnTo: to.path } })
    const { can } = useCan()
    if (to.meta.permission && !can(to.meta.permission)) return navigateTo('/app')
  }
  if (to.path === '/login' && loggedIn.value) return navigateTo('/app')
})
