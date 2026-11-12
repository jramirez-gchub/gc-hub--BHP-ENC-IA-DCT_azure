// Ola 1 responses carry operational and evidence data: no browser or proxy cache (ADR 0011).
// Handlers that set their own Cache-Control (media, CSV) keep the same "no-store" policy.
export default defineEventHandler((event) => {
  if (event.path.startsWith('/api/ola1/')) setResponseHeader(event, 'Cache-Control', 'no-store')
})
