/** Routes of the control API. Every input is validated with a strict schema before it reaches the world. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SimContext } from '../runtime/context.ts'
import { WorldError } from '../world/types.ts'
import type { World } from '../world/world.ts'
import { buildFaultRoutes, faultHttpError } from './fault-routes.ts'
import { sendFile } from './evidence.ts'
import { HttpError, parseWith, queryObject } from './http.ts'
import { PreviewRenderer } from './previews.ts'
import { describeScenario, listScenarios } from './scenarios.ts'
import * as S from './schemas.ts'

export interface RouteInput {
  ctx: SimContext
  req: IncomingMessage
  res: ServerResponse
  url: URL
  params: Record<string, string>
  /** Parsed JSON body of a write route. */
  body: unknown
}

/** A handler returns the JSON reply, or `null` when it already wrote the response. */
export type Handler = (input: RouteInput) => Promise<unknown> | unknown

export interface Route {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  pattern: RegExp
  handle: Handler
}

/** `withTerrain` adds the static ground data (extent, roads, props). The SSE stream leaves it out. */
export function stateOf(ctx: SimContext, withTerrain = false): Record<string, unknown> {
  const { simulation, feeds } = ctx
  return {
    ...(withTerrain ? { terrain: simulation.world.terrain, props: simulation.world.props } : {}),
    world: simulation.world.snapshot(),
    running: simulation.running,
    scenario: { id: simulation.scenario.id, title: simulation.scenario.title, point: simulation.scenario.point },
    pointId: pointOf(ctx),
    activeFeeds: feeds.activeCameras(),
    // The console hides the login and the logout button when no token is needed.
    authRequired: ctx.config.control.auth !== 'off',
  }
}

/** Area centroid of a polygon, or the mean of the vertices when the area is zero. */
export function centroid(polygon: readonly (readonly [number, number])[]): [number, number] {
  let area2 = 0
  let cx = 0
  let cy = 0
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i] as [number, number]
    const [xj, yj] = polygon[j] as [number, number]
    const cross = xj * yi - xi * yj
    area2 += cross
    cx += (xj + xi) * cross
    cy += (yj + yi) * cross
  }
  if (Math.abs(area2) > 1e-9) return [cx / (3 * area2), cy / (3 * area2)]
  const n = Math.max(1, polygon.length)
  return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n]
}

function sendRaw(res: ServerResponse, frame: { width: number, height: number, rgba: Buffer }): null {
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': frame.rgba.length,
    'X-Frame-Width': String(frame.width),
    'X-Frame-Height': String(frame.height),
  })
  res.end(frame.rgba)
  return null
}

const ok = { ok: true }

/** Point of the world of a context: fixed for a site point, the scenario point otherwise. */
function pointOf(ctx: SimContext): string {
  return ctx.point?.pointId ?? ctx.simulation.scenario.point
}
const p = (pattern: string): RegExp => new RegExp(`^${pattern}$`)

function requireWorldCamera(world: World, id: string): void {
  if (!world.getCamera(id)) throw new HttpError(404, 'not_found', 'camera not found')
}

