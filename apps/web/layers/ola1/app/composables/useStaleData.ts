import type { Envelope } from '../../shared/ola1'
import { STALE_AFTER_MINUTES } from '../../shared/ola1'
import { dataAgeMinutes, isStale } from '../../shared/ola1-compute'

/** Data age and the stale state (FD-3). Updates every 30 s while the page is open. */
export function useStaleData(envelope: Ref<Envelope | null | undefined>) {
  const receivedAt = ref(Date.now())
  const now = ref(Date.now())
  watch(envelope, () => {
    receivedAt.value = Date.now()
    now.value = Date.now()
  })
  let timer: ReturnType<typeof setInterval> | undefined
  onMounted(() => {
    timer = setInterval(() => (now.value = Date.now()), 30_000)
  })
  onBeforeUnmount(() => clearInterval(timer))

  const ageMinutes = computed(() => (envelope.value ? dataAgeMinutes(envelope.value, receivedAt.value, now.value) : 0))
  const stale = computed(() => isStale(ageMinutes.value, STALE_AFTER_MINUTES))
  return { ageMinutes, stale }
}
