/** `$api`: same-origin fetch that sends the user to /login when the session ends. */
export default defineNuxtPlugin(() => {
  const { fetch: refreshSession } = useUserSession()
  const api = $fetch.create({
    async onResponseError({ response }) {
      if (response.status === 401) {
        await refreshSession()
        await navigateTo({ path: '/login', query: { error: 'session' } })
      }
    },
  })
  return { provide: { api } }
})
