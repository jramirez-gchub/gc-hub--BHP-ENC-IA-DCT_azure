/** Public types of the episodes module. */
import type { Faena } from '../faena/load.ts'
import type { Logger } from '../runtime/context.ts'
import type { Spawner } from '../evidence/spawner.ts'

export type EvidenceKind = 'thumbnail' | 'clip'

export interface EvidenceBox {
  kind: 'person' | 'vehicle'
  /** Pixel box [x, y, width, height] of the visible pixels, origin at the top left. No identifier of any person. */
  bbox: [number, number, number, number]
}

export interface EvidenceResult {
  /** Absolute path of the file in the cache. */
  path: string
  sha256: string
  bytes: number
  /** Clips only. */
  durationMs?: number
  frame: { width: number, height: number }
  boxes: EvidenceBox[]
}

export interface EpisodeDeps {
  faena: Faena
  cacheDir: string
  ffmpegPath: string
  spawn?: Spawner
  log: Logger
  width?: number
  height?: number
  /** Limit of the cache in bytes (default 1 GiB). Least recently used files go first. */
  cacheMaxBytes?: number
}
