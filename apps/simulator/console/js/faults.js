/** "Fallas": catalog of faults with parameters, active faults with remaining time, state of the link and the edge. */
import { byId, clear, el, toast } from './dom.js'
import { faultsApi, faultErrorText } from './faults-api.js'
import { on, store } from './store.js'

const GROUPS = [
  ['camera', 'Cámara'],
  ['edge', 'Borde'],
  ['link', 'Enlace (único de la faena: afecta a todos los puntos)'],
  ['identity', 'Identidad'],
]

const IDENTITY_TEXT = { point: 'Identidad del punto', expired: 'Certificado vencido', 'wrong-point': 'Certificado de otro punto', 'unknown-ca': 'CA desconocida' }

const UPDATE_PHASE_TEXT = {
  received: 'recibida', waiting: 'en espera', downloading: 'descargando', verifying: 'verificando', installing: 'instalando',
  health_check: 'comprobando salud', applied: 'aplicada', rolled_back: 'revertida', rejected: 'rechazada', failed: 'fallida',
}

/** Edge update part of the edge line: versions that run, slot, phase of the current or last release. */
export function releaseText(release) {
  if (release === null || release === undefined) return ''
  const slot = release.slot === null ? 'versión de fábrica' : `ranura ${release.slot.toUpperCase()}`
  const phase = release.phase === null ? '' : ` · actualización ${release.sequence ?? ''} ${UPDATE_PHASE_TEXT[release.phase] ?? release.phase}`
  return ` · software ${release.activeSoftware} · modelo ${release.activeModel} (${slot})${phase}`
}

