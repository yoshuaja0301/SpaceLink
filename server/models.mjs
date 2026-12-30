// @ts-check
/**
 * The AI models this server may ask: which are connected, who may use them, what
 * may leave for them, and what they have been used for.
 *
 * There is no other way to a model. Nothing else holds a key, speaks to a service
 * or counts, so nothing else can forget the limit, or who may ask.
 *
 * Two files beside the accounts: one with the connections and their keys, which
 * only the owner of the server changes, and one with what was used each day. A key
 * is in no answer, no error and no line of the log. The settings are looked at
 * again with every request, so what a command or another server changes counts here
 * at once, and ends what is running.
 * `crates/spacelink-server/src/models.rs` is the same in Rust.
 */
import { randomBytes, randomInt } from 'node:crypto'
import { readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { can, keyOf } from './access.mjs'
import { holdingFile, isBlank, realFile, shortText, writePrivately } from './accounts.mjs'
import { lookedUp, onThisComputer, typedAddress, writtenIp } from './address.mjs'
import {
  earlierOf, endingOf, INSTRUCTIONS, isAnswer, judgeOf, messageFor, questionOf, readPassage, Scanner, SCHEMA, tokens,
} from './ask.mjs'
import {
  askOnce, canOf, converse, entriesOf, headersFor, KINDS, listFor, modelsOf, MOST_MODELS, recordingFor, runsElsewhere, sentenceFor, SERVICES, statusOf,
  TIMES, Trouble, withPatience, writtenDown,
} from './modelKinds.mjs'
import { VaultNotFoundError, VaultPathError } from './vaultStore.mjs'

/** @typedef {import('./access.mjs').Rule} Rule */
/** @typedef {import('./access.mjs').Rules} Rules */
/** @typedef {import('./ask.mjs').Passage} Passage */
/** @typedef {import('./modelKinds.mjs').Kind} Kind */
/** @typedef {import('./modelKinds.mjs').Why} Why */
/** @typedef {import('./modelKinds.mjs').Part} Part */
/** @typedef {import('./modelKinds.mjs').Model} Model */
/** @typedef {import('./modelKinds.mjs').Usual} Usual */
/** @typedef {import('node:http').IncomingMessage} Request */
/** @typedef {import('node:http').ServerResponse} Response */
/** @typedef {{ actor: import('./access.mjs').Actor, rules: Rules }} Caller */
/** @typedef {{ store: import('./vaultStore.mjs').VaultStore }} Context */
/** What a model is used for: questions, pictures, recordings. @typedef {'answer' | 'look' | 'listen'} UseName */

/** @type {readonly UseName[]} */
const USES = ['answer', 'look', 'listen']
const USE_WORDS = { answer: 'answers', look: 'pictures', listen: 'recordings' }

/** A request that is refused, with the sentence for whoever made it. */
export class Refusal extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {Record<string, unknown>} [more] said beside it
   * @param {Record<string, string>} [headers]
   */
  constructor(status, message, more = {}, headers = {}) {
    super(message)
    this.status = status
    this.more = more
    this.headers = headers
  }
}

/** A model that did not answer: one word for a program, and a sentence for people. */
export class ModelError extends Error {
  /** @param {Why} why @param {string} message */
  constructor(why, message) {
    super(message)
    this.name = 'ModelError'
    this.why = why
    this.status = 502
  }
}

const OWNER_ONLY = 'Only the owner of this server can connect AI models.'
const NO_CONNECTION = 'There is no such connection.'
const CHANGED_MEANWHILE = 'This connection was changed meanwhile. Look at it once more.'
const OWNER_ASKS = 'Only the owner of this server can ask a model here.'
const NOT_FOR_AIS = 'AI apps do not use the models of this server. The tool recall gives the passages.'
const LIMIT_REACHED = 'The limit for today is reached. The owner of this server can change it.'
const TOO_MANY = 'Too many questions are being answered. Try again in a moment.'
const HAVE_CHANGED = 'These notes have changed or are not there. Ask again.'
const AT_OLLAMA =
  'This model does not run in your network any more, but at Ollama. The owner of this server can allow that under Settings, AI models.'
const WHICH_KIND = 'Say which kind: claude, openai, gemini or own.'
const NO_KEY = 'That does not look like a key. Copy it once more, whole.'
const NO_FIELDS = 'Send uses, who, keep, keepAdd, keepRemove, keepHidden, limit or hours.'
const NONE_CONNECTED = 'No AI model is connected.'
const ADDRESS_SAYS = {
  form: 'Write the address like http://192.168.1.20:11434.',
  place: 'Only an address on this computer or in your own network can be used here, such as http://127.0.0.1:11434 or http://192.168.1.20:11434.',
}

const WINDOWS = [4096, 8192, 16384, 32768, 131072]
const MOST_CONNECTIONS = 8
const MOST_FOLDERS = 100
const LONGEST_FOLDER = 1000
const LONGEST_NAME = 60
const LONGEST_MODEL = 200
const LARGEST_BODY = 64 * 1024
/** What a program at home says of one model: a few lines matter, and its licence comes along. */
const LARGEST_SHOW = 1024 * 1024
const MOST_PASSAGES = 24
/** At once: questions of all and of one person, and beside them pictures and recordings. */
const MOST_ANSWERS = 4
const MOST_OF_ONE = 2
const MOST_OTHERS = 2
const MOST_PICTURES = 20
const LARGEST_PICTURE = 7 * 1024 * 1024
/** Of all pictures of one request, and of one recording. */
const LARGEST_SENT = 14 * 1024 * 1024
/** What a picture is taken for where nobody says it: about what the services count for a large one. */
const TOKENS_OF_A_PICTURE = 1500
const LIST_IS_GOOD_MS = 10 * 60_000
/** Without a word for this long, some proxies take a connection for a dead one. */
const SIGN_OF_LIFE_MS = 15_000
const DAY_MS = 86_400_000

