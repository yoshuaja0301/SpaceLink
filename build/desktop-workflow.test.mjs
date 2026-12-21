// @vitest-environment node
/**
 * The workflow that builds the desktop installers, and the rule it exists
 * under: this repository is private, where GitHub bills Windows minutes at two
 * times and macOS minutes at ten times the Linux rate. Installers for those
 * two are worth building when somebody asks or when a release is tagged, and
 * not on every push.
 *
 * Read as text, like build/ci.test.mjs and for the same reason: no YAML
 * parser in the project, and the questions worth asking do not need one.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WORKFLOWS = join(ROOT, '.github/workflows')

/** The file without its comment lines, so prose about a thing never counts as the thing. */
const uncommented = (text) =>
  text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')

const workflow = uncommented(readFileSync(join(WORKFLOWS, 'desktop.yml'), 'utf8'))
const config = JSON.parse(readFileSync(join(ROOT, 'src-tauri/tauri.conf.json'), 'utf8'))
const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts

/** The `on:` block of a workflow, up to the next top-level key. */
function triggersOf(text) {
  const inline = text.match(/^on: (.+)$/m)
  if (inline) return inline[1]
  const start = text.search(/^on:\n/m)
  if (start === -1) throw new Error('no on: block')
  const rest = text.slice(start + 4)
  const end = rest.search(/^\S/m)
  return end === -1 ? rest : rest.slice(0, end)
}

/** The names of the events a workflow runs on. */
function eventsOf(text) {
  const triggers = triggersOf(text)
  if (!triggers.includes('\n')) return triggers.replace(/[[\]\s]/g, '').split(',').filter(Boolean)
  return [...triggers.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1])
}

/**
 * Whether a workflow can start without somebody asking: anything but a manual
 * run, or a push of tags alone (a release, which is somebody asking too).
 */
function runsByItself(text) {
  const events = eventsOf(text)
  if (events.some((event) => event !== 'workflow_dispatch' && event !== 'push')) return true
  if (!events.includes('push')) return false
  const triggers = triggersOf(text)
  const push = triggers.slice(triggers.indexOf('  push:'))
  const pushBody = push.slice(push.indexOf('\n') + 1).split(/\n {2}\S/)[0]
  // A push with only a `tags:` filter fires on tags alone; anything else
  // (branches, paths, no filter at all) fires on ordinary commits.
  const filters = [...pushBody.matchAll(/^ {4}([\w-]+):/gm)].map((match) => match[1])
  return !(filters.length === 1 && filters[0] === 'tags')
}

/** Each job of a workflow, by name, as its block of text. */
function jobsOf(text) {
  const block = text.slice(text.indexOf('\njobs:\n') + 7)
  const starts = [...block.matchAll(/^ {2}([\w-]+):$/gm)]
  return Object.fromEntries(
    starts.map((match, index) => [match[1], block.slice(match.index, starts[index + 1]?.index ?? block.length)]),
  )
}

const jobs = jobsOf(workflow)

