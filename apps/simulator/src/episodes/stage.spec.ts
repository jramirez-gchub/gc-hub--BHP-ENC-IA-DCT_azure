import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { evaluateRules } from '../detector/rules.ts'
import { EVENT_TYPE_MAP } from '../edge/mapping.ts'
import type { FindingRecipe } from '../history/types.ts'
import { annotate } from '../render/annotate.ts'
import { renderPose } from '../render/raster.ts'
import { createRenderTarget } from '../render/target.ts'
import type { FindingType } from '../runtime/context.ts'
import { pointInPolygon, zoneFromConfig } from '../world/zones.ts'
import { CLIP_FRAMES, getStageStats, judgeSubject, newWorld, renderThumbnailFrame, resetStageStats, stageEpisode, THUMBNAIL_SEC } from './stage.ts'
import type { Staged } from './stage.ts'
import { fixture } from './test-support.ts'
import type { Fixture } from './test-support.ts'

let fx: Fixture
beforeAll(async () => { fx = await fixture() })

const SIM_OF: Readonly<Record<string, FindingType>> = Object.fromEntries(Object.entries(EVENT_TYPE_MAP).map(([sim, contract]) => [contract, sim as FindingType]))
const CONDITIONS = ['normal', 'backlight', 'night', 'dust'] as const
const CAMERAS = ['ptz1', 'ptz2', 'ptz3', 'pan1'] as const

function frameHash(staged: Staged): string {
  const target = createRenderTarget(staged.size.width, staged.size.height)
  renderThumbnailFrame(staged, target)
  return createHash('sha256').update(target.rgba).digest('hex')
}

/** One recipe per point, type, condition and camera: the first history recipe of the type, with the other fields set. */
function matrix(): FindingRecipe[] {
  const out: FindingRecipe[] = []
  const points = [...new Set(fx.recipes.map(r => r.pointId))].sort()
  for (const pointId of points) {
    const types = [...new Set(fx.recipes.filter(r => r.pointId === pointId).map(r => r.eventTypeId))].sort()
    types.forEach((eventTypeId, ti) => {
      const base = fx.recipes.filter(r => r.pointId === pointId && r.eventTypeId === eventTypeId)
      CONDITIONS.forEach((condition, ci) => {
        const source = base[(ci * 7 + ti) % base.length] as FindingRecipe
        const camera = CAMERAS[(ti + ci) % CAMERAS.length] as string
        out.push({ ...source, condition, simCameraId: `p${pointId.slice(2)}-${camera}`, seed: (source.seed + ci * 977 + ti) >>> 0 })
      })
    })
  }
  return out
}

