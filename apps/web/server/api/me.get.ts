/** Current user and effective permissions (any authenticated user). */
export default defineEventHandler((event) => {
  const auth = event.context.auth!
  return {
    user: { sub: auth.user.sub, name: auth.user.name, email: auth.user.email, roles: auth.user.roles },
    permissions: auth.permissions,
  }
})
