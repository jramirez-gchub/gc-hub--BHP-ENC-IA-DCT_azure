import type { H3Event } from 'h3'
import { requestIdOf } from './request-id'

type SecurityAction =
  | 'login_success'
  | 'login_failed'
  | 'logout'
  | 'unauthenticated'
  | 'permission_denied'
  | 'scope_denied'
  | 'origin_rejected'
  | 'session_revoked'
  | 'rate_limited'
  | 'edge_auth_failed'
  | 'edge_evidence_rejected'
  | 'relay_auth_failed'
  | 'relay_access_denied'
  | 'edge_snapshot_rejected'
  | 'request_body_rejected'
  | 'edge_storage_quota_exceeded'
  | 'edge_release_point_mismatch'
  | 'edge_release_artifact_mismatch'

/** Structured security event, with the correlation id of the request. Never include tokens, cookies or user content. */
export function logSecurity(event: H3Event, action: SecurityAction, data: Record<string, string | number | undefined> = {}) {
  console.info(JSON.stringify({
    type: 'security',
    action,
    requestId: requestIdOf(event),
    method: event.method,
    path: getRequestURL(event).pathname,
    ...data,
    at: new Date().toISOString(),
  }))
}
