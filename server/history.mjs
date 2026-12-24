// @ts-check
/**
 * What was changed, by whom, and the text from before.
 *
 * It lives in `<vault>/.spacelink/history/`:
 *
 *   2026-12.<device>.ndjson   the log: one line of JSON for each change
 *   texts/ab/ab12….gz         a text, by the hash of its bytes
 *   known.<device>.json       the hash of every note when this PC last looked
 *   watch.<device>.lock       which process of this PC records outside changes
 *
 * and keeps the texts of what an AI only suggested as well (`proposals.mjs`).
 *
 * Every PC writes only its own files and reads those of all, so a vault in a
 * synced folder gets no conflict copies of them. The files are a contract with
 * the Rust server (`crates/spacelink-server/src/history.rs`), since a vault may
 * be opened by either in turn: `testing/fixtures/history-log/`.
 *
 * Two rules hold throughout:
 *  - a person's change is made whatever goes wrong here;
 *  - an AI's is refused when its history cannot be kept, so that everything an
 *    AI did can be undone.
 */
import { randomBytes } from 'node:crypto'
import { appendFile, lstat, mkdir, open, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gunzip, gzip, gzipSync } from 'node:zlib'

import { sameActor } from './access.mjs'
import { createProposals } from './proposals.mjs'
import { MAX_FILE_BYTES, MAX_KEPT_BYTES, VaultStore, hashOf } from './vaultStore.mjs'

/** @typedef {import('./access.mjs').Actor} Actor */

/**
 * The bytes a file held or is to hold, by their hash, which is empty when
 * nobody read them. `body` is null when there are too many to keep a copy of
 * (`MAX_KEPT_BYTES`), and for a rename, whose text is not kept again.
 * @typedef {{ hash: string, body: Buffer | null, size: number }} Version
 */

/**
 * One change to one file, as the store is about to make it, with the file's
 * lock held. `before` is left out for a file that was not there, and for one
 * that could not be read it is the system's code for why (`EACCES`). `after` is
 * left out when the file goes. A rename has only `after`, and one that is only
 * suggested only `before`: which text it was.
 * @typedef {object} Change
 * @property {'create' | 'edit' | 'remove' | 'rename'} action
 * @property {string} path
 * @property {string} [from] the old name, for a rename
 * @property {Version | { unreadable: string }} [before]
 * @property {Version} [after]
 */

/**
 * Who asked for a change, and what the request said about it.
 * @typedef {object} By
 * @property {Actor} actor
 * @property {string} [client] the open app it came from; a person's saves are joined only within one
 * @property {string} [session] what an AI groups its changes by
 * @property {string[]} [undoes] the entries it takes back
 * @property {string} [restores]
 * @property {boolean} [suggests]
 *   an AI that may only suggest it: it is kept for a person to decide on, and not made
 * @property {{ proposal: string, by: Actor, edited: boolean }} [accepts]
 *   the suggestion it accepts, the person who does, and whether they changed it
 *   first. `actor` is then the AI that suggested it.
 */

/**
 * A line of the log that is a change. There is one more kind, which is no
 * change and is never listed (`Line`).
 * @typedef {object} Entry
 * @property {1} v
 * @property {string} id sorts by time
 * @property {number} time
 * @property {'create' | 'edit' | 'remove' | 'rename'} action
 * @property {string} path
 * @property {string} [from]
 * @property {string} [before] a hash, and the name of the text in `texts/`
 * @property {string} [after]
 * @property {'unknown' | 'too-big'} [noBefore] why the text was not kept
 * @property {'unknown' | 'too-big'} [noAfter]
 * @property {number} [size]
 * @property {Actor} actor
 * @property {string} [session]
 * @property {string[]} [undoes]
 * @property {string} [restores]
 * @property {string} [proposal]
 * @property {Actor} [approvedBy]
 * @property {boolean} [edited]
 * @property {number} [until] when the last of the saves it stands for was made
 * @property {number} [saves]
 * @property {boolean} [late] found afterwards, so `time` is when it was noticed
 * @property {boolean} [void] the change did not happen after all
 */

/**
 * Any line of the log. From a `forget` on, nothing older is known of the files
 * in `names`, whichever PC wrote it.
 * @typedef {Omit<Entry, 'action'> & { action: Entry['action'] | 'forget', names?: string[] }} Line
 */

/**
 * @typedef {object} Query
 * @property {string} [path] with its earlier names
 * @property {string} [actor] an actor's id
 * @property {'person' | 'ai' | 'outside'} [kind]
 * @property {string} [session]
 * @property {number} [since]
 * @property {number} [until]
 * @property {string} [before] an id: only what is older
 * @property {number} [limit]
 */

/** @typedef {Entry & { undone: boolean, textKept: boolean }} Listed `textKept`: whether the text an undo needs is there */
/** @typedef {{ entries: Listed[], next: string | null }} Page */

/**
 * A change that was prepared. `entry` is null when it stands in an earlier
 * entry, or could not be remembered.
 * @typedef {{ entry?: Entry | null, back?: () => Promise<void> }} Token
 */

/** Whether whoever asks may do as much with a file; left out, `read`. @typedef {(path: string, level?: 'read' | 'write') => boolean} Can */

/**
 * @typedef {object} History
 * @property {(change: Change, by: By) => Promise<Token>} prepare
 *   Keeps the texts and the entry, before the change is made. Throws only for
 *   an AI, whose change is then refused.
 * @property {(token: Token) => Promise<void>} failed the change that was prepared did not happen
 * @property {(change: { path: string, after: Version | null }) => Promise<void>} outside
 *   A change seen in the folder that no request made, with the file's lock
 *   held; null for a file that is gone.
 * @property {(options?: { replaced?: boolean }) => Promise<void>} catchUp
 *   The folder is watched from now on, or may have changed unseen: compares it
 *   with what was known of it. `replaced` when it is another folder than before.
 * @property {() => Promise<void>} flush write down what is still only in memory
 * @property {() => Promise<void>} close
 *   The same, and let another process of this PC look after the folder.
 * @property {(query: Query, can: Can, restricted?: boolean) => Promise<Page>} list
 *   Newest first, and only what `can` lets the caller read. For one from whom
 *   something is hidden (`restricted`), an entry names no other they cannot see.
 * @property {(id: string, side: 'before' | 'after', can?: Can) => Promise<{ entry: Entry, body: Buffer | null } | null>} text
 *   Null when there is no such change, or none the caller may see; a null
 *   `body` is a version no longer kept.
 * @property {(ids: string[], can: Can) => Promise<string[]>} mayTakeBack
 *   Those of these entries that somebody held to rules may call undone: each is
 *   a change they could have made themselves. Rejects when the logs cannot be read.
 * @property {(path: string, by: By, can?: Can) => Promise<number>} forget
 *   Erase what is known of a file, with its lock held, under every name of it
 *   the caller may change; how many entries that were, of those they may see.
 * @property {import('./proposals.mjs').Proposals} proposals
 *   what waits for a person to decide. Its texts are kept with these
 * @property {() => { working: boolean, days: number, problem?: string }} working as `/api/vault` says it
 * @property {() => Promise<void>} sweep what is done once a day; here for the tests
 */

/** @type {Actor} */
const OUTSIDE = { kind: 'outside', id: 'outside', name: 'Outside SpaceLink' }

const SECOND = 1000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE

/** A person's saves are one entry until they pause this long, */
const RUN_PAUSE_MS = 10 * MINUTE
/** or have gone on for this long. */
const RUN_LONGEST_MS = 60 * MINUTE
/** How much of a run a crash may cost. */
const RUN_WRITE_MS = MINUTE
/** How often the watch lock is touched, and after how long without it is anybody's. */
const LOCK_TOUCH_MS = 5 * SECOND
const LOCK_STALE_MS = 15 * SECOND
/**
 * How long a file is still before what happened to it outside is written down:
 * one that goes may come back under another name, one that is emptied is about
 * to be written, and an attachment being copied in changes with every piece.
 */
const SETTLE_MS = 2 * SECOND
/** Outside changes closer together than this are one group: a git checkout, a synced folder. */
const OUTSIDE_GROUP_MS = 5 * SECOND
const KNOWN_WRITE_MS = 10 * MINUTE
/** A person's save waits no longer than this for what was known of the vault to be read. */
const PERSON_WAIT_MS = SECOND
/** The biggest note copied before anybody has changed it. */
const FIRST_COPY_BYTES = 1024 * 1024
/** Not more: Node has four threads for files, and those who opened the vault wait for them too. */
const FIRST_COPY_AT_ONCE = 2
/** Under this a text is packed at once: handing it to another thread takes longer. */
const PACK_AT_ONCE_BYTES = 32 * 1024
/** Texts this young are never dropped to make room, or an AI could push a person's out by writing a lot. */
const ALWAYS_KEPT_MS = 7 * DAY
/** In a synced folder a text can arrive well before the log that names it. */
const UNNAMED_KEPT_MS = 2 * DAY
/** Another PC's files are its own to clear, until this long after they should have been. */
const OTHERS_KEPT_MS = 30 * DAY
/** How long an outside entry is held against another PC's log, which may come after its notes. */
const SAME_CHANGE_MS = DAY

const HASH = /^[0-9a-f]{64}$/
const ID = /^[0-9a-z]{9}-[0-9a-f]{8}$/
const LOG_NAME = /^(\d{4}-(?:0[1-9]|1[0-2]))\.([0-9a-f]{8})\.ndjson$/
const KNOWN_NAME = /^known\.([0-9a-f]{8})\.json$/
const LOCK_NAME = /^watch\.([0-9a-f]{8})\.lock$/
/** Half-written files, and a text on its way out. None ends as a finished one does. */
const TEMP_PREFIX = '.tmp-'

const pack = promisify(gzip)

/**
 * How hard to pack a text. A picture is packed already: doing it again costs a
 * big one a quarter of a second, and wins nothing. Its first part tells.
 * @param {Buffer} body
 */
function levelFor(body) {
  const part = body.subarray(0, PACK_AT_ONCE_BYTES)
  return gzipSync(part, { level: 1 }).length > part.length * 0.95 ? 0 : undefined
}
const unpack = promisify(gunzip)

/** Whether a file is text whose every version is known, also from before anybody changed it. */
const isTextFile = (/** @type {string} */ path) => /\.(md|base|canvas)$/i.test(path)
/** The month a time is in, as the logs are named. @param {number} time */
const monthOf = (time) => new Date(time).toISOString().slice(0, 7)
/** The first moment after a month. @param {string} month */
const endOf = (month) => Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)
const isMissing = (/** @type {any} */ error) => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
const temporaryName = () => `${TEMP_PREFIX}${randomBytes(8).toString('hex')}`

