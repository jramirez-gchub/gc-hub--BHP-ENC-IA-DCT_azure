/**
 * Catalog of faults (`03_plan_desarrollo.md` section 3.3). Each fault has a strict parameter schema built from its
 * `ParamSpec` list, a Spanish label and a Spanish text of what the application must show.
 * Camera faults act on the world side (feeds and ONVIF device state): deterministic. Link faults use the
 * wall clock (Toxiproxy). Edge and identity faults act on the edge agent.
 */
import { EVIDENCE_KINDS } from '../edge/uploader.ts'
import type { EvidenceFileKind } from '../edge/uploader.ts'
import { BROKER_PROXY } from './toxiproxy.ts'
import { FaultError } from './types.ts'
import type { FaultDefinition, FaultEnv, FaultId, Params } from './types.ts'

const CAMERA_PARAM = { name: 'cameraId', label: 'Cámara', type: 'camera' } as const
const cameraOf = (params: Params): string => String(params.cameraId)
const byCamera = (id: FaultId) => (params: Params): string => `${id}:${cameraOf(params)}`
const num = (params: Params, name: string): number => Number(params[name])

function requireCamera(env: FaultEnv, cameraId: string): void {
  if (env.simulation.world.getCamera(cameraId) === undefined) throw new FaultError('not_found', 'camera not found')
}

const needEdge = (env: FaultEnv): string | null => (env.edge === undefined ? 'El borde simulado está apagado (SIM_EDGE=off).' : null)
const needLink = (env: FaultEnv): string | null => (env.link === undefined ? 'El enlace no está configurado (SIM_LINK_URL).' : null)
const needOnvif = (env: FaultEnv): string | null => (env.onvif === undefined ? 'Los dispositivos ONVIF están apagados (SIM_ONVIF=off).' : null)
const needIdentity = (name: 'expired' | 'wrong-point' | 'unknown-ca') => (env: FaultEnv): string | null => {
  if (env.edge === undefined) return 'El borde simulado está apagado (SIM_EDGE=off).'
  return env.edge.identityAvailable(name) ? null : 'No hay identidades de prueba: ejecuta make sim-reset y levanta otra vez.'
}

/** Image condition of one camera, reported by the ONVIF device as an event. */
function conditionFault(id: FaultId, field: 'tamper' | 'tooDark' | 'tooBlurry', label: string, description: string, expect: string): FaultDefinition {
  return {
    id,
    group: 'camera',
    label,
    description,
    expect,
    params: [CAMERA_PARAM],
    duration: { default: 120, max: 3600 },
    unavailable: needOnvif,
    key: byCamera(id),
    start: (params, env) => {
      requireCamera(env, cameraOf(params))
      env.onvif?.setCameraCondition(cameraOf(params), { [field]: true })
      return Promise.resolve()
    },
    stop: (params, env) => {
      try {
        env.onvif?.setCameraCondition(cameraOf(params), { [field]: false })
      }
      catch {
        // The camera was removed meanwhile: nothing to restore.
      }
      return Promise.resolve()
    },
  }
}

function linkFault(
  id: FaultId, label: string, description: string, expect: string,
  params: FaultDefinition['params'], duration: FaultDefinition['duration'],
  apply: (params: Params, env: FaultEnv) => Promise<void>, conflicts?: readonly FaultId[],
): FaultDefinition {
  return {
    id,
    group: 'link',
    label,
    description,
    expect,
    params,
    duration,
    unavailable: needLink,
    ...(conflicts === undefined ? {} : { conflicts }),
    start: async (p, env) => { await apply(p, env) },
    stop: async (_p, env) => { await env.link?.clear(id) },
  }
}

export const MALFORMED_PAYLOAD = '{"type":"not.a.cloud.event","data":{"x":1}}'
/** Over the 64 KiB limit of the contract, under the packet limit of the broker (70000). */
export const OVERSIZE_BYTES = 66_000

const identityFault = (id: FaultId, name: 'expired' | 'wrong-point' | 'unknown-ca', label: string, description: string, expect: string): FaultDefinition => ({
  id,
  group: 'identity',
  label,
  description,
  expect,
  params: [],
  duration: { default: 90, max: 1800 },
  conflicts: ['cert_expired', 'cert_wrong_point', 'cert_unknown_ca', 'edge_restart'].filter(other => other !== id) as FaultId[],
  unavailable: needIdentity(name),
  start: async (_p, env) => { await env.edge?.useIdentity(name) },
  stop: async (_p, env) => { await env.edge?.useIdentity(null) },
})

