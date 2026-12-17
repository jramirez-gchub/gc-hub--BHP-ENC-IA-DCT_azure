# 04. Contrato de la API (BFF Nuxt)

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo define los endpoints que usan las pantallas. Desde el ADR 0020 las respuestas se calculan desde el almacén (§5). Los archivos de `fixtures/ola1/api/` son una referencia histórica de la forma: ningún handler los lee.

## 1. Reglas generales

1. Todas las rutas están bajo `/api/tower/` en el layer `apps/web/layers/tower/server/api/tower/`.
2. Cada handler llama a `requirePermission(event, '<permiso>')` como primera instrucción (ver [05_roles_permisos.md](05_roles_permisos.md)).
3. Valida query, params y body con Zod (`getValidatedQuery`, `getValidatedRouterParams`, `readValidatedBody`). Usa `z.strictObject`.
4. Las fechas son ISO 8601 en UTC (`2027-02-11T17:36:00.000Z`). La interfaz convierte a `America/Santiago`.
5. Los porcentajes son números de 0 a 100 con 1 decimal (`93.6`). La interfaz muestra la coma decimal.
6. Un valor desconocido o por definir es `null`. No uses `0` para "sin dato".
7. Los campos `*Label` traen el texto en español para la interfaz. La lógica usa los campos `*Id` o los enums.
8. Los campos y enums están en inglés (`camelCase` para campos, `snake_case` para valores de enum).

### 1.1 Envoltorio de las respuestas

Toda respuesta de lectura incluye estos campos:

```ts
interface Envelope {
  generatedAt: string   // when the response was built
  dataAsOf: string      // last KPI computation; UI warns if older than 30 min
  simulated: boolean    // true outside production; UI shows "Datos simulados"
}
```

Las listas siguen este patrón (el layer `projects` original se retiró en ADR 0012):

```ts
interface Page<T> extends Envelope { items: T[]; total: number; page: number; pageSize: number }
```

### 1.2 Errores

Usa `createError({ statusCode, statusMessage })`. Los tests de handlers (`server/tests/`) tienen ejemplos.

Cuerpo JSON de todo error (`server/error-handler.ts`, AGENTS.md 5.6):

```ts
interface ErrorBody {
  statusCode: number
  statusMessage: string   // frase corta en inglés; si trae una ruta o datos, la frase estándar del código
  message: string         // igual a statusMessage
  correlationId: string   // UUID aleatorio del servidor; igual a la cabecera X-Request-Id y al requestId de los logs
  data?: Record<string, unknown>  // solo en un error que la aplicación lanza con datos para la interfaz (reason, lockedBy)
}
```

- El cuerpo nunca tiene `stack`, `url`, rutas internas, SQL ni el mensaje de un servicio externo. Un error no controlado responde `500` con `Server Error` y sin `data`. El detalle queda en el log del servidor (`type: 'error'`, con el `requestId`).
- Toda respuesta tiene la cabecera `X-Request-Id`. El servidor ignora el `X-Request-Id` que envía el cliente.
- Una navegación de página (`Accept: text/html`) fuera de `/api/` y `/auth/` recibe la página de error de la aplicación (`app/error.vue`), con el mismo mensaje seguro y sin los datos de validación. `/api/` y `/auth/` responden siempre JSON.

| Código | Caso |
| --- | --- |
| 400 | Validación Zod, o un parámetro de query desconocido. El cuerpo no lista los campos. |
| 401 | Sin sesión. |
| 403 | Sin permiso. |
| 404 | El recurso no existe o el usuario no tiene alcance sobre el punto. |
| 409 | Conflicto: el hallazgo ya tiene decisión. `data.review` trae la decisión existente. |
| 423 | La cámara PTZ está bloqueada por otro usuario. `data.lockedBy`, `data.lockExpiresAt`. |
| 429 | Límite de tasa, 5 streams por usuario, o 20 acciones en espera sobre la misma clave (§5, regla 10). |
| 503 | La fuente de datos no está lista, la base de datos no responde o un commit pasó de 10 s (§5, reglas 8 y 9). El cliente puede reintentar. |

### 1.3 Filtros comunes

| Parámetro | Tipo | Valores | Por defecto |
| --- | --- | --- | --- |
| `period` | enum | `current_shift`, `today`, `7d`, `30d`, `custom` | depende de la pantalla |
| `from`, `to` | ISO | Solo con `period=custom`. Máximo 60 días (DAT-04). | — |
| `shift` | enum | `all`, `day`, `night` | `all` |
| `pointIds` | lista CSV | `P-01,P-02` | todos los activados |
| `zoneIds` | lista CSV | `Z-P01-EXC` | todas |

Turnos (`dataset/meta.json`): día 08:00–20:00, noche 20:00–08:00. El turno se asigna por la hora de captura.

## 2. Enums

```ts
type Severity = 'critical' | 'non_critical'
type EventTypeId = 'no_helmet' | 'no_vest' | 'restricted_zone_entry'
  | 'person_vehicle_proximity' | 'phone_in_prohibited_zone' | 'phone_use'   // list is a proposal (TBD-02)
type ReviewStatus = 'pending' | 'confirmed' | 'dismissed' | 'escalated'
type DismissReason = 'false_positive' | 'duplicate' | 'outside_zone' | 'other'
type Shift = 'day' | 'night'
type Condition = 'normal' | 'backlight' | 'dust' | 'night'
type PointStatus = 'operating' | 'attention' | 'offline' | 'maintenance' | 'relocating' | 'not_activated'
type PointActivation = 'active' | 'go_no_go_pending' | 'available'
type ZoneKind = 'monitoring' | 'restricted' | 'exclusion' | 'operational_limit'
type CameraRole = 'panoramic' | 'ptz'   // ADR 0024. Hasta el contrato v2 el código usa `CameraKind = 'ptz_ai' | 'top_ptz'`.
type KpiStatus = 'ok' | 'warning' | 'critical' | 'tbd' | 'neutral'
type ReportType = 'daily' | 'weekly' | 'monthly' | 'hss_events' | 'availability' | 'timelapse'
type Delivery = 'on_time' | 'late' | 'pending' | 'tbd'
type IncidentComponent = 'link' | 'energy' | 'edge' | 'camera' | 'platform'
```

Etiquetas en español para la interfaz:

| Enum | Valor → etiqueta |
| --- | --- |
| `ReviewStatus` | `pending` Pendiente · `confirmed` Confirmada · `dismissed` Descartada · `escalated` Escalada a HSS |
| `PointStatus` | `operating` Operando · `attention` Atención · `offline` Sin enlace · `maintenance` Mantención · `relocating` En traslado · `not_activated` No activado |
| `Condition` | `normal` Normal · sol · `backlight` Contraluz · `dust` Polvo en suspensión · `night` Noche · torres |
| `KpiStatus` | `ok` Cumple · `warning` En riesgo · `critical` No cumple · `tbd` Meta por definir |

## 3. Endpoints

| Método | Ruta | Permiso | Pantalla | Respuesta (antes: archivo de ejemplo, que se eliminó con el ADR 0020; ahora se calcula desde el almacén) |
| --- | --- | --- | --- | --- |
| GET | `/api/tower/summary` | `tower:read` | P1 | `api/summary.json` |
| GET | `/api/tower/stream` (SSE) | `tower:read` | P1, P2 | `api/stream.sample.ndjson` |
| GET | `/api/tower/findings` | `tower:read` | P2 | `api/findings.list.json` |
| GET | `/api/tower/findings/:id` | `tower:read` | P2 | `api/findings.detail.{pending,escalated,dismissed}.json` |
| POST | `/api/tower/findings/:id/decision` | `tower-findings:review` | P2 | `api/findings.decision.response.json` |
| POST | `/api/tower/findings/:id/notes` | `tower-findings:review` | P2 | — (devuelve el detalle) |
| POST | `/api/tower/findings/:id/export` | `tower-evidence:export` | P2 | `EvidenceExport` (§8.9). El navegador genera el archivo con marca de agua (ADR 0021) |
| POST | `/api/tower/findings/:id/preserve` | `tower-evidence:preserve` | P2 | — (devuelve el detalle) |
| GET | `/api/tower/findings/:id/evidence/{image,clip,thumbnail}` | `tower:read` | P2 | binario del borde, o el estado JSON mientras llega (§8.7) |
| GET | `/api/tower/findings/:id/evidence/{image,clip,thumbnail}/status` | `tower:read` | P2 | `EvidenceStatus` (§8.7) |
| GET | `/api/tower/spatial?pointId=` | `tower:read` | P3 | calculado (inventario y hallazgos, §8.8) |
| GET | `/api/tower/points` | `tower:read` | P1, P4 | calculado (inventario, presencia, telemetría, cortes) |
| GET | `/api/tower/points/:id` | `tower:read` | P5 | calculado (inventario, presencia, salud, snapshots) |
| GET | `/api/tower/points/:id/telemetry?hours=24` | `tower:read` | P5 | muestras del almacén (semilla y en vivo) |
| GET | `/api/tower/points/:id/occupancy?hours=1&cameraId=` | `tower:read` | P5 | mapa de calor anónimo de 1 cámara: suma de las grillas de ocupación de las últimas `hours` horas (1 a 48, ADR 0034). `cameraId` elige la cámara (sin él, la del período más nuevo). Sin datos: `cols` y `rows` en 0 |
| GET | `/api/tower/cameras/:id/snapshot` | `tower:read` | P4, P5 | binario |
| POST / DELETE | `/api/tower/cameras/:id/live-session` | `tower-cameras:live` | P5 | — (devuelve `{ sessionId, streamUrl, expiresAt, transport }`) |
| POST | `/api/tower/cameras/:id/live/whep?session=` | `tower-cameras:live` | P5 | `application/sdp` (ingesta en vivo, `transport: 'webrtc'`, §8.5) |
| POST / DELETE | `/api/tower/cameras/:id/ptz/lock` | `tower-cameras:ptz` | P5 | — (devuelve `ptz` del detalle de cámara) |
| POST | `/api/tower/cameras/:id/ptz/command` | `tower-cameras:ptz` | P5 | — (devuelve `ptz` del detalle de cámara) |
| GET / POST | `/api/tower/cameras/:id/mlac` | `tower-cameras:calibrate` | P5 | Estado MLAC (ADR 0037). `POST` con `{ action: 'start' | 'cancel' }` |
| GET / POST | `/api/tower/incidents` | `tower:read` / `tower-incidents:write` | P4 | `api/incidents.json` |
| GET | `/api/tower/maintenance` | `tower:read` | P4, P5 | `api/maintenance.json` |
| GET | `/api/tower/analytics/compliance` | `tower:read` | P6 | `api/analytics.compliance.{7d,30d}.json` |
| GET | `/api/tower/kpis?month=YYYY-MM` | `tower:read` | P7 | `api/kpis.2027-0{1,2}.json` |
| GET | `/api/tower/reports` | `tower-reports:read` | P8 | `api/reports.list.json` |
| GET | `/api/tower/reports/:id` | `tower-reports:read` | P8 | `api/reports.detail.daily.json` |
| GET / PUT | `/api/tower/report-schedules` | `tower-reports:read` / `tower-reports:schedule` | P8 | `api/report-schedules.json` |
| POST | `/api/tower/reports/generate` | `tower-reports:schedule` | P8 | — (crea un job; devuelve `{ jobId }`) |
| GET | `/api/tower/zones?pointId=` | `tower:read` | P9 | `api/zones.list.json` |
| PUT | `/api/tower/zones/:id` | `tower-config:write` | P9 | — (guarda borrador) |
| POST | `/api/tower/zones/publish` | `tower-config:write` | P9 | — (body `{ pointId, reason }`) |
| GET | `/api/tower/releases` | `tower:read` | P9 | — (ADR 0028) |
| POST | `/api/tower/releases/publish` | `tower-config:write` | P9 | — (body `{ pointIds, softwareVersion, modelVersion, minBatteryPct, reason }`, ADR 0028) |
| GET | `/api/tower/zones/versions?pointId=` | `tower:read` | P9 | `api/zones.versions.P-01.json` |
| GET / PUT | `/api/tower/event-rules` | `tower:read` / `tower-config:write` | P9 | `api/event-rules.json` |
| GET | `/api/tower/models` | `tower:read` | P9 | `api/models.json` |
| GET | `/api/tower/users` | `tower-users:admin` | P9 | `api/users.json` |
| GET | `/api/tower/audit` | `tower-audit:read` | P9 | `api/audit.json` |

## 4. Tipos de respuesta

Los tipos siguen los archivos de ejemplo. Si un tipo y un archivo no coinciden, el archivo manda y este documento se corrige.

