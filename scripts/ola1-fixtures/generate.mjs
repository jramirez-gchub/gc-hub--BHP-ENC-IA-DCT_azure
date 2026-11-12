#!/usr/bin/env node
// Synthetic data generator for the Ola 1 HSS dashboards (Torre de Control).
// Output: fixtures/ola1/dataset/*.json (raw collections) and fixtures/ola1/api/*.json (API responses).
// Deterministic: same seed -> same files. No dependencies. Run: node scripts/ola1-fixtures/generate.mjs
// All values are SIMULATED. Do not use them as real project data.

import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = join(ROOT, 'fixtures/ola1')
const SEED = 20270211

// ---------------------------------------------------------------- random
let s = SEED >>> 0
function rnd() { // mulberry32
  s = (s + 0x6d2b79f5) >>> 0
  let t = s
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const between = (a, b) => a + rnd() * (b - a)
const int = (a, b) => Math.floor(between(a, b + 1))
const pick = arr => arr[Math.floor(rnd() * arr.length)]
const chance = p => rnd() < p
function gauss() { let u = 0, v = 0; while (u === 0) u = rnd(); while (v === 0) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) }
function poisson(l) { if (l <= 0) return 0; const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= rnd() } while (p > L); return k - 1 }
function uuid() {
  const h = [...Array(32)].map(() => Math.floor(rnd() * 16).toString(16))
  h[12] = '4'; h[16] = ((parseInt(h[16], 16) & 3) | 8).toString(16)
  return `${h.slice(0, 8).join('')}-${h.slice(8, 12).join('')}-${h.slice(12, 16).join('')}-${h.slice(16, 20).join('')}-${h.slice(20).join('')}`
}
const r1 = v => Math.round(v * 10) / 10
const r2 = v => Math.round(v * 100) / 100
const r4 = v => Math.round(v * 10000) / 10000
const es = v => String(v).replace('.', ',')

// ---------------------------------------------------------------- time (America/Santiago is UTC-03:00 in summer)
const OFFSET = -3 * 3600e3
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3
const localMs = (y, m, d, hh = 0, mm = 0) => Date.UTC(y, m - 1, d, hh, mm) - OFFSET
const iso = ms => new Date(Math.round(ms / 1000) * 1000).toISOString()
const lh = ms => new Date(ms + OFFSET).getUTCHours()
const ldate = ms => new Date(ms + OFFSET).toISOString().slice(0, 10)
const localDayStart = ms => { const d = new Date(ms + OFFSET); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - OFFSET }
const shiftOf = ms => { const h = lh(ms); return h >= 8 && h < 20 ? 'day' : 'night' }

const NOW = localMs(2027, 2, 11, 14, 36)
const WINDOW_START = localMs(2027, 1, 13)
const GENERATED_AT = iso(NOW)
const DATA_AS_OF = iso(NOW - 4 * MIN)

// ---------------------------------------------------------------- catalog
const SHIFTS = [
  { id: 'day', label: 'Día', start: '08:00', end: '20:00' },
  { id: 'night', label: 'Noche', start: '20:00', end: '08:00' },
]

const EVENT_TYPES = [
  { id: 'no_helmet', label: 'Sin casco', severity: 'critical', rule: 'Persona sin casco durante 3 s o más en zona de monitoreo', minConfidence: 0.8, active: true, requirementIds: ['DET-02'], syntheticType: 'sin_casco' },
  { id: 'no_vest', label: 'Sin chaleco reflectante', severity: 'critical', rule: 'Persona sin chaleco durante 3 s o más en zona de monitoreo', minConfidence: 0.8, active: true, requirementIds: ['DET-02'], syntheticType: 'sin_chaleco' },
  { id: 'restricted_zone_entry', label: 'Ingreso a zona restringida', severity: 'critical', rule: 'Centro de la persona dentro de un polígono restringido o de exclusión', minConfidence: 0.7, active: true, requirementIds: ['DET-04', 'DET-06'], syntheticType: 'ingreso_zona_restringida' },
  { id: 'person_vehicle_proximity', label: 'Persona a menos de 12 m de equipo móvil', severity: 'critical', rule: 'Distancia menor que 12 m con un equipo en movimiento', minConfidence: 0.7, active: true, requirementIds: ['DET-07', 'TBD-03'], syntheticType: 'interaccion_persona_vehiculo', params: { distanceM: 12 } },
  { id: 'phone_in_prohibited_zone', label: 'Uso de celular en zona prohibida', severity: 'critical', rule: 'Uso de celular dentro de una zona marcada como prohibida', minConfidence: 0.75, active: true, requirementIds: ['DET-08', 'TBD-03'], syntheticType: 'uso_celular_zona_prohibida' },
  { id: 'phone_use', label: 'Uso de celular', severity: 'non_critical', rule: 'Uso de celular fuera de zona prohibida. Va solo al reporte diario.', minConfidence: 0.75, active: true, requirementIds: ['DET-08', 'PUB-03'], syntheticType: 'uso_celular' },
]
const ET = Object.fromEntries(EVENT_TYPES.map(e => [e.id, e]))

// Synthetic videos (Ola1_Videos_Sinteticos) that show each event type. Used as evidence source in dev.
const SYN_VIDEOS = {
  no_helmet: [['V02_dia_retiro_casco_y_jockey.mp4', 0], ['V06_atardecer_contraluz.mp4', 0], ['V07_noche_torres_iluminacion.mp4', 0], ['V08_polvo_en_suspension.mp4', 0], ['V09_ptz_zoom_larga_distancia.mp4', 0], ['V10_celular_zona_y_oclusion.mp4', 0]],
  no_vest: [['V03_dia_sin_chaleco.mp4', 0], ['V06_atardecer_contraluz.mp4', 0], ['V07_noche_torres_iluminacion.mp4', 0], ['V08_polvo_en_suspension.mp4', 0], ['V09_ptz_zoom_larga_distancia.mp4', 0]],
  restricted_zone_entry: [['V04_ingreso_zona_exclusion_excavadora.mp4', 8.93], ['V05_cruce_peaton_camino_acarreo.mp4', 9.53], ['V10_celular_zona_y_oclusion.mp4', 6.4]],
  person_vehicle_proximity: [['V04_ingreso_zona_exclusion_excavadora.mp4', 8.67], ['V05_cruce_peaton_camino_acarreo.mp4', 10.6], ['V08_polvo_en_suspension.mp4', 14.53], ['V10_celular_zona_y_oclusion.mp4', 15.27]],
  phone_in_prohibited_zone: [['V10_celular_zona_y_oclusion.mp4', 6.4]],
  phone_use: [['V10_celular_zona_y_oclusion.mp4', 4.0]],
}
const conditionVideo = { night: 'V07_noche_torres_iluminacion.mp4', dust: 'V08_polvo_en_suspension.mp4', backlight: 'V06_atardecer_contraluz.mp4' }

const POINT_DEFS = [
  { code: 'P-01', name: 'Frente Norte · Plataforma 1', front: 'Plataforma 1', activatedAt: localMs(2027, 1, 12, 9), lat: -24.2741, lon: -69.0712, base: 1.0, map: { x: 200, y: 120 } },
  { code: 'P-02', name: 'Camino de acarreo km 2', front: 'Camino de acarreo', activatedAt: localMs(2027, 1, 19, 9), lat: -24.2688, lon: -69.0589, base: 0.85, map: { x: 360, y: 90 } },
  { code: 'P-03', name: 'Acopio Sur', front: 'Acopio Sur', activatedAt: localMs(2027, 1, 26, 9), lat: -24.2853, lon: -69.0497, base: 0.9, map: { x: 470, y: 230 } },
  { code: 'P-04', name: 'Excavación Plataforma 3', front: 'Plataforma 3', activatedAt: localMs(2027, 2, 2, 9), lat: -24.2832, lon: -69.0655, base: 0.95, map: { x: 280, y: 250 } },
]
const INACTIVE = [
  { code: 'P-05', activation: 'go_no_go_pending', note: 'Go/No-Go de BHP en evaluación', map: { x: 90, y: 70 } },
  { code: 'P-06', activation: 'available', map: { x: 540, y: 60 } },
  { code: 'P-07', activation: 'available', map: { x: 560, y: 150 } },
  { code: 'P-08', activation: 'available', map: { x: 110, y: 250 } },
  { code: 'P-09', activation: 'available', map: { x: 400, y: 290 } },
  { code: 'P-10', activation: 'available', map: { x: 160, y: 190 } },
]

function circle(cx, cy, r, n = 16) { return [...Array(n)].map((_, i) => [r1(cx + r * Math.cos(2 * Math.PI * i / n)), r1(cy + r * Math.sin(2 * Math.PI * i / n))]) }
// Zone polygons in local meters relative to the point (x = east, y = north). Area of reference 100 x 100 m (HW-14).
const ZONE_DEFS = {
  'P-01': [
    { key: 'ACC', name: 'Z-Acceso', kind: 'monitoring', polygon: [[-45, 30], [-10, 32], [-8, 0], [-44, -2]], cams: ['PTZ-1'], nc: 0.040, traffic: 1.1, types: ['no_helmet', 'no_vest', 'phone_use'] },
    { key: 'EXC', name: 'Z-Excavación', kind: 'monitoring', polygon: [[10, 28], [48, 24], [44, -20], [12, -16]], cams: ['PTZ-2', 'PTZ-3'], nc: 0.075, traffic: 1.0, types: ['no_helmet', 'no_vest', 'phone_use', 'person_vehicle_proximity'] },
    { key: 'EXE', name: 'Z-Exclusión excavadora', kind: 'exclusion', polygon: circle(30, 4, 12), cams: ['PTZ-3'], nc: 0.06, traffic: 0.15, types: ['restricted_zone_entry', 'person_vehicle_proximity', 'phone_in_prohibited_zone'] },
  ],
  'P-02': [
    { key: 'CAM', name: 'Z-Camino acarreo', kind: 'restricted', polygon: [[-50, -10], [50, 8], [50, -6], [-50, -24]], cams: ['PTZ-1', 'PTZ-2'], nc: 0.05, traffic: 0.35, types: ['restricted_zone_entry', 'person_vehicle_proximity', 'phone_in_prohibited_zone'] },
    { key: 'BER', name: 'Z-Berma y señalero', kind: 'monitoring', polygon: [[-48, 20], [48, 34], [48, 12], [-48, -6]], cams: ['PTZ-2', 'PTZ-3'], nc: 0.050, traffic: 0.9, types: ['no_helmet', 'no_vest', 'phone_use'] },
  ],
  'P-03': [
    { key: 'ACO', name: 'Z-Acopio Sur', kind: 'monitoring', polygon: [[-46, 40], [20, 44], [24, -10], [-42, -14]], cams: ['PTZ-1', 'PTZ-2'], nc: 0.115, traffic: 1.0, types: ['no_helmet', 'no_vest', 'phone_use'] },
    { key: 'CAR', name: 'Z-Carguío', kind: 'exclusion', polygon: [[26, 30], [48, 30], [48, 6], [26, 6]], cams: ['PTZ-3'], nc: 0.05, traffic: 0.12, types: ['restricted_zone_entry', 'person_vehicle_proximity'] },
  ],
  'P-04': [
    { key: 'PL3', name: 'Z-Plataforma 3', kind: 'monitoring', polygon: [[-40, 36], [40, 36], [40, -20], [-40, -20]], cams: ['PTZ-1', 'PTZ-2'], nc: 0.070, traffic: 1.0, types: ['no_helmet', 'no_vest', 'phone_use'] },
    { key: 'TAL', name: 'Z-Borde de talud', kind: 'restricted', polygon: [[-48, -28], [48, -28], [48, -46], [-48, -46]], cams: ['PTZ-3'], nc: 0.05, traffic: 0.1, types: ['restricted_zone_entry'] },
  ],
}
const ZONE_KIND_LABEL = { monitoring: 'Zona de monitoreo', restricted: 'Zona restringida', exclusion: 'Zona de exclusión de equipo', operational_limit: 'Límite operacional' }

