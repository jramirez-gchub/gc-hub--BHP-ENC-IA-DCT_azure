/** Status code of a failed request (`useFetch` error or `$fetch` error), or null. */
export function loadErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null
  const e = error as { statusCode?: unknown, status?: unknown }
  const code = typeof e.statusCode === 'number' ? e.statusCode : e.status
  return typeof code === 'number' ? code : null
}

/** Short reason shown in the card. Fixed copy: never the message of the server. */
export function loadErrorReason(error: unknown): string {
  const status = loadErrorStatus(error)
  if (status === 503) return 'El servicio no está disponible.'
  if (status === 429) return 'Demasiadas solicitudes. Espera 1 minuto.'
  return 'El servidor no respondió.'
}
