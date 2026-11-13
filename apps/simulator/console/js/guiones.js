/** "Guiones": scripts of faults for a presentation. The presenter picks one, starts it and reads the notes. */
import { byId, clear, el, toast } from './dom.js'
import { faultsApi, faultErrorText } from './faults-api.js'
import { on, store } from './store.js'

const STATE_TEXT = { idle: 'Sin guion en marcha', running: 'En marcha', finished: 'Terminado', stopped: 'Detenido' }

function mmss(seconds) {
  const s = Math.max(0, Math.round(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function initGuiones() {
  const root = byId('guiones-root')
  let data = null
  let busy = false

  async function refresh() {
    if (busy) return
    busy = true
    try {
      data = await faultsApi.scripts()
      render()
    }
    catch {
      // Keep the last view.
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

  function statusCard() {
    const s = data.status
    const stop = el('button', { class: 'btn', text: 'Detener guion', attrs: { type: 'button' }, on: { click: () => run(() => faultsApi.stopScript()) } })
    stop.disabled = s.state !== 'running'
    const log = s.log.map(l => el('li', { class: l.ok ? 'muted' : 'error', text: `${mmss(l.at)} · ${l.name}${l.ok ? '' : ' · falló'}` }))
    return el('section', { class: 'card', attrs: { 'aria-label': 'Estado del guion' } },
      el('div', { class: 'fault-head' }, el('h3', { text: s.title ?? 'Guiones' }), stop),
      el('p', { text: `${STATE_TEXT[s.state] ?? s.state}${s.scriptId ? ` · ${mmss(s.elapsedSec)} de ${mmss(s.endAtSec ?? 0)} · pasos ${s.stepsDone} de ${s.stepsTotal}` : ''}${s.nextAtSec !== null ? ` · próximo paso a los ${mmss(s.nextAtSec)}` : ''}` }),
      log.length ? el('ul', { class: 'history' }, ...log) : null,
    )
  }

  function scriptCard(script) {
    const running = data.status.state === 'running'
    const start = el('button', { class: 'btn btn-primary', text: 'Iniciar guion', attrs: { type: 'button' }, on: { click: () => run(() => faultsApi.startScript(script.id)) } })
    start.disabled = running
    const steps = script.steps.map(step => el('li', { class: 'muted', text: `${mmss(step.at)} · ${step.kind === 'fault' ? 'falla' : 'acción'} ${step.name}` }))
    return el('article', { class: 'fault-card', attrs: { 'data-script': script.id } },
      el('h4', { text: script.title }),
      el('p', { class: 'muted', text: script.description }),
      el('p', { class: 'muted', text: `Escenario: ${script.scenario}` }),
      steps.length ? el('ul', { class: 'history', attrs: { 'aria-label': 'Pasos' } }, ...steps) : el('p', { class: 'muted', text: 'Sin pasos: usa los eventos del escenario.' }),
      el('p', { class: 'fault-expect' }, el('strong', { text: 'Qué debe contar el presentador' })),
      el('ul', {}, ...script.expect.map(note => el('li', { text: note }))),
      start,
    )
  }

  function render() {
    if (!data) return
    clear(root)
    root.append(statusCard(), el('div', { class: 'fault-cards' }, ...data.scripts.map(scriptCard)))
    if (data.scripts.length === 0) root.append(el('p', { class: 'muted', text: 'No hay guiones en la carpeta guiones.' }))
  }

  on('tab', tab => { if (tab === 'guiones') void refresh() })
  window.setInterval(() => { if (store.authed && store.tab === 'guiones') void refresh() }, 2000)
}
