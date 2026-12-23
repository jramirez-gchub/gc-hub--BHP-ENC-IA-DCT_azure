/** "Cámaras": a preview of every camera of the point (about 4 fps per camera) and one enlarged camera. */
import { api } from './api.js'
import { byId, el } from './dom.js'
import { on, select, setTab, store } from './store.js'

/** Width to request for a canvas: its size on screen, in device pixels, rounded to 16 and bounded by the API. */
function matchWidth(canvas) {
  return () => {
    const px = canvas.clientWidth * (window.devicePixelRatio || 1)
    return Math.min(960, Math.max(160, Math.round((px || 480) / 16) * 16))
  }
}
const PERIOD_MS = 250

/** Draws a raw RGBA frame on a canvas. */
export function paintFrame(canvas, frame) {
  if (canvas.width !== frame.width || canvas.height !== frame.height) {
    canvas.width = frame.width
    canvas.height = frame.height
  }
  const ctx = canvas.getContext('2d')
  ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height), 0, 0)
}

/**
 * Polls one camera while `active()` returns true. Returns the function that stops the loop.
 * The next request starts only after the previous one ends, so slow frames never pile up.
 */
function poll(cameraId, width, canvas, active) {
  let stopped = false
  let timer = 0
  const tick = async () => {
    if (stopped) return
    const started = performance.now()
    if (active()) {
      try {
        paintFrame(canvas, await api.cameraFrame(cameraId, typeof width === 'function' ? width() : width))
      }
      catch {
        // A removed camera or a short outage: try again on the next period.
      }
    }
    if (stopped) return
    timer = window.setTimeout(tick, Math.max(0, PERIOD_MS - (performance.now() - started)))
  }
  void tick()
  return () => { stopped = true; window.clearTimeout(timer) }
}

export function initCameras() {
  const grid = byId('camera-grid')
  const empty = byId('camera-empty')
  const zoomBox = byId('camera-zoom')
  const zoomTitle = byId('camera-zoom-title')
  const zoomCanvas = byId('camera-zoom-canvas')
  /** @type {Map<string, { button: HTMLElement, caption: HTMLElement, stop: () => void }>} */
  const tiles = new Map()
  let stopZoom = () => {}
  let zoomId = null

  const visible = () => store.authed && store.tab === 'cameras' && !document.hidden

  function sync() {
    const cameras = store.state?.world.cameras ?? []
    const ids = new Set(cameras.map(c => c.id))
    for (const [id, tile] of tiles) {
      if (!ids.has(id)) { tile.stop(); tile.button.remove(); tiles.delete(id) }
    }
    for (const camera of cameras) {
      let tile = tiles.get(camera.id)
      if (!tile) {
        const canvas = el('canvas', { attrs: { 'aria-label': `Vista de ${camera.label}` } })
        const caption = el('span', { class: 'caption-info' })
        const button = el('button', {
          class: 'camera-tile',
          attrs: { type: 'button', 'aria-pressed': 'false' },
          on: { click: () => chooseCamera(camera.id) },
        }, canvas, el('span', { class: 'caption' }, el('strong', { text: camera.label }), caption))
        grid.append(button)
        tile = { button, caption, stop: poll(camera.id, matchWidth(canvas), canvas, visible) }
        tiles.set(camera.id, tile)
      }
      const selected = store.selection?.kind === 'camera' && store.selection.id === camera.id
      tile.button.setAttribute('aria-pressed', String(selected))
      tile.caption.textContent = camera.moving ? 'En movimiento' : `Campo ${camera.hfov.toFixed(0)}°`
    }
    empty.hidden = cameras.length > 0
    // Keep the grid in the order of the world. Move nodes only when the order changed (a move drops the focus).
    const wanted = cameras.map(c => tiles.get(c.id)?.button)
    const current = [...grid.children]
    if (wanted.some((node, i) => node !== current[i])) for (const node of wanted) if (node) grid.append(node)
  }

  function chooseCamera(id) {
    select({ kind: 'camera', id })
    store.zoomCamera = id
    syncZoom()
  }

  function syncZoom() {
    const id = store.zoomCamera
    if (id === zoomId) return
    stopZoom()
    stopZoom = () => {}
    zoomId = id
    zoomBox.hidden = id === null
    if (id === null) return
    const camera = store.state?.world.cameras.find(c => c.id === id)
    zoomTitle.textContent = camera ? `${camera.label} (${id})` : id
    stopZoom = poll(id, matchWidth(zoomCanvas), zoomCanvas, visible)
  }

  byId('camera-zoom-close').addEventListener('click', () => {
    store.zoomCamera = null
    syncZoom()
  })

  // Another view asks to enlarge a camera ("Ver en Cámaras").
  on('open-camera', id => {
    setTab('cameras')
    chooseCamera(id)
  })
  on('zoom', syncZoom)
  on('state', sync)
  on('selection', sync)
  on('tab', sync)
}