### 4.1 KPI (usado en P1, P4, P6, P7)

```ts
interface KpiTile {
  id: string                 // 'KPI-15' or 'IND-03'
  label: string
  value: number | null
  value2?: number | null     // second value, e.g. night rate
  unit: 'percent' | 'count' | 'seconds' | 'minutes' | 'text'
  of?: number                // "3 / 4"
  target?: number | null
  targetLabel?: string
  secondary?: string         // small text under the value
  trend?: (number | null)[] | null   // oldest first; sparkline
  status?: KpiStatus
  link?: string              // page to open on click
  tbdId?: string             // open point that affects the KPI
}
```

### 4.2 Resumen · `GET /api/tower/summary` (P1)

Query: filtros comunes. Por defecto `period=current_shift`.

```ts
interface SummaryResponse extends Envelope {
  filters: Record<string, unknown>
  period: { from: string; to: string; label: string }
  kpis: KpiTile[]                                   // 6 tiles, fixed order
  feed: (FindingListItem & { isNew: boolean })[]    // critical, newest first, max 20
  hourly: { hourStart: string; label: string; critical: number; nonCritical: number; inProgress: boolean; future: boolean }[]
  hourlyMode: 'hours' | 'hour_of_day'               // > 24 h: sum by hour of the day (hourStart = '')
  map: { background: 'schematic'; points: { id: string; name: string | null; status: PointStatus; statusReason: string | null; mapPosition: { x: number; y: number }; lastSignalAt: string | null }[] }
  health: { component: IncidentComponent | 'cameras'; label: string; status: KpiStatus; value: string; detail: string }[]
  staleAfterMinutes: number                         // 30
}
```

`mapPosition` usa un plano esquemático de 620 × 330 unidades. Cuando BHP entregue un plano real, cambia a coordenadas geográficas (`location`).

### 4.3 Hallazgos (P2)

`GET /api/tower/findings` · query:

| Parámetro | Tipo | Notas |
| --- | --- | --- |
| filtros comunes | — | `period` por defecto `today` |
| `typeIds` | lista CSV de `EventTypeId` | |
| `severity` | `critical` \| `non_critical` | |
| `review` | lista CSV de `ReviewStatus` | |
| `cameraIds` | lista CSV | |
| `q` | string ≤ 20 | busca por `code` (`H-02670`) |
| `sort` | `review_then_time` \| `captured_desc` \| `latency_desc` | por defecto `review_then_time` |
| `page`, `pageSize` | int | `pageSize` máximo 100, por defecto 25 |

```ts
interface FindingListItem {
  id: string                 // uuid
  code: string               // 'H-02670', human readable
  typeId: EventTypeId; typeLabel: string; severity: Severity
  pointId: string; zoneId: string; zoneName: string; cameraId: string
  capturedAt: string; publishedAt: string | null
  latencySeconds: number | null; publishedOnTime: boolean | null   // <= 120 s
  shift: Shift; condition: Condition; confidence: number           // 0..1
  groupSize: number          // > 1 when several cameras saw the same event
  reviewStatus: ReviewStatus
  thumbnailUrl: string
}
interface FindingsPage extends Page<FindingListItem> {
  filters: Record<string, unknown>
  counts: { critical: number; nonCritical: number; pending: number }
}

interface FindingDetail extends FindingListItem, Envelope {
  typeRule: string; pointName: string; zoneKind: ZoneKind
  detectedAt: string; queuedLocally: boolean
  closedAt: string | null   // fin del episodio; nulo mientras sigue abierto (ADR 0034)
  path: { at: string; x: number; y: number }[]   // recorrido anónimo durante el episodio, x e y en fracciones del cuadro (0 a 1); vacío si no hay
  modelVersion: string; rulesVersion: string
  location: { x: number; y: number; lat: number; lon: number }   // x, y in meters from the point
  evidence: {
    anonymized: true; anonymizedAt: 'edge'
    imageUrl: string; clipUrl: string | null; clipSeconds: number; complete: boolean
    boxes: { label: string; ok: boolean; bbox: [number, number, number, number] }[]   // normalized x, y, w, h
    image: 'stored' | 'on_demand'; clip: 'stored' | 'on_demand'   // ADR 0020, §8.7
  }
  review: { status: ReviewStatus; decidedAt: string | null; decidedBy: UserRef | null; reason: DismissReason | null; note: string | null; escalatedTo: string | null }
  preserved: boolean; retentionUntil: string | null    // null when preserved (DAT-05)
  trace: { step: 'captured' | 'detected' | 'queued' | 'published' | 'viewed' | 'decided' | 'noted' | 'preserved' | 'exported' | 'reported'; label: string; at: string; actor: { kind: 'system' | 'user'; id?: string } & Partial<UserRef>; detail?: Record<string, unknown> }[]
  requirementIds: string[]
}
interface UserRef { sub: string; name: string; initials: string }
```

`POST /api/tower/findings/:id/decision` · body:

```ts
type DecisionBody =
  | { decision: 'confirm'; note?: string }
  | { decision: 'dismiss'; reason: DismissReason; note?: string }      // reason required
  | { decision: 'escalate'; escalatedTo: string; note: string }        // note required
```

Respuesta: `FindingDetail` actualizado. Si ya existe una decisión, responde `409`.

### 4.4 SSE · `GET /api/tower/stream` (P1, P2)

Formato `text/event-stream`. Cada evento tiene `event:` y `data:` (JSON). Ejemplos en `api/stream.sample.ndjson` (un objeto `{ event, data }` por línea).

| Evento | `data` | Acción en la interfaz |
| --- | --- | --- |
| `finding.created` | `FindingListItem` | Agrega arriba del feed. Marca `isNew` por 60 s. Suena si el sonido está activo. |
| `finding.updated` | `{ id, reviewStatus, decidedBy, decidedAt }` | Actualiza la fila. En P2, bloquea los botones si es el hallazgo abierto. |
| `point.status` | `{ id, status, statusReason, lastSignalAt }` | Actualiza mapa, salud y flota. |
| `kpi.refreshed` | `{ dataAsOf, nextRefreshAt }` | Vuelve a pedir los KPI de la pantalla. |
| `heartbeat` | `{ at }` | Cada 25 s. Si faltan 2 heartbeats, la interfaz reconecta. |

### 4.5 Vista espacial · `GET /api/tower/spatial?pointId=P-01` (P3)

```ts
interface SpatialResponse extends Envelope {
  pointId: string; period: { from: string; to: string }
  plan: { units: 'm'; extent: { xMin: number; xMax: number; yMin: number; yMax: number }; origin: { lat: number; lon: number }; referenceAreaM: 100; background: 'schematic' }
  point: { x: 0; y: 0 }
  zones: { id: string; name: string; kind: ZoneKind; polygon: [number, number][] }[]   // meters
  coverage: { cameraId: string; panDeg: number; fovDeg: number; rangeM: number }[]    // pan 0 = east, counterclockwise
  equipment: { id: string; kind: string; label: string; x: number; y: number; moving: boolean }[]
  events: { id: string; code: string; typeId: EventTypeId; typeLabel: string; severity: Severity; capturedAt: string; x: number; y: number; reviewStatus: ReviewStatus }[]
  heatmap: { period: '30d'; cellM: number; cells: { x: number; y: number; size: number; count: number }[] }
}
```

### 4.6 Flota y punto (P4, P5)

```ts
interface PointRow {
  id: string; name: string | null; front?: string; activation: PointActivation; activatedAt?: string
  status: PointStatus; statusReason: string | null
  cameras?: { online: number; total: 4 }
  link?: { type: 'starlink' | 'cellular' | 'none'; latencyMs: number | null; primary: 'starlink'; backup: 'cellular_5g'; backupAvailable: boolean }
  energy?: { batterySocPct: number; autonomyDays: number; solarW: number; loadW: number; batteryWh: number; autonomyTbdId: 'TBD-05' }
  edge?: { tempC: number | null; inferenceFps: number | null; modelVersion: string; rulesVersion: string }
  lastSignalAt?: string; queuedEvents?: number
  availabilityMonthPct?: number; snapshotsReceivedTodayPct?: number
  lastSnapshot?: { cameraId: string; at: string; url: string; stale: boolean; hasFinding: boolean }
  mapPosition: { x: number; y: number }; location?: { lat: number; lon: number }
}
interface PointsResponse extends Envelope { kpis: KpiTile[]; items: PointRow[]; maxPoints: 10 }   // always 10 items

interface PointDetail extends Omit<PointRow, 'cameras'>, Envelope {   // here `cameras` is the list, not the counter
  zones: { id: string; name: string; kind: ZoneKind }[]
  cameras: {
    id: string; code: `PAN-${1..8}` | `PTZ-${1..8}`; role: CameraRole; label: string; online: boolean
    panDeg: number; fovDeg: number; rangeM: number; protocol: string[]
    snapshot: { at: string; url: string; intervalSeconds: 30; anonymized: true }
    live: { available: boolean; maxSessionSeconds: 300; estimatedMbps: number; reasonUnavailable: string | null }
    ptz?: { lockedBy: UserRef | null; lockExpiresAt: string | null; position: { panDeg: number; tiltDeg: number; zoom: number }; homePreset: string; presets: { id: number; name: string }[] }
  }[]
  recentFindings: FindingListItem[]
  maintenance: Maintenance[]
}
interface TelemetryResponse extends Envelope {
  pointId: string; intervalMinutes: 5; from: string; to: string
  limits: { edgeTempMaxC: number; batteryLowPct: number }
  samples: { at: string; noData: boolean; reason?: string; batterySocPct: number | null; solarW: number | null; loadW: number | null; linkType: string; linkLatencyMs: number | null; edgeTempC: number | null; inferenceFps: number | null; camerasOnline: number }[]
}
```

`noData: true` marca un intervalo sin datos (punto sin enlace o sin energía). Dibuja un hueco en el gráfico. No interpoles.

PTZ:

- Desde el [ADR 0024](../../adr/0024-camaras-por-rol.md) solo una cámara con rol `ptz` tiene el bloque `ptz`. Un comando PTZ a una cámara `panoramic` responde `409` (el borde responde `unsupported`). Hoy el código aún usa las 4 cámaras `PTZ-1` a `PTZ-3` y `TOP`.
- `POST /ptz/lock` bloquea una cámara PTZ por 300 s. Si otro usuario la tiene, responde `423`. Con la ingesta en vivo, una cámara sin video o un punto sin enlace responde `409` (como todo comando PTZ).
- `POST /ptz/command` · body `{ action: 'move' | 'zoom' | 'preset' | 'home' | 'aim', panDelta?, tiltDelta?, zoomDelta?, presetId?, x?, y? }`. `aim` (ADR 0037) apunta a un punto de la panorámica; sin calibración responde `409`. Responde `200` con el estado PTZ nuevo (antes `204`, cambio de la Fase 6). Sin control: `409`.
- Signos: `panDelta` positivo gira a la derecha. `tiltDelta` positivo sube la vista y negativo la baja. `tiltDeg` es la elevación: un valor negativo mira hacia abajo.
- `DELETE /ptz/lock` libera la cámara y la lleva a `homePreset`.

### 4.7 Analítica de cumplimiento · `GET /api/tower/analytics/compliance` (P6)

Query: filtros comunes + `typeIds` (`no_helmet,no_vest`, cualquier tipo de evento; ver §7.2) + `condition`. Por defecto `period=7d`.

```ts
interface ComplianceResponse extends Envelope {
  filters: Record<string, unknown>; period: { from: string; to: string }
  kpis: KpiTile[]                                         // 6 tiles
  heatmap: { metric: 'nonComplianceRate'; unit: 'percent'; bins: number[]; minObservations: 20
    rows: { pointId: string; zoneId: string; label: string; hours: { hour: number; observations: number; nonComplianceRate: number | null; lowSample: boolean }[] }[] }
  daily: { date: string; dayRate: number | null; nightRate: number | null; observations: number }[]
  reference: { compliance: 95; label: string }
  byType: { typeId: EventTypeId; label: string; severity: Severity; count: number }[]
  byCondition: { condition: Condition; label: string; findings: number; dismissedRate: number | null }[]
  byZone: { zoneId: string; zoneName: string; pointId: string; complianceRate: number; trend: number[]; observations: number; nonCompliance: number; restrictedEntriesAtPoint: number }[]
  privacy: { aggregation: 'zone_shift_hour'; personLevelData: false }
}
```

Definición: `complianceRate = compliant / observations × 100`. Una observación es una persona detectada (track) en una zona y una hora, sin identificar.

