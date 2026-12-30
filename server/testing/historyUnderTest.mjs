// @ts-check
/**
 * A vault with a history, and servers opened on it one after another.
 *
 * The history is about what outlives a server: files another build of the
 * server has to read, edits made while none was running, a process that was
 * killed. So a server here is always a program, also where the other tests build
 * theirs in the test process, and everything it says is held against what it
 * wrote.
 */
import { createHash } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

import { NODE_ENTRY, exitOf, readReady, spawnServer } from './serverUnderTest.mjs'

export const TOKEN = 'h'.repeat(43)
/** The reference server, whatever `SPACELINK_SERVER_CMD` names. */
export const NODE_SERVER = [process.execPath, NODE_ENTRY]

/** What the app sends, in one window. */
export const PERSON = { 'x-spacelink-client': 'window-1', 'x-spacelink-device': 'Firefox on Linux' }
/** What the memory command sends for an AI app. */
export const AI = {
  'x-spacelink-client': 'assistant',
  'x-spacelink-actor': 'my-helper',
  'x-spacelink-actor-name': 'My%20Helper',
  'x-spacelink-session': 'talk-1',
}
/** Why a change is made, and for which task, as the memory command sends both. @param {string} [why] @param {string} [task] */
export const because = (why, task) => ({
  ...(why === undefined ? {} : { 'x-spacelink-why': encodeURIComponent(why) }),
  ...(task === undefined ? {} : { 'x-spacelink-task': encodeURIComponent(task) }),
})
export const OWNER = { kind: 'person', id: 'owner', name: 'Owner', via: 'token', device: 'Firefox on Linux' }
export const HELPER = { kind: 'ai', id: 'my-helper', name: 'My Helper', via: 'app' }
export const OUTSIDE = { kind: 'outside', id: 'outside', name: 'Outside SpaceLink' }

/** The keys of a line of the log, in the order both servers write them. */
export const KEYS = [
  'v', 'id', 'time', 'action', 'path', 'from', 'names', 'spares', 'before', 'after', 'noBefore', 'noAfter', 'size', 'actor', 'session', 'why', 'task',
  'undoes', 'restores', 'proposal', 'approvedBy', 'edited', 'until', 'saves', 'late', 'void',
]

/** @param {string | Buffer} content */
export const hashOf = (content) => createHash('sha256').update(content).digest('hex')
/** @param {number} ms */
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/**
 * Ask until the answer is yes, or give up. The last answer comes back, so the
 * caller can say what it was.
 *
 * @template T
 * @param {() => T | Promise<T>} condition
 * @param {number} [timeoutMs]
 */
export async function until(condition, timeoutMs = 15_000) {
  const started = Date.now()
  let answer = await condition()
  while (!answer && Date.now() - started < timeoutMs) {
    await sleep(50)
    answer = await condition()
  }
  return answer
}

/** An id as a server would make it at that time. @param {number} time @param {string} random */
export const idAt = (time, random) => `${time.toString(36).padStart(9, '0')}-${random}`

/**
 * Root reads and writes everything whatever its mode, so a server that is to be
 * refused something is started without the two capabilities behind that.
 */
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0
const setpriv = ['/usr/bin/setpriv', '/bin/setpriv'].find((candidate) => existsSync(candidate))
export const canBeRefused = process.platform === 'linux' && (!asRoot || Boolean(setpriv))
export const AS_A_USER = asRoot && setpriv ? [setpriv, '--inh-caps=-all', '--bounding-set=-dac_override,-dac_read_search'] : []

/**
 * @typedef {object} Opened
 * @property {string} base
 * @property {() => string} stderr
 * @property {(path: string, init?: RequestInit) => Promise<Response>} call as the owner of the notes
 * @property {(path: string, body: string | Buffer, headers?: Record<string, string>) => Promise<Response>} put
 * @property {(path: string, headers?: Record<string, string>) => Promise<Response>} remove
 * @property {(from: string, to: string, headers?: Record<string, string>) => Promise<Response>} rename
 * @property {(query?: Record<string, string | number>, headers?: Record<string, string>) => Promise<any[]>} list
 * @property {(id: string, side: 'before' | 'after') => Promise<Response>} text
 * @property {(path: string, headers?: Record<string, string>) => Promise<Response>} forget
 * @property {() => Promise<any>} about what `/api/vault` says
 * @property {() => Promise<void>} stop the way it is stopped when it is asked to
 * @property {() => Promise<void>} kill the way it stops when the power goes
 */

