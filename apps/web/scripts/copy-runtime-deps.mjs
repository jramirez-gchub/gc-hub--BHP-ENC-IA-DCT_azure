// Copies some packages and their dependencies, as pnpm installed them from the lockfile, into `<target>/node_modules`
// with a plain Node layout. Used by the `migrate` target of apps/web/Dockerfile: the migration CLI needs kysely,
// tedious and tarn only, not the whole app. It copies files only: it downloads nothing and runs no install script.
// A package goes to the top level when its name is free there. When the top level has another version, it goes into
// the node_modules folder of the package that needs it, so Node resolves the same version that pnpm installed.
// Usage: node copy-runtime-deps.mjs <package dir> <target dir> <name>...
import { cpSync, existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const [from, targetArg, ...roots] = process.argv.slice(2)
if (!from || !targetArg || roots.length === 0) {
  console.error('usage: copy-runtime-deps.mjs <package dir> <target dir> <name>...')
  process.exit(2)
}
const target = resolve(targetArg)

/** Node resolution in the source tree: the real folder of `name` seen from the real folder `dir`. */
function locate(name, dir) {
  for (let current = dir; ; current = dirname(current)) {
    const candidate = join(current, 'node_modules', name)
    if (basename(current) !== 'node_modules' && existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
    if (dirname(current) === current) return null
  }
}

/** Copied packages: target folder -> real source folder. */
const placed = new Map()

/** Node resolution in the target tree: the target folder of `name` seen from the target folder `dir`, or null. */
function resolvePlaced(name, dir) {
  for (let current = dir; current.startsWith(target); current = dirname(current)) {
    const candidate = join(current, 'node_modules', name)
    if (basename(current) !== 'node_modules' && placed.has(candidate)) return candidate
  }
  return null
}

const queue = roots.map(name => ({ name, source: realpathSync(from), parent: target, optional: false }))
while (queue.length > 0) {
  const { name, source, parent, optional } = queue.shift()
  const dir = locate(name, source)
  if (!dir) {
    if (optional) continue
    throw new Error(`not installed: ${name}`)
  }
  const found = resolvePlaced(name, parent)
  if (found && placed.get(found) === dir) continue
  const destination = found ? join(parent, 'node_modules', name) : join(target, 'node_modules', name)
  placed.set(destination, dir)
  cpSync(dir, destination, { recursive: true, dereference: true })
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  for (const dep of Object.keys(manifest.dependencies ?? {})) queue.push({ name: dep, source: dir, parent: destination, optional: false })
  for (const dep of Object.keys(manifest.optionalDependencies ?? {})) queue.push({ name: dep, source: dir, parent: destination, optional: true })
}
for (const [destination, dir] of [...placed].sort()) {
  const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  console.log(`${destination.slice(target.length + 1)}@${version}`)
}