const CAMERA_DEFS = [
  { code: 'PTZ-1', kind: 'ptz_ai', panDeg: 210, fovDeg: 60, rangeM: 60 },
  { code: 'PTZ-2', kind: 'ptz_ai', panDeg: 330, fovDeg: 60, rangeM: 60 },
  { code: 'PTZ-3', kind: 'ptz_ai', panDeg: 90, fovDeg: 60, rangeM: 60 },
  { code: 'TOP', kind: 'top_ptz', panDeg: 214, fovDeg: 8, rangeM: 250, zoom: 12 },
]

const USERS = [
  { sub: 'u-viewer-01', name: 'Ejecutivo BHP 01', initials: 'EB', roles: ['viewer'], pointScope: 'all' },
  { sub: 'u-viewer-02', name: 'Evaluador BHP 01', initials: 'EV', roles: ['viewer'], pointScope: 'all' },
  { sub: 'u-analyst-01', name: 'Analista Torre 01', initials: 'AN', roles: ['analyst'], pointScope: 'all' },
  { sub: 'u-analyst-02', name: 'Analista Torre 02', initials: 'AT', roles: ['analyst'], pointScope: 'all' },
  { sub: 'u-analyst-03', name: 'Especialista HSS 01', initials: 'HS', roles: ['analyst'], pointScope: ['P-01', 'P-02'] },
  { sub: 'u-admin-01', name: 'Operación GC-HUB 01', initials: 'OG', roles: ['admin'], pointScope: 'all' },
]
const REVIEWERS = USERS.filter(u => u.roles.includes('analyst'))
const userRef = u => ({ sub: u.sub, name: u.name, initials: u.initials })

const MODEL = { id: 'epp-v1.3', rulesVersion: 'r-07' }

// ---------------------------------------------------------------- points, cameras, zones
const points = POINT_DEFS.map(d => ({ id: d.code, ...d }))
const cameras = []
const zones = []
for (const p of points) {
  for (const c of CAMERA_DEFS) cameras.push({ id: `${p.code}-${c.code}`, pointId: p.code, code: c.code, kind: c.kind, label: c.kind === 'top_ptz' ? 'Cámara superior' : `${c.code} · IA`, panDeg: c.panDeg, fovDeg: c.fovDeg, rangeM: c.rangeM, ...(c.zoom ? { maxOpticalZoom: 30, currentZoom: c.zoom } : {}), protocol: ['ONVIF', 'RTSP'] })
  for (const z of ZONE_DEFS[p.code]) zones.push({ id: `Z-${p.code.replace('-', '')}-${z.key}`, pointId: p.code, name: z.name, kind: z.kind, kindLabel: ZONE_KIND_LABEL[z.kind], polygon: z.polygon, cameraIds: z.cams.map(c => `${p.code}-${c}`), activeEventTypeIds: z.types, schedule: 'always', publishedVersion: 0, _def: z })
}

// ---------------------------------------------------------------- outages (link or power). Minutes without data.
const outages = [
  { pointId: 'P-01', start: localMs(2027, 1, 21, 15, 10), end: localMs(2027, 1, 21, 15, 38), cause: 'link', note: 'Corte del enlace satelital. Failover a 5G sin cobertura.' },
  { pointId: 'P-01', start: localMs(2027, 2, 3, 4, 20), end: localMs(2027, 2, 3, 5, 5), cause: 'edge', note: 'Reinicio del cómputo de borde por actualización.' },
  { pointId: 'P-02', start: localMs(2027, 1, 27, 17, 5), end: localMs(2027, 1, 27, 17, 48), cause: 'link', note: 'Corte del enlace satelital por polvo en antena.' },
  { pointId: 'P-02', start: localMs(2027, 2, 8, 11, 30), end: localMs(2027, 2, 8, 12, 2), cause: 'link', note: 'Corte del enlace satelital.' },
  { pointId: 'P-03', start: localMs(2027, 2, 4, 2, 0), end: localMs(2027, 2, 4, 5, 10), cause: 'power', note: 'Batería bajo el umbral de corte. Paneles con polvo.' },
  { pointId: 'P-04', start: localMs(2027, 2, 6, 19, 30), end: localMs(2027, 2, 7, 9, 40), cause: 'power', note: 'Falla del controlador MPPT. Reemplazo en sitio.' },
  { pointId: 'P-04', start: localMs(2027, 2, 11, 14, 18), end: null, cause: 'link', note: 'Sin enlace satelital. 5G sin cobertura en la ubicación.' },
]
const outageAt = (pointId, ms) => outages.find(o => o.pointId === pointId && ms >= o.start && ms < (o.end ?? Infinity))
const linkBackAfter = (pointId, ms) => { const o = outageAt(pointId, ms); return o ? (o.end ?? null) : ms }

// ---------------------------------------------------------------- hourly observation buckets + findings
function conditionFor(pointId, ms) {
  const h = lh(ms)
  if (h >= 20 || h < 7) return 'night'
  if (h >= 18 && chance(0.55)) return 'backlight'
  const dustP = (h >= 13 && h < 18 ? 0.35 : 0.08) * (pointId === 'P-02' ? 1.8 : pointId === 'P-03' ? 1.3 : 1)
  if (chance(Math.min(dustP, 0.8))) return 'dust'
  return 'normal'
}
const TP_BY_COND = { normal: 0.95, backlight: 0.9, dust: 0.83, night: 0.87 }

const buckets = []
const findings = []
let seq = 0

function makeFinding({ point, zone, typeId, captured, condition }) {
  const et = ET[typeId]
  const cam = pick(zone.cameraIds)
  const out = outageAt(point.id, captured)
  if (out && out.cause !== 'link') return null // no power or edge down: nothing detected
  const detected = captured + between(0.4, 1.8) * 1000
  let latencyS = Math.exp(Math.log(41) + 0.55 * gauss())
  latencyS = Math.max(9, latencyS)
  let published = detected + latencyS * 1000
  let queued = false
  if (out) { // link outage: event waits in the local queue
    queued = true
    if (out.end == null) published = null
    else published = out.end + between(5, 60) * 1000
  }
  if (published != null && published > NOW) published = null
  const truePositive = chance(TP_BY_COND[condition])
  const conf = truePositive ? r2(between(et.minConfidence + 0.02, 0.98)) : r2(between(et.minConfidence, et.minConfidence + 0.12))
  const vids = SYN_VIDEOS[typeId]
  let video = pick(vids)
  if (conditionVideo[condition] && vids.some(v => v[0] === conditionVideo[condition])) video = vids.find(v => v[0] === conditionVideo[condition])
  const xy = randomPointIn(zone.polygon)
  seq++
  const f = {
    id: uuid(),
    code: `H-${String(seq).padStart(5, '0')}`,
    typeId,
    severity: et.severity,
    pointId: point.id,
    zoneId: zone.id,
    cameraId: cam,
    capturedAt: iso(captured),
    detectedAt: iso(detected),
    publishedAt: published ? iso(published) : null,
    latencySeconds: published ? Math.round((published - captured) / 1000) : null,
    publishedOnTime: published ? (published - captured) <= 120e3 : null,
    queuedLocally: queued,
    shift: shiftOf(captured),
    condition,
    confidence: conf,
    modelVersion: captured < localMs(2027, 1, 29) ? 'epp-v1.2' : MODEL.id,
    rulesVersion: captured < localMs(2027, 1, 29) ? 'r-05' : MODEL.rulesVersion,
    location: { x: xy[0], y: xy[1], lat: r4(point.lat + xy[1] / 111320), lon: r4(point.lon + xy[0] / (111320 * Math.cos(point.lat * Math.PI / 180))) },
    groupSize: chance(0.06) ? 2 : 1,
    evidence: {
      anonymized: true,
      anonymizedAt: 'edge',
      imageUrl: null, // set below
      clipUrl: null,
      clipSeconds: 20,
      complete: true,
      boxes: [{ label: et.label, ok: false, bbox: [r2(between(0.15, 0.7)), r2(between(0.3, 0.55)), r2(between(0.05, 0.1)), r2(between(0.18, 0.3))] }],
      syntheticSource: { video: video[0], startSeconds: video[1], thumbnail: video[0].replace('.mp4', '_miniatura.jpg') },
    },
    review: { status: 'pending', decidedAt: null, decidedBy: null, reason: null, note: null, escalatedTo: null },
    preserved: false,
    _truePositive: truePositive,
  }
  if (chance(0.5)) f.evidence.boxes.push({ label: 'Persona con EPP', ok: true, bbox: [r2(between(0.1, 0.8)), r2(between(0.3, 0.55)), r2(between(0.05, 0.09)), r2(between(0.18, 0.28))] })
  f.evidence.imageUrl = `/api/ola1/findings/${f.id}/evidence/image`
  f.evidence.clipUrl = `/api/ola1/findings/${f.id}/evidence/clip`
  if (queued && chance(0.35)) { f.evidence.complete = false; f.evidence.clipUrl = null }
  if (!queued && chance(0.008)) { f.evidence.complete = false; f.evidence.clipUrl = null }
  return f
}
function randomPointIn(poly) {
  const xs = poly.map(p => p[0]), ys = poly.map(p => p[1])
  for (let i = 0; i < 40; i++) {
    const x = between(Math.min(...xs), Math.max(...xs)), y = between(Math.min(...ys), Math.max(...ys))
    if (inside([x, y], poly)) return [r1(x), r1(y)]
  }
  return [r1(xs.reduce((a, b) => a + b) / xs.length), r1(ys.reduce((a, b) => a + b) / ys.length)]
}
function inside(pt, poly) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c } return c }