/** Seconds as `2 min 05 s`. */
export function remainingText(seconds) {
  if (seconds === null || seconds === undefined) return 'hasta detenerla'
  const s = Math.max(0, Math.round(seconds))
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`
}

function cameraOptions() {
  return (store.state?.world.cameras ?? []).map(c => ({ value: c.id, label: c.label ? `${c.label} (${c.id})` : c.id }))
}

function paramText(fault, def) {
  const parts = []
  for (const spec of def?.params ?? []) {
    const value = fault.params[spec.name]
    if (value === undefined) continue
    parts.push(`${spec.label}: ${value}${spec.unit ? ` ${spec.unit}` : ''}`)
  }
  return parts.join(' · ')
}

export function initFaults() {
  const root = byId('faults-root')
  let data = null
  let fetchedAt = 0
  let busy = false

  async function refresh() {
    if (busy) return
    busy = true
    try {
      data = await faultsApi.faults()
      fetchedAt = performance.now()
      render()
    }
    catch {
      // Keep the last view. Auth errors go through the global handler.
    }
    finally {
      busy = false
    }
  }

  async function run(action) {
    try {
      await action()
    }
    catch (e) {
      toast(faultErrorText(e))
    }
    await refresh()
  }

  function field(spec, state) {
    const id = `fp-${spec.name}-${Math.random().toString(36).slice(2, 8)}`
    let input
    if (spec.type === 'int') {
      input = el('input', { attrs: { id, type: 'number', min: String(spec.min), max: String(spec.max), step: '1', value: String(spec.default) } })
    }
    else {
      const options = spec.type === 'camera' ? cameraOptions() : spec.options
      input = el('select', { attrs: { id } }, ...options.map(o => el('option', { text: o.label, attrs: { value: o.value } })))
      if (spec.type === 'select') input.value = spec.default
    }
    state[spec.name] = { input, spec }
    return el('div', { class: 'fault-field' }, el('label', { text: spec.unit ? `${spec.label} (${spec.unit})` : spec.label, attrs: { for: id } }), input)
  }

  function values(state) {
    const out = {}
    for (const [name, { input, spec }] of Object.entries(state)) {
      out[name] = spec.type === 'int' || name === 'durationSec' ? Number(input.value) : input.value
    }
    return out
  }

  function card(def) {
    const state = {}
    const fields = el('div', { class: 'fault-fields' }, ...def.params.map(spec => field(spec, state)))
    if (!def.instant) {
      const spec = { name: 'durationSec', label: 'Duración', type: 'int', min: 1, max: def.duration.max, default: def.duration.default ?? Math.min(300, def.duration.max), unit: 's' }
      fields.append(field(spec, state))
    }
    const start = el('button', {
      class: 'btn btn-primary',
      text: def.instant ? 'Ejecutar' : 'Iniciar',
      attrs: { type: 'button' },
      on: { click: () => run(() => faultsApi.start(def.id, values(state))) },
    })
    start.disabled = !def.available
    return el('article', { class: 'fault-card', attrs: { 'data-fault': def.id } },
      el('h4', { text: def.label }),
      el('p', { class: 'muted', text: def.description }),
      el('p', { class: 'fault-expect' }, el('strong', { text: 'Qué debe mostrar la aplicación: ' }), document.createTextNode(def.expect)),
      fields,
      def.available ? null : el('p', { class: 'error', text: def.unavailableReason ?? 'No disponible' }),
      start,
    )
  }

  function statusStrip() {
    const link = data.link
    const edge = data.edge
    const proxies = link.proxies.map(p => el('li', { class: p.enabled ? 'chip chip-ok' : 'chip chip-bad', text: `${p.name}: ${p.enabled ? 'abierto' : 'cortado'}${p.toxics.length ? ` · ${p.toxics.length} tóxicos` : ''}` }))
    const linkLine = !link.configured
      ? 'Enlace: sin Toxiproxy configurado'
      : link.reachable ? 'Enlace (Toxiproxy):' : 'Enlace: el controlador no responde'
    const latency = edge.mqttLatencyMs === null ? 'sin medida' : `${edge.mqttLatencyMs} ms`
    const edgeLine = !edge.enabled
      ? 'Borde simulado: apagado'
      : `Borde: ${edge.running ? 'en marcha' : 'detenido'} · ${IDENTITY_TEXT[edge.identity] ?? edge.identity} · cola ${edge.queued} · reinicios ${edge.restarts} · MQTT ida y vuelta ${latency} · desfase de reloj ${edge.clockOffsetSec} s${releaseText(edge.release)}`
    return el('section', { class: 'card fault-status', attrs: { 'aria-label': 'Estado del enlace y del borde' } },
      el('p', { text: linkLine }),
      el('ul', { class: 'chips' }, ...proxies),
      el('p', { text: edgeLine }),
    )
  }

  function activeList() {
    const defs = new Map(data.catalog.map(d => [d.id, d]))
    const elapsed = (performance.now() - fetchedAt) / 1000
    const items = data.active.map(fault => {
      const left = fault.remainingSec === null ? null : fault.remainingSec - elapsed
      const text = paramText(fault, defs.get(fault.id))
      return el('li', { class: 'active-fault' },
        el('div', {},
          el('strong', { text: fault.label }),
          el('span', { class: 'muted', text: ` · queda ${remainingText(left)}` }),
          text ? el('div', { class: 'muted', text }) : null,
          fault.detail ? el('div', { class: 'muted', text: fault.detail }) : null,
        ),
        el('button', {
          class: 'btn',
          text: 'Detener',
          attrs: { type: 'button' },
          on: { click: () => run(() => faultsApi.stop(fault.id, fault.params.cameraId ? { cameraId: fault.params.cameraId } : {})) },
        }),
      )
    })
    const stopAll = el('button', { class: 'btn', text: 'Detener todas', attrs: { type: 'button' }, on: { click: () => run(() => faultsApi.stopAll()) } })
    stopAll.disabled = items.length === 0
    return el('section', { class: 'card', attrs: { 'aria-label': 'Fallas activas' } },
      el('div', { class: 'fault-head' }, el('h3', { text: `Fallas activas (${items.length})` }), stopAll),
      items.length ? el('ul', { class: 'active-list' }, ...items) : el('p', { class: 'muted', text: 'No hay fallas activas.' }),
    )
  }

  function history() {
    const text = { started: 'inició', stopped: 'se detuvo', expired: 'terminó por tiempo', failed: 'falló' }
    const names = new Map(data.catalog.map(d => [d.id, d.label]))
    const rows = data.history.slice(0, 8).map(h => el('li', { class: 'muted', text: `${h.at.slice(11, 19)} · ${names.get(h.id) ?? h.id} ${text[h.event] ?? h.event}${h.detail ? ` · ${h.detail}` : ''}` }))
    return rows.length ? el('section', { class: 'card' }, el('h3', { text: 'Últimos eventos' }), el('ul', { class: 'history' }, ...rows)) : null
  }

  // Rendering replaces the cards: typed values are lost. Keep the catalog while the user types.
  let catalogKey = ''
  let catalogNode = null

  function render() {
    if (!data) return
    const typing = root.contains(document.activeElement) && ['INPUT', 'SELECT'].includes(document.activeElement.tagName)
    const key = JSON.stringify(data.catalog.map(d => [d.id, d.available])) + cameraOptions().map(o => o.value).join(',')
    const rebuild = key !== catalogKey || catalogNode === null
    if (typing && !rebuild) {
      // Update only the parts that do not hold inputs.
      const top = root.querySelector('[data-part="top"]')
      if (top) fillTop(top)
      return
    }
    clear(root)
    const top = el('div', { attrs: { 'data-part': 'top' } })
    fillTop(top)
    root.append(top)
    if (rebuild) {
      catalogKey = key
      catalogNode = el('div', { class: 'fault-groups' }, ...GROUPS.map(([group, title]) => el('section', { class: 'fault-group', attrs: { 'aria-label': title } },
        el('h3', { text: title }),
        el('div', { class: 'fault-cards' }, ...data.catalog.filter(d => d.group === group).map(card)),
      )))
    }
    root.append(catalogNode)
  }

  function fillTop(node) {
    clear(node)
    node.append(statusStrip(), activeList())
    const h = history()
    if (h) node.append(h)
  }

  on('tab', tab => { if (tab === 'faults') void refresh() })
  window.setInterval(() => { if (store.authed && store.tab === 'faults') void refresh() }, 2000)
  // The remaining time counts down between two refreshes.
  window.setInterval(() => {
    if (!data || !store.authed || store.tab !== 'faults') return
    const top = root.querySelector('[data-part="top"]')
    if (top && !root.contains(document.activeElement)) fillTop(top)
  }, 1000)
}