/**
 * @param {Record<string, string | Buffer>} files what is in the folder before any server opens it
 */
export async function vaultWith(files) {
  const home = await mkdtemp(join(tmpdir(), 'spacelink-history-'))
  const root = join(home, 'Notes')
  const history = join(root, '.spacelink', 'history')
  /** @type {Set<Opened>} */
  const running = new Set()

  /** @param {string} path @param {string | Buffer} content */
  const write = async (path, content) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  await mkdir(root, { recursive: true })
  for (const [path, content] of Object.entries(files)) await write(path, content)

  /**
   * `pc` is the folder the accounts are in, and so which PC this is.
   *
   * @param {{ command?: string[], wrap?: string[], pc?: string, args?: string[], env?: Record<string, string> }} [options]
   * @returns {Promise<Opened>}
   */
  async function open({ command, wrap = [], pc = 'pc', args = [], env } = {}) {
    await mkdir(join(home, pc), { recursive: true })
    const child = spawnServer(
      ['--vault', root, '--port', '0', '--host', '127.0.0.1', '--token', TOKEN, '--print-ready',
        '--accounts', join(home, pc, 'accounts.json'), '--dist', join(home, 'no-dist'), ...args],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        wrap,
        ...(command ? { command } : {}),
        ...(env ? { env: { ...process.env, HOME: home, USERPROFILE: home, ...env } } : {}),
      },
    )
    /** @type {Awaited<ReturnType<typeof readReady>>} */
    let started
    try {
      started = await readReady(child)
    } catch (error) {
      child.kill('SIGKILL')
      throw error
    }
    const base = String(started.ready.url).replace(/\/$/, '')
    /** @param {string} path @param {RequestInit} [init] */
    const call = (path, init = {}) =>
      fetch(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, .../** @type {any} */ (init.headers ?? {}) } })
    const at = (/** @type {string} */ path) => `/api/file?path=${encodeURIComponent(path)}`
    /** @type {Opened} */
    const opened = {
      base,
      stderr: started.stderr,
      call,
      put: (path, body, headers = PERSON) => call(at(path), { method: 'PUT', headers, body: /** @type {any} */ (body) }),
      remove: (path, headers = PERSON) => call(at(path), { method: 'DELETE', headers }),
      rename: (from, to, headers = PERSON) =>
        call('/api/rename', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ from, to }) }),
      list: async (query = {}, headers = {}) => {
        const asked = new URLSearchParams(Object.entries({ limit: 500, ...query }).map(([key, value]) => [key, String(value)]))
        const answer = await call(`/api/history?${asked}`, { headers })
        if (answer.status !== 200) throw new Error(`the history answered ${answer.status}: ${await answer.text()}`)
        return (await answer.json()).entries
      },
      text: (id, side) => call(`/api/history/text?id=${encodeURIComponent(id)}&side=${side}`),
      forget: (path, headers = PERSON) =>
        call('/api/history/forget', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ path }) }),
      about: async () => (await call('/api/vault')).json(),
      stop: async () => {
        running.delete(opened)
        child.stdin?.end()
        await exitOf(child, 10_000)
      },
      kill: async () => {
        running.delete(opened)
        child.kill('SIGKILL')
        await exitOf(child)
      },
    }
    running.add(opened)
    return opened
  }

  /** Every text kept, by the hash in its name. @returns {Promise<Map<string, Buffer>>} */
  const texts = async () => {
    const found = new Map()
    const names = await readdir(join(history, 'texts'), { recursive: true }).catch(() => /** @type {string[]} */ ([]))
    for (const name of names) {
      if (!name.endsWith('.gz')) continue
      // Gone between the two looks, or still being written under another name.
      const packed = await readFile(join(history, 'texts', name)).catch(() => null)
      if (packed) found.set(name.split(/[\\/]/).pop()?.slice(0, -3), gunzipSync(packed))
    }
    return found
  }

  /** The logs as they are on disk: file name, and its lines. */
  const logs = async () => {
    const names = (await readdir(history).catch(() => /** @type {string[]} */ ([]))).filter((name) => name.endsWith('.ndjson')).sort()
    return Promise.all(names.map(async (name) => ({ name, text: await readFile(join(history, name), 'utf8') })))
  }

  return {
    home,
    root,
    history,
    write,
    /** @param {string} path */
    read: (path) => readFile(join(root, path)),
    open,
    texts,
    logs,
    /** Every line of the logs, in the order it stands there. A torn one throws. */
    lines: async () => (await logs()).flatMap(({ text }) => text.split('\n').filter(Boolean).map((line) => JSON.parse(line))),
    /** Wait until the texts the folder starts with have been copied. */
    copied: async () => {
      const wanted = Object.entries(files).filter(([path]) => /\.(md|base|canvas)$/.test(path)).map(([, content]) => hashOf(content))
      const done = await until(async () => {
        const kept = await texts()
        return wanted.every((hash) => kept.has(hash))
      })
      if (!done) throw new Error('the notes that were there from the start were not copied')
    },
    /**
     * Write a line as another PC would have, with the texts it names.
     *
     * @param {string} device
     * @param {any} entry
     * @param {(string | Buffer)[]} [named]
     */
    fromAnotherPc: async (device, entry, named = []) => {
      for (const text of named) {
        const hash = hashOf(text)
        await mkdir(join(history, 'texts', hash.slice(0, 2)), { recursive: true })
        await writeFile(join(history, 'texts', hash.slice(0, 2), `${hash}.gz`), gzipSync(text))
      }
      const month = new Date(entry.time).toISOString().slice(0, 7)
      await appendFile(join(history, `${month}.${device}.ndjson`), `\n${JSON.stringify(entry)}\n`)
    },
    close: async () => {
      for (const server of [...running]) await server.kill()
      await rm(home, { recursive: true, force: true })
    },
  }
}

