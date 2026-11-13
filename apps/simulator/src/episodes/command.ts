/**
 * `episode` development command: renders the evidence of historical findings for a visual review.
 *   episode --recipes <file> --finding <id> [--kind thumbnail|clip] --out <dir>
 *   episode --sample <n> --seed <s> [--now <ISO>] --out <dir>
 * The sample builds a history in memory with a fixed "now" and renders the thumbnails of `n` recipes spread over the
 * points, the types and the conditions. It writes `index.json` next to the images. The host clock is never read.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadFaena } from '../faena/load.ts'
import { generateHistory } from '../history/generate.ts'
import { findingRecipeSchema } from '../history/types.ts'
import type { FindingRecipe } from '../history/types.ts'
import { createLogger } from '../runtime/context.ts'
import { createRng } from '../world/rng.ts'
import { getStageStats, stageEpisode } from './stage.ts'
import { renderEvidence } from './render.ts'
import type { EvidenceKind } from './types.ts'

/** "Now" of the sample history (the same as the frozen seed). */
export const SAMPLE_NOW = '2026-11-10T15:00:00-03:00'

export interface EpisodeCommandOptions {
  out: string
  recipes?: string
  finding?: string
  kind: EvidenceKind
  sample?: number
  seed: number
  now?: string
  faenaPath?: string
  ffmpegPath: string
}

/** Recipes spread over every combination of point, type and condition, in a seeded order. */
export function pickSample(recipes: readonly FindingRecipe[], count: number, seed: number): FindingRecipe[] {
  const groups = new Map<string, FindingRecipe[]>()
  for (const r of recipes) {
    const key = `${r.pointId}|${r.eventTypeId}|${r.condition}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const rng = createRng(seed)
  const keys = [...groups.keys()].sort()
  for (let i = keys.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const a = keys[i] as string
    keys[i] = keys[j] as string
    keys[j] = a
  }
  const out: FindingRecipe[] = []
  for (let i = 0; out.length < count && keys.length > 0; i++) {
    const list = groups.get(keys[i % keys.length] as string) as FindingRecipe[]
    const recipe = list[Math.floor(rng() * list.length)] as FindingRecipe
    if (!out.includes(recipe)) out.push(recipe)
    if (i > count * 20) break
  }
  return out
}

function readRecipes(path: string): FindingRecipe[] {
  const out: FindingRecipe[] = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    out.push(findingRecipeSchema.parse(JSON.parse(line)))
  }
  return out
}

export async function runEpisodeCommand(options: EpisodeCommandOptions): Promise<void> {
  const faena = await loadFaena(options.faenaPath)
  const log = createLogger()
  mkdirSync(options.out, { recursive: true })
  const cacheDir = join(options.out, '.cache')
  let selected: FindingRecipe[]
  if (options.sample !== undefined) {
    const now = new Date(options.now ?? SAMPLE_NOW)
    if (!Number.isFinite(now.getTime())) throw new Error('--now must be an ISO 8601 date')
    selected = pickSample(generateHistory({ faena, now }).recipes, options.sample, options.seed)
  } else if (options.recipes !== undefined && options.finding !== undefined) {
    const all = readRecipes(options.recipes)
    const found = all.find(r => r.findingId === options.finding)
    if (found === undefined) throw new Error('--finding is not in the recipes file')
    selected = [found]
  } else {
    throw new Error('episode needs --sample <n>, or --recipes <file> with --finding <id>')
  }
  const index: Record<string, unknown>[] = []
  for (const recipe of selected) {
    const staged = stageEpisode(recipe, { faena })
    const result = await renderEvidence(recipe, options.kind, { faena, cacheDir, ffmpegPath: options.ffmpegPath, log })
    const name = `${recipe.pointId}_${recipe.eventTypeId}_${recipe.condition}_${recipe.simCameraId}_${recipe.findingId.slice(0, 8)}.${options.kind === 'clip' ? 'mp4' : 'jpg'}`
    copyFileSync(result.path, join(options.out, name))
    index.push({
      file: name, findingId: recipe.findingId, pointId: recipe.pointId, eventTypeId: recipe.eventTypeId, condition: recipe.condition,
      recipeCamera: recipe.simCameraId, correction: staged.correction, bytes: result.bytes, frame: result.frame, boxes: result.boxes,
    })
    console.log(`${name} correction=${staged.correction} boxes=${result.boxes.length} bytes=${result.bytes}`)
  }
  writeFileSync(join(options.out, 'index.json'), JSON.stringify(index, null, 2))
  console.log(JSON.stringify({ out: options.out, rendered: index.length, corrections: getStageStats() }))
}