### 4.8 KPI del servicio · `GET /api/tower/kpis?month=2027-02` (P7)

```ts
interface KpisResponse extends Envelope {
  month: string; status: 'open' | 'closed'; closedAt: string | null; source: string
  performance: (KpiTile & { key?: string; history?: number[]; byPoint?: { pointId: string; value: number; target: number }[]; medianSeconds?: number; p95Seconds?: number; events?: number; note?: string })[]
  latency: { histogram: { fromSeconds: number; toSeconds: number | null; label: string; count: number; onTime: boolean }[]; thresholdSeconds: 120; medianSeconds: number; p95Seconds: number; onTimePct: number; late: number; total: number }
  availability: { byPoint: { pointId: string; value: number; target: 95 }[]; aggregated: { value: number; target: 97 } }
  campaigns: { id: string; label: string; sample: number | null; labeledBy: string | null; precision: number | null; detection: number | null; status: 'planned' | 'running' | 'closed'; closedAt?: string }[]
  business: (KpiTile & { valueText?: string; note?: string })[]
}
```

### 4.9 Reportes (P8)

```ts
interface Report {
  id: string; type: ReportType; label: string
  periodFrom: string | null; periodTo: string | null
  generatedAt: string | null; dueAt: string | null; delivery: Delivery
  languages: ('es' | 'en')[]; formats: ('pdf' | 'xlsx' | 'mp4')[]
  summary?: { critical: number; nonCritical: number; complianceRate: number }
  sharepoint?: boolean; tbdId?: string
}
interface ReportsResponse extends Page<Report> { kpi: { id: 'KPI-05'; value: number; target: 95 } }
interface ReportDetail extends Report, Envelope { sections: { id: string; title: string; text: string }[]; downloads: { format: string; url: string }[] }
interface ReportSchedule { type: ReportType; time: string | null; timeZone: string; language: 'es' | 'en'; recipients: string[]; publishToSharePoint: boolean; active: boolean; tbdId?: string }
```

### 4.10 Configuración (P9)

```ts
interface Zone {
  id: string; pointId: string; name: string; kind: ZoneKind; kindLabel: string
  polygon: [number, number][]          // meters from the point; the editor maps it to the camera image
  cameraIds: string[]; activeEventTypeIds: EventTypeId[]; schedule: 'always' | string
  publishedVersion: number; draftVersion: number | null; referenceImageUrl: string
}
interface ZoneVersion { version: number; pointId: string; publishedAt: string | null; by: UserRef; reason: string | null; status?: 'draft'; changes: string[] }
interface EventRule { id: EventTypeId; label: string; severity: Severity; rule: string; minConfidence: number; active: boolean; requirementIds: string[]; params?: Record<string, number> }
interface AuditEntry { id: string; at: string; action: string; actionLabel: string; user: UserRef; role: string; target: { kind: string; id: string; code?: string; version?: number } | null; reason: string | null; ip: string; result: 'ok' | 'denied' }
```

`PUT /api/tower/zones/:id` guarda un borrador. `POST /api/tower/zones/publish` crea la versión, la envía al borde y escribe auditoría. Si el punto no tiene enlace, la versión queda `pending_delivery`.

## 5. Fuente de datos: almacén, semilla y borde en vivo (ADR 0020, 13-nov-2026)

Estado: implementado en `apps/web/layers/tower/server/store/` y `server/edge/`. Reemplaza el modo mock del ADR 0011.

Toda respuesta de la API sale de un almacén en memoria, que es el modelo de lectura. SQL Server es el registro durable de ese estado (ADR 0025, `09_modelo_de_datos.md`). La aplicación no lee archivos de ejemplo (`fixtures/ola1`). El almacén tiene 3 clases de dato:

| Clase | Origen | Ejemplos |
| --- | --- | --- |
| Datos del borde | Semilla de desarrollo (historial, importado 1 vez a la base de datos) e ingesta en vivo (MQTT) | Inventario, hallazgos, observaciones, cortes, salud, telemetría, snapshots, evidencia |
| Datos de los usuarios | Acciones en la aplicación | Decisiones, notas, preservaciones, auditoría, incidentes, zonas, reglas, programación de reportes, alcances, bloqueos PTZ, sesiones en vivo |
| Datos calculados | Las vistas de `server/utils` sobre las 2 clases anteriores | KPI, cumplimiento, flota, reportes, plano |

Reglas:

1. El almacén es el modelo de lectura. SQL Server guarda cada cambio (ADR 0025): decisiones, notas, preservaciones, auditoría, incidentes, zonas, reglas, programación de reportes, alcances y la secuencia `EXP-`. Un reinicio carga el almacén desde la base de datos y no pierde esos datos. Un reinicio pierde solo el estado efímero (`09_modelo_de_datos.md`, sección 10): bloqueos y posiciones PTZ, sesiones en vivo, cuotas por usuario, presencia, última telemetría y archivos en subida.
2. Un punto existe cuando un `inventory` (de la semilla o del borde) lo informa. Un dato de un punto sin inventario se rechaza y se cuenta (`unknown_point`).
3. Un inventario en vivo reemplaza al de la semilla. Un inventario de la semilla nunca reemplaza a uno en vivo.
4. La aplicación usa la hora real en todas partes. No hay reloj de ejemplo. Los tests fijan el reloj en el "ahora" de la semilla congelada (`fixtures/seed`).
5. `simulated` es `true` mientras la fuente es la semilla o el borde simulado. La interfaz muestra "Datos simulados" desde ese campo, no desde una variable del build.
6. `dataAsOf` es la hora del dato más nuevo: el final de la semilla o el último mensaje en vivo.
7. Sin ninguna fuente configurada, los handlers responden `503`.
8. Con la base de datos configurada, los handlers responden `503` mientras el almacén no está cargado: el esquema no coincide con la última migración, la base no responde al iniciar, la semilla del simulador no está completa, la importación quedó parcial (`seed_import_partial`, `make reset`) o la carga no terminó. Una petición durante la importación o la carga espera hasta `NUXT_TOWER_SEED_WAIT_SECONDS`. Una petición con una falla activa responde `503` en el acto. La ingesta en vivo conecta con el broker solo después de la carga.
9. Una acción de una persona confirma primero en la base de datos y después cambia la memoria. Si el commit no termina en 10 s, o la ingesta no queda sin trabajo en 5 s, responde `503` y la memoria no cambia. Si el commit falla por otra causa, responde `500`.
10. Cada clave de acción (`finding:<id>`, `zones:<pointId>`, `scope:<sub>` y las colas globales) admite 20 acciones en espera. La siguiente recibe `429`.

### 5.1 Variables

| Variable | Contenido |
| --- | --- |
| `NUXT_TOWER_SEED_DIR` | Carpeta de la semilla (`manifest.json` y archivos NDJSON). `make dev` monta el volumen `sim-seed` del simulador en `/seed`, de solo lectura. Los tests de la aplicación usan `fixtures/seed`. |
| `NUXT_TOWER_SEED_WAIT_SECONDS` | Espera inicial del manifiesto completo. Por defecto 60 s. |
| `NUXT_TOWER_DEFAULT_SCOPE` | Alcance de un usuario sin alcance guardado: `all` o vacío (ningún punto). El nombre anterior `NUXT_TOWER_MOCK_DEFAULT_SCOPE` sigue funcionando. El servidor no inicia con `all` en producción. Un alcance inicial de la semilla solo puede reducir este alcance (§5.2, regla 9). |
| `NUXT_TOWER_EDGE_*` | Ingesta en vivo (§8.1). |
| `NUXT_DATABASE_HOST`, `NUXT_DATABASE_PORT`, `NUXT_DATABASE_NAME` | Servidor, puerto y base de SQL Server. En desarrollo: `mssql`, `1433` y `gchub`. |
| `NUXT_DATABASE_USER`, `NUXT_DATABASE_PASSWORD` | Login de la aplicación (`gchub_app`, sin DDL) y su contraseña. Son `runtimeConfig` privado: nunca llegan al navegador. |
| `NUXT_DATABASE_CA_FILE` | Archivo de la CA que verifica el certificado TLS del servidor. En desarrollo: `/mssql-tls/ca.crt`. La conexión siempre cifra y verifica el certificado. |
| `NUXT_TOWER_MOCK` | Obsoleta desde el ADR 0020. No tiene efecto. El servidor la rechaza en producción. |
| `NUXT_TOWER_FIXTURES_DIR`, `NUXT_TOWER_SYNTHETIC_MEDIA_DIR` | Eliminadas. La aplicación las ignora. |

ADVERTENCIA: la semilla y la ingesta son solo para desarrollo. El servidor no inicia con `NUXT_TOWER_SEED_DIR`, `NUXT_TOWER_EDGE_ENABLED=true` o `NUXT_TOWER_MOCK=true` y `NODE_ENV=production` (`plugins/tower-guard.ts`). Ninguna variable cambia esta regla.

### 5.2 Carga de la semilla

Nota (ADR 0025, 2026-11-24): hay 2 caminos de carga.

- Con la base de datos configurada (desarrollo con `make dev` y producción), el arranque (`persistence/startup.ts`) importa la semilla 1 sola vez, solo en desarrollo, y carga el almacén desde SQL Server. El cargador de la semilla (`store/loader.ts`) no arranca. No existe la revisión del manifiesto cada 30 s ni la recarga (regla 10). Un paquete nuevo del simulador se ignora (`seed_bundle_ignored`): ejecuta `make reset` para un historial nuevo. La importación es 1 transacción: si falla, no deja filas. Si la base tiene una importación a medias del código anterior, el arranque se detiene con la falla `seed_import_partial` y el log pide `make reset`.
- Sin base de datos configurada (solo los tests unitarios), el cargador de la semilla (`store/loader.ts`) deja el historial en memoria. En ese camino sigue valiendo la regla 10: revisa el manifiesto cada 30 s y recarga.

Las reglas 2 y 4 a 9 valen en los 2 caminos. La regla 3 vale en los 2 caminos con una diferencia: con base de datos, el arranque sigue en la fase `seed_waiting` y los handlers responden `503`.

1. El plugin `tower-store.ts` inicia el arranque al arrancar (con base de datos) o el cargador (sin base de datos). La primera petición espera esa carga una sola vez, hasta `NUXT_TOWER_SEED_WAIT_SECONDS`.
2. La carga espera `manifest.json` con `complete: true`. Reintenta con espera creciente (250 ms a 5 s) hasta `NUXT_TOWER_SEED_WAIT_SECONDS`.
3. Si el manifiesto no llega en ese tiempo, sigue intentando cada 30 s. Sin base de datos, la aplicación arranca sin historial. Con base de datos, los handlers responden `503` hasta que la importación y la carga terminan. El log registra la espera una sola vez (`seed_waiting`), sin la ruta.
4. Cada línea pasa por el esquema estricto de su archivo (`seed.parseSeedLine`). Una línea inválida se salta y se cuenta por motivo. El log tiene solo conteos y nombres de archivo.
5. La aplicación abre cada archivo con `O_NOFOLLOW` y lo revisa con `fstat` sobre el mismo descriptor: solo un archivo regular bajo su límite de bytes. Un enlace simbólico se rechaza. Un archivo cambiado después de la revisión no se lee.
5a. La aplicación cuenta los bytes mientras lee. Un archivo que crece sobre su límite durante la lectura se rechaza completo (`too_large`). Una línea se corta apenas pasa su límite (`too_long`), sin guardar el resto de la línea en memoria. `scopes.ndjson` se detiene en 100 líneas (`too_many_lines`).
5b. La lectura y la carga ceden el event loop cada 8 ms (`SLICE_MS`). Una semilla grande no bloquea las peticiones.
6. El historial no pasa por la ingesta en vivo. Así no cambia la latencia de KPI-15.
7. La latencia de un hallazgo del historial es `publishedAt − capturedAt`, igual que en vivo.
8. Los códigos `H-…` siguen el orden de captura de la semilla. Los hallazgos en vivo continúan la numeración.
9. El alcance de un usuario sale, en este orden, de:
   1. P9: el alcance que fija un administrador (estado de usuario). Gana siempre y se conserva en la base de datos.
   2. `scopes.ndjson` de la semilla (alcance inicial de desarrollo, revisión de seguridad de la Fase 10). Cada punto debe existir en el inventario: si no, la línea se rechaza. El alcance de la semilla solo reduce el alcance por defecto: con `NUXT_TOWER_DEFAULT_SCOPE` vacío, la semilla no entrega ningún punto.
   3. El alcance por defecto (`NUXT_TOWER_DEFAULT_SCOPE`).

   La auditoría de la semilla nunca decide un alcance ni un permiso. Una línea `user_scope_update` de la semilla es solo texto del historial. Cada fila de la semilla lleva `source: 'seed'`. P9 la muestra con la marca "historial simulado" y la exportación CSV la indica en la columna `origen`.
