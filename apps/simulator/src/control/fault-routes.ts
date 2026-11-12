/** Routes of fault injection, fault scripts and reconciliation (Fase 7). Same rules as the other routes: strict input. */
import { z } from 'zod'
import { buildReconciliation } from '../faults/reconciliation.ts'
import { FaultError } from '../faults/types.ts'
import { ScriptError } from '../faults/scripts.ts'
import type { SimContext } from '../runtime/context.ts'
import { HttpError, parseWith } from './http.ts'
import type { Route } from './routes.ts'

const FAULT_ID = /^[a-z0-9_]{1,40}$/
const SCRIPT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const faultParam = z.strictObject({ id: z.string().regex(FAULT_ID) })
const scriptParam = z.strictObject({ id: z.string().regex(SCRIPT_ID) })
const noBody = z.strictObject({})

const p = (pattern: string): RegExp => new RegExp(`^${pattern}$`)

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new HttpError(409, 'unavailable', `${what} is not running`)
  return value
}

export function reconciliationOf(ctx: SimContext) {
  const edge = ctx.edge
  return buildReconciliation({
    findings: ctx.findings?.list() ?? [],
    tracker: need(ctx.delivery, 'the simulated edge'),
    droppedByPolicy: edge?.outboxDropped() ?? 0,
  })
}

export function buildFaultRoutes(): Route[] {
  return [
    {
      method: 'GET',
      pattern: p('/api/faults'),
      handle: async ({ ctx }) => {
        const faults = need(ctx.faults, 'the fault controller')
        return { ...faults.snapshot(), link: await faults.linkState(), edge: faults.edgeState() }
      },
    },
    {
      method: 'POST',
      pattern: p('/api/faults/stop-all'),
      handle: async ({ ctx, body }) => {
        parseWith(noBody, body)
        return { stopped: await need(ctx.faults, 'the fault controller').stopAll() }
      },
    },
    {
      method: 'POST',
      pattern: p('/api/faults/(?<id>[^/]+)/start'),
      handle: async ({ ctx, params, body }) => {
        const { id } = parseWith(faultParam, params)
        return { fault: await need(ctx.faults, 'the fault controller').start(id, body) }
      },
    },
    {
      method: 'POST',
      pattern: p('/api/faults/(?<id>[^/]+)/stop'),
      handle: async ({ ctx, params, body }) => {
        const { id } = parseWith(faultParam, params)
        await need(ctx.faults, 'the fault controller').stop(id, body)
        return { ok: true }
      },
    },
    {
      method: 'GET',
      pattern: p('/api/guiones'),
      handle: async ({ ctx }) => {
        const runner = need(ctx.scripts, 'the script runner')
        return { scripts: await runner.list(), status: runner.status() }
      },
    },
    {
      method: 'POST',
      pattern: p('/api/guiones/stop'),
      handle: async ({ ctx, body }) => {
        parseWith(noBody, body)
        const runner = need(ctx.scripts, 'the script runner')
        await runner.stop()
        return { status: runner.status() }
      },
    },
    {
      method: 'POST',
      pattern: p('/api/guiones/(?<id>[^/]+)/start'),
      handle: async ({ ctx, params, body }) => {
        const { id } = parseWith(scriptParam, params)
        parseWith(noBody, body)
        return { status: await need(ctx.scripts, 'the script runner').start(id) }
      },
    },
    { method: 'GET', pattern: p('/api/reconciliation'), handle: ({ ctx }) => reconciliationOf(ctx) },
  ]
}

/** Maps the errors of the fault layer to HTTP errors. */
export function faultHttpError(error: unknown): HttpError | null {
  if (error instanceof FaultError || error instanceof ScriptError) {
    const status = error.code === 'not_found' ? 404 : error.code === 'invalid_argument' ? 400 : 409
    return new HttpError(status, error.code, error.message)
  }
  return null
}
