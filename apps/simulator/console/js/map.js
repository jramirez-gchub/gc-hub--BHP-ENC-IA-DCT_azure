/** "Mapa del frente": top-down canvas with zoom and pan. World X is east and Y is north. */
import { api } from './api.js'
import { attempt, runArmed } from './actions.js'
import { byId, clamp, el, throttle } from './dom.js'
import { colors, onThemeChange } from './theme.js'
import { on, select, store, arm, findSelected } from './store.js'

const D2R = Math.PI / 180
/** Footprint [length, width] in meters of each vehicle kind (same proportions as the 3D models). */
const VEHICLE_SIZE = {
  haul_truck: [13.4, 7.6],
  excavator: [7.2, 7.2],
  pickup: [5.2, 1.9],
  articulated_truck: [10.9, 3.4],
  wheel_loader: [15.5, 4.4],
  dozer: [7.6, 4.8],
  grader: [11, 2.6],
  water_truck: [11, 6.2],
  roller: [6.6, 2.4],
  bus: [12, 2.5],
  fuel_truck: [9, 2.5],
}
/** Map group of each vehicle kind: it sets the color and the legend entry. */
const VEHICLE_GROUP = {
  haul_truck: 'truck',
  articulated_truck: 'truck',
  excavator: 'equipment',
  wheel_loader: 'equipment',
  dozer: 'equipment',
  grader: 'equipment',
  roller: 'equipment',
  water_truck: 'service',
  fuel_truck: 'service',
  pickup: 'light',
  bus: 'light',
}
const GROUP_COLOR = { truck: 'series-2', equipment: 'muted-foreground', service: 'series-1', light: 'map-text' }
/** Footprint [length, width] of the props drawn as rectangles. */
const PROP_SIZE = {
  container: [6.1, 2.44],
  toilet: [1.2, 1.2],
  generator: [3, 1.2],
  light_tower: [2.1, 1.3],
  barrier: [3, 0.6],
}
const ZONE_COLOR = { exclusion: 'status-critical', transit: 'series-1', no_phone: 'status-warning', monitoring: 'status-ok' }
const DRAG_THRESHOLD_PX = 4
const MIN_SCALE = 0.3
const MAX_SCALE = 60

const HINT_DEFAULT = 'Arrastra una cámara para moverla · arrastra una persona para enviarla · rueda: zoom · arrastra el fondo: desplazar'

