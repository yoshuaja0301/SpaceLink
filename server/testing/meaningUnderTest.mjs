// @ts-check
/**
 * A PC with a vault, a place for the language model, and somebody to fetch it
 * from.
 *
 * Search by meaning is part of the server. Until it is joined to one, the engine
 * runs in a small host (`meaningHost.mjs`, and `examples/meaning_host.rs` for the
 * Rust one, named by `SPACELINK_MEANING_HOST`). Which of the two it is, the
 * tests do not see: a server that says it has `meaning` is used itself.
 *
 * The model is a tiny one made here, and it is fetched from a server in the test
 * process. Nothing in these tests asks anybody else.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { NODE_ENTRY, exitOf, readReady, runCli, serverCommand, spawnServer, splitCommand } from './serverUnderTest.mjs'

export const TOKEN = 'm'.repeat(43)
export const MODEL_ID = 'tiny-test-model'
const REAL_MODEL_ID = 'blink-multilingual-64M-int8'
const HERE = dirname(fileURLToPath(import.meta.url))

/** @param {string | Buffer} content */
export const hashOf = (content) => createHash('sha256').update(content).digest('hex')
/** @param {number} ms */
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** The same numbers every time, from 0 up to 1. @param {number} seed */
export function dice(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Words that mean nearly the same, a line each. */
const MEANINGS = [
  'mobil car kendaraan vehicle', 'rusak broken mogok', 'bengkel garage workshop', 'rem brake brakes', 'oli oil', 'servis service',
  'dokter doctor', 'gigi tooth teeth', 'sakit pain ache', 'obat medicine pill', 'rumah house home', 'atap roof', 'bocor leak leaks',
  'kunci key keys', 'uang money', 'pajak tax taxes', 'gaji salary', 'nasi rice', 'goreng fried', 'resep recipe', 'liburan holiday trip',
  'pantai beach', 'kucing cat', 'makan eat food', 'kebun garden', 'tanam plant plants',
]
const SMALL_WORDS = 'dan yang di ke dari the a of to in is for bulan tiap month every'.split(' ')
/** Beginnings and ends, so that a word nobody listed is put together. */
const BEGINNINGS = ['ber', 'men', 'pe', 'un', 're', 'st', 'é', 'ß', 'σ', 'я', 'नम', 'ا', 'ñ', 'i']
const ENDS = ['##an', '##nya', '##ing', '##ed', '##s', '##nk', '##é', '##ς', '##σ', '##я', '##स्ते', '##ل', '##\u0307', '##\u0301', '##😀']
const WHOLE = ['日本', '日本語', '使用', 'の', 'ペン', 'ペンギン', '年会費']

/** Numbers of a row, and rows: more than the words need, so that fetching it takes more than one breath. */
const SIZE = 16
const ROWS = 40_000

/** @returns {{ 'tokenizer.json': Buffer, 'model.safetensors': Buffer }} */
export function tinyModel() {
  /** @type {Record<string, number>} */
  const vocab = {}
  const know = (/** @type {string} */ piece) => (vocab[piece] ??= Object.keys(vocab).length)
  for (const piece of ['[PAD]', '[UNK]', '...', '##.', '##-']) know(piece)
  for (let code = 33; code < 127; code += 1) {
    const small = String.fromCharCode(code).toLowerCase()
    // Not q: a word with it cannot be put together.
    if (small === 'q') continue
    know(small)
    if (/[a-z0-9]/.test(small)) know(`##${small}`)
  }
  for (const piece of [...'。、「」…—¿«»·', ...'一个使用日本語車年会費漢𠀀', ...BEGINNINGS, ...ENDS, ...SMALL_WORDS]) know(piece)
  /** @type {Map<number, number>} which line of the words a row is of */
  const meanings = new Map()
  MEANINGS.forEach((line, index) => line.split(' ').forEach((word) => meanings.set(know(word), index)))
  const first = Object.keys(vocab).length
  const special = { single_word: false, lstrip: false, rstrip: false, normalized: false }
  const tokenizer = {
    version: '1.0',
    truncation: null,
    padding: null,
    added_tokens: [
      { id: 0, content: '[PAD]', ...special, special: true },
      { id: 1, content: '[UNK]', ...special, special: true },
      ...WHOLE.map((content, index) => ({ id: first + index, content, ...special, special: false })),
    ],
    normalizer: { type: 'BertNormalizer', clean_text: true, handle_chinese_chars: true, strip_accents: false, lowercase: true },
    pre_tokenizer: { type: 'Sequence', pretokenizers: [{ type: 'BertPreTokenizer' }, { type: 'FixedLength', length: 100 }] },
    post_processor: null,
    decoder: null,
    model: { type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100, vocab },
  }

  const table = Buffer.alloc(ROWS * SIZE)
  const next = dice(1)
  for (let at = 0; at < table.length; at += 1) table.writeInt8(Math.floor(next() * 255) - 127, at)
  for (const [id, meaning] of meanings) {
    const shared = dice(1000 + meaning)
    for (let at = 0; at < SIZE; at += 1) {
      table.writeInt8(Math.round((shared() * 2 - 1) * 110) + (table.readInt8(id * SIZE + at) >> 4), id * SIZE + at)
    }
  }
  let header = JSON.stringify({ embeddings: { dtype: 'I8', shape: [ROWS, SIZE], data_offsets: [0, table.length] } })
  header = header.padEnd(Math.ceil(header.length / 8) * 8)
  const length = Buffer.alloc(8)
  length.writeBigUInt64LE(BigInt(header.length))
  return { 'tokenizer.json': Buffer.from(JSON.stringify(tokenizer)), 'model.safetensors': Buffer.concat([length, Buffer.from(header), table]) }
}

export const MODEL = tinyModel()
/** The order they are fetched in, as in the real manifest. */
export const NAMES = /** @type {const} */ (['model.safetensors', 'tokenizer.json'])
export const MODEL_BYTES = NAMES.reduce((total, name) => total + MODEL[name].length, 0)

/**
 * @typedef {object} Asked
 * @property {string} name the file, or whatever the address ends with
 * @property {number} from where to begin
 * @property {import('node:http').IncomingMessage} request
 * @property {import('node:http').ServerResponse} response
 * @property {() => void} serve answer as a good server would
 */

/**
 * Who the model is fetched from.
 * @param {string} [host]
 */
export async function modelServer(host = '127.0.0.1') {
  /** @type {{ method: string, url: string, headers: import('node:http').IncomingHttpHeaders, body: string }[]} */
  const requests = []
  const web = {
    base: '',
    requests,
    /** What it does instead of answering as it should. @type {((asked: Asked) => unknown) | null} */
    instead: null,
    close: async () => {
      server.closeAllConnections()
      await new Promise((done) => server.close(done))
    },
  }
  const server = createServer((request, response) => {
    const seen = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: '' }
    requests.push(seen)
    request.on('data', (chunk) => (seen.body += String(chunk)))
    // Whoever stops fetching hangs up in the middle.
    response.on('error', () => {})
    const name = seen.url.split('?')[0].split('/').pop() ?? ''
    const from = Number(/^bytes=(\d+)-/.exec(seen.headers.range ?? '')?.[1] ?? 0)
    const serve = () => {
      const file = MODEL[/** @type {keyof typeof MODEL} */ (name)]
      if (!file) return void response.writeHead(404).end('Not here')
      if (from >= file.length) return void response.writeHead(416, { 'content-range': `bytes */${file.length}` }).end()
      const part = file.subarray(from)
      response.writeHead(seen.headers.range ? 206 : 200, {
        'content-length': part.length,
        'content-type': 'application/octet-stream',
        ...(seen.headers.range ? { 'content-range': `bytes ${from}-${file.length - 1}/${file.length}` } : {}),
      })
      response.end(part)
    }
    if (web.instead) web.instead({ name, from, request, response, serve })
    else serve()
  })
  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(0, host, () => done(undefined))
  })
  const address = server.address()
  web.base = `http://${host}:${typeof address === 'object' && address ? address.port : 0}`
  return web
}