for (const p of points) {
  const pz = zones.filter(z => z.pointId === p.id)
  for (let t = Math.max(WINDOW_START, Math.ceil(p.activatedAt / HOUR) * HOUR); t < NOW; t += HOUR) {
    const h = lh(t)
    const day = h >= 8 && h < 20
    const activity = day ? (h === 13 ? 0.6 : 1) : (h >= 20 && h < 23 ? 0.55 : 0.3)
    const weekend = new Date(t + OFFSET).getUTCDay() === 0 ? 0.7 : 1
    for (const z of pz) {
      const def = z._def
      const condition = conditionFor(p.id, t)
      const out = outageAt(p.id, t)
      const hourEnd = Math.min(t + HOUR, NOW)
      const frac = (hourEnd - t) / HOUR
      if (out && out.cause !== 'link') { buckets.push({ pointId: p.id, zoneId: z.id, hourStart: iso(t), shift: shiftOf(t), condition, observations: 0, compliant: 0, noHelmet: 0, noVest: 0, dataGap: true }); continue }
      const obs = Math.round(poisson(18 * p.base * def.traffic * activity * weekend * frac))
      let rate = def.nc + ([7, 8, 19, 20].includes(h) ? 0.055 : 0) + (!day ? 0.03 : 0) + (condition === 'dust' ? 0.01 : 0) + gauss() * 0.008
      // P-03 improves after the HSS talk on 2027-02-05
      if (p.id === 'P-03' && t > localMs(2027, 2, 5)) rate -= 0.02
      rate = Math.max(0.005, Math.min(0.4, rate))
      const epp = def.types.includes('no_helmet')
      let noHelmet = 0, noVest = 0
      if (epp) { for (let i = 0; i < obs; i++) if (chance(rate)) { if (chance(0.55)) noHelmet++; else noVest++ } }
      buckets.push({ pointId: p.id, zoneId: z.id, hourStart: iso(t), shift: shiftOf(t), condition, observations: obs, compliant: obs - noHelmet - noVest, noHelmet, noVest, dataGap: false })
      const mk = (typeId, n) => { for (let i = 0; i < n; i++) { const f = makeFinding({ point: p, zone: z, typeId, captured: t + between(0, (hourEnd - t)), condition }); if (f) findings.push(f) } }
      mk('no_helmet', noHelmet); mk('no_vest', noVest)
      if (def.types.includes('phone_use')) mk('phone_use', poisson(0.1 * activity * frac))
      if (def.types.includes('restricted_zone_entry')) mk('restricted_zone_entry', poisson((def.kind === 'exclusion' ? 0.05 : 0.07) * activity * frac))
      if (def.types.includes('person_vehicle_proximity')) mk('person_vehicle_proximity', poisson(0.035 * activity * frac))
      if (def.types.includes('phone_in_prohibited_zone')) mk('phone_in_prohibited_zone', poisson(0.012 * activity * frac))
    }
  }
}
// P-04 is offline since 14:18: a few events wait in the local queue (not published yet).
{ const p4 = points.find(p => p.id === 'P-04'); const z = zones.find(z => z.id === 'Z-P04-PL3'); for (const m of [3, 7, 12]) { const f = makeFinding({ point: p4, zone: z, typeId: m === 7 ? 'no_vest' : 'no_helmet', captured: localMs(2027, 2, 11, 14, 18) + m * MIN, condition: 'dust' }); if (f) findings.push(f) } }
findings.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
findings.forEach((f, i) => { f.code = `H-${String(i + 1).padStart(5, '0')}` })

// ---------------------------------------------------------------- human review
const ESC_TO = ['HSS BHP · Supervisor de turno', 'HSS BHP · Jefe de área', 'EPCM · Supervisor de frente']
const DISMISS_REASONS = ['false_positive', 'duplicate', 'outside_zone', 'other']
for (const f of findings) {
  const cap = Date.parse(f.capturedAt)
  if (!f.publishedAt) continue
  const pub = Date.parse(f.publishedAt)
  const age = NOW - pub
  const reviewDelay = Math.exp(Math.log(9) + 0.8 * gauss()) * MIN
  const reviewedP = f.severity === 'critical' ? (age > 4 * HOUR ? 1 : 0.97) : 0.8
  if (age < between(25, 70) * MIN) continue // recent: still pending
  if (pub + reviewDelay > NOW) continue
  if (!chance(reviewedP)) continue
  const who = pick(REVIEWERS)
  const at = Math.min(pub + reviewDelay, NOW - MIN)
  f.review.decidedAt = iso(at)
  f.review.decidedBy = userRef(who)
  if (!f._truePositive) { f.review.status = 'dismissed'; f.review.reason = chance(0.8) ? 'false_positive' : pick(DISMISS_REASONS) }
  else if (f.severity === 'critical' && ['restricted_zone_entry', 'person_vehicle_proximity', 'phone_in_prohibited_zone'].includes(f.typeId) && chance(0.35)) { f.review.status = 'escalated'; f.review.escalatedTo = pick(ESC_TO); f.review.note = 'Se informa al supervisor del frente para charla preventiva.' }
  else { f.review.status = 'confirmed'; if (chance(0.08)) f.review.note = 'Hallazgo correcto. Sin acción adicional.' }
  if (f.review.status === 'escalated' && chance(0.3)) f.preserved = true
  void cap
}
// Story for "now": last critical findings in the current day shift.
const shiftStart = localMs(2027, 2, 11, 8)

// ---------------------------------------------------------------- helpers for aggregates
const inRange = (ms, a, b) => ms >= a && ms < b
const fAt = f => Date.parse(f.capturedAt)
const sum = (arr, k) => arr.reduce((a, x) => a + (typeof k === 'function' ? k(x) : x[k]), 0)
const pct = (a, b) => b ? r1(a / b * 100) : null
const median = arr => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
const pctl = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))] }
const bAt = b => Date.parse(b.hourStart)
function compliance(bs) { const o = sum(bs, 'observations'); const c = sum(bs, 'compliant'); return { observations: o, compliant: c, nonCompliance: o - c, rate: pct(c, o) } }
function eppBuckets(bs) { return bs.filter(b => ZONE_DEFS[b.pointId].find(z => `Z-${b.pointId.replace('-', '')}-${z.key}` === b.zoneId).types.includes('no_helmet')) }

function committedMinutes(pointId, a, b) { const p = points.find(x => x.id === pointId); const s0 = Math.max(a, p.activatedAt); return Math.max(0, (b - s0) / MIN) }
function downMinutes(pointId, a, b) { return sum(outages.filter(o => o.pointId === pointId), o => Math.max(0, (Math.min(o.end ?? NOW, b) - Math.max(o.start, a)) / MIN)) }
function availability(pointId, a, b) { const c = committedMinutes(pointId, a, b); if (!c) return null; return r1((1 - downMinutes(pointId, a, b) / c) * 100) }
function aggAvailability(a, b) { const c = sum(points, p => committedMinutes(p.id, a, b)); const d = sum(points, p => downMinutes(p.id, a, b)); return r1((1 - d / c) * 100) }

// ---------------------------------------------------------------- telemetry (24 h, 5 min)
const pointNow = {
  'P-01': { status: 'operating', socStart: 96, link: 'starlink', latency: 48, temp: 54, fps: 15, lastSignal: NOW - 12e3 },
  'P-02': { status: 'operating', socStart: 93, link: 'starlink', latency: 52, temp: 51, fps: 15, lastSignal: NOW - 8e3 },
  'P-03': { status: 'attention', socStart: 30, link: 'starlink', latency: 61, temp: 49, fps: 15, lastSignal: NOW - 21e3, reason: 'Batería bajo 25 %. Aporte solar bajo por polvo en paneles.' },
  'P-04': { status: 'offline', socStart: 96, link: 'none', latency: null, temp: null, fps: null, lastSignal: localMs(2027, 2, 11, 14, 18), reason: 'Sin enlace desde 14:18. 5G sin cobertura en la ubicación.' },
}
const BATT_WH = 5280, LOAD_W = 149
function telemetry(pointId) {
  const n = pointNow[pointId]
  const dustFactor = pointId === 'P-03' ? 0.32 : pointId === 'P-02' ? 0.85 : 1
  const samples = []
  // forward simulation with clamp; find the start SOC that ends near the current SOC
  const simulate = (s0, arr) => { let x = s0; const out = []; for (const a of arr) { out.push(x); x = Math.max(3, Math.min(100, x + ((a.solar - LOAD_W) * (5 / 60)) / BATT_WH * 100)) } return { out, end: x } }
  let soc = n.soc
  const steps = 288
  const arr = []
  for (let i = 0; i < steps; i++) {
    const t = NOW - i * 5 * MIN
    const hh = lh(t) + new Date(t + OFFSET).getUTCMinutes() / 60
    const solar = hh > 7 && hh < 20.5 ? Math.max(0, Math.sin(Math.PI * (hh - 7) / 13.5)) * 1150 * dustFactor * (0.92 + rnd() * 0.08) : 0
    arr.push({ t, solar })
  }
  arr.reverse() // oldest first
  const socSeries = simulate(n.socStart, arr).out
  arr.forEach((a, i) => { a.soc = socSeries[i] })
  arr.reverse()
  for (const a of arr) { // newest first
    soc = a.soc
    const out = outageAt(pointId, a.t)
    const linkUp = !(out && out.cause === 'link') && !(out && out.cause !== 'link')
    if (out) { samples.push({ at: iso(a.t), noData: true, reason: out.cause, batterySocPct: null, solarW: null, loadW: null, linkType: 'none', linkLatencyMs: null, edgeTempC: null, inferenceFps: null, camerasOnline: 0 }); continue }
    samples.push({
      at: iso(a.t), noData: false,
      batterySocPct: r1(Math.max(3, Math.min(100, soc))),
      solarW: Math.round(a.solar),
      loadW: Math.round(LOAD_W + gauss() * 6),
      linkType: out ? 'none' : 'starlink',
      linkLatencyMs: out ? null : Math.round(n.latency ? n.latency + gauss() * 4 + (chance(0.03) ? 25 : 0) : 50 + gauss() * 4),
      edgeTempC: out && out.cause !== 'link' ? null : r1((n.temp ?? 50) - 16 + Math.max(0, Math.sin(Math.PI * (lh(a.t) - 7) / 13)) * 18 + gauss()),
      inferenceFps: out && out.cause !== 'link' ? null : (15 - (chance(0.02) ? 3 : 0)),
      camerasOnline: out ? 0 : 4,
    })
    void linkUp
  }
  return samples.reverse()
}

const TELE = {}
for (const p of points) { TELE[p.id] = telemetry(p.id); const last = TELE[p.id].filter(x => !x.noData).at(-1); pointNow[p.id].soc = Math.round(last.batterySocPct) }