/** A refusal the caller is meant to read. */
export class HistoryRefusal extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message)
    this.name = 'HistoryRefusal'
    this.status = status
  }
}

/** @param {string} code */
const notKept = (code) =>
  new HistoryRefusal(503, `The change was not saved, because its history could not be kept. (${code})`)

const codeOf = (/** @type {any} */ error) => (typeof error?.code === 'string' ? error.code : 'unknown')

const isString = (/** @type {unknown} */ value) => typeof value === 'string'
const isWhole = (/** @type {unknown} */ value) => Number.isSafeInteger(value)
const isCount = (/** @type {any} */ value) => Number.isSafeInteger(value) && value >= 0
const isStrings = (/** @type {unknown} */ value) => Array.isArray(value) && value.every(isString)
/** @param {...string} words */
const oneOf = (...words) => (/** @type {any} */ value) => words.includes(value)

/** @typedef {[key: string, fits: (value: unknown) => boolean, needed?: boolean]} Key */

/** @type {Key[]} */
export const ACTOR_KEYS = [
  ['kind', oneOf('person', 'ai', 'outside'), true],
  ['id', isString, true],
  ['name', isString, true],
  ['via', oneOf('token', 'account', 'key', 'app')],
  ['device', isString],
]
export const isActor = (/** @type {unknown} */ value) => shaped(value, ACTOR_KEYS) !== null

/** @type {Key[]} The keys of a line, in the order they are written in. */
const LINE_KEYS = [
  ['v', isCount, true],
  ['id', isString, true],
  ['time', isWhole, true],
  ['action', oneOf('create', 'edit', 'remove', 'rename', 'forget'), true],
  ['path', isString, true],
  ['from', isString],
  ['names', isStrings],
  ['before', isString],
  ['after', isString],
  ['noBefore', oneOf('unknown', 'too-big')],
  ['noAfter', oneOf('unknown', 'too-big')],
  ['size', isCount],
  ['actor', isActor, true],
  ['session', isString],
  ['undoes', isStrings],
  ['restores', isString],
  ['proposal', isString],
  ['approvedBy', isActor],
  ['edited', (value) => typeof value === 'boolean'],
  ['until', isWhole],
  ['saves', isCount],
  ['late', (value) => typeof value === 'boolean'],
  ['void', (value) => typeof value === 'boolean'],
]

/**
 * The value with these keys in this order and no others, those with nothing to
 * say left out; null when one that is needed is missing, or one does not fit.
 * @param {unknown} value
 * @param {Key[]} keys
 * @returns {any}
 */
export function shaped(value, keys) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const from = /** @type {Record<string, any>} */ (value)
  /** @type {Record<string, unknown>} */
  const kept = {}
  for (const [key, fits, needed] of keys) {
    const one = from[key]
    if (one === undefined || one === null) {
      if (needed) return null
      continue
    }
    if (!fits(one)) return null
    if (one === false || (Array.isArray(one) && one.length === 0)) continue
    kept[key] = one
  }
  return kept
}

/**
 * A line of the log ready to be written, or as it was read. Its actors, too,
 * have no key that is not known here.
 * @param {unknown} value
 * @returns {Line | null}
 */
function lineOf(value) {
  const line = shaped(value, LINE_KEYS)
  // Lines are sorted and asked for by their ids.
  if (!line || !ID.test(line.id)) return null
  line.actor = shaped(line.actor, ACTOR_KEYS)
  if (line.approvedBy) line.approvedBy = shaped(line.approvedBy, ACTOR_KEYS)
  return line
}

/**
 * What of a value can be said of one side of a change.
 * @param {Version | { unreadable: string } | undefined} version
 * @returns {{ hash?: string, none?: 'unknown' | 'too-big', body: Buffer | null, size?: number }}
 */
export function sideOf(version) {
  if (!version) return { body: null }
  if ('unreadable' in version) return { none: 'unknown', body: null }
  const hash = version.hash || undefined
  if (version.body && version.body.length <= MAX_KEPT_BYTES) return { hash, body: version.body, size: version.body.length }
  return { hash, none: version.size > MAX_KEPT_BYTES ? 'too-big' : 'unknown', body: null, size: version.size }
}

/**
 * The texts, each once, by the hash of its bytes.
 * @param {string} folder
 */
