import Redis from 'ioredis'

let client: Redis | undefined

export function valkey(): Redis {
  if (!client) {
    const { valkeyUrl } = useRuntimeConfig()
    if (!valkeyUrl) throw new Error('NUXT_VALKEY_URL is not set')
    client = new Redis(valkeyUrl, { maxRetriesPerRequest: 2, connectTimeout: 5_000 })
  }
  return client
}
