import type { UseFetchOptions } from '#app'

/** useFetch with the `$api` client (401 handling). Use for reads; use `$api` for mutations. */
export function useApi<T>(url: string | (() => string), options: UseFetchOptions<T> = {}) {
  return useFetch(url, { ...options, $fetch: useNuxtApp().$api as typeof $fetch })
}