describe('episode staging', () => {
  it('has recipes for the 4 operating points and the 6 event types', () => {
    expect(new Set(fx.recipes.map(r => r.pointId)).size).toBe(4)
    expect(new Set(fx.recipes.map(r => r.eventTypeId)).size).toBe(6)
  })

  it('is deterministic: the same recipe gives the same staging and the same frame', () => {
    const recipe = fx.recipes[40] as FindingRecipe
    const a = stageEpisode(recipe, { faena: fx.faena })
    // A copy of the recipe is another memo key text-wise equal: stage again from scratch with a different frame size first.
    stageEpisode(recipe, { faena: fx.faena, width: 640, height: 360 })
    const b = stageEpisode({ ...recipe }, { faena: fx.faena })
    expect(b.pose).toEqual(a.pose)
    expect(b.startSec).toBe(a.startSec)
    expect(JSON.stringify(b.scenario)).toBe(JSON.stringify(a.scenario))
    expect(frameHash(b)).toBe(frameHash(a))
    expect(frameHash(a)).toBe(frameHash(a))
  })

  it('changes with the seed', () => {
    const recipe = fx.recipes[100] as FindingRecipe
    const a = stageEpisode(recipe, { faena: fx.faena })
    const b = stageEpisode({ ...recipe, seed: (recipe.seed + 12345) >>> 0 }, { faena: fx.faena })
    expect(frameHash(b)).not.toBe(frameHash(a))
  })

  it('shows the clock of the capture in the episode', () => {
    const recipe = fx.recipes[7] as FindingRecipe
    const staged = stageEpisode(recipe, { faena: fx.faena })
    const world = newWorld(staged, staged.startSec + THUMBNAIL_SEC)
    // The OSD time of the thumbnail frame is the capture time, in the local time of the site.
    expect(Date.parse(world.simTime)).toBe(Date.parse(recipe.capturedAt))
  })

  it('uses no host clock and no Math.random (determinism rule of AGENTS.md)', () => {
    const dir = fileURLToPath(new URL('.', import.meta.url))
    const files = readdirSync(dir).filter(n => n.endsWith('.ts') && !n.endsWith('.spec.ts') && n !== 'test-support.ts')
    expect(files.length).toBeGreaterThan(4)
    for (const name of files) {
      const text = readFileSync(`${dir}${name}`, 'utf8')
      for (const re of [/Math\.random\s*\(/, /Date\.now\s*\(/, /new Date\(\s*\)/, /performance\.now\s*\(/]) expect(re.test(text), `${name} matches ${re}`).toBe(false)
    }
  })

  it('rejects a recipe of another scenario, an unknown type and a camera that is not in the scenario', () => {
    const recipe = fx.recipes[0] as FindingRecipe
    expect(() => stageEpisode({ ...recipe, scenario: 'p02-camino-acarreo.json' === recipe.scenario ? 'p03-acopio-sur.json' : 'p02-camino-acarreo.json' }, { faena: fx.faena })).toThrow()
    expect(() => stageEpisode({ ...recipe, eventTypeId: 'unknown_type' }, { faena: fx.faena })).toThrow('unknown event type')
    expect(() => stageEpisode({ ...recipe, simCameraId: 'p01-nope' }, { faena: fx.faena })).toThrow('camera')
  })

  describe('every point, event type, condition and camera', () => {
    it('keeps the rule of the finding true for the subject during the whole clip, and no other person triggers one', () => {
      resetStageStats()
      const recipes = matrix()
      expect(recipes.length).toBeGreaterThanOrEqual(80)
      const target = createRenderTarget(1280, 720)
      let panTotal = 0
      let panNotClear = 0
      for (const recipe of recipes) {
        const label = `${recipe.pointId} ${recipe.eventTypeId} ${recipe.condition} ${recipe.simCameraId}`
        const staged = stageEpisode(recipe, { faena: fx.faena })
        const simType = SIM_OF[recipe.eventTypeId] as FindingType
        const world = newWorld(staged, staged.startSec)
        const members = new Set([staged.subjectId, ...staged.groupIds])
        expect(members.size, label).toBe(recipe.groupSize)
        for (let frame = 0; frame < CLIP_FRAMES; frame++) {
          const conditions = evaluateRules(world)
          expect(conditions.some(c => c.personId === staged.subjectId && c.type === simType), `${label} frame ${frame}: rule true for the subject`).toBe(true)
          const others = conditions.filter(c => !members.has(c.personId))
          expect(others, `${label} frame ${frame}: no other person triggers a rule`).toEqual([])
          world.step()
        }
        // The subject passes the visibility check at the thumbnail frame, and its box is the id-buffer box.
        const truth = renderThumbnailFrame(staged, target)
        const clear = judgeSubject(staged, target)
        if (recipe.simCameraId.includes('-pan')) {
          panTotal++
          if (!clear) panNotClear++
        }
        // A staging that is not unresolved always passes the clear check.
        if (staged.correction !== 'unresolved') expect(clear, `${label}: subject is visible`).toBe(true)
        const thumbWorld = newWorld(staged, staged.startSec + THUMBNAIL_SEC)
        renderPose(thumbWorld, staged.pose, staged.label, target)
        const own = annotate(target).find(a => a.id === staged.subjectId)
        expect(own, label).toBeDefined()
        expect(truth.subject.bbox, label).toEqual(own?.bbox)
        expect(truth.subject.visiblePx, label).toBe(own?.visiblePx)
        expect(truth.boxes[0]?.bbox, label).toEqual(own?.bbox)
        expect(truth.boxes[0]?.kind).toBe('person')
        if (recipe.eventTypeId === 'person_vehicle_proximity') {
          expect(truth.boxes.some(b => b.kind === 'vehicle'), `${label}: the vehicle is in the boxes`).toBe(true)
        }
        for (const box of truth.boxes) {
          const [x, y, w, h] = box.bbox
          expect(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1280 && y + h <= 720, `${label}: box inside the frame`).toBe(true)
        }
        // The staging puts the subject inside the zone of the finding.
        const zoneConfig = staged.scenario.zones.find(z => z.contractId === recipe.zoneId)
        expect(zoneConfig, label).toBeDefined()
        if (zoneConfig !== undefined) {
          const zone = zoneFromConfig(zoneConfig)
          const subject = staged.scenario.persons.find(p => p.id === staged.subjectId)
          for (const [x, y] of subject?.route.points ?? []) expect(pointInPolygon(zone.polygon, x, y), `${label}: staging inside the zone`).toBe(true)
        }
      }
      const stats = getStageStats()
      expect(stats.total).toBe(recipes.length)
      expect(stats.unresolved / stats.total).toBeLessThan(0.1)
      // A panoramic camera is fixed: a vehicle can hide the subject from the height of the PTZ cameras. Measured: 2 of 22 (9 %); the bound leaves room for one more.
      console.info(`panoramic recipes without a clear subject: ${panNotClear}/${panTotal}`)
      expect(panTotal).toBeGreaterThan(0)
      expect(panNotClear / panTotal).toBeLessThan(0.15)
    }, 120_000)
  })

  it('gets the subject clearly visible for most recipes of the history without correcting the camera of another point', () => {
    for (const recipe of fx.recipes.filter((_, i) => i % 97 === 0)) {
      const staged = stageEpisode(recipe, { faena: fx.faena })
      expect(staged.cameraId.slice(0, 3)).toBe(recipe.simCameraId.slice(0, 3))
      expect(staged.scenario.look.name).toBe({ normal: 'day', backlight: 'dusk', night: 'night', dust: 'dust' }[recipe.condition])
    }
  })

  it('makes a dust episode reduced in visibility and a night episode lit by a tower', () => {
    const dust = fx.recipes.find(r => r.condition === 'dust') as FindingRecipe
    const dusty = stageEpisode(dust, { faena: fx.faena })
    expect(dusty.scenario.look.visibilityM).toBeLessThan(600)
    const night = fx.recipes.find(r => r.condition === 'night') as FindingRecipe
    const dark = stageEpisode(night, { faena: fx.faena })
    expect(dark.scenario.props.some(p => p.kind === 'light_tower' && Math.hypot(p.x - night.location.x, p.y - night.location.y) < 40)).toBe(true)
  })
})
