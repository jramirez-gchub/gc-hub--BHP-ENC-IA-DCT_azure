import type { Permission } from '#shared/auth/permissions'

declare module '#app' {
  interface PageMeta {
    title?: string
    permission?: Permission
  }
}

/**
 * UX only: redirects and the 403 page. The server enforces authentication and permissions.
 * A user without the page permission sees the 403 error page (app/error.vue), not a silent redirect.
 */
export default defineNuxtRouteMiddleware((to) => {
  const { loggedIn } = useUserSession()
  if (to.path.startsWith('/app')) {
    if (!loggedIn.value) return navigateTo({ path: '/login', query: { returnTo: to.path } })
    const { can } = useCan()
    if (to.meta.permission && !can(to.meta.permission)) {
      return abortNavigation(createError({ statusCode: 403, statusMessage: 'Forbidden', fatal: true }))
    }
  }
  if (to.path === '/login' && loggedIn.value) return navigateTo('/app')
})
