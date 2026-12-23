/** Resolved colors for the canvases. They come from the CSS custom properties, so they follow the theme. */

const NAMES = [
  'background', 'foreground', 'muted-foreground', 'border', 'status-ok', 'status-warning', 'status-critical',
  'series-1', 'series-2', 'map-bg', 'map-grid', 'map-road', 'map-text', 'primary', 'card',
]

/** @type {Record<string, string> | null} */
let cache = null
const listeners = new Set()

export function colors() {
  if (!cache) {
    const style = getComputedStyle(document.documentElement)
    cache = {}
    for (const name of NAMES) cache[name] = style.getPropertyValue(`--${name}`).trim()
  }
  return cache
}

export function onThemeChange(fn) {
  listeners.add(fn)
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  cache = null
  for (const fn of listeners) fn()
})
