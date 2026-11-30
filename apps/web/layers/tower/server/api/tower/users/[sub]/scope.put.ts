import { noQuerySchema } from '#shared/http/query'
import { requirePermission } from '~~/server/utils/authz'
import { userScopeSchema, userSubParamsSchema } from '../../../../../shared/tower-config'
import { usersView } from '../../../../utils/tower-config'
import { auditChange, towerData, towerState, requireFullScope, requireFullScopeNow, runAction, trackScopeChange } from '../../../../utils/tower-data'

/**
 * Sets the point scope of one user. Roles come from the IdP and do not change here.
 * The scope applies from the next request of that user. The change writes an audit entry.
 * Only an administrator with every point can assign a scope: a partial scope cannot grow by itself.
 * Persist then apply: the scope and its audit entry commit together, one change per user at a time (key
 * `scope:<sub>`). While the commit runs, every scope check of that user waits for it (`trackScopeChange`), so an action
 * of the user that is in a queue never commits with the old scope.
 */
export default defineEventHandler(async (event) => {
  const auth = requirePermission(event, 'tower-users:admin')
  await getValidatedQuery(event, noQuerySchema.parse)
  const { sub } = await getValidatedRouterParams(event, userSubParamsSchema.parse)
  const { pointScope } = await readValidatedBody(event, userScopeSchema.parse)
  const ds = await towerData()
  requireFullScope(ds, auth, event)
  // Known users: the actors of the history and the users with a session (P9 never creates a user).
  const known = () => usersView(ds, auth).items.find(u => u.sub === sub)
  if (!known()) throw createError({ statusCode: 404, statusMessage: 'Not found' })
  const active = new Set(ds.points.filter(p => ds.isActivated(p.id)).map(p => p.id))
  if (pointScope !== 'all' && pointScope.some(id => !active.has(id))) throw createError({ statusCode: 400, statusMessage: 'Unknown point' })
  const text = (scope: 'all' | string[]) => (scope === 'all' ? 'todos' : scope.join(',') || 'ninguno')
  const next = pointScope === 'all' ? 'all' : [...pointScope].sort()
  await runAction(`scope:${sub}`, async (commit) => {
    await requireFullScopeNow(ds, auth, event)
    // The scope of now for the text of the audit entry (another change may have committed while this one waited).
    const user = known()
    if (!user) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    await trackScopeChange(sub, commit([
      { kind: 'scope.set', sub, scope: next },
      auditChange(event, auth, 'user_scope_update', { kind: 'user', id: sub }, `${text(user.pointScope)} -> ${text(next)}`),
    ]))
  })
  // Open streams of the user keep the old scope: close them. The browser reconnects with the new scope.
  for (const close of towerState().streamClosers.get(sub) ?? []) close()
  return usersView(ds, auth)
})