/** @typedef {Awaited<ReturnType<typeof modelServer>>} ModelServer */

/** An engine, as a server that has it or in its host. @typedef {{ name: string, command: string[], joined: boolean }} Engine */

const NODE_HOST = [process.execPath, join(HERE, 'meaningHost.mjs')]

/** Whether this server has search by meaning. @param {string[]} command */
async function isJoined(command) {
  const vault = await mkdtemp(join(tmpdir(), 'spacelink-meaning-'))
  const child = spawnServer(['--vault', vault, '--port', '0', '--host', '127.0.0.1', '--token', TOKEN, '--print-ready', '--accounts', ''], {
    stdio: ['pipe', 'pipe', 'pipe'],
    command,
  })
  try {
    const { ready } = await readReady(child)
    const about = /** @type {{ features?: string[] }} */ (await (await fetch(`${ready.url}api/vault`, { headers: { authorization: `Bearer ${TOKEN}` } })).json())
    return Boolean(about.features?.includes('meaning'))
  } finally {
    child.kill('SIGKILL')
    await exitOf(child)
    await rm(vault, { recursive: true, force: true })
  }
}

/**
 * What is under test first, and the reference after it when that is another one.
 * @returns {Promise<Engine[]>}
 */
export async function engines() {
  const under = serverCommand()
  const reference = [process.execPath, NODE_ENTRY]
  if (await isJoined(under)) {
    const itself = JSON.stringify(under) === JSON.stringify(reference)
    return [{ name: 'the server', command: under, joined: true }, ...(itself ? [] : [{ name: 'the Node server', command: reference, joined: true }])]
  }
  const node = { name: 'the Node engine', command: NODE_HOST, joined: false }
  const other = rustHost()
  return other ? [{ name: 'the Rust engine', command: other, joined: false }, node] : [node]
}

