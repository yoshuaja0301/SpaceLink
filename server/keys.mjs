// @ts-check
/**
 * The keys an AI or a person comes in with, and the rules of the AI apps on
 * this PC.
 *
 * They live in one file beside the accounts, written with the same lock and as
 * private. A key is shown once, when it is made; the file has its hash.
 * `crates/spacelink-server/src/keys.rs` is the same in Rust, and either reads
 * what the other wrote.
 */
import { randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

import { LEVELS, lowerOf, openedSince, rulesOf } from './access.mjs'
import { foldEmail, holdingFile, plainText, sessionId, shortText, writePrivately } from './accounts.mjs'

/** @typedef {import('./access.mjs').Rule} Rule */
/** @typedef {import('./access.mjs').Rules} Rules */

/**
 * One entry of the keys file. An `app` cannot sign in: it is the rules for the
 * app that names itself `id`, and has no `vault`. The hash stays in here.
 * @typedef {object} Key
 * @property {string} id
 * @property {'person' | 'ai' | 'app'} kind
 * @property {string} name
 * @property {string} [vault] the folder of notes it opens
 * @property {Rules} access null for a person nobody made rules for
 * @property {number} [createdAt]
 */

/** The rules of an entry as they were written, which may be anything. @typedef {{ kind: unknown, access: unknown }} Said */

/** @typedef {{ kind: 'person' | 'ai', name: string, vault: string, access: Rule[], beforeAdding?: () => Promise<void> }} NewKey */

/**
 * @typedef {object} Keys
 * @property {() => Promise<Key[]>} list as they stand in the file
 * @property {() => Promise<Said[]>} said what every entry says of folders, those of
 *   kinds a newer version made too
 * @property {(token: string) => Promise<(Key & { vault: string }) | null>} find whose key this is
 * @property {(id: string) => Promise<Rules>} appRules the rules of an AI app, or null when none were made for it
 * @property {(details: NewKey) => Promise<{ key: Key, token: string }>} add
 *   make one; `token` is what is shown this once
 * @property {(who: string, access: Rule[]) => Promise<Key>} setAccess
 *   replace the rules of a key or an app. An app that is known, or `*`, need
 *   not have any yet
 * @property {(who: string) => Promise<Key>} remove
 */

/**
 * The file cannot be read, so nobody knows what a key or an app may do. Whoever
 * asked is not told where it is; `reason` is for whoever looks after the server.
 */
export class KeysError extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super('The keys and rules of this server could not be read. Whoever looks after it can see why with --list-keys.')
    this.name = 'KeysError'
    this.status = 500
    this.reason = reason
  }
}

/** What is said of somebody there is no entry for. */
export class NobodyError extends Error {
  /** @param {string} who */
  constructor(who) {
    super(`There is no key, account or app called "${who}".`)
    this.name = 'NobodyError'
  }
}

export const KEYS_OFF = '--keys "" turns keys off, so there is nowhere to keep one.'

/** The apps rules can be made for before they have been here, by the id each is connected with. */
const APPS = new Map([
  ['*', 'Any other AI app'],
  ['claude-code', 'Claude Code'],
  ['claude-desktop', 'Claude'],
  ['codex', 'ChatGPT Codex'],
  ['antigravity', 'Gemini Antigravity'],
  ['gemini-cli', 'Gemini'],
  ['openclaw', 'OpenClaw'],
  ['copilot', 'GitHub Copilot'],
  ['cursor', 'Cursor'],
])

/** 32 random bytes. The letters before them tell a key from a session. */
const TOKEN = /^slk_[A-Za-z0-9_-]{43}$/
/** An actor's id is no longer, in the history as in the header an app sends. */
const LONGEST_ID = 40
const LONGEST_NAME = 64

/** Whether this looks like a key, and is to be looked for nowhere else. @param {string} token */
export const isKey = (token) => TOKEN.test(token)

/** @param {string} file */
const notValid = (file) =>
  new KeysError(`${file} is not valid JSON. Move it aside to start over, or repair it — it holds every key.`)

/** The file as it is written: with what a newer version put there. @typedef {{ keys: any[] } & Record<string, unknown>} KeysFile */

/**
 * Read it. One that is not there is a server without keys. Anything else that
 * is no list of keys is an error, an empty file too: taken for no keys, every
 * folder hidden from the AI apps would be open to them.
 * @param {string} file
 * @returns {Promise<KeysFile>}
 */
async function load(file) {
  const raw = await readFile(file, 'utf8').catch((error) => {
    if (error?.code === 'ENOENT') return null
    if (error?.code === 'EISDIR') {
      throw new KeysError(`${file} is a folder, not a file. --keys wants the file the keys live in.`)
    }
    throw new KeysError(`${file} could not be read (${error?.code ?? error?.message ?? error}).`)
  })
  if (raw === null) return { version: 1, keys: [] }
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw notValid(file)
  }
  if (!Array.isArray(value?.keys)) throw notValid(file)
  return value
}

