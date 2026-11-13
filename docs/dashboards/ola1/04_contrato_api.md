# 04. Contrato de la API (BFF Nuxt)

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo define los endpoints que usan las pantallas. Cada endpoint tiene un archivo de ejemplo en `fixtures/ola1/api/`. El archivo de ejemplo es la referencia de la forma de la respuesta.

## 1. Reglas generales

1. Todas las rutas están bajo `/api/ola1/` en el layer `apps/web/layers/ola1/server/api/ola1/`.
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

Usa `createError({ statusCode, statusMessage })`. Ejemplos en `fixtures/ola1/api/errors.json`.

| Código | Caso |
| --- | --- |
| 400 | Validación Zod. `data.issues` lista los campos. |
| 401 | Sin sesión. |
| 403 | Sin permiso. |
| 404 | El recurso no existe o el usuario no tiene alcance sobre el punto. |
| 409 | Conflicto: el hallazgo ya tiene decisión. `data.review` trae la decisión existente. |
| 423 | La cámara superior está bloqueada por otro usuario. `data.lockedBy`, `data.lockExpiresAt`. |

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
type CameraKind = 'ptz_ai' | 'top_ptz'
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

| Método | Ruta | Permiso | Pantalla | Ejemplo en `fixtures/ola1/` |
| --- | --- | --- | --- | --- |
| GET | `/api/ola1/summary` | `ola1:read` | P1 | `api/summary.json` |
| GET | `/api/ola1/stream` (SSE) | `ola1:read` | P1, P2 | `api/stream.sample.ndjson` |
| GET | `/api/ola1/findings` | `ola1:read` | P2 | `api/findings.list.json` |
| GET | `/api/ola1/findings/:id` | `ola1:read` | P2 | `api/findings.detail.{pending,escalated,dismissed}.json` |
| POST | `/api/ola1/findings/:id/decision` | `ola1-findings:review` | P2 | `api/findings.decision.response.json` |
| POST | `/api/ola1/findings/:id/notes` | `ola1-findings:review` | P2 | — (devuelve el detalle) |
| POST | `/api/ola1/findings/:id/export` | `ola1-evidence:export` | P2 | — (devuelve `{ downloadUrl, expiresAt }`) |
| POST | `/api/ola1/findings/:id/preserve` | `ola1-evidence:preserve` | P2 | — (devuelve el detalle) |
| GET | `/api/ola1/findings/:id/evidence/{image,clip,thumbnail}` | `ola1:read` | P2 | binario; en mock, archivo de `infra/ola1-media` que genera `make media` |
| GET | `/api/ola1/spatial?pointId=` | `ola1:read` | P3 | `api/spatial.P-0N.json` |
| GET | `/api/ola1/points` | `ola1:read` | P1, P4 | `api/points.list.json` |
| GET | `/api/ola1/points/:id` | `ola1:read` | P5 | `api/points.detail.P-0N.json` |
| GET | `/api/ola1/points/:id/telemetry?hours=24` | `ola1:read` | P5 | `api/points.telemetry.P-0N.json` |
| GET | `/api/ola1/cameras/:id/snapshot` | `ola1:read` | P4, P5 | binario |
| POST / DELETE | `/api/ola1/cameras/:id/live-session` | `ola1-cameras:live` | P5 | — (devuelve `{ sessionId, streamUrl, expiresAt, transport }`) |
| GET | `/api/ola1/cameras/:id/live?session=` | `ola1-cameras:live` | P5 | binario (modo `mock`, `transport: 'file'`) |
| POST | `/api/ola1/cameras/:id/live/whep?session=` | `ola1-cameras:live` | P5 | `application/sdp` (modo `sim`, `transport: 'webrtc'`, §8.5) |
| POST / DELETE | `/api/ola1/cameras/:id/ptz/lock` | `ola1-cameras:ptz` | P5 | — (devuelve `ptz` del detalle de cámara) |
| POST | `/api/ola1/cameras/:id/ptz/command` | `ola1-cameras:ptz` | P5 | — (devuelve `ptz` del detalle de cámara) |
| GET / POST | `/api/ola1/incidents` | `ola1:read` / `ola1-incidents:write` | P4 | `api/incidents.json` |
| GET | `/api/ola1/maintenance` | `ola1:read` | P4, P5 | `api/maintenance.json` |
| GET | `/api/ola1/analytics/compliance` | `ola1:read` | P6 | `api/analytics.compliance.{7d,30d}.json` |
| GET | `/api/ola1/kpis?month=YYYY-MM` | `ola1:read` | P7 | `api/kpis.2027-0{1,2}.json` |
| GET | `/api/ola1/reports` | `ola1-reports:read` | P8 | `api/reports.list.json` |
| GET | `/api/ola1/reports/:id` | `ola1-reports:read` | P8 | `api/reports.detail.daily.json` |
| GET / PUT | `/api/ola1/report-schedules` | `ola1-reports:read` / `ola1-reports:schedule` | P8 | `api/report-schedules.json` |
| POST | `/api/ola1/reports/generate` | `ola1-reports:schedule` | P8 | — (crea un job; devuelve `{ jobId }`) |
| GET | `/api/ola1/zones?pointId=` | `ola1:read` | P9 | `api/zones.list.json` |
| PUT | `/api/ola1/zones/:id` | `ola1-config:write` | P9 | — (guarda borrador) |
| POST | `/api/ola1/zones/publish` | `ola1-config:write` | P9 | — (body `{ pointId, reason }`) |
| GET | `/api/ola1/zones/versions?pointId=` | `ola1:read` | P9 | `api/zones.versions.P-01.json` |
| GET / PUT | `/api/ola1/event-rules` | `ola1:read` / `ola1-config:write` | P9 | `api/event-rules.json` |
| GET | `/api/ola1/models` | `ola1:read` | P9 | `api/models.json` |
| GET | `/api/ola1/users` | `ola1-users:admin` | P9 | `api/users.json` |
| GET | `/api/ola1/audit` | `ola1-audit:read` | P9 | `api/audit.json` |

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

