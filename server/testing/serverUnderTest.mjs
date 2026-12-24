// @ts-check
/**
 * The server the tests talk to: this repository's Node server, or another
 * build of it.
 *
 * The server is being ported, and a port is only a drop-in replacement if the
 * tests written against the original pass against it unchanged. So every test
 * that reaches the server over HTTP, or runs its command line, gets it from
 * here. With `SPACELINK_SERVER_CMD` unset nothing changes: servers are built
 * in this process with `createSyncServer`, and the command line is
 * `node server/index.mjs`, exactly as the tests always did. With it set, to a
 * command line such as `/path/to/spacelink-server` or
 * `node server/index.mjs`, every server is that program instead, started with
 * the same flags the macOS app uses and found through its `--print-ready`
 * line. A JSON array of strings is taken as well, for a path that a shell
 * would need quoting for.
 *
 * It lives in a folder of its own because the app bundle copies `server/*.mjs`
 * and leaves out only `*.test.mjs`: a helper beside the server would ship.
 *
 * Imported by `e2e/08-sync-server.mjs` too, which runs outside vitest, so
 * nothing here imports vitest or the server at load time.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
/** The reference server's entry point. */
export const NODE_ENTRY = resolve(HERE, '..', 'index.mjs')

/** True when the tests are run against a server program named in the environment. */
export const EXTERNAL = Boolean(process.env.SPACELINK_SERVER_CMD?.trim())

/**
 * Split a command line the way a POSIX shell would for the simple cases a
 * person writes into an environment variable: words separated by whitespace,
 * single quotes taken literally, double quotes and backslashes escaping.
 * Nothing is expanded, because nothing here runs a shell.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function splitCommand(text) {
  /** @type {string[]} */
  const words = []
  let word = ''
  let started = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === "'") {
      const end = text.indexOf("'", index + 1)
      if (end === -1) throw new Error(`SPACELINK_SERVER_CMD has an unclosed ' quote: ${text}`)
      word += text.slice(index + 1, end)
      started = true
      index = end
    } else if (character === '"') {
      started = true
      for (index += 1; index < text.length && text[index] !== '"'; index += 1) {
        if (text[index] === '\\' && index + 1 < text.length && '"\\$`'.includes(text[index + 1])) index += 1
        word += text[index]
      }
      if (index >= text.length) throw new Error(`SPACELINK_SERVER_CMD has an unclosed " quote: ${text}`)
    } else if (character === '\\' && index + 1 < text.length) {
      word += text[index + 1]
      started = true
      index += 1
    } else if (/\s/.test(character)) {
      if (started) words.push(word)
      word = ''
      started = false
    } else {
      word += character
      started = true
    }
  }
  if (started) words.push(word)
  return words
}

/**
 * The program and the arguments before the server's own: the command the
 * environment names, or `node server/index.mjs`.
 *
 * @returns {string[]}
 */
export function serverCommand() {
  const configured = process.env.SPACELINK_SERVER_CMD?.trim()
  if (!configured) return [process.execPath, NODE_ENTRY]
  const words = configured.startsWith('[') ? JSON.parse(configured) : splitCommand(configured)
  if (!Array.isArray(words) || words.length === 0 || !words.every((word) => typeof word === 'string' && word !== '')) {
    throw new Error(`SPACELINK_SERVER_CMD does not name a program: ${configured}`)
  }
  return words
}

/**
 * Start the server program with these arguments.
 *
 * Unless the caller passes an environment of its own, the child gets a home
 * folder of its own, removed when it exits. A server started with
 * `--print-ready` writes `~/.spacelink/runtime.json` and deletes it again on
 * the way out, and creating `~/.spacelink` at all hides an older
 * `~/.spacefore` for good: run against the real home, the tests would break
 * the MCP server's way of finding a server the developer has running, and
 * could strand that developer's accounts.
 *
 * `wrap` goes in front of the whole command, for a test that runs the server
 * under another program (`setpriv`, say). `command` stands in for
 * `serverCommand()`, for a test that runs a copy of the server from somewhere
 * else.
 *
 * @param {string[]} args
 * @param {import('node:child_process').SpawnOptions & { wrap?: string[], command?: string[] }} [options]
 * @returns {import('node:child_process').ChildProcess}
 */
