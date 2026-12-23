const ALLOWED = /^\/app(?:\/[A-Za-z0-9\-/]*)?$/

/** Only internal /app paths are valid redirect targets (prevents open redirects). */
export function safeReturnTo(value: unknown): string {
  return typeof value === 'string' && value.length <= 200 && ALLOWED.test(value) && !value.includes('//')
    ? value
    : '/app'
}
