/** Entry point of the console: login, header, tabs, event stream. */
import { api, ApiError, errorText, getPoint, setPoint, setUnauthorizedHandler } from './api.js'
import { attempt } from './actions.js'
import { initCameras } from './cameras.js'
import { byId, clear, el, toast } from './dom.js'
import { initFaults } from './faults.js'
import { initFindings } from './findings.js'
import { initFreeView } from './freeview.js'
import { initGuiones } from './guiones.js'
import { initMap } from './map.js'
import { initPanel } from './panel.js'
import { initReconciliation } from './reconciliation.js'
import { emit, on, select, setState, setTab, store } from './store.js'
import { onThemeChange } from './theme.js'

const loginView = byId('login-view')
const app = byId('app')
let events = null
let started = false
let reloadingTerrain = false

// ---- login ------------------------------------------------------------------------------

let booting = true

function showLogin(message = '') {
  closeEvents()
  store.authed = false
  // Several pollers can fail at once: show the login view only once.
  if (!loginView.hidden) return
  app.hidden = true
  loginView.hidden = false
  byId('login-error').textContent = message
  byId('login-token').focus()
}

setUnauthorizedHandler(() => showLogin(booting ? '' : 'La sesión terminó. Ingresa otra vez.'))

byId('login-form').addEventListener('submit', async event => {
  event.preventDefault()
  const input = byId('login-token')
  const error = byId('login-error')
  error.textContent = ''
  try {
    await api.login(input.value)
    input.value = ''
    await enter()
  }
  catch (e) {
    input.value = ''
    if (e instanceof ApiError && e.status === 401) error.textContent = 'El token no es correcto.'
    else if (e instanceof ApiError && e.status === 429) error.textContent = `Demasiados intentos. Espera ${e.retryAfter || 60} s.`
    else error.textContent = errorText(e)
  }
})

byId('btn-logout').addEventListener('click', async () => {
  await attempt(() => api.logout())
  showLogin()
})

// ---- header and controls ----------------------------------------------------------------

function formatSimTime(iso) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(String(iso))
  return m ? `${m[1]} ${m[2]}` : String(iso)
}

function renderHeader() {
  const s = store.state
  if (!s) return
  byId('scenario-line').textContent = `Punto ${s.pointId ?? s.scenario.point} · ${s.scenario.title}`
  // Local mode without token: there is no session to close.
  byId('btn-logout').hidden = s.authRequired === false
  byId('sim-time').textContent = formatSimTime(s.world.simTime)
  const status = byId('run-status')
  status.dataset.state = s.running ? 'running' : 'paused'
  status.textContent = s.running ? 'En ejecución' : 'En pausa'
  byId('btn-start').disabled = s.running
  byId('btn-pause').disabled = !s.running
  byId('btn-step').disabled = s.running
  const select_ = byId('scenario-select')
  if (select_.value !== s.scenario.id && document.activeElement !== select_) select_.value = s.scenario.id
}

for (const [id, action] of [['btn-start', 'start'], ['btn-pause', 'pause'], ['btn-step', 'step'], ['btn-reset', 'reset']]) {
  byId(id).addEventListener('click', async () => {
    try {
      setState(await api.sim(action))
    }
    catch (e) {
      toast(errorText(e))
    }
  })
}

byId('scenario-select').addEventListener('change', async event => {
  const id = event.target.value
  try {
    setState(await api.loadScenario(id))
    await refreshTerrain()
    select(null)
  }
  catch (e) {
    toast(errorText(e))
  }
})

// ---- point of the site (Fase 10) ---------------------------------------------------------

const POINT_KEY = 'sim-console-point'

/** Fills the point selector. Operating points can be chosen; points that are not activated are listed as such. */
async function loadPoints() {
  const data = await api.points()
  const node = byId('point-select')
  clear(node)
  let saved = null
  try {
    saved = window.localStorage.getItem(POINT_KEY)
  }
  catch {
    // Storage blocked: start with the first operating point.
  }
  const operating = data.points.filter(p => p.world)
  for (const point of data.points) {
    const label = point.world ? `${point.pointId} · ${point.name}` : `${point.pointId} · ${point.name} (sin activar)`
    node.append(el('option', { text: label, attrs: { value: point.pointId, ...(point.world ? {} : { disabled: '' }) } }))
  }
  const chosen = operating.find(p => p.pointId === (getPoint() ?? saved)) ?? operating.find(p => p.pointId === data.defaultPoint) ?? operating[0]
  setPoint(chosen ? chosen.pointId : null)
  if (chosen) node.value = chosen.pointId
  node.disabled = operating.length < 2
}