### 4.2 Resumen · `GET /api/ola1/summary` (P1)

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

`GET /api/ola1/findings` · query:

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
  modelVersion: string; rulesVersion: string
  location: { x: number; y: number; lat: number; lon: number }   // x, y in meters from the point
  evidence: {
    anonymized: true; anonymizedAt: 'edge'
    imageUrl: string; clipUrl: string | null; clipSeconds: number; complete: boolean
    boxes: { label: string; ok: boolean; bbox: [number, number, number, number] }[]   // normalized x, y, w, h
    // syntheticSource stays in fixtures/ola1/dataset. The API never sends it (internal file names).
  }
  review: { status: ReviewStatus; decidedAt: string | null; decidedBy: UserRef | null; reason: DismissReason | null; note: string | null; escalatedTo: string | null }
  preserved: boolean; retentionUntil: string | null    // null when preserved (DAT-05)
  trace: { step: 'captured' | 'detected' | 'queued' | 'published' | 'viewed' | 'decided' | 'noted' | 'preserved' | 'exported' | 'reported'; label: string; at: string; actor: { kind: 'system' | 'user'; id?: string } & Partial<UserRef>; detail?: Record<string, unknown> }[]
  requirementIds: string[]
}
interface UserRef { sub: string; name: string; initials: string }
```

`POST /api/ola1/findings/:id/decision` · body:

```ts
type DecisionBody =
  | { decision: 'confirm'; note?: string }
  | { decision: 'dismiss'; reason: DismissReason; note?: string }      // reason required
  | { decision: 'escalate'; escalatedTo: string; note: string }        // note required