/** @typedef {Awaited<ReturnType<typeof vaultWith>>} Vault */

/**
 * The change stream as it is sent, one block at a time: what is under test is
 * also what an old client does not see.
 *
 * @param {Opened} server
 * @param {{ token?: string, headers?: Record<string, string> }} [who] the owner, unless said otherwise
 */
export async function rawStream(server, { token = TOKEN, headers = {} } = {}) {
  const controller = new AbortController()
  const response = await fetch(`${server.base}/api/events?token=${encodeURIComponent(token)}`, { signal: controller.signal, headers })
  if (response.status !== 200 || !response.body) throw new Error(`the change stream answered ${response.status}`)
  /** @type {string[]} */
  const blocks = []
  /** @type {'open' | 'ended' | 'broken'} */
  let state = 'open'
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const pump = (async () => {
    let buffer = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) return void (state = 'ended')
      buffer += decoder.decode(value, { stream: true })
      const whole = buffer.split('\n\n')
      buffer = whole.pop() ?? ''
      blocks.push(...whole)
    }
  })().catch(() => void (state = 'broken'))
  return {
    blocks,
    /** `ended` is how the server says goodbye; a connection that is cut is `broken`. */
    state: () => state,
    /** What a client that knows only unnamed events reads. */
    unnamed: () => blocks.filter((block) => block.startsWith('data: ')),
    /** @returns {any[]} */
    history: () =>
      blocks.filter((block) => block.startsWith('event: history\n')).map((block) => JSON.parse(block.slice('event: history\ndata: '.length))),
    /** @returns {any[]} */
    proposals: () =>
      blocks.filter((block) => block.startsWith('event: proposal\n')).map((block) => JSON.parse(block.slice('event: proposal\ndata: '.length))),
    close: () => (controller.abort(), pump),
  }
}
