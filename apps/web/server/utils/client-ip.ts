import type { H3Event } from 'h3'

/**
 * Client IP for rate limiting. X-Forwarded-For is trusted ONLY when the direct peer is a
 * configured proxy (NUXT_TRUSTED_PROXIES). Then the rightmost untrusted entry is the client.
 */
export function clientIp(event: H3Event): string {
  const peer = getRequestIP(event) ?? 'unknown'
  const trusted = new Set(
    String(useRuntimeConfig().trustedProxies ?? '').split(',').map(s => s.trim()).filter(Boolean),
  )
  if (!trusted.has(peer)) return peer
  const chain = (getRequestHeader(event, 'x-forwarded-for') ?? '').split(',').map(s => s.trim()).filter(Boolean)
  for (let i = chain.length - 1; i >= 0; i--) {
    const hop = chain[i]
    if (hop && !trusted.has(hop)) return hop
  }
  return peer
}