10. Solo sin base de datos (los tests unitarios): el simulador escribe la semilla otra vez en cada arranque. Después de la carga, el cargador revisa el manifiesto cada 30 s. Un manifiesto completo con otro `generatedAt`, `now` o `seed` carga la semilla nueva en un almacén nuevo (`seed_reloaded`). Mientras el manifiesto falta o está incompleto, el almacén actual sigue. Los datos en vivo anteriores se descartan con el almacén anterior. El estado de los usuarios se conserva.
10a. Solo sin base de datos: la recarga arma el almacén nuevo archivo por archivo: lee, aplica y libera cada archivo antes del siguiente. Pico de memoria: almacén actual + almacén nuevo + registros del archivo más grande (`observations`, máximo 64 MiB de texto). La primera carga lee la semilla completa y la aplica al almacén existente (puede tener datos en vivo).
10b. Al cambiar el almacén (recarga sin base de datos, o recarga desde la base después de una falla de la ingesta), la aplicación cierra todos los streams SSE abiertos. El navegador se conecta otra vez y el stream nuevo revisa la sesión y el alcance. La aplicación también olvida los pedidos de evidencia del almacén anterior (§8.7).
11. La aplicación lee el manifiesto antes y después de los archivos. Si cambió durante la lectura, descarta la lectura y espera.

### 5.3 Límites del almacén

| Colección | Límite |
| --- | --- |
| Puntos con inventario | 20 |
| Zonas conocidas por punto (actuales y anteriores con datos) | 100 (total 2000) |
| Hallazgos por punto | 10 000 (total 200 000) |
| Bloques de observaciones (zona × hora) por punto | 7500 (total 150 000), con 60 períodos por bloque |
| Cortes por punto | 500 (total 10 000) |
| Cambios de salud por punto | 2000 (se conservan los más nuevos) |
| Muestras de telemetría por punto | 1440 (24 h, una por minuto; se conservan las más nuevas) |
| Incidentes del historial / de usuarios y salud | 5000 / 2000 |
| Mantenciones | 2000 |
| Auditoría del historial / de la sesión del servidor | 20 000 / 5000 |
| Usuarios conocidos | 1000 |
| Estados en espera del inventario de su punto | 20 |
| Manifiestos de evidencia en espera de su hallazgo | 50 por punto (total 1000) |
| Incidentes automáticos de salud | 100 por punto (total 2000) |

Sobre un límite, la escritura se rechaza y se cuenta. Nunca crece sin límite.

Reglas de los límites (revisión de seguridad de la Fase 10):

- Un límite por punto multiplicado por 20 puntos da el límite total. Un borde comprometido llena solo la parte de su punto. Nunca bloquea a otro punto.
- Una zona anterior sin hallazgos ni observaciones sale del almacén cuando llega un inventario nuevo del punto. Una zona con datos queda para el historial.
- Una lista de usuarios conocidos llena no rechaza a un usuario nuevo. El usuario nuevo reemplaza al usuario visto hace más tiempo, salvo los actores de la semilla, los usuarios con alcance de la semilla y los usuarios con alcance fijado en P9. El rechazo (`users_full`) ocurre solo si todos los usuarios se conservan.

## 6. Cambios de la implementación (Fase 1, 11-nov-2026)

La Fase 1 está en `apps/web/layers/tower/`. Estos puntos cambian o completan el contrato:

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `PointDetail.cameras` | Es la lista de cámaras. No hereda el contador `{ online, total }` de `PointRow`. | El tipo anterior era contradictorio. Los fixtures ya usaban la lista. |
| `SummaryResponse.hourlyMode` | Campo nuevo. Con períodos de más de 24 h, `hourly` suma por hora del día (24 barras). | 7 o 30 días por hora real dan cientos de barras. |
| `trace.step` | Valores nuevos `noted` y `exported`. | "Agregar nota" y "Exportar" escriben en la trazabilidad. |
| `evidence.syntheticSource` | No sale en la API. | Son nombres de archivos internos del modo mock. |
| `POST /api/tower/points/export` | Endpoint nuevo (`tower:read`). Devuelve el CSV de la flota y escribe auditoría. Todo CSV de la aplicación empieza con el BOM de UTF-8, usa CRLF y bloquea fórmulas (`=`, `+`, `-`, `@`). | P4-2 exige auditoría de la exportación. Sin BOM, Excel muestra mal los acentos (ADR 0022). |
| `GET /api/tower/cameras/:id/live?session=` | Eliminado por el ADR 0020 (era el video sintético del modo mock). | El video en vivo usa WebRTC (§8.5). |
| `POST /cameras/:id/live-session` | `409` si la cámara no tiene enlace (`data.reason`). | Estado "Enlace insuficiente" de P5. |
| `POST /cameras/:id/ptz/command` | `423` si otro usuario tiene el control. `409` si nadie lo tiene. | Debe tomar el control antes de mover. |
| `POST /findings/:id/preserve` | `409` si la evidencia ya está preservada. Body `{ reason: 'incident' \| 'investigation' \| 'legal_request', note? }`. | Motivos de P2-7. |
| `GET /findings/:id/evidence/*` | `image`, `clip` y `thumbnail` escriben auditoría. Las listas no cargan miniaturas de evidencia. | La miniatura es la misma imagen anonimizada (PR-4). |
| `GET /api/tower/stream` | El servidor cierra el stream a los 5 min. El navegador reconecta y el middleware revisa la sesión otra vez. | Una sesión revocada no debe seguir recibiendo eventos. |
| Alcance por punto | Sale de P9, si no del historial (§5.2), si no de `NUXT_TOWER_DEFAULT_SCOPE` (vacío: ningún punto). | Denegar por defecto. |
| `escalatedTo` | Lista cerrada de roles (`ESCALATION_TARGETS` en `shared/tower.ts`). | Un texto libre podría llevar el nombre de una persona (PR-1). |
| `evidence.boxes` | Vienen del borde: con el hallazgo en vivo, o con la respuesta de `evidence.fetch` (§8.7). Salen del mismo dibujo que la foto. | El ADR 0020 eliminó las cajas calculadas desde videos sintéticos. |
| `GET /api/tower/stream` (límite) | Máximo 5 streams abiertos por usuario. El sexto recibe `429`. | Evita agotar memoria con conexiones abiertas. |
| `POST /cameras/:id/live-session` (límite) | Una sesión por usuario y cámara. Una sesión nueva reemplaza la anterior. | Evita sesiones acumuladas. |
| Estado de los usuarios | Decisiones, notas, preservaciones, incidentes y auditoría se guardan en SQL Server (§5). Los bloqueos PTZ quedan en memoria del proceso. | Los bloqueos PTZ se pierden al reiniciar el servidor. |

## 7. Cambios de la implementación (Fases 2 y 3, 11-nov-2026)

Las Fases 2 y 3 están en `apps/web/layers/tower/`. Los tipos de cada pantalla están en `shared/tower-spatial.ts`, `tower-compliance.ts`, `tower-kpis.ts`, `tower-reports.ts` y `tower-config.ts`. Estos puntos cambian o completan el contrato:

### 7.1 P3 · Vista espacial

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `GET /api/tower/spatial` | `pointId` es obligatorio. Acepta también `period`, `from`, `to`, `shift` y `zoneIds`. | Los eventos del plano siguen los filtros globales y la línea de tiempo. |
| `SpatialResponse` | Campos nuevos: `pointName`, `filters` y `period.label`. | La pantalla muestra el nombre del punto y el período. |
| `events[]` | Campos nuevos: `zoneId`, `zoneName` y `cameraId`. | La lista de eventos y el detalle los muestran (P3-5). |
| `zones[]` | Son las zonas de la versión publicada de P9. Un borrador no aparece. | El plano muestra lo que aplica el punto. |
| Zoom con la rueda | La rueda acerca solo con Ctrl o con el plano en foco. | Sin esta regla, la rueda bloquea el scroll de la página. |
| Reproducción | 15 min por segundo. En períodos de más de 36 h, 1 h por segundo. | 15 min por segundo en 30 días tarda 48 min. |

### 7.2 P6 · Analítica de cumplimiento

| Tema | Cambio | Motivo |
| --- | --- | --- |
| Filtro de tipo | El parámetro es `typeIds` (cualquier tipo de evento). Reemplaza a `eppTypes`. Con un solo tipo de EPP, el cumplimiento cuenta solo ese elemento. | P6-5 filtra por cualquier tipo, no solo por EPP. |
| Períodos | `today`, `7d`, `30d` y `custom`. Los períodos son días locales completos. `current_shift` responde `400`. | La analítica compara días. |
| Desgloses | `byType`, `byCondition` y `byZone` no aplican el filtro de su propia dimensión. | El usuario cambia el filtro desde la misma tabla. |
| `kpis[0]` | Campos nuevos: `status`, `target` y `targetLabel`. `deltaPts` no existe si el período anterior no tiene datos. | El fixture de 30 días compara con un período sin datos: su `deltaPts` (91,6) no es válido. |
| `POST /api/tower/analytics/compliance/export` | Endpoint nuevo (`tower:read`). Devuelve CSV con los agregados por zona y por zona y hora. Escribe auditoría. | P6-1 pide XLSX. No hay librería de hojas de cálculo (ADR 0006). CSV es un formato abierto (DAT-12). |
| "Abrir en Power BI" | Botón inactivo. | Depende de la decisión de VIS-06. |
| `GET /api/tower/findings` | Filtros nuevos: `hour` (0 a 23, hora local), `condition`, `latencyFrom` y `latencyTo` (segundos). | El mapa de calor de P6 y el histograma de P7 abren P2 con estos filtros. |

### 7.3 P7 · KPI del servicio

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `GET /api/tower/kpis` | Sin `month`, responde el mes más nuevo. Un mes sin datos responde `404`. | Entrada directa a la pantalla. |
| `KpisResponse` | Campos nuevos: `months` (meses con datos), `period` (inicio y fin del mes) y `formulas` (fórmula de cada KPI). | Selector de mes, enlaces a P2 y panel de evidencia. |
| Alcance por punto | Los KPI contractuales son agregados de todos los puntos. Un usuario sin alcance total recibe `404` en `GET /kpis` y en la exportación. | `05_roles_permisos.md` §3.3: un agregado usa solo los puntos del alcance. Los archivos mensuales no permiten recalcular por punto. |
| `POST /api/tower/kpis/export` | Endpoint nuevo (`tower:read`). Devuelve JSON con datos, fórmulas y conteos de registros. Escribe auditoría. | "Exportar datos y evidencia" (P7-1, DAT-12). |

### 7.4 P8 · Reportes

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `ReportsResponse` | Campos nuevos: `countsByType`, `fullAccess`, `kpi.onTime` y `kpi.committed`. | Contadores de las pestañas y texto del KPI. |
| Alcance por punto | Un reporte cubre todos los puntos. Un usuario sin alcance total ve la lista sin `summary`. El detalle y la descarga responden `404`. | Los totales de un reporte incluyen puntos fuera de su alcance. |
| `GET /api/tower/reports/:id/download?format=` | Endpoint nuevo (`tower-reports:read`). Escribe auditoría (también si el alcance la rechaza). `pdf`: PDF A4 de varias páginas con el diseño de marca (`application/pdf`, `<id>.pdf`). `xlsx`: libro real (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `<id>.xlsx`) con las hojas "Resumen", "Hallazgos" y "Por punto" ("Caídas" en disponibilidad). Máximo 40 páginas y 20 000 hallazgos. Máximo 10 descargas por usuario y minuto: después responde `429` con `Retry-After` (segundos) y `data.reason` en español, sin archivo y sin auditoría. | P8-2. Generadores propios, sin dependencias (ADR 0022). El servidor genera el archivo en cada descarga, sin caché (AGENTS.md 6). |
| `ReportDetail.sections` | Las secciones son las del PDF, con los mismos `id`, títulos y orden: `by_time`, `by_point`, `by_type`, `critical`, `compliance`, `points`, `pending` (diario, semanal, mensual); sin `compliance` ni `points` en eventos HSS; `availability`, `outages`, `incidents` en disponibilidad. | Un solo modelo (`reportContent()`) da los números de la vista previa, del PDF y del XLSX (ADR 0022). |
| Idioma del reporte | El PDF y el XLSX están solo en español. `language: 'en'` de la programación no cambia el archivo todavía. | Traducir exige las etiquetas compartidas en inglés (ADR 0022). |
| `POST /api/tower/reports/generate` | Body `{ type }`. Responde `202` con `{ jobId, reportId }`. El reporte aparece como "En generación" y termina en unos segundos. No cuenta en KPI-05. `409` si el tipo está por definir. El reporte cubre el período en curso de su tipo hasta la hora del pedido: día (diario), semana (semanal, eventos HSS) o mes (mensual, disponibilidad). | P8-4 "Generar ahora". Sin período, el reporte no tendría datos. |
| `PUT /api/tower/report-schedules` | Body con `type`, `time`, `language`, `recipients`, `publishToSharePoint` y `active`. `recipients` es una lista cerrada de perfiles. `time` depende del tipo: `HH:MM` (diario), `<día de la semana> HH:MM` (semanal), `día N HH:MM` (mensual); otro formato responde `400`. El cambio aplica desde el próximo ciclo: un período que empezó antes del cambio conserva la programación con la que se generó (hora, idioma, SharePoint, activa). Reglas de las versiones en memoria (máximo 100): (1) un cambio reemplaza la última versión del mismo tipo si esa versión se guardó en el mismo ciclo (día, semana o mes del tipo) y ningún período empieza entre los 2 cambios; así varias ediciones en un ciclo dejan una versión. (2) En el límite, sale la versión más antigua que no decide ningún reporte de la historia listada ni es la última de su tipo. La historia listada necesita como máximo 78 versiones: el `409` ya no sale en la práctica. | Un texto libre podría llevar el nombre de una persona (PR-1). Un reporte entregado no cambia (D-TD-01, D-TD-02). |
| `ReportDetail` | No extiende `Envelope`: `generatedAt` es la hora del reporte y puede ser `null`. | El fixture ya usa `generatedAt` así. |