// ---------------------------------------------------------------- incidents & maintenance
const incidents = [
  { id: 'INC-0001', pointId: 'P-01', component: 'link', title: 'Corte del enlace satelital', openedAt: iso(localMs(2027, 1, 21, 15, 12)), status: 'resolved', resolvedAt: iso(localMs(2027, 1, 21, 15, 40)), rootCause: 'Interrupción del proveedor satelital.', correctiveAction: 'Sin acción. Monitoreo del proveedor.' },
  { id: 'INC-0002', pointId: 'P-02', component: 'link', title: 'Corte del enlace por polvo en antena', openedAt: iso(localMs(2027, 1, 27, 17, 8)), status: 'resolved', resolvedAt: iso(localMs(2027, 1, 27, 17, 50)), rootCause: 'Acumulación de polvo en la antena.', correctiveAction: 'Limpieza de antena agregada al plan preventivo semanal.' },
  { id: 'INC-0003', pointId: 'P-01', component: 'edge', title: 'Reinicio del cómputo de borde', openedAt: iso(localMs(2027, 2, 3, 4, 22)), status: 'resolved', resolvedAt: iso(localMs(2027, 2, 3, 5, 6)), rootCause: 'Actualización del modelo epp-v1.3 fuera de ventana.', correctiveAction: 'Actualizaciones solo en ventana de mantención.' },
  { id: 'INC-0004', pointId: 'P-03', component: 'energy', title: 'Corte de energía por batería baja', openedAt: iso(localMs(2027, 2, 4, 2, 2)), status: 'resolved', resolvedAt: iso(localMs(2027, 2, 4, 5, 12)), rootCause: 'Paneles con polvo. Aporte solar bajo.', correctiveAction: 'Limpieza de paneles cada 3 días.' },
  { id: 'INC-0005', pointId: 'P-04', component: 'energy', title: 'Falla del controlador MPPT', openedAt: iso(localMs(2027, 2, 6, 19, 35)), status: 'resolved', resolvedAt: iso(localMs(2027, 2, 7, 9, 42)), rootCause: 'Falla de hardware del controlador.', correctiveAction: 'Reemplazo con repuesto en stock.', slaBreached: true },
  { id: 'INC-0006', pointId: 'P-02', component: 'link', title: 'Corte del enlace satelital', openedAt: iso(localMs(2027, 2, 8, 11, 32)), status: 'resolved', resolvedAt: iso(localMs(2027, 2, 8, 12, 4)), rootCause: 'Interrupción del proveedor satelital.', correctiveAction: 'Sin acción.' },
  { id: 'INC-0007', pointId: 'P-03', component: 'energy', title: 'Batería bajo 25 %', openedAt: iso(localMs(2027, 2, 11, 13, 47)), status: 'assigned', resolvedAt: null, rootCause: null, correctiveAction: null, note: 'Aporte solar bajo por polvo en paneles.' },
  { id: 'INC-0008', pointId: 'P-04', component: 'link', title: 'Sin enlace satelital', openedAt: iso(localMs(2027, 2, 11, 14, 19)), status: 'open', resolvedAt: null, rootCause: null, correctiveAction: null, note: '5G sin cobertura. Eventos en cola local.' },
].map(i => {
  const responseMin = 60, resolveMin = 8 * 60 // proposal, TBD-18
  const opened = Date.parse(i.openedAt)
  return {
    ...i,
    pointName: points.find(p => p.id === i.pointId).name,
    componentLabel: { link: 'Enlace', energy: 'Energía', edge: 'Cómputo de borde', camera: 'Cámara', platform: 'Plataforma' }[i.component],
    assignee: i.status === 'open' ? null : userRef(USERS[5]),
    sla: { responseMinutes: responseMin, resolutionMinutes: resolveMin, responseDueAt: iso(opened + responseMin * MIN), resolutionDueAt: iso(opened + resolveMin * MIN), proposal: true, tbdId: 'TBD-18' },
    slaBreached: i.slaBreached ?? false,
    slaAtRisk: i.status !== 'resolved' && (opened + responseMin * MIN - NOW) < 45 * MIN,
  }
})
const maintenance = [
  { id: 'MNT-0011', pointId: 'P-02', kind: 'preventive', title: 'Limpieza de lentes, antena y paneles', start: iso(localMs(2027, 2, 16, 9)), end: iso(localMs(2027, 2, 16, 11)), impact: 'Cámaras PTZ-1 a PTZ-3 sin analítica durante 2 h.', status: 'scheduled', excludedFromAvailability: true },
  { id: 'MNT-0012', pointId: 'P-03', kind: 'preventive', title: 'Limpieza de paneles solares', start: iso(localMs(2027, 2, 12, 8)), end: iso(localMs(2027, 2, 12, 9)), impact: 'Sin impacto en la captura.', status: 'scheduled', excludedFromAvailability: true },
  { id: 'MNT-0013', pointId: 'P-01', kind: 'model_update', title: 'Actualización del modelo a epp-v1.4', start: iso(localMs(2027, 2, 18, 3)), end: iso(localMs(2027, 2, 18, 4)), impact: 'Analítica detenida 1 h.', status: 'scheduled', excludedFromAvailability: true },
  { id: 'MNT-0010', pointId: 'P-01', kind: 'preventive', title: 'Inspección y calibración de cámaras', start: iso(localMs(2027, 2, 9, 9)), end: iso(localMs(2027, 2, 9, 10, 30)), impact: 'Sin analítica 1,5 h.', status: 'done', excludedFromAvailability: true },
]

// ---------------------------------------------------------------- write helpers
for (const d of ['api', 'dataset', 'manifest.json']) rmSync(join(OUT, d), { recursive: true, force: true }) // keep README.md
const files = []
function write(rel, data) {
  const p = join(OUT, rel)
  mkdirSync(dirname(p), { recursive: true })
  const body = rel.endsWith('.ndjson') ? data : rel.startsWith('dataset/') && Array.isArray(data) && data.length > 500 ? '[\n' + data.map(x => JSON.stringify(x)).join(',\n') + '\n]\n' : JSON.stringify(data, null, 2) + '\n'
  writeFileSync(p, body)
  files.push({ rel, bytes: Buffer.byteLength(body) })
}
const envelope = (extra = {}) => ({ generatedAt: GENERATED_AT, dataAsOf: DATA_AS_OF, simulated: true, ...extra })
const publicFinding = f => { const { _truePositive, ...rest } = f; void _truePositive; return rest }
const zonesPublic = zones.map(({ _def, ...z }) => { void _def; return z })

// ---------------------------------------------------------------- DTO builders
const typeLabel = id => ET[id].label
const zoneName = id => zones.find(z => z.id === id).name
const pointName = id => points.find(p => p.id === id).name
function findingListItem(f) {
  return {
    id: f.id, code: f.code, typeId: f.typeId, typeLabel: typeLabel(f.typeId), severity: f.severity,
    pointId: f.pointId, zoneId: f.zoneId, zoneName: zoneName(f.zoneId), cameraId: f.cameraId,
    capturedAt: f.capturedAt, publishedAt: f.publishedAt, latencySeconds: f.latencySeconds, publishedOnTime: f.publishedOnTime,
    shift: f.shift, condition: f.condition, confidence: f.confidence, groupSize: f.groupSize,
    reviewStatus: f.review.status, thumbnailUrl: `/api/ola1/findings/${f.id}/evidence/thumbnail`,
  }
}
function findingDetail(f) {
  const cap = Date.parse(f.capturedAt)
  const trace = [
    { step: 'captured', label: `Captura en ${f.cameraId.split('-').slice(2).join('-')}`, at: f.capturedAt, actor: { kind: 'system', id: `${f.pointId}-edge` } },
    { step: 'detected', label: 'Detección y anonimización en el borde', at: f.detectedAt, actor: { kind: 'system', id: `${f.pointId}-edge` }, detail: { modelVersion: f.modelVersion, rulesVersion: f.rulesVersion } },
  ]
  if (f.queuedLocally) trace.push({ step: 'queued', label: 'En cola local por falta de enlace', at: f.detectedAt, actor: { kind: 'system', id: `${f.pointId}-edge` } })
  if (f.publishedAt) trace.push({ step: 'published', label: 'Publicado en la plataforma', at: f.publishedAt, actor: { kind: 'system', id: 'platform' } })
  if (f.publishedAt) { const v = Date.parse(f.publishedAt) + 2 * MIN; if (v < NOW) trace.push({ step: 'viewed', label: 'Visto en la Torre de Control', at: iso(Math.min(v, f.review.decidedAt ? Date.parse(f.review.decidedAt) - 30e3 : v)), actor: { kind: 'user', ...(f.review.decidedBy ?? userRef(USERS[2])) } }) }
  if (f.review.decidedAt) trace.push({ step: 'decided', label: { confirmed: 'Hallazgo confirmado', dismissed: 'Hallazgo descartado', escalated: `Escalado a ${f.review.escalatedTo}` }[f.review.status], at: f.review.decidedAt, actor: { kind: 'user', ...f.review.decidedBy } })
  if (f.preserved) trace.push({ step: 'preserved', label: 'Evidencia preservada (retención extendida)', at: iso(Date.parse(f.review.decidedAt) + 5 * MIN), actor: { kind: 'user', ...userRef(USERS[5]) }, detail: { reason: 'investigation' } })
  const reportDay = localDayStart(cap) + DAY + 6 * HOUR
  if (reportDay < NOW) trace.push({ step: 'reported', label: `Incluido en el reporte diario ${ldate(cap)}`, at: iso(reportDay), actor: { kind: 'system', id: 'reports' } })
  const zone = zones.find(z => z.id === f.zoneId)
  return {
    ...findingListItem(f),
    typeRule: ET[f.typeId].rule,
    pointName: pointName(f.pointId),
    zoneKind: zone.kind,
    detectedAt: f.detectedAt,
    queuedLocally: f.queuedLocally,
    modelVersion: f.modelVersion,
    rulesVersion: f.rulesVersion,
    location: f.location,
    evidence: f.evidence,
    review: f.review,
    preserved: f.preserved,
    retentionUntil: f.preserved ? null : iso(cap + 60 * DAY),
    trace,
    requirementIds: ['PUB-04', 'PUB-05', 'PUB-09', ...ET[f.typeId].requirementIds],
  }
}

// ---------------------------------------------------------------- DATASET (raw collections, for the mock handlers)
write('dataset/meta.json', {
  generatedAt: GENERATED_AT, simulated: true, seed: SEED, timeZone: 'America/Santiago', now: GENERATED_AT,
  window: { from: iso(WINDOW_START), to: GENERATED_AT },
  shifts: SHIFTS,
  notes: 'Datos simulados. No representan datos reales del proyecto ENC.',
})
write('dataset/event-types.json', EVENT_TYPES.map(({ syntheticType, ...e }) => ({ ...e, syntheticType })))
write('dataset/points.json', [
  ...points.map(p => ({ id: p.id, name: p.name, front: p.front, activation: 'active', activatedAt: iso(p.activatedAt), location: { lat: p.lat, lon: p.lon }, mapPosition: p.map, modelVersion: MODEL.id, rulesVersion: MODEL.rulesVersion, structure: 'autonomous_cart' })),
  ...INACTIVE.map(p => ({ id: p.code, name: null, front: null, activation: p.activation, activatedAt: null, location: null, mapPosition: p.map, note: p.note ?? 'Disponible para activación con orden de BHP' })),
])
write('dataset/cameras.json', cameras)
write('dataset/zones.json', zonesPublic)
write('dataset/outages.json', outages.map(o => ({ ...o, start: iso(o.start), end: o.end ? iso(o.end) : null })))
write('dataset/observation-buckets.json', buckets)
write('dataset/findings.json', findings.map(publicFinding))
write('dataset/incidents.json', incidents)
write('dataset/maintenance.json', maintenance)
write('dataset/users.json', USERS)