const isObject = (/** @type {unknown} */ value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (/** @type {unknown} */ value, /** @type {number} */ most) => typeof value === 'string' && value !== '' && [...value].length <= most
const isPlace = (/** @type {unknown} */ value) => Number.isSafeInteger(value) && Number(value) >= 1
// eslint-disable-next-line no-control-regex
const isModel = (/** @type {unknown} */ value) => isText(value, LONGEST_MODEL) && !/[\u0000-\u001f\u007f-\u009f]/.test(String(value))
const dayOf = (/** @type {number} */ time) => new Date(time).toISOString().slice(0, 10)

/* ------------------------------------------------------------ the settings */

/**
 * @typedef {object} Connection
 * @property {string} id
 * @property {Kind} kind
 * @property {string} name
 * @property {string | null} key
 * @property {string | null} added
 * @property {string | null} address of a program at home, as it is kept
 * @property {number} window how much it reads at once, in tokens
 * @property {{ ip: string, model: string } | null} keptTo where on another PC, and to which
 *   model, the owner allowed everything to be sent
 */
/** `outside`: it leaves the house. `effort`: it can be told to think less. @typedef {{ connection: string, model: string, outside: boolean, effort: boolean }} Use */
/**
 * @typedef {object} Settings
 * @property {Connection[]} connections
 * @property {Record<UseName, Use | null>} uses
 * @property {'owner' | 'everyone'} who
 * @property {unknown} keep the folders that never leave. No list at all keeps everything
 * @property {boolean} keepHidden
 * @property {number | null} limit tokens a day
 * @property {number | null} hours of recordings a day
 */

/** What a file that is not there counts as. */
const fresh = () => ({
  version: 1, connections: /** @type {any[]} */ ([]), uses: /** @type {Record<UseName, any>} */ ({ answer: null, look: null, listen: null }), who: 'owner',
  keep: /** @type {any} */ ([]), keepHidden: true, limit: /** @type {number | null} */ (300000), hours: /** @type {number | null} */ (3),
})

/** The file is there and nobody can tell what it says. Then no model is used. */
class Unreadable extends Refusal {
  /** @param {string} file */
  constructor(file) {
    super(409, `The file ${basename(file)} cannot be read, so no AI model is used. It is in ${dirname(resolve(file))}.`)
  }
}

/** @param {string} file @returns {Promise<any>} null when there is none */
async function loadSettings(file) {
  const text = await readFile(file, 'utf8').catch((error) => {
    if (error?.code === 'ENOENT') return null
    throw new Unreadable(file)
  })
  if (text === null) return null
  const said = readJson(text)
  // One of a newer version may mean something else by the same words.
  if (!isObject(said) || typeof said.version !== 'number' || said.version > 1 || !Array.isArray(said.connections)) throw new Unreadable(file)
  return said
}

/** @param {string} text @returns {any} undefined for what is none */
function readJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** An entry as the rest knows it, or null for one that makes no sense here. @param {any} entry @returns {Connection | null} */
function connectionOf(entry) {
  if (!isObject(entry) || typeof entry.id !== 'string' || entry.id === '' || !KINDS.includes(entry.kind)) return null
  const { id, kind, name, key, added, keptTo } = entry
  const isOwn = kind === 'own'
  const address = isOwn ? typedAddress(entry.address).kept : null
  return {
    id, kind, address,
    name: (typeof name === 'string' && shortText(name, LONGEST_NAME)) || usualName(kind, address),
    // Anything else would not even get into a request.
    key: typeof key === 'string' && /^[\x21-\x7e]+$/.test(key) ? key : null,
    added: typeof added === 'string' ? added : null,
    window: WINDOWS.includes(entry.window) ? entry.window : WINDOWS[0],
    keptTo: isOwn && typeof keptTo?.ip === 'string' && typeof keptTo.model === 'string' ? { ip: keptTo.ip, model: keptTo.model } : null,
  }
}

/** @param {any} said @returns {Settings} */
function settingsOf(said) {
  /** @type {Map<string, Connection>} */
  const connections = new Map()
  for (const entry of said.connections) {
    const connection = connectionOf(entry)
    if (connection && !connections.has(connection.id)) connections.set(connection.id, connection)
  }
  const use = (/** @type {UseName} */ name) => {
    const { connection: id, model, outside, effort } = said.uses?.[name] ?? {}
    const connection = connections.get(id)
    if (!connection || !isModel(model)) return null
    return { connection: id, model, outside: connection.kind !== 'own' || outside === true, effort: effort === true }
  }
  const number = (/** @type {unknown} */ value, /** @type {number | null} */ usual) =>
    value === null || (typeof value === 'number' && value >= 0) ? value : usual
  const { limit, hours } = fresh()
  return {
    connections: [...connections.values()],
    uses: { answer: use('answer'), look: use('look'), listen: use('listen') },
    who: said.who === 'everyone' ? 'everyone' : 'owner',
    keep: said.keep ?? [],
    keepHidden: said.keepHidden !== false,
    limit: number(said.limit, limit),
    hours: number(said.hours, hours),
  }
}

const USUAL_NAME = 'Program at '

/** @param {Kind} kind @param {string | null} address */
function usualName(kind, address) {
  if (kind !== 'own') return SERVICES[kind].service
  const host = address && typedAddress(address)
  return USUAL_NAME + (host && host.kept !== null ? host.host : 'home')
}

/** The usual name, with a number behind it when somebody has it. @param {Kind} kind @param {string | null} address @param {string[]} taken */
function freeName(kind, address, taken) {
  const name = usualName(kind, address)
  for (let count = 1; ; count += 1) {
    const free = count === 1 ? name : `${name} ${count}`
    if (!taken.includes(free)) return free
  }
}

/* ------------------------------------------------------------ what may leave */

const withoutSlashes = (/** @type {string} */ folder) => folder.replace(/^[\\/]+|[\\/]+$/g, '')
const byBytes = (/** @type {string} */ a, /** @type {string} */ b) => Buffer.compare(Buffer.from(a), Buffer.from(b))

/**
 * The folders that are hidden from an AI. Who hid one from an AI app has said what
 * no AI is to see, and a new kind of AI does not change that.
 *
 * What a list says about everything it does not name is about that app, and not
 * about a folder. `''` is among them when a rule cannot be read: somebody wanted to
 * keep something back, and nobody knows what.
 * @param {{ kind: unknown, access: unknown }[]} entries of the file with the keys and rules, of every kind
 * @param {string[]} [more] folders hidden elsewhere
 * @returns {string[]} each once, as it was written first
 */
export function hiddenFrom(entries, more = []) {
  /** @type {Map<string, string>} */
  const found = new Map()
  const add = (/** @type {unknown} */ folder) => {
    const key = keyOf(folder)
    if (key === null) found.set('', '')
    else if (key !== '' && !found.has(key)) found.set(key, withoutSlashes(String(folder)))
  }
  for (const folder of more) add(folder)
  for (const { kind, access } of entries) {
    if (kind === 'person' || access === null || access === undefined) continue
    for (const rule of Array.isArray(access) ? access : [null]) {
      // A word nobody knows here may mean less than any that is known.
      if (keyOf(rule?.folder) === null || !['read', 'propose', 'write'].includes(rule.access)) add(rule?.folder)
    }
  }
  return [...found].sort(([a], [b]) => byBytes(a, b)).map(([, folder]) => folder)
}

/** The rules somebody would have who may see everything but these folders. @param {unknown} folders @returns {Rule[]} */
function allBut(folders) {
  /** @type {Rule[]} */
  const rules = [{ folder: '', access: 'write' }]
  if (!Array.isArray(folders)) return [{ folder: '', access: 'none' }]
  for (const folder of folders) rules.push({ folder: typeof folder === 'string' ? folder : '', access: 'none' })
  return rules
}

/**
 * What never leaves, as rules.
 * @param {{ keep: unknown, keepHidden: boolean, hidden: string[], all?: boolean }} kept
 *   `all`: it goes to a program on this computer, or to one the owner allowed it for
 */
export function keptRules({ keep, keepHidden, hidden, all = false }) {
  if (all) return allBut([])
  return allBut(Array.isArray(keep) ? [...keep, ...(keepHidden ? hidden : [])] : keep)
}

/** @param {Rule[]} rules as `keptRules` gives them @param {string} path */
export const leaves = (rules, path) => can(rules, 'ai', path, 'read')

/** Whether one folder of the owner's list holds a path back. @param {string} folder @param {string} path */
const holds = (folder, path) => !leaves(allBut([folder]), path)

/**
 * What has to be on the owner's list as well before a file gets another name: what
 * is held back stays so when its folder is called something else.
 *
 * Nobody says that a folder is renamed, as its files come one after the other. So a
 * new folder in which nothing else lies takes the place of the old one. Only the
 * owner takes something out of what is held back, to where other notes are.
 * @param {{ held: unknown[], from: string, to: string, files: string[], byOwner: boolean }} move
 *   `held`: the owner's list, and what is hidden while that counts. `files`: those of the vault
 * @returns {string[]}
 */
export function movedWith({ held, from, to, files, byOwner }) {
  const rules = allBut(held)
  const isThere = (/** @type {string} */ path) => files.some((file) => keyOf(file) === keyOf(path))
  if (leaves(rules, from) || !leaves(rules, to) || !isThere(from) || isThere(to)) return []

  // The folders that may have got another name, the outermost first.
  const [old, now] = [from, to].map((path) => path.split('/'))
  /** @type {{ was: string[], is: string }[]} */
  const renamed = []
  for (let end = 1; end < Math.min(old.length, now.length) && (end === 1 || old.at(-end) === now.at(-end)); end += 1) {
    const [was, is] = [old, now].map((names) => names.slice(0, -end))
    // One that goes up leaves that behind which held it.
    if (!`${keyOf(was.join('/'))}/`.startsWith(`${keyOf(is.join('/'))}/`)) renamed.unshift({ was, is: is.join('/') })
  }
  const strangers = files.filter((file) => leaves(rules, file))
  /** @type {Map<string | null, string>} */
  const more = new Map()
  let isItself = false
  for (const folder of held) {
    if (typeof folder !== 'string' || !holds(folder, from)) continue
    isItself ||= [from, from.replace(/\.md$/i, '')].some((name) => keyOf(name) === keyOf(folder))
    const names = withoutSlashes(folder).split(/[\\/]+/)
    const places = renamed.map(({ was, is }) => [is, ...names.slice(was.length)].join('/'))
    const place = places.find((path) => holds(path, to) && !strangers.some((file) => holds(path, file)))
    if (place !== undefined && !more.has(keyOf(place))) more.set(keyOf(place), place)
  }
  if (more.size === 0 && (isItself || !byOwner)) return [to]
  return [...more.values()]
}

/**
 * Whether everything may go to a program at home: it is on this computer, or the
 * owner allowed it for this very model at this very address.
 * @param {{ ip: string, model: string, keptTo: any }} about
 */
export function isTrusted({ ip, model, keptTo }) {
  if (onThisComputer(ip)) return true
  return typeof keptTo?.ip === 'string' && writtenIp(keptTo.ip) === writtenIp(ip) && keptTo.model === model
}

/**
 * Where the services are, for a test: a server on this computer that stands in for
 * them. Null when what is said is anything else. Then none is asked at all, as going
 * on with the real ones is the opposite of what was asked for.
 * @param {string | undefined} at
 * @returns {string | null | undefined} undefined: nothing was said, so the real ones
 */
export function standIn(at) {
  if (at === undefined) return undefined
  return /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(at) ? at.replace(/\/$/, '') : null
}

/* ------------------------------------------------------------ what was used */

/**
 * What was used on one day, by one person through one connection.
 * @typedef {{
 *   connection: string, service: string, outside: boolean, use: UseName, who: string,
 *   asked: number, read: number, written: number, seconds?: number,
 * }} Row
 */
/** @typedef {Record<string, Row[]>} Days */

const DAYS_KEPT = 62
const DAYS_IN_AVERAGE = 31
/** What a question comes to before there was one: with it the limit is said in questions. */
const USUAL_TOKENS = 6500

/** Put a row to those that are the same but for the numbers. @param {Row[]} rows @param {Row} row @param {(keyof Row)[]} same */
function addTo(rows, row, same) {
  // In the file there may be anything, and one odd row must not keep all others out of it.
  const found = rows.find((one) => isObject(one) && same.every((field) => one[field] === row[field]))
  if (!found) {
    rows.push({ ...row })
    return
  }
  const number = (/** @type {unknown} */ value) => (typeof value === 'number' && value > 0 ? value : 0)
  found.asked = number(found.asked) + row.asked
  found.read = number(found.read) + row.read
  found.written = number(found.written) + row.written
  if (row.seconds !== undefined) found.seconds = number(found.seconds) + row.seconds
}
/** @type {(keyof Row)[]} */
const FOR_THE_FILE = ['connection', 'service', 'outside', 'use', 'who']
/** @type {(keyof Row)[]} */
const FOR_THE_OWNER = ['service', 'outside', 'use', 'who']

/**
 * The book of what was used. What is new is put to what the file says by then, so
 * two servers of one person both count in it.
 * @param {{ file: string, now: () => number, every?: number }} about `every`: how long at least between two times it is written
 */
export function createBook({ file, now, every = 5000 }) {
  /** @type {{ of: string, days: Days }} */
  let read = { of: '', days: {} }
  /** What the file does not have yet. @type {Days} */
  let news = {}
  let writtenAt = -Infinity
  /** @type {NodeJS.Timeout | null} */
  let timer = null
  /** One after the other: read in the middle of writing, a row would count twice. @type {Promise<unknown>} */
  let last = Promise.resolve()

  /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  function inTurn(work) {
    const done = last.then(work)
    last = done.catch(() => {})
    return done
  }

  /** @returns {Promise<any>} */
  async function load() {
    const text = await readFile(file, 'utf8').catch((error) => (error?.code === 'ENOENT' ? null : ''))
    if (text === null) return { version: 1, days: {} }
    const said = readJson(text)
    if (isObject(said) && isObject(said.days) && !(said.version > 1)) return said
    // Kept, for whoever can still make something of it.
    await rename(file, join(dirname(file), 'models-use.broken.json')).catch(() => {})
    return { version: 1, days: {} }
  }

  /** @param {any} said @returns {Days} */
  function daysOf(said) {
    /** @type {Days} */
    const days = {}
    for (const [day, rows] of Object.entries(said.days)) {
      if (/^\d{4}-\d\d-\d\d$/.test(day) && Array.isArray(rows)) days[day] = rows.filter((row) => isObject(row) && USES.includes(row.use))
    }
    return days
  }

  async function look() {
    const info = await stat(file, { bigint: true }).catch(() => null)
    const of = info ? `${info.mtimeNs} ${info.size} ${info.ino}` : 'none'
    if (of !== read.of) read = { of, days: daysOf(await load()) }
  }

  /** @returns {Promise<Days>} with what is not in the file yet */
  const days = () =>
    inTurn(async () => {
      await look()
      const all = structuredClone(read.days)
      for (const [day, rows] of Object.entries(news)) for (const row of rows) addTo((all[day] ??= []), row, FOR_THE_FILE)
      return all
    })

  const write = () =>
    inTurn(async () => {
      if (Object.keys(news).length === 0) return
      await holdingFile(file, async () => {
        const said = await load()
        for (const [day, rows] of Object.entries(news)) {
          if (!Array.isArray(said.days[day])) said.days[day] = []
          for (const row of rows) addTo(said.days[day], row, FOR_THE_FILE)
        }
        const oldest = dayOf(now() - (DAYS_KEPT - 1) * DAY_MS)
        said.days = Object.fromEntries(Object.entries(said.days).filter(([day]) => day >= oldest).sort(([a], [b]) => (a < b ? -1 : 1)))
        const taken = news
        news = {}
        await writePrivately(file, said).catch((error) => {
          for (const [day, rows] of Object.entries(news)) for (const row of rows) addTo((taken[day] ??= []), row, FOR_THE_FILE)
          news = taken
          throw error
        })
      })
    })

  function soon() {
    timer ??= setTimeout(() => {
      timer = null
      writtenAt = Date.now()
      // A disk that is full now may not be so later: with the next one that is counted it is tried again.
      void write().catch(() => {})
    }, Math.max(0, writtenAt + every - Date.now()))
    timer.unref()
  }

  return {
    days,
    /** @param {string} day @param {Row} row */
    add(day, row) {
      if (row.asked + row.read + row.written + (row.seconds ?? 0) === 0) return
      addTo((news[day] ??= []), row, FOR_THE_FILE)
      soon()
    },
    /** @returns {Promise<{ used: number, heard: number }>} today, outside: tokens, and seconds of recordings */
    async today() {
      const rows = ((await days())[dayOf(now())] ?? []).filter(({ outside }) => outside === true)
      const sum = (/** @type {Row[]} */ some, /** @type {(row: Row) => number | undefined} */ what) => some.reduce((all, row) => all + (Number(what(row)) || 0), 0)
      const heard = rows.filter(({ use }) => use === 'listen')
      const others = rows.filter(({ use }) => use !== 'listen')
      return { used: sum(others, ({ read }) => read) + sum(others, ({ written }) => written), heard: sum(heard, ({ seconds }) => seconds) }
    },
    /** What a question comes to, in tokens. */
    async average() {
      const oldest = dayOf(now() - (DAYS_IN_AVERAGE - 1) * DAY_MS)
      let [asked, used] = [0, 0]
      for (const [day, rows] of Object.entries(await days())) {
        for (const row of rows) {
          if (day < oldest || row.use !== 'answer' || row.outside !== true) continue
          asked += Number(row.asked) || 0
          used += (Number(row.read) || 0) + (Number(row.written) || 0)
        }
      }
      return asked === 0 ? USUAL_TOKENS : Math.round(used / asked)
    },
    /** The newest day first. @param {number} count of days */
    async rows(count) {
      const [newest, oldest] = [dayOf(now()), dayOf(now() - (count - 1) * DAY_MS)]
      const found = Object.entries(await days()).filter(([day]) => day >= oldest && day <= newest).sort(([a], [b]) => (a < b ? 1 : -1))
      return found.flatMap(([day, all]) => {
        /** @type {Row[]} */
        const rows = []
        for (const row of all) addTo(rows, row, FOR_THE_OWNER)
        return rows.map(({ service, outside, use, who, asked, read: tokensRead, written, seconds }) => ({
          day, service, outside, use, who, asked, read: tokensRead, written, ...(use === 'listen' ? { seconds: seconds ?? 0 } : {}),
        }))
      })
    },
    /** Write down what is left. */
    async close() {
      if (timer) clearTimeout(timer)
      timer = null
      await write()
    },
  }
}

/* ------------------------------------------------------------ requests and answers */

/** @param {Response} response @param {number} status @param {unknown} body @param {Record<string, string>} [headers] */
function sendJson(response, status, body, headers = {}) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  })
  response.end(payload)
}

