// ADR 0011: the mock mode never runs in production. The server stops at startup if both are set.
export default defineNitroPlugin(() => {
  const { ola1 } = useRuntimeConfig()
  if (ola1.mock && process.env.NODE_ENV === 'production') {
    throw new Error('NUXT_OLA1_MOCK=true is not allowed with NODE_ENV=production (ADR 0011).')
  }
})
