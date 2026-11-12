// Machine endpoints: called by a device, not by a browser. They have their own authentication in the
// handler (a bearer token) and no user session. The exception is one exact path pattern and one method.
// Adding a pattern here needs an ADR (apps/web/AGENTS.md section 3). Today: ADR 0018 (edge, sim mode).

/** PUT /api/edge/v1/evidence/<lowercase uuid>/<thumbnail|clip>. Nothing else matches. */
const EDGE_EVIDENCE_UPLOAD = /^\/api\/edge\/v1\/evidence\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:thumbnail|clip)$/

/**
 * True only for the evidence upload of the edge. `path` must be the normalized pathname of
 * `getRequestURL(event)` (dot segments and percent-encoded dots are resolved before the match).
 */
export function isEdgeUploadRequest(method: string, path: string): boolean {
  return method === 'PUT' && EDGE_EVIDENCE_UPLOAD.test(path)
}