/** The program around the Rust engine, if one was named. */
export function rustHost() {
  const named = process.env.SPACELINK_MEANING_HOST?.trim()
  return named ? splitCommand(named) : null
}

/** Both engines by themselves, joined or not. */
export const HOSTS = [NODE_HOST, ...(rustHost() ? [/** @type {string[]} */ (rustHost())] : [])]

/** What a host says of each of these, in turn. @param {string[]} command @param {string} folder of the model @param {({ tokens: string } | { note: string })[]} questions @returns {Promise<any[]>} */
export async function ask(command, folder, questions) {
  // One that hangs is not to outlive the test.
  const child = spawn(command[0], [...command.slice(1), '--ask', folder], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 100_000, killSignal: 'SIGKILL' })
  /** @type {Buffer[]} */
  const said = []
  child.stdout.on('data', (chunk) => said.push(chunk))
  const over = new Promise((done, fail) => {
    child.once('error', fail)
    child.once('close', done)
  })
  child.stdin.on('error', () => {})
  child.stdin.end(questions.map((question) => `${JSON.stringify(question)}\n`).join(''))
  const code = await over
  const answers = Buffer.concat(said).toString('utf8').split('\n').filter(Boolean)
  if (code !== 0 || answers.length !== questions.length) {
    throw new Error(`${command.join(' ')} stopped (${code}) at ${JSON.stringify(questions[answers.length])?.slice(0, 500)}`)
  }
  return answers.map((answer) => JSON.parse(answer))
}

/**
 * Somebody who asks. `access` is what a list of rules says of each folder.
 * @typedef {{ kind: 'person' | 'ai', id: string, via: 'token' | 'account' | 'key' | 'app', access?: Record<string, string> }} Who
 */

/** @type {Who} */
export const OWNER = { kind: 'person', id: 'owner', via: 'token' }
/** An AI app on this PC: it has the owner's token, and says what it is. @type {Who} */
export const APP = { kind: 'ai', id: 'my-helper', via: 'app' }
/** @type {Who} */
export const ACCOUNT = { kind: 'person', id: 'dewi@example.com', via: 'account' }
const PASSWORD = 'a long enough password'

const rulesOf = (/** @type {Who} */ who) => (who.access ? Object.entries(who.access).map(([folder, access]) => ({ folder, access })) : null)

/**
 * @param {Engine} engine
 * @param {{ notes?: Record<string, string | Buffer>, model?: boolean, realModel?: string, keys?: Who[] }} [options]
 *   `model`: the files lie there already, as after a download long ago.
 *   `realModel`: the real one, from this folder, and the manifest the server has itself
 */
