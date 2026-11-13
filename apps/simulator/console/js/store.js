/**
 * Shared state of the console and a tiny event bus.
 * @typedef {{ kind: 'camera' | 'person' | 'vehicle', id: string | number }} Selection
 * @typedef {{ type: 'add-camera' } | { type: 'goto', kind: 'person' | 'vehicle', id: number }} Armed
 */

export const store = {
  /** Last state of the server (world snapshot, running, scenario, active feeds). */
  state: /** @type {any} */ (null),
  /** Static ground data of the current scenario. */
  terrain: /** @type {any} */ (null),
  props: /** @type {any[]} */ ([]),
  terrainScenario: '',
  /** @type {Selection | null} */
  selection: null,
  /** @type {Armed | null} */
  armed: null,
  /** @type {any[]} */
  findings: [],
  /** False while the login view is shown: pollers stop. */
  authed: false,
  tab: 'map',
  /** Camera shown enlarged in the camera tab. */
  zoomCamera: /** @type {string | null} */ (null),
}

/** @type {Map<string, Set<(payload?: any) => void>>} */
const listeners = new Map()

/**
 * @param {string} event
 * @param {(payload?: any) => void} fn
 */
export function on(event, fn) {
  let set = listeners.get(event)
  if (!set) { set = new Set(); listeners.set(event, set) }
  set.add(fn)
}

export function emit(event, payload) {
  for (const fn of listeners.get(event) ?? []) fn(payload)
}

/** Stores a state of the server and drops a selection that no longer exists. */
export function setState(state) {
  store.state = state
  if (state.terrain) {
    store.terrain = state.terrain
    store.props = state.props ?? []
    store.terrainScenario = state.world.scenarioId
  }
  const sel = store.selection
  if (sel && !findSelected(sel)) {
    store.selection = null
    if (store.armed?.type === 'goto') store.armed = null
    emit('selection')
    emit('armed')
  }
  if (store.zoomCamera && !cameraById(store.zoomCamera)) {
    store.zoomCamera = null
    emit('zoom')
  }
  emit('state')
}

export function cameraById(id) {
  return store.state?.world.cameras.find(c => c.id === id) ?? null
}

/** @param {Selection} sel */
export function findSelected(sel) {
  const world = store.state?.world
  if (!world) return null
  if (sel.kind === 'camera') return world.cameras.find(c => c.id === sel.id) ?? null
  if (sel.kind === 'person') return world.persons.find(p => p.id === sel.id) ?? null
  return world.vehicles.find(v => v.id === sel.id) ?? null
}

/** @param {Selection | null} sel */
export function select(sel) {
  store.selection = sel
  if (store.armed?.type === 'goto' && !(sel && sel.id === store.armed.id && sel.kind === store.armed.kind)) store.armed = null
  emit('selection')
  emit('armed')
}

/** @param {Armed | null} armed */
export function arm(armed) {
  store.armed = armed
  emit('armed')
}

export function setTab(tab) {
  store.tab = tab
  emit('tab', tab)
}