/** What was sent, which has to be a JSON object. Nothing at all counts as an empty one. @param {Request} request @returns {Promise<Record<string, any>>} */
async function readBody(request) {
  const text = await new Promise((done, failed) => {
    /** @type {Buffer[]} */
    const chunks = []
    let length = 0
    const take = (/** @type {Buffer} */ chunk) => {
      length += chunk.length
      if (length <= LARGEST_BODY) {
        chunks.push(chunk)
        return
      }
      request.off('data', take)
      request.pause()
      // The rest of it is still on the connection, where the next request would begin.
      failed(new Refusal(413, 'That request is too large.', {}, { connection: 'close' }))
    }
    request.on('data', take)
    request.on('end', () => done(Buffer.concat(chunks).toString('utf8')))
    request.on('error', failed)
  })
  if (text === '') return {}
  const said = readJson(text)
  if (said === undefined) throw new Refusal(400, 'The request body is not valid JSON.')
  if (!isObject(said)) throw new Refusal(400, 'The request body must be a JSON object.')
  return said
}

/** Whose rules they are: nobody but a person or an AI has any. @param {Caller} caller */
const ruled = ({ actor }) => (actor.kind === 'person' ? 'person' : 'ai')
/** @param {Caller} caller */
export const isOwner = ({ actor }) => actor.kind === 'person' && actor.id === 'owner' && actor.via === 'token'

/**
 * A key that somebody copied, without what came along at its ends.
 * @param {unknown} typed
 * @param {boolean} isNeeded
 * @returns {string | null}
 */
function keyTyped(typed, isNeeded) {
  const key = typeof typed === 'string' ? typed.trim() : typed
  if (!isNeeded && (key === undefined || key === null || key === '')) return null
  if (typeof key !== 'string' || !/^[\x21-\x7e]{8,512}$/.test(key)) throw new Refusal(400, NO_KEY)
  return key
}

/** @param {unknown} typed */
function windowTyped(typed) {
  if (typed === undefined || typed === null) return WINDOWS[0]
  if (!WINDOWS.includes(/** @type {number} */ (typed))) throw new Refusal(400, 'window must be 4096, 8192, 16384, 32768 or 131072.')
  return /** @type {number} */ (typed)
}

/** @param {unknown} typed */
const nameTyped = (typed) => (typeof typed === 'string' && !isBlank(typed) ? shortText(typed, LONGEST_NAME) : '')

/** The list of a service or a program, or nothing when that is none. @param {Kind} kind @param {any} said */
function listIn(kind, said) {
  if (!isObject(said)) return null
  const list = kind === 'gemini' ? said.models : said.data
  // This one leaves out what is empty.
  return Array.isArray(list) || list === null || (kind === 'gemini' && list === undefined && !('error' in said)) ? said : null
}

/**
 * @typedef {object} Job something a model is doing now
 * @property {UseName | 'try'} use
 * @property {Connection} connection as it was when it began
 * @property {string} model
 * @property {boolean} outside
 * @property {boolean} effort
 * @property {boolean} trusted what is kept was sent too, as the owner had allowed it
 * @property {string} who
 * @property {boolean} owner
 * @property {Caller} caller
 * @property {string} day it began on
 * @property {AbortController} stopping
 */
/** Where a program at home is, and what it says of the model. @typedef {{ ip: string | null, trusted: boolean, here: boolean, outside: boolean, trouble: Trouble | null }} Found */

/**
 * @param {object} options
 * @param {string | null} [options.file] the settings; null: there are no models, and nobody can connect one
 * @param {string} [options.useFile] beside it, when it is not said
 * @param {() => Promise<{ kind: unknown, access: unknown }[]>} [options.rulesMade] what every entry of the file with the keys and rules says
 * @param {(context: any) => Promise<{ rules: Rules, kind: 'person' | 'ai' }[]>} [options.readers] everybody with rules who comes into this vault
 * @param {() => void} [options.refuseChange] throws when nothing may be changed any more
 * @param {() => number} [options.now]
 * @param {string | undefined} [options.at] where a server stands in for the services
 * @param {import('./address.mjs').Lookup} [options.lookUp]
 * @param {typeof TIMES} [options.times]
 * @param {number} [options.look] how often the settings are looked at while a model answers
 * @param {(line: string) => void} [options.log]
 */