export const CATALOG: readonly FaultDefinition[] = [
  // ---------------------------------------------------------------- camera
  {
    id: 'camera_down',
    group: 'camera',
    label: 'Cámara caída',
    description: 'La cámara deja de entregar cuadros: su flujo RTSP termina y su dispositivo ONVIF no responde.',
    expect: 'Cámara fuera de línea en P5 y en el detalle del punto; incidencia de cámara; baja la disponibilidad (VIS-12).',
    params: [CAMERA_PARAM],
    duration: { default: 90, max: 3600 },
    key: byCamera('camera_down'),
    start: (params, env) => {
      const cameraId = cameraOf(params)
      requireCamera(env, cameraId)
      env.onvif?.setDeviceOptions(cameraId, { unreachable: true })
      env.feeds.setMode(cameraId, { kind: 'down' })
      return Promise.resolve()
    },
    stop: (params, env) => {
      const cameraId = cameraOf(params)
      env.feeds.setMode(cameraId, { kind: 'normal' })
      try {
        env.onvif?.setDeviceOptions(cameraId, { unreachable: false })
      }
      catch {
        // The camera was removed meanwhile.
      }
      return Promise.resolve()
    },
  },
  {
    id: 'video_freeze',
    group: 'camera',
    label: 'Video congelado',
    description: 'El flujo sigue activo pero repite el mismo cuadro. El monitor de flujo del borde informa pocos cuadros por segundo.',
    expect: 'Salud degradada de la cámara (motivo: pocos FPS). El punto pasa a "atención".',
    params: [CAMERA_PARAM],
    duration: { default: 90, max: 3600 },
    unavailable: needEdge,
    key: byCamera('video_freeze'),
    conflicts: ['low_fps'],
    start: (params, env) => {
      const cameraId = cameraOf(params)
      requireCamera(env, cameraId)
      env.feeds.setMode(cameraId, { kind: 'freeze' })
      env.edge?.reportStreamHealth(cameraId, 'low_fps')
      return Promise.resolve()
    },
    stop: (params, env) => {
      env.feeds.setMode(cameraOf(params), { kind: 'normal' })
      env.edge?.reportStreamHealth(cameraOf(params), null)
      return Promise.resolve()
    },
  },
  {
    id: 'low_fps',
    group: 'camera',
    label: 'Pocos cuadros por segundo',
    description: 'La cámara entrega un cuadro nuevo cada cierto número de cuadros. El flujo conserva su tasa.',
    expect: 'Salud degradada de la cámara (motivo: pocos FPS). El video en vivo se ve entrecortado.',
    params: [CAMERA_PARAM, { name: 'fps', label: 'Cuadros nuevos por segundo', type: 'int', min: 1, max: 10, default: 3, unit: 'fps' }],
    duration: { default: 90, max: 3600 },
    unavailable: needEdge,
    key: byCamera('low_fps'),
    conflicts: ['video_freeze'],
    start: (params, env) => {
      const cameraId = cameraOf(params)
      requireCamera(env, cameraId)
      env.feeds.setMode(cameraId, { kind: 'slow', divisor: Math.max(2, Math.round(15 / num(params, 'fps'))) })
      env.edge?.reportStreamHealth(cameraId, 'low_fps')
      return Promise.resolve()
    },
    stop: (params, env) => {
      env.feeds.setMode(cameraOf(params), { kind: 'normal' })
      env.edge?.reportStreamHealth(cameraOf(params), null)
      return Promise.resolve()
    },
  },
  conditionFault('camera_tamper', 'tamper', 'Manipulación de la cámara', 'El dispositivo ONVIF de la cámara emite el evento de manipulación.', 'Evento de salud de la cámara (manipulación). El punto pasa a "atención".'),
  conditionFault('image_dark', 'tooDark', 'Imagen oscura', 'El dispositivo ONVIF emite el evento de imagen demasiado oscura.', 'Evento de salud de la cámara (imagen oscura).'),
  conditionFault('image_blurry', 'tooBlurry', 'Imagen borrosa', 'El dispositivo ONVIF emite el evento de imagen borrosa (polvo en el lente).', 'Evento de salud de la cámara (imagen borrosa).'),

  // ---------------------------------------------------------------- edge
  {
    id: 'edge_restart',
    group: 'edge',
    label: 'Reinicio del borde',
    description: 'El agente del borde se detiene y arranca de nuevo con otro identificador de arranque. La cola en disco se conserva.',
    expect: 'Mensaje de última voluntad (Will); punto "sin enlace" mientras está caído; al volver, la aplicación recibe la cola completa.',
    params: [{ name: 'mode', label: 'Tipo de detención', type: 'select', options: [{ value: 'crash', label: 'Caída (sin despedida)' }, { value: 'clean', label: 'Limpia (publica "fuera de línea")' }], default: 'crash' }],
    duration: { default: 30, max: 300 },
    unavailable: needEdge,
    conflicts: ['cert_expired', 'cert_wrong_point', 'cert_unknown_ca'],
    start: async (params, env) => { await env.edge?.stop({ crash: params.mode !== 'clean' }) },
    stop: async (_params, env) => { await env.edge?.start() },
  },
  {
    id: 'clock_skew',
    group: 'edge',
    label: 'Reloj con desfase',
    description: 'El reloj del borde se adelanta o se atrasa. Las horas de captura y de envío llevan el desfase.',
    expect: 'Alarma de desfase de reloj. Un desfase mayor que la tolerancia (30 s) marca el hallazgo y no calcula latencia; KPI-15 no se altera.',
    params: [{ name: 'offsetSec', label: 'Desfase (positivo = adelantado)', type: 'int', min: -3600, max: 3600, default: 300, unit: 's' }],
    duration: { default: 180, max: 3600 },
    unavailable: needEdge,
    start: (params, env) => {
      if (env.edge !== undefined) env.edge.chaos.clockOffsetMs = num(params, 'offsetSec') * 1000
      return Promise.resolve()
    },
    stop: (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.clockOffsetMs = 0
      return Promise.resolve()
    },
  },
  {
    id: 'duplicate_events',
    group: 'edge',
    label: 'Eventos duplicados',
    description: 'El borde envía dos veces cada hallazgo, evidencia y salud, con el mismo identificador.',
    expect: 'Sin hallazgos duplicados en P2. La aplicación descarta la segunda copia.',
    params: [],
    duration: { default: 120, max: 3600 },
    unavailable: needEdge,
    start: (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.duplicate = true
      return Promise.resolve()
    },
    stop: (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.duplicate = false
      return Promise.resolve()
    },
    detail: (_p, env) => (env.edge === undefined ? null : `Copias enviadas: ${env.edge.chaos.duplicatesSent}`),
  },
  {
    id: 'out_of_order_events',
    group: 'edge',
    label: 'Eventos en desorden',
    description: 'El borde acumula eventos durante una ventana y los envía del más nuevo al más antiguo.',
    expect: 'Huecos y desorden registrados (DAT-08). Los hallazgos se aplican igual.',
    params: [{ name: 'windowSec', label: 'Ventana', type: 'int', min: 2, max: 60, default: 8, unit: 's' }],
    duration: { default: 120, max: 3600 },
    unavailable: needEdge,
    start: (params, env) => {
      if (env.edge !== undefined) env.edge.chaos.reorderWindowMs = num(params, 'windowSec') * 1000
      return Promise.resolve()
    },
    stop: async (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.reorderWindowMs = 0
      await Promise.resolve()
    },
  },
  {
    id: 'delayed_events',
    group: 'edge',
    label: 'Eventos atrasados',
    description: 'El borde retiene hallazgos, evidencia y salud durante N segundos antes de enviarlos.',
    expect: 'Hallazgos con entrega tardía si el atraso pasa de 120 s. La latencia (KPI-15) crece.',
    params: [{ name: 'delaySec', label: 'Atraso', type: 'int', min: 1, max: 600, default: 130, unit: 's' }],
    duration: { default: 300, max: 3600 },
    unavailable: needEdge,
    start: (params, env) => {
      if (env.edge !== undefined) env.edge.chaos.holdMs = num(params, 'delaySec') * 1000
      return Promise.resolve()
    },
    stop: (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.holdMs = 0
      return Promise.resolve()
    },
  },
  {
    id: 'malformed_message',
    group: 'edge',
    label: 'Mensaje malformado y muy grande',
    description: 'El borde publica un mensaje inválido y otro de más de 64 KiB en el tema de hallazgos.',
    expect: 'Rechazo y registro del mensaje. El servidor sigue en marcha. No aparece ningún hallazgo nuevo.',
    params: [],
    duration: { default: null, max: 60 },
    instant: true,
    unavailable: needEdge,
    start: async (_p, env) => {
      const invalid = await env.edge?.publishRaw(MALFORMED_PAYLOAD)
      const oversize = await env.edge?.publishRaw(JSON.stringify({ pad: 'x'.repeat(OVERSIZE_BYTES) }))
      return `Mensaje inválido: ${invalid ?? 'sin borde'}. Mensaje grande: ${oversize ?? 'sin borde'}.`
    },
    stop: () => Promise.resolve(),
  },
  {
    id: 'evidence_tamper',
    group: 'edge',
    label: 'Evidencia alterada',
    description: 'El borde cambia 1 byte de la próxima miniatura o clip después de calcular su huella. La nube debe rechazarlo.',
    expect: 'La nube rechaza el archivo (huella distinta). El hallazgo queda sin ese archivo y se registra el rechazo.',
    params: [
      { name: 'kind', label: 'Archivo', type: 'select', options: [{ value: 'clip', label: 'Clip' }, { value: 'thumbnail', label: 'Miniatura' }, { value: 'both', label: 'Clip y miniatura' }], default: 'clip' },
      { name: 'count', label: 'Archivos por alterar', type: 'int', min: 1, max: 10, default: 1 },
    ],
    duration: { default: 600, max: 3600 },
    unavailable: needEdge,
    start: (params, env) => {
      if (env.edge === undefined) return Promise.resolve()
      const kinds: EvidenceFileKind[] = params.kind === 'both' ? [...EVIDENCE_KINDS] : [params.kind === 'thumbnail' ? 'thumbnail' : 'clip']
      env.edge.chaos.tamper = { kinds: new Set(kinds), remaining: num(params, 'count') }
      return Promise.resolve()
    },
    stop: (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.tamper = null
      return Promise.resolve()
    },
    detail: (_p, env) => (env.edge === undefined ? null : `Quedan ${env.edge.chaos.tamper?.remaining ?? 0} por alterar. Alterados: ${env.edge.chaos.filesTampered}`),
    done: (_p, env) => (env.edge?.chaos.tamper?.remaining ?? 0) <= 0,
  },
  {
    id: 'battery_low',
    group: 'edge',
    label: 'Batería baja',
    description: 'La telemetría del borde informa un nivel de batería bajo.',
    expect: 'Incidencia de energía.',
    params: [{ name: 'batteryPct', label: 'Nivel de batería', type: 'int', min: 3, max: 40, default: 12, unit: '%' }],
    duration: { default: 120, max: 3600 },
    unavailable: needEdge,
    start: (params, env) => {
      if (env.edge !== undefined) env.edge.chaos.batteryPct = num(params, 'batteryPct')
      return Promise.resolve()
    },
    stop: (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.batteryPct = null
      return Promise.resolve()
    },
  },
  {
    id: 'no_sun',
    group: 'edge',
    label: 'Sin sol',
    description: 'El panel solar no entrega energía y la batería baja con el tiempo.',
    expect: 'Incidencia de energía cuando la batería llega al umbral.',
    params: [{ name: 'drainPctPerMin', label: 'Descarga', type: 'int', min: 0, max: 20, default: 4, unit: '%/min' }],
    duration: { default: 300, max: 3600 },
    unavailable: needEdge,
    start: (params, env) => {
      if (env.edge !== undefined) {
        env.edge.chaos.noSun = true
        env.edge.chaos.drainPctPerMin = num(params, 'drainPctPerMin')
      }
      return Promise.resolve()
    },
    stop: (_p, env) => {
      if (env.edge !== undefined) {
        env.edge.chaos.noSun = false
        env.edge.chaos.drainPctPerMin = 0
      }
      return Promise.resolve()
    },
  },

  {
    id: 'update_health_fails',
    group: 'edge',
    label: 'Actualización con falla de salud',
    description: 'La comprobación de salud de la próxima actualización del borde falla. El borde vuelve a la versión anterior.',
    expect: 'La actualización termina en "revertida" (health_check_failed). El punto informa otra vez las versiones anteriores.',
    params: [],
    duration: { default: 600, max: 3600 },
    unavailable: needEdge,
    start: (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.updateHealthFails = true
      return Promise.resolve()
    },
    stop: (_p, env) => {
      if (env.edge !== undefined) env.edge.chaos.updateHealthFails = false
      return Promise.resolve()
    },
  },

  // ---------------------------------------------------------------- link
  linkFault('link_down', 'Corte del enlace', 'Toxiproxy desactiva todos los proxies: el borde pierde el broker, la subida de evidencia y el video.',
    'Punto "sin enlace"; hallazgos con entrega tardía al volver; zonas en espera de entrega; el video en vivo responde 409.',
    [], { default: 150, max: 3600 },
    async (_p, env) => { await env.link?.disable('link_down') }, ['mqtt_only_down']),
  linkFault('link_latency', 'Latencia del enlace', 'Toxiproxy retrasa cada paquete en los dos sentidos. El viaje de ida y vuelta suma el doble.',
    'Latencia del enlace mayor en P4. "Enlace insuficiente" en el video en vivo si es muy alta.',
    [
      { name: 'latencyMs', label: 'Latencia por sentido', type: 'int', min: 0, max: 10_000, default: 800, unit: 'ms' },
      { name: 'jitterMs', label: 'Variación (jitter)', type: 'int', min: 0, max: 5000, default: 100, unit: 'ms' },
    ], { default: 120, max: 3600 },
    async (p, env) => { await env.link?.addToxic('link_latency', 'latency', { latency: num(p, 'latencyMs'), jitter: num(p, 'jitterMs') }) }),
  linkFault('link_bandwidth', 'Ancho de banda bajo', 'Toxiproxy limita la velocidad del enlace en los dos sentidos.',
    'Las subidas de evidencia tardan más. "Enlace insuficiente" en el video en vivo (409).',
    [{ name: 'rateKBps', label: 'Velocidad', type: 'int', min: 1, max: 10_000, default: 20, unit: 'KB/s' }], { default: 120, max: 3600 },
    async (p, env) => { await env.link?.addToxic('link_bandwidth', 'bandwidth', { rate: num(p, 'rateKBps') }) }),
  linkFault('link_reset', 'Reinicio de conexiones', 'Toxiproxy reinicia cada conexión TCP (RST) mientras la falla está activa.',
    'El borde reconecta una y otra vez. Punto "sin enlace" intermitente y latencia errática.',
    [], { default: 30, max: 600 },
    async (_p, env) => { await env.link?.addToxic('link_reset', 'reset_peer', { timeout: 0 }) }),
  linkFault('link_slow_close', 'Cierre lento', 'Toxiproxy retrasa el cierre de cada conexión.',
    'Conexiones que tardan en cerrarse. Sin cambio visible si el cierre no ocurre.',
    [{ name: 'delayMs', label: 'Retraso del cierre', type: 'int', min: 100, max: 30_000, default: 5000, unit: 'ms' }], { default: 60, max: 600 },
    async (p, env) => { await env.link?.addToxic('link_slow_close', 'slow_close', { delay: num(p, 'delayMs') }) }),
  linkFault('mqtt_only_down', 'Solo el broker caído', 'Toxiproxy desactiva solo el proxy del broker. Las subidas de evidencia y el video siguen pasando.',
    'Punto "sin enlace" aunque la evidencia sí llega. Muestra la diferencia con el corte total.',
    [], { default: 75, max: 3600 },
    async (_p, env) => { await env.link?.disable('mqtt_only_down', [BROKER_PROXY]) }, ['link_down']),

  // ---------------------------------------------------------------- identity
  identityFault('cert_expired', 'expired', 'Certificado vencido', 'El borde reconecta con un certificado de cliente vencido. El broker debe rechazar el saludo TLS.',
    'Conexión rechazada y evento de seguridad. Punto "sin enlace". Al terminar, el borde vuelve con su identidad y envía la cola.'),
  identityFault('cert_wrong_point', 'wrong-point', 'Certificado de otro punto', 'El borde reconecta con un certificado válido del punto P-02. La ACL del broker debe negar los temas de P-01.',
    'Ningún dato de P-01 se acepta mientras la falla está activa. Acceso denegado en el broker.'),
  identityFault('cert_unknown_ca', 'unknown-ca', 'Certificado de una CA desconocida', 'El borde reconecta con un certificado firmado por una CA que el broker no conoce.',
    'Conexión rechazada y evento de seguridad. Punto "sin enlace".'),
]

export const CATALOG_BY_ID: ReadonlyMap<FaultId, FaultDefinition> = new Map(CATALOG.map(def => [def.id, def]))
