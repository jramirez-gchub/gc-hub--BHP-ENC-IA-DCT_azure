/**
 * Staging of the episode of a historical finding (Fase 10.3). Pure and deterministic: the same recipe, the same
 * faena and the same frame size always give the same staged scenario, camera pose and frame.
 *
 * The episode is the scenario of the point of the recipe, copied in memory and edited: the subject (a person of the
 * scenario) stands at `recipe.location` and walks slowly inside the condition of the finding for the whole clip.
 * Everyone else stays compliant. The camera of the recipe renders it. When the subject is not clearly visible,
 * deterministic corrections apply in a fixed order (see `stageEpisode`).
 * PRIVACY: the actor ids exist only inside this process. A person is a set of featureless boxes.
 */
import { evaluateRules } from '../detector/rules.ts'
import type { Condition } from '../detector/rules.ts'
import { EVENT_TYPE_MAP } from '../edge/mapping.ts'
import type { Faena } from '../faena/load.ts'
import { offsetAt } from '../faena/time.ts'
import type { FindingRecipe } from '../history/types.ts'
import { annotate } from '../render/annotate.ts'
import type { Annotation } from '../render/annotate.ts'
import { projectWithPose } from '../render/camera.ts'
import type { CameraPose } from '../render/camera.ts'
import { PERSON_HEIGHT_M } from '../render/people.ts'
import { renderPose } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import type { RenderTarget } from '../render/target.ts'
import type { FindingType } from '../runtime/context.ts'
import type { CameraConfig, LookName, Point2, Scenario, ZoneConfig } from '../scenario/schema.ts'
import { createRng, deriveSeed } from '../world/rng.ts'
import type { Rng } from '../world/rng.ts'
import { groundHeight } from '../world/terrain.ts'
import { TICK_HZ } from '../world/types.ts'
import { World } from '../world/world.ts'
import { pointInPolygon, zoneFromConfig } from '../world/zones.ts'
import type { Zone } from '../world/zones.ts'

export const CLIP_SECONDS = 6
export const CLIP_FRAMES = CLIP_SECONDS * TICK_HZ
/** The thumbnail is the frame at this second of the episode (the subject already is in the condition). */
export const THUMBNAIL_SEC = 2
export const DEFAULT_WIDTH = 1280
export const DEFAULT_HEIGHT = 720
/** Walking speed of the people in the condition, m/s. */
const WALK_SPEED = 0.6
const SEGMENT_M = 4
const MIN_PRELUDE_SEC = 5
const PRELUDE_SPREAD_SEC = 36
const MAX_CANDIDATES = 10
/** A vehicle closer than this to a person of the episode would run over it. */
const COLLISION_M = 2.6
const PERSON_COLLISION_M = 1.3
/** Reference size of the visibility thresholds (1280 x 720). */
const MIN_VISIBLE_PX = 900
const MIN_BOX_HEIGHT_PX = 36
/** The staging looks for more than the minimum: a person this big is clearly recognisable. */
const CLEAR_VISIBLE_PX = 2200
const CLEAR_BOX_HEIGHT_PX = 90
const CLEAR_FILL = 0.5

/** Visibility corrections, in order of use. */
export type Correction = 'none' | 'aim' | 'closer' | 'other_camera' | 'ptz_zoom' | 'relocate' | 'unresolved'

export class EpisodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EpisodeError'
  }
}

export interface EpisodeSize {
  readonly width: number
  readonly height: number
}

export interface Staged {
  /** The scenario of the episode (a validated scenario, edited in memory). */
  readonly scenario: Scenario
  readonly worldSeed: number
  /** World seconds that pass before the clip starts (background actors get varied positions). */
  readonly startSec: number
  readonly pose: CameraPose
  readonly label: string
  readonly cameraId: string
  readonly subjectId: number
  readonly groupIds: readonly number[]
  readonly vehicleId: number | null
  readonly correction: Correction
  readonly size: EpisodeSize
  readonly simType: FindingType
}

export interface Box { kind: 'person' | 'vehicle', bbox: [number, number, number, number] }

export interface FrameTruth {
  readonly subject: { bbox: [number, number, number, number], visiblePx: number }
  readonly boxes: Box[]
}

// ---- debug counters ----------------------------------------------------------------------------

export interface StageStats {
  total: number
  none: number
  aim: number
  closer: number
  other_camera: number
  ptz_zoom: number
  relocate: number
  /** Staged episodes that kept the best attempt because none was clearly visible. */
  unresolved: number
  /** Staged episodes whose native pose already met the minimum thresholds (900 px, 36 px). */
  nativeMeetsMinimum: number
}

const stats: StageStats = { total: 0, none: 0, aim: 0, closer: 0, other_camera: 0, ptz_zoom: 0, relocate: 0, unresolved: 0, nativeMeetsMinimum: 0 }

/** Counts of the corrections used since the last reset: (a) aim, (b) closer, (c) other camera, (d) PTZ zoom. */
export function getStageStats(): Readonly<StageStats> {
  return { ...stats }
}

export function resetStageStats(): void {
  stats.total = 0
  stats.none = 0
  stats.aim = 0
  stats.closer = 0
  stats.other_camera = 0
  stats.ptz_zoom = 0
  stats.relocate = 0
  stats.unresolved = 0
  stats.nativeMeetsMinimum = 0
}

// ---- helpers -----------------------------------------------------------------------------------

