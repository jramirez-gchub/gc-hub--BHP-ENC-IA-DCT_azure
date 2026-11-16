import { useTheme } from '~/composables/useTheme'

/**
 * Applies the saved color mode to every page (login, error page, app), not only inside the app shell.
 * The CSP forbids inline scripts, so the class is set when this plugin runs, after the first paint of server-rendered pages.
 * A short flash of the light theme is possible on /login and on the error page.
 */
export default defineNuxtPlugin(() => {
  useTheme()
})
