/** Client of the control API. The session cookie is HttpOnly: the page never sees the token after login. */

export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {number} [retryAfter]
   */
  constructor(status, code, message, retryAfter = 0) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

/** @type {() => void} */
let onUnauthorized = () => {}

/** Point whose world the console shows (Fase 10). `null`: the first operating point of the simulator. */
let currentPoint = /** @type {string | null} */ (null)

/** Routes about the whole site: they take no point. */
const SITE_PATHS = ['/api/login', '/api/logout', '/api/points']

export function setPoint(pointId) {
  currentPoint = pointId
}

export function getPoint() {
  return currentPoint
}

/** Adds `point=<id>` to a world route of the API. */
export function withPoint(path) {
  if (currentPoint === null || SITE_PATHS.includes(path.split('?')[0])) return path
  return `${path}${path.includes('?') ? '&' : '?'}point=${encodeURIComponent(currentPoint)}`
}

/** Registers the function called when the server answers 401 on a protected route. */
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler
}

async function toError(response) {
  let code = 'error'
  let message = 'Error del servidor'
  try {
    const body = await response.json()
    code = body.error.code
    message = body.error.message
  }
  catch {
    // The body is not JSON: keep the generic error.
  }
  return new ApiError(response.status, code, message, Number(response.headers.get('Retry-After')) || 0)
}

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 */
async function send(method, path, body) {
  const init = { method, credentials: 'same-origin', headers: {} }
  if (method !== 'GET') {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body ?? {})
  }
  const response = await fetch(withPoint(path), init)
  if (!response.ok) {
    const error = await toError(response)
    if (response.status === 401 && path !== '/api/login') onUnauthorized()
    throw error
  }
  return response
}

const json = async (method, path, body) => (await send(method, path, body)).json()

/** Reads a raw RGBA frame. */
async function raw(path) {
  const response = await send('GET', path)
  const width = Number(response.headers.get('X-Frame-Width'))
  const height = Number(response.headers.get('X-Frame-Height'))
  const data = await response.arrayBuffer()
  if (!width || !height || data.byteLength !== width * height * 4) throw new ApiError(500, 'bad_frame', 'Cuadro no válido')
  return { width, height, data }
}

const seg = value => encodeURIComponent(String(value))

export const api = {
  login: token => json('POST', '/api/login', { token }),
  logout: () => json('POST', '/api/logout', {}),
  state: () => json('GET', '/api/state'),
  points: () => json('GET', '/api/points'),
  scenarios: () => json('GET', '/api/scenarios'),
  loadScenario: id => json('POST', '/api/scenario', { id }),
  sim: action => json('POST', `/api/sim/${action}`, {}),
  addCamera: config => json('POST', '/api/cameras', config),
  patchCamera: (id, patch) => json('PATCH', `/api/cameras/${seg(id)}`, patch),
  removeCamera: id => json('DELETE', `/api/cameras/${seg(id)}`, {}),
  ptz: (id, command) => json('POST', `/api/cameras/${seg(id)}/ptz`, command),
  personFlag: (id, flag, value) => json('POST', `/api/persons/${seg(id)}/flag`, { flag, value }),
  personGoto: (id, x, y) => json('POST', `/api/persons/${seg(id)}/goto`, { x, y }),
  personEnterZone: (id, zoneId) => json('POST', `/api/persons/${seg(id)}/enter-zone`, { zoneId }),
  vehicleGoto: (id, x, y) => json('POST', `/api/vehicles/${seg(id)}/goto`, { x, y }),
  look: (name, visibilityM) => json('POST', '/api/look', visibilityM === undefined ? { name } : { name, visibilityM }),
  findings: () => json('GET', '/api/findings'),
  cameraFrame: (id, width) => raw(`/api/cameras/${seg(id)}/frame.rgba?w=${width}`),
  /** @param {{ x: number, y: number, height: number, pan: number, tilt: number, hfov: number }} pose */
  viewFrame: (pose, width) => {
    const q = new URLSearchParams({
      x: pose.x.toFixed(2), y: pose.y.toFixed(2), height: pose.height.toFixed(2),
      pan: pose.pan.toFixed(2), tilt: pose.tilt.toFixed(2), hfov: pose.hfov.toFixed(2), w: String(width),
    })
    return raw(`/api/view.rgba?${q}`)
  },
  thumbnailUrl: id => withPoint(`/api/findings/${seg(id)}/thumbnail`),
  clipUrl: id => withPoint(`/api/findings/${seg(id)}/clip`),
  eventsUrl: () => withPoint('/api/events'),
}

const ERROR_TEXT = {
  unauthorized: 'La sesión terminó. Ingresa otra vez.',
  invalid_request: 'El valor no es válido.',
  invalid_argument: 'El valor no es válido.',
  not_found: 'No se encontró el objeto. Puede que ya no exista.',
  conflict: 'La acción no se puede hacer ahora.',
  limit: 'Se alcanzó el límite del simulador.',
  too_many_attempts: 'Demasiados intentos. Espera un momento.',
  forbidden_origin: 'La consola solo funciona desde su propia dirección.',
}

/** Spanish text for an error of the API. */
export function errorText(error) {
  if (error instanceof ApiError) return ERROR_TEXT[error.code] ?? 'El simulador rechazó la acción.'
  return 'No hay conexión con el simulador.'
}
