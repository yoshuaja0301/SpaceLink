// @vitest-environment node
/**
 * The CI workflow, checked against the project it is meant to check.
 *
 * A workflow file is the one thing in a repository that nothing else runs
 * locally, so it rots quietly: rename a script in `package.json`, and CI keeps
 * reporting green for a fortnight until someone notices the job it used to run
 * has been failing at `npm ERR! Missing script` — or worse, was never reached.
 *
 * There is no YAML parser in this project and this is not the place to add a
 * dependency, so the file is read as text. That is enough for the questions
 * worth asking: does every `npm run` name a script that exists, is every job
 * pinned to a runner, and is the expensive one still gated.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WORKFLOW = join(ROOT, '.github/workflows/ci.yml')

const workflow = readFileSync(WORKFLOW, 'utf8')
const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts

/** Every `- run:` line, with its leading dash and indent stripped. */
const commands = [...workflow.matchAll(/^\s*- run: (.+)$/gm)].map((match) => match[1].trim())

/**
 * One job's block: from its key, at two spaces of indent under `jobs:`, to the
 * next job's key or the end of the file. Empty when there is no such job, so
 * the tests about it fail one by one rather than the file failing to load.
 */
function job(name) {
  const block = workflow.slice(workflow.indexOf('\njobs:'))
  const start = block.indexOf(`\n  ${name}:\n`)
  if (start === -1) return ''
  const rest = block.slice(start + 1)
  const next = rest.slice(1).search(/^ {2}[\w-]+:$/m)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

/** The `- run:` commands of one job, in order. */
const runsOf = (block) => [...block.matchAll(/^\s*- run: (.+)$/gm)].map((match) => match[1].trim())

describe('the CI workflow', () => {
  it('runs something at all', () => {
    expect(commands.length).toBeGreaterThan(4)
  })

  it('only runs npm scripts that exist', () => {
    // The failure this exists for: a script renamed in package.json, with CI
    // still asking for the old name.
    const asked = commands.filter((command) => command.startsWith('npm run ')).map((command) => command.slice(8))
    expect(asked.length).toBeGreaterThan(0)
    for (const script of asked) expect(Object.keys(scripts), script).toContain(script)
  })

  it('runs the test suite and the build, which is the point of it', () => {
    expect(commands).toContain('npm test')
    expect(commands).toContain('npm run build')
    expect(commands).toContain('npm run e2e')
  })

  it('installs from the lockfile rather than resolving afresh', () => {
    // `npm install` on CI would quietly accept a newer dependency than the one
    // anybody has tested against, which makes a red run impossible to reproduce.
    expect(commands.filter((command) => command === 'npm ci').length).toBeGreaterThan(0)
    expect(commands).not.toContain('npm install')
  })

  it('builds before the end-to-end suites, which refuse a stale dist', () => {
    // e2e/run.mjs exits rather than testing a bundle older than the source. A
    // workflow that ran them the other way round would fail every time.
    const e2eJob = job('e2e')
    expect(e2eJob.indexOf('npm run build')).toBeGreaterThan(-1)
    expect(e2eJob.indexOf('npm run build')).toBeLessThan(e2eJob.indexOf('npm run e2e'))
  })

  it('names a runner for every job', () => {
    // Scoped to the `jobs:` block: at two spaces of indent, a trigger and a
    // job look exactly alike, and counting `on:`'s keys as jobs would make
    // this pass for the wrong reason.
    const block = workflow.slice(workflow.indexOf('\njobs:'))
    const jobs = [...block.matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1])
    expect(jobs).toEqual(['unit', 'e2e', 'rust', 'macos'])
    expect([...block.matchAll(/^ {4}runs-on: /gm)]).toHaveLength(jobs.length)
  })

  it('keeps the macOS job off every automatic trigger', () => {
    // This repository is private, where GitHub bills macOS minutes at ten times
    // the Linux rate. The job is worth having; running it on every push is not.
    const macosJob = job('macos')
    expect(macosJob).toContain("if: github.event_name == 'workflow_dispatch'")
    expect(macosJob).toContain('macos-latest')
    // And it is the only job that costs that: nothing else asks for a Mac.
    expect([...workflow.matchAll(/macos-latest/g)]).toHaveLength(1)
  })

  it('runs on pull requests, which is what it was asked for', () => {
    const triggers = workflow.slice(workflow.indexOf('\non:'), workflow.indexOf('concurrency:'))
    expect(triggers).toContain('pull_request:')
    expect(triggers).toContain('workflow_dispatch:')
  })

  it('asks for no more permission than reading the code', () => {
    // A workflow with write access is a workflow that can be turned into one,
    // by anything it runs. Nothing here needs to write.
    expect(workflow).toContain('permissions:\n  contents: read')
    expect(workflow).not.toMatch(/contents: write/)
  })

  it('cancels a run whose commit has already been replaced', () => {
    expect(workflow).toContain('cancel-in-progress: true')
  })

  it('pins the Node it runs on, so a runner upgrade is not a surprise', () => {
    const versions = [...workflow.matchAll(/node-version: (\S+)/g)].map((match) => match[1])
    expect(versions.length).toBeGreaterThan(0)
    for (const version of versions) expect(version).toMatch(/^\d+$/)
    expect(new Set(versions).size, 'the jobs disagree about Node').toBe(1)
  })
})

