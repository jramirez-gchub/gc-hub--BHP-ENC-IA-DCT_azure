import { z } from 'zod'

/**
 * Query of a route that reads no query parameter (AGENTS.md 5.3). Every handler validates its query: an unknown
 * parameter answers 400, like in the routes that have a query schema.
 */
export const noQuerySchema = z.strictObject({})

/** Largest page of a list (AGENTS.md 5.3). */
export const MAX_PAGE_SIZE = 100

/** `page` and `pageSize` of a paged list. `pageSize` is at most `MAX_PAGE_SIZE`. */
export const pageQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(MAX_PAGE_SIZE),
})
