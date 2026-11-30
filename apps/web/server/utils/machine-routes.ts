// Machine endpoints: called by a device, not by a browser. They have their own authentication in the
// handler (a bearer token or a Basic credential) and no user session. The exception is exact path patterns
// and one method each. Adding a pattern here needs an ADR (apps/web/AGENTS.md section 3).
// Today: ADR 0018 (evidence upload of the edge), ADR 0019 (snapshot upload, relay hook) and ADR 0028 (download of a
// release artifact by the edge).
import type { H3Event } from 'h3'
// The machine routes exist only in the sim mode of the tower layer. Its pure check decides if the mode is on.
import { edgeModeActive } from '~~/layers/tower/server/edge/config'

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/** PUT /api/edge/v1/evidence/<lowercase uuid>/<thumbnail|clip>. */
const EDGE_EVIDENCE_UPLOAD = new RegExp(`^/api/edge/v1/evidence/${UUID}/(?:thumbnail|clip)$`)
/** PUT /api/edge/v1/snapshots/<lowercase uuid of the snapshot command>. */
const EDGE_SNAPSHOT_UPLOAD = new RegExp(`^/api/edge/v1/snapshots/${UUID}$`)
/** POST /api/edge/v1/relay/auth: external HTTP authentication of the media relay. */
const RELAY_AUTH = '/api/edge/v1/relay/auth'
/**
 * GET /api/edge/v1/releases/<lowercase uuid of the release>/artifacts/<artifact name> (ADR 0028). The name is the
 * `RELEASE_ARTIFACT_NAME` of the contract: lowercase letters, digits, `.`, `_` and `-`, starting with a letter or digit.
 * A dot segment (`.` or `..`) cannot match: a segment that starts with `.` is refused, and `/` is not in the set.
 */
const EDGE_RELEASE_ARTIFACT = new RegExp(`^/api/edge/v1/releases/${UUID}/artifacts/[a-z0-9][a-z0-9._-]{0,63}$`)

export type MachineRoute = 'evidence' | 'snapshot' | 'relay_auth' | 'release_artifact'

/**
 * The machine route of a method and a path, or null. Pure. `path` is compared byte for byte: it has no query, and
 * the patterns allow only `/`, lowercase letters, digits, `-` (and `.` and `_` inside an artifact name, never at its
 * start). A `\`, a `%`, a dot segment, a double slash, an upper-case letter or a trailing slash never match.
 */
export function machineRoute(method: string, path: string): MachineRoute | null {
  if (method === 'PUT' && EDGE_EVIDENCE_UPLOAD.test(path)) return 'evidence'
  if (method === 'PUT' && EDGE_SNAPSHOT_UPLOAD.test(path)) return 'snapshot'
  if (method === 'POST' && path === RELAY_AUTH) return 'relay_auth'
  if (method === 'GET' && EDGE_RELEASE_ARTIFACT.test(path)) return 'release_artifact'
  return null
}

/** True only for the evidence upload of the edge. Pure. */
export function isEdgeUploadRequest(method: string, path: string): boolean {
  return machineRoute(method, path) === 'evidence'
}

/** True for any machine route. Pure: it does not check the sim mode. Middlewares use `machineRequestOf`. */
export function isMachineRequest(method: string, path: string): boolean {
  return machineRoute(method, path) !== null
}

const withoutQuery = (url: string) => {
  const q = url.indexOf('?')
  return q === -1 ? url : url.slice(0, q)
}

/**
 * The paths of a request, without the query:
 * - `routed`: `event.path`, the path that the Nitro router matches (h3 decodes it, but does not resolve dot
 *   segments and keeps `\`);
 * - `raw`: the request target as the client sent it;
 * - `normalized`: the WHATWG URL pathname (`\` becomes `/`, dot segments resolved).
 * The three can differ. A security decision that skips a check must hold for all of them.
 */
export function requestPaths(event: H3Event): { routed: string, raw: string, normalized: string } {
  const routed = withoutQuery(event.path || '/')
  const raw = withoutQuery(event.node?.req?.originalUrl || event.node?.req?.url || routed)
  let normalized: string
  try {
    normalized = getRequestURL(event).pathname
  }
  catch {
    normalized = routed
  }
  return { routed, raw, normalized }
}

/** True when any path of the request is under the prefix (`/api/` or `/api`). Deny by default: the check runs. */
export function underPrefix(event: H3Event, prefix: '/api' | '/auth'): boolean {
  const { routed, raw, normalized } = requestPaths(event)
  return [routed, raw, normalized].some(path => path === prefix || path.startsWith(`${prefix}/`))
}

/**
 * The machine route of a request, or null. The session, origin and body-limit middlewares use it. The exception is
 * granted only when:
 * 1. the sim mode is on (`edgeModeActive()`); otherwise a machine path is like any other `/api` path (401);
 * 2. the routed path, the raw request target and the normalized path are the same string;
 * 3. that string is exactly one machine path, with its method.
 * The handler still checks the sim mode and its credential first (a second guard).
 */
export function machineRequestOf(event: H3Event): MachineRoute | null {
  if (!edgeModeActive()) return null
  const { routed, raw, normalized } = requestPaths(event)
  if (routed !== raw || routed !== normalized) return null
  return machineRoute(event.method, routed)
}