describe('the desktop installers workflow', () => {
  it('runs only by hand or for a v* tag', () => {
    expect(eventsOf(workflow).sort()).toEqual(['push', 'workflow_dispatch'])
    const triggers = triggersOf(workflow)
    expect(triggers).toMatch(/^ {4}tags: \['v\*'\]$/m)
    expect(triggers).not.toMatch(/branches|paths|pull_request|schedule/)
    expect(runsByItself(workflow)).toBe(false)
  })

  it('builds for Linux on 22.04, Windows, and macOS as one universal app', () => {
    const installers = jobs.installers
    expect(installers).toMatch(/platform: ubuntu-22\.04$/m)
    expect(installers).toMatch(/platform: windows-latest$/m)
    expect(installers).toMatch(/platform: macos-latest$/m)
    expect([...installers.matchAll(/^\s*platform: /gm)]).toHaveLength(3)
    expect(installers).toContain("args: '--target universal-apple-darwin'")
    // A universal build needs the standard library for both architectures.
    const targets = installers.match(/targets: (.+)$/m)?.[1] ?? ''
    expect(targets).toContain('aarch64-apple-darwin')
    expect(targets).toContain('x86_64-apple-darwin')
    expect(installers).toContain('runs-on: ${{ matrix.platform }}')
  })

  it('keeps building the other installers when one OS fails', () => {
    expect(jobs.installers).toMatch(/^ {6}fail-fast: false$/m)
  })

  it('builds with tauri-action v1, after npm ci and the repository build', () => {
    const installers = jobs.installers
    expect(installers).toContain('uses: tauri-apps/tauri-action@v1\n')
    expect(installers.indexOf('- run: npm ci')).toBeGreaterThan(-1)
    expect(installers.indexOf('- run: npm ci')).toBeLessThan(installers.indexOf('- run: npm run build'))
    expect(installers.indexOf('- run: npm run build')).toBeLessThan(installers.indexOf('tauri-apps/tauri-action@v1'))
    expect(Object.keys(scripts)).toContain('build')
    expect(workflow).not.toContain('npm install')
    // The build job never publishes: no tag for tauri-action to make a release under.
    expect(installers).not.toMatch(/tagName|releaseId/)
  })

  it('attaches the installers to the run, as artifacts, for a manual run', () => {
    const installers = jobs.installers
    expect(installers).toContain('uses: actions/upload-artifact@v4')
    expect(installers).toContain('if-no-files-found: error')
    expect(installers.indexOf('tauri-apps/tauri-action@v1')).toBeLessThan(installers.indexOf('actions/upload-artifact'))
    // And the upload is not limited to tags: it is what a manual run is for.
    expect(installers).not.toMatch(/^ {4}if:/m)
    for (const bundle of ['.deb', '.rpm', '.AppImage', '.msi', '.exe', '.dmg']) {
      expect(installers, bundle).toContain(`*${bundle}`)
    }
    expect(installers).toContain('target/universal-apple-darwin/release/bundle/dmg/')
  })

  it('makes a draft release, and only for a tag', () => {
    const release = jobs.release
    expect(release).toMatch(/^ {4}if: github\.ref_type == 'tag'$/m)
    expect(release).toMatch(/needs: \[version, installers\]/)
    expect(release).toContain('gh release create')
    expect(release).toContain('--draft')
    expect(release).toContain('uses: actions/download-artifact@v4')
  })

  it('lets only the release job write, and nothing else in the workflow', () => {
    expect(workflow).toContain('\npermissions:\n  contents: read\n')
    const writers = Object.entries(jobs)
      .filter(([, block]) => /contents: write/.test(block))
      .map(([name]) => name)
    expect(writers).toEqual(['release'])
    expect(jobs.installers).toMatch(/^ {4}permissions:\n {6}contents: read$/m)
    // The job with the write token runs nothing from the repository: no
    // checkout, no npm, no cargo.
    expect(jobs.release).not.toMatch(/actions\/checkout|npm |cargo |tauri-action/)
  })

  it('needs no secrets while the builds are unsigned', () => {
    expect(workflow).not.toMatch(/secrets\./)
  })

  it('takes the version from tauri.conf.json and refuses a tag that names another', () => {
    expect(config.version).toMatch(/^\d+\.\d+\.\d+$/)
    const version = jobs.version
    expect(version).toContain("require('./src-tauri/tauri.conf.json').version")
    expect(version).toContain('"$GITHUB_REF_NAME" != "v$VERSION"')
    expect(version).toMatch(/runs-on: ubuntu-latest$/m)
    expect(jobs.installers).toMatch(/^ {4}needs: version$/m)
    expect(jobs.release).toContain('--title "SpaceLink v$VERSION"')
  })

  it('installs what bundling an AppImage needs on Linux', () => {
    const installers = jobs.installers
    for (const pkg of ['libwebkit2gtk-4.1-dev', 'libayatana-appindicator3-dev', 'librsvg2-dev', 'patchelf']) {
      expect(installers, pkg).toContain(pkg)
    }
    expect(installers).toContain("if: matrix.name == 'linux'")
  })

  it('names only bundle types tauri.conf.json asks for', () => {
    for (const target of ['deb', 'rpm', 'appimage', 'nsis', 'msi', 'dmg']) {
      expect(config.bundle.targets, target).toContain(target)
    }
  })
})

describe('every workflow', () => {
  const files = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))

  it('is the set this test knows about', () => {
    expect(files.sort()).toEqual(['ci.yml', 'desktop.yml'])
  })

  it('tells a workflow that runs by itself from one that waits to be asked', () => {
    // So the check below cannot pass by calling everything manual.
    expect(runsByItself('on:\n  pull_request:\n  workflow_dispatch:\n')).toBe(true)
    expect(runsByItself('on:\n  push:\n    branches: [main]\n')).toBe(true)
    expect(runsByItself('on:\n  push:\n')).toBe(true)
    expect(runsByItself('on: [push]\n')).toBe(true)
    expect(runsByItself('on:\n  schedule:\n    - cron: "0 0 * * *"\n')).toBe(true)
    expect(runsByItself('on:\n  push:\n    tags: [v*]\n    branches: [main]\n')).toBe(true)
    expect(runsByItself('on:\n  workflow_dispatch:\n')).toBe(false)
    expect(runsByItself("on:\n  workflow_dispatch:\n  push:\n    tags: ['v*']\n")).toBe(false)
    expect(runsByItself(uncommented(readFileSync(join(WORKFLOWS, 'ci.yml'), 'utf8')))).toBe(true)
  })

  it('never starts a macOS or Windows runner without being asked', () => {
    for (const file of files) {
      const text = uncommented(readFileSync(join(WORKFLOWS, file), 'utf8'))
      if (!runsByItself(text)) continue
      for (const [name, block] of Object.entries(jobsOf(text))) {
        if (!/macos-|windows-/.test(block)) continue
        expect(block, `${file}: ${name}`).toMatch(/^ {4}if: github\.event_name == 'workflow_dispatch'$/m)
      }
    }
  })
})