### 7.5 P9 · Configuración

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `GET /api/tower/zones` | `pointId` es obligatorio. Devuelve `items` (el borrador, o la versión publicada), `published`, `publishedVersion`, `delivery`, `draft` (versión y lista de cambios) y `pointOnline`. | El editor compara el borrador con la versión publicada. |
| Endpoints nuevos de zonas | `POST /zones` (crea una zona en el borrador), `DELETE /zones/:id`, `POST /zones/discard` y `POST /zones/restore`. Todos con `tower-config:write` y auditoría. | Dibujar, eliminar, descartar el borrador y volver a una versión (P9-2, P9-4). |
| `POST /zones/publish` | `409` si no hay cambios. La versión queda `pending_delivery` si el punto no tiene enlace. | Estados de P9. |
| `ZoneVersion` | Campos nuevos: `status` admite `delivered` y `pending_delivery`, y `restorable`. La fila `draft` lleva en `by` al usuario que cambió el borrador por última vez. | "Guardado", "publicado" y "entregado" son estados distintos. |
| `POST /zones/restore` | `409` para una versión sin zonas guardadas y para la versión publicada. Las dos tienen `restorable: false` en el historial. | Restaurar la versión publicada no cambia nada. |
| Polígono de una zona | `POST /zones` y `PUT /zones/:id` responden `400` si un vértice queda fuera del plano del punto (`inventory.plan.extent`). El esquema limita además cada coordenada a ±1000 m. | Una zona fuera del terreno del punto no la ve ninguna cámara. |
| Editor de polígonos | Dibuja sobre el plano del punto en metros, no sobre la imagen de la cámara. | El paso de metros a la imagen necesita la calibración de cada cámara, que no existe todavía. |
| `PUT /api/tower/event-rules` | Body `{ id, severity, minConfidence, active, distanceM? }`. `minConfidence` de 0,50 a 0,99. | Edición de P9-5. |
| `POST /api/tower/event-rules` | Endpoint nuevo. Crea un tipo de evento en borrador, inactivo. | "Agregar tipo de evento" (P9-5). |
| `PUT /api/tower/users/:sub/scope` | Endpoint nuevo (`tower-users:admin`). Body `{ pointScope: 'all' \| string[] }`. | El alcance por punto se asigna en P9. |
| `GET /api/tower/audit` | Endpoint nuevo (`tower-audit:read`). Filtros `action`, `user` y `result`. Une el historial de la semilla con las acciones de las personas que guarda el almacén. Después de una carga desde la base, el almacén recibe las entradas por la prioridad del anillo (`auditRingOf`) hasta 5000. La página paginada por SQL queda pendiente (ADR 0025). | Pestaña Auditoría. |
| `AuditEntry` | La respuesta no tiene `ip`. | La dirección IP no es necesaria en la pantalla. Es un dato personal. |
| `POST /api/tower/audit/export` | Endpoint nuevo. CSV con los mismos filtros y las mismas columnas. Escribe auditoría. | La exportación debe coincidir con la tabla. |
| `GET /api/tower/models` | Campo nuevo `byPoint` (versión activa por punto). | Pestaña Modelos. |

### 7.6 Reloj

Reemplazado por el ADR 0020: la aplicación usa la hora real (§5).

### 7.7 Datos y ajustes globales

Estos recursos cubren todos los puntos. Además del permiso, exigen alcance total (`pointScope: 'all'`). Un usuario con alcance parcial recibe `403` en las escrituras y en la auditoría, y `404` en los KPI y en el contenido de los reportes.

- Escrituras: `PUT` y `POST /event-rules`, `PUT /report-schedules`, `POST /reports/generate`, `PUT /users/:sub/scope`.
- Lecturas: `GET /users`, `GET /audit`, `POST /audit/export`, `GET /kpis`, `GET /reports/:id` y su descarga.

Otras reglas de la revisión de seguridad del 11-nov-2026:

- `GET /zones` y `GET /zones/versions` entregan el borrador solo a un usuario con `tower-config:write`.
- Un cambio de alcance cierra los streams SSE abiertos de ese usuario. El navegador reconecta con el alcance nuevo.
- Límites en memoria: 50 reportes a pedido, 40 zonas por punto y 100 versiones por punto. Sobre el límite, el servidor responde `409`.
- Ver un reporte y abrir la auditoría escriben una entrada de auditoría. Una descarga denegada por alcance también.
- La auditoría en memoria (5000 entradas) guarda una entrada `denied` por usuario, acción y minuto. Cada petición denegada escribe igual su línea de log `audit` y el evento `scope_denied`. Con la auditoría llena, salen primero las vistas y los pedidos de evidencia, después las entradas `denied` y al final las otras. Así una petición denegada repetida (por ejemplo con cualquier id de reporte) no saca un cambio de configuración (16-nov-2026). P9 y el CSV muestran un resumen: la entrada `denied` del minuto tiene el objeto y el motivo del primer intento. El log estructurado es el registro completo de los intentos. La entrada nueva nunca sale de la auditoría en su propio recorte. La carga desde la base de datos aplica la misma prioridad (`auditRingOf`): la entrada más nueva, después las conservadas, las `denied` y las vistas de evidencia, hasta 5000.
- Cada respuesta copia campo por campo desde el almacén (§5).

## 8. Ingesta en vivo del borde simulado (Fase 4 del simulador, 12-nov-2026; ADR 0020, 13-nov-2026)

Estado: implementado en `apps/web/layers/tower/server/edge/`. La decisión del protocolo I2 está en el ADR 0018.

### 8.1 Modos de datos

| Fuente | Variables | Datos |
| --- | --- | --- |
| Semilla | `NUXT_TOWER_SEED_DIR` | Historial de 1 mes de los 10 puntos (§5). |
| Ingesta en vivo | `NUXT_TOWER_EDGE_ENABLED=true` y `NUXT_TOWER_EDGE_*` | Mensajes de todos los puntos que publican en el broker. No necesita la semilla. |

- La ingesta está apagada por defecto. "Modo `sim`" en este documento significa "ingesta en vivo activa".
- La ingesta nunca funciona en producción. El servidor no inicia con `NUXT_TOWER_EDGE_ENABLED=true` y `NODE_ENV=production`. Ninguna variable cambia esta regla. El build de producción fija `NODE_ENV=production`.
- Si falta una variable, la ingesta no inicia. El log indica el nombre de la variable, nunca su valor.
- Los datos en vivo se confirman en SQL Server y quedan en el almacén en memoria (ADR 0025). Un reinicio los carga otra vez desde la base de datos.
- Toda respuesta mantiene `simulated: true`. La marca "Datos simulados" sigue visible.

| Variable | Contenido |
| --- | --- |
| `NUXT_TOWER_EDGE_MQTT_URL` | URL fija del broker, `mqtts://host:puerto`. Sin usuario ni contraseña en la URL. |
| `NUXT_TOWER_EDGE_CA_FILE`, `NUXT_TOWER_EDGE_CERT_FILE`, `NUXT_TOWER_EDGE_KEY_FILE` | CA y certificado de cliente de la identidad `cloud` (mTLS, TLS 1.3). |
| `NUXT_TOWER_EDGE_CMD_SIGNING_KEY_FILE` | Llave Ed25519 que firma cada comando al borde. Sin ella, los comandos responden `503`. |
| `NUXT_TOWER_EDGE_RELAY_WHEP_URL` | URL fija del relé de medios, `http://host:puerto`, sin ruta ni credencial (ADR 0019). |
| `NUXT_TOWER_EDGE_RELAY_HOOK_SECRET` | Credencial del relé para `POST /api/edge/v1/relay/auth`. Mínimo 32 caracteres. Es un secreto. |
| `NUXT_TOWER_EDGE_LIVE_SESSION_SECONDS` | Duración de una sesión en vivo, de 20 s a 300 s. Por defecto 300 s. Solo una configuración de prueba la acorta. |
| `NUXT_TOWER_EDGE_SNAPSHOT_SECONDS` | Período del snapshot por cámara. Por defecto 30 s. `0` lo apaga. |
| `NUXT_TOWER_EDGE_EVIDENCE_DIR` | Carpeta de la evidencia subida por el borde. |
| `NUXT_TOWER_EDGE_EVIDENCE_QUOTA_BYTES` | Cuota total de la carpeta de evidencia (evidencia y snapshots). Por defecto 10 000 000 000 bytes (10 GB). En `make dev` y `make up`: 400 000 000 bytes, bajo el tmpfs de 512 MiB de `/evidence`. |
| `NUXT_TOWER_EDGE_EVIDENCE_FETCHED_BYTES` | Parte de la cuota para los archivos de `evidence.fetch` (§8.7). Por defecto 2 000 000 000 bytes; nunca más que la cuota. En `make dev` y `make up`: 200 000 000 bytes. |
| `NUXT_TOWER_EDGE_UPLOAD_TOKEN` | Token del endpoint de subida. Mínimo 32 caracteres. Es un secreto. |
| `NUXT_TOWER_EDGE_HEARTBEAT_SECONDS` | Período de presencia. Por defecto 30 s. |

### 8.2 Ingesta

1. El plugin `tower-edge.ts` se conecta al broker con MQTT 5 y mTLS. Se suscribe a los filtros de la nube del contrato.
2. Cada mensaje pasa por `parseTopic`, `parseEvent` (tamaño máximo 64 KiB y esquema estricto del tema) y la comparación de `source` con el punto del tema.
3. Un par `source` + `id` repetido se descarta. Un hueco o un desorden de `seq` se cuenta y se registra (DAT-08). El mensaje se aplica igual.
4. Un mensaje inválido se cuenta y se registra sin su contenido.
5. Los logs de mensajes inválidos, huecos y desórdenes de `seq` y mensajes descartados son agregados: 1 línea por minuto como máximo para cada acción y origen. La línea tiene la cantidad y los motivos del intervalo. Los contadores cuentan cada mensaje.
6. La cola de mensajes pendientes tiene 2 límites: 5000 mensajes y 16 MiB. Un mensaje sobre un límite se descarta y se registra.
7. Si se pierde la conexión, el cliente reconecta con espera exponencial: 1 s a 30 s.

