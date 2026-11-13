export type ErrorKind = 'not_found' | 'forbidden' | 'unauthorized' | 'generic'

export interface ErrorView {
  kind: ErrorKind
  /** Small label above the title. */
  eyebrow: string
  title: string
  description: string
}

/** Maps an HTTP status to the kind of error page. */
export function errorKindOf(statusCode: unknown): ErrorKind {
  if (statusCode === 404) return 'not_found'
  if (statusCode === 403) return 'forbidden'
  if (statusCode === 401) return 'unauthorized'
  return 'generic'
}

/**
 * Fixed copy per kind (Spanish, UI text). It never uses the message of the error:
 * that message can come from the server (AGENTS.md 5.6).
 */
export function errorViewOf(statusCode: unknown): ErrorView {
  const kind = errorKindOf(statusCode)
  switch (kind) {
    case 'not_found':
      return {
        kind,
        eyebrow: 'Error 404',
        title: 'Esta página no existe',
        description: 'Revisa la dirección. Si llegaste por un enlace, el recurso puede estar fuera de tu alcance.',
      }
    case 'forbidden':
      return {
        kind,
        eyebrow: 'Error 403',
        title: 'No tienes permiso para ver esta página',
        description: 'Tu rol no incluye esta pantalla. Pide el acceso a una persona administradora.',
      }
    case 'unauthorized':
      return {
        kind,
        eyebrow: 'Sesión terminada',
        title: 'Tu sesión terminó',
        description: 'Inicia sesión de nuevo para continuar.',
      }
    default:
      return {
        kind,
        eyebrow: typeof statusCode === 'number' && statusCode >= 500 ? `Error ${statusCode}` : 'Error',
        title: 'La aplicación tuvo un problema',
        description: 'Intenta de nuevo. Si el problema sigue, entrega el código de correlación al soporte.',
      }
  }
}

const CORRELATION_ID = /^[A-Za-z0-9-]{4,64}$/

function pick(source: unknown): string | null {
  if (!source || typeof source !== 'object') return null
  const record = source as Record<string, unknown>
  for (const key of ['correlationId', 'requestId']) {
    const value = record[key]
    if (typeof value === 'string' && CORRELATION_ID.test(value)) return value
  }
  return null
}

/**
 * Reads the correlation id that the server may attach to an error (`data.correlationId`, also one level deeper
 * for a failed `$fetch`). Only a short token of letters, digits and hyphens is shown. Anything else is ignored.
 */
export function correlationIdOf(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const data = (error as { data?: unknown }).data
  return pick(data) ?? pick((data as { data?: unknown } | null | undefined)?.data)
}