export function buildRoutes(): Route[] {
  return [
    // ---- state and events (the SSE route is handled by the server) ----
    { method: 'GET', pattern: p('/api/state'), handle: ({ ctx }) => stateOf(ctx, true) },

    // ---- simulation ----
    { method: 'POST', pattern: p('/api/sim/start'), handle: ({ ctx, body }) => { parseWith(S.noBody, body); ctx.simulation.start(); return stateOf(ctx) } },
    { method: 'POST', pattern: p('/api/sim/pause'), handle: ({ ctx, body }) => { parseWith(S.noBody, body); ctx.simulation.pause(); return stateOf(ctx) } },
    {
      method: 'POST',
      pattern: p('/api/sim/step'),
      handle: ({ ctx, body }) => {
        parseWith(S.noBody, body)
        if (ctx.simulation.running) throw new HttpError(409, 'conflict', 'pause the simulation before a single step')
        ctx.simulation.stepOnce()
        return stateOf(ctx)
      },
    },
    { method: 'POST', pattern: p('/api/sim/reset'), handle: ({ ctx, body }) => { parseWith(S.noBody, body); ctx.simulation.reset(); return stateOf(ctx) } },
    {
      method: 'GET',
      pattern: p('/api/scenarios'),
      // Only the worlds of this point: the camera and zone ids of a world belong to its point.
      handle: async ({ ctx }) => ({
        scenarios: (await listScenarios(ctx.log)).filter(s => s.point === pointOf(ctx)).map(describeScenario),
        current: ctx.simulation.scenario.id,
      }),
    },
    {
      method: 'POST',
      pattern: p('/api/scenario'),
      handle: async ({ ctx, body }) => {
        const { id } = parseWith(S.scenarioBody, body)
        const scenario = (await listScenarios(ctx.log)).find(s => s.id === id && s.point === pointOf(ctx))
        if (!scenario) throw new HttpError(404, 'not_found', 'scenario not found')
        ctx.simulation.reset(scenario)
        return stateOf(ctx)
      },
    },

    // ---- cameras ----
    {
      method: 'POST',
      pattern: p('/api/cameras'),
      handle: ({ ctx, body }) => { ctx.simulation.world.addCamera(parseWith(S.cameraSchema, body)); return ok },
    },
    {
      method: 'PATCH',
      pattern: p('/api/cameras/(?<id>[^/]+)'),
      handle: ({ ctx, params, body }) => {
        const { id } = parseWith(S.cameraIdParam, params)
        ctx.simulation.world.updateCamera(id, parseWith(S.cameraPatchSchema, body))
        return ok
      },
    },
    {
      method: 'DELETE',
      pattern: p('/api/cameras/(?<id>[^/]+)'),
      handle: ({ ctx, params, body }) => {
        parseWith(S.noBody, body)
        ctx.simulation.world.removeCamera(parseWith(S.cameraIdParam, params).id)
        return ok
      },
    },
    {
      method: 'POST',
      pattern: p('/api/cameras/(?<id>[^/]+)/ptz'),
      handle: ({ ctx, params, body }) => {
        const { id } = parseWith(S.cameraIdParam, params)
        const cmd = parseWith(S.ptzBody, body)
        const world = ctx.simulation.world
        if (cmd.mode === 'continuous') world.ptzContinuous(id, cmd, cmd.timeoutSec)
        else if (cmd.mode === 'absolute') world.ptzAbsolute(id, cmd)
        else world.ptzStop(id)
        return ok
      },
    },
    {
      method: 'GET',
      pattern: p('/api/cameras/(?<id>[^/]+)/frame\\.rgba'),
      handle: ({ ctx, res, url, params }) => {
        const { id } = parseWith(S.cameraIdParam, params)
        const { w } = parseWith(S.frameQuery, queryObject(url))
        requireWorldCamera(ctx.simulation.world, id)
        return sendRaw(res, previewsOf(ctx).camera(ctx.simulation.world, id, w))
      },
    },
    {
      method: 'GET',
      pattern: p('/api/view\\.rgba'),
      handle: ({ ctx, res, url }) => {
        const { w, ...pose } = parseWith(S.viewQuery, queryObject(url))
        return sendRaw(res, previewsOf(ctx).view(ctx.simulation.world, pose, w))
      },
    },

    // ---- actors and ambient ----
    {
      method: 'POST',
      pattern: p('/api/persons/(?<id>[^/]+)/flag'),
      handle: ({ ctx, params, body }) => {
        const { id } = parseWith(S.actorIdParam, params)
        const { flag, value } = parseWith(S.flagBody, body)
        ctx.director?.hold(id)
        ctx.simulation.world.setPersonFlag(id, flag, value)
        return ok
      },
    },
    {
      method: 'POST',
      pattern: p('/api/persons/(?<id>[^/]+)/goto'),
      handle: ({ ctx, params, body }) => {
        const { id } = parseWith(S.actorIdParam, params)
        const { x, y } = parseWith(S.gotoBody, body)
        ctx.director?.hold(id)
        ctx.simulation.world.sendPersonTo(id, x, y)
        return ok
      },
    },
    {
      method: 'POST',
      pattern: p('/api/persons/(?<id>[^/]+)/enter-zone'),
      handle: ({ ctx, params, body }) => {
        const { id } = parseWith(S.actorIdParam, params)
        const { zoneId } = parseWith(S.enterZoneBody, body)
        const world = ctx.simulation.world
        const zone = world.zones.find(z => z.id === zoneId)
        if (!zone) throw new HttpError(404, 'not_found', 'zone not found')
        const [x, y] = centroid(zone.polygon)
        ctx.director?.hold(id)
        world.sendPersonTo(id, x, y)
        return ok
      },
    },
    {
      method: 'POST',
      pattern: p('/api/vehicles/(?<id>[^/]+)/goto'),
      handle: ({ ctx, params, body }) => {
        const { id } = parseWith(S.actorIdParam, params)
        const { x, y } = parseWith(S.gotoBody, body)
        ctx.simulation.world.sendVehicleTo(id, x, y)
        return ok
      },
    },
    {
      method: 'POST',
      pattern: p('/api/look'),
      handle: ({ ctx, body }) => {
        const { name, visibilityM } = parseWith(S.lookBody, body)
        ctx.director?.holdAmbient()
        ctx.simulation.world.setLook(name, visibilityM)
        return ok
      },
    },

    // ---- findings ----
    { method: 'GET', pattern: p('/api/findings'), handle: ({ ctx }) => ({ findings: ctx.findings ? [...ctx.findings.list()] : [] }) },
    {
      method: 'GET',
      pattern: p('/api/findings/(?<id>[^/]+)/(?<kind>thumbnail|clip)'),
      handle: async ({ ctx, req, res, params }) => {
        const { id } = parseWith(S.findingIdParam, { id: params.id })
        const kind = params.kind === 'clip' ? 'clip' : 'thumbnail'
        const store = ctx.findings
        if (!store?.get(id)) throw new HttpError(404, 'not_found', 'finding not found')
        const path = store.evidencePath(id, kind)
        if (path === null) throw new HttpError(404, 'not_found', 'evidence not available')
        await sendFile(req, res, path, kind === 'clip' ? 'video/mp4' : 'image/jpeg')
        return null
      },
    },

    // ---- faults, scripts and reconciliation (Fase 7) ----
    ...buildFaultRoutes(),
  ]
}

const rendererByContext = new WeakMap<SimContext, PreviewRenderer>()

function previewsOf(ctx: SimContext): PreviewRenderer {
  let renderer = rendererByContext.get(ctx)
  if (!renderer) {
    renderer = new PreviewRenderer()
    rendererByContext.set(ctx, renderer)
  }
  return renderer
}

/** Maps a thrown error to an HTTP error. Unknown errors become a generic 500. */
export function toHttpError(error: unknown): HttpError | null {
  if (error instanceof HttpError) return error
  const fault = faultHttpError(error)
  if (fault) return fault
  if (error instanceof WorldError) {
    const status = error.code === 'not_found' ? 404 : error.code === 'invalid_argument' ? 400 : 409
    return new HttpError(status, error.code, error.message)
  }
  return null
}
