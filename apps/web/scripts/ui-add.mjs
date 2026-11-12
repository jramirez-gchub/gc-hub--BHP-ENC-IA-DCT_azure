// Adds shadcn-vue components and moves them into app/components/ui (Nuxt 4 srcDir).
// Usage: pnpm ui:add button card
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, rmSync } from 'node:fs'

const names = process.argv.slice(2).filter((n) => /^[a-z-]+$/.test(n))
if (names.length === 0) {
  console.error('Usage: pnpm ui:add <component> [component...]')
  process.exit(1)
}
execFileSync('pnpm', ['dlx', 'shadcn-vue@2.9.0', 'add', ...names, '--yes'], { stdio: 'inherit' })
if (existsSync('components/ui')) {
  cpSync('components/ui', 'app/components/ui', { recursive: true })
  rmSync('components', { recursive: true, force: true })
}