export function initMap(canvas, hintEl, legendEl) {
  const ctx = canvas.getContext('2d')
  const view = { cx: 0, cy: 0, scale: 3 }
  let cssW = 0
  let cssH = 0
  let dpr = 1
  let fitted = ''
  /** True after the user zoomed or panned: a resize then keeps the view instead of fitting again. */
  let touched = false
  let frame = 0
  /** Position that overrides the server while a camera or person is dragged. */
  let drag = null
  let hover = null

  buildLegend(legendEl)

  const toScreen = (x, y) => [(x - view.cx) * view.scale + cssW / 2, cssH / 2 - (y - view.cy) * view.scale]
  const toWorld = (sx, sy) => [(sx - cssW / 2) / view.scale + view.cx, view.cy - (sy - cssH / 2) / view.scale]

  /** Bounding box of cameras, persons, vehicles and zones, or the terrain when there are none. */
  function actionBox() {
    const world = store.state?.world
    const xs = []
    const ys = []
    if (world) {
      for (const c of world.cameras) { xs.push(c.x); ys.push(c.y) }
      for (const a of [...world.persons, ...world.vehicles]) { xs.push(a.x); ys.push(a.y) }
      for (const z of world.zones) for (const [x, y] of z.polygon) { xs.push(x); ys.push(y) }
    }
    if (xs.length === 0 && store.terrain) {
      const e = store.terrain.extent
      return { minX: e.minX, maxX: e.maxX, minY: e.minY, maxY: e.maxY }
    }
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
  }

  /** @param {'action' | 'all'} mode */
  function fit(mode = 'action') {
    if (!store.terrain || cssW < 20 || cssH < 20) return false
    const box = mode === 'all' ? store.terrain.extent : actionBox()
    // A margin of 12 % and at least 20 m around the box.
    const w = Math.max(box.maxX - box.minX, 20) * 1.24
    const h = Math.max(box.maxY - box.minY, 20) * 1.24
    view.cx = (box.minX + box.maxX) / 2
    view.cy = (box.minY + box.maxY) / 2
    view.scale = clamp(Math.min(cssW / w, cssH / h), MIN_SCALE, MAX_SCALE)
    fitted = store.terrainScenario
    touched = false
    return true
  }

  function requestDraw() {
    if (frame) return
    frame = window.requestAnimationFrame(() => { frame = 0; draw() })
  }

  function resize() {
    dpr = window.devicePixelRatio || 1
    const rect = canvas.getBoundingClientRect()
    // A hidden tab reports a zero size: keep the last size and the view.
    if (rect.width < 20 || rect.height < 20) return
    cssW = rect.width
    cssH = rect.height
    canvas.width = Math.round(cssW * dpr)
    canvas.height = Math.round(cssH * dpr)
    if (!touched) fit()
    requestDraw()
  }
  new ResizeObserver(resize).observe(canvas)

  // ---- drawing ----------------------------------------------------------------------------

  function draw() {
    const world = store.state?.world
    const terrain = store.terrain
    const c = colors()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = c['map-bg']
    ctx.fillRect(0, 0, cssW, cssH)
    if (!world || !terrain || cssW === 0) return
    if (fitted !== store.terrainScenario) fit()

    drawGround(terrain, c)
    drawZones(world, c)
    for (const prop of store.props) drawProp(prop, c)
    for (const camera of world.cameras) drawCone(camera, c)
    for (const vehicle of world.vehicles) drawVehicle(vehicle, c)
    for (const person of world.persons) drawPerson(person, c)
    for (const camera of world.cameras) drawCamera(camera, c)
    drawDrag(c)
    drawScaleBar(c)
  }

  function path(points) {
    ctx.beginPath()
    points.forEach(([x, y], i) => {
      const [sx, sy] = toScreen(x, y)
      if (i === 0) ctx.moveTo(sx, sy)
      else ctx.lineTo(sx, sy)
    })
  }

  function drawGround(terrain, c) {
    const e = terrain.extent
    const [x0, y1] = toScreen(e.minX, e.minY)
    const [x1, y0] = toScreen(e.maxX, e.maxY)
    ctx.fillStyle = c.card
    ctx.globalAlpha = 0.55
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0)
    ctx.globalAlpha = 1
    // Grid: the smallest step that keeps the lines at least 28 px apart.
    const step = [1, 2, 5, 10, 20, 50, 100].find(s => s * view.scale >= 28) ?? 100
    ctx.strokeStyle = c['map-grid']
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = Math.ceil(e.minX / step) * step; x <= e.maxX; x += step) {
      const [sx] = toScreen(x, 0)
      ctx.moveTo(Math.round(sx) + 0.5, y0)
      ctx.lineTo(Math.round(sx) + 0.5, y1)
    }
    for (let y = Math.ceil(e.minY / step) * step; y <= e.maxY; y += step) {
      const [, sy] = toScreen(0, y)
      ctx.moveTo(x0, Math.round(sy) + 0.5)
      ctx.lineTo(x1, Math.round(sy) + 0.5)
    }
    ctx.stroke()
    ctx.strokeStyle = c.border
    ctx.lineWidth = 2
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0)

    ctx.lineCap = 'butt'
    ctx.lineJoin = 'round'
    drawRelief(terrain, c)
    for (const stock of terrain.stockpiles ?? []) {
      const [sx0, sy1] = toScreen(stock.minX, stock.minY)
      const [sx1, sy0] = toScreen(stock.maxX, stock.maxY)
      ctx.fillStyle = c['series-2']
      ctx.globalAlpha = 0.18
      ctx.fillRect(sx0, sy0, sx1 - sx0, sy1 - sy0)
      ctx.globalAlpha = 1
    }
    ctx.strokeStyle = c['map-road']
    ctx.globalAlpha = 0.45
    for (const road of terrain.roads ?? []) {
      path(road.points)
      ctx.lineWidth = Math.max(2, road.width * view.scale)
      ctx.stroke()
    }
    ctx.globalAlpha = 0.8
    for (const berm of terrain.berms ?? []) {
      path([berm.from, berm.to])
      ctx.lineWidth = Math.max(2, berm.width * view.scale)
      ctx.strokeStyle = c['series-2']
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }

  /** Bench walls (one band per level, darker higher up), ramps and piles (stadium shapes). */
  function drawRelief(terrain, c) {
    for (const b of terrain.benches ?? []) {
      const dx = b.to[0] - b.from[0]
      const dy = b.to[1] - b.from[1]
      const len = Math.hypot(dx, dy) || 1
      const nx = -dy / len
      const ny = dx / len
      const run = b.height / Math.tan(((b.faceAngleDeg ?? 68) * Math.PI) / 180)
      const step = run + b.bermWidth
      const levels = b.count ?? 1
      for (let k = 0; k < levels; k++) {
        const s0 = k * step
        const s1 = k < levels - 1 ? (k + 1) * step : s0 + run + (b.topDepth ?? 0)
        const at = s => [[b.from[0] + nx * s, b.from[1] + ny * s], [b.to[0] + nx * s, b.to[1] + ny * s]]
        const [p0, p1] = at(s0)
        const [q0, q1] = at(s1)
        path([p0, p1, q1, q0])
        ctx.closePath()
        ctx.fillStyle = c['series-2']
        ctx.globalAlpha = 0.1 + 0.06 * k
        ctx.fill()
        // Crest line of the level.
        const [r0, r1] = at(s0 + run)
        path([r0, r1])
        ctx.globalAlpha = 0.5
        ctx.strokeStyle = c['series-2']
        ctx.lineWidth = 1
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
    for (const r of terrain.ramps ?? []) {
      path([r.from, r.to])
      ctx.strokeStyle = c['map-road']
      ctx.globalAlpha = 0.5
      ctx.lineWidth = Math.max(2, r.width * view.scale)
      ctx.stroke()
      ctx.setLineDash([4, 4])
      ctx.globalAlpha = 0.9
      ctx.lineWidth = 1
      ctx.strokeStyle = c['map-text']
      ctx.stroke()
      ctx.setLineDash([])
    }
    for (const p of terrain.piles ?? []) {
      const [sx, sy] = toScreen(p.x, p.y)
      const r = Math.max(2, p.radius * view.scale)
      const half = ((p.length ?? 0) / 2) * view.scale
      ctx.save()
      ctx.translate(sx, sy)
      ctx.rotate(((p.rotationDeg ?? 0) * Math.PI) / 180)
      ctx.beginPath()
      ctx.arc(0, -half, r, Math.PI, 0)
      ctx.arc(0, half, r, 0, Math.PI)
      ctx.closePath()
      ctx.fillStyle = c['series-2']
      ctx.globalAlpha = 0.3
      ctx.fill()
      ctx.globalAlpha = 0.7
      ctx.strokeStyle = c['series-2']
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.restore()
    }
    ctx.globalAlpha = 1
  }

  function drawZones(world, c) {
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '600 12px system-ui, sans-serif'
    for (const zone of world.zones) {
      const color = c[ZONE_COLOR[zone.kind] ?? 'series-1']
      path(zone.polygon)
      ctx.closePath()
      ctx.fillStyle = color
      ctx.globalAlpha = 0.22
      ctx.fill()
      ctx.globalAlpha = 0.9
      ctx.strokeStyle = color
      ctx.lineWidth = 1.5
      ctx.setLineDash([6, 4])
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1
      const mx = zone.polygon.reduce((s, p) => s + p[0], 0) / zone.polygon.length
      const my = zone.polygon.reduce((s, p) => s + p[1], 0) / zone.polygon.length
      const [sx, sy] = toScreen(mx, my)
      ctx.fillStyle = c['map-text']
      ctx.fillText(zone.label ?? zone.id, sx, sy)
    }
  }

  function drawProp(prop, c) {
    const [sx, sy] = toScreen(prop.x, prop.y)
    const size = PROP_SIZE[prop.kind]
    ctx.globalAlpha = 0.8
    if (size) {
      const [length, width] = size
      ctx.save()
      ctx.translate(sx, sy)
      ctx.rotate(((prop.rotationDeg ?? 0) * Math.PI) / 180)
      const w = Math.max(3, width * view.scale)
      const l = Math.max(3, length * view.scale)
      ctx.fillStyle = prop.kind === 'light_tower' ? c['status-warning'] : c['muted-foreground']
      ctx.fillRect(-w / 2, -l / 2, w, l)
      ctx.restore()
      if (prop.kind === 'light_tower') {
        // Lamp head: a ring around the tower.
        ctx.beginPath()
        ctx.arc(sx, sy, Math.max(5, 2 * view.scale), 0, Math.PI * 2)
        ctx.strokeStyle = c['status-warning']
        ctx.lineWidth = 1.5
        ctx.stroke()
      }
    }
    else if (prop.kind === 'sign' || prop.kind === 'speed_sign') {
      const r = Math.max(3, 0.9 * view.scale)
      ctx.beginPath()
      ctx.moveTo(sx, sy - r)
      ctx.lineTo(sx + r, sy + r)
      ctx.lineTo(sx - r, sy + r)
      ctx.closePath()
      ctx.fillStyle = prop.kind === 'speed_sign' ? c['status-critical'] : c['status-warning']
      ctx.fill()
    }
    else {
      const r = prop.kind === 'boulder' ? Math.max(2, 0.9 * view.scale) : Math.max(1.5, 0.3 * view.scale)
      ctx.beginPath()
      ctx.arc(sx, sy, r, 0, Math.PI * 2)
      ctx.fillStyle = prop.kind === 'cone' || prop.kind === 'delineator' ? c['series-2'] : c['muted-foreground']
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  /** Range of the cone in meters: 60 m at 62 degrees, longer when the camera zooms in. A panoramic camera has 120 m. */
  function coneRadius(camera) {
    if (camera.role === 'panoramic') return 120
    return clamp(60 * (62 / camera.hfov), 30, 200)
  }

  function drawCone(camera, c) {
    const pos = dragPosition('camera', camera.id) ?? [camera.x, camera.y]
    const [sx, sy] = toScreen(pos[0], pos[1])
    const radius = coneRadius(camera) * view.scale
    const center = (camera.pan - 90) * D2R
    const half = (camera.hfov / 2) * D2R
    const selected = store.selection?.kind === 'camera' && store.selection.id === camera.id
    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.arc(sx, sy, radius, center - half, center + half)
    ctx.closePath()
    ctx.fillStyle = c['series-1']
    ctx.globalAlpha = selected ? 0.34 : 0.1
    ctx.fill()
    ctx.globalAlpha = selected ? 1 : 0.4
    ctx.strokeStyle = selected ? c['series-2'] : c['series-1']
    ctx.lineWidth = selected ? 3 : 1
    ctx.stroke()
    ctx.globalAlpha = 1
  }

  function drawCamera(camera, c) {
    const pos = dragPosition('camera', camera.id) ?? [camera.x, camera.y]
    const [sx, sy] = toScreen(pos[0], pos[1])
    const selected = store.selection?.kind === 'camera' && store.selection.id === camera.id
    ctx.beginPath()
    ctx.arc(sx, sy, 7, 0, Math.PI * 2)
    ctx.fillStyle = c['series-1']
    ctx.fill()
    ctx.lineWidth = selected ? 3 : 2
    ctx.strokeStyle = selected ? c.foreground : c.background
    ctx.stroke()
    // A small lens mark that points to the pan direction.
    const a = (camera.pan - 90) * D2R
    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.lineTo(sx + Math.cos(a) * 12, sy + Math.sin(a) * 12)
    ctx.strokeStyle = c.background
    ctx.lineWidth = 2
    ctx.stroke()
    // Cameras on the same spot get their labels stacked.
    const world = store.state.world
    const rank = world.cameras.filter(o => Math.hypot((o.x - camera.x) * view.scale, (o.y - camera.y) * view.scale) < 10 && o.id < camera.id).length
    ctx.font = '600 11px system-ui, sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'bottom'
    const ty = sy - 8 - rank * 14
    const tw = ctx.measureText(camera.label).width
    ctx.fillStyle = c.background
    ctx.globalAlpha = 0.75
    ctx.fillRect(sx + 8, ty - 12, tw + 6, 14)
    ctx.globalAlpha = 1
    ctx.fillStyle = c['map-text']
    ctx.fillText(camera.label, sx + 11, ty)
  }

  function drawVehicle(vehicle, c) {
    const [length, width] = VEHICLE_SIZE[vehicle.kind] ?? [6, 3]
    const [sx, sy] = toScreen(vehicle.x, vehicle.y)
    const selected = store.selection?.kind === 'vehicle' && store.selection.id === vehicle.id
    const color = c[GROUP_COLOR[VEHICLE_GROUP[vehicle.kind]] ?? 'muted-foreground']
    ctx.save()
    ctx.translate(sx, sy)
    ctx.rotate(vehicle.heading * D2R)
    const w = Math.max(6, width * view.scale)
    const l = Math.max(9, length * view.scale)
    ctx.fillStyle = color
    ctx.globalAlpha = 0.85
    ctx.fillRect(-w / 2, -l / 2, w, l)
    ctx.globalAlpha = 1
    // Front mark (the cab side), then the tool of the kind.
    ctx.fillStyle = c.background
    ctx.fillRect(-w / 2, -l / 2, w, Math.max(2, l * 0.18))
    ctx.strokeStyle = c.foreground
    ctx.lineWidth = Math.max(1.5, 0.5 * view.scale)
    ctx.beginPath()
    if (vehicle.kind === 'wheel_loader' || vehicle.kind === 'dozer' || vehicle.kind === 'roller') {
      // Bucket, blade or drum across the front.
      ctx.moveTo(-w * 0.65, -l / 2 - 2)
      ctx.lineTo(w * 0.65, -l / 2 - 2)
    }
    else if (vehicle.kind === 'grader') {
      ctx.moveTo(-w * 0.9, -l * 0.05)
      ctx.lineTo(w * 0.9, l * 0.12)
    }
    else if (vehicle.kind === 'water_truck' || vehicle.kind === 'fuel_truck') {
      ctx.moveTo(0, -l * 0.25)
      ctx.lineTo(0, l * 0.45)
    }
    else if (vehicle.kind === 'haul_truck' || vehicle.kind === 'articulated_truck') {
      // Dump body outline; filled when loaded.
      ctx.rect(-w * 0.4, -l * 0.15, w * 0.8, l * 0.6)
      if ((vehicle.load ?? 0) > 0.05) {
        ctx.fillStyle = c.foreground
        ctx.globalAlpha = 0.35
        ctx.fillRect(-w * 0.4, -l * 0.15, w * 0.8, l * 0.6)
        ctx.globalAlpha = 1
      }
    }
    ctx.stroke()
    if (vehicle.kind === 'excavator') {
      ctx.rotate(vehicle.swingDeg * D2R)
      ctx.strokeStyle = c['series-2']
      ctx.lineWidth = Math.max(2, 1.2 * view.scale)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(0, -Math.max(l * 0.9, 13 * view.scale))
      ctx.stroke()
    }
    ctx.restore()
    if (selected) {
      ctx.save()
      ctx.translate(sx, sy)
      ctx.rotate(vehicle.heading * D2R)
      ctx.strokeStyle = c.foreground
      ctx.lineWidth = 2
      ctx.strokeRect(-w / 2 - 3, -l / 2 - 3, w + 6, l + 6)
      ctx.restore()
    }
  }

  function personColor(person, c) {
    if (!person.helmet) return c['status-critical']
    if (!person.vest) return c['status-warning']
    if (person.phone) return c['series-1']
    return c['status-ok']
  }

  function drawPerson(person, c) {
    const pos = dragPosition('person', person.id) ?? [person.x, person.y]
    const [sx, sy] = toScreen(pos[0], pos[1])
    const selected = store.selection?.kind === 'person' && store.selection.id === person.id
    const r = Math.max(4, 0.5 * view.scale)
    ctx.beginPath()
    ctx.arc(sx, sy, r, 0, Math.PI * 2)
    ctx.fillStyle = personColor(person, c)
    ctx.fill()
    ctx.lineWidth = 1.5
    ctx.strokeStyle = c.background
    ctx.stroke()
    if (selected) {
      ctx.beginPath()
      ctx.arc(sx, sy, r + 4, 0, Math.PI * 2)
      ctx.strokeStyle = c.foreground
      ctx.lineWidth = 2
      ctx.stroke()
    }
  }

  function drawDrag(c) {
    if (!drag || drag.kind !== 'person' || !drag.moved) return
    const person = findSelected({ kind: 'person', id: drag.id })
    if (!person) return
    const [ax, ay] = toScreen(person.x, person.y)
    const [bx, by] = toScreen(drag.x, drag.y)
    ctx.setLineDash([5, 4])
    ctx.strokeStyle = c.foreground
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(bx, by)
    ctx.stroke()
    ctx.setLineDash([])
  }

  function drawScaleBar(c) {
    const meters = [5, 10, 20, 50, 100, 200, 500].find(m => m * view.scale >= 70) ?? 500
    const px = meters * view.scale
    const x = cssW - px - 16
    const y = cssH - 18
    ctx.strokeStyle = c['map-text']
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(x, y - 4)
    ctx.lineTo(x, y)
    ctx.lineTo(x + px, y)
    ctx.lineTo(x + px, y - 4)
    ctx.stroke()
    ctx.fillStyle = c['map-text']
    ctx.font = '11px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.fillText(`${meters} m`, x + px / 2, y - 4)
  }

  function dragPosition(kind, id) {
    if (drag && drag.kind === kind && drag.id === id && drag.moved && kind === 'camera') return [drag.x, drag.y]
    return null
  }

  // ---- hit testing -------------------------------------------------------------------------

  function hitTest(sx, sy) {
    const world = store.state?.world
    if (!world) return null
    for (const camera of world.cameras) {
      const [x, y] = toScreen(camera.x, camera.y)
      if (Math.hypot(sx - x, sy - y) <= 15) return { kind: 'camera', id: camera.id }
    }
    for (const person of world.persons) {
      const [x, y] = toScreen(person.x, person.y)
      if (Math.hypot(sx - x, sy - y) <= Math.max(12, 0.5 * view.scale + 6)) return { kind: 'person', id: person.id }
    }
    const [wx, wy] = toWorld(sx, sy)
    const pad = 5 / view.scale
    for (const vehicle of world.vehicles) {
      const [length, width] = VEHICLE_SIZE[vehicle.kind] ?? [6, 3]
      const h = vehicle.heading * D2R
      const dx = wx - vehicle.x
      const dy = wy - vehicle.y
      const along = dx * Math.sin(h) + dy * Math.cos(h)
      const across = dx * Math.cos(h) - dy * Math.sin(h)
      if (Math.abs(along) <= length / 2 + pad && Math.abs(across) <= width / 2 + pad) return { kind: 'vehicle', id: vehicle.id }
    }
    return null
  }

  // ---- interaction -------------------------------------------------------------------------

  const patchCamera = throttle((id, x, y) => { void attempt(() => api.patchCamera(id, { x, y })) }, 120)

  function pointer(event) {
    const rect = canvas.getBoundingClientRect()
    return [event.clientX - rect.left, event.clientY - rect.top]
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 && event.button !== 1) return
    canvas.focus()
    const [sx, sy] = pointer(event)
    canvas.setPointerCapture(event.pointerId)
    const hit = store.armed ? null : hitTest(sx, sy)
    const base = { startX: sx, startY: sy, lastX: sx, lastY: sy, moved: false }
    if (hit && (hit.kind === 'camera' || hit.kind === 'person')) {
      drag = { ...base, kind: hit.kind, id: hit.id, hit, x: 0, y: 0 }
    }
    else {
      drag = { ...base, kind: 'pan', hit, x: 0, y: 0 }
    }
  })

  canvas.addEventListener('pointermove', event => {
    const [sx, sy] = pointer(event)
    if (drag?.done) return
    if (!drag) {
      const hit = store.armed ? null : hitTest(sx, sy)
      const key = hit ? `${hit.kind}:${hit.id}` : ''
      if (key !== hover) {
        hover = key
        canvas.style.cursor = store.armed ? 'crosshair' : hit ? (hit.kind === 'vehicle' ? 'pointer' : 'grab') : 'default'
      }
      return
    }
    if (!drag.moved && Math.hypot(sx - drag.startX, sy - drag.startY) < DRAG_THRESHOLD_PX) return
    drag.moved = true
    if (drag.kind === 'pan') {
      touched = true
      view.cx -= (sx - drag.lastX) / view.scale
      view.cy += (sy - drag.lastY) / view.scale
      canvas.style.cursor = 'grabbing'
    }
    else {
      const [wx, wy] = toWorld(sx, sy)
      drag.x = wx
      drag.y = wy
      canvas.style.cursor = 'grabbing'
      if (drag.kind === 'camera') patchCamera(drag.id, wx, wy)
    }
    drag.lastX = sx
    drag.lastY = sy
    requestDraw()
  })

  async function finishDrag(event) {
    const current = drag
    if (!current || current.done) return
    current.done = true
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    canvas.style.cursor = store.armed ? 'crosshair' : 'default'
    const [sx, sy] = pointer(event)
    if (current.moved && current.kind === 'camera') {
      await attempt(() => api.patchCamera(current.id, { x: current.x, y: current.y }))
    }
    else if (current.moved && current.kind === 'person') {
      await attempt(() => api.personGoto(current.id, current.x, current.y))
    }
    else if (!current.moved) {
      if (store.armed) {
        const [wx, wy] = toWorld(sx, sy)
        await runArmed(wx, wy)
      }
      else {
        select(current.hit)
      }
    }
    drag = null
    requestDraw()
  }
  canvas.addEventListener('pointerup', event => { void finishDrag(event) })
  canvas.addEventListener('pointercancel', () => { drag = null; requestDraw() })

  canvas.addEventListener('wheel', event => {
    event.preventDefault()
    touched = true
    const [sx, sy] = pointer(event)
    const [wx, wy] = toWorld(sx, sy)
    view.scale = clamp(view.scale * Math.exp(-event.deltaY * 0.0015), MIN_SCALE, MAX_SCALE)
    // Keep the world point under the cursor fixed.
    view.cx = wx - (sx - cssW / 2) / view.scale
    view.cy = wy + (sy - cssH / 2) / view.scale
    requestDraw()
  }, { passive: false })

  canvas.addEventListener('keydown', event => {
    const step = 40 / view.scale
    const actions = {
      '+': () => { view.scale = clamp(view.scale * 1.2, MIN_SCALE, MAX_SCALE) },
      '=': () => { view.scale = clamp(view.scale * 1.2, MIN_SCALE, MAX_SCALE) },
      '-': () => { view.scale = clamp(view.scale / 1.2, MIN_SCALE, MAX_SCALE) },
      ArrowLeft: () => { view.cx -= step },
      ArrowRight: () => { view.cx += step },
      ArrowUp: () => { view.cy += step },
      ArrowDown: () => { view.cy -= step },
      Home: () => { fit('action') },
    }
    const action = actions[event.key]
    if (!action) return
    event.preventDefault()
    touched = true
    action()
    requestDraw()
  })

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && store.armed) arm(null)
  })

  function updateHint() {
    const armed = store.armed
    if (!armed) hintEl.textContent = HINT_DEFAULT
    else if (armed.type === 'add-camera') hintEl.textContent = 'Haz clic en el mapa para colocar la cámara. Esc cancela.'
    else hintEl.textContent = 'Haz clic en el mapa para enviar el elemento ahí. Esc cancela.'
    canvas.style.cursor = armed ? 'crosshair' : 'default'
  }

  on('state', requestDraw)
  on('selection', requestDraw)
  on('armed', () => { updateHint(); requestDraw() })
  on('tab', tab => { if (tab === 'map') window.requestAnimationFrame(() => { resize(); requestDraw() }) })
  byId('map-fit-action').addEventListener('click', () => { fit('action'); requestDraw() })
  byId('map-fit-all').addEventListener('click', () => { fit('all'); requestDraw() })
  onThemeChange(requestDraw)
  updateHint()
}

function buildLegend(list) {
  const items = [
    ['swatch ok', 'Persona con EPP completo'],
    ['swatch critical', 'Sin casco'],
    ['swatch warning', 'Sin chaleco'],
    ['swatch phone', 'Con celular'],
    ['swatch veh-truck square', 'Camión de extracción o articulado'],
    ['swatch veh-equipment square', 'Excavadora, cargador, tractor, motoniveladora o rodillo'],
    ['swatch veh-service square', 'Camión aljibe o de combustible'],
    ['swatch veh-light square', 'Camioneta o bus'],
    ['swatch prop-tower square', 'Torre de iluminación'],
    ['swatch prop-site square', 'Contenedor, baño, generador o barrera'],
    ['swatch prop-signal', 'Señal, cono o delineador'],
    ['swatch terrain-relief square', 'Banco, rampa o acopio'],
    ['swatch zone-exclusion square', 'Zona de exclusión'],
    ['swatch zone-transit square', 'Zona de tránsito'],
    ['swatch zone-no_phone square', 'Zona sin celular'],
  ]
  for (const [cls, text] of items) list.append(el('li', {}, el('span', { class: cls }), text))
}
