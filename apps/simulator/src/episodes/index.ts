/** Episodes (Fase 10.3): the evidence of a historical finding, rendered on demand from its recipe. */
export { renderEvidence, episodeTruth } from './render.ts'
export { stageEpisode, getStageStats, resetStageStats, EpisodeError, CLIP_SECONDS, THUMBNAIL_SEC } from './stage.ts'
export type { Staged, Correction, StageStats } from './stage.ts'
export { EpisodeCache, cacheFor, DEFAULT_CACHE_BYTES } from './cache.ts'
export type { EpisodeDeps, EvidenceResult, EvidenceBox, EvidenceKind } from './types.ts'
