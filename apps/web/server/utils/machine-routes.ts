// Machine endpoints: called by a device, not by a browser. They have their own authentication in the
// handler (a bearer token or a Basic credential) and no user session. The exception is exact path patterns
// and one method each. Adding a pattern here needs an ADR (apps/web/AGENTS.md section 3).
// Today: ADR 0018 (evidence upload of the edge) and ADR 0019 (snapshot upload, relay hook).

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/** PUT /api/edge/v1/evidence/<lowercase uuid>/<thumbnail|clip>. */
const EDGE_EVIDENCE_UPLOAD = new RegExp(`^/api/edge/v1/evidence/${UUID}/(?:thumbnail|clip)$`)
/** PUT /api/edge/v1/snapshots/<lowercase uuid of the snapshot command>. */
const EDGE_SNAPSHOT_UPLOAD = new RegExp(`^/api/edge/v1/snapshots/${UUID}$`)
/** POST /api/edge/v1/relay/auth: external HTTP authentication of the media relay. */
const RELAY_AUTH = '/api/edge/v1/relay/auth'

export type MachineRoute = 'evidence' | 'snapshot' | 'relay_auth'

/**
 * The machine route of a request, or null. `path` must be the normalized pathname of `getRequestURL(event)`
 * (dot segments and percent-encoded dots are resolved before the match).
 */
export function machineRoute(method: string, path: string): MachineRoute | null {
  if (method === 'PUT' && EDGE_EVIDENCE_UPLOAD.test(path)) return 'evidence'
  if (method === 'PUT' && EDGE_SNAPSHOT_UPLOAD.test(path)) return 'snapshot'
  if (method === 'POST' && path === RELAY_AUTH) return 'relay_auth'
  return null
}

/** True only for the evidence upload of the edge. */
export function isEdgeUploadRequest(method: string, path: string): boolean {
  return machineRoute(method, path) === 'evidence'
}

/** True for any machine route: the session and origin middlewares skip it, the handler authenticates. */
export function isMachineRequest(method: string, path: string): boolean {
  return machineRoute(method, path) !== null
}