// ---------------------------------------------------------------- API: findings
const visible = findings.filter(f => f.publishedAt)
const todayFindings = visible.filter(f => fAt(f) >= localDayStart(NOW))
const listDefault = todayFindings.slice().sort((a, b) => {
  const ord = { pending: 0, escalated: 1, confirmed: 2, dismissed: 3 }
  return (ord[a.review.status] - ord[b.review.status]) || b.capturedAt.localeCompare(a.capturedAt)
})
write('api/findings.list.json', { items: listDefault.slice(0, 25).map(findingListItem), total: listDefault.length, page: 1, pageSize: 25, filters: { period: 'today', sort: 'review_then_time' }, counts: { critical: todayFindings.filter(f => f.severity === 'critical').length, nonCritical: todayFindings.filter(f => f.severity !== 'critical').length, pending: todayFindings.filter(f => f.review.status === 'pending').length }, ...envelope() })
const shiftCrit = visible.filter(f => fAt(f) >= shiftStart && f.severity === 'critical').sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
const detailSamples = [
  shiftCrit.find(f => f.review.status === 'pending' && f.typeId === 'no_helmet') ?? shiftCrit.find(f => f.review.status === 'pending') ?? shiftCrit[0],
  visible.slice().reverse().find(f => f.review.status === 'escalated'),
  visible.slice().reverse().find(f => f.review.status === 'dismissed'),
]
;['pending', 'escalated', 'dismissed'].forEach((name, i) => { if (detailSamples[i]) write(`api/findings.detail.${name}.json`, { ...findingDetail(detailSamples[i]), ...envelope() }) })
const decided = detailSamples[0]
write('api/findings.decision.response.json', { ...findingDetail({ ...decided, review: { status: 'confirmed', decidedAt: GENERATED_AT, decidedBy: userRef(USERS[2]), reason: null, note: null, escalatedTo: null } }), ...envelope() })
// pending findings that P-04 has queued
const queuedNow = findings.filter(f => !f.publishedAt && f.pointId === 'P-04').length

// ---------------------------------------------------------------- API: summary (P1)
function shiftWindows(n) { // last n shifts, oldest first, current last
  const res = []; let end = NOW; let start = shiftStart
  for (let i = 0; i < n; i++) { res.unshift([start, end]); end = start; start = start - 12 * HOUR }
  return res
}
const sw = shiftWindows(7)
const shiftStat = ([a, b]) => {
  const fs = visible.filter(f => inRange(fAt(f), a, b))
  const bs = eppBuckets(buckets.filter(x => inRange(bAt(x), a, b)))
  const pub = fs.filter(f => f.severity === 'critical')
  return { critical: pub.length, nonCritical: fs.length - pub.length, compliance: compliance(bs).rate, onTime: pct(pub.filter(f => f.publishedOnTime).length, pub.length) }
}
const sst = sw.map(shiftStat)
const cur = sst[sst.length - 1]
const curFindings = visible.filter(f => fAt(f) >= shiftStart)
const pendingCrit = curFindings.filter(f => f.review.status === 'pending')
const oldestPending = pendingCrit.length ? Math.round((NOW - Math.min(...pendingCrit.map(f => Date.parse(f.publishedAt)))) / MIN) : null
const curLat = curFindings.filter(f => f.severity === 'critical').map(f => f.latencySeconds)
const monthStart = localMs(2027, 2, 1)
const availMonthSeries = [7, 6, 5, 4, 3, 2, 1, 0].map(d => aggAvailability(monthStart, NOW - d * DAY)).filter(v => v != null)
const hourly = []
for (let t = shiftStart; t < shiftStart + 12 * HOUR; t += HOUR) {
  const fs = visible.filter(f => inRange(fAt(f), t, t + HOUR))
  hourly.push({ hourStart: iso(t), label: String(lh(t)).padStart(2, '0'), critical: fs.filter(f => f.severity === 'critical').length, nonCritical: fs.filter(f => f.severity !== 'critical').length, inProgress: inRange(NOW, t, t + HOUR), future: t > NOW })
}
const fleetRow = p => {
  const n = pointNow[p.id]
  return { id: p.id, name: p.name, status: n.status, statusReason: n.reason ?? null, mapPosition: p.map, lastSignalAt: iso(n.lastSignal) }
}
write('api/summary.json', {
  ...envelope(), filters: { period: 'current_shift', shift: 'day', pointIds: 'all' },
  period: { from: iso(shiftStart), to: GENERATED_AT, label: 'Turno día · 08:00–20:00' },
  kpis: [
    { id: 'IND-01', label: 'Hallazgos críticos', value: cur.critical, unit: 'count', secondary: `${cur.nonCritical} no críticos · turno`, trend: sst.map(x => x.critical), status: 'neutral', link: '/app/ola1/alerts?severity=critical&period=current_shift' },
    { id: 'IND-10', label: 'Pendientes de revisión', value: pendingCrit.length, unit: 'count', secondary: oldestPending != null ? `más antiguo: hace ${oldestPending} min` : 'sin pendientes', trend: null, status: oldestPending != null && oldestPending > 30 ? 'critical' : pendingCrit.length ? 'warning' : 'ok', link: '/app/ola1/alerts?review=pending' },
    { id: 'IND-03', label: 'Cumplimiento EPP', value: cur.compliance, unit: 'percent', target: 95, targetLabel: 'ref. 95 % (BHP define)', secondary: 'casco y chaleco', trend: sst.map(x => x.compliance), status: cur.compliance >= 95 ? 'ok' : 'warning', link: '/app/ola1/compliance?period=current_shift' },
    { id: 'KPI-15', label: 'Críticos en ≤ 2 min', value: cur.onTime, unit: 'percent', target: 95, secondary: `meta ≥ 95 % · mediana ${median(curLat) ?? '—'} s`, trend: sst.map(x => x.onTime), status: cur.onTime >= 95 ? 'ok' : 'critical', link: '/app/ola1/performance' },
    { id: 'KPI-11', label: 'Disponibilidad de puntos', value: aggAvailability(monthStart, NOW), unit: 'percent', target: 97, secondary: 'mes · meta agregada ≥ 97 %', trend: availMonthSeries, status: aggAvailability(monthStart, NOW) >= 97 ? 'ok' : 'warning', link: '/app/ola1/performance' },
    { id: 'KPI-04', label: 'Puntos operando', value: points.filter(p => pointNow[p.id].status !== 'offline').length, unit: 'count', of: points.length, secondary: `1 sin enlace · tope 10`, trend: null, status: 'warning', link: '/app/ola1/points' },
  ],
  feed: shiftCrit.slice(0, 20).map(f => ({ ...findingListItem(f), isNew: NOW - Date.parse(f.publishedAt) < 60e3 })),
  hourly,
  map: { points: [...points.map(fleetRow), ...INACTIVE.map(p => ({ id: p.code, name: null, status: 'not_activated', statusReason: p.note ?? 'Requiere orden con Go/No-Go de BHP', mapPosition: p.map, lastSignalAt: null }))], background: 'schematic' },
  health: [
    { component: 'cameras', label: 'Cámaras', status: 'warning', value: '12 de 16', detail: 'P-04 sin enlace: 4 cámaras sin datos' },
    { component: 'link', label: 'Enlace', status: 'critical', value: '1 punto sin enlace', detail: `P-04 · 18 min · ${queuedNow} eventos en cola local` },
    { component: 'energy', label: 'Energía', status: 'warning', value: '1 en atención', detail: `P-03 · batería ${pointNow['P-03'].soc} % · autonomía ${es(r1(pointNow['P-03'].soc / 100 * BATT_WH / (LOAD_W * 24)))} días` },
    { component: 'edge', label: 'Cómputo de borde', status: 'ok', value: 'Normal', detail: '15 fps por cámara · 54 °C máx.' },
    { component: 'platform', label: 'Plataforma y dashboards', status: 'ok', value: 'Normal', detail: `Último cálculo de KPI ${new Date(Date.parse(DATA_AS_OF) + OFFSET).toISOString().slice(11, 16)}` },
  ],
  staleAfterMinutes: 30,
})