export function spawnServer(args, options = {}) {
  const { wrap = [], command: program = serverCommand(), ...rest } = options
  const command = [...wrap, ...program, ...args]
  /** @type {string | null} */
  let home = null
  if (!rest.env) {
    home = mkdtempSync(join(tmpdir(), 'spacelink-test-home-'))
    rest.env = { ...process.env, HOME: home, USERPROFILE: home }
  }
  const child = spawn(command[0], command.slice(1), rest)
  if (home) {
    const scratch = home
    child.once('exit', () => rmSync(scratch, { recursive: true, force: true }))
    child.once('error', () => rmSync(scratch, { recursive: true, force: true }))
  }
  return child
}

/**
 * Run the command line once, the way a person or a script would, and collect
 * what it says. Without `input` stdin is closed from the start, as it is for a
 * command run with nothing piped into it.
 *
 * @param {string[]} args
 * @param {{ input?: string, env?: NodeJS.ProcessEnv, command?: string[], timeout?: number }} [options] `timeout`: after how many
 *   ms it is stopped, for arguments that would start a server if they were not refused
 * @returns {Promise<{ code: number | null, out: string, err: string }>}
 */
export function runCli(args, { input, env, command, timeout } = {}) {
  const child = spawnServer(args, {
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    ...(env ? { env } : {}),
    ...(command ? { command } : {}),
    ...(timeout ? { timeout } : {}),
  })
  let out = ''
  let err = ''
  child.stdout?.on('data', (chunk) => (out += String(chunk)))
  child.stderr?.on('data', (chunk) => (err += String(chunk)))
  if (input !== undefined) child.stdin?.end(input)
  return new Promise((done, fail) => {
    child.once('error', fail)
    child.once('close', (code) => done({ code, out, err }))
  })
}

/**
 * Wait for the ready line of a server started with `--print-ready`.
 *
 * Any whole line that begins with `{` counts, which is what the macOS app
 * accepts; e2e/08 is stricter and wants it first. Whatever the child writes
 * is kept, before and after, for the caller to read.
 *
 * @param {import('node:child_process').ChildProcess} child
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ ready: any, stdout: () => string, stderr: () => string }>}
 */
export function readReady(child, { timeoutMs = 15_000 } = {}) {
  let out = ''
  let err = ''
  child.stdout?.on('data', (chunk) => (out += String(chunk)))
  child.stderr?.on('data', (chunk) => (err += String(chunk)))
  const stdout = () => out
  const stderr = () => err
  return new Promise((done, fail) => {
    const timer = setTimeout(() => {
      stop()
      fail(new Error(`no ready line within ${timeoutMs} ms; stdout was:\n${out}\nstderr was:\n${err}`))
    }, timeoutMs)
    const look = () => {
      const complete = out.slice(0, out.lastIndexOf('\n') + 1)
      const line = complete.split('\n').find((candidate) => candidate.startsWith('{'))
      if (line === undefined) return
      stop()
      try {
        done({ ready: JSON.parse(line), stdout, stderr })
      } catch (error) {
        fail(error)
      }
    }
    const exited = (/** @type {number | null} */ code, /** @type {string | null} */ signal) => {
      stop()
      fail(new Error(`the server exited (${code ?? signal}) before it was ready; stderr was:\n${err}`))
    }
    const failed = (/** @type {Error} */ error) => {
      stop()
      fail(error)
    }
    function stop() {
      clearTimeout(timer)
      child.stdout?.off('data', look)
      child.off('exit', exited)
      child.off('error', failed)
    }
    child.stdout?.on('data', look)
    child.once('exit', exited)
    child.once('error', failed)
  })
}

