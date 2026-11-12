import { edgeConfig } from '../edge/config'

// ADR 0011: the mock mode never runs in production. The server stops at startup if both are set.
// The sim mode (live edge data, 04_contrato_api.md §8) follows the same rule, with its own second flag.
export default defineNitroPlugin(() => {
  const { ola1 } = useRuntimeConfig()
  if (ola1.mock && process.env.NODE_ENV === 'production') {
    throw new Error('NUXT_OLA1_MOCK=true is not allowed with NODE_ENV=production (ADR 0011).')
  }
  const edge = edgeConfig()
  if (edge.enabled && process.env.NODE_ENV === 'production' && !edge.allowInProduction) {
    throw new Error('NUXT_OLA1_EDGE_ENABLED=true is not allowed with NODE_ENV=production without NUXT_OLA1_EDGE_ALLOW_IN_PRODUCTION=true.')
  }
})
