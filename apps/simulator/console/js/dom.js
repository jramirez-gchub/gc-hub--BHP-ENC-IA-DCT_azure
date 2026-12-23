/** DOM helpers. All dynamic text goes through `textContent` or text nodes: never `innerHTML`. */

/**
 * Creates an element.
 * @param {string} tag
 * @param {{ class?: string, text?: string, on?: Record<string, (event: Event) => void>, attrs?: Record<string, string> }} [options]
 * @param {...(Node | string | null)} children
 * @returns {HTMLElement}
 */
export function el(tag, options = {}, ...children) {
  const node = document.createElement(tag)
  if (options.class) node.className = options.class
  if (options.text !== undefined) node.textContent = options.text
  if (options.attrs) {
    for (const [name, value] of Object.entries(options.attrs)) node.setAttribute(name, value)
  }
  if (options.on) {
    for (const [name, handler] of Object.entries(options.on)) node.addEventListener(name, handler)
  }
  for (const child of children) {
    if (child === null) continue
    node.append(child)
  }
  return node
}

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @returns {T}
 */
export function byId(id) {
  const node = document.getElementById(id)
  if (!node) throw new Error(`missing element #${id}`)
  return /** @type {T} */ (node)
}

/** Removes every child of a node. */
export function clear(node) {
  node.replaceChildren()
}

let toastTimer = 0

/** Shows a short message in the live region. */
export function toast(message) {
  const node = document.getElementById('toast')
  if (!node) return
  node.textContent = message
  node.dataset.visible = 'true'
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { node.dataset.visible = 'false' }, 3500)
}

/** Returns a function that runs `fn` at most once every `ms`, with the last arguments of the burst. */
export function throttle(fn, ms) {
  let last = 0
  let timer = 0
  let pending = null
  return (...args) => {
    pending = args
    const wait = last + ms - performance.now()
    if (wait <= 0) {
      last = performance.now()
      fn(...args)
      pending = null
    }
    else if (!timer) {
      timer = window.setTimeout(() => {
        timer = 0
        last = performance.now()
        if (pending) fn(...pending)
        pending = null
      }, wait)
    }
  }
}

export const clamp = (value, min, max) => (value < min ? min : value > max ? max : value)