/**
 * Wait for a child to exit, killing it outright if it has not after `graceMs`.
 *
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} [graceMs]
 * @returns {Promise<number | null>}
 */
export function exitOf(child, graceMs = 5_000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode)
  return new Promise((done) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), graceMs)
    child.once('exit', (code) => {
      clearTimeout(timer)
      done(code)
    })
  })
}

/**
 * @typedef {object} RunningServer
 * @property {string} base the origin to send requests to, with no trailing slash
 * @property {{ spacelink: string, url: string, port: number, token: string, vault: string }} ready the ready line, or the same fields for a server in this process
 * @property {number | undefined} pid the process serving: this one, or the child
 * @property {() => string} stderr what the child has written to stderr so far ('' for a server in this process)
 * @property {() => boolean} alive whether the child is still running (always true in this process)
 * @property {() => Promise<void>} stop
 * @property {any} inProcess what `createSyncServer` returned, or null for a server program
 * @property {any} watcher what `startWatching` returned, or null
 */

/**
 * Start a server on a free port of 127.0.0.1.
 *
 * In this process it is built exactly as the tests always built it. As a
 * program it gets the flags the macOS app passes, and the stdin leash is what
 * stops it: closing stdin is the one way to end it that every platform has.
 * `accountsFile: null` is a server without accounts, which the command line
 * spells `--accounts ""`. `watch` and `watchMode` say whether and how a
 * server in this process watches its folder; a program always watches, the
 * way it would when anyone runs it.
 *
 * @param {{ vault: string, token: string, accountsFile?: string | null, distDir?: string, watch?: boolean, watchMode?: 'folders' | 'recursive' }} options
 * @returns {Promise<RunningServer>}
 */
export async function startServer({ vault, token, accountsFile = null, distDir, watch = true, watchMode }) {
  const dist = distDir ?? join(vault, '__no_dist__')
  if (!EXTERNAL) {
    const { createSyncServer } = await import('../index.mjs')
    const sync = createSyncServer({ vault, token, distDir: dist, accountsFile })
    const listener = createServer((request, response) => void sync.handle(request, response))
    await new Promise((done) => listener.listen(0, '127.0.0.1', () => done(undefined)))
    const address = listener.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const controller = new AbortController()
    const watcher = watch ? sync.startWatching(controller.signal, watchMode) : null
    return {
      base: `http://127.0.0.1:${port}`,
      ready: { spacelink: 'ready', url: `http://127.0.0.1:${port}/`, port, token, vault: resolve(vault) },
      pid: process.pid,
      stderr: () => '',
      alive: () => true,
      stop: async () => {
        controller.abort()
        await new Promise((done) => listener.close(() => done(undefined)))
        // Or it still writes there while the test takes its folder away.
        await sync.closeHistory()
      },
      inProcess: sync,
      watcher,
    }
  }

  const args = ['--vault', vault, '--port', '0', '--host', '127.0.0.1', '--token', token, '--print-ready']
  args.push('--accounts', accountsFile ?? '', '--dist', dist)
  const child = spawnServer(args, { stdio: ['pipe', 'pipe', 'pipe'] })
  let exited = false
  child.once('exit', () => (exited = true))
  /** @type {Awaited<ReturnType<typeof readReady>>} */
  let started
  try {
    started = await readReady(child)
  } catch (error) {
    child.kill('SIGKILL')
    throw error
  }
  return {
    base: String(started.ready.url).replace(/\/$/, ''),
    ready: started.ready,
    pid: child.pid,
    stderr: started.stderr,
    alive: () => !exited,
    stop: async () => {
      child.stdin?.end()
      await exitOf(child)
    },
    inProcess: null,
    watcher: null,
  }
}

