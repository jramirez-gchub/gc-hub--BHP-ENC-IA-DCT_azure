// Vitest setup file. Nitro gives handlers the h3 functions and `useRuntimeConfig` as auto-imports.
// Vitest has no Nitro: this file defines the same names as globals, so the real handlers run unchanged.
// `h3` is the copy that Nitro uses: vitest.config.ts has the alias (ADR 0014).
import * as h3 from 'h3'
import { testRuntimeConfig } from './runtime-config'

const target = globalThis as Record<string, unknown>
for (const [name, value] of Object.entries(h3)) {
  if (!(name in target)) target[name] = value
}
target.useRuntimeConfig = () => testRuntimeConfig