const INVERSE_TYPES: Readonly<Record<string, FindingType>> = Object.fromEntries(
  Object.entries(EVENT_TYPE_MAP).map(([simType, contractType]) => [contractType, simType as FindingType]),
)

const LOOK_OF_CONDITION: Readonly<Record<FindingRecipe['condition'], LookName>> = {
  normal: 'day', backlight: 'dusk', night: 'night', dust: 'dust',
}

type PersonConfig = Scenario['persons'][number]
type VehicleConfig = Scenario['vehicles'][number]

const D2R = Math.PI / 180
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
const dist2 = (a: Point2, b: Point2): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const stream = (seed: number, n: number): Rng => createRng(deriveSeed(seed, 1000 + n))

function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const a = out[i] as T
    out[i] = out[j] as T
    out[j] = a
  }
  return out
}

/** ISO 8601 with the local offset of the site, whole seconds, for the OSD clock of the episode. */
function localIso(epochMs: number): string {
  const offsetMin = offsetAt(epochMs)
  const d = new Date(epochMs + offsetMin * 60_000)
  const abs = Math.abs(offsetMin)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.toISOString().slice(0, 19)}${offsetMin < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

/** A panoramic camera is fixed: it never aims or zooms, so only the PTZ cameras do. */
function isFixed(camera: CameraConfig): boolean {
  return camera.role === 'panoramic'
}

/** Size (m) a prop keeps free around it. */
const PROP_RADIUS: Readonly<Record<string, number>> = {
  cone: 0.7, container: 3.6, light_tower: 1.4, sign: 0.8, speed_sign: 0.8, delineator: 0.6, barrier: 1.5, wheel_chock: 0.7,
  toilet: 1.5, generator: 2, boulder: 2.2,
}

// ---- context -----------------------------------------------------------------------------------

interface Ctx {
  readonly recipe: FindingRecipe
  readonly base: Scenario
  readonly simType: FindingType
  readonly zoneConfig: ZoneConfig | null
  readonly zone: Zone | null
  readonly startSec: number
  readonly startTime: string
  readonly look: LookName
  readonly personOrder: readonly number[]
  readonly spiralRot: number
  readonly segAngle: number
  readonly vehicleOrder: readonly number[]
  readonly vehicleDirs: readonly number[]
  readonly lateralSign: number
  readonly dustVisibility: number
  readonly stationary: readonly { x: number, y: number, r: number }[]
  readonly size: EpisodeSize
  readonly zones: readonly Zone[]
}

const VEHICLE_RADIUS: Readonly<Record<string, number>> = {
  excavator: 6, haul_truck: 7, articulated_truck: 6.5, wheel_loader: 5, dozer: 4.5, grader: 5, water_truck: 5.5, roller: 3.5,
  pickup: 3.5, bus: 5, fuel_truck: 5,
}

function buildCtx(recipe: FindingRecipe, faena: Faena, size: EpisodeSize): Ctx {
  const point = faena.points.find(p => p.config.pointId === recipe.pointId)
  const base = point?.scenario ?? null
  if (point === undefined || base === null || point.config.scenario !== recipe.scenario) {
    throw new EpisodeError('the recipe does not match an operating point of the faena')
  }
  const simType = INVERSE_TYPES[recipe.eventTypeId]
  if (simType === undefined) throw new EpisodeError('unknown event type in the recipe')
  const zoneConfig = base.zones.find(z => z.contractId === recipe.zoneId) ?? null
  const seed = recipe.seed
  const startSec = MIN_PRELUDE_SEC + Math.floor(stream(seed, 1)() * PRELUDE_SPREAD_SEC)
  const capturedMs = Date.parse(recipe.capturedAt)
  if (!Number.isFinite(capturedMs)) throw new EpisodeError('invalid capture time in the recipe')
  const startTime = localIso(capturedMs - (startSec + THUMBNAIL_SEC) * 1000)
  const workers = base.persons.map((p, i) => ({ p, i })).filter(x => x.p.role === 'worker').map(x => x.i)
  const personOrder = shuffled(workers.length > 0 ? workers : base.persons.map((_, i) => i), stream(seed, 2))
  const cycled = new Set<number>(base.loading.flatMap(c => [c.excavator, ...c.trucks]))
  const movable = base.vehicles.map((v, i) => ({ v, i })).filter(x => x.v.kind !== 'excavator' && !cycled.has(x.v.id)).map(x => x.i)
  const rngDirs = stream(seed, 5)
  const dir0 = rngDirs() * 360
  const stationary = base.vehicles
    .filter(v => v.speed <= 0 || v.route.points.length < 2 || v.kind === 'excavator')
    .map(v => ({ x: v.route.points[0]?.[0] ?? 0, y: v.route.points[0]?.[1] ?? 0, r: VEHICLE_RADIUS[v.kind] ?? 5 }))
  return {
    recipe, base, simType, zoneConfig, zone: zoneConfig === null ? null : zoneFromConfig(zoneConfig), startSec, startTime,
    look: LOOK_OF_CONDITION[recipe.condition],
    personOrder,
    spiralRot: stream(seed, 3)() * 2 * Math.PI,
    segAngle: stream(seed, 4)() * Math.PI,
    vehicleOrder: shuffled(movable, stream(seed, 6)),
    vehicleDirs: Array.from({ length: 12 }, (_, k) => dir0 + k * 30),
    lateralSign: stream(seed, 7)() < 0.5 ? -1 : 1,
    dustVisibility: 150 + stream(seed, 8)() * 110,
    stationary,
    size,
    zones: base.zones.map(zoneFromConfig),
  }
}

// ---- placement ---------------------------------------------------------------------------------

/** True when (x, y) keeps the finding true and is a plausible place for a person to stand. */
function placeOk(ctx: Ctx, x: number, y: number): boolean {
  if (ctx.zone !== null && !pointInPolygon(ctx.zone.polygon, x, y)) return false
  const inNoPhone = ctx.zones.some(z => z.kind === 'no_phone' && pointInPolygon(z.polygon, x, y))
  if (ctx.simType === 'uso_celular' && inNoPhone) return false
  if (ctx.simType === 'uso_celular_zona_prohibida' && !inNoPhone) return false
  const e = ctx.base.terrain.extent
  if (x < e.minX + 2 || x > e.maxX - 2 || y < e.minY + 2 || y > e.maxY - 2) return false
  for (const prop of ctx.base.props) {
    if (Math.hypot(prop.x - x, prop.y - y) < (PROP_RADIUS[prop.kind] ?? 1) + 0.4) return false
  }
  for (const s of ctx.stationary) {
    if (Math.hypot(s.x - x, s.y - y) < s.r) return false
  }
  // Flat ground: not on the top of a berm, a pile or the edge of a bench.
  const h0 = groundHeight(ctx.base.terrain, x, y)
  for (let k = 0; k < 8; k++) {
    const a = k * Math.PI / 4
    if (Math.abs(groundHeight(ctx.base.terrain, x + 3.5 * Math.sin(a), y + 3.5 * Math.cos(a)) - h0) > 0.6) return false
  }
  return true
}

/** The location first, then rings around it. Only places that are ok. */
function candidates(ctx: Ctx, location: Point2, relocate: boolean): Point2[] {
  const out: Point2[] = []
  if (placeOk(ctx, location[0], location[1])) out.push(location)
  if (!relocate) return out
  for (const radius of [2, 4, 6, 9, 13]) {
    const n = Math.round(radius * 1.6) + 4
    for (let k = 0; k < n; k++) {
      const a = ctx.spiralRot + (k / n) * 2 * Math.PI
      const x = location[0] + radius * Math.sin(a)
      const y = location[1] + radius * Math.cos(a)
      if (placeOk(ctx, x, y)) out.push([x, y])
    }
  }
  if (out.length === 0) out.push(location)
  return out
}

/** A walking segment centered at `center` with both ends ok. Shrinks to a standing point. */
function segmentAt(ctx: Ctx, center: Point2): Point2[] {
  for (let length = SEGMENT_M; length >= 1; length -= 1) {
    const dx = Math.sin(ctx.segAngle) * length / 2, dy = Math.cos(ctx.segAngle) * length / 2
    const a: Point2 = [center[0] - dx, center[1] - dy]
    const b: Point2 = [center[0] + dx, center[1] + dy]
    if (placeOk(ctx, a[0], a[1]) && placeOk(ctx, b[0], b[1])) return [a, b]
  }
  return [center]
}

interface Member { pos: Point2, route: Point2[] }

/** Where each person of the group stands. The first is the subject. */
function groupMembers(ctx: Ctx, location: Point2): Member[] {
  const members: Member[] = [{ pos: location, route: segmentAt(ctx, location) }]
  const n = ctx.recipe.groupSize
  for (let k = 1; k < n; k++) {
    let chosen: Point2 | null = null
    for (const radius of [1.8, 2.4, 3.2, 1.2, 4.2]) {
      for (let t = 0; t < 8 && chosen === null; t++) {
        const a = ctx.spiralRot + ((k - 1 + t * 0.37) / Math.max(1, n - 1)) * 2 * Math.PI + t * 0.9
        const p: Point2 = [location[0] + radius * Math.sin(a), location[1] + radius * Math.cos(a)]
        if (placeOk(ctx, p[0], p[1]) && members.every(m => dist2(m.pos, p) > 1.1)) chosen = p
      }
      if (chosen !== null) break
    }
    const pos = chosen ?? [location[0] + 1.4 * k, location[1] + 1.1 * k]
    members.push({ pos, route: segmentAt(ctx, pos) })
  }
  return members
}

// ---- scenario construction ---------------------------------------------------------------------

interface VehiclePlan { index: number, dir: number, speed: number, lateral: number }

interface Draft {
  scenario: Scenario
  subjectId: number
  groupIds: number[]
  vehicleId: number | null
  /** 0 = the finding is true during the whole clip and nothing else is wrong. */
  score: number
}

function memberConfig(ctx: Ctx, base: PersonConfig, id: number, member: Member): PersonConfig {
  const t = ctx.simType
  const config: PersonConfig = {
    ...structuredClone(base),
    id,
    role: 'worker',
    route: { points: member.route.map(([x, y]): Point2 => [x, y]), loop: true, pauseSec: 0 },
    speed: member.route.length > 1 ? WALK_SPEED : 0,
    helmet: t !== 'sin_casco',
    vest: t !== 'sin_chaleco',
    phone: t === 'uso_celular' || t === 'uso_celular_zona_prohibida',
  }
  delete config.heading
  return config
}

function applyVehicle(ctx: Ctx, vehicles: VehicleConfig[], plan: VehiclePlan, at: Point2): VehicleConfig | null {
  const source = vehicles[plan.index]
  if (source === undefined) return null
  const heading = plan.dir * D2R
  const dx = Math.sin(heading), dy = Math.cos(heading)
  // Closest approach at the middle of the clip, at `lateral` meters to the side of the subject.
  const pc: Point2 = [at[0] + -dy * plan.lateral, at[1] + dx * plan.lateral]
  const tMid = ctx.startSec + CLIP_SECONDS / 2
  const from: Point2 = [pc[0] - dx * plan.speed * tMid, pc[1] - dy * plan.speed * tMid]
  const to: Point2 = [pc[0] + dx * plan.speed * (CLIP_SECONDS + 30), pc[1] + dy * plan.speed * (CLIP_SECONDS + 30)]
  const edited: VehicleConfig = {
    ...structuredClone(source),
    route: { points: [from, to], loop: false, pauseSec: 0 },
    speed: plan.speed,
  }
  delete edited.heading
  vehicles[plan.index] = edited
  return edited
}

/** Flatness of the path of a vehicle: the largest height change along it (m). Lower is better. */
function pathRoughness(ctx: Ctx, at: Point2, dir: number, lateral: number): number {
  const h = dir * D2R
  const dx = Math.sin(h), dy = Math.cos(h)
  const px = at[0] + -dy * lateral, py = at[1] + dx * lateral
  let lo = Infinity, hi = -Infinity
  for (let s = -16; s <= 16; s += 4) {
    const z = groundHeight(ctx.base.terrain, px + dx * s, py + dy * s)
    lo = Math.min(lo, z)
    hi = Math.max(hi, z)
  }
  let penalty = hi - lo
  for (const prop of ctx.base.props) {
    for (let s = -16; s <= 16; s += 4) {
      if (Math.hypot(prop.x - (px + dx * s), prop.y - (py + dy * s)) < (PROP_RADIUS[prop.kind] ?? 1) + 2.5) { penalty += 3; break }
    }
  }
  return penalty
}

function vehiclePlans(ctx: Ctx, at: Point2): VehiclePlan[] {
  const plans: VehiclePlan[] = []
  const vehicles = ctx.base.vehicles
  for (const index of ctx.vehicleOrder.slice(0, 3)) {
    const kind = vehicles[index]?.kind ?? 'pickup'
    const big = kind === 'haul_truck' || kind === 'articulated_truck' || kind === 'water_truck' || kind === 'fuel_truck'
    const ranked = ctx.vehicleDirs
      .map(dir => ({ dir, rough: pathRoughness(ctx, at, dir, ctx.lateralSign * (big ? 7.5 : 5.5)) }))
      .sort((a, b) => a.rough - b.rough)
    for (const { dir } of ranked.slice(0, 2)) {
      plans.push({ index, dir, speed: big ? 2.2 : 2.8, lateral: ctx.lateralSign * (big ? 7.5 : 5.5) })
      plans.push({ index, dir, speed: 1.6, lateral: ctx.lateralSign * (big ? 6.5 : 4.5) })
    }
  }
  return plans
}

interface ProbeResult { score: number, offenders: Set<number> }

/** Runs the clip window in a world of its own and checks the rules frame by frame. */
function probe(ctx: Ctx, scenario: Scenario, memberIds: readonly number[], vehicleId: number | null): ProbeResult {
  const world = new World(scenario, ctx.recipe.seed)
  world.advanceTo(ctx.startSec)
  const targetType = ctx.simType
  const exclusionZone = ctx.zoneConfig?.kind === 'exclusion'
  const members = new Set(memberIds)
  const offenders = new Set<number>()
  let missing = 0, extra = 0, close = 0, vehicleNear = 0
  for (let frame = 0; frame < CLIP_FRAMES; frame++) {
    const conditions: Condition[] = evaluateRules(world)
    const mine = new Map<number, Set<FindingType>>()
    for (const c of conditions) {
      if (!members.has(c.personId)) {
        offenders.add(c.personId)
        continue
      }
      const set = mine.get(c.personId) ?? new Set<FindingType>()
      set.add(c.type)
      mine.set(c.personId, set)
    }
    const subjectTypes = mine.get(memberIds[0] ?? -1) ?? new Set<FindingType>()
    if (!subjectTypes.has(targetType)) missing++
    for (const t of subjectTypes) {
      if (t === targetType) continue
      if (t === 'ingreso_zona_restringida' && exclusionZone) continue
      extra++
      break
    }
    const persons = world.persons
    const subject = persons.find(p => p.id === memberIds[0])
    for (const p of persons) {
      if (members.has(p.id)) {
        for (const v of world.vehicles) {
          if (Math.hypot(v.x - p.x, v.y - p.y) < COLLISION_M + (v.kind === 'haul_truck' ? 2 : 0)) close++
        }
        continue
      }
      for (const id of members) {
        const m = persons.find(x => x.id === id)
        if (m !== undefined && Math.hypot(m.x - p.x, m.y - p.y) < PERSON_COLLISION_M) offenders.add(p.id)
      }
    }
    if (vehicleId !== null && subject !== undefined) {
      const v = world.vehicles.find(x => x.id === vehicleId)
      if (v !== undefined && !v.moved) vehicleNear++
    }
    world.step()
  }
  const score = 1000 * (missing / CLIP_FRAMES) + 10 * (extra / CLIP_FRAMES) + (close > 0 ? 100 : 0) + (vehicleNear > 0 ? 50 : 0)
  return { score, offenders }
}

/** Builds the episode scenario for a subject at `location` and validates it. */
function buildDraft(ctx: Ctx, location: Point2, relocate: boolean): Draft | null {
  const spots = candidates(ctx, location, relocate)
  let best: Draft | null = null
  let tried = 0
  for (const spot of spots) {
    if (tried >= MAX_CANDIDATES) break
    const members = groupMembers(ctx, spot)
    // Which persons play the group. Missing ones are copies of the first worker.
    const ids: number[] = []
    const persons: PersonConfig[] = ctx.base.persons.map(p => ({ ...structuredClone(p), helmet: true, vest: true, phone: false }))
    let nextId = Math.max(0, ...ctx.base.persons.map(p => p.id), ...ctx.base.vehicles.map(v => v.id)) + 1
    members.forEach((member, k) => {
      const baseIndex = ctx.personOrder[k]
      if (baseIndex !== undefined && ctx.base.persons[baseIndex] !== undefined) {
        const source = ctx.base.persons[baseIndex] as PersonConfig
        persons[baseIndex] = memberConfig(ctx, source, source.id, member)
        ids.push(source.id)
      } else {
        const template = ctx.base.persons[ctx.personOrder[0] ?? 0] ?? ctx.base.persons[0]
        if (template === undefined) throw new EpisodeError('the scenario has no person')
        persons.push(memberConfig(ctx, template, nextId, member))
        ids.push(nextId++)
      }
    })
    const needsVehicle = ctx.simType === 'interaccion_persona_vehiculo'
    const plans: (VehiclePlan | null)[] = needsVehicle ? vehiclePlans(ctx, spot) : [null]
    for (const plan of plans) {
      if (tried >= MAX_CANDIDATES) break
      tried++
      const scenario = structuredClone(ctx.base)
      scenario.timeline = []
      scenario.startTime = ctx.startTime
      scenario.look = ctx.look === 'dust' ? { name: 'dust', visibilityM: ctx.dustVisibility } : { name: ctx.look }
      scenario.persons = persons.map(p => structuredClone(p))
      let vehicleId: number | null = null
      if (plan !== null) vehicleId = applyVehicle(ctx, scenario.vehicles, plan, spot)?.id ?? null
      const { score, offenders } = probe(ctx, scenario, ids, vehicleId)
      const keep = new Set(ids)
      const removed = scenario.persons.filter(p => !keep.has(p.id) && offenders.has(p.id)).length
      scenario.persons = scenario.persons.filter(p => keep.has(p.id) || !offenders.has(p.id))
      const draft: Draft = { scenario, subjectId: ids[0] ?? -1, groupIds: ids.slice(1), vehicleId, score: score + (removed > 6 ? 5 : 0) }
      if (best === null || draft.score < best.score) best = draft
      if (draft.score < 1) return best
    }
  }
  return best
}

// ---- cameras and visibility --------------------------------------------------------------------

function poseOf(c: CameraConfig): CameraPose {
  return { x: c.x, y: c.y, height: c.height, pan: c.pan, tilt: c.tilt, hfov: c.hfov, projection: c.projection }
}

export function newWorld(staged: Pick<Staged, 'scenario' | 'worldSeed'>, atSec: number): World {
  const world = new World(staged.scenario, staged.worldSeed)
  world.advanceTo(atSec)
  return world
}

function sizeScale(size: EpisodeSize): number {
  return (size.width * size.height) / (DEFAULT_WIDTH * DEFAULT_HEIGHT)
}

interface Check {
  /** Clearly visible (the standard of the staging). */
  ok: boolean
  /** Meets the minimum thresholds of the plan: 900 visible px and a box of 36 px at 1280 x 720. */
  minimal: boolean
  visiblePx: number
  truth: FrameTruth | null
}

/** Renders the pose and judges the subject: visible pixels, box height, edges and occlusion. */
function check(world: World, pose: CameraPose, label: string, target: RenderTarget, subjectId: number, groupIds: readonly number[], vehicleId: number | null, size: EpisodeSize): Check {
  renderPose(world, pose, label, target)
  return measure(world, pose, target, subjectId, groupIds, vehicleId, size)
}

/** Judges the subject in a frame that is already rendered into `target`. Boxes come from its id buffer. */
function measure(world: World, pose: CameraPose, target: RenderTarget, subjectId: number, groupIds: readonly number[], vehicleId: number | null, size: EpisodeSize): Check {
  const annotations = annotate(target)
  const byId = new Map<number, Annotation>(annotations.map(a => [a.id, a]))
  const subject = byId.get(subjectId)
  const person = world.persons.find(p => p.id === subjectId)
  if (subject === undefined || person === undefined) return { ok: false, minimal: false, visiblePx: 0, truth: null }
  const boxes: Box[] = [{ kind: 'person', bbox: subject.bbox }]
  for (const id of groupIds) {
    const a = byId.get(id)
    if (a !== undefined) boxes.push({ kind: 'person', bbox: a.bbox })
  }
  if (vehicleId !== null) {
    const a = byId.get(vehicleId)
    if (a !== undefined) boxes.push({ kind: 'vehicle', bbox: a.bbox })
  }
  const truth: FrameTruth = { subject: { bbox: subject.bbox, visiblePx: subject.visiblePx }, boxes }
  const [x, y, w, h] = subject.bbox
  const strip = 13 * Math.max(1, Math.floor(size.height / 360))
  const margin = 2
  const ground = world.heightAt(person.x, person.y)
  const foot = projectWithPose(pose, size.width, size.height, person.x, person.y, ground)
  const head = projectWithPose(pose, size.width, size.height, person.x, person.y, ground + PERSON_HEIGHT_M)
  const expected = foot !== null && head !== null ? foot.sy - head.sy : 0
  const scale = sizeScale(size), lineScale = size.height / DEFAULT_HEIGHT
  const inside = x >= margin && y >= strip && x + w <= size.width - margin && y + h <= size.height - margin
  const whole = expected > 0 && h >= 0.6 * expected
  // Share of the silhouette that shows: a person behind a vehicle or a berm has a small share.
  const fill = expected > 0 ? subject.visiblePx / ((expected * expected * 0.5) / PERSON_HEIGHT_M) : 0
  const minimal = inside && whole && subject.visiblePx >= MIN_VISIBLE_PX * scale && h >= MIN_BOX_HEIGHT_PX * lineScale
  const ok = minimal && fill >= CLEAR_FILL && subject.visiblePx >= CLEAR_VISIBLE_PX * scale && h >= CLEAR_BOX_HEIGHT_PX * lineScale
  return { ok, minimal, visiblePx: subject.visiblePx, truth }
}

/**
 * Pose of a camera that aims at the subject (and the group, and the vehicle). The zoom makes the person about
 * `fraction` of the frame height, never wider than needed to hold the group.
 */
function aimPose(world: World, camera: CameraConfig, subjectId: number, groupIds: readonly number[], vehicleId: number | null, fraction: number, size: EpisodeSize): CameraPose {
  const people = [subjectId, ...groupIds].map(id => world.persons.find(p => p.id === id)).filter(p => p !== undefined)
  const first = people[0]
  if (first === undefined) return poseOf(camera)
  const points: [number, number, number][] = people.map(p => [p.x, p.y, world.heightAt(p.x, p.y) + PERSON_HEIGHT_M / 2])
  const vehicle = vehicleId === null ? undefined : world.vehicles.find(v => v.id === vehicleId)
  if (vehicle !== undefined) points.push([vehicle.x, vehicle.y, world.heightAt(vehicle.x, vehicle.y) + 1.6])
  const cx = points.reduce((a, p) => a + p[0], 0) / points.length
  const cy = points.reduce((a, p) => a + p[1], 0) / points.length
  const cz = points.reduce((a, p) => a + p[2], 0) / points.length
  const dx = cx - camera.x, dy = cy - camera.y
  const horizontal = Math.max(0.5, Math.hypot(dx, dy))
  const pan = clamp(Math.atan2(dx, dy) / D2R, camera.limits.panMin, camera.limits.panMax)
  const tilt = clamp(Math.atan2(camera.height - cz, horizontal) / D2R, camera.limits.tiltMin, camera.limits.tiltMax)
  const distance = Math.hypot(horizontal, camera.height - cz)
  const focalForPerson = (fraction * size.height * distance) / PERSON_HEIGHT_M
  let hfov = 2 * Math.atan(size.width / 2 / focalForPerson) / D2R
  // The group and the vehicle must fit with a margin.
  let spread = 0
  for (const p of points) {
    const a = Math.atan2(p[0] - camera.x, p[1] - camera.y) / D2R
    let d = Math.abs(a - Math.atan2(dx, dy) / D2R)
    if (d > 180) d = 360 - d
    spread = Math.max(spread, d)
  }
  hfov = Math.max(hfov, spread * 2 / 0.7)
  return { x: camera.x, y: camera.y, height: camera.height, pan, tilt, hfov: clamp(hfov, camera.limits.hfovMin, camera.limits.hfovMax), projection: camera.projection }
}

// ---- memo --------------------------------------------------------------------------------------

const MEMO_LIMIT = 16
const memo = new Map<string, Staged>()

function remember(key: string, staged: Staged): Staged {
  memo.set(key, staged)
  if (memo.size > MEMO_LIMIT) {
    const oldest = memo.keys().next()
    if (!oldest.done) memo.delete(oldest.value)
  }
  return staged
}

/**
 * A night episode needs light on the subject: a site lights its work areas with light towers. When no tower is near,
 * one stands to the side of the subject (never between the camera and the subject). It stays only if the subject
 * is still clearly visible with it.
 */
function addNightLight(ctx: Ctx, scenario: Scenario, a: { draft: { subjectId: number, groupIds: number[], vehicleId: number | null }, pose: CameraPose, camera: CameraConfig }, target: RenderTarget, thumbSec: number): void {
  const probeWorld = new World(scenario, ctx.recipe.seed)
  probeWorld.advanceTo(thumbSec)
  const subject = probeWorld.persons.find(p => p.id === a.draft.subjectId)
  if (subject === undefined) return
  if (scenario.props.some(p => p.kind === 'light_tower' && Math.hypot(p.x - subject.x, p.y - subject.y) < 16)) return
  const dx = subject.x - a.pose.x, dy = subject.y - a.pose.y
  const len = Math.max(1, Math.hypot(dx, dy))
  const ux = dx / len, uy = dy / len
  for (const side of [1, -1]) {
    const x = subject.x - uy * 7 * side + ux * 2
    const y = subject.y + ux * 7 * side + uy * 2
    const e = scenario.terrain.extent
    if (x < e.minX + 2 || x > e.maxX - 2 || y < e.minY + 2 || y > e.maxY - 2) continue
    if (scenario.props.some(p => Math.hypot(p.x - x, p.y - y) < (PROP_RADIUS[p.kind] ?? 1) + 1.5)) continue
    if (ctx.stationary.some(v => Math.hypot(v.x - x, v.y - y) < v.r)) continue
    const lit: Scenario = { ...scenario, props: [...scenario.props, { kind: 'light_tower', x, y, rotationDeg: 0 }] }
    const world = new World(lit, ctx.recipe.seed)
    world.advanceTo(thumbSec)
    if (check(world, a.pose, a.camera.label, target, a.draft.subjectId, a.draft.groupIds, a.draft.vehicleId, ctx.size).ok) {
      scenario.props = lit.props
      return
    }
  }
}

export interface StageDeps {
  readonly faena: Faena
  readonly width?: number
  readonly height?: number
}

/**
 * Stages the episode of a recipe. Order of the visibility corrections (each one is checked at the frame of the thumbnail):
 *   none  the camera of the recipe at its surveillance pose, the subject at the exact location;
 *   (a) aim   a PTZ camera aims and zooms at the subject (a panoramic camera is fixed and skips this step);
 *   (b) closer   the subject steps toward the camera inside the zone polygon;
 *   (c) other_camera   another camera that covers the zone;
 *   (d) ptz_zoom   the PTZ cameras of the point, the nearest to the subject first, closely zoomed.
 * The render never fails because of visibility: with nothing better, the attempt with the most visible pixels stays.
 */
export function stageEpisode(recipe: FindingRecipe, deps: StageDeps): Staged {
  const size: EpisodeSize = { width: deps.width ?? DEFAULT_WIDTH, height: deps.height ?? DEFAULT_HEIGHT }
  const key = `${JSON.stringify(recipe)}|${size.width}x${size.height}`
  const cached = memo.get(key)
  if (cached !== undefined) return cached
  const ctx = buildCtx(recipe, deps.faena, size)
  const camera0 = ctx.base.cameras.find(c => c.id === recipe.simCameraId)
  if (camera0 === undefined) throw new EpisodeError('the camera of the recipe is not in the scenario')
  const target = createRenderTarget(size.width, size.height)
  const location: Point2 = [recipe.location.x, recipe.location.y]
  // PTZ cameras by distance to the subject: the nearest one zooms in first.
  const ptzByDistance = ctx.base.cameras.filter(c => !isFixed(c)).sort((a, b) => dist2([a.x, a.y], location) - dist2([b.x, b.y], location))
  const zoomCamera = ptzByDistance[0]
  const draft0 = buildDraft(ctx, location, true)
  if (draft0 === null) throw new EpisodeError('the episode cannot be staged')
  stats.total++
  // A phone is a few pixels: its episodes zoom closer.
  const phone = ctx.simType === 'uso_celular' || ctx.simType === 'uso_celular_zona_prohibida'
  const fractions = phone ? [0.36, 0.44] : [0.26, 0.32]

  interface Attempt { draft: Draft, camera: CameraConfig, pose: CameraPose, correction: Correction, visiblePx: number, minimal: boolean }
  let best: Attempt | null = null
  const thumbSec = ctx.startSec + THUMBNAIL_SEC

  const finish = (a: Attempt, correction: Correction): Staged => {
    stats[correction]++
    const scenario = a.draft.scenario
    if (ctx.look === 'dust') {
      const world = newWorld({ scenario, worldSeed: recipe.seed }, thumbSec)
      const person = world.persons.find(p => p.id === a.draft.subjectId)
      const d = person === undefined ? 100 : Math.hypot(person.x - a.pose.x, person.y - a.pose.y)
      scenario.look = { name: 'dust', visibilityM: Math.min(500, Math.max(ctx.dustVisibility, 1.6 * d)) }
    }
    if (ctx.look === 'night') addNightLight(ctx, scenario, a, target, thumbSec)
    return remember(key, {
      scenario, worldSeed: recipe.seed, startSec: ctx.startSec, pose: a.pose, label: a.camera.label, cameraId: a.camera.id,
      subjectId: a.draft.subjectId, groupIds: a.draft.groupIds, vehicleId: a.draft.vehicleId, correction, size, simType: ctx.simType,
    })
  }

  /** Tries a pose in the world of a draft. Returns the staged result when the subject is clearly visible. */
  const attempt = (draft: Draft, world: World, camera: CameraConfig, pose: CameraPose, correction: Correction): Staged | null => {
    const result = check(world, pose, camera.label, target, draft.subjectId, draft.groupIds, draft.vehicleId, size)
    if (correction === 'none' && result.minimal) stats.nativeMeetsMinimum++
    const a: Attempt = { draft, camera, pose, correction, visiblePx: result.visiblePx, minimal: result.minimal }
    if (result.ok) return finish(a, correction)
    const b = best as Attempt | null
    if (b === null || (a.minimal && !b.minimal) || (a.minimal === b.minimal && a.visiblePx > b.visiblePx)) best = a
    return null
  }

  const world0 = newWorld({ scenario: draft0.scenario, worldSeed: recipe.seed }, thumbSec)
  const aimAt = (draft: Draft, world: World, camera: CameraConfig, fraction: number): CameraPose => aimPose(world, camera, draft.subjectId, draft.groupIds, draft.vehicleId, fraction, size)

  // none: the surveillance pose, the exact location.
  let done = attempt(draft0, world0, camera0, poseOf(camera0), 'none')
  if (done !== null) return done
  // A panoramic camera is fixed: its evidence continues with the PTZ camera nearest to the subject.
  const primary = isFixed(camera0) && zoomCamera !== undefined ? zoomCamera : camera0
  // (a) a PTZ camera aims and zooms at the subject.
  if (!isFixed(primary)) {
    for (const fraction of fractions) {
      done = attempt(draft0, world0, primary, aimAt(draft0, world0, primary, fraction), 'aim')
      if (done !== null) return done
    }
  }
  // (b) the subject steps toward the camera inside the zone polygon.
  const total = dist2(location, [primary.x, primary.y])
  const step = Math.max(3, total * 0.08)
  for (let k = 1; k <= 8; k++) {
    const s = (k * step) / Math.max(total, 1e-6)
    if (s >= 0.95 || total - k * step < 6) break
    const p: Point2 = [location[0] + (primary.x - location[0]) * s, location[1] + (primary.y - location[1]) * s]
    if (!placeOk(ctx, p[0], p[1])) continue
    const draft = buildDraft(ctx, p, false)
    if (draft === null || draft.score >= 100) continue
    const world = newWorld({ scenario: draft.scenario, worldSeed: recipe.seed }, thumbSec)
    done = attempt(draft, world, primary, poseOf(primary), 'closer')
    if (done !== null) return done
    if (isFixed(primary)) continue
    done = attempt(draft, world, primary, aimAt(draft, world, primary, fractions[0] ?? 0.26), 'closer')
    if (done !== null) return done
  }
  // (c) the other cameras of the zone.
  const others = (ctx.zoneConfig?.contract?.cameras ?? []).filter(id => id !== camera0.id && id !== primary.id)
  for (const id of others) {
    const camera = ctx.base.cameras.find(c => c.id === id)
    if (camera === undefined) continue
    done = attempt(draft0, world0, camera, poseOf(camera), 'other_camera')
    if (done !== null) return done
    if (isFixed(camera)) continue
    done = attempt(draft0, world0, camera, aimAt(draft0, world0, camera, fractions[0] ?? 0.26), 'other_camera')
    if (done !== null) return done
  }
  // (d) the PTZ camera of the point nearest to the subject, closely zoomed.
  for (const camera of ptzByDistance) {
    for (const fraction of [fractions[1] ?? 0.32, 0.42]) {
      done = attempt(draft0, world0, camera, aimAt(draft0, world0, camera, fraction), 'ptz_zoom')
      if (done !== null) return done
    }
  }
  // (e) another place of the same zone (something hides the subject at this one): the cameras of the zone aim at it.
  const tried: Point2[] = [draft0.scenario.persons.find(p => p.id === draft0.subjectId)?.route.points[0] ?? location]
  const cameras = [camera0, ...others.map(id => ctx.base.cameras.find(c => c.id === id)).filter(c => c !== undefined), ...(zoomCamera === undefined ? [] : [zoomCamera])]
  let spots = 0
  for (const spot of candidates(ctx, location, true)) {
    if (spots >= 6) break
    if (tried.some(t => dist2(t, spot) < 2.5)) continue
    tried.push(spot)
    const draft = buildDraft(ctx, spot, false)
    if (draft === null || draft.score >= 100) continue
    spots++
    const world = newWorld({ scenario: draft.scenario, worldSeed: recipe.seed }, thumbSec)
    for (const camera of cameras) {
      if (isFixed(camera)) continue
      done = attempt(draft, world, camera, aimAt(draft, world, camera, fractions[0] ?? 0.26), 'relocate')
      if (done !== null) return done
    }
  }
  const fallback = best as Attempt | null
  if (fallback === null) throw new EpisodeError('the episode cannot be staged')
  // Nothing passed the clear check: the best view stays, but it is reported as unresolved.
  return finish(fallback, 'unresolved')
}

/** Renders the frame of the thumbnail (second 2 of the episode) into `target`. Boxes come from the same frame. */
export function renderThumbnailFrame(staged: Staged, target: RenderTarget): FrameTruth {
  const world = newWorld(staged, staged.startSec + THUMBNAIL_SEC)
  const result = check(world, staged.pose, staged.label, target, staged.subjectId, staged.groupIds, staged.vehicleId, staged.size)
  return result.truth ?? { subject: { bbox: [0, 0, 0, 0], visiblePx: 0 }, boxes: [] }
}

/** Boxes of a frame of the staged episode already rendered into `target` (the world is at the time of that frame). */
export function truthOfFrame(world: World, staged: Staged, target: RenderTarget): FrameTruth {
  return measure(world, staged.pose, target, staged.subjectId, staged.groupIds, staged.vehicleId, staged.size).truth
    ?? { subject: { bbox: [0, 0, 0, 0], visiblePx: 0 }, boxes: [] }
}

/** Visibility thresholds of the subject at the thumbnail frame, for tests and tools. */
export function judgeSubject(staged: Staged, target: RenderTarget): boolean {
  const world = newWorld(staged, staged.startSec + THUMBNAIL_SEC)
  return check(world, staged.pose, staged.label, target, staged.subjectId, staged.groupIds, staged.vehicleId, staged.size).ok
}