/**
 * An entry as the rest of the server knows it, or null for one it does not:
 * of a kind a newer version made, or with nothing to call it by.
 * @param {any} entry
 * @returns {Key | null}
 */
function keyOf(entry) {
  const { id, kind, name, vault, access, createdAt } = entry ?? {}
  if (typeof id !== 'string' || id === '' || (kind !== 'person' && kind !== 'ai' && kind !== 'app')) return null
  return {
    id,
    kind,
    name: (typeof name === 'string' && shortText(name, LONGEST_NAME)) || id,
    ...(typeof vault === 'string' && vault !== '' && kind !== 'app' ? { vault } : {}),
    access: rulesOf(kind === 'person' ? 'person' : 'ai', access),
    ...(Number.isFinite(createdAt) ? { createdAt } : {}),
  }
}

/**
 * The first of `name` with -2, -3 behind it that is not taken.
 * @param {string} name
 * @param {Set<string>} taken
 */
function idFor(name, taken) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, LONGEST_ID).replace(/-$/, '')
  for (let count = 1; ; count += 1) {
    const end = slug === '' || count > 1 ? `-${count}` : ''
    const id = `${(slug || 'key').slice(0, LONGEST_ID - end.length).replace(/-$/, '')}${end}`
    if (!taken.has(id)) return id
  }
}

/**
 * The list as it is kept: it says what counts for everything not named, so it
 * means the same to whoever reads the file.
 * @param {Rule[]} access
 * @param {Key['kind'] | 'account'} kind
 * @param {string} name whose rules they are, for the sentence that refuses them
 * @returns {Rule[]}
 */
export function wholeList(access, kind, name) {
  const person = kind === 'person' || kind === 'account'
  for (const { folder, access: word } of access) {
    if (!LEVELS.some((level) => level === word)) throw notARule(folder === '' ? word : `${folder}=${word}`)
    if (word === 'propose' && person) {
      throw new RuleError(`Only an AI can suggest changes. Give ${plainText(name)} read or write.`)
    }
  }
  if (access.some(({ folder }) => folder === '')) return access
  return [{ folder: '', access: person ? 'write' : 'none' }, ...access]
}

/** A rule that would not count as whoever typed it meant. */
export class RuleError extends Error {}

/** @param {string} typed */
export const notARule = (typed) =>
  new RuleError(`"${typed}" is not a rule. Use none, read, propose or write, for example Private=none.`)

/**
 * @param {string | null} file where the keys live; null turns them off
 * @returns {Keys}
 */
