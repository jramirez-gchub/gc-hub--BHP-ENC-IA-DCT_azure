// WHEP player (sim mode, ADR 0019). No dependency: the browser WebRTC API only.
// The SDP offer goes to the WHEP endpoint of the app (same origin, session cookie). The app checks the session and
// forwards the offer to the media relay. The media (ICE/UDP) goes from the browser to the relay.
// No trickle ICE: the offer waits for the host candidates (no STUN or TURN server: local development).

export type WhepState = 'idle' | 'connecting' | 'playing' | 'failed' | 'closed'

/** Spanish text of each state, for the overlay of the tile. */
export const WHEP_STATE_LABELS: Record<WhepState, string> = {
  idle: 'Preparando…',
  connecting: 'Conectando…',
  playing: 'En vivo',
  failed: 'Sin video',
  closed: 'Sesión cerrada',
}

const GATHER_TIMEOUT_MS = 2000

function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, GATHER_TIMEOUT_MS)
    function done() {
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange', check)
      resolve()
    }
    function check() {
      if (pc.iceGatheringState === 'complete') done()
    }
    pc.addEventListener('icegatheringstatechange', check)
  })
}

/** Error text for an HTTP status of the WHEP endpoint. */
function failureText(status: number): string {
  if (status === 404) return 'La sesión en vivo terminó o no es tuya.'
  if (status === 504) return 'El borde no entregó el video a tiempo.'
  if (status === 409) return 'La sesión ya se está reproduciendo en otra pestaña.'
  if (status === 401) return 'Tu sesión terminó. Inicia sesión otra vez.'
  return 'No se pudo conectar con el relé de video.'
}

export function useWhepPlayer() {
  const state = ref<WhepState>('idle')
  const error = ref<string | null>(null)
  let pc: RTCPeerConnection | null = null

  function fail(message: string) {
    error.value = message
    state.value = 'failed'
    pc?.close()
    pc = null
  }

  async function start(url: string, video: HTMLVideoElement): Promise<void> {
    stop()
    error.value = null
    state.value = 'connecting'
    const peer = new RTCPeerConnection({ iceServers: [] })
    pc = peer
    peer.addTransceiver('video', { direction: 'recvonly' })
    peer.addEventListener('track', (event) => {
      video.srcObject = event.streams[0] ?? new MediaStream([event.track])
    })
    peer.addEventListener('connectionstatechange', () => {
      if (pc !== peer) return
      if (peer.connectionState === 'connected') state.value = 'playing'
      else if (peer.connectionState === 'failed') fail('Se perdió la conexión de video.')
      else if (peer.connectionState === 'disconnected') state.value = 'connecting'
    })
    try {
      await peer.setLocalDescription(await peer.createOffer())
      await waitForIceGathering(peer)
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp' },
        body: peer.localDescription?.sdp ?? '',
        credentials: 'same-origin',
      })
      if (pc !== peer) return
      if (response.status !== 201) {
        fail(failureText(response.status))
        return
      }
      await peer.setRemoteDescription({ type: 'answer', sdp: await response.text() })
    }
    catch {
      if (pc === peer) fail('No se pudo conectar con el relé de video.')
    }
  }

  function stop() {
    pc?.close()
    pc = null
    if (state.value !== 'idle') state.value = 'closed'
  }

  onBeforeUnmount(stop)
  return { state, error, start, stop }
}
