const KEY = 'tower.sound'

/** Optional sound for new critical findings. The preference stays in this browser only. */
export function useAlertSound() {
  const enabled = ref(false)
  onMounted(() => {
    try {
      enabled.value = localStorage.getItem(KEY) === 'on'
    }
    catch {
      enabled.value = false
    }
  })
  watch(enabled, (value) => {
    try {
      localStorage.setItem(KEY, value ? 'on' : 'off')
    }
    catch {
      // Private mode: keep the value for this page only.
    }
  })

  function play() {
    if (!enabled.value) return
    try {
      const ctx = new AudioContext()
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = 880
      gain.gain.value = 0.08
      osc.connect(gain).connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.25)
      osc.onended = () => void ctx.close()
    }
    catch {
      // No audio device or the browser blocks audio before a user gesture.
    }
  }
  return { enabled, play }
}