export function createKeys(file) {
  /**
   * What was read last, and of which file: asked for with every request, and
   * read again only when the file is another one. Its time alone does not tell
   * two commands in one tick of the clock apart.
   * @type {{ of: string, entries: { key: Key, hash: unknown }[], said: Said[] }}
   */
  let read = { of: '', entries: [], said: [] }
  const nothing = { of: '', entries: [], said: [] }

  /** What the file says now. @returns {Promise<typeof read>} */
  async function current() {
    if (!file) return nothing
    const info = await stat(file, { bigint: true }).catch((error) => {
      // Only a file that is not there is one without keys: see `accountsStore`.
      if (error?.code === 'ENOENT') return null
      throw new KeysError(`${file} could not be read (${error?.code ?? error?.message ?? error}).`)
    })
    if (!info) return nothing
    const of = `${info.mtimeNs} ${info.size} ${info.ino}`
    if (read.of !== of) {
      const content = await load(file)
      read = { of, entries: known(content), said: content.keys.map((entry) => ({ kind: entry?.kind, access: entry?.access })) }
    }
    return read
  }

  /** Every entry this version knows, in the order of the file. */
  const entries = async () => (await current()).entries

  /** @param {KeysFile} content */
  const known = (content) =>
    content.keys.flatMap((entry) => {
      const key = keyOf(entry)
      return key ? [{ key, entry, hash: entry.hash }] : []
    })

  /**
   * @template T
   * @param {(content: KeysFile, entries: ReturnType<typeof known>) => T | Promise<T>} work
   * @returns {Promise<T>}
   */
  async function change(work) {
    if (!file) throw new Error(KEYS_OFF)
    return holdingFile(file, async () => {
      const content = await load(file)
      const result = await work(content, known(content))
      await writePrivately(file, content)
      return result
    })
  }

  /**
   * The entry somebody at the terminal means, by its id or else by its name. An
   * AI's key can have the id or the name of an app: then it is the key.
   * @param {ReturnType<typeof known>} entries
   * @param {string} who
   */
  function meant(entries, who) {
    /** @param {(key: Key) => boolean} fits */
    const those = (fits) => {
      const all = entries.filter(({ key }) => fits(key))
      const keys = all.filter(({ key }) => key.kind !== 'app')
      return keys.length > 0 ? keys : all
    }
    const byId = those(({ id }) => id === who)
    if (byId.length > 0) return byId[0]
    const named = those(({ name }) => foldEmail(name) === foldEmail(who))
    const ids = [...new Set(named.map(({ key }) => key.id))]
    if (ids.length > 1) throw new Error(`More than one entry is called "${who}". Use its id: ${ids.join(', ')}.`)
    return named[0]
  }

  /**
   * Take the other entries of an app away: one written twice by hand counts
   * twice, and what is done now is meant to count.
   * @param {KeysFile} content
   * @param {ReturnType<typeof known>} entries
   * @param {Key} app
   * @param {object} [kept]
   */
  function dropApp(content, entries, app, kept) {
    const gone = entries.filter(({ key, entry }) => key.kind === 'app' && key.id === app.id && entry !== kept)
    content.keys = content.keys.filter((entry) => !gone.some((one) => one.entry === entry))
  }

  return {
    list: async () => (await entries()).map(({ key }) => key),
    said: async () => (await current()).said,

    async find(token) {
      if (!isKey(token)) return null
      const hash = sessionId(token)
      const found = (await entries()).find((entry) => entry.hash === hash && entry.key.kind !== 'app')
      const vault = found?.key.vault
      return found && vault ? { ...found.key, vault } : null
    },

    async appRules(id) {
      const apps = (await entries()).filter(({ key }) => key.kind === 'app')
      const of = (/** @type {string} */ name) => apps.filter(({ key }) => key.id === name)
      const own = of(id)
      // Written twice by hand, both count.
      return lowerOf((own.length > 0 ? own : of('*')).map(({ key }) => ({ rules: key.access, kind: 'ai' })))
    },

    async add({ kind, name: typed, vault, access: given, beforeAdding }) {
      const name = shortText(typed.normalize('NFC'), LONGEST_NAME)
      if (name === '') throw new Error('A key needs a name.')
      const access = wholeList(given, kind, name)
      return change(async (content, entries) => {
        const keys = entries.filter(({ key }) => key.kind !== 'app')
        if (keys.some(({ key }) => foldEmail(key.name) === foldEmail(name))) {
          throw new Error(`"${name}" already has a key. Remove it first, or choose another name.`)
        }
        await beforeAdding?.()
        const token = `slk_${randomBytes(32).toString('base64url')}`
        // Also those of a newer version's kinds.
        const id = idFor(name, new Set(content.keys.filter((entry) => entry?.kind !== 'app').map((entry) => String(entry?.id))))
        const entry = { id, kind, name, hash: sessionId(token), vault: resolve(vault), access, createdAt: Date.now() }
        content.keys.push(entry)
        return { key: /** @type {Key} */ (keyOf(entry)), token }
      })
    },

    async setAccess(who, given) {
      if (!file) throw new NobodyError(who)
      return change((content, entries) => {
        const found = meant(entries, who)
        /** What counted for an app until now: all it has when it is written twice. @param {string} id */
        const ofApp = (id) => {
          const those = entries.filter(({ key }) => key.kind === 'app' && key.id === id)
          return { rules: lowerOf(those.map(({ key }) => ({ rules: key.access, kind: 'ai' }))), opened: those[0]?.entry.opened }
        }
        if (found) {
          const { key, entry } = found
          const before = key.kind === 'app' ? { ...ofApp(key.id), opened: entry.opened } : { rules: key.access, opened: entry.opened }
          entry.access = wholeList(given, key.kind, key.name)
          entry.opened = openedSince(before, entry.access, key.kind === 'person' ? 'person' : 'ai', Date.now())
          if (found.key.kind === 'app') dropApp(content, entries, found.key, found.entry)
          return /** @type {Key} */ (keyOf(found.entry))
        }
        const name = APPS.get(who)
        if (name === undefined) throw new NobodyError(who)
        const access = wholeList(given, 'app', name)
        const now = Date.now()
        // Until now it was held to what counts for every app, or to nothing.
        const opened = openedSince(ofApp('*'), access, 'ai', now)
        const entry = { id: who, kind: 'app', name, access, createdAt: now, opened }
        content.keys.push(entry)
        return /** @type {Key} */ (keyOf(entry))
      })
    },

    async remove(who) {
      return change((content, entries) => {
        const found = meant(entries, who)
        if (!found) throw new NobodyError(who)
        if (found.key.kind === 'app') dropApp(content, entries, found.key)
        else content.keys = content.keys.filter((entry) => entry !== found.entry)
        return found.key
      })
    },
  }
}
