import { noQuerySchema } from '#shared/http/query'
import { dbFault } from '../database/health'
import { dbPing } from '../utils/db'
import { valkey } from '../utils/valkey'

type Status = 'ok' | 'error'

async function check(fn: () => Promise<unknown>): Promise<Status> {
  try {
    await fn()
    return 'ok'
  }
  catch {
    return 'error'
  }
}

/**
 * Dependency status for the /app page. Authenticated; returns no internal details. The database check runs `SELECT 1`
 * through Kysely; an unset or unreachable database gives 'error' (ADR 0025). It is 'error' also while the ingestion is
 * stopped for a database failure (server/database/health.ts), even when the ping answers again before the recovery.
 */
export default defineEventHandler(async (event) => {
  await getValidatedQuery(event, noQuerySchema.parse)
  const db: Status = dbFault() ? 'error' : await check(dbPing)
  return { web: 'ok' as Status, cache: await check(() => valkey().ping()), db }
})
