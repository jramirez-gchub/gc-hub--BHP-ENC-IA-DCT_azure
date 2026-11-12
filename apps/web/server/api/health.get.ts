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

/** Dependency status for the /app page. Authenticated; returns no internal details. No database yet (ADR 0013). */
export default defineEventHandler(async () => {
  return { web: 'ok' as Status, cache: await check(() => valkey().ping()) }
})