describe('the rust job', () => {
  const rustJob = job('rust')
  const steps = runsOf(rustJob)
  const cargoToml = readFileSync(join(ROOT, 'Cargo.toml'), 'utf8')
  const desktopToml = readFileSync(join(ROOT, 'src-tauri/Cargo.toml'), 'utf8')
  /** The `rust-version = "x.y"` a Cargo.toml declares. */
  const rustVersion = (toml) => toml.match(/^rust-version = "([\d.]+)"$/m)?.[1]

  it('runs on every push and pull request, on Linux', () => {
    // No `if:` of its own, so it runs on whatever triggers the workflow; and
    // Linux, because that is the only runner this repository pays the base
    // rate for. Windows and macOS builds live in desktop.yml, run by hand.
    expect(rustJob).not.toMatch(/^ {4}if:/m)
    expect(rustJob).toMatch(/^ {4}runs-on: ubuntu-latest$/m)
    expect(rustJob).not.toMatch(/macos-|windows-/)
  })

  it('formats, lints with warnings as errors, and tests the whole workspace', () => {
    expect(steps).toContain('cargo fmt --all --check')
    expect(steps.find((step) => step.startsWith('cargo clippy --workspace --all-targets'))).toMatch(/-- -D warnings$/)
    expect(steps.some((step) => step.startsWith('cargo test --workspace'))).toBe(true)
  })

  it('runs the server black-box suite against the Rust binary it just built', () => {
    // Without SPACELINK_SERVER_CMD the suite tests the Node server instead and
    // passes for the wrong reason, so the variable is the point.
    const build = steps.findIndex((step) => step.startsWith('cargo build --release -p spacelink-server'))
    const suite = steps.indexOf('npm run test:server-black-box')
    expect(build).toBeGreaterThan(-1)
    expect(suite).toBeGreaterThan(build)
    const suiteStep = rustJob.slice(rustJob.indexOf('- run: npm run test:server-black-box'))
    expect(suiteStep).toMatch(/SPACELINK_SERVER_CMD: \$\{\{ github\.workspace \}\}\/target\/release\/spacelink-server\n/)
  })

  it('builds dist/ before cargo compiles the desktop crate, whose build script bundles it', () => {
    // src-tauri/build.rs fails with "resource path `../dist` doesn't exist"
    // when the web app has not been built.
    const install = steps.indexOf('npm ci')
    const web = steps.indexOf('npm run build')
    const firstCompile = steps.findIndex((step) => /^cargo (\+[\d.]+ )?(clippy|test|build|check)\b/.test(step))
    expect(install).toBeGreaterThan(-1)
    expect(web).toBeGreaterThan(install)
    expect(firstCompile).toBeGreaterThan(web)
  })

  it('installs the libraries the desktop crate links on Linux', () => {
    expect(rustJob).toContain('libwebkit2gtk-4.1-dev')
    expect(rustJob).toContain('libdbus-1-dev')
    const install = rustJob.indexOf('apt-get install')
    expect(install).toBeGreaterThan(-1)
    expect(install).toBeLessThan(rustJob.indexOf('- run: cargo'))
  })

  it('checks each crate on the oldest Rust it claims to support', () => {
    // A rust-version nobody compiles with is a guess. Pinned to the numbers in
    // the Cargo.toml files, so raising one without the other fails here.
    const server = rustVersion(cargoToml)
    const desktop = rustVersion(desktopToml)
    expect(server).toBeTruthy()
    expect(desktop).toBeTruthy()
    const oldest = steps.find((step) => step.startsWith(`cargo +${server} check `)) ?? ''
    // Every crate that claims the number of the workspace.
    for (const crate of ['server', 'memory', 'bases', 'import']) expect(oldest).toContain(` -p spacelink-${crate} `)
    expect(steps.some((step) => step.startsWith(`cargo +${desktop} check -p spacelink-desktop`))).toBe(true)
    const toolchains = rustJob.match(/run: rustup toolchain install (.+)$/m)?.[1] ?? ''
    expect(toolchains.split(' ')).toEqual(expect.arrayContaining([server, desktop]))
  })

  it('installs stable with clippy and rustfmt, and caches cargo', () => {
    expect(rustJob).toContain('dtolnay/rust-toolchain@stable')
    expect(rustJob).toMatch(/components: .*clippy/)
    expect(rustJob).toMatch(/components: .*rustfmt/)
    expect(rustJob).toContain('Swatinem/rust-cache@v2')
  })

  it('uses the lockfiles as they are', () => {
    for (const step of steps.filter((step) => /^cargo (\+[\d.]+ )?(clippy|test|build|check)\b/.test(step))) {
      expect(step, step).toContain('--locked')
    }
  })
})
