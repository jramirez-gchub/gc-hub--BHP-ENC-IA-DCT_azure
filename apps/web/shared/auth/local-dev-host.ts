/**
 * True for host names that only exist on a development machine: localhost, 127.0.0.1
 * and `*.localhost` (RFC 6761 reserves this domain; public DNS never resolves it).
 */
export function isLocalDevHost(hostname: string): boolean {
  const name = hostname.toLowerCase()
  return name === 'localhost' || name === '127.0.0.1' || name.endsWith('.localhost')
}

/**
 * Plain HTTP to the IdP is allowed only if BOTH conditions are true (ADR 0010):
 * 1. The explicit flag `NUXT_OIDC_ALLOW_INSECURE_LOCAL_IDP=true` is set (default false).
 * 2. The issuer host is a local development host.
 * A host name check alone is not enough: inside a cluster, DNS search domains can
 * resolve `*.localhost` to a service that an attacker controls.
 */
export function allowsPlainHttpIssuer(issuer: URL, allowInsecureLocalIdp: boolean): boolean {
  return allowInsecureLocalIdp === true && issuer.protocol === 'http:' && isLocalDevHost(issuer.hostname)
}