/**
 * A live change stream, collecting its events into an array the test can read.
 *
 * Kept rather than awaited, because the interesting assertions are often that
 * something never arrives. `state.closed` turns true when the server ends the
 * stream.
 *
 * @param {string} base
 * @param {string} token
 * @param {(event: any) => void} [onEvent] called for each event as it arrives
 */
export async function openStream(base, token, onEvent = () => {}) {
  const controller = new AbortController()
  const response = await fetch(`${base}/api/events?token=${encodeURIComponent(token)}`, { signal: controller.signal })
  if (response.status !== 200 || !response.body) {
    controller.abort()
    throw new Error(`the change stream answered ${response.status}`)
  }
  /** @type {any[]} */
  const events = []
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const state = { closed: false }
  const pump = (async () => {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const chunks = buffer.split('\n\n')
      buffer = chunks.pop() ?? ''
      for (const chunk of chunks) {
        const line = chunk.trim()
        if (!line.startsWith('data: ')) continue
        const event = JSON.parse(line.slice(6))
        events.push(event)
        onEvent(event)
      }
    }
    state.closed = true
  })().catch(() => {
    state.closed = true
  })
  return { events, state, close: () => (controller.abort(), pump) }
}

/**
 * What a device hears, across every stream it holds, the way the app holds
 * them (`src/core/vault/remoteVault.ts`): the vault is listed, a stream is
 * opened, and each stream that opens is followed by a listing, whose
 * differences from what the device knew count as events. A stream the server
 * ends is opened again a second later, which is how a server makes a device
 * catch up on changes it could not announce.
 *
 * An event found by a listing carries `caughtUp: true`; one that came over a
 * stream is as the server sent it. `state.reconnects` counts the streams
 * opened, and caught up on, after the first.
 *
 * @param {string} base
 * @param {string} token
 */
export async function followStream(base, token) {
  /** @type {any[]} */
  const events = []
  const state = { reconnects: 0 }
  /** @type {Map<string, string>} what this device last heard of each file */
  const known = new Map()
  let stopped = false
  const pause = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms))

  /** The vault as listed now, or null while it cannot be listed. */
  const list = async () => {
    const response = await fetch(`${base}/api/files`, { headers: { authorization: `Bearer ${token}` } })
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const { files } = await response.json()
    return new Map(files.map((/** @type {{ path: string, hash: string }} */ file) => [file.path, file.hash]))
  }

  const heard = (/** @type {any} */ event) => {
    events.push(event)
    if (event.type === 'upsert') known.set(event.path, event.hash)
    else if (event.type === 'remove') known.delete(event.path)
    else if (event.type === 'rename') {
      known.set(event.to, event.hash ?? known.get(event.from) ?? '')
      known.delete(event.from)
    }
  }

  /** Whether the vault could be listed; what changed since is then heard. */
  const catchUp = async () => {
    const before = new Map(known)
    const files = await list()
    if (!files) return false
    // A path heard about while the listing was on its way is newer than it.
    const untouched = (/** @type {string} */ path) => known.get(path) === before.get(path)
    for (const [path, hash] of files) {
      if (hash !== before.get(path) && untouched(path)) heard({ type: 'upsert', path, hash, caughtUp: true })
    }
    for (const path of before.keys()) {
      if (!files.has(path) && untouched(path)) heard({ type: 'remove', path, caughtUp: true })
    }
    return true
  }

  for (const [path, hash] of (await list()) ?? []) known.set(path, hash)
  let stream = await openStream(base, token, heard)
  let first = true
  const following = (async () => {
    while (!stopped) {
      try {
        if (!first) stream = await openStream(base, token, heard)
        while (!stopped && !stream.state.closed && !(await catchUp())) await pause(1000)
        if (!first && !stream.state.closed) state.reconnects += 1
        first = false
        while (!stopped && !stream.state.closed) await pause(25)
      } catch {
        // The server is away; tried again below, as a device would.
      }
      if (!stopped) await pause(1000)
    }
    await stream.close()
  })()
  return { events, state, close: () => ((stopped = true), following) }
}