function openTexts(folder) {
  /** How many bytes were written here, for whoever watches how full it gets. */
  let written = 0
  /** Texts a change is being prepared with, whose entry does not name them yet. @type {Map<string, number>} */
  const inHand = new Map()

  const fileOf = (/** @type {string} */ hash) => join(folder, hash.slice(0, 2), `${hash}.gz`)

  /** @param {string} hash */
  async function has(hash) {
    if (!HASH.test(hash)) return false
    const info = await stat(fileOf(hash)).catch(() => null)
    // Nothing packed is shorter. One cut to nothing by a power cut is written
    // again when its text comes by.
    return info !== null && info.size >= 20
  }

  /**
   * Keep a text. One that is there already is made young again, so that the
   * sweep leaves it alone until its new entry can be read.
   * @param {string} hash
   * @param {Buffer} body
   * @param {boolean} [flush] on the disk itself before this is done
   */
  async function keep(hash, body, flush = false) {
    const file = fileOf(hash)
    if (await has(hash)) {
      const now = new Date()
      try {
        await utimes(file, now, now)
        return
      } catch (error) {
        // Swept away since the look, or another user's: written anew then.
        if (!isMissing(error) && error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error
      }
    }
    const packed = body.length < PACK_AT_ONCE_BYTES ? gzipSync(body) : await pack(body, { level: levelFor(body) })
    const temporary = join(dirname(file), temporaryName())
    try {
      await writeFile(temporary, packed, { mode: 0o600, flag: 'wx', flush }).catch(async (error) => {
        if (error?.code !== 'ENOENT') throw error
        for (const above of [folder, dirname(file)]) {
          await mkdir(above, { mode: 0o700 }).catch((made) => {
            if (made?.code !== 'EEXIST') throw made
          })
        }
        await writeFile(temporary, packed, { mode: 0o600, flag: 'wx', flush })
      })
      await rename(temporary, file)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      throw error
    }
    written += packed.length
  }

  /**
   * A text, or null when it is not kept, or is not what its name says.
   * @param {string} hash
   */
  async function read(hash) {
    if (!HASH.test(hash)) return null
    try {
      const body = /** @type {Buffer} */ (await unpack(await readFile(fileOf(hash)), { maxOutputLength: MAX_KEPT_BYTES }))
      return hashOf(body) === hash ? body : null
    } catch {
      return null
    }
  }

  /**
   * Take a text away, unless it was used again since `youngest`. It is moved
   * aside for the last look: whoever wants it from then on finds it gone and
   * writes it anew, and whoever made it young just before is seen.
   * @param {string} hash
   * @param {number} [youngest]
   * @param {() => Promise<boolean>} [named] whether an entry names it by now, asked at that last look
   */
  async function drop(hash, youngest = Infinity, named) {
    const file = fileOf(hash)
    const aside = join(dirname(file), temporaryName())
    try {
      if (youngest !== Infinity && (await stat(file)).mtimeMs >= youngest) return false
      await rename(file, aside)
      let wanted = true
      try {
        // In hand first: whoever let go of it since has written its entry.
        wanted = (await stat(aside)).mtimeMs >= youngest || (named !== undefined && (inHand.has(hash) || (await named())))
      } finally {
        // Also when that cannot be told.
        if (wanted) await rename(aside, file)
      }
      if (wanted) return false
      await unlink(aside)
      return true
    } catch (error) {
      if (isMissing(error)) return false
      throw error
    }
  }

  /** The names of all the texts, a folder at a time, with what was left half-written. */
  async function* names() {
    for (const part of await readdir(folder).catch(() => /** @type {string[]} */ ([]))) {
      if (!/^[0-9a-f]{2}$/.test(part)) continue
      const files = await readdir(join(folder, part)).catch(() => /** @type {string[]} */ ([]))
      yield {
        texts: files.filter((name) => name.endsWith('.gz')).map((name) => name.slice(0, -3)).filter((hash) => HASH.test(hash)),
        left: files.filter((name) => name.startsWith(TEMP_PREFIX)).map((name) => join(folder, part, name)),
      }
    }
  }

  /** @param {(string | undefined)[]} hashes */
  function hold(hashes) {
    const held = hashes.filter((hash) => hash !== undefined)
    for (const hash of held) inHand.set(hash, (inHand.get(hash) ?? 0) + 1)
    return () => {
      for (const hash of held) {
        const left = (inHand.get(hash) ?? 1) - 1
        if (left > 0) inHand.set(hash, left)
        else inHand.delete(hash)
      }
    }
  }

  return {
    has, keep, read, drop, names, hold, inHand,
    /** @param {string} hash */
    sizeOf: async (hash) => (HASH.test(hash) ? ((await stat(fileOf(hash)).catch(() => null))?.size ?? 0) : 0),
    written: () => written,
  }
}

/**
 * One log as far as it was read.
 * @typedef {object} ReadLog
 * @property {bigint} file which file it was: a log cleared by the sweep is another
 * @property {number} offset
 * @property {Map<string, Line>} lines by id; the last line with an id counts
 * @property {Map<string, Line[]>} last the newest line about each path, after those of the minute before it
 */

/**
 * The logs of all PCs, read together. What was read stays in memory, and only
 * what was added since is read again.
 * @param {string} folder
 */
function openLogs(folder) {
  /** @type {Map<string, ReadLog>} */
  const logs = new Map()
  /** Each month's lines, oldest first, until one of its logs changes. @type {Map<string, Line[]>} */
  const months = new Map()
  /** Who is told of every line read from now on: a sweep, an erasing. @type {Set<(line: Line) => void>} */
  const readers = new Set()
  // One reader at a time: two would both add what they found.
  let turn = Promise.resolve()

  /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  function inTurn(work) {
    const done = turn.then(work)
    turn = done.then(() => undefined, () => undefined)
    return done
  }

  /** The names of the logs there are. */
  async function names() {
    const found = await readdir(folder).catch((error) => {
      if (isMissing(error)) return /** @type {string[]} */ ([])
      throw error
    })
    return found.filter((name) => LOG_NAME.test(name))
  }

  /**
   * @param {ReadLog} log
   * @param {string} text one line of it
   */
  function take(log, text) {
    let line
    try {
      line = lineOf(JSON.parse(text))
    } catch {
      return // torn, or damaged: it costs only itself
    }
    if (!line) return
    for (const reader of readers) reader(line)
    log.lines.set(line.id, line)
    for (const path of line.from === undefined ? [line.path] : [line.path, line.from]) {
      const others = (log.last.get(path) ?? []).filter(({ id }) => id !== line.id)
      if (!line.void) others.push(line)
      others.sort((a, b) => (a.id < b.id ? -1 : 1))
      const newest = others.at(-1)?.time ?? 0
      log.last.set(path, others.filter((one, index) => index === others.length - 1 || newest - one.time < MINUTE))
    }
  }

  /**
   * Read what was added to one log since the last time.
   * @param {string} name
   */
  async function readOn(name) {
    const month = name.slice(0, 7)
    const handle = await open(join(folder, name), 'r').catch((error) => {
      if (isMissing(error)) return null
      throw error
    })
    if (!handle) {
      if (logs.delete(name)) months.delete(month)
      return
    }
    try {
      const info = await handle.stat({ bigint: true })
      let log = logs.get(name)
      if (!log || log.file !== info.ino || Number(info.size) < log.offset) {
        log = { file: info.ino, offset: 0, lines: new Map(), last: new Map() }
        logs.set(name, log)
        months.delete(month)
      }
      if (Number(info.size) === log.offset) return
      let rest = Buffer.alloc(0)
      let seen = 0
      for (;;) {
        const piece = Buffer.allocUnsafe(1024 * 1024)
        const { bytesRead } = await handle.read(piece, 0, piece.length, log.offset + rest.length)
        if (bytesRead === 0) break // a last line without its end is read again once it has one
        const whole = Buffer.concat([rest, piece.subarray(0, bytesRead)])
        const end = whole.lastIndexOf(0x0a) + 1
        for (const text of whole.toString('utf8', 0, end).split('\n')) {
          if (text === '') continue
          take(log, text)
          // Everybody else is served in between: a year of an AI's work is a lot of lines.
          if (++seen % 1000 === 0) await nextTurn()
        }
        rest = Buffer.from(whole.subarray(end))
        log.offset += end
        if (end > 0) months.delete(month)
      }
    } finally {
      await handle.close()
    }
  }

  /** The months there are logs of, the newest first. */
  const all = async () => [...new Set((await names()).map((name) => name.slice(0, 7)))].sort().reverse()

  /**
   * The lines of one month, oldest first.
   * @param {string} month
   * @returns {Promise<Line[]>}
   */
  const linesOf = (month) =>
    inTurn(async () => {
      for (const name of await names()) if (name.startsWith(month)) await readOn(name)
      let lines = months.get(month)
      if (!lines) {
        lines = [...logs].flatMap(([name, log]) => (name.startsWith(month) ? [...log.lines.values()] : []))
        lines.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        months.set(month, lines)
      }
      return lines
    })

  /**
   * Those of one PC.
   * @param {string} month
   * @param {string} device
   */
  const linesBy = async (month, device) => {
    await linesOf(month)
    const lines = [...(logs.get(`${month}.${device}.ndjson`)?.lines.values() ?? [])]
    return lines.sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  /** @param {number} since */
  const readSince = (since) =>
    inTurn(async () => {
      const month = monthOf(since)
      for (const name of await names()) if (name.slice(0, 7) >= month) await readOn(name)
    })

  return {
    names, all, linesOf, linesBy, readSince,
    /**
     * The newest line about a path in what was read, last, and with it those of
     * the minute before.
     * @param {string} path
     */
    lastAbout(path) {
      const lines = [...logs.values()].flatMap((log) => log.last.get(path) ?? [])
      return lines.sort((a, b) => (a.id < b.id ? -1 : 1))
    },
    /** Tell of every line read from now on, until what this gives is called. @param {(line: Line) => void} reader */
    onRead(reader) {
      readers.add(reader)
      return () => void readers.delete(reader)
    },
    /** Keep only the months from `month` on in memory. @param {string} month */
    letGo(month) {
      for (const name of logs.keys()) if (name.slice(0, 7) < month) logs.delete(name)
      for (const one of months.keys()) if (one < month) months.delete(one)
    },
  }
}

/** @typedef {{ entry: Entry, undone: boolean, hidden: boolean }} Seen `hidden`: listed already, as what another PC did */

/**
 * What the lines come to, newest first: without those that did not happen, are
 * erased or too old, and with what was taken back since.
 * @param {ReturnType<typeof openLogs>} logs
 * @param {number} oldest
 * @param {(entry: Line) => boolean} [visible] whether whoever asks may see it.
 *   One they may not is given all the same, but makes no difference to another
 * @returns {AsyncGenerator<Iterable<Seen>>} a month at a time
 */
async function* newestFirst(logs, oldest, visible = () => true) {
  /** The names that were erased, and by which line. @type {Map<string, string>} */
  const erased = new Map()
  /** @type {Set<string>} */
  const undone = new Set()

  /** @type {Map<Line[], Map<string, Line[]>>} */
  const paths = new Map()
  /** Whether somebody known made this outside change: their PC's log came later than their note did. */
  const madeByOther = (/** @type {Line} */ entry, /** @type {Line[][]} */ around) =>
    around.some((lines) => {
      let byPath = paths.get(lines)
      if (!byPath) {
        byPath = new Map()
        for (const line of lines) {
          if (line.actor.kind === 'outside' || line.void || line.action === 'forget') continue
          const same = byPath.get(line.path)
          if (same) same.push(line)
          else byPath.set(line.path, [line])
        }
        paths.set(lines, byPath)
      }
      return byPath
        .get(entry.path)
        ?.some(
          (other) =>
            other.before === entry.before &&
            other.after === entry.after &&
            Math.abs((other.until ?? other.time) - entry.time) < SAME_CHANGE_MS &&
            visible(other),
        )
    })

  /** @param {Line[]} lines @param {Line[][]} around @returns {Generator<Seen>} */
  function* seen(lines, around) {
    for (let at = lines.length - 1; at >= 0; at -= 1) {
      const line = lines[at]
      if (line.action === 'forget') {
        for (const name of [line.path, ...(line.names ?? [])]) if (!erased.has(name)) erased.set(name, line.id)
        continue
      }
      if (line.void || (line.until ?? line.time) < oldest) continue
      if (erased.has(line.path) || (line.from !== undefined && erased.has(line.from))) continue
      const takenBack = undone.has(line.id)
      if (!takenBack && visible(line)) for (const id of line.undoes ?? []) undone.add(id)
      yield {
        entry: /** @type {Entry} */ (line),
        undone: takenBack,
        hidden: line.actor.kind === 'outside' && madeByOther(line, around),
      }
    }
  }

  const months = (await logs.all()).filter((month) => endOf(month) + RUN_LONGEST_MS >= oldest)
  /** @type {Line[]} */
  let newer = []
  let lines = months.length > 0 ? await logs.linesOf(months[0]) : []
  for (const [index, month] of months.entries()) {
    /** @type {Line[] | null} */
    let older = null
    const from = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)
    const reachesBack = lines.some((line) => line.actor.kind === 'outside' && line.time < from + SAME_CHANGE_MS)
    if (reachesBack && index + 1 < months.length) older = await logs.linesOf(months[index + 1])
    yield seen(lines, older ? [newer, lines, older] : [newer, lines])
    paths.delete(newer)
    newer = lines
    if (index + 1 < months.length) lines = older ?? (await logs.linesOf(months[index + 1]))
  }
}

/**
 * Whether an entry may be seen: both names of a rename, or it would tell of a
 * file in a folder that is hidden.
 * @param {Can} can
 */
const seenBy = (can) => (/** @type {Pick<Entry, 'path' | 'from'>} */ { path, from }) => can(path) && (from === undefined || can(from))

/**
 * The entries about one path, back through its earlier names. A name it was
 * renamed from counts for what is older than that rename.
 * @param {string} path
 * @param {(entry: Entry) => boolean} [mayFollow] whether a rename leads back to the earlier name
 */
function followed(path, mayFollow = () => true) {
  /** @type {Map<string, string | null>} up to which id each name counts */
  const names = new Map([[path, null]])
  const isOf = (/** @type {string} */ name, /** @type {string} */ id) => {
    const bound = names.get(name)
    return bound === null || (bound !== undefined && id < bound)
  }
  return {
    names,
    /** @param {Entry} entry asked newest first */
    isAbout(entry) {
      if (isOf(entry.path, entry.id)) {
        if (entry.from !== undefined && !names.has(entry.from) && mayFollow(entry)) names.set(entry.from, entry.id)
        return true
      }
      return entry.from !== undefined && isOf(entry.from, entry.id)
    },
  }
}

/**
 * A person's saves of one note that are one entry.
 * @typedef {object} Run
 * @property {Entry} entry as it is now; the log may be a minute behind
 * @property {string | undefined} client
 * @property {number} last when the last save was made
 * @property {Buffer | null} body the text of `entry.after`, until it is written
 * @property {boolean} lineBehind whether the log says something else
 * @property {number} writtenAt by a clock that only goes forward
 * @property {ReturnType<typeof setTimeout> | null} timer
 * @property {Promise<void>} writing
 * @property {boolean} ended
 */

/**
 * The history of one vault. Making it touches no disk.
 * @param {string} root the folder of notes
 * @param {object} [options]
 * @param {number} [options.days] how long old versions are kept
 * @param {number} [options.megabytes] how much space they may take
 * @param {string} [options.device] this PC, in the names of its files: 8 hex digits. Left out, a new one
 * @param {boolean} [options.recordOutside] whether this process may be the one that records what is changed outside
 * @param {VaultStore} [options.store] the store of this folder, whose locks and hashes are used
 * @param {() => Promise<unknown>} [options.answering]
 *   whether the drive the folder is on answers, asked before anything that no
 *   request waits for: each call to one that does not costs a thread that saves
 *   need, for good. Rejects when it does not, and lets requests go first
 * @param {(entry: Entry) => void} [options.onEntry]
 *   told of every entry that did not come from the change of a `prepare`, except
 *   those `catchUp` finds
 * @param {(proposal: import('./proposals.mjs').Proposal) => void} [options.onSettled]
 *   told of every suggestion that was turned down because its note's history was erased
 * @returns {History}
 */
export function createHistory(root, options = {}) {
  const { days = 90, megabytes = 1000, recordOutside = true, answering = async () => {}, onEntry, onSettled } = options
  const store = options.store ?? new VaultStore(root)
  const device = /^[0-9a-f]{8}$/.test(options.device ?? '') ? /** @type {string} */ (options.device) : randomBytes(4).toString('hex')
  const folder = join(store.root, '.spacelink', 'history')
  const knownFile = join(folder, `known.${device}.json`)
  const lockFile = join(folder, `watch.${device}.lock`)
  const lockId = randomBytes(8).toString('hex')
  const limit = megabytes * 1_000_000
  const texts = openTexts(join(folder, 'texts'))
  let logs = openLogs(folder)

  // --- Whether it can be kept ---

  /** Why it cannot be kept: the system's code. @type {string | null} */
  let trouble = null
  let saidTrouble = false
  /** Whether it is over its size with nothing old enough to drop. */
  let full = false
  let probedAt = -Infinity

  /** @param {any} error */
  function troubled(error) {
    // A drive that is away is its own trouble, which the vault tells of.
    if (error?.name === 'VaultUnreachableError') return
    trouble = codeOf(error)
    if (saidTrouble) return
    saidTrouble = true
    process.stderr.write(
      `SpaceLink: history cannot be kept for ${store.root} (${trouble}). Notes are saved as usual; AI changes are refused.\n`,
    )
  }

  /** When the folder was last looked at, by a clock that only goes forward. */
  let soundAt = -Infinity
  /** Whether it was there before. */
  let had = false
  /** @type {Promise<void> | null} */
  let looking = null

  /**
   * Make sure the folder is there, and is one: nothing is written through a
   * link. Looked at anew every few seconds.
   */
  async function sound() {
    if (performance.now() - soundAt < LOCK_TOUCH_MS) return
    if (!looking) {
      const mine = look(true).finally(() => {
        if (looking === mine) looking = null
      })
      looking = mine
    }
    await looking
    soundAt = performance.now()
  }

  /**
   * @param {boolean} make
   * @returns {Promise<void>}
   */
  async function look(make) {
    for (const [index, place] of [dirname(folder), folder, join(folder, 'texts')].entries()) {
      const info = await lstat(place).catch((error) => {
        if (error?.code === 'ENOENT') return null
        throw error
      })
      if (info) {
        if (!info.isDirectory()) throw Object.assign(new Error(`${place} is not a folder`), { code: 'ENOTDIR' })
        continue
      }
      if (!make) return
      if (index === 2) break // made with the first text
      // Where a drive was unmounted an empty folder is left. A history begun
      // there would say that every note had been deleted.
      if (had && (await readdir(store.root)).length === 0) {
        throw Object.assign(new Error(`${store.root} is empty`), { code: 'ENOENT' })
      }
      await mkdir(place, { mode: 0o700 }).catch((error) => {
        if (error?.code !== 'EEXIST') throw error
      })
      if (index === 1) {
        // Not for git, whose history is another.
        await writeFile(join(folder, '.gitignore'), '*\n', { mode: 0o600, flag: 'wx' }).catch((error) => {
          if (error?.code !== 'EEXIST') throw error
        })
      }
    }
    had = true
  }

  /**
   * Do something in the folder, which may have been taken away since the last look.
   * @template T
   * @param {() => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function inFolder(work) {
    await sound()
    try {
      return await work()
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      soundAt = -Infinity
      await sound()
      return work()
    }
  }

  /** Whether it can be kept again, asked by writing something. */
  async function probe() {
    probedAt = performance.now()
    const file = join(folder, temporaryName())
    try {
      await answering()
      await inFolder(() => writeFile(file, '', { mode: 0o600, flag: 'wx' }))
      await unlink(file)
      trouble = null
    } catch (error) {
      troubled(error)
    }
  }

  // --- The log ---

  let lastMs = 0
  let lastRandom = 0

  /**
   * A name for an entry that sorts after every one made here before, also when
   * the clock was put back or two are made in one millisecond.
   * @param {number} time
   * @param {string} [after] and after this one of another PC
   */
  function nextId(time, after) {
    if (after !== undefined && ID.test(after)) {
      const [ms, random] = [parseInt(after.slice(0, 9), 36), parseInt(after.slice(10), 16)]
      if (ms > lastMs || (ms === lastMs && random > lastRandom)) [lastMs, lastRandom] = [ms, random]
    }
    const random = randomBytes(4).readUInt32BE()
    if (time > lastMs) [lastMs, lastRandom] = [time, random]
    else {
      lastRandom += 1 + (random & 0xffff)
      if (lastRandom > 0xffffffff) [lastMs, lastRandom] = [lastMs + 1, random & 0xffff]
    }
    return `${lastMs.toString(36).padStart(9, '0')}-${lastRandom.toString(16).padStart(8, '0')}`
  }

  /**
   * Add a line, in one write with a line end before it too: a line torn by a
   * crash or a full disk costs only itself. One written again goes where it
   * was, by its time.
   * @param {Line} line
   * @param {boolean} [flush] on the disk itself before this is done
   */
  async function append(line, flush = false) {
    const text = `\n${JSON.stringify(lineOf(line))}\n`
    await inFolder(() => appendFile(join(folder, `${monthOf(line.time)}.${device}.ndjson`), text, { mode: 0o600, flush }))
    trouble = null
  }

  /**
   * An entry is of the time its id says, which is not the clock's once that was
   * put back: its month is its log, and the logs are gone through by id. In the
   * log of the month before it was not found.
   * @param {Partial<Line>} said @param {string} [after]
   */
  function newLine(said, after) {
    const id = nextId(Date.now(), after)
    return /** @type {Line} */ (lineOf({ v: 1, id, time: lastMs, ...said }))
  }

  // --- What waits for a person to decide ---

  /** The lines of a month that erase something. @type {WeakMap<Line[], Line[]>} */
  const erasings = new WeakMap()

  /**
   * The names that were erased since a time, each by the last line that did.
   * Asked with every list of the suggestions, so a month is gone through once.
   * @param {number} since
   */
  async function erasedSince(since) {
    /** @type {Map<string, import('./proposals.mjs').Erasing>} */
    const erased = new Map()
    if (!(await readable())) return erased
    for (const month of await logs.all()) {
      if (endOf(month) <= since) break
      const lines = await logs.linesOf(month)
      let those = erasings.get(lines)
      if (!those) erasings.set(lines, (those = lines.filter(({ action }) => action === 'forget')))
      for (const { id, time, actor, path, names = [] } of those) {
        for (const name of [path, ...names]) if ((erased.get(name)?.id ?? '') < id) erased.set(name, { id, time, actor })
      }
    }
    return erased
  }

  const proposals = createProposals(store.root, {
    ready: sound,
    stamp: () => ({ id: nextId(Date.now()), time: lastMs }),
    texts: { has: texts.has, keep: (hash, body) => keepText(hash, body, true), read: texts.read, hold: texts.hold },
    erased: erasedSince,
    isPath(path) {
      try {
        return store.resolvePath(path).relative === path
      } catch {
        return false
      }
    },
    onSettled(proposal) {
      try {
        onSettled?.(proposal)
      } catch (error) {
        process.stderr.write(`SpaceLink: could not announce a change (${/** @type {any} */ (error)?.message ?? error}).\n`)
      }
    },
  })

  // --- What is known of the vault ---

  /** The hash each file has, as far as it is known. @type {Map<string, string>} */
  let files = new Map()
  /** The entry that told what a path holds, where that was not long ago. @type {Map<string, string>} */
  const told = new Map()
  /** Files that are there and are no text: what they hold is not known until they change. @type {Set<string>} */
  let others = new Set()
  /** Whether the folder has been gone through, so that a file not known of is a new one. */
  let walked = false
  /** Whether `files` says something `known.<device>.json` does not. */
  let knownBehind = false
  let knownAt = 0
  /**
   * When each path last changed here, for the few seconds in which a look at the
   * folder may still have seen it as it was.
   * @type {Map<string, number>}
   */
  const recent = new Map()

  /**
   * @param {string} path
   * @param {string | undefined} hash undefined for a file nobody read
   */
  function put(path, hash) {
    if (hash) files.set(path, hash)
    else files.delete(path)
    if (!isTextFile(path)) others.add(path)
    recent.set(path, performance.now())
    knownBehind = true
  }

  /** @param {string} path */
  function lift(path) {
    files.delete(path)
    others.delete(path)
    recent.set(path, performance.now())
    knownBehind = true
  }

  /** What is known of a path, to be put back. @param {string} path */
  function asItWas(path) {
    const [hash, other] = [files.get(path), others.has(path)]
    return () => {
      if (hash !== undefined || other) put(path, hash)
      else lift(path)
    }
  }

  /**
   * The hashes a PC knew of when it last looked.
   * @param {string} file
   * @returns {Promise<{ time: number, files: [string, string][] } | null>}
   */
  async function readKnown(file) {
    try {
      const said = JSON.parse(await readFile(file, 'utf8'))
      if (typeof said?.files !== 'object' || said.files === null || !isCount(said.time)) return null
      return { time: said.time, files: Object.entries(said.files).filter(([, hash]) => typeof hash === 'string' && HASH.test(hash)) }
    } catch {
      return null // not there, or torn: the folder is gone through as the first time
    }
  }

  async function writeKnown() {
    if (!holding || !walked || !knownBehind) return
    knownBehind = false
    knownAt = performance.now()
    const texted = [...files].filter(([path]) => isTextFile(path))
    const text = JSON.stringify({ v: 1, time: Date.now(), files: Object.fromEntries(texted) })
    const temporary = join(folder, temporaryName())
    try {
      await inFolder(() => writeFile(temporary, text, { mode: 0o600, flag: 'wx' }))
      await rename(temporary, knownFile)
    } catch (error) {
      knownBehind = true
      await unlink(temporary).catch(() => {})
      throw error
    }
  }

  /** @param {Map<string, string>} known @param {Line} line */
  function apply(known, line) {
    if (line.void || line.action === 'forget') return
    if (line.from !== undefined) known.delete(line.from)
    if (line.after && isTextFile(line.path)) known.set(line.path, line.after)
    else known.delete(line.path)
  }

  /** Since when the logs say more than `files` was read with. */
  let knownSince = Date.now()

  /**
   * Read what was known: the hashes this PC wrote down, and every change since.
   * Changes made here while that is read are newer.
   */
  async function load() {
    const [began, mine] = [performance.now(), era]
    const said = await readKnown(knownFile)
    if (mine !== era) return
    if (!said) {
      walked = false
      return
    }
    const known = new Map(said.files)
    /** By which line. @type {Map<string, string>} */
    const learned = new Map()
    // A little more than was asked for harms nothing: the last line about a
    // file is the one that counts.
    const since = Math.min(said.time, Date.now()) - 2 * MINUTE
    knownSince = since
    const first = monthOf(since - RUN_LONGEST_MS)
    for (const month of (await logs.all()).filter((one) => one >= first).reverse()) {
      // Another PC's may be about a text that is still on its way.
      for (const line of await logs.linesBy(month, device)) {
        if ((line.until ?? line.time) < since) continue
        apply(known, line)
        for (const path of [line.path, line.from]) if (path !== undefined) learned.set(path, line.id)
      }
    }
    if (mine !== era) return
    // What a file held before that is news when it does so again.
    for (const [path, id] of learned) if (id > (told.get(path) ?? '')) told.set(path, id)
    for (const [path, at] of recent) {
      if (at < began) continue
      const hash = files.get(path)
      if (hash) known.set(path, hash)
      else known.delete(path)
    }
    files = known
    // Killed before it was written down: the next start would read it all again.
    if (learned.size) knownBehind = true
    walked = true
  }

  // --- The one process of this PC that looks after the folder ---

  let holding = false
  let closed = false
  /** @type {ReturnType<typeof setInterval> | null} */
  let ticking = null
  /** @type {Promise<void> | null} */
  let beginning = null
  /** Whether that is done, so that nobody has to wait for it. */
  let begun = false
  /** Counts the folders that have been at the vault's path: a look at one says nothing about the next. */
  let era = 0

  const lockHolder = async () => (await readFile(lockFile, 'utf8').catch(() => '')).trim()

  async function touchLock() {
    const now = new Date()
    await utimes(lockFile, now, now)
  }

  /** Take the lock, if nobody has it who still lives. */
  async function takeLock() {
    if (holding || closed || !recordOutside) return holding
    const mine = era
    await sound()
    for (let again = false; ; again = true) {
      try {
        await writeFile(lockFile, lockId, { mode: 0o600, flag: 'wx' })
        break
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        // Its own: the drive it is on was away for a moment.
        if ((await lockHolder()) === lockId) break
        const held = await stat(lockFile).catch(() => null)
        // Ahead of the clock is as dead as behind it: its holder sets the time
        // by this same clock every few seconds.
        if (again || (held && Math.abs(Date.now() - held.mtimeMs) <= LOCK_STALE_MS)) return false
        await unlink(lockFile).catch(() => {})
      }
    }
    await touchLock()
    const taken = (await lockHolder()) === lockId
    if (taken && closed) await unlink(lockFile).catch(() => {})
    if (mine === era) holding = taken && !closed
    return holding
  }

  /** Whether the lock is still this process's: a laptop that slept has lost it. */
  async function stillHolding() {
    if (!holding) return false
    if ((await lockHolder()) === lockId) return true
    await loseLock()
    return false
  }

  async function loseLock() {
    holding = false
    held.clear()
    await Promise.all([...runs.keys()].map(endRun))
  }

  /** Read what was known, and ask for the lock. Done once, again after it failed. */
  function begin() {
    if (!ticking && !closed) {
      ticking = setInterval(() => void tick(), LOCK_TOUCH_MS)
      ticking.unref?.()
    }
    const mine = era
    beginning ??= (async () => {
      try {
        await sound()
        await takeLock()
        await load()
        if (mine === era) begun = true
      } catch (error) {
        if (mine === era) beginning = null
        throw error
      }
    })()
    return beginning
  }

  function beginAgain() {
    beginning = null
    begun = false
  }

  /** The folder was not gone through to the end: when to try again. */
  let resumeAt = Infinity
  /** @type {Promise<void> | null} */
  let ticked = null
  function tick() {
    if (ticked) return
    const mine = (async () => {
      await answering()
      if (closed) return
      if (trouble !== null) await probe()
      const now = performance.now()
      if (!comparing) for (const [path, at] of recent) if (now - at > 2 * LOCK_TOUCH_MS) recent.delete(path)
      if (await stillHolding()) {
        await touchLock()
        if (now - knownAt >= KNOWN_WRITE_MS) await writeKnown()
        if (now >= resumeAt && trouble === null) void catchUp()
        // Not waited for: the lock is to be touched while it goes on.
        if (now >= nextSweep) void sweep().catch(troubled)
      } else if (await takeLock()) {
        // What the one before wrote down is news here.
        beginAgain()
        void catchUp()
      }
    })()
      .catch((error) => {
        if (!closed) troubled(error)
      })
      .finally(() => {
        if (ticked === mine) ticked = null
      })
    ticked = mine
  }

  // --- A person's saves, joined ---

  /** @type {Map<string, Run>} */
  const runs = new Map()

  /**
   * Write down what the log does not say yet of a run.
   * @param {Run} run
   */
  function writeRun(run) {
    run.writing = run.writing.then(async () => {
      if (run.timer) clearTimeout(run.timer)
      run.timer = null
      const { entry, body, lineBehind } = run
      run.writtenAt = performance.now()
      try {
        if (body && entry.after) await inFolder(() => texts.keep(/** @type {string} */ (entry.after), body))
        // Freed when written, unless there is a newer one by now.
        if (run.body === body) run.body = null
        if (!lineBehind) return
        await append(entry)
        if (run.entry === entry) run.lineBehind = false
      } catch (error) {
        troubled(error)
      }
      if ((run.body || run.lineBehind) && !run.ended) writeRunLater(run)
    })
    return run.writing
  }

  /** @param {Run} run */
  function writeRunLater(run) {
    if (run.timer) return
    run.timer = setTimeout(async () => {
      try {
        await answering()
        await writeRun(run)
      } catch {
        run.writtenAt = performance.now()
        run.timer = null
        if (!run.ended) writeRunLater(run)
      }
    }, Math.max(0, run.writtenAt + RUN_WRITE_MS - performance.now()))
    run.timer.unref?.()
  }

  /** @param {string} path */
  async function endRun(path) {
    const run = runs.get(path)
    if (!run) return
    run.ended = true
    await writeRun(run)
    if (runs.get(path) === run) runs.delete(path)
  }

  /**
   * The run a save is part of, if it is of one.
   * @param {Change} change
   * @param {By} by
   */
  function runOf({ action, path, before, after }, by) {
    const run = runs.get(path)
    const now = Date.now()
    if (!run || run.ended || !holding || closed || action !== 'edit' || !joinable(by) || !after?.body) return null
    if (!before || !('hash' in before) || before.hash !== run.entry.after) return null
    if (run.client !== by.client || !sameActor(run.entry.actor, by.actor)) return null
    if (now - run.last >= RUN_PAUSE_MS || now - run.entry.time >= RUN_LONGEST_MS || now < run.last) return null
    return run
  }

  /** Whether a change may stand in one entry with others: a mark is about this one alone. @param {By} by */
  const joinable = (by) => by.actor.kind === 'person' && !by.undoes?.length && !by.restores && !by.accepts

  // --- What is changed outside ---

  /** Paths something happened to a moment ago, and whether the file went. @type {Map<string, { at: number, gone: boolean }>} */
  const held = new Map()
  /** @type {ReturnType<typeof setTimeout> | null} */
  let settling = null
  let outsideAt = -Infinity
  let outsideSession = ''

  function sessionOutside() {
    const now = performance.now()
    if (now - outsideAt >= OUTSIDE_GROUP_MS) outsideSession = `out-${randomBytes(4).toString('hex')}`
    outsideAt = now
    return outsideSession
  }

  /** @param {Entry} entry */
  function tell(entry) {
    try {
      onEntry?.(entry)
    } catch (error) {
      process.stderr.write(`SpaceLink: could not announce a change (${/** @type {any} */ (error)?.message ?? error}).\n`)
    }
  }

  /**
   * Whether the logs do not say yet that this is what the path holds. Another
   * process of this PC, or another PC, may have written it down.
   *
   * It writes an entry before the file, so the last line may be about a text
   * that is not there yet, and this the one before. Hence any line of the last
   * minute counts, if it is newer than the one that told what was known until
   * now: somebody who puts back an older text outside does something new.
   * @param {string} path
   * @param {string | null | undefined} hash null for no file, undefined for one nobody read
   */
  async function isNews(path, hash) {
    await logs.readSince(Math.min(Date.now() - DAY, knownSince))
    const lines = logs.lastAbout(path)
    const known = told.get(path) ?? ''
    return !lines.some((line, index) => {
      if (index < lines.length - 1 && (line.id <= known || Date.now() - line.time >= MINUTE)) return false
      if (line.action === 'forget') return false
      if (index === lines.length - 1 && hash === undefined && line.id <= known) return false
      if ((line.path !== path || line.action === 'remove' ? null : line.after) !== hash) return false
      told.set(path, line.id)
      return true
    })
  }

  /**
   * Write down a change nobody made through a server, unless it is no news.
   * The file's lock is held.
   * @param {string} path
   * @param {Version | null} after
   * @param {{ late?: boolean, from?: string, quiet?: boolean }} [found]
   */
  async function noteOutside(path, after, { late, from, quiet } = {}) {
    held.delete(path)
    // First, so that the log says all this process knows.
    await endRun(path)
    const side = sideOf(after ?? undefined)
    if (await isNews(path, after ? side.hash : null)) {
      const known = files.get(path)
      const there = known !== undefined || others.has(path) || !walked
      /** @type {Partial<Line>} */
      const said = from !== undefined
        ? { action: 'rename', path, from, after: side.hash }
        : {
            action: after ? (there ? 'edit' : 'create') : 'remove',
            path,
            before: known,
            after: side.hash,
            noAfter: side.none,
            size: after ? side.size : undefined,
          }
      if (from === undefined && (after === null || there) && !(known && (await texts.has(known)))) said.noBefore = 'unknown'
      const release = texts.hold([side.hash, known])
      try {
        if (side.body && side.hash && from === undefined) {
          const { hash, body } = side
          await inFolder(() => texts.keep(/** @type {string} */ (hash), /** @type {Buffer} */ (body)))
        }
        const line = newLine({ ...said, actor: OUTSIDE, session: sessionOutside(), late })
        await append(line)
        told.set(path, line.id)
        if (!quiet) tell(/** @type {Entry} */ (line))
      } finally {
        release()
      }
    }
    if (from !== undefined) lift(from)
    if (after) put(path, side.hash)
    else lift(path)
  }

  /**
   * Run something with a file held as a save holds it, so that nothing is on
   * its way to the disk that is written down already.
   * @param {string} path
   * @param {(absolute: string) => Promise<void>} work
   */
  async function holdingFile(path, work) {
    const { absolute, real } = await store.resolveOnDisk(path)
    await store.serialized([real], () => work(absolute))
  }

  /**
   * What a file holds now: null for nothing, undefined when that cannot be told.
   * @param {string} absolute
   * @returns {Promise<Version | null | undefined>}
   */
  async function versionAt(absolute) {
    try {
      const info = await lstat(absolute)
      if (!info.isFile()) return undefined
      if (info.size > MAX_KEPT_BYTES) {
        // Every note's hash is known, also of one too big to keep. Without it
        // such a one would be news at every start.
        const hash = isTextFile(absolute) && info.size <= MAX_FILE_BYTES ? await store.hashFor(absolute, info) : null
        return { hash: hash ?? '', body: null, size: info.size }
      }
      const body = await readFile(absolute)
      return { hash: hashOf(body), body, size: body.length }
    } catch (error) {
      return isMissing(error) ? null : undefined
    }
  }

  function settleLater() {
    if (settling || held.size === 0 || closed) return
    const [first] = held.values()
    settling = setTimeout(() => {
      settling = null
      const still = performance.now() - SETTLE_MS
      // A drive that is away says nothing about its files; they are held until it is back.
      void answering().then(() => settle(still)).catch(() => {}).then(settleLater)
    }, Math.max(SECOND / 10, first.at + SETTLE_MS - performance.now()))
    settling.unref?.()
  }

  /**
   * Write down what happened to the files that have been still since.
   * @param {number} since
   */
  async function settle(since) {
    if (held.size === 0 || !(await stillHolding())) return
    for (const [path, one] of [...held]) {
      if (one.at > since) continue
      await holdingFile(path, async (absolute) => {
        if (held.get(path) !== one) return
        held.delete(path)
        const now = await versionAt(absolute)
        // Gone and back, or there and gone: the watch tells of that, too.
        if (now === undefined || (now === null) !== one.gone) return
        if (now?.hash && now.hash === files.get(path)) return
        await noteOutside(path, now)
      }).catch((error) => {
        held.delete(path)
        if (typeof error?.status !== 'number') troubled(error)
      })
    }
  }

  /** @type {History['outside']} */
  async function outside({ path, after }) {
    try {
      await begin()
      if (!(await stillHolding())) return
      const known = files.get(path)
      if (after === null) {
        // A scratch file that came and went before anybody looked.
        if (known === undefined && !others.has(path) && walked) return void held.delete(path)
        held.delete(path)
        held.set(path, { at: performance.now(), gone: true })
        return settleLater()
      }
      if (known !== undefined && known === after.hash) return void held.delete(path)
      if (known === undefined && after.hash && !others.has(path)) {
        const from = [...held].find(([old, one]) => one.gone && old !== path && files.get(old) === after.hash)?.[0]
        if (from !== undefined) {
          held.delete(from)
          await endRun(from)
          return await noteOutside(path, after, { from })
        }
      }
      // An empty one is most often about to be filled: it is written in two steps.
      if (isTextFile(path) && after.size > 0) return await noteOutside(path, after)
      held.delete(path)
      held.set(path, { at: performance.now(), gone: false })
      settleLater()
    } catch (error) {
      // What is known stays as it was, so the next look finds it.
      troubled(error)
    }
  }

  /** @type {Promise<void> | null} */
  let comparing = null
  let compareAgain = false

  /** @type {History['catchUp']} */
  async function catchUp({ replaced = false } = {}) {
    if (closed) return
    if (replaced) {
      // Another folder is there now. What was known is about the one before.
      files = new Map()
      others = new Set()
      walked = false
      for (const run of runs.values()) {
        run.ended = true
        if (run.timer) clearTimeout(run.timer)
      }
      runs.clear()
      held.clear()
      recent.clear()
      told.clear()
      // Nor is anything waited for that was asked of its drive, which may never answer.
      looking = ticked = comparing = counting = sweeping = null
      compareAgain = false
      logs = openLogs(folder)
      young = null
      holding = false
      era += 1
      beginAgain()
      soundAt = -Infinity
    }
    if (comparing) {
      compareAgain = true
      return comparing
    }
    const started = era
    const mine = (async () => {
      do {
        compareAgain = false
        resumeAt = Infinity
        try {
          await answering()
          await begin()
          await compare()
        } catch (error) {
          if (started !== era) return
          resumeAt = performance.now() + MINUTE
          troubled(error)
        }
      } while (compareAgain && !closed && started === era)
    })().finally(() => {
      if (comparing === mine) comparing = null
    })
    comparing = mine
    return mine
  }

  /**
   * Hold the folder against what was known of it. The first time that is
   * nothing, and every note is copied, so that the first change to it from
   * outside can be undone.
   */
  async function compare() {
    if (!(await stillHolding())) return
    const began = performance.now() - 2 * LOCK_TOUCH_MS
    const changedSince = (/** @type {string} */ path) => (recent.get(path) ?? -Infinity) >= began
    const [first, mine] = [!walked, era]
    const listing = await store.list()
    /** Files that are new, or another than was known. @type {string[]} */
    const different = []
    /** @type {string[]} */
    const toCopy = []
    /** @type {Set<string>} */
    const there = new Set()
    for (const { path, hash, isMarkdown, size } of listing) {
      there.add(path)
      if (!isTextFile(path)) {
        // It may have changed unseen, and nothing tells.
        if (!changedSince(path)) files.delete(path)
        others.add(path)
      } else if (first && !files.has(path)) toCopy.push(path)
      else if (isMarkdown ? files.get(path) !== hash : size <= MAX_FILE_BYTES) different.push(path)
    }
    for (const path of others) if (!there.has(path) && !changedSince(path)) others.delete(path)

    /** @param {string} path */
    const copy = async (path) => {
      const absolute = join(store.root, path)
      const info = await stat(absolute)
      if (info.size > MAX_FILE_BYTES) return
      const body = await readFile(absolute)
      const hash = hashOf(body)
      if (body.length <= FIRST_COPY_BYTES) await inFolder(() => texts.keep(hash, body))
      // Changed meanwhile, that is known better than what was read here.
      if (files.has(path) || changedSince(path) || mine !== era) return
      files.set(path, hash)
      knownBehind = true
    }
    let next = 0
    await Promise.all(
      Array.from({ length: FIRST_COPY_AT_ONCE }, async () => {
        while (next < toCopy.length && !closed && holding && mine === era) {
          const path = toCopy[next++]
          await answering()
          await copy(path).catch((error) => {
            // One note that cannot be read is no reason to leave out the others.
            if (!isMissing(error) && error?.code !== 'EACCES' && error?.code !== 'EPERM') throw error
          })
        }
      }),
    )
    if (closed || !(await stillHolding()) || mine !== era) return
    walked = true
    knownBehind = knownBehind || first

    /** Files that are gone, by what they held. @type {Map<string, string[]>} */
    const gone = new Map()
    if (!first) {
      for (const [path, hash] of files) {
        if (there.has(path) || !isTextFile(path)) continue
        // A folder that cannot be read says nothing about what is in it.
        const missing = await lstat(join(store.root, path)).then(() => false, isMissing)
        if (missing) gone.set(hash, [...(gone.get(hash) ?? []), path])
      }
    }
    for (const path of different.sort()) {
      if (closed || mine !== era) return
      await answering()
      await holdingFile(path, async (absolute) => {
        const now = await versionAt(absolute)
        if (!now || (now.hash && now.hash === files.get(path))) return
        const from = files.has(path) ? undefined : gone.get(now.hash)?.shift()
        await noteOutside(path, now, { late: true, quiet: true, from })
      }).catch(unlessAway)
    }
    for (const path of [...gone.values()].flat().sort()) {
      if (closed || mine !== era) return
      await answering()
      await holdingFile(path, async (absolute) => {
        if (files.has(path) && (await versionAt(absolute)) === null) await noteOutside(path, null, { late: true, quiet: true })
      }).catch(unlessAway)
    }
    if (mine !== era) return
    knownSince = Date.now()
    await writeKnown()
    if (nextSweep === Infinity) {
      nextSweep = performance.now() + MINUTE
      await takeStock()
    }
  }

  /** One path that leads through a link by now, or nowhere, is passed over. @param {any} error */
  function unlessAway(error) {
    if (typeof error?.status !== 'number' || error.name === 'VaultUnreachableError') throw error
  }

  // --- A change made through the server ---

  /** @type {History['prepare']} */
  async function prepare(change, by) {
    const ai = by.actor.kind !== 'person'
    if (ai) refuseWhatCannotBeKept(change)
    try {
      // Together with what was known of the vault, an edit made outside a
      // moment ago is told from this change. A person does not wait for long.
      if (ai) await begin()
      else if (!begun) await Promise.race([begin(), new Promise((done) => setTimeout(done, PERSON_WAIT_MS))])
      const run = runOf(change, by)
      if (run) return joinRun(run, change)
      if (ai) await room()
      return await write(change, by)
    } catch (error) {
      if (error instanceof HistoryRefusal) throw error
      troubled(error)
      if (ai) throw notKept(codeOf(error))
      return { entry: null }
    }
  }

  /**
   * An AI's change that could never be undone is refused before anything is
   * asked of the disk.
   * @param {Change} change
   */
  function refuseWhatCannotBeKept({ action, path, before, after }) {
    if (action === 'rename') return
    const [was, is] = [sideOf(before), sideOf(after)]
    if (was.none === 'too-big' || is.none === 'too-big') {
      throw new HistoryRefusal(413, `"${path}" is too big to keep a copy of, so an AI cannot change or delete it.`)
    }
    if (before && 'unreadable' in before) throw notKept(before.unreadable)
    if (was.none || is.none) throw notKept('unknown')
  }

  /**
   * One more save of a run. Nothing is written for it yet.
   * @param {Run} run
   * @param {Change} change
   * @returns {Token}
   */
  function joinRun(run, { path, after }) {
    const { entry, last, body } = run
    const now = Date.now()
    const { hash, size } = /** @type {Version} */ (after)
    run.entry = /** @type {Entry} */ (lineOf({ ...entry, after: hash, size, until: now, saves: (entry.saves ?? 1) + 1 }))
    run.last = now
    run.body = /** @type {Version} */ (after).body
    run.lineBehind = true
    writeRunLater(run)
    const back = asItWas(path)
    put(path, hash)
    return {
      entry: null,
      back: async () => {
        // The minute may have written it down already, or be at it now: then
        // once more, as it was.
        Object.assign(run, { entry, last, body, lineBehind: true })
        back()
        if (!run.ended) return writeRunLater(run)
        await run.writing
        await append(entry)
      },
    }
  }

  /**
   * @param {Change} change
   * @param {By} by
   * @returns {Promise<Token>}
   */
  async function write(change, by) {
    const { action, path, from } = change
    const [was, is] = [sideOf(change.before), sideOf(change.after)]
    await sound()
    const release = texts.hold([was.hash, is.hash])
    try {
      // What an AI writes over is nowhere else: a power cut may not take it. A
      // person is not made to wait for the disk.
      const flush = by.actor.kind === 'ai'
      if (was.body && was.hash) await keepText(was.hash, was.body, flush)
      // The text a person's run has got to is kept in memory, and written with it.
      const opens = action === 'edit' && holding && !closed && joinable(by) && is.body !== null
      if (is.body && is.hash && !opens) await keepText(is.hash, is.body, flush)
      // Not before the texts are there: a change refused for want of them must
      // not end what a person types, whose last minute could not be written either.
      if (from !== undefined) {
        await noteUnseen(from, change.after ?? null)
        await endRun(from)
      }
      await noteUnseen(path, action === 'rename' ? null : (change.before ?? null))
      await endRun(path)
      const { actor, session, undoes, restores, accepts } = by
      const entry = /** @type {Entry} */ (
        newLine({
          action,
          path,
          from,
          before: was.hash,
          after: is.hash,
          noBefore: was.none,
          noAfter: action === 'rename' && !change.after ? 'too-big' : is.hash && action === 'rename' ? undefined : is.none,
          size: action === 'rename' ? undefined : change.after ? is.size : was.none === 'too-big' ? was.size : undefined,
          actor,
          session: actor.kind === 'ai' ? (session ?? 'none') : undefined,
          undoes,
          restores,
          proposal: accepts?.proposal,
          approvedBy: accepts?.by,
          edited: accepts?.edited,
        })
      )
      await append(entry, flush)
      const back = [asItWas(path), ...(from === undefined ? [] : [asItWas(from)])]
      if (from !== undefined) lift(from)
      if (change.after) put(path, is.hash)
      else lift(path)
      told.set(path, entry.id)
      if (opens) {
        /** @type {Run} */
        const run = {
          entry, client: by.client, last: Date.now(), body: is.body, lineBehind: false,
          writtenAt: performance.now(), timer: null, writing: Promise.resolve(), ended: false,
        }
        runs.set(path, run)
        writeRunLater(run)
      }
      return {
        entry,
        back: async () => {
          const run = runs.get(path)
          if (run?.entry.id === entry.id) {
            run.ended = true
            if (run.timer) clearTimeout(run.timer)
            runs.delete(path)
            await run.writing
          }
          for (const one of back) one()
          await append({ ...entry, void: true })
        },
      }
    } finally {
      release()
    }
  }

  /** @param {string} hash @param {Buffer} body @param {boolean} [flush] */
  const keepText = (hash, body, flush) => inFolder(() => texts.keep(hash, body, flush))

  /**
   * What is found at a path before a change is not what was last known there:
   * somebody changed it outside, and nobody saw. Written down first, or it
   * would hide inside this change.
   * @param {string} path
   * @param {Version | { unreadable: string } | null} now
   */
  async function noteUnseen(path, now) {
    const known = files.get(path)
    const waiting = held.has(path)
    if (known === undefined && !waiting) return
    // Come and gone before it was written down.
    if (now === null && known === undefined && !others.has(path)) return void held.delete(path)
    if (now && ('unreadable' in now || !now.hash || now.hash === known)) return void held.delete(path)
    // A rename says only the hash of what it moves.
    const version = now && !now.body && now.size <= MAX_KEPT_BYTES ? await versionAt(join(store.root, path)) : now
    if (version === undefined) return
    if (!waiting && (await othersType(path))) {
      if (version) put(path, version.hash)
      else lift(path)
      return
    }
    await noteOutside(path, version, { late: waiting ? undefined : true })
  }

  /**
   * Whether a person may be typing into a file through the process that looks
   * after the folder. The log is up to a minute behind what they type, so what
   * is there now need not come from outside; and if it does, that one sees it.
   * @param {string} path
   */
  async function othersType(path) {
    if (holding) return false
    await logs.readSince(Date.now() - DAY)
    const last = logs.lastAbout(path).at(-1)
    if (last?.action !== 'edit' || last.proposal || !joinable(last)) return false
    if (Math.abs(Date.now() - (last.until ?? last.time)) >= RUN_PAUSE_MS + RUN_WRITE_MS) return false
    const lock = await stat(lockFile).catch(() => null)
    return lock !== null && Math.abs(Date.now() - lock.mtimeMs) <= LOCK_STALE_MS
  }

  /** @type {History['failed']} */
  async function failed(token) {
    try {
      await token?.back?.()
    } catch (error) {
      troubled(error)
    }
  }

  // --- How much there is ---

  /** The bytes of the texts too young to be dropped, when last counted. @type {number | null} */
  let young = null
  /** Those of all that count. */
  let counted = 0
  let countedAt = -Infinity
  /** What had been written by then. */
  let writtenThen = 0
  /** @type {Promise<void> | null} */
  let counting = null

  /**
   * Refuse an AI's change when there is no room left that may be made.
   * Counting looks at every text, so it is done again only when that may
   * change the answer.
   */
  async function room() {
    const since = texts.written() - writtenThen
    if (young === null) {
      // Not counted yet: a big history takes a while, and an AI is not made to wait.
      void takeStock().catch(troubled)
      return
    }
    if (young + since > limit) {
      if (since > limit / 100 || performance.now() - countedAt > MINUTE) await takeStock()
    } else full = false
    if (holding && counted + texts.written() - writtenThen > limit && !full) {
      nextSweep = Math.min(nextSweep, sweptAt + 60 * MINUTE)
    }
    if (full) {
      throw new HistoryRefusal(
        503,
        'The change was not saved, because its history is full. The user can give it more room in the settings of SpaceLink.',
      )
    }
  }

  /** What every PC knows the notes to hold now, what waits to be decided on, and what is in hand here. */
  async function presentTexts(/** @type {Set<string>} */ without = new Set()) {
    /** @type {Set<string>} */
    const present = new Set(files.values())
    for (const name of await readdir(folder).catch(() => /** @type {string[]} */ ([]))) {
      const [, owner] = KNOWN_NAME.exec(name) ?? []
      if (!owner || (owner === device && walked)) continue
      for (const [path, hash] of (await readKnown(join(folder, name)))?.files ?? []) if (!without.has(path)) present.add(hash)
    }
    for (const run of runs.values()) for (const hash of [run.entry.before, run.entry.after]) if (hash) present.add(hash)
    for (const hash of texts.inHand.keys()) present.add(hash)
    for (const hash of (await proposals.texts()).waiting) present.add(hash)
    return present
  }

  /** The texts that entries and settled suggestions name, and when the last of these was made. */
  async function namedTexts() {
    const named = (await proposals.texts()).settled
    for await (const month of newestFirst(logs, Date.now() - days * DAY)) {
      let seen = 0
      for (const { entry } of month) {
        const time = entry.until ?? entry.time
        for (const hash of [entry.before, entry.after]) if (hash && (named.get(hash) ?? -Infinity) < time) named.set(hash, time)
        if (++seen % 5000 === 0) await nextTurn()
      }
    }
    return named
  }

  /** Count what the old texts take, and drop the oldest where that is too much. */
  function takeStock() {
    if (counting) return counting
    const mine = (async () => {
      const [written, now] = [texts.written(), Date.now()]
      const { isWhole } = await proposals.texts()
      const present = await presentTexts()
      const named = [...(await namedTexts())].filter(([hash]) => !present.has(hash)).sort((a, b) => a[1] - b[1])
      let [all, fresh] = [0, 0]
      /** @type {[string, number][]} */
      const old = []
      for (const [hash, time] of named) {
        const size = await texts.sizeOf(hash)
        all += size
        if (time >= now - ALWAYS_KEPT_MS) fresh += size
        else old.push([hash, size])
      }
      for (const [hash, size] of old) {
        // A suggestion that nobody can read now may name it.
        if (all <= limit || !isWhole || !(await stillHolding())) break
        if (await texts.drop(hash, now - ALWAYS_KEPT_MS)) all -= size
      }
      ;[young, counted, writtenThen, countedAt] = [fresh, all, written, performance.now()]
      full = fresh > limit
    })().finally(() => {
      if (counting === mine) counting = null
    })
    counting = mine
    return mine
  }

  /** When the folder is next cleared; not before it has been gone through. */
  let nextSweep = Infinity
  let sweptAt = -Infinity
  /** @type {Promise<void> | null} */
  let sweeping = null

  /**
   * Once a day: take out what is too old, then what is too much, then the texts
   * nothing names any more.
   */
  function sweep() {
    if (sweeping) return sweeping
    const mine = clear().finally(() => {
      if (sweeping === mine) sweeping = null
    })
    sweeping = mine
    return mine
  }

  async function clear() {
    if (!(await stillHolding())) return
    sweptAt = performance.now()
    nextSweep = sweptAt + DAY
    const now = Date.now()
    const oldest = now - days * DAY

    /** Which line erased each name. @type {Map<string, string>} */
    const erased = new Map()
    for (const month of await logs.all()) {
      for (const line of await logs.linesOf(month)) {
        if (line.action !== 'forget') continue
        for (const name of [line.path, ...(line.names ?? [])]) if ((erased.get(name) ?? '') < line.id) erased.set(name, line.id)
      }
    }
    for (const name of await readdir(folder)) {
      const file = join(folder, name)
      const [, month, owner] = LOG_NAME.exec(name) ?? []
      if (month) {
        const own = owner === device
        if (endOf(month) < oldest - (own ? RUN_LONGEST_MS : OTHERS_KEPT_MS)) await unlink(file).catch(() => {})
        // Not while a run that began in it may still be written down.
        else if (own && endOf(month) + 2 * RUN_LONGEST_MS < now) await clearLog(name, oldest, erased)
        continue
      }
      const other = KNOWN_NAME.exec(name)?.[1] ?? LOCK_NAME.exec(name)?.[1]
      const most = name.startsWith(TEMP_PREFIX) ? DAY : other !== undefined && other !== device ? days * DAY + OTHERS_KEPT_MS : Infinity
      const info = most === Infinity ? null : await stat(file).catch(() => null)
      if (info && now - info.mtimeMs > most) await unlink(file).catch(() => {})
    }

    await proposals.sweep(now)
    await counting
    await takeStock()
    await dropUnnamed(now)
    logs.letGo(monthOf(now))
  }

  /**
   * Write a month that is over again without what no reader shows.
   * @param {string} name
   * @param {number} oldest
   * @param {Map<string, string>} erased
   */
  async function clearLog(name, oldest, erased) {
    const file = join(folder, name)
    const whole = (await readFile(file, 'utf8')).split('\n').filter(Boolean)
    /** @type {Map<string, number>} */
    const last = new Map()
    const lines = whole.map((text, index) => {
      /** @type {any} */
      let value = null
      try {
        value = JSON.parse(text)
      } catch {
        // torn
      }
      const line = lineOf(value)
      if (line) last.set(line.id, index)
      return { text, line, value }
    })
    const kept = lines.filter(({ line, value }, index) => {
      // Not to be read here, a newer version may have written it.
      if (!line) return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value.time < oldest)
      if (last.get(line.id) !== index || line.void || (line.until ?? line.time) < oldest) return false
      if (line.action === 'forget') return true
      return ![line.path, line.from].some((path) => path !== undefined && line.id < (erased.get(path) ?? ''))
    })
    if (kept.length === whole.length) return
    const temporary = join(folder, temporaryName())
    await writeFile(temporary, kept.map(({ text }) => `\n${text}\n`).join(''), { mode: 0o600, flag: 'wx' })
    await rename(temporary, file)
  }

  /**
   * Take away the texts nothing names.
   * @param {number} now
   */
  async function dropUnnamed(now) {
    /** Named in a line written since: by another process, a moment ago. @type {Set<string>} */
    const since = new Set()
    const stop = logs.onRead(({ before, after }) => {
      for (const hash of [before, after]) if (hash) since.add(hash)
    })
    try {
      if (!(await proposals.texts()).isWhole) return
      const wanted = await presentTexts()
      for (const hash of (await namedTexts()).keys()) wanted.add(hash)
      since.clear()
      const held = new Set(files.values())
      for await (const { texts: hashes, left } of texts.names()) {
        for (const file of left) {
          const info = await stat(file).catch(() => null)
          if (info && now - info.mtimeMs > DAY) await unlink(file).catch(() => {})
        }
        await answering()
        for (const hash of hashes) {
          if (wanted.has(hash) || held.has(hash)) continue
          await logs.readSince(now)
          if (since.has(hash) || texts.inHand.has(hash)) continue
          await texts.drop(hash, now - UNNAMED_KEPT_MS)
        }
        if (closed || !(await stillHolding())) return
      }
    } finally {
      stop()
    }
  }

  // --- Asked about it ---

  /** The entry as it is now: a run may be ahead of the log. @param {Entry} entry */
  function current(entry) {
    const run = runs.get(entry.path)
    return run?.entry.id === entry.id ? run.entry : entry
  }

  /** Nothing is read through a link either. */
  const readable = () =>
    look(false).then(
      () => true,
      () => false,
    )

  /** @param {any} error */
  const notRead = (error) => new HistoryRefusal(503, `The history could not be read. (${codeOf(error)})`)

  /** @type {History['list']} */
  async function list(query, can, restricted = false) {
    const visible = seenBy(can)
    const { path, actor, kind, session, since = -Infinity, until = Infinity, before, limit: most = 100 } = query
    /** @type {{ entry: Entry, undone: boolean }[]} */
    const found = []
    let more = false
    if (await readable()) {
      const about = path === undefined ? null : followed(path, visible)
      try {
        search: for await (const month of newestFirst(logs, Math.max(Date.now() - days * DAY, since), visible)) {
          for (const { entry: said, undone, hidden } of month) {
            // Asked of every entry, also one that is not listed: it may tell an earlier name.
            if (about && !about.isAbout(said)) continue
            if (hidden || (before !== undefined && said.id >= before) || said.time < since || said.time > until) continue
            if (actor !== undefined && said.actor.id !== actor) continue
            if ((kind !== undefined && said.actor.kind !== kind) || (session !== undefined && said.session !== session)) continue
            if (!visible(said)) continue
            if (found.length === most) {
              more = true
              break search
            }
            found.push({ entry: current(said), undone })
          }
        }
      } catch (error) {
        throw notRead(error)
      }
    }
    const names = restricted ? await marksFor(found.map(({ entry }) => entry), visible) : (/** @type {Entry} */ entry) => entry
    const entries = await Promise.all(
      found.map(async ({ entry, undone }) => ({
        ...names(entry),
        undone,
        // What an undo needs. A new or a renamed file needs none.
        textKept:
          entry.action === 'create' || entry.action === 'rename' || (entry.before !== undefined && (await texts.has(entry.before))),
      })),
    )
    return { entries, next: more ? entries[entries.length - 1].id : null }
  }

  /**
   * Entries as somebody is told of them from whom something is hidden: one that
   * undoes a change in a folder they cannot see does not say that there is one.
   * @param {Entry[]} entries
   * @param {ReturnType<typeof seenBy>} visible
   */
  async function marksFor(entries, visible) {
    const known = await thoseOf(
      new Set(entries.flatMap(({ undoes = [], restores }) => (restores === undefined ? undoes : [...undoes, restores]))),
      visible,
    )
    return (/** @type {Entry} */ { undoes, restores, ...entry }) => {
      const seen = undoes?.filter((id) => known.has(id)) ?? []
      return {
        ...entry,
        ...(seen.length > 0 ? { undoes: seen } : {}),
        ...(restores !== undefined && known.has(restores) ? { restores } : {}),
      }
    }
  }

  /** @type {History['mayTakeBack']} */
  async function mayTakeBack(ids, can) {
    const theirs = await thoseOf(new Set(ids), seenBy((path) => can(path, 'write')))
    return ids.filter((id) => theirs.has(id))
  }

  /**
   * Which of the entries named are there, and fit.
   * @param {Set<string>} named
   * @param {ReturnType<typeof seenBy>} fits
   */
  async function thoseOf(named, fits) {
    /** @type {Set<string>} */
    const known = new Set()
    try {
      // An entry is of the month its id says.
      const months = new Set([...named].map((id) => monthOf(parseInt(id.slice(0, 9), 36))))
      for (const month of months.size > 0 ? await logs.all() : []) {
        if (!months.has(month)) continue
        for (const line of await logs.linesOf(month)) if (named.has(line.id) && !line.void && fits(line)) known.add(line.id)
      }
    } catch (error) {
      throw notRead(error)
    }
    return known
  }

  /** @type {History['text']} */
  async function text(id, side, can = () => true) {
    if (!ID.test(id) || !(await readable())) return null
    /** @type {Entry | null} */
    let entry = null
    try {
      search: for await (const month of newestFirst(logs, Date.now() - days * DAY)) {
        for (const { entry: said } of month) {
          if (said.id === id) entry = current(said)
          if (said.id <= id) break search
        }
      }
    } catch (error) {
      throw notRead(error)
    }
    if (!entry || !seenBy(can)(entry)) return null
    const hash = entry[side]
    if (!hash) return { entry, body: null }
    const run = runs.get(entry.path)
    const unwritten = run?.entry.after === hash ? run.body : null
    const body = unwritten ?? (await texts.read(hash)) ?? (side === 'after' ? await presentBody(entry.path, hash) : null)
    return { entry, body }
  }

  /**
   * What the file itself says, where that is the version asked for.
   * @param {string} path as a log says it, which another PC may have written
   * @param {string} hash
   */
  async function presentBody(path, hash) {
    try {
      const { absolute } = await store.resolveOnDisk(path)
      if ((await stat(absolute)).size > MAX_FILE_BYTES) return null
      const now = await store.read(path)
      return now.hash === hash ? now.body : null
    } catch {
      return null
    }
  }

  /** @type {History['forget']} */
  async function forget(path, by, can = () => true) {
    const visible = seenBy(can)
    if (by.actor.kind !== 'person') throw new HistoryRefusal(403, 'Only a person can erase history.')
    try {
      await begin()
      // Written down first: what the file says now stays known, and a change to
      // it from outside can be undone.
      await endRun(path)
      held.delete(path)
      const now = await versionAt(join(store.root, path))
      if (now?.hash) put(path, now.hash)
      else if (now === null) lift(path)

      // A folder they may not change keeps its history, whatever was moved out of it.
      const about = followed(path, seenBy((name) => can(name, 'write')))
      let count = 0
      /** Another PC's clock may be ahead of this one's. @type {string | undefined} */
      let newest
      for await (const month of newestFirst(logs, -Infinity)) {
        for (const { entry } of month) {
          if (!about.isAbout(entry)) continue
          if (visible(entry)) count += 1
          newest ??= entry.id
        }
      }
      const names = [...about.names.keys()]
      const suggested = await proposals.newestAbout(new Set(names))
      if (suggested !== undefined && suggested > (newest ?? '')) newest = suggested
      const line = newLine({ action: 'forget', path, names, actor: by.actor }, newest)
      await append(line)

      // Every line counts here, also one another took the place of: the texts
      // of a run's earlier minutes are there too.
      const erased = new Set(names)
      const texted = await proposals.erase(erased, line)
      const isErased = (/** @type {Line} */ one) =>
        one.id < line.id && (erased.has(one.path) || (one.from !== undefined && erased.has(one.from)))
      for (const name of await logs.names()) {
        const whole = await readFile(join(folder, name), 'utf8')
        for (const [index, said] of whole.split('\n').entries()) {
          if (index % 1000 === 999) await nextTurn()
          if (said === '') continue
          let one
          try {
            one = lineOf(JSON.parse(said))
          } catch {
            continue
          }
          if (!one || !isErased(one)) continue
          for (const hash of [one.before, one.after]) if (hash && HASH.test(hash)) texted.add(hash)
        }
      }
      /** Named meanwhile, in a line about another note. @type {Set<string>} */
      const since = new Set()
      const stop = logs.onRead((one) => {
        if (!isErased(one)) for (const hash of [one.before, one.after]) if (hash) since.add(hash)
      })
      try {
        const wanted = await presentTexts(erased)
        for (const hash of (await namedTexts()).keys()) wanted.add(hash)
        const named = async (/** @type {string} */ hash) => {
          await logs.readSince(line.time)
          return since.has(hash) || (await proposals.texts()).waiting.has(hash)
        }
        for (const hash of texted) if (!wanted.has(hash)) await texts.drop(hash, undefined, () => named(hash))
      } finally {
        stop()
      }
      // There may be room again.
      countedAt = -Infinity
      full = false
      return count
    } catch (error) {
      troubled(error)
      throw new HistoryRefusal(503, `The history of this note could not be erased. (${codeOf(error)})`)
    }
  }

  // --- Its end ---

  /** @type {History['flush']} */
  async function flush() {
    try {
      await settle(Infinity)
      await Promise.all([...runs.values()].map(writeRun))
      await writeKnown()
    } catch (error) {
      troubled(error)
    }
  }

  /** @type {History['close']} */
  async function close() {
    if (closed) return
    closed = true
    if (ticking) clearInterval(ticking)
    if (settling) clearTimeout(settling)
    ticking = settling = null
    await ticked
    await comparing
    await sweeping?.catch(() => {})
    await flush()
    await Promise.all([...runs.keys()].map(endRun))
    if (await stillHolding().catch(() => false)) await unlink(lockFile).catch(() => {})
    holding = false
  }

  return {
    prepare, failed, outside, catchUp, flush, close, list, text, mayTakeBack, forget, sweep, proposals,
    working() {
      if (trouble !== null) {
        if (!closed && performance.now() - probedAt > SECOND) void probe()
        return { working: false, days, problem: `History cannot be kept (${trouble}). Notes are saved as usual; AI changes are refused.` }
      }
      if (full) {
        const problem =
          'History is full. Notes are saved as usual; AI changes are refused until it is given more room in the settings of SpaceLink.'
        return { working: false, days, problem }
      }
      return { working: true, days }
    },
  }
}
