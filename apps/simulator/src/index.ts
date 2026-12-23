/** Public API of the camera and edge simulator (development only). */
export { World } from './world/world.ts'
export { TICK_HZ, TICK_SEC, DEFAULT_VISIBILITY_M, WorldError } from './world/types.ts'
export type {
  Camera, CameraSnapshot, LookState, Person, PersonColors, PersonSnapshot, PtzMotion, PtzTarget, PtzVelocity,
  Vehicle, VehicleSnapshot, WorldErrorCode, WorldSnapshot, ZoneSnapshot,
} from './world/types.ts'
export { pointInPolygon, pointInZone, zonesAt, circlePolygon } from './world/zones.ts'
export type { Zone } from './world/zones.ts'
export { createRng, deriveSeed } from './world/rng.ts'
export type { Rng } from './world/rng.ts'
export { formatOsdTime, formatSimTime } from './world/clock.ts'

export { scenarioSchema, cameraSchema, cameraPatchSchema, LIMITS } from './scenario/schema.ts'
export type {
  CameraConfig, CameraConfigInput, CameraLimits, CameraMaxSpeed, CameraPatch, LookName, PersonFlag, Point2, Rgb,
  Scenario, ScenarioInput, TimelineAction, TimelineEntry, VehicleKind, ZoneKind,
} from './scenario/schema.ts'
export { loadScenarioFile, parseScenario, ScenarioError, MAX_SCENARIO_BYTES } from './scenario/load.ts'

export { createRenderTarget } from './render/target.ts'
export type { RenderTarget } from './render/target.ts'
export { renderCamera, renderPose } from './render/raster.ts'
export type { RenderOptions } from './render/raster.ts'
export { cameraView, projectPoint, NEAR_PLANE } from './render/camera.ts'
export type { CameraPose, CameraView, ScreenPoint } from './render/camera.ts'
export { annotate } from './render/annotate.ts'
export type { Annotation } from './render/annotate.ts'
export { encodePng } from './render/png.ts'

export { Simulation } from './runtime/simulation.ts'
export type { SimulationOptions, WorldListener } from './runtime/simulation.ts'
export { CameraFeeds } from './runtime/feeds.ts'
export type { CameraFeedsOptions, FrameListener } from './runtime/feeds.ts'

export { loadConfig, ConfigError } from './config.ts'
export type { SimConfig } from './config.ts'
export { createLogger } from './runtime/context.ts'
export type { Finding, FindingSeverity, FindingType, FindingsStore, Logger, SimContext } from './runtime/context.ts'

// Fase 10: site manifest (10 points, contract `inventory`) and the one-month history generator.
export { loadFaena, buildInventory, activationTime, simCameraId, contractCameraId, FaenaError } from './faena/index.ts'
export type { Faena, SitePoint, FaenaManifest, FaenaPoint, PointProfile, ZoneProfile } from './faena/index.ts'
export { generateHistory, writeSeedBundle, serializeSeedBundle, writeRecipes, serializeRecipes, findingRecipeSchema } from './history/index.ts'
export type { FindingRecipe, History, HistoryWindow, GenerateHistoryOptions } from './history/index.ts'

// Fase 10.3: evidence of the historical findings, rendered on demand from their recipes.
export { renderEvidence, episodeTruth, getStageStats, resetStageStats, EpisodeError } from './episodes/index.ts'
export type { EpisodeDeps, EvidenceResult } from './episodes/index.ts'
