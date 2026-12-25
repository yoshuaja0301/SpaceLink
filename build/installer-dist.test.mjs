// @vitest-environment node
/** What goes into an installer: the web app, without the source maps that were two thirds of it. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
let folder
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const run = (target) => execFileSync('node', [join(HERE, 'installer-dist.mjs'), target], { encoding: 'utf8', stdio: 'pipe' })

function built() {
  folder = mkdtempSync(join(tmpdir(), 'spacelink-dist-'))
  mkdirSync(join(folder, 'assets', 'deep'), { recursive: true })
  for (const [name, size] of [['index.html', 1000], ['assets/a.js', 499_000], ['assets/a.js.map', 3_000_000], ['assets/deep/b.css.map', 1_200_000], ['assets/sitemap', 100]]) {
    writeFileSync(join(folder, name), 'x'.repeat(size))
  }
}

it('leaves the source maps out, keeps the rest, and says how large it is', () => {
  built()
  expect(run(folder)).toBe('The web app in the installer: 3 files, 0.5 MB. Left out: 2 source maps, 4.2 MB.\n')
  expect(existsSync(join(folder, 'assets/a.js.map'))).toBe(false)
  expect(existsSync(join(folder, 'assets/deep/b.css.map'))).toBe(false)
  for (const name of ['index.html', 'assets/a.js', 'assets/sitemap']) expect(existsSync(join(folder, name))).toBe(true)
  expect(run(folder)).toBe('The web app in the installer: 3 files, 0.5 MB. Left out: 0 source maps, 0.0 MB.\n')
})

it('removes nothing from a folder that is not a built app', () => {
  built()
  rmSync(join(folder, 'index.html'))
  expect(() => run(folder)).toThrow(/no built app/)
  expect(existsSync(join(folder, 'assets/a.js.map'))).toBe(true)
})

it('stands between the build and the bundle, for Tauri and for the Mac app', () => {
  const tauri = JSON.parse(readFileSync(join(HERE, '../src-tauri/tauri.conf.json'), 'utf8'))
  expect(tauri.build.beforeBuildCommand).toBe('npm run build && node build/installer-dist.mjs dist')
  expect(tauri.bundle.resources).toEqual({ '../dist/': 'dist/' })
  const script = readFileSync(join(HERE, '../macos/copy-resources.sh'), 'utf8')
  expect(script.indexOf('build/installer-dist.mjs" "$RESOURCES/dist"')).toBeGreaterThan(script.indexOf('cp -R "$REPO/dist"'))
})
