const ROTATE_MS = 60_000

/** Videowall mode (P1, P4): ?pantalla=muro hides the navigation and rotates P1 <-> P4 every 60 s. */
export function useWallMode(next: string) {
  const route = useRoute()
  const wall = computed(() => route.query.pantalla === 'muro')
  let timer: ReturnType<typeof setTimeout> | undefined
  watch(wall, (on) => {
    setPageLayout(on ? 'tower-wall' : 'default')
    clearTimeout(timer)
    if (on) timer = setTimeout(() => void navigateTo({ path: next, query: { pantalla: 'muro' } }), ROTATE_MS)
  }, { immediate: true })
  onBeforeUnmount(() => clearTimeout(timer))
  return { wall }
}
