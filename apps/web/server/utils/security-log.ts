import type { H3Event } from 'h3'

type SecurityAction =
  | 'login_success'
  | 'login_failed'
  | 'logout'
  | 'unauthenticated'
  | 'permission_denied'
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

/** Structured security event. Never include tokens, cookies or user content. */
export function logSecurity(event: H3Event, action: SecurityAction, data: Record<string, string | number | undefined> = {}) {
  console.info(JSON.stringify({
    type: 'security',
    action,
    method: event.method,
    path: getRequestURL(event).pathname,
    ...data,
    at: new Date().toISOString(),
  }))
}
