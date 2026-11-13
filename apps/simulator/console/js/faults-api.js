/** Client of the fault routes (Fase 7). Same session cookie as the rest of the console. */
import { ApiError, withPoint } from './api.js'

async function call(method, path, body) {
  const init = { method, credentials: 'same-origin', headers: {} }
  if (method !== 'GET') {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body ?? {})
  }
  const response = await fetch(withPoint(path), init)
  if (!response.ok) {
    let code = 'error'
    try {
      code = (await response.json()).error.code
    }
    catch {
      // Not JSON: keep the generic code.
    }
    throw new ApiError(response.status, code, 'Error del servidor')
  }
  return response.json()
}

const seg = value => encodeURIComponent(String(value))

export const faultsApi = {
  faults: () => call('GET', '/api/faults'),
  start: (id, params) => call('POST', `/api/faults/${seg(id)}/start`, params),
  stop: (id, params) => call('POST', `/api/faults/${seg(id)}/stop`, params ?? {}),
  stopAll: () => call('POST', '/api/faults/stop-all', {}),
  scripts: () => call('GET', '/api/guiones'),
  startScript: id => call('POST', `/api/guiones/${seg(id)}/start`, {}),
  stopScript: () => call('POST', '/api/guiones/stop', {}),
  reconciliation: () => call('GET', '/api/reconciliation'),
}

const FAULT_ERRORS = {
  conflict: 'La falla ya está activa o choca con otra que está activa.',
  unavailable: 'La falla no está disponible en este momento. Revisa el motivo en la tarjeta.',
  invalid_argument: 'Los parámetros no son válidos.',
  not_found: 'No se encontró la falla o el guion.',
}

/** Spanish text for an error of the fault routes. */
export function faultErrorText(error) {
  if (error instanceof ApiError) return FAULT_ERRORS[error.code] ?? 'El simulador rechazó la acción.'
  return 'No hay conexión con el simulador.'
}