export function createModels({
  file = null,
  useFile = file === null ? '' : join(dirname(resolve(file)), 'models-use.json'),
  rulesMade = async () => [],
  readers = async () => [],
  refuseChange = () => {},
  now = Date.now,
  at = process.env.SPACELINK_MODELS_AT,
  lookUp,
  times = TIMES,
  look = 500,
  log = (line) => void process.stderr.write(`${line}\n`),
} = {}) {
  const book = createBook({ file: useFile, now })
  const instead = standIn(at)
  /** @type {Set<Job>} */
  const jobs = new Set()
  /** What was learnt of the models of a connection by asking them. @type {Map<string, Map<string, import('./modelKinds.mjs').Learnt>>} */
  const learnt = new Map()
  /** @type {Map<string, { until: number, models: Model[], usual: Usual }>} */
  const lists = new Map()

  /* ---------------------------------------------------------- the settings, as they are now */

  const nothing = settingsOf(fresh())
  /** @type {{ of: string, settings: Settings, broken: Unreadable | null }} */
  let known = { of: 'none', settings: nothing, broken: null }
  /** @type {Promise<unknown>} */
  let looking = Promise.resolve()

  /** One look after the other: an older one that ends last would bring back what has gone. @returns {Promise<typeof known>} */
  function current() {
    const looked = looking.then(async () => {
      if (file === null) return known
      const info = await stat(file, { bigint: true }).catch((error) => (error?.code === 'ENOENT' ? null : undefined))
      const of = info ? `${info.mtimeNs} ${info.size} ${info.ino}` : info === null ? 'none' : 'unknown'
      if (of === known.of && of !== 'unknown') return known
      try {
        known = { of, settings: settingsOf((await loadSettings(file)) ?? fresh()), broken: null }
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error
        known = { of, settings: nothing, broken: error }
      }
      endOld()
      return known
    })
    looking = looked.catch(() => {})
    return looked
  }

  /** End what began under settings that no longer hold. */
  function endOld() {
    const { connections, uses, who } = known.settings
    for (const job of jobs) {
      const connection = connections.find(({ id }) => id === job.connection.id)
      const isSame = connection && connection.key === job.connection.key && connection.address === job.connection.address
      const isAllowed = !job.trusted || !job.connection.keptTo || Boolean(connection?.keptTo)
      const use = job.use === 'try' ? job : uses[job.use]
      const isUsed = job.use === 'try' || (use?.connection === job.connection.id && use.model === job.model && use.outside === job.outside)
      if (!isSame || !isAllowed || !isUsed || !(job.owner || who === 'everyone')) job.stopping.abort()
    }
  }

  /** @param {string} id */
  function endOn(id) {
    for (const job of jobs) if (job.connection.id === id) job.stopping.abort()
    learnt.delete(id)
    lists.delete(id)
  }

  // A command can take the keys away while a model answers, and nobody else would tell.
  /** @type {NodeJS.Timeout | null} */
  let watching = null
  function watch() {
    if (jobs.size > 0) watching ??= setInterval(() => void current().catch(() => {}), look).unref()
    else if (watching) {
      clearInterval(watching)
      watching = null
    }
  }

  /**
   * Change the file, whole or not at all. What this version does not know in it stays.
   * @param {(said: ReturnType<typeof fresh>, settings: Settings) => void | Promise<void>} work
   * @param {string} [failed] what to say when it cannot be written
   */
  async function change(work, failed = 'The settings were not kept') {
    const settingsFile = /** @type {string} */ (file)
    let isOurs = false
    try {
      await holdingFile(settingsFile, async () => {
        const before = await loadSettings(settingsFile)
        const said = { ...fresh(), ...before }
        said.uses = { ...fresh().uses, ...(isObject(before?.uses) ? before.uses : {}) }
        isOurs = true
        await work(said, settingsOf(said))
        isOurs = false
        await writePrivately(settingsFile, said)
        await removeLeft(settingsFile).catch(() => {}) // This one was kept all the same.
      })
    } catch (error) {
      if (isOurs || error instanceof Refusal) throw error
      throw new Refusal(500, `${failed}: ${/** @type {any} */ (error)?.code ?? 'unknown'}.`)
    }
    await current()
  }

  /** As the entry stands in the file. @param {{ connections: any[] }} said @param {string} id */
  const entryOf = (said, id) => said.connections.find((one) => connectionOf(one)?.id === id)

  /* ---------------------------------------------------------- who, and what leaves */

  /** @param {Caller} caller @param {typeof known} state @param {UseName} use @returns {Refusal | null} */
  function whoMay(caller, { settings, broken }, use) {
    if (caller.actor.kind !== 'person') return new Refusal(403, NOT_FOR_AIS)
    const owner = isOwner(caller)
    // Where the file cannot be read nobody knows whom the owner let in, and there is nothing to ask either.
    if (!owner && !broken && settings.who !== 'everyone') return new Refusal(403, OWNER_ASKS)
    if (owner && broken) return broken
    return !owner && broken ? noneOn(use) : null
  }
  const noneOn = (/** @type {UseName} */ use) => new Refusal(409, `No AI model is turned on for ${USE_WORDS[use]}.`)

  /** @param {Settings} settings @param {UseName} use @returns {Promise<Refusal | null>} */
  async function overLimit({ uses, limit, hours }, use) {
    if (!uses[use]?.outside) return null
    const { used, heard } = await book.today()
    const more = { why: 'limit', until: `${dayOf(now() + DAY_MS)}T00:00:00Z` }
    if (use === 'listen') {
      return hours !== null && heard >= hours * 3600 ? new Refusal(429, `Today's ${hours} ${hours === 1 ? 'hour' : 'hours'} of recordings are used up.`, more) : null
    }
    return limit !== null && used >= limit ? new Refusal(429, LIMIT_REACHED, more) : null
  }

  const hiddenNow = async () => hiddenFrom(await rulesMade())

  /** @param {Settings} settings @param {boolean} all */
  const keptNow = async ({ keep, keepHidden }, all) => keptRules({ keep, keepHidden, all, hidden: all ? [] : await hiddenNow() })

  /**
   * Before a file gets another name: what is held back under the old one is so under
   * the new one too, from the first moment on. The old name stays on the list, as
   * another vault may have such a folder.
   * @param {{ from: string, to: string, byOwner: boolean, list: (sees: { file: (path: string) => boolean, folder: (path: string) => boolean }) => Promise<{ path: string }[]> }} move
   *   `list`: the files of the vault
   * @returns {Promise<boolean>} whether the list had to be changed
   */
  async function follow({ from, to, byOwner, list }) {
    const { of, settings, broken } = await current()
    // Without a file there is no list, and by one that cannot be read nothing is sent.
    if (of === 'none' || broken) return false
    const hidden = settings.keepHidden ? await hiddenNow().catch(() => []) : []
    const held = (/** @type {unknown} */ keep) => (Array.isArray(keep) ? [...keep, ...hidden] : [null])
    const rules = allBut(held(settings.keep))
    if (leaves(rules, from) || !leaves(rules, to)) return false
    // Nothing else can lie in the way of either.
    const topOf = (/** @type {string} */ path) => (keyOf(path) ?? '').split('/')[0].replace(/\.md$/, '')
    const isNear = (/** @type {string} */ path) => [from, to].some((one) => topOf(one) === topOf(path))
    const files = (await list({ file: isNear, folder: isNear })).map(({ path }) => path)
    const more = (/** @type {unknown} */ keep) => movedWith({ held: held(keep), from, to, files, byOwner })
    if (more(settings.keep).length === 0) return false
    await change((said, { keep }) => {
      const also = more(keep)
      if (also.length > 0) said.keep = [.../** @type {any[]} */ (keep), ...also]
    }, 'It was not moved, because the settings of the AI models could not be written')
    return true
  }

  /** Where the address of a program at home leads now: what is not at home is left out. @param {Connection} connection @param {number} until */
  async function leadsTo({ address }, until) {
    const typed = typedAddress(address)
    if (typed.kept === null) return []
    /** @type {NodeJS.Timeout | undefined} */
    let timer
    const late = new Promise((done) => (timer = setTimeout(done, Math.max(0, until - Date.now()), [])))
    const found = await Promise.race([lookedUp(typed.host, lookUp), /** @type {Promise<never[]>} */ (late)])
    clearTimeout(timer)
    return found.filter(({ where }) => where === 'own').map(({ ip }) => ip)
  }

  /* ---------------------------------------------------------- a service, or a program at home */

  /** @param {{ kind: Kind, address: string | null }} connection @param {string[]} [ips] @returns {import('./modelKinds.mjs').Target} */
  function targetOf({ kind, address }, ips) {
    if (kind === 'own') return { kind, origin: String(address), ips }
    if (instead === null) throw new Trouble('away')
    return { kind, origin: instead === undefined ? SERVICES[kind].origin : `${instead}/${kind}` }
  }

  /**
   * What people are told that it is. The usual name of a program at home says where
   * it is, and that is for the owner alone.
   * @param {Connection} connection
   * @param {boolean} outside
   * @param {boolean} owner whether it is the owner who is told
   */
  function namesOf({ kind, name }, outside, owner) {
    if (kind !== 'own') return { service: SERVICES[kind].service, company: SERVICES[kind].company }
    if (outside) return { service: 'Ollama Cloud', company: 'Ollama' }
    return { service: owner || !name.startsWith(USUAL_NAME) ? name : usualName(kind, null), company: '' }
  }

  /** @param {Why} why @param {{ connection: Connection, model?: string, outside?: boolean, here?: boolean, owner: boolean }} about */
  function problem(why, { connection, model = '', outside = false, here = false, owner }) {
    const own = connection.kind === 'own' && !outside
    const { service } = namesOf(connection, outside, owner)
    return new ModelError(why, sentenceFor(why, { service, model, own, here, address: owner ? connection.address : null }))
  }

  /**
   * What a program at home has. One that knows Ollama's own list says more there:
   * where a model really runs.
   * @param {Connection} connection
   * @param {{ ips: string[], times: import('./modelKinds.mjs').Times, until: number, signal?: AbortSignal }} about
   */
  async function programHas(connection, about) {
    const ask = (/** @type {string} */ path, /** @type {string[]} */ ips) =>
      askOnce(targetOf(connection, ips), { ...listFor('own', connection.key), path }, about)
    /** The one that took the connection. @type {string | undefined} */
    let ip
    try {
      const { said, ip: taken } = await ask('/api/tags', about.ips)
      ip = taken
      if (isObject(said) && (Array.isArray(said.models) || said.models === null)) return { ip, tags: said, list: null }
    } catch (error) {
      // Any answer at all: it is there, and only not that program.
      if (!(error instanceof Trouble) || error.status === undefined) throw error
    }
    const { said, ip: taken } = await ask('/v1/models', ip === undefined ? about.ips : [ip]).catch((error) => {
      if (error instanceof Trouble && !['key', 'rights', 'money', 'day', 'busy', 'stopped'].includes(error.why)) throw new Trouble('away', { status: error.status })
      throw error
    })
    if (!listIn('own', said)) throw new Trouble('away', { status: 200 })
    return { ip: taken, tags: null, list: said }
  }

  /**
   * The models of a connection, asked for now. Once: somebody stands before it.
   * @param {Connection} connection
   * @returns {Promise<{ models: Model[], usual: Usual }>}
   */
  async function askList(connection) {
    const until = Date.now() + times.list.whole
    const about = { times: times.list, until }
    const { kind, key } = connection
    if (kind !== 'own') {
      const { said } = await askOnce(targetOf(connection), listFor(kind, key), about)
      const list = listIn(kind, said)
      if (!list) throw new Trouble('broken')
      return modelsOf(kind, { list })
    }
    const { ip, tags, list } = await programHas(connection, { ...about, ips: await leadsTo(connection, until) })
    /** @type {Record<string, any>} */
    const shows = {}
    const names = tags ? entriesOf(null, tags).slice(0, MOST_MODELS).map(({ id }) => id) : []
    const next = async () => {
      for (let name = names.shift(); name !== undefined && Date.now() < until; name = names.shift()) {
        const sent = { path: '/api/show', headers: { 'content-type': 'application/json', ...headersFor(kind, key) }, body: JSON.stringify({ model: name }) }
        // One it says nothing of is in the list all the same.
        await askOnce(targetOf(connection, [ip]), sent, { ...about, most: LARGEST_SHOW }).then(({ said }) => (shows[name] = canOf(said)), () => {})
      }
    }
    await Promise.all([next(), next(), next(), next()])
    return modelsOf(kind, { tags, list, shows })
  }

  /** @param {Connection} connection */
  async function listOf(connection) {
    const { id, kind } = connection
    const before = lists.get(id)
    if (before && before.until > now()) return before
    const list = { ...(await askList(connection)), until: now() + LIST_IS_GOOD_MS }
    // At home models come and go, and asking costs nothing.
    if (kind !== 'own') lists.set(id, list)
    return list
  }

  /** @param {Connection} connection */
  const isHere = async (connection) => {
    const ips = await leadsTo(connection, Date.now() + 2000)
    return ips.length > 0 && ips.every(onThisComputer)
  }

  /** The list, or what the owner is told instead. @param {Connection} connection @param {(connection: Connection) => Promise<{ models: Model[], usual: Usual }>} how */
  async function listOrProblem(connection, how) {
    try {
      const { models, usual } = await how(connection)
      return { models, usual }
    } catch (error) {
      if (!(error instanceof Trouble)) throw error
      throw problem(error.why, { connection, owner: true, here: connection.kind === 'own' && (await isHere(connection)) })
    }
  }

  /**
   * Look at a program at home before it is sent anything: where it is now, and
   * whether the model still runs there.
   * @param {Connection} connection
   * @param {string} model
   * @param {AbortSignal} [signal]
   * @returns {Promise<Found>}
   */
  async function lookAt(connection, model, signal) {
    const until = Date.now() + times.look.whole
    const ips = await leadsTo(connection, until)
    const trusts = (/** @type {string} */ ip) => isTrusted({ ip, model, keptTo: connection.keptTo })
    try {
      const { ip, tags, list } = await programHas(connection, { ips, times: times.look, until, signal })
      const all = entriesOf(list, tags)
      const entry = all.find(({ id }) => id === model) ?? all.find(({ id }) => id === `${model}:latest`)
      if (connection.keptTo && writtenIp(connection.keptTo.ip) !== ip) await forgetTrust(connection)
      return {
        ip, trusted: trusts(ip), here: onThisComputer(ip), outside: runsElsewhere(entry ?? { id: model }) || runsElsewhere({ id: model }),
        trouble: entry ? null : new Trouble('model'),
      }
    } catch (error) {
      if (!(error instanceof Trouble)) throw error
      // Nobody answers there. Which notes would have been kept from it is still told by where it should be.
      const some = ips.length > 0
      return { ip: null, trusted: some && ips.every(trusts), here: some && ips.every(onThisComputer), outside: false, trouble: error }
    }
  }

  /** It is another PC now than the one it was allowed for. @param {Connection} connection */
  const forgetTrust = ({ id, keptTo }) =>
    change((said) => {
      const entry = entryOf(said, id)
      if (entry?.keptTo?.ip === keptTo?.ip) entry.keptTo = null
    }).catch(() => {}) // It is asked anew every time, so nothing hangs on it.

  /** It runs at somebody else's now, and nobody agreed to that. @param {UseName} use @param {Use} was */
  const turnOff = (use, was) =>
    change((said) => {
      const is = said.uses[use]
      if (is?.connection === was.connection && is.model === was.model && is.outside !== true) said.uses[use] = null
    }).catch(() => {})

  /* ---------------------------------------------------------- something a model does */

  /**
   * @param {{ use: UseName | 'try', connection: Connection, model: string, outside: boolean, effort: boolean, caller: Caller }} about
   * @returns {Job}
   */
  function begin({ use, caller, ...about }) {
    // What begins behind the end of all others would be ended by nobody, and never be written down.
    refuseChange()
    const others = [...jobs]
    const { via, id } = caller.actor
    const isAnswer = use === 'answer'
    const alike = others.filter((job) => (isAnswer ? job.use === 'answer' : job.use === 'look' || job.use === 'listen'))
    const theirs = alike.filter((job) => job.caller.actor.via === via && job.caller.actor.id === id)
    if (use !== 'try' && (alike.length >= (isAnswer ? MOST_ANSWERS : MOST_OTHERS) || (isAnswer && theirs.length >= MOST_OF_ONE))) {
      throw new Refusal(429, TOO_MANY, {}, { 'retry-after': '5' })
    }
    /** @type {Job} */
    const job = {
      ...about, use, caller, trusted: false, who: caller.actor.name, owner: isOwner(caller), day: dayOf(now()), stopping: new AbortController(),
    }
    jobs.add(job)
    watch()
    return job
  }

  /** @param {Job} job */
  function over(job) {
    jobs.delete(job)
    watch()
  }

  /** Without what was asked, by whom, of which model, or where. @param {Job} job @param {Why} why @param {number} [status] */
  function tellLog({ connection: { kind }, stopping }, why, status) {
    if (why === 'stopped' || stopping.signal.aborted) return
    const service = kind === 'own' ? 'an own program' : SERVICES[kind].service
    log(status === undefined ? `models: ${service} did not answer (${why})` : `models: ${service} answered ${status} (${why})`)
  }

  /** @param {Job} job @param {UseName} use @param {{ asked: boolean, read: number, written: number, seconds?: number }} counts */
  function count({ connection, outside, who, day }, use, { asked, ...counts }) {
    const { service } = namesOf(connection, outside, true)
    book.add(day, { connection: connection.id, service, outside, use, who, asked: asked ? 1 : 0, ...counts })
  }

  /**
   * Ask, and write down what it took.
   * @param {Job} job
   * @param {string | null} ip where the program at home was found
   * @param {{ use: UseName, system: string, parts: Part[], schema?: object, most: number, mayGo?: () => Promise<boolean> }} asked
   * @param {(heard: { text: string } | { again: string }) => void | Promise<void>} onHeard
   * @returns {Promise<{ why: Why | null, read: number, written: number, counted: boolean, other: string | null }>}
   */
  async function speak(job, ip, { use, system, parts, schema, most, mayGo }, onHeard) {
    const { connection, model, effort, stopping } = job
    const { id, kind, key, window } = connection
    const isTry = job.use === 'try'
    const sent = tokens(system) + parts.reduce((sum, part) => sum + ('text' in part ? tokens(part.text) : TOKENS_OF_A_PICTURE), 0)
    const known = learnt.get(id) ?? new Map()
    if (!known.has(model)) learnt.set(id, known.set(model, {}))
    /** What went wrong with whoever listens. The model has worked all the same, and that is counted. @type {{ error: unknown } | null} */
    let ours = null
    /** @type {import('./modelKinds.mjs').Said} */
    let said
    try {
      const target = targetOf(connection, ip === null ? [] : [ip])
      said = await converse(target, { key, model, system, parts, schema, most, effort }, {
        times: kind === 'own' ? times.own : times.outside, again: isTry ? [] : times.again, signal: stopping.signal, learnt: known.get(model),
        long: kind === 'own' && sent > window * 0.9, mayGo,
        onHeard: async (heard) => {
          try {
            await onHeard(heard)
          } catch (error) {
            if (error instanceof Trouble) throw error
            ours = { error }
            throw new Trouble('stopped')
          }
        },
      })
    } catch (error) {
      if (!(error instanceof Trouble)) throw error
      said = { why: error.why, asked: false, text: '', read: null, written: null, other: null }
    }
    const { why, asked, status, text, other } = said
    // One that broke off had not said yet what it wrote last.
    const written = why === null ? (said.written ?? tokens(text)) : Math.max(said.written ?? 0, tokens(text))
    const counts = asked ? { read: said.read ?? sent, written } : { read: 0, written: 0 }
    count(job, use, { asked: asked && !isTry, ...counts })
    if (ours !== null) throw /** @type {{ error: unknown }} */ (ours).error
    if (why !== null) tellLog(job, why, status)
    return { why, ...counts, counted: said.read !== null || said.written !== null, other: other === model ? null : other }
  }

  /* ---------------------------------------------------------- the owner's requests */

  /** What was sent. The server may have begun to stop while it came. @param {Request} request */
  async function bodyOf(request) {
    const body = await readBody(request)
    refuseChange()
    return body
  }

  /** @param {Connection} connection */
  async function shown(connection) {
    const { id, kind, name, key, added, address, window, keptTo } = connection
    const about = { id, kind, name, hasKey: key !== null, ...(added === null ? {} : { added }) }
    if (kind !== 'own') return about
    return { ...about, address, window, ...((await isHere(connection)) ? {} : { keptTo: keptTo !== null }) }
  }

  /** @param {Settings} settings @param {UseName} use @param {boolean} owner whether it is the owner who is told */
  function describe({ uses, connections }, use, owner) {
    const is = uses[use]
    const connection = is && connections.find(({ id }) => id === is.connection)
    if (!is || !connection) return null
    return { ...namesOf(connection, is.outside, owner), model: is.model, outside: is.outside }
  }

  /** @param {Caller} caller */
  async function stateFor(caller) {
    const { settings, broken } = await current()
    const owner = isOwner(caller)
    if (owner && broken) throw broken
    const { who, keep, keepHidden, limit, hours, connections } = settings
    const { used, heard } = await book.today()
    const uses = Object.fromEntries(USES.map((use) => {
      const about = describe(settings, use, owner)
      // Two connections to one service are called the same.
      return [use, about ? { on: true, ...about, ...(owner ? { connection: settings.uses[use]?.connection } : {}) } : { on: false }]
    }))
    const mayUse = owner || (caller.actor.kind === 'person' && who === 'everyone')
    const forAll = { mayChange: owner, mayUse, limitReached: limit !== null && used >= limit, uses }
    if (!owner) return forAll
    return {
      ...forAll, who, keep: Array.isArray(keep) ? keep.filter((folder) => typeof folder === 'string') : [], keepHidden, hidden: await hiddenNow(),
      limit, used, hours, heard: Math.round(heard / 360) / 10, a: await book.average(), connections: await Promise.all(connections.map(shown)),
    }
  }

  /** @param {Caller} caller */
  function refuseOthers(caller) {
    if (!isOwner(caller)) throw new Refusal(403, OWNER_ONLY)
  }

  /** @param {string} id */
  async function connectionBy(id) {
    const { settings, broken } = await current()
    if (broken) throw broken
    const found = settings.connections.find((one) => one.id === id)
    if (!found) throw new Refusal(404, NO_CONNECTION)
    return found
  }

  /** The address of a program at home, once it is known to be there. @param {unknown} typed */
  async function addressTyped(typed) {
    const address = typedAddress(typed)
    if (address.kept === null) throw new Refusal(400, ADDRESS_SAYS[address.say])
    const found = await lookedUp(address.host, lookUp)
    if (!found.some(({ where }) => where === 'own')) throw new Refusal(400, ADDRESS_SAYS.place)
    return address.kept
  }

  /** @param {Record<string, any>} body @param {() => Promise<void>} stillOwner */
  async function connect(body, stillOwner) {
    /** @type {Kind} */
    const kind = body.kind
    if (!KINDS.includes(kind)) throw new Refusal(400, WHICH_KIND)
    const refuseMore = (/** @type {Settings} */ { connections }) => {
      if (connections.length >= MOST_CONNECTIONS) throw new Refusal(409, `There are ${MOST_CONNECTIONS} connections already. Remove one first.`)
    }
    const { settings } = await current()
    refuseMore(settings)
    const isOwn = kind === 'own'
    if (!isOwn && body.address !== undefined && body.address !== null) throw new Refusal(400, 'Only an own program has an address.')
    const address = isOwn ? await addressTyped(body.address) : null
    const key = keyTyped(body.key, !isOwn)
    const window = isOwn ? windowTyped(body.window) : WINDOWS[0]
    const typed = nameTyped(body.name)
    const nameIn = (/** @type {Settings} */ { connections }) => typed || freeName(kind, address, connections.map(({ name }) => name))
    /** @type {Connection} */
    const connection = {
      id: `c-${randomBytes(6).toString('hex')}`, kind, name: nameIn(settings), key, added: dayOf(now()), address, window, keptTo: null,
    }
    const list = await listOrProblem(connection, askList)
    await change(async (said, is) => {
      await stillOwner()
      refuseMore(is)
      connection.name = nameIn(is)
      const { id, name, added } = connection
      said.connections.push({ id, kind, name, ...(isOwn ? { address } : {}), key, ...(isOwn ? { window, keptTo: null } : {}), added })
    })
    if (!isOwn) lists.set(connection.id, { ...list, until: now() + LIST_IS_GOOD_MS })
    return { connection: await shown(connection), ...list }
  }

  /** @param {string} id @param {Record<string, any>} body @param {() => Promise<void>} stillOwner */
  async function changeConnection(id, body, stillOwner) {
    const before = await connectionBy(id)
    const isOwn = before.kind === 'own'
    if (!isOwn && body.address !== undefined && body.address !== null) throw new Refusal(400, 'Only an own program has an address.')
    const address = isOwn && 'address' in body ? await addressTyped(body.address) : before.address
    const isElsewhere = address !== before.address
    const hasKey = 'key' in body
    // A key is for the program it was given to, and not for whoever is at another address.
    const key = hasKey ? keyTyped(body.key, !isOwn) : isElsewhere ? null : before.key
    const window = isOwn && 'window' in body ? windowTyped(body.window) : before.window
    /** @type {Connection} */
    const after = { ...before, address, key, window, keptTo: isElsewhere ? null : before.keptTo }
    const name = 'name' in body ? nameTyped(body.name) : before.name
    if (name) after.name = name

    const list = hasKey || (isOwn && 'address' in body) ? await listOrProblem(after, askList) : null
    if (isOwn && typeof body.keptTo === 'boolean' && !(await isHere(after))) {
      if (body.keptTo) {
        const { uses } = (await current()).settings
        const model = USES.map((use) => uses[use]).find((use) => use?.connection === id)?.model
        if (model === undefined) throw new Refusal(409, 'Choose a model of this program first.')
        const ips = await leadsTo(after, Date.now() + times.look.whole)
        const ip = ips.length > 1 ? ((await lookAt({ ...after, keptTo: null }, model)).ip ?? ips[0]) : ips[0]
        if (ip === undefined) throw problem('away', { connection: after, owner: true })
        after.keptTo = { ip, model }
      } else after.keptTo = null
    }
    await change(async (said, is) => {
      await stillOwner()
      const entry = entryOf(said, id)
      if (!entry) throw new Refusal(404, NO_CONNECTION)
      // All of this was found out about the program at the address from before.
      if (is.connections.find((one) => one.id === id)?.address !== before.address) throw new Refusal(409, CHANGED_MEANWHILE)
      if ('name' in body) entry.name = name || freeName(before.kind, address, is.connections.filter((one) => one.id !== id).map((one) => one.name))
      if (hasKey || isElsewhere) entry.key = key
      if (!isOwn) return
      if (isElsewhere) entry.address = address
      if ('window' in body) entry.window = window
      if (isElsewhere || typeof body.keptTo === 'boolean') entry.keptTo = after.keptTo
    })
    if (hasKey || isElsewhere) endOn(id)
    if (list && !isOwn) lists.set(id, { ...list, until: now() + LIST_IS_GOOD_MS })
  }

  /** @param {string} id @param {() => Promise<void>} stillOwner */
  async function disconnect(id, stillOwner) {
    await change(async (said) => {
      await stillOwner()
      if (!entryOf(said, id)) throw new Refusal(404, NO_CONNECTION)
      said.connections = said.connections.filter((one) => one?.id !== id)
      for (const use of USES) if (said.uses[use]?.connection === id) said.uses[use] = null
    })
    endOn(id)
  }

  /**
   * Where a model runs and what it can, asked for now and not believed.
   * @param {UseName} use
   * @param {Connection} connection
   * @param {string} model
   * @returns {Promise<Use>}
   */
  async function lookedInto(use, connection, model) {
    if (connection.kind !== 'own') {
      // Lists are not always whole, so one that is not in it is taken all the same.
      const { models } = await listOf(connection).catch((error) => {
        if (error instanceof Trouble) return { models: /** @type {Model[]} */ ([]) }
        throw error
      })
      return { connection: connection.id, model, outside: true, effort: models.find(({ id }) => id === model)?.effort ?? false }
    }
    if (use === 'listen') {
      const ips = await leadsTo(connection, Date.now() + times.look.whole)
      const sent = { path: '/v1/audio/transcriptions', headers: headersFor('own', connection.key) }
      const { status } = await statusOf(targetOf(connection, ips), sent, { times: times.look }).catch((error) => {
        if (error instanceof Trouble) return { status: 0 } // The look behind this says it better.
        throw error
      })
      if (status === 404 || status === 405) throw new Refusal(400, `The program at ${connection.address} cannot listen to recordings.`)
    }
    const { outside, here, trouble } = await lookAt(connection, model)
    if (trouble) throw problem(trouble.why, { connection, model, here, owner: true })
    return { connection: connection.id, model, outside, effort: false }
  }

  /** @param {Record<string, any>} body @param {() => Promise<void>} stillOwner */
  async function changeSettings(body, stillOwner) {
    const { uses, who, keep, keepAdd, keepRemove, keepHidden, limit, hours, knowsHidden } = body
    const has = (/** @type {string} */ field) => Object.hasOwn(body, field)
    const named = isObject(uses) ? USES.filter((use) => Object.hasOwn(uses, use)) : []
    const isWrong = (/** @type {UseName} */ use) => uses[use] !== null && !(isObject(uses[use]) && typeof uses[use].connection === 'string' && isModel(uses[use].model))
    if (
      !['uses', 'who', 'keep', 'keepAdd', 'keepRemove', 'keepHidden', 'limit', 'hours'].some(has) || (has('uses') && (named.length === 0 || named.some(isWrong)))
      || (has('keepHidden') && typeof keepHidden !== 'boolean')
    ) throw new Refusal(400, NO_FIELDS)
    if (has('who') && who !== 'owner' && who !== 'everyone') throw new Refusal(400, 'who must be "owner" or "everyone".')
    const areFolders = (/** @type {unknown} */ list) => Array.isArray(list) && list.length <= MOST_FOLDERS && list.every((folder) => isText(folder, LONGEST_FOLDER) && keyOf(folder))
    if (has('keep') && !areFolders(keep)) throw new Refusal(400, `keep must be a list of up to ${MOST_FOLDERS} folders.`)
    const isSome = (/** @type {unknown} */ list) => Array.isArray(list) && list.length > 0
    // Something that is no folder may be on the list, written there by hand, and has to come off it.
    const wereFolders = (/** @type {unknown} */ list) => Array.isArray(list) && list.length <= MOST_FOLDERS && list.every((folder) => folder === '' || isText(folder, LONGEST_FOLDER))
    if (has('keepAdd') && !(isSome(keepAdd) && areFolders(keepAdd))) throw new Refusal(400, `keepAdd must be a list of 1 to ${MOST_FOLDERS} folders.`)
    if (has('keepRemove') && !(isSome(keepRemove) && wereFolders(keepRemove))) throw new Refusal(400, `keepRemove must be a list of 1 to ${MOST_FOLDERS} folders.`)
    if (has('limit') && limit !== null && !(Number.isSafeInteger(limit) && limit >= 1000 && limit <= 1_000_000_000)) {
      throw new Refusal(400, 'limit must be a whole number from 1000 to 1000000000, or null.')
    }
    if (has('hours') && hours !== null && !(typeof hours === 'number' && hours >= 0.5 && hours <= 24)) {
      throw new Refusal(400, 'hours must be a number from 0.5 to 24, or null.')
    }
    const { settings } = await current()
    const chosen = named.filter((use) => uses[use] !== null).map((use) => {
      const connection = settings.connections.find(({ id }) => id === uses[use].connection)
      if (!connection) throw new Refusal(404, NO_CONNECTION)
      return { use, connection, model: /** @type {string} */ (uses[use].model) }
    })
    if (chosen.some(({ use, connection }) => use === 'listen' && connection.kind === 'claude')) {
      throw new Refusal(400, 'Claude cannot listen to recordings. Choose OpenAI, Gemini or an own program for that.')
    }
    /** @type {Partial<Record<UseName, Use>>} */
    const found = {}
    // What a program at home cannot do is said before what it does not have.
    for (const { use, connection, model } of [...chosen].reverse()) found[use] = await lookedInto(use, connection, model)

    await change(async (said, before) => {
      await stillOwner()
      for (const use of named) {
        const is = found[use] ?? null
        if (is && !before.connections.some(({ id }) => id === is.connection)) throw new Refusal(404, NO_CONNECTION)
        said.uses[use] = is
      }
      if (has('who')) said.who = who
      if (['keep', 'keepAdd', 'keepRemove'].some(has)) {
        // Two windows that change the list at once say so one folder at a time, and neither loses what the other did.
        const off = (keepRemove ?? []).map(keyOf)
        const there = has('keep') ? keep : Array.isArray(before.keep) ? before.keep.filter(keyOf) : []
        const all = [...there.filter((/** @type {string} */ folder) => !off.includes(keyOf(folder))), ...(keepAdd ?? [])]
        const keys = all.map(keyOf)
        said.keep = all.filter((_, at) => keys.indexOf(keys[at]) === at).map(withoutSlashes)
      }
      if (has('keepHidden')) said.keepHidden = keepHidden
      if (has('limit')) said.limit = limit
      if (has('hours')) said.hours = hours

      const after = settingsOf(said)
      const isOutside = (/** @type {Settings} */ { uses: all }) => USES.some((use) => all[use]?.outside)
      if (isOutside(after) && !isOutside(before)) {
        // The owner has to have seen what is kept back, before anything can leave for the first time.
        const hidden = await hiddenNow()
        const [seen, there] = [knowsHidden, hidden].map((list) => (Array.isArray(list) ? [...new Set(list.map(keyOf))].map(String).sort().join('\n') : null))
        if (seen !== there) throw new Refusal(409, 'The list of hidden folders has changed. Look at it again.', { hidden })
      }
      for (const { id, keptTo } of after.connections) {
        // It was allowed for a model that is no longer used.
        const isUsed = USES.some((use) => after.uses[use]?.connection === id && after.uses[use]?.model === keptTo?.model)
        if (keptTo && !isUsed) entryOf(said, id).keptTo = null
      }
    })
  }

  /** Whether a model answers at all, with a word of our own and nothing out of a note. @param {Record<string, any>} body @param {Caller} caller @param {Response} response */
  async function tryModel(body, caller, response) {
    const { connection: id, model } = body
    /** @type {UseName} */
    const use = body.use
    if (typeof id !== 'string' || !isModel(model) || !USES.includes(use)) throw new Refusal(400, 'Send connection, model and use.')
    let connection = await connectionBy(id)
    if (use === 'listen') {
      const { models } = await listOrProblem(connection, listOf)
      if (!models.some((one) => one.id === model)) throw problem('model', { connection, model, owner: true })
      return { ok: true }
    }
    const isOwn = connection.kind === 'own'
    const { settings } = await current()
    const is = settings.uses[use]
    const isSame = is?.connection === id && is.model === model
    const effort = isSame ? is.effort : !isOwn && ((await listOf(connection).catch(() => null))?.models.find((one) => one.id === model)?.effort ?? false)
    // As it is by now: it may be gone, or have another key.
    connection = await connectionBy(id)
    const job = begin({ use: 'try', connection, model, outside: !isOwn, effort, caller })
    response.once('close', () => job.stopping.abort())
    if (response.destroyed) job.stopping.abort()
    try {
      /** @type {Found | null} */
      const found = isOwn ? await lookAt(connection, model, job.stopping.signal) : null
      const fail = (/** @type {Why} */ why) => problem(why, { connection, model, outside: isOwn && job.outside, here: found?.here, owner: true })
      if (found) {
        job.outside = found.outside
        if (found.outside && isSame && !is.outside) {
          await turnOff(use, is)
          throw new Refusal(409, AT_OLLAMA)
        }
        if (found.trouble) {
          tellLog(job, found.trouble.why, found.trouble.status)
          throw fail(found.trouble.why)
        }
      }
      const word = Array.from({ length: 8 }, () => String.fromCharCode(97 + randomInt(26))).join('')
      const mark = randomBytes(8).toString('hex')
      const messageWith = (/** @type {string} */ text) => {
        const passage = { number: 1, path: 'Try.md', headings: [], date: dayOf(now()), text }
        return String(messageFor({ question: 'What is the word?', passages: [passage] }, mark, Infinity).message)
      }
      let message = messageWith(`The word is ${word}.`)
      const room = Math.floor(Math.min((connection.window * 3) / 4, 24_000)) - tokens(INSTRUCTIONS)
      if (isOwn) {
        // As much as a question may ever take: one that holds less has lost the first line by the end.
        const line = '\nThis line only fills the page, and says nothing.'
        const lines = Math.max(0, Math.floor(((room * 7) / 2 - message.length) / line.length))
        message = messageWith(`The word is ${word}.${line.repeat(lines)}`)
      }
      const scanner = new Scanner()
      /** @type {string[]} */
      let text = []
      const began = performance.now()
      const said = await speak(job, found?.ip ?? null, { use, system: INSTRUCTIONS, parts: [{ text: message }], schema: SCHEMA, most: mostFor(connection) }, (heard) => {
        if ('again' in heard) text = []
        else text.push(heard.text)
      })
      const ms = Math.round(performance.now() - began)
      if (said.why !== null) throw fail(said.why)
      const all = text.join('')
      scanner.push(all)
      if (!scanner.end().whole) {
        tellLog(job, 'broken', 200)
        throw fail('broken')
      }
      const window = { tokens: tokens(INSTRUCTIONS) + tokens(message), holds: all.includes(word) }
      return { ok: true, ms, read: said.read, written: said.written, ...(isOwn ? { window } : {}) }
    } finally {
      over(job)
    }
  }

  /* ---------------------------------------------------------- a question */

  /**
   * How long an answer may be, in tokens, with what is thought before it: not every program can
   * be told not to think. A window has room for the question and the answer together.
   * @param {Connection} connection
   */
  const mostFor = ({ kind, window }) => (kind === 'own' ? Math.min(8192, window / 4) : 16_000)

  /** How much of the notes goes along. @param {Connection} connection @param {string} question @param {string[]} earlier */
  function roomFor(connection, question, earlier) {
    if (connection.kind !== 'own') return 6000
    const others = [question, ...earlier].reduce((sum, text) => sum + tokens(text), 0)
    return Math.min(6000, connection.window - mostFor(connection) - 700 - others)
  }

  /** @param {unknown} listed @returns {{ path: string, hash: string, from: number, to: number }[]} */
  function placesOf(listed) {
    const isOne = (/** @type {any} */ one) => isObject(one) && isText(one.path, 1000) && isText(one.hash, 1000) && isPlace(one.from) && isPlace(one.to) && one.from <= one.to
    if (Array.isArray(listed) && listed.length >= 1 && listed.length <= MOST_PASSAGES && listed.every(isOne)) return listed
    throw new Refusal(400, `Give 1 to ${MOST_PASSAGES} passages, each with path, hash, from and to.`)
  }

  /**
   * The passages as they are read now. What somebody may not see, what is not there
   * and what has changed look the same: anything else would tell of what is hidden.
   * @param {Context} context
   * @param {Caller} caller
   * @param {ReturnType<typeof placesOf>} places
   * @param {Rule[]} kept
   */
  async function readPassages({ store }, caller, places, kept) {
    /** @type {{ passages: Passage[], kept: number[], gone: number[] }} */
    const all = { passages: [], kept: [], gone: [] }
    /** @type {Map<string, Promise<{ text: string, hash: string, day: string } | null>>} */
    const notes = new Map()
    const read = async (/** @type {string} */ path) => {
      try {
        const { body, hash, mtime } = await store.read(path)
        return { text: Buffer.from(body).toString('utf8'), hash, day: dayOf(mtime) }
      } catch (error) {
        if (error instanceof VaultPathError || error instanceof VaultNotFoundError) return null
        throw error
      }
    }
    for (const [at, { path: asked, hash, from, to }] of places.entries()) {
      const number = at + 1
      const path = pathOf(store, asked)
      if (path === null || !/\.md$/i.test(path) || !can(caller.rules, ruled(caller), path, 'read')) {
        all.gone.push(number)
        continue
      }
      if (!notes.has(path)) notes.set(path, read(path))
      const note = await notes.get(path)
      const passage = note && note.hash === hash && !isAnswer(note.text) ? readPassage({ path, note: note.text, changed: note.day, from, to }) : null
      if (!passage) all.gone.push(number)
      else if (!leaves(kept, path)) all.kept.push(number)
      else all.passages.push({ number, path, headings: passage.headings, date: passage.date, text: passage.text, from: passage.from })
    }
    return all
  }

  /** As the listing has it, or null for what is none of a note. @param {Context['store']} store @param {string} asked */
  function pathOf(store, asked) {
    try {
      return store.resolvePath(asked).relative
    } catch (error) {
      if (error instanceof VaultPathError) return null
      throw error
    }
  }

  /**
   * Those of the notes that not everybody who comes into this vault may read. It
   * says that there is somebody, and not who.
   * @param {Context} context
   * @param {Settings} settings
   * @param {Passage[]} passages
   */
  async function closedOf(context, { keep }, passages) {
    const [everybody, hidden] = await Promise.all([readers(context), hiddenNow()])
    const kept = keptRules({ keep, keepHidden: true, hidden })
    return passages.filter(({ path }) => !leaves(kept, path) || everybody.some(({ rules, kind }) => !can(rules, kind, path, 'read'))).map(({ number }) => number)
  }

  /**
   * @param {Request} request
   * @param {Response} response
   * @param {Context} context
   * @param {Caller} caller
   * @param {() => Promise<Caller>} asOfNow who asks, by the time an answer comes
   */
  async function answer(request, response, context, caller, asOfNow) {
    const refuse = (/** @type {Refusal | null} */ refusal) => {
      if (refusal) throw refusal
    }
    const first = await current()
    // Who may not ask is told so before anything else is said.
    if (caller.actor.kind !== 'person' || !first.broken) refuse(whoMay(caller, first, 'answer'))
    refuseChange()
    if (isOwner(caller)) refuse(first.broken)
    const body = await bodyOf(request)
    const question = questionOf(body.question)
    if (question === null) throw new Refusal(400, 'Ask a question of 1 to 1,000 characters.')
    const earlier = earlierOf(body.earlier)
    const places = placesOf(body.passages)

    const state = await current()
    refuse(whoMay(caller, state, 'answer'))
    if (!state.settings.uses.answer) throw noneOn('answer')
    refuse(await overLimit(state.settings, 'answer'))
    // As they are by now: a change ends what is running, and this is not running yet.
    const { settings } = known
    const use = settings.uses.answer
    const connection = settings.connections.find(({ id }) => id === use?.connection)
    if (!use || !connection) throw noneOn('answer')
    refuseUnseen(body.company, namesOf(connection, use.outside, false).company)
    const job = begin({ use: 'answer', connection, model: use.model, outside: use.outside, effort: use.effort, caller })
    response.once('close', () => job.stopping.abort())
    if (response.destroyed) job.stopping.abort()
    const { signal } = job.stopping
    try {
      const { service, company } = namesOf(connection, use.outside, job.owner)
      const found = connection.kind === 'own' ? await lookAt(connection, use.model, signal) : null
      if (found?.outside && !use.outside) {
        await turnOff('answer', use)
        throw new Refusal(409, AT_OLLAMA)
      }
      const asker = await asOfNow()
      // While the program was looked at, the owner may have kept another folder back, or taken back what was allowed.
      const after = await current()
      refuse(whoMay(asker, after, 'answer'))
      const isAllowed = found?.here || after.settings.connections.some(({ id, keptTo }) => id === connection.id && keptTo !== null)
      const all = !use.outside && Boolean(found?.trusted && isAllowed)
      job.trusted = all
      const read = await readPassages(context, asker, places, await keptNow(after.settings, all))
      if (read.passages.length + read.kept.length === 0) throw new Refusal(409, HAVE_CHANGED)
      if (read.passages.length === 0) throw new Refusal(409, `None of this may be sent to ${service}: it is in folders the owner keeps here.`)

      const { message, sent, cut } = messageFor(
        { question, earlier, passages: read.passages, replaced: body.replaced, disagree: body.disagree }, randomBytes(8).toString('hex'),
        roomFor(connection, question, earlier),
      )
      const passages = read.passages.filter(({ number }) => sent.includes(number))
      const closed = await closedOf(context, after.settings, passages)
      const stream = streamOn(response)
      try {
        stream.send('start', { service, company, model: use.model, outside: use.outside, sent, kept: read.kept, gone: read.gone, cut, closed })
        const fail = (/** @type {Why} */ why) => {
          const { message: error } = problem(why, { connection, model: use.model, outside: use.outside, here: found?.here, owner: job.owner })
          stream.send('failed', { why, error })
        }
        if (message === null) return fail('long')
        if (found?.trouble) {
          tellLog(job, found.trouble.why, found.trouble.status)
          return fail(found.trouble.why)
        }

        /** Whether the asker may still read what is said next. @param {Passage[]} behind */
        const refuseIfChanged = async (behind) => {
          const [is, asks] = await Promise.all([current(), asOfNow().catch(() => null)])
          const mayStill = asks && !whoMay(asks, is, 'answer') && behind.every(({ path }) => can(asks.rules, ruled(asks), path, 'read'))
          if (!mayStill || signal.aborted) throw new Trouble('stopped')
        }
        /** Nor may a note go that was kept back since it was read. */
        const mayGo = async () => {
          await refuseIfChanged(passages)
          const kept = await keptNow((await current()).settings, all).catch(() => null)
          return kept !== null && passages.every(({ path }) => leaves(kept, path))
        }
        const judge = judgeOf(passages)
        let scanner = new Scanner()
        /** Since the beginning, or since another model began anew. */
        let [passed, shownNow] = [0, 0]
        const said = await speak(job, found?.ip ?? null, { use: 'answer', system: INSTRUCTIONS, parts: [{ text: message }], schema: SCHEMA, most: mostFor(connection), mayGo }, async (heard) => {
          if ('again' in heard) {
            scanner = new Scanner()
            if (shownNow > 0) stream.send('again', { model: heard.again })
            passed = shownNow = 0
            return
          }
          for (const sentence of scanner.push(heard.text)) {
            for (const judged of judge(sentence)) {
              const isLeft = 'left' in judged
              await refuseIfChanged(isLeft ? passages : passages.filter(({ number }) => judged.sources.some(({ passage }) => passage === number)))
              shownNow += 1
              if (isLeft) stream.send('left', { text: judged.left, why: judged.why })
              else {
                passed += 1
                stream.send('sentence', judged)
              }
            }
          }
        })
        const ending = scanner.end()
        const short = said.why === 'room' && shownNow > 0
        /** @type {Why | null} */
        let why = said.why ?? (ending.whole ? null : 'broken')
        if (why === 'broken' && said.why === null) tellLog(job, why, 200)
        if (why === null || short) {
          why = await refuseIfChanged(passages).then(() => null, () => /** @type {const} */ ('stopped'))
        }
        if (why !== null) return fail(why)
        const { found: isFound, ...more } = endingOf(short ? { found: 'partly', missing: '' } : ending, passed, shownNow - passed)
        const { read: tokensRead, written, counted, other } = said
        stream.send('end', { found: isFound, ...more, read: tokensRead, written, counted, ...(other === null ? {} : { model: other }), ...(short ? { short } : {}) })
      } finally {
        stream.end()
      }
    } finally {
      over(job)
    }
  }

  /**
   * Nothing goes to a company that whoever asks was not told of: the owner may have
   * chosen another one since their screen said where it goes.
   * @param {unknown} seen the company on their screen, empty for none @param {string} company
   */
  function refuseUnseen(seen, company) {
    if (typeof seen === 'string' && company !== '' && seen !== company) throw new Refusal(409, `Nothing was sent: questions go to ${company} now. Ask again to send it there.`)
  }

  /** @param {Response} response */
  function streamOn(response) {
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
    response.flushHeaders()
    /** @type {NodeJS.Timeout | undefined} */
    let timer
    const write = (/** @type {string} */ text) => {
      if (!response.destroyed && !response.writableEnded) response.write(text)
      clearTimeout(timer)
      timer = setTimeout(write, SIGN_OF_LIFE_MS, ': wait\n\n').unref()
    }
    return {
      /** @param {string} event @param {unknown} data */
      send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
      end: () => {
        clearTimeout(timer)
        response.end()
      },
    }
  }

  /* ---------------------------------------------------------- for the rest of the server */

  /**
   * Whether somebody may use a model for that now. Null when they may.
   * @param {Caller} caller
   * @param {UseName} use
   * @returns {Promise<{ status: number, error: string, why?: string, until?: string } | null>}
   */
  async function may(caller, use) {
    const refusal = await mayNot(caller, use)
    return refusal && { status: refusal.status, error: refusal.message, ...refusal.more }
  }

  /** @param {Caller} caller @param {UseName} use */
  async function mayNot(caller, use) {
    const state = await current()
    return whoMay(caller, state, use) ?? (state.settings.uses[use] ? overLimit(state.settings, use) : noneOn(use))
  }

  /**
   * Whether a note may be sent to the model that is used for that. Whoever sends
   * text of notes with `run`, or a file of the vault, has to ask this for each of them.
   * @param {string} path
   * @param {UseName} use
   */
  async function mayLeave(path, use) {
    const { settings } = await current()
    const is = settings.uses[use]
    const connection = settings.connections.find(({ id }) => id === is?.connection)
    if (!is || !connection) return false
    // Notes that came from another server would be asked for here.
    let all = false
    if (!is.outside) {
      const ips = await leadsTo(connection, Date.now() + times.look.whole)
      all = ips.length > 0 && ips.every((ip) => isTrusted({ ip, model: is.model, keptTo: connection.keptTo }))
    }
    return leaves(await keptNow(settings, all), path)
  }

  /** What is used for that, or null. @param {UseName} use */
  async function about(use) {
    const { settings } = await current()
    const is = describe(settings, use, false)
    if (!is || use !== 'listen') return is
    const { kind } = /** @type {Connection} */ (settings.connections.find(({ id }) => id === settings.uses.listen?.connection))
    return { ...is, gives: { times: kind !== 'openai', speakers: kind === 'gemini' }, wav: kind === 'own' }
  }

  /**
   * Begin something for another part of the server, and see to it that it ends.
   * @template T
   * @param {UseName} use
   * @param {Caller} caller
   * @param {AbortSignal | undefined} signal
   * @param {(job: Job, ip: string | null, fail: (why: Why) => ModelError) => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function working(use, caller, signal, work) {
    refuseChange()
    const refusal = await mayNot(caller, use)
    if (refusal) throw refusal
    const { uses, connections } = known.settings
    const is = uses[use]
    const connection = connections.find(({ id }) => id === is?.connection)
    if (!is || !connection) throw noneOn(use)
    const job = begin({ use, connection, model: is.model, outside: is.outside, effort: is.effort, caller })
    const stop = () => job.stopping.abort()
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    try {
      const found = connection.kind === 'own' ? await lookAt(connection, is.model, job.stopping.signal) : null
      const fail = (/** @type {Why} */ why) => problem(why, { connection, model: is.model, outside: is.outside, here: found?.here, owner: job.owner })
      if (found?.outside && !is.outside) {
        await turnOff(use, is)
        throw new Refusal(409, AT_OLLAMA)
      }
      if (found?.trouble) {
        tellLog(job, found.trouble.why, found.trouble.status)
        throw fail(found.trouble.why)
      }
      job.trusted = Boolean(found?.trusted)
      return await work(job, found?.ip ?? null, fail)
    } finally {
      signal?.removeEventListener('abort', stop)
      over(job)
    }
  }

  /**
   * Ask a model something else than a question about the notes.
   * @param {{
   *   use: 'answer' | 'look', caller: Caller, system: string, parts: Part[], schema?: object, most: number, signal?: AbortSignal,
   *   onText?: (text: string | null) => void | Promise<void>,
   * }} asked `onText` is given each piece as it comes, and null when all until then
   *   counts no more, because another model began anew
   * @returns {Promise<{ text: string, read: number, written: number }>} fails with a `Refusal` or a `ModelError`
   */
  function run({ use, caller, system, parts, schema, most, signal, onText }) {
    return working(use, caller, signal, async (job, ip, fail) => {
      const pictures = parts.flatMap((part) => ('image' in part ? [part.image] : []))
      if (pictures.some(({ mime }) => !['image/jpeg', 'image/png', 'image/webp'].includes(mime))) throw fail('wrong')
      const isLarge = pictures.length > MOST_PICTURES || pictures.some(({ bytes }) => bytes.length > LARGEST_PICTURE)
      if (isLarge || pictures.reduce((sum, { bytes }) => sum + bytes.length, 0) > LARGEST_SENT) throw fail('long')
      /** @type {string[]} */
      let text = []
      const { why, read, written } = await speak(job, ip, { use, system, parts, schema, most }, async (heard) => {
        if ('again' in heard) text = []
        else text.push(heard.text)
        await onText?.('again' in heard ? null : heard.text)
      })
      if (why !== null) throw fail(why)
      return { text: text.join(''), read, written }
    })
  }

  /**
   * Have a recording written down.
   * @param {{
   *   caller: Caller, name: string, mime: string, bytes: Uint8Array, seconds: number, language?: string | null, times?: boolean,
   *   speakers?: boolean, signal?: AbortSignal,
   * }} recording `seconds`: how long it is, which is what is counted
   */
  function listen({ caller, name, mime, bytes, seconds, language, times: withTimes, speakers, signal }) {
    return working('listen', caller, signal, async (job, ip, fail) => {
      const { connection: { kind, key }, model, stopping } = job
      if (kind === 'claude') throw fail('wrong')
      if (bytes.length > LARGEST_SENT) throw fail('long')
      // Programs at home read this one and often no other.
      if (kind === 'own' && !/^audio\/(x-|vnd\.)?wave?$/.test(mime)) throw fail('wrong')
      const sent = await recordingFor(kind, { key, model, name, mime, bytes, language, times: withTimes, speakers })
      const { whole } = kind === 'own' ? times.own : times.outside
      const about = { times: kind === 'own' ? times.own : times.outside, signal: stopping.signal, until: Date.now() + whole }
      try {
        const { said } = await withPatience(() => askOnce(targetOf(job.connection, ip === null ? [] : [ip]), sent, about), { ...about, again: times.again })
        const heard = writtenDown(kind, said, seconds)
        count(job, 'listen', { asked: true, read: ('read' in heard && heard.read) || 0, written: ('written' in heard && heard.written) || 0, seconds })
        if (heard.why !== null) throw new Trouble(heard.why, { status: 200 })
        const { text, language: is, parts, read, written } = heard
        return { text, language: is, parts, read: read ?? 0, written: written ?? 0 }
      } catch (error) {
        if (!(error instanceof Trouble)) throw error
        // Nobody waited for the end, and it was listened to all the same.
        if (error.sent) count(job, 'listen', { asked: true, read: 0, written: 0, seconds })
        tellLog(job, error.why, error.status)
        throw fail(error.why)
      }
    })
  }

  /** End everything a model is doing. */
  function stop() {
    for (const job of jobs) job.stopping.abort()
  }

  /* ---------------------------------------------------------- the way in */

  /**
   * Answer a request, if it is one of these.
   * @param {Request} request
   * @param {Response} response
   * @param {URL} url
   * @param {Context} context
   * @param {Caller} caller
   * @param {() => Promise<Caller>} asOfNow
   * @returns {Promise<boolean>} false when it is no address of this
   */
  async function handle(request, response, url, context, caller, asOfNow) {
    if (file === null) return false
    const method = String(request.method)
    const [, id = '', list] = /^\/api\/models\/connections\/([^/]+)(\/models)?$/.exec(url.pathname) ?? []
    const place = id === '' ? url.pathname : `/api/models/connections/*${list ?? ''}`
    const stillOwner = async () => {
      refuseOthers(await asOfNow())
      refuseChange()
    }
    const state = async () => sendJson(response, 200, await stateFor(caller))
    /** @type {Record<string, () => Promise<void>>} */
    const ways = {
      'GET /api/models': state,
      'POST /api/models': async () => (await changeSettings(await bodyOf(request), stillOwner), state()),
      'POST /api/models/connections': async () => sendJson(response, 201, await connect(await bodyOf(request), stillOwner)),
      'POST /api/models/connections/*': async () => {
        await connectionBy(id)
        await changeConnection(id, await bodyOf(request), stillOwner)
        await state()
      },
      'DELETE /api/models/connections/*': async () => (await connectionBy(id), await disconnect(id, stillOwner), state()),
      'GET /api/models/connections/*/models': async () => sendJson(response, 200, await listOrProblem(await connectionBy(id), listOf)),
      'POST /api/models/try': async () => sendJson(response, 200, await tryModel(await bodyOf(request), caller, response)),
      'GET /api/models/use': async () => {
        const days = url.searchParams.get('days') ?? '31'
        if (!/^[1-9]\d?$/.test(days) || Number(days) > DAYS_KEPT) throw new Refusal(400, `days must be a whole number from 1 to ${DAYS_KEPT}.`)
        const { settings } = await current()
        const { used } = await book.today()
        const running = [...jobs].filter(({ use }) => use === 'answer').length
        sendJson(response, 200, { today: dayOf(now()), limit: settings.limit, used, running, rows: await book.rows(Number(days)) })
      },
      'POST /api/models/ask': () => answer(request, response, context, caller, asOfNow),
    }
    const way = `${method} ${place}`
    if (!Object.hasOwn(ways, way)) return false
    try {
      if (way !== 'GET /api/models' && way !== 'POST /api/models/ask') {
        refuseOthers(caller)
        if (method !== 'GET') refuseChange()
        const { broken } = await current()
        if (broken) throw broken
      }
      await ways[way]()
    } catch (error) {
      if (response.headersSent) throw error
      if (error instanceof Refusal) sendJson(response, error.status, { error: error.message, ...error.more }, error.headers)
      else if (error instanceof ModelError) sendJson(response, error.status, { why: error.why, error: error.message })
      else throw error
    }
    return true
  }

  /** Both ways to write where the file is. @type {string[]} */
  const places = []
  if (file !== null) {
    places.push(resolve(file))
    void realOf(file).then((real) => places.push(real))
    void leftBeside(file).then(async (left) => {
      if (left.length > 0) await holdingFile(file, () => removeLeft(file))
    }).catch(() => {})
  }
  /**
   * Whether the keys lie among the notes of a folder. The commands and the start
   * refuse that. This is for one that was written down in another way since, and
   * it asks no disk, which may not answer.
   * @param {string} folder
   */
  const lieIn = (folder) => places.some((place) => isAmong(resolve(folder), place))

  return {
    may, mayLeave, follow, about, run, listen, stop, handle, lieIn,
    /** End what is running, and write down what it took. */
    async close() {
      stop()
      const waited = Date.now() + 1000
      while (jobs.size > 0 && Date.now() < waited) await new Promise((done) => setTimeout(done, 5))
      if (watching) clearInterval(watching)
      await book.close().catch(() => {})
    },
  }
}

