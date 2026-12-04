/** Requests per client IP in a fixed window of 60 s. Only `api` is configurable (ADR 0031). */
export interface RateLimits { auth: number, api: number, edge: number }

export const RATE_LIMIT_WINDOW_SECONDS = 60
// edge: machine routes of the sim mode. Evidence (2 files per finding plus retries), snapshots (4 cameras every
// 30 s) and the relay hook (a few calls per live session) share it per client IP.
export const DEFAULT_RATE_LIMITS: RateLimits = { auth: 20, api: 300, edge: 240 }
/** Highest accepted value of the `api` limit (ADR 0031). */
export const MAX_API_RATE_LIMIT = 5000

/**
 * Limits from `runtimeConfig.rateLimit`. The `api` limit can only go up, from 300 to 5000: the browser tests of
 * `make up E2E=1` need more than 300 requests per minute from one IP. Any other value keeps 300. The `auth` and `edge`
 * limits are fixed.
 */
export function rateLimits(raw: unknown): RateLimits {
  const api = Number((raw as { api?: unknown } | undefined)?.api)
  const valid = Number.isInteger(api) && api >= DEFAULT_RATE_LIMITS.api && api <= MAX_API_RATE_LIMIT
  return { ...DEFAULT_RATE_LIMITS, api: valid ? api : DEFAULT_RATE_LIMITS.api }
}
