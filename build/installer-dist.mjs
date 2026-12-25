/**
 * What an installer takes of the built app: all but the source maps, which are
 * for a debugger and were two thirds of its size.
 *
 *   node build/installer-dist.mjs <the built app>
 *
 * Tauri bundles a whole folder and has no way to leave a file out, so they are
 * removed from it: called between the build and the bundle by
 * src-tauri/tauri.conf.json, and on the app's own copy by macos/copy-resources.sh.
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const folder = process.argv[2]
if (!folder || !existsSync(join(folder, 'index.html'))) {
  console.error(`There is no built app in ${folder ?? '(no folder given)'}.`)
  process.exit(1)
}

const files = readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .map((path) => ({ path, size: statSync(path).size, isMap: path.endsWith('.map') }))
const maps = files.filter(({ isMap }) => isMap)
for (const { path } of maps) rmSync(path)

const megabytes = (some) => `${(some.reduce((sum, { size }) => sum + size, 0) / 1e6).toFixed(1)} MB`
const kept = files.filter(({ isMap }) => !isMap)
console.log(`The web app in the installer: ${kept.length} files, ${megabytes(kept)}. Left out: ${maps.length} source maps, ${megabytes(maps)}.`)