/* ------------------------------------------------------------ the commands */

/** What `--models` says. @param {string | null} file */
export async function listModels(file) {
  const said = file && (await loadSettings(file))
  const { connections, uses, who } = settingsOf(said || fresh())
  if (connections.length === 0) return NONE_CONNECTED
  const nameOf = new Map(connections.map(({ id, name }) => [id, name]))
  return [
    `AI models in ${file}`,
    '',
    ...connections.map(({ kind, name, key, added, address }) =>
      [`${name} (${kind})`, added && `since ${shortText(added, 10)}`, address && `at ${address}`, key && 'with a key'].filter(Boolean).join(', ')),
    '',
    ...USES.map((use) => {
      const is = uses[use]
      return `${USE_WORDS[use]}: ${is ? `${is.model} of ${nameOf.get(is.connection)}` : 'off'}`
    }),
    `Who may ask: ${who === 'everyone' ? 'everybody with an account' : 'only the owner'}`,
  ].join('\n')
}

/** What `--remove-models` does. A file nobody can read is taken away too: there may be keys in it. @param {string | null} file */
export async function removeModels(file) {
  if (file === null) return NONE_CONNECTED
  const isThere = await stat(file).then(() => true, (error) => error?.code !== 'ENOENT')
  const hasLeft = (await leftBeside(file)).length > 0
  if (!isThere && !hasLeft) return NONE_CONNECTED
  const isEmpty = !hasLeft && (await loadSettings(file).then((said) => said.connections.length === 0, () => false))
  await holdingFile(file, async () => {
    await removeLeft(file)
    // A link is only the way there.
    await rm(await realFile(file), { force: true })
    await rm(file, { force: true })
  })
  if (isEmpty) return NONE_CONNECTED
  return 'No AI model is connected any more. The keys were deleted from this computer. To make them worthless, delete them at the service too.'
}