export async function pcWith(engine, { notes = {}, model = false, realModel, keys = [] } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'spacelink-meaning-'))
  const root = join(home, 'Notes')
  const dir = join(home, '.spacelink', 'meaning')
  const folder = join(dir, MODEL_ID)
  const manifest = join(home, 'manifest.json')
  const accounts = join(home, 'pc', 'accounts.json')
  const web = await modelServer()
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...(realModel ? {} : { SPACELINK_MEANING_MANIFEST: manifest }) }
  /** @type {Map<string, string>} */
  const tokens = new Map()
  /** @type {Set<{ kill: () => Promise<void> }>} */
  const running = new Set()

  /** @param {string} path @param {string | Buffer} text */
  const write = async (path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  await mkdir(root, { recursive: true })
  await mkdir(dirname(accounts), { recursive: true })
  for (const [path, text] of Object.entries(notes)) await write(path, text)

  /** @param {string} [base] where the files are said to be */
  const sayWhere = (base = web.base) =>
    writeFile(
      manifest,
      JSON.stringify({
        id: MODEL_ID,
        licence: 'MIT',
        from: 'huggingface.co',
        files: NAMES.map((name) => ({ name, bytes: MODEL[name].length, sha256: hashOf(MODEL[name]), url: `${base}/files/${name}` })),
      }),
    )
  await sayWhere()

  const putModel = async (/** @type {Partial<Record<string, Buffer>>} */ files = MODEL) => {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    for (const [name, content] of Object.entries(files)) if (content) await writeFile(join(folder, name), content)
  }
  if (model) await putModel()
  if (realModel) {
    const there = join(dir, REAL_MODEL_ID)
    await mkdir(there, { recursive: true, mode: 0o700 })
    // The same file under another name where the disk can do that: it is 64 MB.
    for (const name of NAMES) await link(join(realModel, name), join(there, name)).catch(() => copyFile(join(realModel, name), join(there, name)))
  }

  if (engine.joined && keys.length) {
    const entries = keys.map((who) => {
      const token = `slk_${hashOf(who.id).slice(0, 43)}`
      tokens.set(who.id, token)
      return { id: who.id, kind: who.kind, name: who.id, hash: hashOf(token), vault: root, ...(who.access ? { access: rulesOf(who) } : {}), createdAt: 1782200000000 }
    })
    await writeFile(join(home, 'pc', 'keys.json'), JSON.stringify({ version: 1, keys: entries }), { mode: 0o600 })
  }

  /** @param {{ wrap?: string[] }} [options] */
  async function open({ wrap = [] } = {}) {
    const args = engine.joined
      ? ['--vault', root, '--port', '0', '--host', '127.0.0.1', '--token', TOKEN, '--print-ready', '--accounts', accounts, '--dist', join(home, 'no-dist')]
      : ['--serve', root, dir]
    const child = spawnServer(args, { stdio: ['pipe', 'pipe', 'pipe'], command: engine.command, wrap, env })
    /** @type {Awaited<ReturnType<typeof readReady>>} */
    let started
    try {
      started = await readReady(child)
    } catch (error) {
      child.kill('SIGKILL')
      throw error
    }
    const base = String(started.ready.url).replace(/\/$/, '')

    /** @param {Who} who @returns {Promise<Record<string, string>>} */
    const credentials = async (who) => {
      if (!engine.joined) {
        const { access, ...actor } = who
        return { 'x-test-caller': JSON.stringify({ actor: { name: who.id, ...actor }, rules: rulesOf(who) }) }
      }
      if (who.via === 'key') return { authorization: `Bearer ${tokens.get(who.id)}` }
      if (who.via === 'app') return { authorization: `Bearer ${TOKEN}`, 'x-spacelink-actor': who.id, 'x-spacelink-actor-name': who.id }
      if (who.via === 'token') return { authorization: `Bearer ${TOKEN}` }
      if (!tokens.has(who.id)) {
        const answer = await fetch(`${base}/api/auth/login`, { method: 'POST', body: JSON.stringify({ email: who.id, password: PASSWORD }) })
        tokens.set(who.id, /** @type {{ token: string }} */ (await answer.json()).token)
      }
      return { authorization: `Bearer ${tokens.get(who.id)}` }
    }

    /** @param {Who} who */
    const as = (who) => {
      /** @param {string} path @param {RequestInit} [init] */
      const call = async (path, init = {}) => fetch(`${base}${path}`, { ...init, headers: { .../** @type {any} */ (init.headers ?? {}), ...(await credentials(who)) } })
      /** @param {string} path @param {RequestInit} [init] @returns {Promise<{ status: number, body: any }>} */
      const answer = async (path, init) => {
        const response = await call(path, init)
        const text = await response.text()
        try {
          return { status: response.status, body: JSON.parse(text) }
        } catch {
          throw new Error(`${path} answered ${response.status} and no JSON: ${text.slice(0, 500)}`)
        }
      }
      const ask = (/** @type {Record<string, unknown>} */ query) => new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))
      return {
        call,
        answer,
        state: async () => (await answer('/api/meaning')).body,
        turn: (/** @type {unknown} */ on) => answer('/api/meaning', { method: 'POST', body: JSON.stringify({ on }), headers: { 'content-type': 'application/json' } }),
        search: (/** @type {string} */ q, /** @type {number} */ limit = 200) => answer(`/api/meaning/search?${ask({ q, limit })}`),
        related: (/** @type {string} */ path, /** @type {number} */ limit = 200) => answer(`/api/meaning/related?${ask({ path, limit })}`),
      }
    }
    const owner = as(OWNER)
    const opened = {
      base,
      as,
      ...owner,
      stderr: started.stderr,
      pid: child.pid,
      /**
       * Wait until it says one of these, and hand back all of what it says.
       * @param {string[]} states @param {number} [timeoutMs]
       */
      becomes: async (states, timeoutMs = 30_000) => {
        const began = Date.now()
        let state = await owner.state()
        while (!states.includes(state.state) && Date.now() - began < timeoutMs) {
          await sleep(40)
          state = await owner.state()
        }
        if (!states.includes(state.state)) throw new Error(`not ${states.join(' or ')} after ${timeoutMs} ms but ${JSON.stringify(state)}`)
        return state
      },
      /** Everything found, once all the notes have been read. @param {string} q @param {number} [limit] @returns {Promise<any[]>} */
      hits: async (q, limit = 200) => whole(() => owner.search(q, limit)),
      /** @param {string} path @returns {Promise<any[]>} */
      near: async (path) => whole(() => owner.related(path)),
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

  return {
    home,
    root,
    dir,
    folder,
    web,
    write,
    sayWhere,
    putModel,
    /** @param {string} from @param {string} to */
    rename: (from, to) => rename(join(root, from), join(root, to)),
    /** @param {string} path */
    remove: (path) => rm(join(root, path)),
    /** What is in the model's folder, or null without one. @param {string} name */
    file: (name) => readFile(join(folder, name)).catch(() => null),
    open,
    /** `--get-meaning` and `--remove-meaning`. @param {'--get-meaning' | '--remove-meaning' | '--help'} what @returns {ReturnType<typeof runCli>} */
    command: (what) => {
      const child = spawnServer(engine.joined ? [what] : [what, dir], { stdio: ['ignore', 'pipe', 'pipe'], command: engine.command, env })
      const said = { out: '', err: '' }
      child.stdout?.on('data', (chunk) => (said.out += String(chunk)))
      child.stderr?.on('data', (chunk) => (said.err += String(chunk)))
      return new Promise((done, fail) => {
        child.once('error', fail)
        child.once('close', (code) => done({ code, ...said }))
      })
    },
    /** An account on this vault, where the engine has a server around it. @param {Who} who @param {string} [vault] */
    addAccount: async (who, vault = root) => {
      if (!engine.joined) return
      const child = spawnServer(['--accounts', accounts, '--vault', vault, '--add-account', who.id, '--password', PASSWORD], { stdio: 'ignore', command: engine.command, env })
      if ((await exitOf(child, 30_000)) !== 0) throw new Error(`no account for ${who.id}`)
    },
    close: async () => {
      for (const server of [...running]) await server.kill()
      await web.close()
      // A test may have taken the rights to it away.
      if (existsSync(folder)) await chmod(folder, 0o700)
      await rm(home, { recursive: true, force: true })
    },
  }
}

/** @typedef {Awaited<ReturnType<typeof pcWith>>} Pc */

/**
 * Asked again until the answer is of all the notes.
 * @param {() => Promise<{ status: number, body: any }>} question
 */
async function whole(question) {
  for (const began = Date.now(); ; await sleep(50)) {
    const { status, body } = await question()
    if (status !== 200) throw new Error(`answered ${status}: ${JSON.stringify(body)}`)
    if (body.complete) return body.hits
    if (Date.now() - began > 60_000) throw new Error('still not all of the notes after a minute')
  }
}
