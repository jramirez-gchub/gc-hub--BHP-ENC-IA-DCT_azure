import { noQuerySchema } from '#shared/http/query'

/** Current user and effective permissions (any authenticated user). */
export default defineEventHandler(async (event) => {
  const auth = event.context.auth!
  await getValidatedQuery(event, noQuerySchema.parse)
  return {
    user: { sub: auth.user.sub, name: auth.user.name, email: auth.user.email, roles: auth.user.roles },
    permissions: auth.permissions,
  }
})