// ---------------------------------------------------------------- API: points (P4, P5)
const today0 = localDayStart(NOW)
function pointRow(p) {
  const n = pointNow[p.id]
  const tel = TELE[p.id].filter(x => !x.noData)
  const autonomyDays = r1((n.soc / 100 * BATT_WH) / (LOAD_W * 24))
  const snapsExpected = (NOW - Math.max(today0, p.activatedAt)) / 30e3 * 4
  const missing = downMinutes(p.id, today0, NOW) * 2 * 4
  return {
    id: p.id, name: p.name, front: p.front, activation: 'active', activatedAt: iso(p.activatedAt), status: n.status, statusReason: n.reason ?? null,
    cameras: { online: n.status === 'offline' ? 0 : 4, total: 4 },
    link: { type: n.link, latencyMs: n.latency, primary: 'starlink', backup: 'cellular_5g', backupAvailable: p.id !== 'P-04' },
    energy: { batterySocPct: n.soc, autonomyDays, solarW: tel[tel.length - 1].solarW, loadW: LOAD_W, batteryWh: BATT_WH, autonomyTbdId: 'TBD-05' },
    edge: { tempC: n.temp, inferenceFps: n.fps, modelVersion: MODEL.id, rulesVersion: MODEL.rulesVersion },
    lastSignalAt: iso(n.lastSignal),
    queuedEvents: p.id === 'P-04' ? queuedNow : 0,
    availabilityMonthPct: availability(p.id, monthStart, NOW),
    snapshotsReceivedTodayPct: r1(Math.max(0, (snapsExpected - missing) / snapsExpected * 100 - rnd() * 0.6)),
    lastSnapshot: { cameraId: `${p.id}-PTZ-1`, at: iso(n.status === 'offline' ? n.lastSignal - 4 * MIN : NOW - int(5, 25) * 1000), url: `/api/ola1/cameras/${p.id}-PTZ-1/snapshot`, stale: n.status === 'offline', hasFinding: p.id === 'P-03' },
    mapPosition: p.map, location: { lat: p.lat, lon: p.lon },
  }
}
const pointRows = points.map(pointRow)
const camsOnline = sum(pointRows, r => r.cameras.online)
const snapsAll = r1(sum(pointRows, r => r.snapshotsReceivedTodayPct) / pointRows.length)
write('api/points.list.json', {
  ...envelope(),
  kpis: [
    { id: 'KPI-04', label: 'Puntos operando', value: pointRows.filter(r => r.status !== 'offline').length, of: points.length, unit: 'count', secondary: `${points.length} activados · tope 10` },
    { id: 'KPI-11', label: 'Disponibilidad agregada', value: aggAvailability(monthStart, NOW), unit: 'percent', target: 97, secondary: 'mes · meta ≥ 97 %', trend: availMonthSeries },
    { id: 'IND-20', label: 'Cámaras en línea', value: camsOnline, of: points.length * 4, unit: 'count', secondary: '4 por punto' },
    { id: 'IND-24', label: 'Imágenes recibidas', value: snapsAll, unit: 'percent', secondary: 'de las esperadas · hoy' },
    { id: 'IND-31', label: 'Incidentes abiertos', value: incidents.filter(i => i.status !== 'resolved').length, unit: 'count', secondary: `${incidents.filter(i => i.slaAtRisk).length} en riesgo de SLA` },
    { id: 'IND-25', label: 'Almacenamiento 60 días', value: 41, unit: 'percent', secondary: 'uso del volumen asignado', trend: [30, 32, 34, 36, 38, 40, 41] },
  ],
  items: [...pointRows, ...INACTIVE.map(p => ({ id: p.code, name: null, activation: p.activation, status: 'not_activated', statusReason: p.note ?? 'Disponible para activación con orden de BHP', mapPosition: p.map }))],
  maxPoints: 10,
})
for (const p of points) {
  const row = pointRows.find(r => r.id === p.id)
  const pf = visible.filter(f => f.pointId === p.id).sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
  write(`api/points.detail.${p.id}.json`, {
    ...envelope(), ...row,
    zones: zonesPublic.filter(z => z.pointId === p.id).map(z => ({ id: z.id, name: z.name, kind: z.kind })),
    cameras: cameras.filter(c => c.pointId === p.id).map(c => ({
      ...c, online: row.status !== 'offline',
      snapshot: { at: iso(row.status === 'offline' ? Date.parse(row.lastSignalAt) - 4 * MIN : NOW - int(4, 28) * 1000), url: `/api/ola1/cameras/${c.id}/snapshot`, intervalSeconds: 30, anonymized: true, syntheticSource: { thumbnail: pick(['V01_dia_cumplimiento_total_miniatura.jpg', 'V03_dia_sin_chaleco_miniatura.jpg', 'V04_ingreso_zona_exclusion_excavadora_miniatura.jpg', 'V09_ptz_zoom_larga_distancia_miniatura.jpg']) } },
      live: { available: row.status !== 'offline', maxSessionSeconds: 300, estimatedMbps: 1.8, reasonUnavailable: row.status === 'offline' ? 'Sin enlace' : null },
      ...(c.kind === 'top_ptz' ? { ptz: { lockedBy: null, lockExpiresAt: null, position: { panDeg: 214, tiltDeg: -9, zoom: 12 }, homePreset: 'vigilancia', presets: [{ id: 1, name: 'Acceso' }, { id: 2, name: 'Excavación' }, { id: 3, name: 'Camino' }] } } : {}),
    })),
    recentFindings: pf.slice(0, 10).map(findingListItem),
    maintenance: maintenance.filter(m => m.pointId === p.id),
  })
  write(`api/points.telemetry.${p.id}.json`, { ...envelope(), pointId: p.id, intervalMinutes: 5, from: iso(NOW - 24 * HOUR), to: GENERATED_AT, limits: { edgeTempMaxC: 70, batteryLowPct: 25 }, samples: TELE[p.id] })
}
write('api/incidents.json', { ...envelope(), items: incidents.slice().reverse(), total: incidents.length, page: 1, pageSize: 25 })
write('api/maintenance.json', { ...envelope(), items: maintenance })

// ---------------------------------------------------------------- API: spatial (P3)
for (const p of points) {
  const a = p.id === 'P-04' ? localDayStart(NOW) : shiftStart
  const evs = visible.filter(f => f.pointId === p.id && inRange(fAt(f), a, NOW))
  const all30 = visible.filter(f => f.pointId === p.id)
  const cell = 10, grid = []
  for (let gx = -50; gx < 50; gx += cell) for (let gy = -50; gy < 50; gy += cell) { const n = all30.filter(f => f.location.x >= gx && f.location.x < gx + cell && f.location.y >= gy && f.location.y < gy + cell).length; if (n) grid.push({ x: gx, y: gy, size: cell, count: n }) }
  write(`api/spatial.${p.id}.json`, {
    ...envelope(), pointId: p.id, period: { from: iso(a), to: GENERATED_AT },
    plan: { units: 'm', extent: { xMin: -50, xMax: 50, yMin: -50, yMax: 50 }, origin: { lat: p.lat, lon: p.lon }, referenceAreaM: 100, background: 'schematic' },
    point: { x: 0, y: 0 },
    zones: zonesPublic.filter(z => z.pointId === p.id).map(z => ({ id: z.id, name: z.name, kind: z.kind, polygon: z.polygon })),
    coverage: cameras.filter(c => c.pointId === p.id && c.kind === 'ptz_ai').map(c => ({ cameraId: c.id, panDeg: c.panDeg, fovDeg: c.fovDeg, rangeM: c.rangeM })),
    equipment: p.id === 'P-01' ? [{ id: 'EQ-EX-01', kind: 'excavator', label: 'Excavadora', x: 30, y: 4, moving: true }] : p.id === 'P-02' ? [{ id: 'EQ-CA-07', kind: 'haul_truck', label: 'Camión de extracción', x: 18, y: -6, moving: true }] : [],
    events: evs.map(f => ({ id: f.id, code: f.code, typeId: f.typeId, typeLabel: typeLabel(f.typeId), severity: f.severity, capturedAt: f.capturedAt, x: f.location.x, y: f.location.y, reviewStatus: f.review.status })),
    heatmap: { period: '30d', cellM: cell, cells: grid },
  })
}

// ---------------------------------------------------------------- API: compliance analytics (P6)
function analytics(days) {
  const a = localDayStart(NOW) - (days - 1) * DAY, b = NOW
  const pa = a - days * DAY
  const bs = eppBuckets(buckets.filter(x => inRange(bAt(x), a, b)))
  const prev = eppBuckets(buckets.filter(x => inRange(bAt(x), pa, a)))
  const fs = visible.filter(f => inRange(fAt(f), a, b))
  const c = compliance(bs), cp = compliance(prev)
  const eppF = fs.filter(f => f.typeId === 'no_helmet' || f.typeId === 'no_vest')
  const reviewed = eppF.filter(f => f.review.status !== 'pending')
  const dismissed = eppF.filter(f => f.review.status === 'dismissed')
  const day = compliance(bs.filter(x => x.shift === 'day')), night = compliance(bs.filter(x => x.shift === 'night'))
  const eppZones = zonesPublic.filter(z => z.activeEventTypeIds.includes('no_helmet'))
  const heat = eppZones.map(z => ({ pointId: z.pointId, zoneId: z.id, label: `${z.pointId} · ${z.name}`, hours: [...Array(24)].map((_, h) => { const cc = compliance(bs.filter(x => x.zoneId === z.id && lh(bAt(x)) === h)); return { hour: h, observations: cc.observations, nonComplianceRate: cc.observations ? r1(100 - cc.rate) : null, lowSample: cc.observations < 20 } }) }))
  const daily = []
  for (let d = a; d < b; d += DAY) { const dd = bs.filter(x => inRange(bAt(x), d, d + DAY)); daily.push({ date: ldate(d), dayRate: compliance(dd.filter(x => x.shift === 'day')).rate, nightRate: compliance(dd.filter(x => x.shift === 'night')).rate, observations: compliance(dd).observations }) }
  const byType = EVENT_TYPES.map(e => ({ typeId: e.id, label: e.label, severity: e.severity, count: fs.filter(f => f.typeId === e.id).length })).sort((x, y) => y.count - x.count)
  const byCondition = ['normal', 'backlight', 'dust', 'night'].map(k => { const ff = fs.filter(f => f.condition === k); const rv = ff.filter(f => f.review.status !== 'pending'); return { condition: k, label: { normal: 'Normal · sol', backlight: 'Contraluz', dust: 'Polvo en suspensión', night: 'Noche · torres' }[k], findings: ff.length, dismissedRate: pct(rv.filter(f => f.review.status === 'dismissed').length, rv.length) } })
  const byZone = eppZones.map(z => {
    const zb = bs.filter(x => x.zoneId === z.id); const cc = compliance(zb)
    const trend = []; for (let d = Math.max(a, NOW - 7 * DAY); d < b; d += DAY) trend.push(compliance(zb.filter(x => inRange(bAt(x), localDayStart(d), localDayStart(d) + DAY))).rate)
    const restricted = fs.filter(f => f.pointId === z.pointId && f.typeId === 'restricted_zone_entry').length
    return { zoneId: z.id, zoneName: z.name, pointId: z.pointId, complianceRate: cc.rate, trend, observations: cc.observations, nonCompliance: cc.nonCompliance, restrictedEntriesAtPoint: restricted }
  }).sort((x, y) => x.complianceRate - y.complianceRate)
  return {
    ...envelope(), filters: { period: `${days}d`, shift: 'all', pointIds: 'all', zoneIds: 'all', eppTypes: ['no_helmet', 'no_vest'], condition: 'all' },
    period: { from: iso(a), to: GENERATED_AT },
    kpis: [
      { id: 'IND-03', label: 'Cumplimiento EPP', value: c.rate, unit: 'percent', deltaPts: r1(c.rate - cp.rate), secondary: `${c.rate - cp.rate >= 0 ? '▲' : '▼'} ${Math.abs(r1(c.rate - cp.rate)).toString().replace('.', ',')} pts vs período anterior`, trend: daily.map(d => compliance(bs.filter(x => ldate(bAt(x)) === d.date)).rate) },
      { id: 'IND-09', label: 'Observaciones', value: c.observations, unit: 'count', secondary: 'personas detectadas, sin identificar' },
      { id: 'IND-04', label: 'Incumplimientos EPP', value: eppF.length, unit: 'count', secondary: `${es(pct(reviewed.length, eppF.length))} % revisados · ${es(pct(dismissed.length, reviewed.length))} % descartados`, status: 'critical' },
      { id: 'IND-08', label: 'Día vs noche', value: day.rate, value2: night.rate, unit: 'percent', secondary: `la noche baja ${es(r1(day.rate - night.rate))} pts` },
      { id: 'IND-05', label: 'Ingresos a zona restringida', value: fs.filter(f => f.typeId === 'restricted_zone_entry').length, unit: 'count' },
      { id: 'IND-06', label: 'Persona-equipo móvil', value: fs.filter(f => f.typeId === 'person_vehicle_proximity').length, unit: 'count', secondary: 'a menos de 12 m', tbdId: 'TBD-03' },
    ],
    heatmap: { metric: 'nonComplianceRate', unit: 'percent', bins: [2, 4, 6, 9, 12], minObservations: 20, rows: heat },
    daily, reference: { compliance: 95, label: 'ref. 95 % (BHP define)' },
    byType, byCondition, byZone,
    privacy: { aggregation: 'zone_shift_hour', personLevelData: false },
  }
}
write('api/analytics.compliance.7d.json', analytics(7))
write('api/analytics.compliance.30d.json', analytics(30))

