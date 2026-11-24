import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { userScopeSchema, userSubParamsSchema } from '../../../../../shared/ola1-config'
import { usersView } from '../../../../utils/ola1-config'
import { auditChange, commitChanges, ola1Data, ola1State, requireFullScope } from '../../../../utils/ola1-data'

/**
 * Sets the point scope of one user. Roles come from the IdP and do not change here.
 * The scope applies from the next request of that user. The change writes an audit entry.
 * Only an administrator with every point can assign a scope: a partial scope cannot grow by itself.
 * Persist then apply: the scope and its audit entry commit together.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'ola1-users:admin')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { sub } = await getValidatedRouterParams(event, userSubParamsSchema.parse)
  const { pointScope } = await readValidatedBody(event, userScopeSchema.parse)
  const ds = await ola1Data()
  requireFullScope(ds, auth, event)
  // Known users: the actors of the history and the users with a session (P9 never creates a user).
  const view = usersView(ds, auth)
  const user = view.items.find(u => u.sub === sub)
  if (!user) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const active = new Set(ds.points.filter(p => ds.isActivated(p.id)).map(p => p.id))
  if (pointScope !== 'all' && pointScope.some(id => !active.has(id))) throw createError({ statusCode: 400, statusMessage: 'Unknown point' })
  const text = (scope: 'all' | string[]) => (scope === 'all' ? 'todos' : scope.join(',') || 'ninguno')
  const next = pointScope === 'all' ? 'all' : [...pointScope].sort()
  await commitChanges([
    { kind: 'scope.set', sub, scope: next },
    auditChange(event, auth, 'user_scope_update', { kind: 'user', id: sub }, `${text(user.pointScope)} -> ${text(next)}`),
  ])
  // Open streams of the user keep the old scope: close them. The browser reconnects with the new scope.
  for (const close of ola1State().streamClosers.get(sub) ?? []) close()
  return usersView(ds, auth)
})
