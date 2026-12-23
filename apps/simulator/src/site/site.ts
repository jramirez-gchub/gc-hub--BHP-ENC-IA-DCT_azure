/**
 * The simulated site (Fase 10): one runtime per point of `faena/faena.json`. An operating point has its own world and
 * edge (`OperatingPoint`); a point that is not activated has a light edge only (`LightEdge`). Shared services route
 * by camera id (raw video, ONVIF: camera ids are unique across points) or by point id (control API).
 */
import { join } from 'node:path'
import { buildInventory } from '../faena/inventory.ts'
import type { Faena, SitePoint } from '../faena/load.ts'
import type { SimConfig } from '../config.ts'
import { hashFile } from '../edge/evidence-fetch.ts'
import type { RenderEvidenceFn, RenderedEvidence } from '../edge/evidence-fetch.ts'
import type { FindingRecipe } from '../history/types.ts'
import { withFields } from '../runtime/context.ts'
import type { Logger, SimContext, SitePointInfo, SiteView } from '../runtime/context.ts'
import type { CameraFeeds } from '../runtime/feeds.ts'
import type { Scenario } from '../scenario/schema.ts'
import { LightEdge } from './light-edge.ts'
import { OperatingPoint, pointConfig } from './point.ts'
import type { PreparedSeed } from './seed.ts'

/** Ground truth of the thumbnail of a finding, for the validation of the boxes the app shows. */
export interface EvidenceTruth {
  findingId: string
  pointId: string
  source: 'live' | 'history'
  frame: { width: number, height: number }
  /** Box of the subject (from the id buffer) and its visible pixels. */
  subject: { bbox: [number, number, number, number], visiblePx: number | null } | null
  boxes: { kind: 'person' | 'vehicle', bbox: [number, number, number, number] }[]
  /** SHA-256 of the thumbnail file the simulator produced, or `null` when it does not exist yet. */
  thumbnailSha256: string | null
  thumbnailBytes: number | null
}

/** Subject box of the thumbnail of an episode (the episode renderer gives it). */
export type EpisodeTruthFn = (recipe: FindingRecipe) => { frame: { width: number, height: number }, subject: { bbox: [number, number, number, number], visiblePx: number }, boxes: RenderedEvidence['boxes'] }

export interface SiteOptions {
  config: SimConfig
  faena: Faena
  log: Logger
  seed: PreparedSeed
  renderEvidence: RenderEvidenceFn
  episodeTruth: EpisodeTruthFn
  /** Real time in epoch ms. */
  now: () => number
  /** `SIM_SCENARIO`: replaces the world of its point. */
  scenarioOverride?: Scenario | null
}

const MAX_CACHED_TRUTHS = 256

interface DormantPoint {
  point: SitePoint
  edge: LightEdge | null
}

export class Site implements SiteView {
  readonly operating: readonly OperatingPoint[]
  readonly #dormant: DormantPoint[] = []
  readonly #o: SiteOptions
  readonly #selected: readonly SitePoint[]
  /** Truths of historical findings already drawn (a repeated request draws nothing). */
  readonly #truths = new Map<string, EvidenceTruth>()

  constructor(options: SiteOptions) {
    this.#o = options
    const filter = options.config.site?.points ?? null
    this.#selected = options.faena.points.filter(p => filter === null || filter.includes(p.config.pointId))
    const override = options.scenarioOverride ?? null
    const operating: OperatingPoint[] = []
    for (const point of this.#selected) {
      if (point.scenario === null) {
        this.#dormant.push({ point, edge: null })
        continue
      }
      const scenario = override !== null && override.point === point.config.pointId ? override : point.scenario
      operating.push(new OperatingPoint({
        config: options.config,
        point,
        scenario,
        log: options.log,
        recipes: options.seed.recipes.get(point.config.pointId) ?? new Map(),
        renderEvidence: options.renderEvidence,
        batteryStartPct: options.seed.batteryPct.get(point.config.pointId) ?? null,
        now: options.now,
        site: this,
      }))
    }
    this.operating = operating
  }