// ---------------------------------------------------------------- API: KPIs (P7)
function kpis(y, m) {
  const a = localMs(y, m, 1), bFull = localMs(y, m + 1, 1), b = Math.min(bFull, NOW)
  const crit = visible.filter(f => f.severity === 'critical' && inRange(fAt(f), a, b))
  const lat = crit.map(f => f.latencySeconds)
  const onTime = pct(crit.filter(f => f.publishedOnTime).length, crit.length)
  const reviewed = visible.filter(f => inRange(fAt(f), a, b) && ['confirmed', 'escalated', 'dismissed'].includes(f.review.status))
  const precisionOp = pct(reviewed.filter(f => f.review.status !== 'dismissed').length, reviewed.length)
  const ev = visible.filter(f => inRange(fAt(f), a, b))
  const evidenceOk = pct(ev.filter(f => f.evidence.complete).length, ev.length)
  const perPoint = points.filter(p => p.activatedAt < b).map(p => ({ pointId: p.id, value: availability(p.id, a, b), target: 95 }))
  const agg = aggAvailability(a, b)
  const buckets5 = [[0, 30], [30, 60], [60, 90], [90, 120], [120, 180], [180, Infinity]]
  const hist = buckets5.map(([lo, hi]) => ({ fromSeconds: lo, toSeconds: hi === Infinity ? null : hi, label: hi === Infinity ? `> ${lo}` : `${lo}–${hi}`, count: lat.filter(v => v >= lo && v < hi).length, onTime: hi <= 120 }))
  const st = (v, t, higher = true) => v == null ? 'tbd' : (higher ? (v >= t ? 'ok' : v >= t - 1 ? 'warning' : 'critical') : (v <= t ? 'ok' : 'critical'))
  const closed = b === bFull
  return {
    ...envelope(), month: `${y}-${String(m).padStart(2, '0')}`, status: closed ? 'closed' : 'open', closedAt: closed ? iso(bFull + 2 * DAY) : null,
    source: 'Telemetría de la solución. BHP evalúa el desempeño (SoW §6.3).',
    performance: [
      { id: 'KPI-10', label: 'Disponibilidad de plataforma', value: 99.6, unit: 'percent', target: 95, targetLabel: '≥ 95 %', status: 'ok', history: [99.1, 99.4, 99.8, 99.2, 99.5, 99.6] },
      { id: 'KPI-11', label: 'Disponibilidad de puntos (agregada)', value: agg, unit: 'percent', target: 97, targetLabel: '≥ 97 %', status: st(agg, 97), byPoint: perPoint },
      { id: 'KPI-11', key: 'KPI-11-points-below', label: 'Puntos bajo 95 %', value: perPoint.filter(x => x.value < 95).length, unit: 'count', target: 0, targetLabel: '0', status: perPoint.some(x => x.value < 95) ? 'critical' : 'ok', detail: perPoint.filter(x => x.value < 95).map(x => x.pointId) },
      { id: 'KPI-12', label: 'Precisión de alertas (operativa)', value: precisionOp, unit: 'percent', target: 90, targetLabel: '≥ 90 % (piso)', status: st(precisionOp, 90), note: 'Señal temprana según revisión humana. La medida oficial es la campaña.' },
      { id: 'KPI-13', label: 'Detección de casco y chaleco', value: 86.0, unit: 'percent', target: 85, targetLabel: '≥ 85 % ± 3 (piso)', status: 'ok', source: 'campaign:C1' },
      { id: 'KPI-14', label: 'Detección de EPP pequeño', value: null, unit: 'percent', target: null, targetLabel: 'Por definir (TBD-01)', status: 'tbd' },
      { id: 'KPI-15', label: 'Críticos publicados en ≤ 2 min', value: onTime, unit: 'percent', target: 95, targetLabel: '≥ 95 %', status: st(onTime, 95), medianSeconds: median(lat), p95Seconds: pctl(lat, 0.95), events: lat.length },
      { id: 'KPI-16', label: 'Dashboards: disponibilidad y edad máxima del dato', value: 99.8, value2: 31, unit: 'percent', unit2: 'minutes', target: 95, target2: 30, targetLabel: '≥ 95 % · 30 min', status: 'warning' },
      { id: 'KPI-17', label: 'Evidencia válida y trazable', value: evidenceOk, unit: 'percent', target: 95, targetLabel: '≥ 95 %', status: st(evidenceOk, 95) },
    ],
    latency: { histogram: hist, thresholdSeconds: 120, medianSeconds: median(lat), p95Seconds: pctl(lat, 0.95), onTimePct: onTime, late: lat.filter(v => v > 120).length, total: lat.length },
    availability: { byPoint: perPoint, aggregated: { value: agg, target: 97 } },
    campaigns: [
      { id: 'C1', label: 'C1 · fin del ajuste fino', sample: 1200, labeledBy: 'BHP (por definir)', precision: 91.4, detection: 86.0, status: 'closed', closedAt: iso(localMs(2027, 2, 10, 18)) },
      { id: 'C2', label: 'C2 · mes 3', sample: null, labeledBy: null, precision: null, detection: null, status: 'planned' },
    ],
    business: [
      { id: 'KPI-01', label: 'Entregables aceptados', value: 100, unit: 'percent', targetLabel: '100 %', status: 'ok' },
      { id: 'KPI-02', label: 'Hitos de fase en fecha', value: 100, unit: 'percent', targetLabel: '100 %', status: 'ok' },
      { id: 'KPI-03', label: 'Controles de privacidad conformes', value: 100, unit: 'percent', targetLabel: '100 %', status: 'ok' },
      { id: 'KPI-04', label: 'Cobertura de puntos', value: 75, unit: 'percent', targetLabel: '100 %', status: 'critical', note: 'P-04 sin enlace al momento del cálculo.' },
      { id: 'KPI-05', label: 'Reportes en plazo', value: 97.8, unit: 'percent', targetLabel: '≥ 95 %', status: 'ok' },
      { id: 'KPI-06', label: 'Recuperación (RTO · RPO)', value: null, unit: 'text', valueText: 'sin eventos', targetLabel: '48 h · 24 h', status: 'ok' },
      { id: 'KPI-07', label: 'Incidentes en SLA', value: pct(incidents.filter(i => !i.slaBreached && inRange(Date.parse(i.openedAt), a, b)).length, incidents.filter(i => inRange(Date.parse(i.openedAt), a, b)).length), unit: 'percent', targetLabel: '≥ 95 %', status: 'warning', tbdId: 'TBD-18' },
    ],
  }
}
write('api/kpis.2027-01.json', kpis(2027, 1))
write('api/kpis.2027-02.json', kpis(2027, 2))

// ---------------------------------------------------------------- API: reports (P8)
const reports = []
for (let d = localMs(2027, 1, 12); d < localDayStart(NOW); d += DAY) {
  const late = ldate(d) === '2027-02-09'
  const gen = d + DAY + 6 * HOUR + (late ? 102 * MIN : 0)
  const fs = visible.filter(f => inRange(fAt(f), d, d + DAY))
  const cc = compliance(eppBuckets(buckets.filter(x => inRange(bAt(x), d, d + DAY))))
  reports.push({ id: `RPT-D-${ldate(d)}`, type: 'daily', periodFrom: iso(d), periodTo: iso(d + DAY), label: `Reporte diario ${ldate(d)}`, generatedAt: iso(gen), dueAt: iso(d + DAY + 6 * HOUR + 30 * MIN), delivery: late ? 'late' : 'on_time', languages: ldate(d) === '2027-02-08' ? ['es', 'en'] : ['es'], formats: ['pdf', 'xlsx'], summary: { critical: fs.filter(f => f.severity === 'critical').length, nonCritical: fs.filter(f => f.severity !== 'critical').length, complianceRate: cc.rate }, sharepoint: true })
}
for (const [a, b] of [[localMs(2027, 1, 18), localMs(2027, 1, 25)], [localMs(2027, 1, 25), localMs(2027, 2, 1)], [localMs(2027, 2, 1), localMs(2027, 2, 8)]]) reports.push({ id: `RPT-W-${ldate(a)}`, type: 'weekly', periodFrom: iso(a), periodTo: iso(b), label: `Reporte semanal ${ldate(a)}`, generatedAt: iso(b + 8 * HOUR), dueAt: iso(b + DAY), delivery: 'on_time', languages: ['es'], formats: ['pdf', 'xlsx'], sharepoint: true })
reports.push({ id: 'RPT-M-2027-01', type: 'monthly', periodFrom: iso(localMs(2027, 1, 1)), periodTo: iso(localMs(2027, 2, 1)), label: 'Reporte mensual enero 2027', generatedAt: iso(localMs(2027, 2, 3, 9)), dueAt: iso(localMs(2027, 2, 5)), delivery: 'on_time', languages: ['es', 'en'], formats: ['pdf', 'xlsx'], sharepoint: true })
reports.push({ id: 'RPT-A-2027-01', type: 'availability', periodFrom: iso(localMs(2027, 1, 1)), periodTo: iso(localMs(2027, 2, 1)), label: 'Disponibilidad de cámaras enero 2027', generatedAt: iso(localMs(2027, 2, 3, 9)), dueAt: iso(localMs(2027, 2, 5)), delivery: 'on_time', languages: ['es'], formats: ['pdf', 'xlsx'], sharepoint: true })
reports.push({ id: 'RPT-H-2027-W05', type: 'hss_events', periodFrom: iso(localMs(2027, 2, 1)), periodTo: iso(localMs(2027, 2, 8)), label: 'Eventos HSS con evidencia, semana 5', generatedAt: iso(localMs(2027, 2, 8, 8)), dueAt: iso(localMs(2027, 2, 9)), delivery: 'on_time', languages: ['es'], formats: ['pdf'], sharepoint: true })
reports.push({ id: 'RPT-T-TBD', type: 'timelapse', periodFrom: null, periodTo: null, label: 'Time-lapse por paquete de construcción', generatedAt: null, dueAt: null, delivery: 'tbd', languages: [], formats: ['mp4'], tbdId: 'TBD-14' })
const reportsSorted = reports.slice().sort((a, b) => (b.generatedAt ?? '').localeCompare(a.generatedAt ?? ''))
const committed = reports.filter(r => r.delivery !== 'tbd')
write('api/reports.list.json', { ...envelope(), items: reportsSorted, total: reports.length, page: 1, pageSize: 50, kpi: { id: 'KPI-05', value: pct(committed.filter(r => r.delivery === 'on_time').length, committed.length), target: 95 } })
const lastDaily = reportsSorted.find(r => r.type === 'daily')
write('api/reports.detail.daily.json', { ...envelope(), ...lastDaily, sections: [
  { id: 'summary', title: 'Resumen del día', text: `${lastDaily.summary.critical} críticos · ${lastDaily.summary.nonCritical} no críticos · cumplimiento ${String(lastDaily.summary.complianceRate).replace('.', ',')} %` },
  { id: 'critical', title: 'Hallazgos críticos', text: 'Lista con evidencia anonimizada y decisión humana.' },
  { id: 'non_critical', title: 'Hallazgos no críticos', text: 'Requerido por PUB-03.' },
  { id: 'trends', title: 'Tendencias', text: 'Por zona, turno y hora.' },
  { id: 'points', title: 'Estado de puntos y cámaras', text: 'Disponibilidad, caídas e incidentes.' },
  { id: 'pending', title: 'Pendientes', text: 'Hallazgos sin revisión al cierre.' },
], downloads: [{ format: 'pdf', url: `/api/ola1/reports/${lastDaily.id}/download?format=pdf` }, { format: 'xlsx', url: `/api/ola1/reports/${lastDaily.id}/download?format=xlsx` }] })
write('api/report-schedules.json', { ...envelope(), items: [
  { type: 'daily', time: '06:00', timeZone: 'America/Santiago', language: 'es', recipients: ['role:hss_bhp', 'role:control_tower', 'role:epcm'], publishToSharePoint: true, active: true },
  { type: 'weekly', time: 'lunes 08:00', timeZone: 'America/Santiago', language: 'es', recipients: ['role:hss_bhp', 'role:project_controls'], publishToSharePoint: true, active: true },
  { type: 'monthly', time: 'día 3 09:00', timeZone: 'America/Santiago', language: 'es', recipients: ['role:hss_bhp', 'role:project_controls', 'role:contracts'], publishToSharePoint: true, active: true },
  { type: 'timelapse', time: null, timeZone: 'America/Santiago', language: 'es', recipients: [], publishToSharePoint: false, active: false, tbdId: 'TBD-14' },
] })

