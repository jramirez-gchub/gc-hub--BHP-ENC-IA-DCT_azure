import { describe, expect, it } from 'vitest'
import { loadErrorReason, loadErrorStatus } from './tower-load-error'

describe('loadErrorReason', () => {
  it('explains 503 and 429', () => {
    expect(loadErrorReason({ statusCode: 503 })).toBe('El servicio no está disponible.')
    expect(loadErrorReason({ status: 429 })).toBe('Demasiadas solicitudes. Espera 1 minuto.')
  })

  it('uses a generic reason for the rest, without the server message', () => {
    expect(loadErrorReason({ statusCode: 500, message: 'SELECT * FROM secrets' })).toBe('El servidor no respondió.')
    expect(loadErrorReason(null)).toBe('El servidor no respondió.')
  })
})

describe('loadErrorStatus', () => {
  it('reads statusCode or status', () => {
    expect(loadErrorStatus({ statusCode: 404 })).toBe(404)
    expect(loadErrorStatus({ status: 500 })).toBe(500)
    expect(loadErrorStatus('x')).toBeNull()
  })
})