  get dormantCount(): number { return this.#dormant.length }

  /** Light edges of the points that are not activated. Needs `config.edge`. */
  startLightEdges(): void {
    const edge = this.#o.config.edge
    if (edge === undefined) return
    for (const dormant of this.#dormant) {
      const pointId = dormant.point.config.pointId
      const config = pointConfig(this.#o.config, pointId)
      const light = new LightEdge({
        pointId,
        inventory: () => buildInventory(dormant.point.config, null, new Date(this.#o.now())),
        versions: dormant.point.config.versions,
        dataDir: config.dataDir,
        log: withFields(this.#o.log, { point: pointId }),
        mqttUrl: edge.mqttUrl,
        tlsDir: join(edge.tlsDir, pointId),
      })
      dormant.edge = light
      light.start()
    }
  }

  async closeLightEdges(): Promise<void> {
    await Promise.all(this.#dormant.map(d => d.edge?.stop()))
  }

  /** Light edges that are connected now. */
  lightEdgesConnected(): number {
    return this.#dormant.filter(d => d.edge?.connected === true).length
  }

  points(): SitePointInfo[] {
    return this.#selected.map(point => {
      const live = this.operating.find(o => o.pointId === point.config.pointId)
      const dormant = this.#dormant.find(d => d.point.config.pointId === point.config.pointId)
      return {
        pointId: point.config.pointId,
        name: point.config.name,
        front: point.config.front,
        activation: point.config.activation,
        world: live !== undefined,
        edge: live !== undefined ? live.supervisor !== null : dormant?.edge != null,
      }
    })
  }

  context(pointId: string): SimContext | undefined {
    return this.operating.find(o => o.pointId === pointId)?.ctx
  }

  defaultPoint(): string | null {
    return this.operating[0]?.pointId ?? null
  }

  /** Feeds of the world that has this camera. */
  feedsFor(cameraId: string): CameraFeeds | undefined {
    return this.operating.find(o => o.simulation.world.getCamera(cameraId) !== undefined)?.feeds
  }

  /** Ground truth of the thumbnail of a live or historical finding, or `null` for an unknown id. */
  async evidenceTruth(findingId: string): Promise<EvidenceTruth | 'busy' | null> {
    for (const point of this.operating) {
      const live = point.evidence.live(findingId)
      if (live === undefined) continue
      const path = point.ctx.findings?.evidencePath(findingId, 'thumbnail') ?? null
      const file = path === null ? null : await hashOrNull(path)
      const person = live.boxes.find(box => box.kind === 'person')
      return {
        findingId,
        pointId: point.pointId,
        source: 'live',
        frame: live.frame,
        subject: person === undefined ? null : { bbox: person.bbox, visiblePx: live.subjectVisiblePx ?? null },
        boxes: live.boxes,
        thumbnailSha256: file?.sha256 ?? null,
        thumbnailBytes: file?.bytes ?? null,
      }
    }
    for (const point of this.operating) {
      const recipe = point.evidence.recipe(findingId)
      if (recipe === undefined) continue
      const cached = this.#truths.get(findingId)
      if (cached !== undefined) return cached
      // Bounded like evidence.fetch: no render slot, no truth (the truth draws one frame too).
      const pending = point.evidence.render(recipe, 'thumbnail')
      if (pending === null) return 'busy'
      const rendered = await pending
      const truth = this.#o.episodeTruth(recipe)
      const result: EvidenceTruth = {
        findingId,
        pointId: point.pointId,
        source: 'history',
        frame: truth.frame,
        subject: { bbox: truth.subject.bbox, visiblePx: truth.subject.visiblePx },
        boxes: truth.boxes,
        thumbnailSha256: rendered.sha256,
        thumbnailBytes: rendered.bytes,
      }
      this.#truths.set(findingId, result)
      if (this.#truths.size > MAX_CACHED_TRUTHS) this.#truths.delete(this.#truths.keys().next().value ?? '')
      return result
    }
    return null
  }
}

async function hashOrNull(path: string): Promise<{ sha256: string, bytes: number } | null> {
  try {
    return await hashFile(path)
  }
  catch {
    return null
  }
}
