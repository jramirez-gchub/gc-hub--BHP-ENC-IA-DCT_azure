/**
 * History generator of the simulated site (Fase 10.3): one month of history as a development seed bundle,
 * plus the private evidence recipes of the historical findings.
 */
export { generateHistory, DEFAULT_HISTORY_DAYS, MAX_HISTORY_DAYS } from './generate.ts'
export type { GenerateHistoryOptions } from './generate.ts'
export { serializeSeedBundle, writeSeedBundle, serializeRecipes, writeRecipes, isInside } from './write.ts'
export type { SerializedBundle } from './write.ts'
export { findingRecipeSchema } from './types.ts'
export type { FindingRecipe, History, HistoryWindow } from './types.ts'
export { DEV_USERS, ALL_DEV_USERS, reviewersOf, seedScopes } from './users.ts'
export type { DevUser, DevRole } from './users.ts'
