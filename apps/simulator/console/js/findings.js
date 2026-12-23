/** "Hallazgos": list of findings and a player for the evidence clip with its boxes. */
import { api } from './api.js'
import { byId, clear, el } from './dom.js'
import { colors } from './theme.js'
import { on, store } from './store.js'

const TYPE_TEXT = {
  sin_casco: 'Sin casco',
  sin_chaleco: 'Sin chaleco',
  ingreso_zona_restringida: 'Ingreso a zona restringida',
  interaccion_persona_vehiculo: 'Interacción persona-vehículo',
  uso_celular: 'Uso de celular',
  uso_celular_zona_prohibida: 'Celular en zona prohibida',
}

export const typeText = type => TYPE_TEXT[type] ?? 'Hallazgo'

/** `2026-11-12T08:00:09-03:00` becomes `2026-11-12 08:00:09`. */
function simTime(iso) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(String(iso))
  return m ? `${m[1]} ${m[2]}` : String(iso)
}

function cameraLabel(id) {
  return store.state?.world.cameras.find(c => c.id === id)?.label ?? id
}

export function initFindings() {
  const list = byId('finding-list')
  const empty = byId('finding-empty')
  const detail = byId('finding-detail')
  const video = byId('finding-video')
  const boxes = byId('finding-boxes')
  const badge = byId('findings-count')
  let openId = null
  let openClip = null

  async function load() {
    try {
      const data = await api.findings()
      store.findings = data.findings
      renderList()
    }
    catch {
      // The console shows the previous list. Errors of auth go through the global handler.
    }
  }

  function upsert(finding) {
    const index = store.findings.findIndex(f => f.id === finding.id)
    if (index >= 0) store.findings[index] = finding
    else store.findings.unshift(finding)
    renderList()
  }

  function renderList() {
    clear(list)
    const open = store.findings.filter(f => f.status === 'open').length
    badge.hidden = open === 0
    badge.textContent = String(open)
    empty.hidden = store.findings.length > 0
    for (const finding of store.findings) list.append(el('li', {}, item(finding)))
    if (openId) renderDetail()
  }

  function item(finding) {
    const thumb = finding.evidence.thumbnail
      ? el('img', { attrs: { src: api.thumbnailUrl(finding.id), alt: `Miniatura de ${typeText(finding.type)}`, loading: 'lazy' } })
      : el('span', { class: 'thumb-empty', text: 'Evidencia en proceso' })
    const pills = el('span', {},
      el('span', { class: `pill ${finding.severity === 'critico' ? 'critical' : ''}`, text: finding.severity === 'critico' ? 'Crítico' : 'No crítico' }),
      el('span', { class: `pill ${finding.status}`, text: finding.status === 'open' ? 'Abierto' : 'Cerrado' }))
    const node = el('button', {
      class: 'finding-item',
      attrs: { type: 'button', 'aria-current': String(finding.id === openId) },
      on: { click: () => { openId = finding.id; renderList() } },
    }, thumb, el('span', {},
      el('strong', { text: typeText(finding.type) }),
      el('span', { class: 'meta', text: `${cameraLabel(finding.cameraId)} · ${simTime(finding.capturedAt)}` }),
      pills))
    return node
  }

  function renderDetail() {
    const finding = store.findings.find(f => f.id === openId)
    detail.hidden = !finding
    if (!finding) return
    byId('finding-title').textContent = typeText(finding.type)
    byId('finding-meta').textContent = `${cameraLabel(finding.cameraId)} · ${finding.point} · ${simTime(finding.capturedAt)} · ${finding.status === 'open' ? 'Abierto' : 'Cerrado'}`
    const hasClip = finding.evidence.clip
    const hasThumb = finding.evidence.thumbnail
    byId('finding-note').textContent = hasClip
      ? 'Los recuadros marcan lo detectado en el instante de captura.'
      : 'El clip todavía no está disponible. Aparece cuando termina la grabación.'
    // Keep the 16:9 ratio of the camera frame, so the boxes match the image.
    byId('finding-video').parentElement.style.setProperty('aspect-ratio', `${finding.frame.width} / ${finding.frame.height}`)
    const image = byId('finding-image')
    const nomedia = byId('finding-nomedia')
    image.hidden = hasClip || !hasThumb
    nomedia.hidden = hasClip || hasThumb
    video.hidden = !hasClip
    const thumbUrl = hasThumb ? api.thumbnailUrl(finding.id) : null
    if (thumbUrl && image.getAttribute('src') !== thumbUrl) image.setAttribute('src', thumbUrl)
    if (thumbUrl) video.setAttribute('poster', thumbUrl)
    else video.removeAttribute('poster')
    const clip = hasClip ? api.clipUrl(finding.id) : null
    if (clip !== openClip) {
      openClip = clip
      if (clip) video.src = clip
      else { video.removeAttribute('src'); video.load() }
    }
    drawBoxes(finding)
  }

  /** Boxes are in pixels of `finding.frame`: scale them to the overlay, never to the video element. */
  function drawBoxes(finding) {
    const rect = boxes.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    boxes.width = Math.max(1, Math.round(rect.width * dpr))
    boxes.height = Math.max(1, Math.round(rect.height * dpr))
    const ctx = boxes.getContext('2d')
    ctx.clearRect(0, 0, boxes.width, boxes.height)
    const sx = boxes.width / finding.frame.width
    const sy = boxes.height / finding.frame.height
    const c = colors()
    ctx.lineWidth = 2 * dpr
    ctx.font = `600 ${12 * dpr}px system-ui, sans-serif`
    ctx.textBaseline = 'bottom'
    for (const box of finding.boxes) {
      // The detector sends [x, y, width, height].
      const [x0, y0, bw, bh] = box.bbox
      const color = box.kind === 'person' ? c['status-critical'] : c['status-warning']
      ctx.strokeStyle = color
      ctx.fillStyle = color
      ctx.strokeRect(x0 * sx, y0 * sy, bw * sx, bh * sy)
      const label = box.kind === 'person' ? 'Persona' : 'Vehículo'
      const ty = Math.max(14 * dpr, y0 * sy - 2 * dpr)
      ctx.fillText(label, x0 * sx + 2 * dpr, ty)
    }
  }

  new ResizeObserver(() => {
    const finding = store.findings.find(f => f.id === openId)
    if (finding && !detail.hidden) drawBoxes(finding)
  }).observe(boxes)

  on('tab', tab => { if (tab === 'findings') void load() })
  on('finding', upsert)
  on('theme', () => { const f = store.findings.find(x => x.id === openId); if (f) drawBoxes(f) })
  on('findings-reload', load)
}