/** What a server left beside the file that ended while it wrote it: the keys are in there too. @param {string} file */
async function leftBeside(file) {
  const real = await realFile(file)
  const [folder, start] = [dirname(real), `${basename(real)}.`]
  const names = await readdir(folder).catch((error) => {
    if (error?.code === 'ENOENT') return []
    throw error
  })
  return names.filter((name) => name.startsWith(start) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(start.length))).map((name) => join(folder, name))
}

/** Only for whoever holds the file: nobody writes one then. @param {string} file */
async function removeLeft(file) {
  for (const one of await leftBeside(file)) await rm(one, { force: true })
}

/** Where a file is or would be, with links followed as far as there is anything. @param {string} path @returns {Promise<string>} */
async function realOf(path) {
  const whole = resolve(path)
  const real = await realpath(whole).catch(() => null)
  if (real !== null) return real
  const above = dirname(whole)
  return above === whole ? whole : join(await realOf(above), basename(whole))
}

/** Whether a file lies among the notes of a folder. No vault knows what is hidden there. @param {string} folder @param {string} file */
function isAmong(folder, file) {
  const way = relative(folder, file)
  // On Windows the way to another drive is the whole path.
  return way !== '' && !isAbsolute(way) && !way.split(sep).some((name) => name.startsWith('.'))
}

/**
 * Refuse files with keys that lie among notes: whoever comes into that vault could
 * fetch them, and notes are copied to other devices and into every backup.
 *
 * One in a hidden folder does not lie among them, as no vault knows those. That is
 * where they are for everybody whose vault is their whole home folder, and a server
 * that no longer starts would keep them from notes it has always given them.
 * @param {string[]} files
 * @param {string[]} vaults
 */
export async function refuseAmongNotes(files, vaults) {
  const folders = await Promise.all(vaults.map(realOf))
  for (const file of files) {
    const real = await realOf(file)
    if (folders.some((folder) => isAmong(folder, real))) {
      throw new Error(
        `${basename(file)} must not lie in a notes folder, where others could read it. Choose another folder for the notes, or keep the accounts elsewhere with --accounts.`,
      )
    }
  }
}
