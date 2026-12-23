/** "Vista libre 3D": a free camera over the world. The server renders each view (about 10 fps). */
import { api } from './api.js'
import { byId, clamp } from './dom.js'
import { paintFrame } from './cameras.js'
import { on, store } from './store.js'

const PERIOD_MS = 100
const D2R = Math.PI / 180

function homePose() {
  const e = store.terrain?.extent
  if (!e) return { x: 0, y: 0, height: 25, pan: 0, tilt: 25, hfov: 70 }
  return {
    x: (e.minX + e.maxX) / 2,
    y: e.minY + (e.maxY - e.minY) * 0.08,
    height: 25,
    pan: 0,
    tilt: 25,
    hfov: 70,
  }
}

export function initFreeView() {
  const canvas = byId('free-canvas')
  const readout = byId('free-readout')
  const quality = byId('free-quality')
  let pose = homePose()
  let homedFor = ''
  let dirty = true
  let inflight = false
  let lastRequest = 0
  let lastFrame = 0
  let dragging = null
  const keys = new Set()

  const active = () => store.authed && store.tab === 'free' && !document.hidden

  function goHome() {
    pose = homePose()
    homedFor = store.terrainScenario
    dirty = true
  }

  function normalizePan() {
    pose.pan = ((((pose.pan + 180) % 360) + 360) % 360) - 180
  }

  function updateReadout() {
    readout.textContent = `X ${pose.x.toFixed(0)} m · Y ${pose.y.toFixed(0)} m · altura ${pose.height.toFixed(0)} m · rumbo ${pose.pan.toFixed(0)}° · campo ${pose.hfov.toFixed(0)}°`
  }

  async function requestFrame() {
    inflight = true
    lastRequest = performance.now()
    dirty = false
    try {
      paintFrame(canvas, await api.viewFrame(pose, Number(quality.value)))
      lastFrame = performance.now()
    }
    catch {
      // Try again on the next period.
    }
    inflight = false
  }

  function move(dt) {
    const forward = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0)
    const side = (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0)
    const vertical = (keys.has('r') ? 1 : 0) - (keys.has('f') ? 1 : 0)
    if (forward === 0 && side === 0 && vertical === 0) return
    const speed = Math.max(8, pose.height * 1.2) * (keys.has('shift') ? 3 : 1)
    const yaw = pose.pan * D2R
    pose.x = clamp(pose.x + (Math.sin(yaw) * forward + Math.cos(yaw) * side) * speed * dt, -2000, 2000)
    pose.y = clamp(pose.y + (Math.cos(yaw) * forward - Math.sin(yaw) * side) * speed * dt, -2000, 2000)
    pose.height = clamp(pose.height + vertical * speed * 0.5 * dt, 1, 300)
    dirty = true
  }

  let previous = performance.now()
  function loop(now) {
    window.requestAnimationFrame(loop)
    const dt = Math.min(0.1, (now - previous) / 1000)
    previous = now
    if (!active()) return
    if (homedFor !== store.terrainScenario && store.terrain) goHome()
    move(dt)
    if (!inflight && (dirty || now - lastRequest >= PERIOD_MS)) void requestFrame()
    if (now - lastFrame < 1000) updateReadout()
  }
  window.requestAnimationFrame(loop)

  canvas.addEventListener('keydown', event => {
    const key = event.key.toLowerCase()
    if (['w', 'a', 's', 'd', 'r', 'f', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      keys.add(key)
      event.preventDefault()
    }
  })
  canvas.addEventListener('keyup', event => { keys.delete(event.key.toLowerCase()) })
  canvas.addEventListener('blur', () => keys.clear())
  window.addEventListener('blur', () => keys.clear())

  canvas.addEventListener('pointerdown', event => {
    canvas.focus()
    canvas.setPointerCapture(event.pointerId)
    dragging = { x: event.clientX, y: event.clientY }
    canvas.style.cursor = 'grabbing'
  })
  canvas.addEventListener('pointermove', event => {
    if (!dragging) return
    const rect = canvas.getBoundingClientRect()
    // Degrees per pixel from the field of view, so the scene follows the cursor.
    const perPixel = pose.hfov / Math.max(1, rect.width)
    pose.pan -= (event.clientX - dragging.x) * perPixel
    pose.tilt = clamp(pose.tilt - (event.clientY - dragging.y) * perPixel, -30, 89)
    normalizePan()
    dragging = { x: event.clientX, y: event.clientY }
    dirty = true
  })
  const endDrag = event => {
    dragging = null
    canvas.style.cursor = 'grab'
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
  }
  canvas.addEventListener('pointerup', endDrag)
  canvas.addEventListener('pointercancel', endDrag)
  canvas.style.cursor = 'grab'

  canvas.addEventListener('wheel', event => {
    event.preventDefault()
    // With Shift some browsers report the wheel on the horizontal axis.
    const delta = event.deltaY || event.deltaX
    if (event.shiftKey) pose.hfov = clamp(pose.hfov * Math.exp(delta * 0.001), 20, 110)
    else pose.height = clamp(pose.height * Math.exp(delta * 0.0012), 1, 300)
    dirty = true
  }, { passive: false })

  byId('free-home').addEventListener('click', goHome)
  quality.addEventListener('change', () => { dirty = true })
  on('tab', tab => { if (tab === 'free') dirty = true })
  updateReadout()
}