```

Respuesta: `FindingDetail` actualizado. Si ya existe una decisión, responde `409`.

### 4.4 SSE · `GET /api/ola1/stream` (P1, P2)

Formato `text/event-stream`. Cada evento tiene `event:` y `data:` (JSON). Ejemplos en `api/stream.sample.ndjson` (un objeto `{ event, data }` por línea).

| Evento | `data` | Acción en la interfaz |
| --- | --- | --- |
| `finding.created` | `FindingListItem` | Agrega arriba del feed. Marca `isNew` por 60 s. Suena si el sonido está activo. |
| `finding.updated` | `{ id, reviewStatus, decidedBy, decidedAt }` | Actualiza la fila. En P2, bloquea los botones si es el hallazgo abierto. |
| `point.status` | `{ id, status, statusReason, lastSignalAt }` | Actualiza mapa, salud y flota. |
| `kpi.refreshed` | `{ dataAsOf, nextRefreshAt }` | Vuelve a pedir los KPI de la pantalla. |
| `heartbeat` | `{ at }` | Cada 25 s. Si faltan 2 heartbeats, la interfaz reconecta. |

### 4.5 Vista espacial · `GET /api/ola1/spatial?pointId=P-01` (P3)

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
    id: string; code: 'PTZ-1' | 'PTZ-2' | 'PTZ-3' | 'TOP'; kind: CameraKind; label: string; online: boolean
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

- `POST /ptz/lock` bloquea la cámara superior por 300 s. Si otro usuario la tiene, responde `423`.
- `POST /ptz/command` · body `{ action: 'move' | 'zoom' | 'preset' | 'home', panDelta?, tiltDelta?, zoomDelta?, presetId? }`. Responde `200` con el estado PTZ nuevo (antes `204`, cambio de la Fase 6). Sin control: `409`.
- Signos: `panDelta` positivo gira a la derecha. `tiltDelta` positivo sube la vista y negativo la baja. `tiltDeg` es la elevación: un valor negativo mira hacia abajo.
- `DELETE /ptz/lock` libera la cámara y la lleva a `homePreset`.

### 4.7 Analítica de cumplimiento · `GET /api/ola1/analytics/compliance` (P6)

Query: filtros comunes + `eppTypes` (`no_helmet,no_vest`) + `condition`. Por defecto `period=7d`.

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

### 4.8 KPI del servicio · `GET /api/ola1/kpis?month=2027-02` (P7)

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

`PUT /api/ola1/zones/:id` guarda un borrador. `POST /api/ola1/zones/publish` crea la versión, la envía al borde y escribe auditoría. Si el punto no tiene enlace, la versión queda `pending_delivery`.

## 5. Modo mock

1. Activa el modo mock con `NUXT_OLA1_MOCK=true` (solo desarrollo y pruebas).
2. En modo mock, los handlers leen `fixtures/ola1/dataset/*.json` y aplican los filtros.
3. Los handlers mock devuelven la misma forma que los archivos de `fixtures/ola1/api/`.
4. Para las imágenes, el handler mock devuelve el archivo indicado en `evidence.syntheticSource.thumbnail` desde la carpeta configurada en `NUXT_OLA1_SYNTHETIC_MEDIA_DIR`.
5. El modo mock fija `simulated: true` y "ahora" en `dataset/meta.json → now` (`2027-02-11T17:36:00Z`).

ADVERTENCIA: no actives el modo mock en producción. El servidor debe fallar al iniciar si `NUXT_OLA1_MOCK=true` y `NODE_ENV=production`.

## 6. Cambios de la implementación (Fase 1, 11-nov-2026)

La Fase 1 está en `apps/web/layers/ola1/`. Estos puntos cambian o completan el contrato:

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `PointDetail.cameras` | Es la lista de cámaras. No hereda el contador `{ online, total }` de `PointRow`. | El tipo anterior era contradictorio. Los fixtures ya usaban la lista. |
| `SummaryResponse.hourlyMode` | Campo nuevo. Con períodos de más de 24 h, `hourly` suma por hora del día (24 barras). | 7 o 30 días por hora real dan cientos de barras. |
| `trace.step` | Valores nuevos `noted` y `exported`. | "Agregar nota" y "Exportar" escriben en la trazabilidad. |
| `evidence.syntheticSource` | No sale en la API. | Son nombres de archivos internos del modo mock. |
| `POST /api/ola1/points/export` | Endpoint nuevo (`ola1:read`). Devuelve el CSV de la flota y escribe auditoría. | P4-2 exige auditoría de la exportación. |
| `GET /api/ola1/cameras/:id/live?session=` | Endpoint nuevo (`ola1-cameras:live`). Entrega el video de una sesión abierta del mismo usuario. | `streamUrl` necesita un recurso concreto. |
| `POST /cameras/:id/live-session` | `409` si la cámara no tiene enlace (`data.reason`). | Estado "Enlace insuficiente" de P5. |
| `POST /cameras/:id/ptz/command` | `423` si otro usuario tiene el control. `409` si nadie lo tiene. | Debe tomar el control antes de mover. |
| `POST /findings/:id/preserve` | `409` si la evidencia ya está preservada. Body `{ reason: 'incident' \| 'investigation' \| 'legal_request', note? }`. | Motivos de P2-7. |
| `GET /findings/:id/evidence/*` | `image`, `clip` y `thumbnail` escriben auditoría. Las listas no cargan miniaturas de evidencia. | La miniatura es la misma imagen anonimizada (PR-4). |
| `GET /api/ola1/stream` | El servidor cierra el stream a los 5 min. El navegador reconecta y el middleware revisa la sesión otra vez. | Una sesión revocada no debe seguir recibiendo eventos. |
| Alcance por punto | En modo mock sale de `dataset/users.json` por `sub`. Un usuario que no está en la lista no ve puntos, salvo con `NUXT_OLA1_MOCK_DEFAULT_SCOPE=all` (solo desarrollo). | Denegar por defecto. El alcance real se asigna en P9 (Fase 2). |
| `escalatedTo` | Lista cerrada de roles (`ESCALATION_TARGETS` en `shared/ola1.ts`). | Un texto libre podría llevar el nombre de una persona (PR-1). |
| `evidence.boxes` (mock) | Al cargar el dataset, el servidor calcula las cajas desde el JSON de anotaciones del video sintético, en el cuadro de la miniatura (cuadro central). Si la miniatura no muestra el tipo del hallazgo, el servidor usa otro video del mismo tipo. Sin carpeta de videos, la caja va sobre la silueta de la imagen de reemplazo. | Las cajas de `fixtures/ola1` son aleatorias y no coinciden con la imagen (`ola1-synthetic-evidence.ts`). |
| `GET /api/ola1/stream` (límite) | Máximo 5 streams abiertos por usuario. El sexto recibe `429`. | Evita agotar memoria con conexiones abiertas. |
| `POST /cameras/:id/live-session` (límite) | Una sesión por usuario y cámara. Una sesión nueva reemplaza la anterior. | Evita sesiones acumuladas. |
| Estado del modo mock | Decisiones, notas, preservaciones, bloqueos PTZ, incidentes y auditoría quedan en memoria del proceso. | Se pierden al reiniciar o recargar el servidor. |

## 7. Cambios de la implementación (Fases 2 y 3, 11-nov-2026)

Las Fases 2 y 3 están en `apps/web/layers/ola1/`. Los tipos de cada pantalla están en `shared/ola1-spatial.ts`, `ola1-compliance.ts`, `ola1-kpis.ts`, `ola1-reports.ts` y `ola1-config.ts`. Estos puntos cambian o completan el contrato:

### 7.1 P3 · Vista espacial

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `GET /api/ola1/spatial` | `pointId` es obligatorio. Acepta también `period`, `from`, `to`, `shift` y `zoneIds`. | Los eventos del plano siguen los filtros globales y la línea de tiempo. |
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
| `POST /api/ola1/analytics/compliance/export` | Endpoint nuevo (`ola1:read`). Devuelve CSV con los agregados por zona y por zona y hora. Escribe auditoría. | P6-1 pide XLSX. No hay librería de hojas de cálculo (ADR 0006). CSV es un formato abierto (DAT-12). |
| "Abrir en Power BI" | Botón inactivo. | Depende de la decisión de VIS-06. |
| `GET /api/ola1/findings` | Filtros nuevos: `hour` (0 a 23, hora local), `condition`, `latencyFrom` y `latencyTo` (segundos). | El mapa de calor de P6 y el histograma de P7 abren P2 con estos filtros. |

### 7.3 P7 · KPI del servicio

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `GET /api/ola1/kpis` | Sin `month`, responde el mes más nuevo. Un mes sin datos responde `404`. | Entrada directa a la pantalla. |
| `KpisResponse` | Campos nuevos: `months` (meses con datos), `period` (inicio y fin del mes) y `formulas` (fórmula de cada KPI). | Selector de mes, enlaces a P2 y panel de evidencia. |
| Alcance por punto | Los KPI contractuales son agregados de todos los puntos. Un usuario sin alcance total recibe `404` en `GET /kpis` y en la exportación. | `05_roles_permisos.md` §3.3: un agregado usa solo los puntos del alcance. Los archivos mensuales no permiten recalcular por punto. |
| `POST /api/ola1/kpis/export` | Endpoint nuevo (`ola1:read`). Devuelve JSON con datos, fórmulas y conteos de registros. Escribe auditoría. | "Exportar datos y evidencia" (P7-1, DAT-12). |

### 7.4 P8 · Reportes

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `ReportsResponse` | Campos nuevos: `countsByType`, `fullAccess`, `kpi.onTime` y `kpi.committed`. | Contadores de las pestañas y texto del KPI. |
| Alcance por punto | Un reporte cubre todos los puntos. Un usuario sin alcance total ve la lista sin `summary`. El detalle y la descarga responden `404`. | Los totales de un reporte incluyen puntos fuera de su alcance. |
| `GET /api/ola1/reports/:id/download?format=` | Endpoint nuevo (`ola1-reports:read`). Escribe auditoría. En modo mock: `pdf` es un PDF de una página y `xlsx` se entrega como CSV. | P8-2. Sin librería de PDF ni de hojas de cálculo. |
| `POST /api/ola1/reports/generate` | Body `{ type }`. Responde `202` con `{ jobId, reportId }`. El reporte aparece como "En generación" y termina en unos segundos. No cuenta en KPI-05. `409` si el tipo está por definir. | P8-4 "Generar ahora". |
| `PUT /api/ola1/report-schedules` | Body con `type`, `time`, `language`, `recipients`, `publishToSharePoint` y `active`. `recipients` es una lista cerrada de perfiles. | Un texto libre podría llevar el nombre de una persona (PR-1). |
| `ReportDetail` | No extiende `Envelope`: `generatedAt` es la hora del reporte y puede ser `null`. | El fixture ya usa `generatedAt` así. |

### 7.5 P9 · Configuración

| Tema | Cambio | Motivo |
| --- | --- | --- |
| `GET /api/ola1/zones` | `pointId` es obligatorio. Devuelve `items` (el borrador, o la versión publicada), `published`, `publishedVersion`, `delivery`, `draft` (versión y lista de cambios) y `pointOnline`. | El editor compara el borrador con la versión publicada. |
| Endpoints nuevos de zonas | `POST /zones` (crea una zona en el borrador), `DELETE /zones/:id`, `POST /zones/discard` y `POST /zones/restore`. Todos con `ola1-config:write` y auditoría. | Dibujar, eliminar, descartar el borrador y volver a una versión (P9-2, P9-4). |
| `POST /zones/publish` | `409` si no hay cambios. La versión queda `pending_delivery` si el punto no tiene enlace. | Estados de P9. |
| `ZoneVersion` | Campos nuevos: `status` admite `delivered` y `pending_delivery`, y `restorable`. | "Guardado", "publicado" y "entregado" son estados distintos. |
| Editor de polígonos | Dibuja sobre el plano del punto en metros, no sobre la imagen de la cámara. | El paso de metros a la imagen necesita la calibración de cada cámara, que no existe todavía. |
| `PUT /api/ola1/event-rules` | Body `{ id, severity, minConfidence, active, distanceM? }`. `minConfidence` de 0,50 a 0,99. | Edición de P9-5. |
| `POST /api/ola1/event-rules` | Endpoint nuevo. Crea un tipo de evento en borrador, inactivo. | "Agregar tipo de evento" (P9-5). |
| `PUT /api/ola1/users/:sub/scope` | Endpoint nuevo (`ola1-users:admin`). Body `{ pointScope: 'all' \| string[] }`. | El alcance por punto se asigna en P9. |
| `GET /api/ola1/audit` | Endpoint nuevo (`ola1-audit:read`). Filtros `action`, `user` y `result`. Une el registro de los fixtures con las acciones de la sesión. | Pestaña Auditoría. |
| `AuditEntry` | La respuesta no tiene `ip`. | La dirección IP no es necesaria en la pantalla. Es un dato personal. |
| `POST /api/ola1/audit/export` | Endpoint nuevo. CSV con los mismos filtros y las mismas columnas. Escribe auditoría. | La exportación debe coincidir con la tabla. |
| `GET /api/ola1/models` | Campo nuevo `byPoint` (versión activa por punto). | Pestaña Modelos. |

### 7.6 Reloj del modo mock

Las acciones del usuario (auditoría, versiones de zonas, reportes a pedido) usan la hora simulada: el "ahora" de `dataset/meta.json` más el tiempo desde que el servidor cargó los datos. Así quedan después de los registros de los fixtures.

### 7.7 Datos y ajustes globales

Estos recursos cubren todos los puntos. Además del permiso, exigen alcance total (`pointScope: 'all'`). Un usuario con alcance parcial recibe `403` en las escrituras y en la auditoría, y `404` en los KPI y en el contenido de los reportes.

- Escrituras: `PUT` y `POST /event-rules`, `PUT /report-schedules`, `POST /reports/generate`, `PUT /users/:sub/scope`.
- Lecturas: `GET /users`, `GET /audit`, `POST /audit/export`, `GET /kpis`, `GET /reports/:id` y su descarga.

Otras reglas de la revisión de seguridad del 11-nov-2026:

- `GET /zones` y `GET /zones/versions` entregan el borrador solo a un usuario con `ola1-config:write`.
- Un cambio de alcance cierra los streams SSE abiertos de ese usuario. El navegador reconecta con el alcance nuevo.
- Límites en memoria: 50 reportes a pedido, 40 zonas por punto y 100 versiones por punto. Sobre el límite, el servidor responde `409`.
- Ver un reporte y abrir la auditoría escriben una entrada de auditoría. Una descarga denegada por alcance también.
- Antes de conectar datos reales, cada respuesta debe copiar campo por campo. Hoy varias vistas copian el objeto del fixture completo.

## 8. Modo `sim`: datos en vivo del borde simulado (Fase 4 del simulador, 12-nov-2026)

Estado: implementado en `apps/web/layers/ola1/server/edge/`. La decisión del protocolo I2 está en el ADR 0018.

### 8.1 Modos de datos

| Modo | Variables | Datos |
| --- | --- | --- |
| `mock` | `NUXT_OLA1_MOCK=true` | `fixtures/ola1` en memoria. "Ahora" fijo en `2027-02-11T17:36:00Z`. |
| `sim` | `NUXT_OLA1_MOCK=true` y `NUXT_OLA1_EDGE_ENABLED=true` | El mismo dataset, más los datos en vivo de los puntos que informa un borde (hoy `P-01`). |

- El modo `sim` está apagado por defecto. Sin `NUXT_OLA1_EDGE_ENABLED=true`, el modo `mock` no cambia.
- El modo `sim` nunca funciona en producción. El servidor no inicia con `NUXT_OLA1_EDGE_ENABLED=true` y `NODE_ENV=production`. Ninguna variable cambia esta regla. El build de producción fija `NODE_ENV=production`. El modo `mock` sigue prohibido en producción (§5).
- Si falta una variable, la ingesta no inicia. El log indica el nombre de la variable, nunca su valor.
- Los datos en vivo quedan en memoria, como el estado del modo mock (ADR 0013). Se pierden al reiniciar.
- Toda respuesta mantiene `simulated: true`. La marca "Datos simulados" sigue visible.

| Variable | Contenido |
| --- | --- |
| `NUXT_OLA1_EDGE_MQTT_URL` | URL fija del broker, `mqtts://host:puerto`. Sin usuario ni contraseña en la URL. |
| `NUXT_OLA1_EDGE_CA_FILE`, `NUXT_OLA1_EDGE_CERT_FILE`, `NUXT_OLA1_EDGE_KEY_FILE` | CA y certificado de cliente de la identidad `cloud` (mTLS, TLS 1.3). |
| `NUXT_OLA1_EDGE_CMD_SIGNING_KEY_FILE` | Llave Ed25519 que firma cada comando al borde. Sin ella, los comandos responden `503`. |
| `NUXT_OLA1_EDGE_RELAY_WHEP_URL` | URL fija del relé de medios, `http://host:puerto`, sin ruta ni credencial (ADR 0019). |
| `NUXT_OLA1_EDGE_RELAY_HOOK_SECRET` | Credencial del relé para `POST /api/edge/v1/relay/auth`. Mínimo 32 caracteres. Es un secreto. |
| `NUXT_OLA1_EDGE_LIVE_SESSION_SECONDS` | Duración de una sesión en vivo, de 20 s a 300 s. Por defecto 300 s. Solo una configuración de prueba la acorta. |
| `NUXT_OLA1_EDGE_SNAPSHOT_SECONDS` | Período del snapshot por cámara. Por defecto 30 s. `0` lo apaga. |
| `NUXT_OLA1_EDGE_EVIDENCE_DIR` | Carpeta de la evidencia subida por el borde. |
| `NUXT_OLA1_EDGE_EVIDENCE_QUOTA_BYTES` | Cuota total de la carpeta de evidencia (evidencia y snapshots). Por defecto 10 000 000 000 bytes (10 GB). |
| `NUXT_OLA1_EDGE_UPLOAD_TOKEN` | Token del endpoint de subida. Mínimo 32 caracteres. Es un secreto. |
| `NUXT_OLA1_EDGE_HEARTBEAT_SECONDS` | Período de presencia. Por defecto 30 s. |

### 8.2 Ingesta

1. El plugin `ola1-edge.ts` se conecta al broker con MQTT 5 y mTLS. Se suscribe a los filtros de la nube del contrato.
2. Cada mensaje pasa por `parseTopic`, `parseEvent` (tamaño máximo 64 KiB y esquema estricto del tema) y la comparación de `source` con el punto del tema.
3. Un par `source` + `id` repetido se descarta. Un hueco o un desorden de `seq` se cuenta y se registra (DAT-08). El mensaje se aplica igual.
4. Un mensaje inválido se cuenta y se registra sin su contenido.
5. Los logs de mensajes inválidos, huecos y desórdenes de `seq` y mensajes descartados son agregados: 1 línea por minuto como máximo para cada acción y origen. La línea tiene la cantidad y los motivos del intervalo. Los contadores cuentan cada mensaje.
6. La cola de mensajes pendientes tiene 2 límites: 5000 mensajes y 16 MiB. Un mensaje sobre un límite se descarta y se registra.
7. Si se pierde la conexión, el cliente reconecta con espera exponencial: 1 s a 30 s.

| Mensaje | Efecto |
| --- | --- |
| `finding` abierto | Hallazgo nuevo del punto: P1, P2, detalle, trazabilidad y SSE `finding.created`. Código `H-…` que sigue la numeración del dataset. Revisión `pending`. |
| `finding` cerrado | Paso `closed` en la trazabilidad y SSE `finding.updated`. |
| `evidence` | Registra los archivos esperados (SHA-256 y tamaño). Un manifiesto que llega antes del hallazgo espera al hallazgo. |
| `state` en línea | Punto `operating`, o `attention` si una cámara está caída. Actualiza las cámaras, las versiones y la cola local. |
| Will o 2 períodos sin mensajes | Punto `offline` con motivo. SSE `point.status`. |
| `health` | Cámara en línea o fuera de línea, punto `attention` e incidente automático. El estado `ok` resuelve el incidente. |
| `tel` | Muestra en `GET /points/:id/telemetry` (una por minuto) y bloque de enlace, energía y borde de P4 y P5. |

Reglas del hallazgo en vivo:

- Latencia (KPI-15, TBD-10) = hora de recepción en la nube − `capturedAt` del borde. `publishedOnTime` es `true` hasta 120 s.
- Si `capturedAt` está más de 30 s en el futuro, el hallazgo queda marcado con desfase de reloj (`clockSkewSeconds` en el paso `published`). No tiene latencia. La captura toma la hora de recepción.
- `queuedLocally` es `true` si el borde envió el hallazgo más de 10 s después de la captura.
- Zona: la zona del mensaje si el dataset la conoce. Si es `null` o desconocida, la zona por defecto del punto: la primera zona que lista la cámara, o la primera zona del punto.
- `anonymized: true` y `anonymizedAt: 'edge'` vienen del borde. El contrato no tiene campos de personas.
- Un ID de hallazgo de los fixtures nunca se reemplaza.

### 8.3 Base de tiempo

Los fixtures tienen un "ahora" propio. Los mensajes del borde tienen horas reales. Decisión:

1. En modo `sim`, el "ahora" del dataset avanza en tiempo real desde el "ahora" de los fixtures, como `mockNow()`.
2. La ingesta convierte cada hora real a la base del dataset: hora del dataset = hora real − (inicio del servidor − "ahora" de los fixtures).
3. Las diferencias no cambian: la latencia, la cola y la presencia usan las horas reales.
4. Un hallazgo en vivo queda después de los fixtures. Aparece primero en P2 y dentro de "Turno actual" y "Hoy".
5. Los KPI de los fixtures no cambian. Al inicio del servidor, P1 muestra el mismo turno que el modo `mock`.
6. `dataAsOf` pasa a la hora del último mensaje del borde. Sin mensajes por 30 min, aparece el aviso de dato desactualizado.

PRECAUCIÓN: la interfaz muestra las horas en la base del dataset (febrero de 2027), no la hora del reloj de pared. La consola del simulador muestra la hora real.

### 8.4 Subida de evidencia · `PUT /api/edge/v1/evidence/:findingId/:kind`

Endpoint de máquina. Lo llama el borde, no un navegador. `kind` es `thumbnail` o `clip`.

| Cabecera | Valor |
| --- | --- |
| `Authorization` | `Bearer <NUXT_OLA1_EDGE_UPLOAD_TOKEN>`. Comparación en tiempo constante. |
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
| `404` | Modo `sim` apagado, hallazgo desconocido, otro punto o sin manifiesto de ese tipo. El borde reintenta. |
| `411` | Sin `Content-Length`. |
| `413` | Cuerpo más grande que el manifiesto. |
| `415` | Tipo de contenido que no corresponde a `kind`. |
| `422` | Suma o tamaño distinto del manifiesto. Escribe un evento de seguridad `edge_evidence_rejected`. |
| `507` | La carpeta de evidencia pasa la cuota. La aplicación no lee el cuerpo. Escribe `edge_storage_quota_exceeded`. El borde reintenta. |

- El servidor escribe el cuerpo en un archivo temporal de `NUXT_OLA1_EDGE_EVIDENCE_DIR`, corta al pasar el tamaño del manifiesto, verifica la suma y renombra. El nombre del archivo es el UUID del hallazgo más el tipo. La petición no elige rutas.
- El middleware de sesión y el de origen saltan solo `PUT` en esta ruta exacta (`server/utils/machine-routes.ts`), y solo con el modo `sim` activo. Con el modo apagado, la ruta exige sesión como toda ruta de `/api`. Toda otra ruta y método siguen con sesión y verificación de origen.
- La excepción compara el destino crudo de la petición, byte por byte, sin la consulta. Un `\`, un `%`, un `..`, una barra doble, una mayúscula o una barra final no reciben la excepción. Los tests envían la línea de la petición por un socket real.
- Al iniciar el modo `sim`, la aplicación borra los archivos temporales `.part` de subidas interrumpidas y los archivos de hallazgos que ya no están en memoria. Los datos en vivo se pierden al reiniciar (ADR 0013).
- El limitador de tasa aplica un cupo propio a los endpoints de máquina: 240 peticiones por minuto e IP (antes 120 solo para la evidencia; ADR 0019).
- `GET /findings/:id/evidence/*` entrega la miniatura o el clip subidos, con el mismo permiso, alcance por punto y auditoría. Antes de la subida entrega la imagen de reemplazo. El clip responde `404` y `clipUrl` es `null` hasta que el clip está verificado.
- `PointRow.liveSource` (`'simulated_edge'`) es un campo nuevo. P5 muestra "Reporta desde el borde simulado".

### 8.5 Video en vivo, PTZ, snapshots y zonas (Fase 6, 12-nov-2026)

Decisión y flujo completo: ADR 0019. Aplica a los puntos que informan desde el borde (hoy `P-01`). Los otros puntos siguen en modo `mock`.

Sesión en vivo:

- `POST /cameras/:id/live-session` responde `{ sessionId, streamUrl, expiresAt, transport: 'webrtc' }`. `streamUrl` es `/api/ola1/cameras/:id/live/whep?session=…`.
- La aplicación responde después de que el borde inició el publicador. Envía `live.start` firmado con el usuario (`sub` y nombre).
- `DELETE /cameras/:id/live-session` cierra el lector en el relé y envía `live.stop` firmado.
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
| `POST /api/ola1/cameras/:id/live/whep` | 32 768 bytes |
| Toda otra ruta | 1 000 000 bytes |

- Supuesto: el servidor habla HTTP/1.1 detrás de un proxy inverso. Si el cliente usa HTTP/2 sin `Content-Length`, el proxy debe guardar el cuerpo y enviar `Content-Length` (nginx lo hace por defecto). Si no lo hace, la petición recibe `411`.
- El navegador envía `Content-Length` en `fetch` con cuerpo, y `Content-Length: 0` en un `POST` sin cuerpo. El callback OIDC y el SSE son `GET`. El borde y el relé envían `Content-Length`.
- Las rutas de máquina y el WHEP apagan el `xssValidator` de nuxt-security, que lee el cuerpo completo. Sus handlers leen el cuerpo con un contador de bytes y lo validan con su esquema.
- Un evento `request_body_rejected` registra cada rechazo, con el motivo.

