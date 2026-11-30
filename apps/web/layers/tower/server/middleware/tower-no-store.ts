// Torre de Control HSS responses carry operational and evidence data: no browser or proxy cache (ADR 0011).
// Handlers that set their own Cache-Control (media, CSV) keep the same "no-store" policy.
export default defineEventHandler((event) => {
  if (event.path.startsWith('/api/tower/')) setResponseHeader(event, 'Cache-Control', 'no-store')
})