// ---------------------------------------------------------------- API: configuration (P9)
const zoneVersions = [
  { version: 11, pointId: 'P-01', publishedAt: iso(localMs(2027, 1, 12, 11)), by: userRef(USERS[5]), reason: 'Configuración inicial del punto firme.', changes: ['Crea Z-Acceso', 'Crea Z-Excavación'] },
  { version: 12, pointId: 'P-01', publishedAt: iso(localMs(2027, 1, 20, 16, 5)), by: userRef(USERS[5]), reason: 'Agrega exclusión de la excavadora por solicitud HSS.', changes: ['Crea Z-Exclusión excavadora (r 12 m)'] },
  { version: 13, pointId: 'P-01', publishedAt: iso(localMs(2027, 2, 10, 18, 40)), by: userRef(USERS[5]), reason: 'Ajuste del borde de Z-Excavación por avance del frente.', changes: ['Edita 2 vértices de Z-Excavación'] },
  { version: 14, pointId: 'P-01', publishedAt: null, by: userRef(USERS[5]), reason: null, status: 'draft', changes: ['Activa "Uso de celular" en Z-Exclusión excavadora'] },
]
write('api/zones.list.json', { ...envelope(), items: zonesPublic.map(z => ({ ...z, publishedVersion: z.pointId === 'P-01' ? 13 : 1, draftVersion: z.id === 'Z-P01-EXE' ? 14 : null, referenceImageUrl: `/api/ola1/cameras/${z.cameraIds[0]}/reference-image` })) })
write('api/zones.versions.P-01.json', { ...envelope(), pointId: 'P-01', items: zoneVersions.slice().reverse() })
write('api/event-rules.json', { ...envelope(), status: 'proposal', tbdId: 'TBD-02', note: 'Lista de eventos críticos propuesta. BHP y GC-HUB la acuerdan en H0.', items: EVENT_TYPES.map(({ syntheticType, ...e }) => { void syntheticType; return e }) })
write('api/models.json', { ...envelope(), items: [
  { id: 'epp-v1.2', kind: 'detector', status: 'retired', activeFrom: iso(localMs(2027, 1, 12)), activeTo: iso(localMs(2027, 1, 29)), approvedByBhp: true, notes: 'Modelo preentrenado. Antes del ajuste fino.' },
  { id: 'epp-v1.3', kind: 'detector', status: 'active', activeFrom: iso(localMs(2027, 1, 29)), activeTo: null, approvedByBhp: true, notes: 'Ajuste fino con datos del piloto (IA-06).', points: points.map(p => p.id) },
  { id: 'epp-v1.4', kind: 'detector', status: 'scheduled', activeFrom: iso(localMs(2027, 2, 18, 3)), activeTo: null, approvedByBhp: false, notes: 'Mejora para polvo y contraluz. Pendiente de aprobación BHP (IA-01).' },
], rules: [{ id: 'r-05', status: 'retired' }, { id: 'r-07', status: 'active' }] })
write('api/users.json', { ...envelope(), items: USERS, note: 'Los roles vienen del IdP (OIDC). La plataforma solo guarda el alcance por punto.' })

const auditActions = [
  ['login', 'Inicio de sesión'], ['finding.view', 'Ver evidencia'], ['finding.decide', 'Decisión sobre hallazgo'], ['finding.export', 'Exportar evidencia'],
  ['finding.preserve', 'Preservar evidencia'], ['camera.live.start', 'Iniciar video en vivo'], ['camera.ptz.lock', 'Tomar control PTZ'], ['report.download', 'Descargar reporte'],
  ['zone.publish', 'Publicar versión de zonas'], ['fleet.export', 'Exportar flota CSV'],
]
const audit = []
for (let i = 0; i < 160; i++) {
  const at = NOW - between(0, 3 * DAY)
  const [action, label] = pick(auditActions.concat(Array(6).fill(auditActions[1])).concat(Array(3).fill(auditActions[2])))
  const user = action === 'zone.publish' || action === 'finding.preserve' ? USERS[5] : action.startsWith('finding.decide') || action.startsWith('camera') ? pick(REVIEWERS) : pick(USERS)
  const f = pick(visible.slice(-400))
  audit.push({ id: uuid(), at: iso(at), action, actionLabel: label, user: userRef(user), role: user.roles[0], target: action.startsWith('finding') ? { kind: 'finding', id: f.id, code: f.code } : action.startsWith('camera') ? { kind: 'camera', id: pick(cameras).id } : action.startsWith('report') ? { kind: 'report', id: pick(reports).id } : action === 'zone.publish' ? { kind: 'zones', id: 'P-01', version: 13 } : null, reason: ['finding.export', 'finding.preserve'].includes(action) ? pick(['Investigación de incidente', 'Solicitud HSS BHP', 'Charla preventiva']) : null, ip: `10.20.${int(1, 9)}.${int(10, 250)}`, result: 'ok' })
}
audit.sort((a, b) => b.at.localeCompare(a.at))
write('api/audit.json', { ...envelope(), items: audit.slice(0, 50), total: audit.length, page: 1, pageSize: 50 })
write('dataset/audit.json', audit)

// ---------------------------------------------------------------- SSE sample + errors
const sse = [
  { event: 'finding.created', data: findingListItem(shiftCrit[0]) },
  { event: 'finding.updated', data: { id: shiftCrit[1]?.id, reviewStatus: 'confirmed', decidedBy: userRef(USERS[3]), decidedAt: GENERATED_AT } },
  { event: 'point.status', data: { id: 'P-04', status: 'offline', statusReason: pointNow['P-04'].reason, lastSignalAt: iso(pointNow['P-04'].lastSignal) } },
  { event: 'kpi.refreshed', data: { dataAsOf: DATA_AS_OF, nextRefreshAt: iso(Date.parse(DATA_AS_OF) + 30 * MIN) } },
  { event: 'heartbeat', data: { at: GENERATED_AT } },
]
write('api/stream.sample.ndjson', sse.map(x => JSON.stringify(x)).join('\n') + '\n')
write('api/errors.json', {
  unauthorized: { statusCode: 401, statusMessage: 'Unauthorized' },
  forbidden: { statusCode: 403, statusMessage: 'Forbidden' },
  notFound: { statusCode: 404, statusMessage: 'Not Found' },
  conflict: { statusCode: 409, statusMessage: 'Conflict', data: { reason: 'already_decided', review: { status: 'confirmed', decidedBy: userRef(USERS[3]) } } },
  ptzLocked: { statusCode: 423, statusMessage: 'Locked', data: { lockedBy: userRef(USERS[3]), lockExpiresAt: iso(NOW + 192e3) } },
  validation: { statusCode: 400, statusMessage: 'Bad Request', data: { issues: [{ path: ['reason'], message: 'Motivo obligatorio para descartar' }] } },
})

// ---------------------------------------------------------------- manifest
const manifest = {
  generatedAt: GENERATED_AT, seed: SEED, simulated: true,
  stats: { findings: findings.length, published: visible.length, queuedNow, observationBuckets: buckets.length, points: points.length, zones: zones.length },
  endpoints: [
    ['GET', '/api/ola1/summary', 'api/summary.json', 'P1'],
    ['GET', '/api/ola1/findings', 'api/findings.list.json', 'P2'],
    ['GET', '/api/ola1/findings/:id', 'api/findings.detail.pending.json', 'P2'],
    ['POST', '/api/ola1/findings/:id/decision', 'api/findings.decision.response.json', 'P2'],
    ['GET', '/api/ola1/stream', 'api/stream.sample.ndjson', 'P1 P2'],
    ['GET', '/api/ola1/spatial?pointId=P-01', 'api/spatial.P-01.json', 'P3'],
    ['GET', '/api/ola1/points', 'api/points.list.json', 'P4'],
    ['GET', '/api/ola1/points/:id', 'api/points.detail.P-01.json', 'P5'],
    ['GET', '/api/ola1/points/:id/telemetry', 'api/points.telemetry.P-01.json', 'P5'],
    ['GET', '/api/ola1/incidents', 'api/incidents.json', 'P4'],
    ['GET', '/api/ola1/maintenance', 'api/maintenance.json', 'P4'],
    ['GET', '/api/ola1/analytics/compliance?period=7d', 'api/analytics.compliance.7d.json', 'P6'],
    ['GET', '/api/ola1/analytics/compliance?period=30d', 'api/analytics.compliance.30d.json', 'P6'],
    ['GET', '/api/ola1/kpis?month=2027-02', 'api/kpis.2027-02.json', 'P7'],
    ['GET', '/api/ola1/kpis?month=2027-01', 'api/kpis.2027-01.json', 'P7'],
    ['GET', '/api/ola1/reports', 'api/reports.list.json', 'P8'],
    ['GET', '/api/ola1/reports/:id', 'api/reports.detail.daily.json', 'P8'],
    ['GET', '/api/ola1/report-schedules', 'api/report-schedules.json', 'P8'],
    ['GET', '/api/ola1/zones', 'api/zones.list.json', 'P9'],
    ['GET', '/api/ola1/zones/versions?pointId=P-01', 'api/zones.versions.P-01.json', 'P9'],
    ['GET', '/api/ola1/event-rules', 'api/event-rules.json', 'P9'],
    ['GET', '/api/ola1/models', 'api/models.json', 'P9'],
    ['GET', '/api/ola1/users', 'api/users.json', 'P9'],
    ['GET', '/api/ola1/audit', 'api/audit.json', 'P9'],
    ['*', 'errores', 'api/errors.json', 'Todas'],
  ].map(([method, path, file, screens]) => ({ method, path, file, screens })),
  files,
}
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(JSON.stringify(manifest.stats), files.length, 'files', Math.round(sum(files, 'bytes') / 1024), 'KiB')