| Mensaje | Efecto |
| --- | --- |
| `inventory` (retenido) | Crea el punto o reemplaza lo que la aplicación sabe de él: nombre, frente, activación, ubicación, cámaras (posición, orientación, alcance, rangos PTZ, presets), zonas aplicadas, versiones y plano. Un `state` que llega antes que el inventario espera (máximo 20 puntos). |
| `observations` | Período de conteos EPP de una zona. Se suma a su bloque de la hora (P1 IND-03, P6). La clave es zona + `periodStart`. Un período que se cruza con otro período del bloque se rechaza (`observations_overlap`). Solo se aceptan las zonas del inventario actual del punto o de su versión publicada de zonas (P9). Una zona de un inventario anterior o desconocida se rechaza (`observations_unknown_zone`). Reemplazo: ver la regla de abajo. |
| `finding` abierto | Hallazgo nuevo del punto: P1, P2, P3, detalle, trazabilidad y SSE `finding.created`. Código `H-…` que sigue la numeración del historial. Revisión `pending`. Usa `location`, `groupSize`, `modelVersion` y `rulesVersion` del mensaje (v0.2). |
| `finding` cerrado | Paso `closed` en la trazabilidad y SSE `finding.updated`. |
| `evidence` | Registra los archivos esperados (SHA-256 y tamaño). Un manifiesto que llega antes del hallazgo espera al hallazgo. |
| `state` en línea | Punto `operating`, o `attention` si una cámara está caída. Actualiza las cámaras, las versiones y la cola local. |
| Will o 2 períodos sin mensajes | Punto `offline` con motivo. SSE `point.status`. Abre un corte derivado (`link`) desde la última señal (sin mensajes) o desde el Will. El primer estado que no es `offline` cierra el corte abierto del punto, también un corte abierto de la semilla. Los cortes alimentan KPI-11. |
| `health` | Cámara en línea o fuera de línea, punto `attention` e incidente automático. El estado `ok` resuelve el incidente. |
| `tel` | Muestra en `GET /points/:id/telemetry` (una por minuto, después de las 24 h de la semilla) y bloque de enlace, energía, almacenamiento y borde de P4 y P5. Usa `linkTxKb`, `storageUsedPct` y `uptimeSec` (v0.2) si llegan. La carga del borde (`cpuPct`, `gpuPct`, `framesVideo`, `framesAnalyzed`, `inferenceMs`, v0.2) va en cada muestra de la respuesta; los cuadros de las muestras de un minuto se suman. |

Reemplazo de un período de observaciones (revisión de seguridad de la Fase 10):

- El mismo período en vivo otra vez (un reintento o una corrección) reemplaza al anterior solo si empezó hace menos de 2 h (`LIVE_REPLACE_WINDOW_MS`).
- Un período en vivo más antiguo que ya existe se rechaza como `stale` (`observations_stale`). Un período de la semilla nunca se reemplaza (`observations_seed_period`, también `stale`).
- Un período nuevo de hasta 62 días se acepta: el borde envía su cola después de un corte.
- La aplicación cuenta cada reemplazo (`replacedPeriods`) y cada rechazo. El log es agregado: `edge_observations_replaced` y `edge_observations_stale`, 1 línea por minuto y punto como máximo.

Reglas del hallazgo en vivo:

- Latencia (KPI-15, TBD-10) = hora de recepción en la nube − `capturedAt` del borde. `publishedOnTime` es `true` hasta 120 s.
- Si `capturedAt` está más de 30 s en el futuro, el hallazgo queda marcado con desfase de reloj (`clockSkewSeconds` en el paso `published`). No tiene latencia. La captura toma la hora de recepción.
- `queuedLocally` es `true` si el borde envió el hallazgo más de 10 s después de la captura.
- Zona: la zona del mensaje si el inventario del punto la tiene. Si es `null` o desconocida, la zona por defecto del punto: la primera zona del inventario que lista la cámara, o la primera zona del punto.
- Posición: la `location` del mensaje. Sin ella (contrato v0.1), el centro de la zona, marcado como estimado. Una posición estimada no cuenta en el mapa de calor de P3.
- `anonymized: true` y `anonymizedAt: 'edge'` vienen del borde. El contrato no tiene campos de personas.
- Un ID de hallazgo del historial nunca se reemplaza.

### 8.3 Hora real

Desde el ADR 0020 la aplicación usa la hora real. Se eliminan `mockNow()` y `datasetTime()`. La latencia, la cola, la presencia y los cortes usan la hora de recepción de la nube. La semilla trae fechas absolutas relativas a su "ahora" (el simulador la genera al arrancar).

### 8.4 Subida de evidencia · `PUT /api/edge/v1/evidence/:findingId/:kind`

Endpoint de máquina. Lo llama el borde, no un navegador. `kind` es `thumbnail` o `clip`.

| Cabecera | Valor |
| --- | --- |
| `Authorization` | `Bearer <NUXT_TOWER_EDGE_UPLOAD_TOKEN>`. Comparación en tiempo constante. |
| `Content-Type` | `image/jpeg` (`thumbnail`) o `video/mp4` (`clip`). Sin multipart. |
| `Content-Length` | Obligatoria. Igual al tamaño del manifiesto. |
| `X-Content-SHA256` | Igual a la suma del manifiesto. |
| `X-Point-Id` | Punto del hallazgo. |

| Respuesta | Caso |
| --- | --- |
| `201` | Archivo guardado y verificado. |
| `200` | El archivo ya estaba completo con la misma suma. |
| `409` | Otro archivo para un tipo ya completo, o una subida en curso. |
| `400` | Parámetros o cabeceras inválidos. |
| `401` | Sin token o con un token incorrecto. Una sesión de usuario no sirve. |
| `404` | Ingesta apagada, hallazgo desconocido, otro punto, o sin archivo esperado de ese tipo (sin manifiesto ni respuesta de `evidence.fetch`). El borde reintenta. |
| `411` | Sin `Content-Length`. |
| `413` | Cuerpo más grande que el manifiesto. |
| `415` | Tipo de contenido que no corresponde a `kind`. |
| `422` | Suma o tamaño distinto del manifiesto. Escribe un evento de seguridad `edge_evidence_rejected`. |
| `507` | La carpeta de evidencia pasa la cuota, y no queda un archivo de `evidence.fetch` que pueda salir. La aplicación no lee el cuerpo. Escribe `edge_storage_quota_exceeded`. El borde reintenta. |

