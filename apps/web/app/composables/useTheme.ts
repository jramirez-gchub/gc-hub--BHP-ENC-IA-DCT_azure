import { createSharedComposable, useDark } from '@vueuse/core'

/**
 * Single color mode of the app (class "dark" on <html>, VueUse default storage key "vueuse-color-scheme").
 * Shared: the plugin `theme.client.ts`, the sidebar toggle and the error page use the same instance.
 */
export const useTheme = createSharedComposable(() => useDark())
