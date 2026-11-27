/** Side panel: the selected camera, person or vehicle, and the ambient controls. */
import { api } from './api.js'
import { attempt } from './actions.js'
import { byId, clear, el } from './dom.js'
import { arm, emit, findSelected, on, store } from './store.js'

const LOOKS = [['day', 'Día'], ['dusk', 'Atardecer'], ['night', 'Noche'], ['dust', 'Polvo']]
const ZONE_KIND_TEXT = { exclusion: 'exclusión', transit: 'tránsito', no_phone: 'sin celular', monitoring: 'monitoreo EPP' }
const HOLD_RESEND_MS = 1000
const HOLD_TIMEOUT_SEC = 1.5

export function initPanel() {
  const body = byId('selection-body')
  const ambient = byId('ambient-body')
  let builtKey = null
  /** @type {Record<string, HTMLElement>} */
  let readouts = {}
  let speed = 0.6

  // ---- helpers ----------------------------------------------------------------------------

  const button = (text, handler, cls = 'btn') => el('button', { class: cls, text, attrs: { type: 'button' }, on: { click: handler } })

  function kv(rows) {
    const list = el('dl', { class: 'kv' })
    readouts = {}
    for (const [key, label] of rows) {
      const value = el('dd', { text: '--' })
      readouts[key] = value
      list.append(el('dt', { text: label }), value)
    }
    return list
  }

  /** A button that sends a continuous PTZ move while it is held and a stop on release. */
  function holdButton(text, label, velocity, cameraId) {
    let timer = 0
    let held = false
    const send = () => attempt(() => api.ptz(cameraId, {
      mode: 'continuous',
      panVel: velocity.pan * speed,
      tiltVel: velocity.tilt * speed,
      zoomVel: velocity.zoom * speed,
      timeoutSec: HOLD_TIMEOUT_SEC,
    }))
    const start = () => {
      if (held) return
      held = true
      void send()
      timer = window.setInterval(send, HOLD_RESEND_MS)
    }
    const stop = () => {
      if (!held) return
      held = false
      window.clearInterval(timer)
      void attempt(() => api.ptz(cameraId, { mode: 'stop' }))
    }
    const node = el('button', { class: 'btn', text, attrs: { type: 'button', 'aria-label': label, title: label } })
    node.addEventListener('pointerdown', event => { node.setPointerCapture(event.pointerId); start() })
    node.addEventListener('pointerup', stop)
    node.addEventListener('pointercancel', stop)
    node.addEventListener('blur', stop)
    node.addEventListener('keydown', event => {
      if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) { event.preventDefault(); start() }
    })
    node.addEventListener('keyup', event => { if (event.key === ' ' || event.key === 'Enter') stop() })
    return node
  }

  function numberField(label, value, min, max, step) {
    const input = el('input', { attrs: { type: 'number', min: String(min), max: String(max), step: String(step), value: String(Math.round(value * 10) / 10) } })
    return { node: el('label', {}, label, input), input }
  }

  // ---- camera -----------------------------------------------------------------------------

  function buildCamera(camera) {
    const id = camera.id
    const pad = el('div', { class: 'pad', attrs: { role: 'group', 'aria-label': 'Control PTZ' } })
    const cells = [
      ['↖', 'Arriba a la izquierda', -1, -1], ['↑', 'Inclinar hacia arriba', 0, -1], ['↗', 'Arriba a la derecha', 1, -1],
      ['←', 'Girar a la izquierda', -1, 0], null, ['→', 'Girar a la derecha', 1, 0],
      ['↙', 'Abajo a la izquierda', -1, 1], ['↓', 'Inclinar hacia abajo', 0, 1], ['↘', 'Abajo a la derecha', 1, 1],
    ]
    for (const cell of cells) {
      if (!cell) {
        pad.append(button('■', () => { void attempt(() => api.ptz(id, { mode: 'stop' })) }))
        pad.lastChild.setAttribute('aria-label', 'Detener')
        continue
      }
      const [text, label, pan, tilt] = cell
      pad.append(holdButton(text, label, { pan, tilt, zoom: 0 }, id))
    }
    const zoom = el('div', { class: 'zoom-pad' },
      holdButton('−', 'Alejar (zoom −)', { pan: 0, tilt: 0, zoom: -1 }, id),
      holdButton('+', 'Acercar (zoom +)', { pan: 0, tilt: 0, zoom: 1 }, id))
    const speedInput = el('input', { attrs: { type: 'range', min: '10', max: '100', step: '5', value: String(Math.round(speed * 100)), 'aria-label': 'Velocidad del PTZ' } })
    speedInput.addEventListener('input', () => { speed = Number(speedInput.value) / 100 })

    const pan = numberField('Paneo (°)', camera.pan, camera.limits.panMin, camera.limits.panMax, 1)
    const tilt = numberField('Inclinación (°)', camera.tilt, camera.limits.tiltMin, camera.limits.tiltMax, 1)
    const hfov = numberField('Campo (°)', camera.hfov, camera.limits.hfovMin, camera.limits.hfovMax, 1)
    const apply = button('Mover a esa pose', () => {
      const target = { mode: 'absolute' }
      for (const [name, field] of [['pan', pan], ['tilt', tilt], ['hfov', hfov]]) {
        if (field.input.value !== '' && Number.isFinite(Number(field.input.value))) target[name] = Number(field.input.value)
      }
      void attempt(() => api.ptz(id, target))
    })

    let armedRemove = false
    const remove = button('Quitar cámara', () => {
      if (!armedRemove) {
        armedRemove = true
        remove.textContent = 'Confirmar: quitar cámara'
        remove.dataset.armed = 'true'
        window.setTimeout(() => { armedRemove = false; remove.textContent = 'Quitar cámara'; delete remove.dataset.armed }, 3000)
        return
      }
      void attempt(() => api.removeCamera(id))
    }, 'btn btn-danger btn-wide')

    return el('div', { class: 'stack' },
      el('p', {}, el('strong', { text: camera.label }), ` · ${id}`),
      kv([['pos', 'Posición'], ['height', 'Altura'], ['pan', 'Paneo'], ['tilt', 'Inclinación'], ['hfov', 'Campo visual'], ['motion', 'Estado']]),
      // A panoramic camera is fixed: no PTZ controls and no exact pose.
      ...(camera.role === 'panoramic'
        ? [el('p', { class: 'muted', text: 'Cámara panorámica fija: no tiene PTZ.' })]
        : [
            el('h3', { text: 'Control PTZ' }),
            pad, zoom,
            el('label', {}, 'Velocidad', speedInput),
            el('h3', { text: 'Pose exacta' }),
            el('div', { class: 'num-grid' }, pan.node, tilt.node, hfov.node),
            apply,
          ]),
      button('Ver en Cámaras', () => emit('open-camera', id), 'btn btn-wide'),
      remove)
  }

  function updateCamera(camera) {
    readouts.pos.textContent = `${camera.x.toFixed(1)}, ${camera.y.toFixed(1)} m`
    readouts.height.textContent = `${camera.height.toFixed(1)} m`
    readouts.pan.textContent = `${camera.pan.toFixed(1)}°`
    readouts.tilt.textContent = `${camera.tilt.toFixed(1)}°`
    readouts.hfov.textContent = `${camera.hfov.toFixed(1)}°`
    readouts.motion.textContent = camera.moving ? 'En movimiento' : 'Quieta'
  }

  // ---- person and vehicle -----------------------------------------------------------------

  function armButton(kind, id) {
    const armed = store.armed?.type === 'goto' && store.armed.kind === kind && store.armed.id === id
    return button(armed ? 'Cancelar (Esc)' : 'Enviar a un punto del mapa', () => {
      arm(armed ? null : { type: 'goto', kind, id })
    }, 'btn btn-wide')
  }

  function buildPerson(person) {
    const id = person.id
    const flag = (name, onText, offText, current) =>
      button(current ? onText : offText, () => { void attempt(() => api.personFlag(id, name, !current)) }, 'btn btn-wide')
    const zones = store.state.world.zones
    const select_ = el('select', { attrs: { 'aria-label': 'Zona de destino' } })
    for (const zone of zones) {
      select_.append(el('option', { text: `${zone.label ?? zone.id} (${ZONE_KIND_TEXT[zone.kind] ?? zone.kind})`, attrs: { value: zone.id } }))
    }
    const send = button('Enviar', () => {
      if (select_.value) void attempt(() => api.personEnterZone(id, select_.value))
    })
    send.disabled = zones.length === 0
    return el('div', { class: 'stack' },
      el('p', {}, el('strong', { text: 'Persona' }), ` · #${id}`),
      kv([['pos', 'Posición'], ['ppe', 'EPP'], ['motion', 'Estado']]),
      el('h3', { text: 'Acciones' }),
      flag('helmet', 'Quitar casco', 'Poner casco', person.helmet),
      flag('vest', 'Quitar chaleco', 'Poner chaleco', person.vest),
      flag('phone', 'Guardar celular', 'Usar celular', person.phone),
      el('h3', { text: 'Enviar a zona…' }),
      el('div', { class: 'row' }, el('div', { class: 'grow' }, select_), send),
      armButton('person', id))
  }

  function updatePerson(person) {
    readouts.pos.textContent = `${person.x.toFixed(1)}, ${person.y.toFixed(1)} m`
    const missing = []
    if (!person.helmet) missing.push('sin casco')
    if (!person.vest) missing.push('sin chaleco')
    if (person.phone) missing.push('con celular')
    readouts.ppe.textContent = missing.length === 0 ? 'Completo' : missing.join(', ')
    readouts.motion.textContent = person.walking ? 'Caminando' : 'Detenida'
  }

  const VEHICLE_TEXT = {
    haul_truck: 'Camión de extracción',
    excavator: 'Excavadora',
    pickup: 'Camioneta',
    articulated_truck: 'Camión articulado',
    wheel_loader: 'Cargador frontal',
    dozer: 'Tractor de orugas',
    grader: 'Motoniveladora',
    water_truck: 'Camión aljibe',
    roller: 'Rodillo compactador',
    bus: 'Bus de personal',
    fuel_truck: 'Camión de combustible',
  }
  /** Phase of a truck in a loading cycle. */
  const PHASE_TEXT = {
    approach: 'En ruta al frente',
    queued: 'En espera',
    positioning: 'Se posiciona',
    reversing: 'Retrocede a la posición de carga',
    loading: 'En carguío',
    leaving: 'Sale cargado',
    backing: 'Retrocede al borde del botadero',
    dumping: 'Descarga',
    returning: 'Regresa al frente',
  }

  function buildVehicle(vehicle) {
    return el('div', { class: 'stack' },
      el('p', {}, el('strong', { text: VEHICLE_TEXT[vehicle.kind] ?? 'Vehículo' }), ` · #${vehicle.id}`),
      kv([['pos', 'Posición'], ['heading', 'Rumbo'], ['motion', 'Estado']]),
      armButton('vehicle', vehicle.id))
  }

  function updateVehicle(vehicle) {
    readouts.pos.textContent = `${vehicle.x.toFixed(1)}, ${vehicle.y.toFixed(1)} m`
    readouts.heading.textContent = `${vehicle.heading.toFixed(0)}°`
    const phase = vehicle.phase ? PHASE_TEXT[vehicle.phase] : null
    readouts.motion.textContent = phase ?? (vehicle.moving ? 'En movimiento' : 'Detenido')
  }

  // ---- selection --------------------------------------------------------------------------

  function addCameraControl() {
    const armed = store.armed?.type === 'add-camera'
    return el('div', { class: 'stack' },
      armed ? el('p', { class: 'armed-note', text: 'Haz clic en el mapa para colocar la cámara.' }) : null,
      button(armed ? 'Cancelar (Esc)' : 'Agregar cámara', () => {
        if (!armed) emit('show-map')
        arm(armed ? null : { type: 'add-camera' })
      }, 'btn btn-wide'))
  }

  function render() {
    const sel = store.selection
    const item = sel ? findSelected(sel) : null
    const world = store.state?.world
    if (!world) return
    const armedKey = store.armed ? JSON.stringify(store.armed) : ''
    let key = `none|${armedKey}`
    if (sel && item) {
      const flags = sel.kind === 'person' ? `${item.helmet}${item.vest}${item.phone}` : ''
      key = `${sel.kind}:${sel.id}|${flags}|${armedKey}`
    }
    if (key !== builtKey) {
      builtKey = key
      clear(body)
      let content
      if (sel && item && sel.kind === 'camera') content = buildCamera(item)
      else if (sel && item && sel.kind === 'person') content = buildPerson(item)
      else if (sel && item && sel.kind === 'vehicle') content = buildVehicle(item)
      else content = el('p', { class: 'muted', text: 'Haz clic en una cámara, una persona o un vehículo del mapa.' })
      body.append(content, el('h3', { text: 'Cámaras' }), addCameraControl())
    }
    if (sel && item) {
      if (sel.kind === 'camera') updateCamera(item)
      else if (sel.kind === 'person') updatePerson(item)
      else updateVehicle(item)
    }
  }

  // ---- ambient ----------------------------------------------------------------------------

  const lookButtons = new Map()
  const slider = el('input', { attrs: { type: 'range', min: '10', max: '2000', step: '10', value: '900', 'aria-label': 'Visibilidad en metros' } })
  const sliderLabel = el('label', { text: 'Visibilidad: -- m' })
  let sliderTimer = 0

  const lookGrid = el('div', { class: 'look-grid', attrs: { role: 'group', 'aria-label': 'Ambiente' } })
  for (const [name, label] of LOOKS) {
    const node = button(label, () => { void attempt(() => api.look(name)) })
    node.setAttribute('aria-pressed', 'false')
    lookButtons.set(name, node)
    lookGrid.append(node)
  }
  slider.addEventListener('input', () => {
    sliderLabel.textContent = `Visibilidad: ${slider.value} m`
    window.clearTimeout(sliderTimer)
    sliderTimer = window.setTimeout(() => {
      const name = store.state?.world.look.name
      if (name) void attempt(() => api.look(name, Number(slider.value)))
    }, 200)
  })
  ambient.append(el('div', { class: 'stack' }, lookGrid, el('div', { class: 'stack' }, sliderLabel, slider)))

  function renderAmbient() {
    const look = store.state?.world.look
    if (!look) return
    for (const [name, node] of lookButtons) node.setAttribute('aria-pressed', String(name === look.name))
    if (document.activeElement !== slider) {
      slider.value = String(Math.min(2000, look.visibilityM))
      sliderLabel.textContent = `Visibilidad: ${Math.round(look.visibilityM)} m`
    }
  }

  on('state', () => { render(); renderAmbient() })
  on('selection', render)
  on('armed', render)
}