- El servidor escribe el cuerpo en un archivo temporal de `NUXT_TOWER_EDGE_EVIDENCE_DIR`, corta al pasar el tamaño del manifiesto, verifica la suma y renombra. El nombre del archivo es el UUID del hallazgo más el tipo. La petición no elige rutas.
- Presupuestos de la carpeta (revisión de seguridad de la Fase 10): un archivo de `evidence.fetch` usa también su propio presupuesto (`NUXT_TOWER_EDGE_EVIDENCE_FETCHED_BYTES`). Para hacer espacio, sale el archivo de `evidence.fetch` usado hace más tiempo (cada vista lo marca como usado). La evidencia en vivo y los snapshots nunca salen para hacer espacio. Un archivo que sale se pide otra vez al borde en la próxima vista. La salida y el cambio de nombre de una subida usan el mismo bloqueo por nombre de archivo: los bytes cuentan una sola vez. Al iniciar la ingesta y después de una carga, la aplicación borra solo los archivos `.part` y los archivos que ni el almacén ni una fila de `finding_evidence` o `camera_snapshot` referencian, y los descuenta de la cuota (`edge_evidence_pruned`). La evidencia preservada fuera de la ventana de 62 días se conserva (DAT-05). Si no puede leer la base de datos, borra solo los `.part`. Los archivos referenciados fuera de la ventana siguen en la cuota hasta que exista la purga de retención, un trabajo futuro con auditoría (DAT-06).
- El middleware de sesión y el de origen saltan solo `PUT` en esta ruta exacta (`server/utils/machine-routes.ts`), y solo con el modo `sim` activo. Con el modo apagado, la ruta exige sesión como toda ruta de `/api`. Toda otra ruta y método siguen con sesión y verificación de origen.
- La excepción compara el destino crudo de la petición, byte por byte, sin la consulta. Un `\`, un `%`, un `..`, una barra doble, una mayúscula o una barra final no reciben la excepción. Los tests envían la línea de la petición por un socket real.
- Al iniciar el modo `sim`, la aplicación borra los archivos temporales `.part` de subidas interrumpidas y los archivos que ni el almacén ni una fila de `finding_evidence` o `camera_snapshot` referencian. El archivo de un hallazgo fuera de la ventana de carga queda (DAT-05). Si no puede leer la base de datos, borra solo los `.part`. Los archivos de evidencia están en un `tmpfs` de desarrollo y se pierden al reiniciar el contenedor. La base de datos conserva las filas (ADR 0025).
- El limitador de tasa aplica un cupo propio a los endpoints de máquina: 240 peticiones por minuto e IP (antes 120 solo para la evidencia; ADR 0019).
- El archivo esperado sale del manifiesto (`evt/evidence`) de un hallazgo en vivo, o de la respuesta de `evidence.fetch` (§8.7). Un archivo guardado es final: otro manifiesto no cambia su suma.
- `GET /findings/:id/evidence/*` entrega la miniatura o el clip guardados, con el mismo permiso, alcance por punto y auditoría. Sin el archivo, pide la evidencia al borde (§8.7). No hay imagen de reemplazo.
- `PointRow.liveSource` (`'simulated_edge'`) es un campo nuevo. P5 muestra "Reporta desde el borde simulado".

### 8.5 Video en vivo, PTZ, snapshots y zonas (Fase 6, 12-nov-2026)

Decisión y flujo completo: ADR 0019. Aplica a los puntos con un borde en vivo. Sin ingesta en vivo, el video y el PTZ responden `503`.

Sesión en vivo:

- `POST /cameras/:id/live-session` responde `{ sessionId, streamUrl, expiresAt, transport: 'webrtc' }`. `streamUrl` es `/api/tower/cameras/:id/live/whep?session=…`.
- La aplicación responde después de que el borde inició el publicador. Envía `live.start` firmado con el usuario (`sub` y nombre).
- `DELETE /cameras/:id/live-session` cierra el lector en el relé y envía `live.stop` firmado. Es idempotente: responde `204` también si el usuario no tiene una sesión en esa cámara (ninguna, vencida o de otro usuario). Solo un cierre real escribe la auditoría `live_session_end`.
- Una sesión nueva del mismo usuario y cámara reemplaza a la anterior. Al vencer, la sesión termina sola en la aplicación, en el borde y en el relé.
- `GET /cameras/:id/live` responde `404` para una sesión `webrtc`.

`POST /cameras/:id/live/whep?session=` (WHEP):

| Entrada | Valor |
| --- | --- |
| `Content-Type` | `application/sdp` |
| Cuerpo | Oferta SDP. Máximo 32 768 caracteres, ASCII imprimible, empieza con `v=0`. Sin trickle ICE. |
| Respuesta `201` | Respuesta SDP (`application/sdp`, `Cache-Control: no-store`). |

Códigos de la sesión, el WHEP y el PTZ en modo `sim`:

| Código | Caso |
| --- | --- |
| `400` | Parámetros, consulta, cuerpo o SDP inválidos. |
| `401` | Sin sesión. |
| `403` | Sin permiso, o verificación de origen fallida. |
| `404` | Cámara fuera de alcance. Sesión desconocida, vencida, de otro usuario o de otra cámara. |
| `409` | Punto sin enlace, cámara sin video, cámara desconocida u ocupada, acción no disponible, sesión ya en reproducción, PTZ sin control. `data.reason` tiene el texto en español. |
| `415` | `Content-Type` distinto de `application/sdp`. |
| `423` | Otro usuario tiene el control PTZ. |
| `502` | El borde rechazó el comando (firma, repetición, vencimiento) o falló. Relé no disponible. |
| `503` | Sin conexión al broker, sin llave de firma o relé sin configurar. |
| `504` | El borde no respondió a tiempo, o el video no llegó al relé en 12 s. |

PTZ:

- `POST /ptz/command` envía un comando `ptz` firmado. Responde con la posición que el borde leyó por ONVIF.
- `POST /ptz/lock` lee la posición real con un movimiento de 0°. `DELETE /ptz/lock` envía `home`.
- Los presets de P5 no existen en las cámaras simuladas: un preset responde `409`.

Snapshots:

- Cada 30 s, la aplicación envía un comando `snapshot` a cada cámara en línea de cada punto con enlace.
- El borde sube el JPEG con `PUT /api/edge/v1/snapshots/:requestId` (endpoint de máquina, token del borde). La aplicación compara el tamaño y la suma con la respuesta del comando.
- `GET /cameras/:id/snapshot` entrega el último JPEG verificado. Antes del primero, la imagen de reemplazo. El permiso y el alcance no cambian.
- `PointRow.lastSnapshot.at` y `camera.snapshot.at` pasan a la hora del último snapshot verificado.

| Respuesta de `PUT /api/edge/v1/snapshots/:requestId` | Caso |
| --- | --- |
| `201` | Archivo guardado y verificado. |
| `400`, `411`, `415` | Parámetros o cabeceras inválidos, sin `Content-Length`, tipo distinto de `image/jpeg`. |
| `401` | Sin token o con un token incorrecto. Una sesión de usuario no sirve. |
| `404` | Modo `sim` apagado, comando desconocido, vencido (2 min), ya usado o de otro punto. El borde reintenta. |
| `413`, `422` | Más grande que la respuesta, o suma o tamaño distinto. `422` escribe `edge_snapshot_rejected`. |
| `507` | La carpeta de evidencia pasa la cuota. Escribe `edge_storage_quota_exceeded`. |

`POST /api/edge/v1/relay/auth` (endpoint de máquina del relé):

| Respuesta | Caso |
| --- | --- |
| `200` | Permitido. Cuerpo `{ expireAt }` = fin de la sesión. |
| `400` | Cuerpo que no es JSON, con un campo desconocido o con un tipo inválido. Mensaje genérico. |
| `401` | Sin la credencial Basic del relé o con una incorrecta. También sin credencial del cliente RTSP (pide una). |
| `403` | Cualquier otra acción, ruta, protocolo, token o usuario. Escribe `relay_access_denied`. |
| `404` | Modo `sim` o relé apagados. |
| `413` | Cuerpo de más de 16 384 bytes. El handler cuenta los bytes mientras lee. |

Zonas:

- `POST /zones/publish` de un punto del borde envía `cfg/zones` retenido. La versión queda `pending_delivery` hasta el `cfg/ack` del borde con `applied`.
- Un punto sin enlace recibe la versión al conectarse. `pointOnline` sigue en la respuesta.

Diferencias con el plan:

- `POST /ptz/command` responde `200` con el estado PTZ en los 2 modos (antes `204`).
- `LiveSession` tiene el campo nuevo `transport`.
- Los snapshots usan el comando `snapshot`, no un evento periódico del borde (ADR 0019 §4).

### 8.6 Límite del cuerpo de las peticiones (revisión de seguridad, 13-nov-2026)

El middleware `server/middleware/00.body-limit.ts` es el primero. Decide solo con las cabeceras, antes de leer un byte del cuerpo. Aplica a todas las rutas, también a las rutas de máquina.

| Caso | Respuesta |
| --- | --- |
| Cabecera `Transfer-Encoding` (cuerpo `chunked` de tamaño desconocido) | `411` y cierre de la conexión |
| `Content-Length` que no es un número | `411` |
| `Content-Length` sobre el límite de la ruta | `413` y cierre de la conexión |
| Sin `Content-Length` y sin `Transfer-Encoding` | Cuerpo vacío (RFC 9112 §6.3). Sigue. |

| Ruta | Límite |
| --- | --- |
| `PUT /api/edge/v1/evidence/…` (ruta exacta, modo `sim`) | 500 000 000 bytes |
| `PUT /api/edge/v1/snapshots/…` (ruta exacta, modo `sim`) | 1 048 576 bytes |
| `POST /api/edge/v1/relay/auth` (ruta exacta, modo `sim`) | 16 384 bytes |
| `POST /api/tower/cameras/:id/live/whep` | 32 768 bytes |
| Toda otra ruta | 1 000 000 bytes |

- Supuesto: el servidor habla HTTP/1.1 detrás de un proxy inverso. Si el cliente usa HTTP/2 sin `Content-Length`, el proxy debe guardar el cuerpo y enviar `Content-Length` (nginx lo hace por defecto). Si no lo hace, la petición recibe `411`.
- El navegador envía `Content-Length` en `fetch` con cuerpo, y `Content-Length: 0` en un `POST` sin cuerpo. El callback OIDC y el SSE son `GET`. El borde y el relé envían `Content-Length`.
- Las rutas de máquina y el WHEP apagan el `xssValidator` de nuxt-security, que lee el cuerpo completo. Sus handlers leen el cuerpo con un contador de bytes y lo validan con su esquema.
- Un evento `request_body_rejected` registra cada rechazo, con el motivo.

### 8.7 Evidencia bajo demanda (ADR 0020, 13-nov-2026)

Un hallazgo del historial no tiene archivos en la nube y llega con `boxes: []`. La aplicación pide la foto o el clip al borde cuando un usuario los abre.

| Endpoint | Uso |
| --- | --- |
| `GET /api/tower/findings/:id/evidence/:kind/status` | Estado de la evidencia, para el visor. `kind`: `image`, `thumbnail` o `clip`. |
| `GET /api/tower/findings/:id/evidence/:kind` | El archivo. Sin el archivo todavía, responde el mismo estado JSON que `status`. |

Flujo:

1. El handler comprueba el permiso `tower:read` y el alcance por punto (`404` fuera del alcance, antes de cualquier comando).
2. Si la nube tiene el archivo, responde `ready`.
3. Si no, envía el comando firmado `evidence.fetch` (`findingId`, `kind`) al borde del punto, con el usuario (`issuedBy`), la expiración de 30 s y el `jti` de todo comando. Escribe la auditoría `evidence_request`.
4. La respuesta del borde trae `sha256`, `bytes`, `frame`, `boxes` y `durationMs` (clip). La aplicación registra el archivo esperado con sus recuadros (hace el papel del manifiesto de `PUT /api/edge/v1/evidence/:findingId/:kind`).
5. Los recuadros vienen en píxeles del `frame` de la respuesta. El servidor los normaliza una sola vez (fracciones de 0 a 1). Los recuadros de la miniatura ganan a los del cuadro de la miniatura dentro del clip.
6. El borde sube el archivo. La subida se acepta solo con el tamaño y la suma de la respuesta. Cada petición que espera ese archivo responde en ese momento.
7. Los recuadros, el `frame` y la duración del clip llegan al hallazgo solo cuando la nube guarda el archivo verificado de esa respuesta (`markStored`), en el mismo paso. Mientras el archivo está en camino (`pending`) o después de una subida rechazada, `boxes` son los recuadros del archivo que la nube ya tiene (ninguno para un hallazgo del historial). Una respuesta para un archivo ya guardado no cambia nada.
8. La petición espera como máximo 3 s. Después responde `pending` con `Retry-After: 2`.
9. El GET del archivo (`200`) escribe la auditoría `evidence_view_<kind>`. Las respuestas sin archivo no escriben una vista.

| HTTP | `state` | Caso | `reason` (texto de la interfaz) |
| --- | --- | --- | --- |
| `200` | `ready` | La nube tiene el archivo. `url` lo entrega. | — |
| `202` | `pending` | El comando salió o la subida está en camino. `Retry-After: 2`. | "Evidencia en camino…" |
| `409` | `unavailable` | El punto no tiene enlace (sin presencia en vivo o `offline`). | "El punto no tiene enlace: la evidencia no está disponible ahora." |
| `202` | `pending` | El borde respondió `busy` (2 dibujos a la vez y 8 en espera). Nuevo comando después de 2 s. | "Evidencia en camino…" |
| `409` | `unavailable` | El borde rechazó o no respondió el comando, o la subida no llegó en 120 s. Nuevo intento después de 5 s (`Retry-After`). | "El borde no entregó la evidencia. Intenta de nuevo en unos segundos." |
| `409` | `unavailable` | La nube rechazó el archivo subido (verificación de integridad). Nuevo intento después de 30 s (`Retry-After`). | "El archivo de evidencia no pasó la verificación de integridad y se descartó. Intenta de nuevo en un momento." |
| `409` | `unavailable` | La carpeta de evidencia no tiene espacio (la subida recibió `507`). Nuevo intento después de 30 s. | "La plataforma no tiene espacio para guardar la evidencia ahora. Intenta más tarde." |
| `503` | `unavailable` | La nube no tiene conexión con el broker o no tiene la llave de firma, o la ingesta está apagada. | "Sin conexión con el borde: la evidencia no está disponible ahora." |
| `404` | `not_found` | El borde no tiene la evidencia de ese hallazgo. Se recuerda 10 min. | "El borde no tiene la evidencia de este hallazgo." |
| `410` | `gone` | La retención del borde venció. Se recuerda 10 min. | "La retención de la evidencia venció en el borde." |
| `429` | `unavailable` | Más de 30 comandos nuevos del mismo usuario en 1 min. `Retry-After: 10`. | "Pediste mucha evidencia en poco tiempo. Espera un momento." |
| `429` | `unavailable` | Más de 400 comandos nuevos del mismo usuario en el día UTC (`FETCHES_PER_DAY`). `Retry-After` hasta el día siguiente. Escribe `edge_evidence_fetch_daily_limit`. | "Llegaste al máximo diario de evidencia pedida al borde. Intenta mañana o usa la evidencia ya disponible." |

Cada respuesta de estado trae `code`, un código estable del `reason` (`null` si no hay `reason`). Valores: `pending`, `point_offline`, `no_cloud_link`, `edge_failed`, `rejected`, `no_space`, `not_found`, `gone`, `rate_limited`, `daily_limit`. El visor elige el título del `409` por `code`: `point_offline` "Punto sin enlace", `edge_failed` "El borde no entregó la evidencia", `rejected` "Archivo descartado por integridad", `no_space` "Sin espacio para guardar". Un código desconocido usa "Evidencia no disponible". El texto del servidor queda como detalle.

Reglas:

- Un solo comando a la vez por hallazgo y tipo (vuelo único). Las peticiones simultáneas esperan el mismo comando.
- Después de una respuesta `ok`, la aplicación espera la subida 120 s. Si la subida no llega, responde una vez `409` ("El borde no entregó la evidencia…") y el siguiente pedido, 5 s después, envía otro comando.
- Si la nube rechaza la subida (tamaño o suma distintos, archivo más grande, `422`/`413`), el estado pasa a `409` con el motivo "El archivo de evidencia no pasó la verificación de integridad y se descartó…" durante 30 s (`Retry-After`). Sin espacio en la carpeta (`507` al borde), el motivo es "La plataforma no tiene espacio para guardar la evidencia ahora…". Después, el siguiente pedido envía un comando nuevo. Un archivo verificado que llega después gana. La evidencia nunca queda en `pending` más que una de estas esperas.
- Un hallazgo en vivo sube sus propios archivos: la aplicación espera esa subida 120 s antes de enviar `evidence.fetch`. Si la nube rechaza esa subida, la espera termina.
- El visor (`TowerEvidenceViewer`) consulta `status`, muestra "Evidencia en camino…" y vuelve a consultar según `retryAfterSeconds` (máximo 30 veces). Con `ready`, muestra la imagen y los recuadros. Con otro estado, muestra el motivo y el botón "Reintentar".
- `FindingDetail.evidence.image` y `.clip` dicen `stored` u `on_demand`. `clipUrl` siempre tiene la URL.
- El borde no publica un manifiesto `evt/evidence` para un archivo pedido: la subida se valida con la respuesta del comando.
- El borde simulado empieza la subida después de publicar la respuesta del comando (confirmación del broker, o 2 s como máximo). Así el primer `PUT` encuentra el archivo esperado y no recibe `404`. El reintento de la subida sigue para los casos raros.
- Los recuadros y la duración del clip del archivo guardado quedan en el registro del hallazgo del almacén, también para un hallazgo ya revisado.
- La aplicación lee el almacén en cada paso del pedido. Si el almacén se recarga, el pedido usa el almacén nuevo y la aplicación olvida los pedidos del almacén anterior.
- La imagen puede venir de otra cámara que `finding.cameraId` cuando el sujeto no se veía desde ella. No es un error.
- Un mensaje en vivo del punto (no un Will) prueba el enlace: cierra el corte abierto del punto a la hora de recepción.

### 8.8 Pantallas calculadas desde el almacén (ADR 0020, 13-nov-2026)

La tabla completa "dato de pantalla → origen" está en `docs/simulador/09_dato_a_origen.md`. Cambios de la forma de las respuestas:

- `KpiTile.status` acepta `no_data` ("Sin datos") y `KpiTile.noDataReason` explica de dónde vendrá el valor real. Un indicador sin fuente devuelve `value: null`. La aplicación no inventa números.
- P7: `campaigns` es una lista vacía con `campaignsNote`. KPI-01, KPI-02, KPI-03, KPI-06, KPI-10, KPI-13 y KPI-16 son `no_data`. KPI-14 sigue `tbd`.
- P4: IND-24 (imágenes recibidas) es `no_data`. IND-25 sale de `storageUsedPct`. `energy.autonomyDays` es siempre `null` (sin fuente, TBD-05). `link` tiene `type` del contrato, `label`, `latencyMs` y `txKb`.
- P5: `CameraDetail.snapshot` es `null` sin snapshot. El GET del snapshot responde `404` y la interfaz muestra "Sin imagen".
- P3: se elimina la capa de equipos (`equipment`): ningún mensaje del contrato trae posiciones de vehículos. `plan.features` trae el plano del inventario. `coverage` trae la posición de cada cámara. El rumbo del inventario (0 = norte, horario) se convierte una vez al ángulo del plano (0 = este, antihorario).
- P9: la primera versión de las zonas de un punto es la del inventario, con su `zonesVersion` (mínimo 1). `ModelVersion.approvedByBhp` es `null` (sin fuente).
- El video en vivo y el PTZ necesitan la ingesta en vivo. Sin ella responden `503`. Se elimina `GET /api/tower/cameras/:id/live` y el transporte `file`.

### 8.9 Exportación de evidencia con marca de agua (ADR 0021, 13-nov-2026)

`POST /api/tower/findings/:id/export` registra la exportación. El navegador genera el archivo.

Body: `{ reason: string }` (5 a 500 caracteres, `z.strictObject`). Respuesta (`evidenceExportResponseSchema`):

```ts
interface EvidenceExport {
  exportId: string      // EXP-<año local>-<secuencia de 6 dígitos o más>, por ejemplo EXP-2026-000123
  verificationCode: string // 10 caracteres de base32 de Crockford en grupos 4-4-2, por ejemplo K7Q2-M9TX-4B (VERIFICATION_CODE)
  findingId: string
  findingCode: string   // H-02900
  exportedAt: string    // UTC
  exporterRole: string  // etiqueta del rol: "Administrador", "Analista" o "Lector". Nunca el nombre (PR-1)
  fileName: string      // GC-HUB_<código del hallazgo>_<exportId>.jpg
}
```

Flujo:

1. El navegador pide `GET .../evidence/image/status` y espera `ready` (como máximo 5 consultas, cerca de 10 s). Después descarga la imagen fija con `GET .../evidence/image`, que escribe `evidence_view_image`.
2. Si la imagen no llega (`202`, `404`, `409`, `410`, `429`, `503`), el navegador muestra el motivo y no sigue. No hay registro ni archivo.
3. El navegador llama a `POST .../export`. El servidor valida el motivo, crea el código de exportación y el código de verificación, agrega el paso `exported` a la trazabilidad ("Evidencia exportada", sin código, con la persona como actor) y escribe `evidence_export` con `target.exportId`, `target.verificationCode` y el motivo. La hora `at` de la entrada es igual a `exportedAt`. El `exportId` es único: una fila con el mismo ID y otro contenido es un conflicto de escritura (`TowerWriteConflictError`), y una fila idéntica no hace nada. Después de un commit fallido, la exportación siguiente lee primero la fila `tower.counter` del año y responde `503` si no puede leerla.
4. El navegador dibuja el archivo JPEG en un `canvas`: imagen, recuadros, marca de agua diagonal con los 2 códigos y franja inferior (diseño `EvidenciaExportada`). La franja muestra "Exportación `<código>` · verificación `<verificación>`". Después lo descarga con `<a download>`.

Código de verificación: HMAC-SHA-256 de `exportId|findingId|sub|exportedAt`, truncado a 50 bits. La clave sale del secreto de la aplicación con HKDF (contexto `gchub/evidence-export/v1`). Solo el servidor la conoce. `verifyExportCode()` compara el código de un archivo con una entrada de auditoría. Sin el secreto de la aplicación, el endpoint responde `500` y no escribe nada. Detalle y riesgo residual: ADR 0021.

Diferencias con el plan:

| Tema | Cambio | Motivo |
| --- | --- | --- |
| Respuesta | Se elimina `{ downloadUrl, expiresAt }`. La respuesta trae el código y los datos de la franja. | La URL era la misma imagen sin marca de agua. No existía un enlace con vencimiento. |
| Marca de agua | La genera el navegador, no el servidor. | Sin librería de imágenes en el servidor (ADR 0021). La persona ya está autorizada a ver la imagen. |
| Auditoría | `AuditEntry.target` y `AuditRow.target` tienen `exportId` y `verificationCode` opcionales. P9 y el CSV de auditoría los muestran en la columna del objeto ("`<código>` · verificación `<código>`"). | Los códigos unen el archivo con la auditoría. |
| Trazabilidad | El paso `exported` dice "Evidencia exportada", sin el código de exportación. | Todo usuario con el hallazgo en su alcance lee la trazabilidad. El código es predecible y solo está en la auditoría (ADR 0021). |
| Clip | Un clip no se exporta. Solo la imagen fija. | No hay marca de agua para video. |
| Escalamiento (P2-5) | La plataforma no envía un aviso. El hallazgo queda en estado `escalated` con el perfil destinatario, la nota, la trazabilidad y la auditoría (`finding_escalated`). Las pantallas abiertas reciben `finding.updated` por SSE. | No hay servicio de correo ni de notificaciones (ADR 0013). `03_pantallas.md` P2-5 dice "Envía un aviso". |

### 8.10 Correcciones de la campaña de pruebas funcionales (13-nov-2026)

| Tema | Regla | Motivo |
| --- | --- | --- |
| Query de cada endpoint | Todo handler valida su query con `z.strictObject`. Un handler sin parámetros usa `noQuerySchema` (`shared/http/query.ts`). Un parámetro desconocido responde `400`. Excepción: el callback OIDC (`/auth/callback`) acepta los parámetros del IdP. | AGENTS.md 5.3. Antes, varios endpoints ignoraban la query (D-TB-02). |
| `GET /api/tower/incidents` | Paginado: `page` (1 a 1000) y `pageSize` (1 a 100, por defecto 100). | Página máxima de 100 elementos (AGENTS.md 5.3). |
| `GET /api/tower/cameras/:id/snapshot` | Acepta solo `t` (dígitos, máximo 16): el número que agrega P5 para recargar la imagen. El servidor no lo usa. | La regla de query estricta no rompe la recarga de P5. |
| `GET /api/tower/audit` y `POST /audit/export` | `action` acepta solo una acción conocida del registro (`AUDIT_ACTION_LABELS`: las que escribe el servidor y las del historial). Otra acción responde `400`. | Un filtro desconocido no es un filtro vacío. |
| Puntos sin activar | Un usuario con alcance parcial no ve los puntos fuera de su alcance, tampoco los puntos sin activar (`GET /points`, CSV de flota, mapa de P1). Solo el alcance total los lista. | `05_roles_permisos.md` §3: el servidor filtra por alcance en cada consulta. |
| Accesos denegados por alcance | Un objeto que existe fuera del alcance (hallazgo, punto, cámara, zona) responde `404` y escribe el evento de seguridad `scope_denied` (`target`, `sub`, `requestId`). Un recurso global con alcance parcial (`requireFullScope`, KPI) escribe `scope_denied` con `target: 'full_scope'`. Un id desconocido no escribe el evento. | AGENTS.md 5.6: registra cada acceso denegado. La respuesta no revela que el objeto existe. |
| Cookie de sesión | Una petición sin cookie de sesión no lee la sesión y no recibe `Set-Cookie`. `GET /api/_auth/session` sin cookie, o con una sesión del servidor revocada o vencida, responde `{}`. Una cookie sin usuario (sello inválido o vencido) recibe `Set-Cookie` con `Max-Age=0`. `DELETE /api/_auth/session` exige sesión (la salida es `POST /auth/logout`). Todo `clearUserSession`, también el de esa ruta, destruye además la sesión del servidor en Valkey (hook `clear`, `server/plugins/session-clear.ts`). Un login nuevo sobre una sesión activa (`/auth/callback` con una cookie de sesión válida) destruye la sesión anterior del servidor antes de escribir la cookie nueva. | AGENTS.md 5.1. Antes, una petición anónima recibía una cookie de sesión nueva. |
| Id de una zona nueva | Después de las 3 letras del nombre y de esas letras más una letra, prueba las 2 primeras letras más 2 letras (676 ids). `409` "Too many zones" sale solo en el límite de 40 zonas por punto. | Antes, 27 zonas con el mismo inicio de nombre daban `409` antes del límite. |
| ID de correlación | Cabecera `X-Request-Id` en toda respuesta, `correlationId` en el cuerpo de error (§1.2) y `requestId` en las líneas de log `security`, `audit` y `error` de la petición. | AGENTS.md 5.6. |

### 8.11 Actualización del borde (ADR 0028, 30-nov-2026)

- `GET /api/tower/releases` (`tower:read`): `catalog` (versiones de software y de modelo disponibles, o `null` sin catálogo) e `items`. Cada ítem es un punto activado del alcance del usuario, con `softwareVersion` y `modelVersion` actuales (del `state` del borde o del inventario), `latest` (última versión publicada, o `null`) e `history` (hasta 5 anteriores).
- `POST /api/tower/releases/publish` (`tower-config:write`, solo admin): body `{ pointIds (1 a 10, sin repetir), softwareVersion, modelVersion, minBatteryPct (0 a 100), reason }`. Crea una versión por punto, con secuencia creciente, y la entrada `release_publish` de la auditoría en el mismo commit. Después envía `cfg/release` retenido y firmado.
  - `404`: un punto fuera del alcance o no activado.
  - `400`: una versión que no está en el catálogo.
  - `503`: sin catálogo, o en modo `sim` sin la llave de versiones.
  - Una publicación de varios puntos hace un commit por punto. Si un punto falla, los anteriores quedan publicados.
- Estados de una versión: `pending_delivery`, `in_progress`, `applied`, `rolled_back`, `rejected` y `failed`. El avance llega por `evt/update`. La pestaña «Versiones del borde» de P9 consulta cada 10 s mientras una versión está en curso.
- Ruta de máquina `GET /api/edge/v1/releases/:releaseId/artifacts/:name` (solo modo `sim`, Bearer de borde y `X-Point-Id`):
  - `200` con el archivo completo, o `206` con `Range: bytes=N-`.
  - `416` con otro formato de `Range`, o con N ≥ tamaño.
  - `400` sin `X-Point-Id` válido.
  - `404` si la versión no existe, no es del punto, el nombre no es uno de sus 2 archivos, o el archivo falta, es un enlace simbólico o tiene otro tamaño.
  - Cabeceras: `Content-Type: application/octet-stream`, `Accept-Ranges: bytes`, `Cache-Control: no-store` y `X-Content-SHA256`.


### 8.12 Episodios, recorrido y mapa de calor (ADR 0034, 15-dic-2026)

- Un hallazgo del borde es un **episodio** de una persona sin casco o sin chaleco: un solo hallazgo desde que empieza hasta que termina. Primero llega `finding` con `status: "open"`; al terminar, el mismo `findingId` llega con `status: "closed"` y `closedAt`. La nube responde `created` la primera vez y `closed` la segunda (`live.ts`, `applyFinding`).
- `finding.path` (opcional, máximo 600 puntos `{at, x, y}` en píxeles del cuadro del hallazgo): el recorrido de esa persona **solo durante el episodio**. Sin identificador de persona. El almacén lo guarda normalizado a fracciones del cuadro (0 a 1, 4 decimales) y lo entrega en `FindingDetail.path`. El mensaje de cierre trae el recorrido completo y reemplaza al anterior.
- `FindingDetail.closedAt` es el fin del episodio, o `null` mientras sigue abierto. La pantalla muestra «Sin casco durante 4 min 12 s» o «en curso desde 13:05» en vez del largo del clip.
- `observations.occupancy` (opcional): grilla anónima de una cámara y un período (`cols` y `rows` de 1 a 64, `cells` de `cols × rows` conteos, `frame`). Va en la primera zona de la cámara. No tiene identificadores ni recorridos.
- `GET /api/tower/points/:id/occupancy?hours=1&cameraId=` (`tower:read`, `hours` de 1 a 48, `cameraId` opcional): suma las grillas del almacén de 1 cámara y del tamaño de grilla más reciente. Cada cámara tiene su propia grilla y su propio cuadro: las grillas de 2 cámaras nunca se suman. Sin `cameraId`, la cámara es la del período más nuevo (si 2 cámaras empatan, la primera por id). Respuesta `OccupancyResponse`: `{ pointId, cameraId | null, cameraIds[], hours, from, to, cols, rows, frame | null, cells[], periods }`; `cameraIds` lista las cámaras con grilla en el rango. La tarjeta «Mapa de calor» de P5 ofrece 1 botón por cámara cuando hay más de 1. `cells` va fila por fila desde arriba a la izquierda (`cells[fila × cols + col]`). Sin datos: `cols` y `rows` en 0 y `cells` vacío. El almacén guarda 48 h y 3.000 grillas por punto en memoria; la base guarda todas.
- Una cámara cambia de cámara o de tamaño de grilla: la serie nueva empieza sola; no se mezclan grillas de distinto tamaño.
- Decisión de privacidad pendiente de validar con el dueño de la torre y el cliente (ley chilena de datos personales). Ver ADR 0034.
