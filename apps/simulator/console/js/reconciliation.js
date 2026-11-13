/** "Conciliación": what the simulator generated against what the edge sent and the cloud acknowledged. */
import { byId, clear, el } from './dom.js'
import { faultsApi } from './faults-api.js'
import { typeText } from './findings.js'
import { on, store } from './store.js'

const EVIDENCE_TEXT = { none: 'sin archivo', pending: 'pendiente', uploaded: 'subido', rejected: 'rechazado', gave_up: 'abandonado' }

const hhmmss = iso => (iso ? String(iso).slice(11, 19) : '—')

export function initReconciliation() {
  const root = byId('reconciliation-root')
  let busy = false

  async function refresh() {
    if (busy) return
    busy = true
    try {
      render(await faultsApi.reconciliation())
    }
    catch {
      clear(root)
      root.append(el('p', { class: 'muted', text: 'La conciliación no está disponible. El borde simulado debe estar encendido.' }))
    }
    finally {
      busy = false
    }
  }

  function render(rec) {
    const t = rec.totals
    const tiles = [
      ['Generados', t.generated], ['Entregados', t.delivered], ['Pendientes', t.pending], ['Tardíos', t.late],
      ['Descartados por política', t.droppedByPolicy], ['Duplicados enviados a propósito', t.duplicatesSentOnPurpose],
      ['Enviados en desorden a propósito', t.outOfOrderSentOnPurpose],
      ['Evidencia subida', t.evidenceUploaded], ['Evidencia rechazada', t.evidenceRejected],
    ].map(([label, value]) => el('div', { class: 'tile' }, el('strong', { text: String(value) }), el('span', { class: 'muted', text: label })))
    const rows = rec.findings.map(f => el('tr', {},
      el('td', { text: f.findingId.slice(0, 8) }),
      el('td', { text: typeText(f.type) }),
      el('td', { text: f.cameraId }),
      el('td', { text: hhmmss(f.generatedAt) }),
      el('td', { text: hhmmss(f.sentAt) }),
      el('td', { text: f.delivered ? hhmmss(f.acknowledgedAt) : 'pendiente' }),
      el('td', { text: f.delaySec === null ? '—' : `${f.delaySec} s${f.late ? ' (tardío)' : ''}` }),
      el('td', { text: `miniatura ${EVIDENCE_TEXT[f.evidence.thumbnail]} · clip ${EVIDENCE_TEXT[f.evidence.clip]}` }),
    ))
    clear(root)
    root.append(
      el('div', { class: 'tiles' }, ...tiles),
      el('table', { class: 'rec-table' },
        el('thead', {}, el('tr', {}, ...['Hallazgo', 'Tipo', 'Cámara', 'Generado', 'Enviado', 'Confirmado', 'Demora', 'Evidencia'].map(h => el('th', { text: h })))),
        el('tbody', {}, ...rows),
      ),
      rows.length ? null : el('p', { class: 'muted', text: 'Aún no hay hallazgos.' }),
    )
  }

  on('tab', tab => { if (tab === 'reconciliation') void refresh() })
  window.setInterval(() => { if (store.authed && store.tab === 'reconciliation') void refresh() }, 3000)
}
