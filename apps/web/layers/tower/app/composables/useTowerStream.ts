import type { StreamEvent } from '../../shared/tower'

type Handlers = { [K in StreamEvent['event']]?: (data: Extract<StreamEvent, { event: K }>['data']) => void }

const HEARTBEAT_TIMEOUT_MS = 55_000 // 2 heartbeats of 25 s (04_contrato_api.md §4.4)

/** SSE feed (/api/tower/stream). Reconnects if 2 heartbeats are missing or the server closes. */
export function useTowerStream(handlers: Handlers) {
  const connected = ref(false)
  let source: EventSource | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const arm = () => {
    clearTimeout(watchdog)
    watchdog = setTimeout(reconnect, HEARTBEAT_TIMEOUT_MS)
  }

  function connect() {
    source = new EventSource('/api/tower/stream')
    source.onopen = () => {
      connected.value = true
      arm()
    }
    source.onerror = () => {
      connected.value = false
      // The browser retries by itself; after a hard close we retry with a delay.
      if (source?.readyState === EventSource.CLOSED) {
        clearTimeout(retry)
        retry = setTimeout(reconnect, 5_000)
      }
    }
    for (const name of ['finding.created', 'finding.updated', 'point.status', 'kpi.refreshed', 'heartbeat'] as const) {
      source.addEventListener(name, (message) => {
        arm()
        try {
          const data = JSON.parse((message as MessageEvent<string>).data)
          ;(handlers[name] as ((d: unknown) => void) | undefined)?.(data)
        }
        catch {
          // Ignore a malformed event; the next heartbeat keeps the stream alive.
        }
      })
    }
  }

  function reconnect() {
    if (stopped) return
    source?.close()
    connected.value = false
    connect()
  }

  onMounted(connect)
  onBeforeUnmount(() => {
    stopped = true
    clearTimeout(watchdog)
    clearTimeout(retry)
    source?.close()
  })

  return { connected }
}