byId('point-select').addEventListener('change', async event => {
  const pointId = event.target.value
  setPoint(pointId)
  try {
    window.localStorage.setItem(POINT_KEY, pointId)
  }
  catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
  try {
    select(null)
    setState(await api.state())
    await loadScenarios()
    openEvents()
    emit('findings-reload')
    // The fault, guion and reconciliation views refresh for the new point.
    setTab(store.tab)
  }
  catch (e) {
    toast(errorText(e))
  }
})

async function loadScenarios() {
  const data = await api.scenarios()
  const node = byId('scenario-select')
  clear(node)
  for (const scenario of data.scenarios) node.append(el('option', { text: `${scenario.point} · ${scenario.title}`, attrs: { value: scenario.id } }))
  node.value = data.current
}

// ---- tabs -------------------------------------------------------------------------------

const TABS = ['map', 'cameras', 'free', 'findings', 'faults', 'guiones', 'reconciliation']

function showTab(tab) {
  for (const name of TABS) {
    byId(`tab-${name}`).setAttribute('aria-selected', String(name === tab))
    byId(`view-${name}`).hidden = name !== tab
  }
}

for (const name of TABS) {
  byId(`tab-${name}`).addEventListener('click', () => setTab(name))
  byId(`tab-${name}`).addEventListener('keydown', event => {
    const index = TABS.indexOf(name)
    const next = event.key === 'ArrowRight' ? TABS[(index + 1) % TABS.length] : event.key === 'ArrowLeft' ? TABS[(index + TABS.length - 1) % TABS.length] : null
    if (!next) return
    event.preventDefault()
    setTab(next)
    byId(`tab-${next}`).focus()
  })
}
on('tab', showTab)
on('show-map', () => setTab('map'))

// ---- event stream -----------------------------------------------------------------------

function closeEvents() {
  if (events) events.close()
  events = null
}

async function refreshTerrain() {
  if (reloadingTerrain) return
  reloadingTerrain = true
  try {
    setState(await api.state())
  }
  finally {
    reloadingTerrain = false
  }
}

function openEvents() {
  closeEvents()
  const source = new EventSource(api.eventsUrl())
  events = source
  source.addEventListener('open', () => { byId('run-status').dataset.state = store.state?.running ? 'running' : 'paused' })
  source.addEventListener('state', event => {
    const state = JSON.parse(event.data)
    if (state.world.scenarioId !== store.terrainScenario) {
      void refreshTerrain()
      return
    }
    setState(state)
  })
  source.addEventListener('finding', event => emit('finding', JSON.parse(event.data)))
  source.addEventListener('error', async () => {
    const status = byId('run-status')
    status.dataset.state = 'offline'
    status.textContent = 'Sin conexión'
    // EventSource retries by itself. A 401 means the session ended.
    try {
      await api.state()
    }
    catch {
      // The unauthorized handler already showed the login. Other errors: wait for the retry.
    }
  })
}

// ---- start ------------------------------------------------------------------------------

async function enter() {
  await loadPoints()
  setState(await api.state())
  await loadScenarios()
  loginView.hidden = true
  app.hidden = false
  store.authed = true
  if (!started) {
    started = true
    initMap(byId('map-canvas'), byId('map-hint'), byId('map-legend'))
    initCameras()
    initFreeView()
    initPanel()
    initFindings()
    initFaults()
    initGuiones()
    initReconciliation()
    on('state', renderHeader)
  }
  renderHeader()
  setState(store.state)
  emit('findings-reload')
  openEvents()
  setTab('map')
}

async function boot() {
  try {
    await enter()
  }
  catch {
    showLogin()
  }
  booting = false
}

onThemeChange(() => emit('theme'))
void boot()
