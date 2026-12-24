// @ts-check
/**
 * Search by meaning: finding a note by what it says rather than by its words,
 * also from one language to another, with nothing leaving this machine.
 *
 * The model is a table with a row of small numbers for each piece of a word.
 * What a text means is the sum of its rows, so there is nothing to run and
 * nothing to install. It is fetched once, when the owner turns this on; being
 * off is not having its files. The index is in memory only.
 *
 * `crates/spacelink-server/src/meaning.rs` is the same in Rust, score for
 * score, and `testing/fixtures/meaning/cases.json` is what both are held to.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, createReadStream, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { mkdir, open as openFile, readFile, rename, rm, stat, utimes } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { can, isRestricted } from './access.mjs'
import { VaultUnreachableError } from './vaultStore.mjs'

/** @typedef {import('node:http').IncomingMessage} Request */
/** @typedef {import('node:http').ServerResponse} Response */
/** @typedef {import('./vaultStore.mjs').VaultStore} VaultStore */
/** @typedef {{ store: VaultStore }} Context the vault asked about */

/**
 * Whoever asks: who they are, and what they may read. `actor` is whoever the
 * request says it is from, an AI with the owner's token included, and not only
 * whom the credential belongs to.
 * @typedef {{ actor: import('./access.mjs').Actor, rules: import('./access.mjs').Rules }} Caller
 */

/**
 * @typedef {object} Meaning
 * @property {(request: Request, response: Response, url: URL, context: Context, caller: Caller, askAgain?: () => Promise<Caller>) => Promise<boolean>} handle
 *   `askAgain`: who the caller is by now; it throws when they are nobody here
 *   any more. Whether it answered. False for a request that is not about this, or that
 *   it has no answer for: the server then says what it says of any endpoint it
 *   does not have.
 * @property {(context: Context) => void} changed a file of that vault is another one now, on disk
 * @property {(context: Context) => void} forget that vault is not served any more
 * @property {() => Promise<void>} close
 */

/** @typedef {{ name: string, bytes: number, sha256: string, url: string }} ModelFile */

/**
 * Which model, and where it comes from. `loopback` lets a test serve it from
 * this machine, without TLS.
 * @typedef {{ id: string, licence: string, from: string, files: ModelFile[], loopback?: boolean }} Manifest
 */

const FROM =
  'https://huggingface.co/minishlab/blink-multilingual-64M-int8/resolve/6221f95907a4522e78e9e7663ec65bf86edcffa7'

const TABLE_FILE = 'model.safetensors'
const WORDS_FILE = 'tokenizer.json'

/** @type {Manifest} */
export const MODEL = {
  id: 'blink-multilingual-64M-int8',
  licence: 'MIT',
  from: 'huggingface.co',
  files: [
    {
      name: TABLE_FILE,
      bytes: 64_000_088,
      sha256: '728507cfe6788644c6186c18d883c3804468cd14fa317d938a596c12b34df88d',
      url: `${FROM}/${TABLE_FILE}`,
    },
    {
      name: WORDS_FILE,
      bytes: 11_647_800,
      sha256: 'ef35c27d219591f17dede1e0c14f4c5b9ccf5240faad4b1bb24bcbf51470b97d',
      url: `${FROM}/${WORDS_FILE}`,
    },
  ],
}

// These five are the same in the Rust server, or its scores are other ones.
const HEADING_WEIGHT = 0.7
const PATH_WEIGHT = 0.7
/** The longest piece of a note, and the most that counts of a heading, in code points. */
const PIECE = 500
/** Bytes; what comes after them in a note is not looked at. */
const LONGEST_NOTE = 1 << 20
const WORDS_KEPT = 50_000

/** The most pieces one vault may have in memory: about 200 MB. */
const MOST_PIECES = 400_000
/** How long a request waits for the index before it answers from what is ready. */
const WAIT_MS = 2_000
/** How old a listing may be when nobody said that something changed. */
const LISTED_EVERY_MS = 2_000
/** How long this keeps the only thread there is, before others get their turn. */
const SLICE_MS = 12
const LONGEST_QUERY = 1_000
const MOST_HITS = 200

/** Before each further attempt to fetch a file. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000]
const SILENT_MS = 30_000
const MOST_REDIRECTS = 5
const LOCK_STALE_MS = 60_000
const LOCK_TOUCHED_MS = 10_000

const DAMAGED = "The model's files are damaged. Turn search by meaning off and on again."
const NOT_EXPECTED = 'What arrived is not the expected model, so it was thrown away. Try again.'
const BEING_FETCHED = 'The model is already being fetched.'
const NO_LONGER_FETCHED = 'The model is no longer being fetched.'
const IN_USE = 'The model is in use by another program. Close it and try again.'
const NO_SEARCH = 'Search by meaning is off on this server.'
const STOPPING = 'the server is stopping.'

/** What went wrong with the model, in words for the owner; `others` names no folder. */
export class MeaningError extends Error {
  /** @param {string} message @param {string} [others] */
  constructor(message, others = message) {
    super(message)
    this.name = 'MeaningError'
    this.others = others
  }
}

/** A request that is answered with a sentence. */
class Refusal extends Error {
  /** @param {number} status @param {string} message @param {Record<string, string>} [headers] */
  constructor(status, message, headers = {}) {
    super(message)
    this.status = status
    this.headers = headers
  }
}

/** Turned off, or stopped, while it was at work. */
class Stopped extends Error {}

/** A row of the model in use cannot be read any more: its disk fails, or somebody cut the file short. */
class Broken extends Error {
  /** @param {Model} model */
  constructor(model) {
    super(DAMAGED)
    this.model = model
  }
}

/** The other side went away before the end, which may go better the next time. */
class CutOff extends Error {}

// ---------------------------------------------------------------------------
// Taking turns
// ---------------------------------------------------------------------------

/** Those who wait for their turn. @type {(() => void)[]} */
const waiting = []

/**
 * Let others have their turn: one of those who wait here in each round of the
 * event loop. All of them in the same one were a slice each, and four hundred
 * searches at once held up every other request for eight seconds.
 * @returns {Promise<void>}
 */
function breathe() {
  return new Promise((done) => {
    if (waiting.push(done) === 1) setImmediate(nextTurn)
  })
}

function nextTurn() {
  waiting.shift()?.()
  if (waiting.length > 0) setImmediate(nextTurn)
}

/**
 * Do work that gives its place up now and then (`yield`), a slice at a time.
 * There is one thread, and every other request waits for it.
 * @template T
 * @param {Generator<unknown, T>} steps
 * @param {() => boolean} [stopped]
 * @returns {Promise<T>}
 */
async function inSlices(steps, stopped = () => false) {
  for (;;) {
    // Before the first one as well: many may have been let go on in the same moment.
    await breathe()
    if (stopped()) throw new Stopped()
    const began = performance.now()
    while (performance.now() - began < SLICE_MS) {
      const step = steps.next()
      if (step.done) return step.value
    }
  }
}

/**
 * All of it at once, for whoever has nobody waiting.
 * @template T
 * @param {Generator<unknown, T>} steps
 */
function allOf(steps) {
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

/**
 * Whether `work` was done before `deadline`. What it fails with after that is
 * for whoever asks next.
 * @param {Promise<unknown>} work
 * @param {number} deadline on the clock of `performance.now()`
 * @returns {Promise<boolean>}
 */
function within(work, deadline) {
  return new Promise((done, failed) => {
    const timer = setTimeout(done, Math.max(0, deadline - performance.now()), false)
    work.then(
      () => done(true),
      (error) => failed(error),
    ).finally(() => clearTimeout(timer))
  })
}

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

const CJK =
  /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u{20000}-\u{2A6DF}\u{2A700}-\u{2B73F}\u{2B740}-\u{2B81F}\u{2B920}-\u{2CEAF}\u{2F800}-\u{2FA1F}]/u
const GONE = /[\0\uFFFD]|(?![\t\n\r])[\p{Cc}\p{Cf}\p{Co}]/u
const WHITE_SPACE = /\p{White_Space}/u
const PUNCTUATION = /[!-/:-@[-`{-~]|\p{P}/u
const ASCII = /^[\0-\x7F]*$/

/**
 * JSON, read a little at a time, with every object as a Map. The words of the
 * model are 12 MB of it, and `JSON.parse` held up everything else for 400 ms.
 * @param {Buffer} bytes
 * @returns {Generator<void, any>}
 */
export function* readJson(bytes) {
  /** @type {{ into: any[] | Map<string, any>, key: string | null }[]} what is open, the innermost last */
  const open = []
  let steps = 0
  let at = 0
  while (at < bytes.length) {
    if (++steps % 1024 === 0) yield
    const byte = bytes[at]
    if (byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09 || byte === 0x2c || byte === 0x3a) {
      at += 1
      continue
    }
    let value
    const inside = open.at(-1)
    if (byte === 0x7b || byte === 0x5b) {
      open.push({ into: byte === 0x7b ? new Map() : [], key: null })
      at += 1
      continue
    }
    if (byte === 0x7d || byte === 0x5d) {
      if (!inside || inside.key !== null) break
      value = inside.into
      open.pop()
      at += 1
    } else if (byte === 0x22) {
      let end = at + 1
      let plain = true
      for (; end < bytes.length && bytes[end] !== 0x22; end += 1) {
        if (bytes[end] !== 0x5c) continue
        plain = false
        end += 1
      }
      value = plain ? bytes.toString('utf8', at + 1, end) : JSON.parse(bytes.toString('utf8', at, end + 1))
      at = end + 1
      if (inside?.key === null && !Array.isArray(inside.into)) {
        inside.key = value
        continue
      }
    } else {
      let end = at + 1
      while (end < bytes.length && !' \n\r\t,}]'.includes(String.fromCharCode(bytes[end]))) end += 1
      value = JSON.parse(bytes.toString('utf8', at, end))
      at = end
    }
    const holder = open.at(-1)
    if (!holder) return value
    if (Array.isArray(holder.into)) holder.into.push(value)
    else {
      if (holder.key === null) break
      holder.into.set(holder.key, value)
      holder.key = null
    }
  }
  throw new SyntaxError('This is not JSON.')
}

export class Model {
  /**
   * The same as `new Model(folder)`, a little at a time.
   * @param {string} folder
   * @returns {Generator<void, Model>}
   */
  static *open(folder) {
    const words = yield* readJson(readFileSync(join(folder, WORDS_FILE)))
    const model = new Model(folder, words)
    yield* model.learn(words)
    return model
  }

  /**
   * @param {string} folder
   * @param {Map<string, any>} [words] what is in the file of the words, for whoever calls `learn` as well
   */
  constructor(folder, words) {
    const read = words ?? allOf(readJson(readFileSync(join(folder, WORDS_FILE))))
    /** @type {Map<string, number>} */
    this.vocab = read.get('model').get('vocab')
    this.unknown = this.vocab.get(read.get('model').get('unk_token'))
    /** The longest of them, `##` not counted. */
    this.longestPiece = 0
    /** Words found in the raw text before anything else, by first character. @type {Map<string, Map<string, number>>} */
    this.whole = new Map()
    this.longest = 0
    this.file = openSync(join(folder, TABLE_FILE), 'r')
    try {
      const head = this.bytes(0, 8)
      const length = Number(head.readBigUInt64LE(0))
      const { size } = fstatSync(this.file)
      if (length > size - 8) throw new Error('not a table')
      const { dtype, shape, data_offsets: at } = JSON.parse(this.bytes(8, length).toString('utf8')).embeddings
      this.rows = shape[0]
      this.size = shape[1]
      this.start = 8 + length + at[0]
      if (dtype !== 'I8' || !(this.rows > 0 && this.size > 0) || this.start + this.rows * this.size > size) {
        throw new Error('not a table of small numbers')
      }
    } catch (error) {
      this.close()
      throw error
    }
    /** The rows read so far, one after another; the first stays empty. */
    this.slab = new Int8Array(this.size * 1024)
    /** Where each row is among them; 0 is one not read yet. */
    this.where = new Int32Array(this.rows)
    this.read = 1
    /** @type {Map<string, number[]>} */
    this.words = new Map()
    if (!words) allOf(this.learn(read))
  }

  /** @param {Map<string, any>} words @returns {Generator<void, void>} */
  *learn(words) {
    try {
      let steps = 0
      for (const added of words.get('added_tokens')) {
        if (++steps % 256 === 0) yield
        if (!added.get('special')) this.addWhole(added.get('content'), added.get('id'))
      }
      for (const [piece, id] of this.vocab) {
        if (++steps % 4096 === 0) yield
        this.checkId(id)
        this.longestPiece = Math.max(this.longestPiece, piece.startsWith('##') ? piece.length - 2 : piece.length)
      }
    } catch (error) {
      this.close()
      throw error
    }
  }

  /** @param {number} from @param {number} length */
  bytes(from, length) {
    const bytes = Buffer.alloc(length)
    if (readSync(this.file, bytes, 0, length, from) !== length) throw new Error('the table ends too soon')
    return bytes
  }

  /** @param {string} word @param {number} id */
  addWhole(word, id) {
    this.checkId(id)
    const first = String.fromCodePoint(/** @type {number} */ (word.codePointAt(0)))
    let of = this.whole.get(first)
    if (!of) this.whole.set(first, (of = new Map()))
    of.set(word, id)
    this.longest = Math.max(this.longest, word.length)
  }

  /** @param {number} id */
  checkId(id) {
    if (!(Number.isInteger(id) && id >= 0 && id < this.rows)) throw new Error('a word without a row')
  }

  /** The number of a closed file may be another file's by now, so nothing reads from it again. */
  close() {
    if (this.file < 0) return
    closeSync(this.file)
    this.file = -1
  }

  /**
   * Where the row of a word begins in `slab`. A vault uses a few thousand of
   * the 250,000, so they are read when a word first needs them.
   * @param {number} id
   */
  row(id) {
    let at = this.where[id]
    if (at === 0) {
      if (this.file < 0) throw new Stopped()
      at = this.read
      const from = at * this.size
      if (from + this.size > this.slab.length) {
        const wider = new Int8Array(this.slab.length * 2)
        wider.set(this.slab)
        this.slab = wider
      }
      let length = 0
      try {
        length = readSync(this.file, this.slab, from, this.size, this.start + id * this.size)
      } catch {
        // as one that is too short
      }
      if (length !== this.size) throw new Broken(this)
      this.read += 1
      this.where[id] = at
    }
    return at * this.size
  }

  /** @param {string} text @returns {number[]} the numbers of its words and pieces of words */
  tokens(text) {
    /** @type {number[]} */
    const ids = []
    const whole = text.normalize('NFC')
    if (ASCII.test(whole)) {
      this.plain(whole, ids)
      return ids
    }
    let from = 0
    for (let at = 0; at < whole.length; ) {
      const first = String.fromCodePoint(/** @type {number} */ (whole.codePointAt(at)))
      const of = this.whole.get(first)
      let found = 0
      if (of) {
        for (let length = Math.min(this.longest, whole.length - at); length > 0; length -= 1) {
          const id = of.get(whole.slice(at, at + length))
          if (id === undefined) continue
          this.plain(whole.slice(from, at), ids)
          ids.push(id)
          found = length
          break
        }
      }
      at += found || first.length
      if (found) from = at
    }
    this.plain(whole.slice(from), ids)
    return ids
  }

  /** @param {string} text @param {number[]} ids */
  plain(text, ids) {
    let word = ''
    const end = () => {
      if (word) this.word(word, ids)
      word = ''
    }
    for (const character of text) {
      const code = /** @type {number} */ (character.codePointAt(0))
      if (code < 128) {
        if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) word += character
        else if (code >= 65 && code <= 90) word += String.fromCharCode(code + 32)
        else if (code === 32 || code === 9 || code === 10 || code === 13) end()
        else if (code > 32 && code < 127) {
          end()
          this.word(character, ids)
        }
        continue
      }
      if (GONE.test(character)) continue
      if (WHITE_SPACE.test(character)) end()
      else if (CJK.test(character)) {
        end()
        this.word(character, ids)
      } else {
        // On its own, or a sigma at the end of a word became another letter.
        for (const letter of character.toLowerCase()) {
          if (PUNCTUATION.test(letter)) {
            end()
            this.word(letter, ids)
          } else word += letter
        }
      }
    }
    end()
  }

  /** @param {string} word @param {number[]} ids */
  word(word, ids) {
    let found = this.words.get(word)
    if (!found) {
      found = []
      const letters = word.length > 100 ? [...word] : null
      if (letters && letters.length > 100) {
        for (let at = 0; at < letters.length; at += 100) this.pieces(letters.slice(at, at + 100).join(''), found)
      } else {
        this.pieces(word, found)
        if (this.words.size >= WORDS_KEPT) this.words.clear()
        this.words.set(word, found)
      }
    }
    for (const id of found) ids.push(id)
  }

  /**
   * The longest piece first; a word that cannot be put together counts for nothing.
   * @param {string} word
   * @param {number[]} found
   */
  pieces(word, found) {
    const before = found.length
    for (let start = 0; start < word.length; ) {
      let end = Math.min(word.length, start + this.longestPiece)
      let id
      for (; end > start; end -= 1) {
        const piece = word.slice(start, end)
        id = this.vocab.get(start > 0 ? `##${piece}` : piece)
        if (id !== undefined) break
      }
      if (id === undefined) {
        found.length = before
        return
      }
      if (id !== this.unknown) found.push(id)
      start = end
    }
  }

  /** @param {string} text @returns {Int32Array | null} the sum of the rows of its words; null without any */
  sum(text) {
    const ids = this.tokens(text)
    if (ids.length === 0) return null
    const sum = new Int32Array(this.size)
    for (const id of ids) {
      const at = this.row(id)
      const { slab } = this
      for (let i = 0; i < sum.length; i += 1) sum[i] += slab[at + i]
    }
    return sum
  }
}

/** @param {ArrayLike<number>} vector */
export function norm(vector) {
  let sum = 0
  for (let i = 0; i < vector.length; i += 1) sum += vector[i] * vector[i]
  return Math.sqrt(sum)
}

/**
 * `text/|text| + 0.7 * heading/|heading| + 0.7 * path/|path|`, as whole numbers
 * from -127 to 127. The order of every step counts: the Rust server does the
 * same ones, and so gets the same last digit.
 * @param {Int32Array | null} text
 * @param {Int32Array | null} heading
 * @param {Int32Array | null} path
 * @returns {Int8Array | null} null when there is nothing to go by
 */
export function vector(text, heading, path) {
  const size = (text ?? heading ?? path)?.length ?? 0
  const sum = new Float64Array(size)
  const texts = text ? norm(text) : 0
  const headings = heading ? norm(heading) : 0
  const paths = path ? norm(path) : 0
  let most = 0
  for (let i = 0; i < size; i += 1) {
    sum[i] =
      (text && texts > 0 ? text[i] / texts : 0) +
      (heading && headings > 0 ? (HEADING_WEIGHT * heading[i]) / headings : 0) +
      (path && paths > 0 ? (PATH_WEIGHT * path[i]) / paths : 0)
    most = Math.max(most, Math.abs(sum[i]))
  }
  if (most === 0) return null
  const out = new Int8Array(size)
  for (let i = 0; i < size; i += 1) out[i] = Math.floor((sum[i] * 127) / most + 0.5)
  return out
}

// ---------------------------------------------------------------------------
// A note in pieces
// ---------------------------------------------------------------------------

/** @typedef {{ line: number, heading: string, text: string }} Piece `line` counts from 1 */

/**
 * Without addresses, and without the long runs an embedded picture or a key is.
 * A run is looked at from its beginning alone, or one of 200 is looked at 200 times.
 * @param {string} text
 */
function readable(text) {
  return text.replace(/https?:\/\/[^\s)>\]]+/g, ' ').replace(/(?<![!-~])[!-~]{201,}/g, ' ')
}

/** The first 1 MiB, up to its last line end. @param {string} text */
function firstOf(text) {
  if (text.length <= LONGEST_NOTE / 3 || Buffer.byteLength(text) <= LONGEST_NOTE) return text
  const bytes = Buffer.from(text)
  let end = bytes.lastIndexOf(10, LONGEST_NOTE - 1) + 1
  if (end === 0) for (end = LONGEST_NOTE; (bytes[end] & 0xc0) === 0x80; end -= 1); // not inside a character
  return bytes.toString('utf8', 0, end)
}

/**
 * What a heading line says, or null for a line that is none. By hand: a pattern
 * for the `#` that may close it took minutes over a megabyte of spaces.
 * @param {string} line
 */
function headingOf(line) {
  let level = 0
  while (line[level] === '#') level += 1
  if (level < 1 || level > 6 || (line[level] !== ' ' && line[level] !== '\t')) return null
  const blank = (/** @type {number} */ at) => line[at] === ' ' || line[at] === '\t'
  let start = level
  while (blank(start)) start += 1
  let end = line.length
  while (end > start && blank(end - 1)) end -= 1
  let open = end
  while (open > start && line[open - 1] === '#') open -= 1
  const name = readable(line.slice(start, open < end && open > start && blank(open - 1) ? open : line.length)).trim()
  // A heading is said again above every block under it.
  let most = 0
  for (let points = 0; points < PIECE && most < name.length; points += 1) most += widthAt(name, most)
  return name.slice(0, most)
}

/** @param {string} text @param {number} at */
const widthAt = (text, at) => (/** @type {number} */ (text.codePointAt(at)) > 0xffff ? 2 : 1)

/**
 * A note in pieces of one block each, with the heading each is under.
 * @param {string} note
 * @returns {Piece[]}
 */
export const pieces = (note) => [...pieceSteps(note)].filter((piece) => piece !== undefined)

/**
 * `pieces`, one after another.
 * @param {string} note
 * @returns {Generator<Piece | undefined, void>} nothing at all, now and then, so that others get their turn
 */
function* pieceSteps(note) {
  const text = firstOf(note).replace(/^\uFEFF/, '')
  let heading = ''
  let headingLine = 0 // not 0: a heading that nothing has followed yet
  let block = ''
  let length = 0 // of the block, in code points
  let start = 0
  /** @type {Piece[]} */
  const ready = []

  /** @param {number} line @param {string} body */
  const push = (line, body) => {
    const clean = readable(body)
    if (!clean.trim()) return
    ready.push({ line, heading, text: clean })
    headingLine = 0
  }
  const end = () => {
    push(start, block)
    block = ''
    length = 0
    start = 0
  }
  const endHeading = () => {
    if (headingLine) ready.push({ line: headingLine, heading: '', text: heading })
    headingLine = 0
  }
  /** @param {number} number @param {string} line */
  function* add(number, line) {
    if (!start) start = number
    for (let from = 0; ; ) {
      // How far the piece may go: to its 500th character, or to the last white
      // space after the 250th.
      let points = 0
      let at = from
      let cut = 0
      while (points < PIECE && at < line.length) {
        const space = points >= PIECE / 2 && /\s/.test(line[at])
        at += widthAt(line, at)
        points += 1
        if (space) cut = at
      }
      if (length > 0 && (at < line.length || points + length > PIECE)) {
        end()
        start = number
      }
      if (at === line.length) {
        block = length > 0 ? `${block}\n${line.slice(from)}` : line.slice(from)
        length += points + (length > 0 ? 1 : 0)
        return
      }
      push(number, line.slice(from, cut || at))
      start = number
      from = cut || at
      yield* handOver()
    }
  }
  function* handOver() {
    if (ready.length === 0) yield
    else yield* ready.splice(0)
  }

  const close = yield* endOfFrontMatter(text)
  let fence = ''
  for (const [number, line] of linesOf(text)) {
    if (ready.length > 0 || number % 256 === 0) yield* handOver()
    if (number <= close) {
      if (number === close) end()
      else if (number > 1) yield* add(number, line)
      continue
    }
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) {
        fence = ''
        end()
      } else yield* add(number, line)
      continue
    }
    if (mark) {
      end()
      fence = mark
      continue
    }
    const name = headingOf(line)
    if (name !== null) {
      end()
      endHeading()
      heading = name
      headingLine = name ? number : 0
      continue
    }
    if (!line.trim()) {
      end()
      continue
    }
    if (/^\s*([-*+]|\d{1,9}[.)])[ \t]/.test(line) || line.trimStart().startsWith('|')) end()
    yield* add(number, line)
  }
  end()
  endHeading()
  yield* handOver()
}

/**
 * The lines of a text with their numbers, from 1. Not split all at once: a note
 * of line ends alone has a million.
 * @param {string} text
 * @returns {Generator<[number, string], void>}
 */
function* linesOf(text) {
  for (let from = 0, number = 1; from <= text.length; number += 1) {
    const at = text.indexOf('\n', from)
    const end = at < 0 ? text.length : at
    yield [number, text.slice(from, end > from && text[end - 1] === '\r' ? end - 1 : end)]
    from = end + 1
  }
}

/**
 * The number of the line that closes the front matter; 0 without any, or when
 * nothing closes it, which makes it text like any other.
 * @param {string} text
 * @returns {Generator<undefined, number>}
 */
function* endOfFrontMatter(text) {
  for (const [number, line] of linesOf(text)) {
    if (number % 256 === 0) yield
    const bare = line.trimEnd()
    if (number === 1) {
      if (bare !== '---') return 0
    } else if (bare === '---' || bare === '...') return number
  }
  return 0
}

// ---------------------------------------------------------------------------
// The index of one vault
// ---------------------------------------------------------------------------

/** How many rows lie together. One stretch of memory for all took 100 ms to grow, for the odd huge note. */
const TOGETHER = 1_024

/**
 * What a note is known by: a row for each piece and one more for the whole
 * note. A note that says nothing at all has none.
 * @typedef {object} Note
 * @property {string} hash of the text it was made from
 * @property {number[]} lines where each piece begins
 * @property {number[]} norms the length of each row
 * @property {Int8Array[]} rows `TOGETHER` in each, but for the last
 */

/** @param {string} hash @returns {Note} */
const nothingIn = (hash) => ({ hash, lines: [], norms: [], rows: [] })

/**
 * @param {Model} model
 * @param {string} path
 * @param {string} hash
 * @param {string} text
 * @param {number} room how many pieces it may have
 * @returns {Generator<void, Note | null>} null when it has more
 */
export function* noteSteps(model, path, hash, text, room = MOST_PIECES) {
  const { size } = model
  const name = model.sum(path.replace(/\.md$/i, ''))
  const total = new Int32Array(size)
  /** @type {number[]} */
  const lines = []
  /** @type {number[]} */
  const norms = []
  /** @type {Int8Array[]} */
  const rows = []
  /** @type {Int8Array[]} */
  let last = []
  const put = (/** @type {Int8Array} */ row) => {
    norms.push(norm(row))
    last.push(row)
    if (last.length === TOGETHER) layTogether()
  }
  const layTogether = () => {
    if (last.length === 0) return
    const together = new Int8Array(last.length * size)
    last.forEach((row, at) => together.set(row, at * size))
    rows.push(together)
    last = []
  }
  let heading = ''
  /** @type {Int32Array | null} */
  let headed = null
  for (const piece of pieceSteps(text)) {
    yield
    if (!piece) continue
    if (piece.heading !== heading) {
      heading = piece.heading
      headed = heading ? model.sum(heading) : null
    }
    const sum = model.sum(piece.text)
    const row = sum && vector(sum, headed, name)
    if (!sum || !row) continue
    if (lines.length === room) return null
    for (let i = 0; i < size; i += 1) total[i] += sum[i]
    put(row)
    lines.push(piece.line)
  }
  const whole = vector(lines.length > 0 ? total : null, null, name)
  if (!whole) return nothingIn(hash)
  if (lines.length === 0) {
    if (room === 0) return null
    put(whole)
    lines.push(1)
  }
  put(whole)
  layTogether()
  return { hash, lines, norms, rows }
}

/** @typedef {{ path: string, line: number, score: number, hash: string }} Hit */

/** @param {Hit} a @param {Hit} b */
const bestFirst = (a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)

/**
 * The best notes for a vector, by their best piece or as a whole.
 *
 * What somebody may not read is passed over before anything is compared, so
 * that it takes nobody's place among the first.
 * @param {Iterable<[string, Note]>} notes
 * @param {Int8Array} vector
 * @param {{ whole: boolean, limit: number, may: (path: string) => boolean }} options
 * @returns {Generator<void, Hit[]>}
 */
export function* bestSteps(notes, vector, { whole, limit, may }) {
  const size = vector.length
  const length = norm(vector)
  /** @type {Hit[]} */
  let hits = []
  let steps = 0
  for (const [path, { hash, lines, norms, rows }] of notes) {
    if (++steps % 256 === 0) yield
    if (lines.length === 0 || !may(path)) continue
    const from = whole ? lines.length : 0
    const to = whole ? from + 1 : lines.length
    let score = -2
    let line = 0
    for (let piece = from; piece < to; piece += 1) {
      if (++steps % 256 === 0) yield
      let dot = 0
      const together = rows[Math.floor(piece / TOGETHER)]
      const at = (piece % TOGETHER) * size
      for (let i = 0; i < size; i += 1) dot += vector[i] * together[at + i]
      const one = dot / (length * norms[piece])
      if (one <= score) continue
      score = one
      line = lines[piece] ?? 0
    }
    hits.push({ path, line, score, hash })
    // Never the whole vault: sorting that took longer than a turn may.
    if (hits.length >= limit + 2_000) hits = hits.sort(bestFirst).slice(0, limit)
  }
  return hits.sort(bestFirst).slice(0, limit)
}

/** @param {number} score as it is sent */
const rounded = (score) => Math.floor(score * 10_000 + 0.5) / 10_000

/** What the notes of one vault mean, kept up to date with its folder. */
class VaultIndex {
  /**
   * @param {Pick<VaultStore, 'list' | 'read'>} store
   * @param {Model} model
   * @param {number} most how many pieces
   */
  constructor(store, model, most) {
    this.store = store
    this.model = model
    this.most = most
    /** @type {Map<string, Note>} */
    this.notes = new Map()
    /** Notes there was no room for, and how much they need more than. @type {Map<string, { hash: string, over: number }>} */
    this.leftOut = new Map()
    this.total = 0
    /** Counts what was said to have changed; `applied` is how far the index is. */
    this.marks = 0
    this.applied = -1
    this.listedAt = -Infinity
    /** @type {Promise<void> | null} */
    this.running = null
    /** The last question that was put to it. @type {Promise<unknown>} */
    this.asked = Promise.resolve()
    this.over = false
  }

  /** Whether all of the vault has been looked at once. */
  get built() {
    return this.applied >= 0
  }

  stop() {
    this.over = true
    this.notes.clear()
  }

  /**
   * Bring it up to date with what changed before now, or as far as that goes.
   * @param {number} deadline
   * @returns {Promise<boolean>} whether it is
   */
  async upToDate(deadline) {
    const marks = this.marks
    const since = performance.now() - LISTED_EVERY_MS
    while (this.applied < marks || this.listedAt < since) {
      if (!(await within(this.update(), deadline))) return false
    }
    return true
  }

  /** One at a time; whoever comes meanwhile is given the same one. */
  update() {
    if (!this.running) {
      this.running = this.updateNow().finally(() => {
        this.running = null
      })
      this.running.catch(() => {}) // told to whoever waits, if anybody does
    }
    return this.running
  }

  async updateNow() {
    const marks = this.marks
    const listedAt = performance.now()
    const listing = (await this.store.list()).filter((entry) => entry.isMarkdown)
    this.checkGoing()
    const there = new Set(listing.map((entry) => entry.path))
    for (const path of this.notes.keys()) if (!there.has(path)) this.notes.delete(path)
    for (const path of this.leftOut.keys()) if (!there.has(path)) this.leftOut.delete(path)
    this.total = listing.length
    if (this.leftOut.size > 0 || listing.some(({ path, hash }) => this.notes.get(path)?.hash !== hash)) {
      await this.fill(listing)
    }
    this.applied = marks
    this.listedAt = listedAt
  }

  /**
   * The notes changed last come first: they are the ones asked about, and the
   * ones kept when there is no room for all.
   * @param {import('./vaultStore.mjs').VaultEntry[]} listing
   */
  async fill(listing) {
    let room = this.most
    for (const { path, hash } of listing.sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? -1 : 1))) {
      let note = this.notes.get(path)
      if (note?.hash !== hash) {
        const out = this.leftOut.get(path)
        if (out?.hash === hash && out.over >= room) continue
        note = (await this.read(path, hash, room)) ?? undefined
        this.checkGoing()
      }
      if (note && note.lines.length <= room) {
        room -= note.lines.length
        this.notes.set(path, note)
        this.leftOut.delete(path)
      } else {
        this.notes.delete(path)
        this.leftOut.set(path, { hash, over: room })
      }
    }
  }

  /**
   * @param {string} path
   * @param {string} hash the one in the listing
   * @param {number} room
   * @returns {Promise<Note | null>} null when it does not fit
   */
  async read(path, hash, room) {
    let read
    try {
      read = await this.store.read(path)
    } catch (error) {
      if (error instanceof VaultUnreachableError) throw error
      // Gone, or not to be read: left out until it changes.
      return nothingIn(hash)
    }
    this.checkGoing()
    // Invalid bytes only grow when they are read as text, so what is behind
    // these never counts.
    const text = read.body.toString('utf8', 0, LONGEST_NOTE + 8)
    return inSlices(noteSteps(this.model, path, read.hash, text, room), () => this.over)
  }

  checkGoing() {
    if (this.over) throw new Stopped()
  }

  /** @param {(path: string) => boolean} may */
  leavesOut(may) {
    for (const path of this.leftOut.keys()) if (may(path)) return true
    return false
  }

  /**
   * The best notes for a question. One question after another: each looks at a
   * list of all notes of its own, and four hundred of these took 1.5 GB.
   * @param {() => Int8Array | null | undefined} question
   * @param {{ whole: boolean, limit: number, may: (path: string) => boolean, wanted: () => boolean }} options
   *   `wanted`: whether anybody still waits for the answer
   * @returns {Promise<Hit[]>}
   */
  best(question, { wanted, ...options }) {
    const { notes } = this
    function* look() {
      const vector = wanted() ? question() : null
      return vector ? yield* bestSteps([...notes], vector, options) : []
    }
    const found = this.asked.then(() => inSlices(look(), () => this.over))
    this.asked = found.catch(() => {})
    return found
  }
}

// ---------------------------------------------------------------------------
// Getting the model
// ---------------------------------------------------------------------------

/**
 * The model to use: the one named above, or for a test the one in the file
 * that SPACELINK_MEANING_MANIFEST names.
 * @returns {Manifest}
 */
export function manifestInUse(file = process.env.SPACELINK_MEANING_MANIFEST) {
  if (!file) return MODEL
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  // Both become names of files, and `off` deletes what they name.
  for (const name of [manifest.id, ...manifest.files.map((/** @type {ModelFile} */ one) => one.name)]) {
    if (!/^\w[\w.-]*$/.test(name)) throw new Error(`"${name}" in ${file} is not a name for a file.`)
  }
  return { ...manifest, loopback: true }
}

/** @param {string} dir @param {Manifest} manifest */
export const modelFolder = (dir, manifest) => join(dir, manifest.id)

/** @param {Manifest} manifest */
const sizeOf = (manifest) => manifest.files.reduce((sum, file) => sum + file.bytes, 0)

/**
 * Make a folder and those it is in. One after the other: asked for all at once,
 * Node says ENOENT of a disk that is full or only to be read.
 * @param {string} path
 * @param {boolean} [isFirst] false once the folder it is in was made
 * @returns {Promise<void>}
 */
async function makeFolder(path, isFirst = true) {
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error)
    if (code === 'ENOENT' && isFirst && dirname(path) !== path) {
      await makeFolder(dirname(path))
      return makeFolder(path, false)
    }
    // There already, which not every system calls EEXIST.
    if (!(await stat(path).catch(() => null))?.isDirectory()) throw error
  }
}

/**
 * What a disk that refuses means, in a sentence.
 * @param {any} error
 * @param {string} folder
 * @param {Manifest} manifest
 */
function saveError(error, folder, manifest) {
  if (error?.code === 'ENOSPC' || error?.code === 'EDQUOT') {
    return new MeaningError(
      `There is not enough room on the disk for the model (${Math.round(sizeOf(manifest) / 1e6)} MB).`,
    )
  }
  const why = error?.code ?? 'unknown'
  return new MeaningError(
    `The model could not be saved in ${folder} (${why}).`,
    `The model could not be saved (${why}).`,
  )
}

/** @param {string} path @returns {Promise<string>} */
async function checksumOf(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) hash.update(chunk)
  return hash.digest('hex')
}

/** @param {string} path @param {ModelFile} file */
async function isRight(path, file) {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile() || info.size !== file.bytes) return false
  return (await checksumOf(path).catch(() => null)) === file.sha256
}

/** The locks this process holds, by their `id`. */
const ownLocks = new Set()

/**
 * Keep every other server and command from fetching into the same files. They
 * may be in another process, so it is a file that only one of them can make.
 * @param {string} folder
 * @param {Manifest} manifest
 */
async function takeLock(folder, manifest) {
  const path = join(folder, 'lock')
  const id = randomUUID()
  const mine = JSON.stringify({ pid: process.pid, host: hostname(), id })
  ownLocks.add(id)
  const giveUp = (/** @type {MeaningError} */ error) => {
    ownLocks.delete(id)
    return error
  }
  for (let tries = 0; ; tries += 1) {
    try {
      const file = await openFile(path, 'wx', 0o600)
      try {
        await file.writeFile(mine)
      } catch (error) {
        // One that says nothing would count for a minute, on a disk that is full.
        await rm(path, { force: true }).catch(() => {})
        throw error
      } finally {
        await file.close().catch(() => {})
      }
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw giveUp(saveError(error, folder, manifest))
      if (tries === 3 || !(await isStale(path, folder, manifest))) throw giveUp(new MeaningError(BEING_FETCHED))
      await rm(path, { force: true }).catch(() => {})
    }
  }
  const isMine = async () => (await readFile(path, 'utf8').catch(() => '')) === mine
  const touch = async () => {
    const now = new Date()
    if (await isMine()) await utimes(path, now, now).catch(() => {})
  }
  const touching = setInterval(touch, LOCK_TOUCHED_MS)
  touching.unref()
  return {
    /** Another may have taken over, or the model may have been removed, and this with it. */
    check: async () => {
      if (await isMine()) return
      const there = await stat(path).catch(() => null)
      throw new MeaningError(there ? BEING_FETCHED : NO_LONGER_FETCHED)
    },
    release: async () => {
      clearInterval(touching)
      ownLocks.delete(id)
      if (await isMine()) await rm(path, { force: true }).catch(() => {})
    },
  }
}

/**
 * Whether whoever made that lock is gone: a server that was killed leaves it behind.
 * @param {string} path
 * @param {string} folder
 * @param {Manifest} manifest
 */
async function isStale(path, folder, manifest) {
  const holder = await readFile(path, 'utf8')
    .then(JSON.parse)
    .catch(() => null)
  // In a container every start has the same number.
  if (holder?.host === hostname() && holder.pid === process.pid && !ownLocks.has(holder.id)) return true
  if (holder?.host === hostname() && Number.isInteger(holder.pid) && holder.pid > 0) {
    try {
      process.kill(holder.pid, 0)
    } catch (error) {
      if (error?.code === 'ESRCH') return true
    }
  }
  const files = [path, ...manifest.files.map(({ name }) => join(folder, `${name}.part`))]
  const times = await Promise.all(files.map((file) => stat(file).then((info) => info.mtimeMs, () => 0)))
  // A time that is yet to come is a wrong clock's, and not a sign of life.
  return !times.some((time) => Math.abs(Date.now() - time) <= LOCK_STALE_MS)
}

/**
 * Fetch what is missing of the model. No note, name or credential goes along.
 * @param {object} options
 * @param {string} options.dir where the models live
 * @param {Manifest} [options.manifest]
 * @param {AbortSignal} [options.signal]
 * @param {(bytes: number) => void} [options.received] told how much is here by now
 * @param {number[]} [options.waits] before each further attempt
 * @param {number} [options.silent] how long a server may say nothing
 * @param {number} [options.checked] how often it looks whether it is still the one to fetch
 * @returns {Promise<string>} the folder it is in
 */
export async function fetchModel({
  dir,
  manifest = manifestInUse(),
  signal = new AbortController().signal,
  received = () => {},
  waits = WAITS_MS,
  silent = SILENT_MS,
  checked = LOCK_TOUCHED_MS,
}) {
  const folder = modelFolder(dir, manifest)
  await makeFolder(folder).catch((error) => {
    throw saveError(error, folder, manifest)
  })
  const lock = await takeLock(folder, manifest)
  let looked = performance.now()
  const goOn = async () => {
    if (performance.now() - looked < checked) return
    looked = performance.now()
    await lock.check()
  }
  try {
    let done = 0
    for (const file of manifest.files) {
      const path = join(folder, file.name)
      const part = `${path}.part`
      if (!(await isRight(path, file))) {
        for (let attempt = 0; ; attempt += 1) {
          try {
            await goOn()
            await fetchPart(part, file, { manifest, signal, silent, goOn, received: (bytes) => received(done + bytes) })
            break
          } catch (error) {
            signal.throwIfAborted()
            if (!(error instanceof CutOff)) {
              if (error instanceof MeaningError) throw error
              // A folder that is not there was removed, and the lock with it.
              await lock.check()
              throw saveError(error, folder, manifest)
            }
            if (attempt === waits.length) {
              throw new MeaningError(
                `The model could not be fetched from ${manifest.from}. Check the internet connection and try again.`,
              )
            }
            await sleep(waits[attempt], undefined, { signal })
          }
        }
        const right = await isRight(part, file)
        signal.throwIfAborted()
        await lock.check()
        if (!right) {
          await rm(part, { force: true }).catch(() => {})
          throw new MeaningError(NOT_EXPECTED)
        }
        await rename(part, path).catch((error) => {
          throw saveError(error, folder, manifest)
        })
      }
      done += file.bytes
      received(done)
    }
    return folder
  } finally {
    await lock.release()
  }
}

/**
 * Fetch the rest of one file, from where an earlier attempt stopped.
 * @param {string} part
 * @param {ModelFile} file
 * @param {{ manifest: Manifest, signal: AbortSignal, silent: number, goOn: () => Promise<void>, received: (bytes: number) => void }} options
 */
async function fetchPart(part, file, { manifest, signal, silent, goOn, received }) {
  let have = await stat(part).then((info) => info.size, () => 0)
  if (have > file.bytes) have = 0
  received(have)
  if (have === file.bytes) return

  const quiet = new AbortController()
  const timer = setTimeout(() => quiet.abort(), silent)
  try {
    const response = await ask(file.url, have, manifest, AbortSignal.any([signal, quiet.signal]))
    if (response.status !== 200 && response.status !== 206) {
      await response.body?.cancel().catch(() => {})
      // Asked for the rest of something else than it has now.
      if (response.status === 416 && have > 0) {
        await rm(part, { force: true })
        throw new CutOff()
      }
      throw new MeaningError(`${manifest.from} answered ${response.status} instead of the model.`)
    }
    if (response.status === 206 && !response.headers.get('content-range')?.startsWith(`bytes ${have}-`)) {
      await response.body?.cancel().catch(() => {})
      await rm(part, { force: true })
      throw new CutOff()
    }
    if (response.status === 200) have = 0 // from the start, whatever was asked for
    const out = await openFile(part, have > 0 ? 'a' : 'w', 0o600)
    try {
      const chunks = /** @type {AsyncIterable<Uint8Array>} */ (response.body ?? [])[Symbol.asyncIterator]()
      for (;;) {
        const chunk = await chunks.next().catch(() => {
          throw new CutOff()
        })
        if (chunk.done) break
        timer.refresh()
        await goOn()
        have += chunk.value.length
        if (have > file.bytes) {
          quiet.abort()
          await rm(part, { force: true }).catch(() => {})
          throw new MeaningError(NOT_EXPECTED)
        }
        await out.appendFile(chunk.value)
        received(have)
      }
      await out.sync()
    } finally {
      await out.close()
    }
    if (have < file.bytes) throw new CutOff()
  } finally {
    clearTimeout(timer)
    quiet.abort()
  }
}

/**
 * @param {string} address
 * @param {number} from
 * @param {Manifest} manifest
 * @param {AbortSignal} signal
 */
async function ask(address, from, manifest, signal) {
  for (let turns = 0; ; turns += 1) {
    const response = await fetch(address, {
      signal,
      redirect: 'manual',
      headers: {
        'user-agent': 'SpaceLink',
        'accept-encoding': 'identity', // packed, the bytes are not those that were asked for
        ...(from > 0 ? { range: `bytes=${from}-` } : {}),
      },
    }).catch(() => {
      throw new CutOff()
    })
    const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')
    if (!next || turns === MOST_REDIRECTS || !URL.canParse(next, address)) return response
    const to = new URL(next, address)
    if (to.protocol !== 'https:' && !(manifest.loopback && to.protocol === 'http:' && to.hostname === '127.0.0.1')) {
      return response
    }
    await response.body?.cancel().catch(() => {})
    address = to.href
  }
}

/**
 * Delete the model, or leave it whole. Moved out of the way first: where a file
 * in use cannot be deleted, the folder of it cannot be moved either.
 * @param {{ dir: string, manifest?: Manifest }} options
 */
export async function removeModel({ dir, manifest = manifestInUse() }) {
  const folder = modelFolder(dir, manifest)
  const gone = `${folder}.deleted`
  await rm(gone, { recursive: true, force: true }).catch(() => {})
  try {
    await rename(folder, gone)
  } catch (error) {
    if (error?.code === 'ENOENT') return
    if (process.platform === 'win32') throw new MeaningError(IN_USE)
    const why = error?.code ?? 'unknown'
    throw new MeaningError(`The model could not be deleted from ${folder} (${why}).`, `The model could not be deleted (${why}).`)
  }
  await rm(gone, { recursive: true, force: true }).catch(() => {})
}

/**
 * What `--get-meaning` does. It fails with a sentence, as `removeMeaning` does.
 * @param {string} dir where the models live
 */
export async function getMeaning(dir) {
  return `Search by meaning is ready. The model is in ${await fetchModel({ dir })}.`
}

/** What `--remove-meaning` does. @param {string} dir */
export async function removeMeaning(dir) {
  await removeModel({ dir })
  return 'Search by meaning is off. The model was deleted.'
}

// ---------------------------------------------------------------------------
// The answers
// ---------------------------------------------------------------------------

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

/** @param {Request} request @returns {Promise<boolean>} */
async function readOn(request) {
  const wrong = (headers = {}) => new Refusal(400, 'Send {"on":true} or {"on":false}.', headers)
  const text = await new Promise((done, failed) => {
    /** @type {Buffer[]} */
    const chunks = []
    let length = 0
    /** @param {Buffer} chunk */
    const take = (chunk) => {
      length += chunk.length
      if (length <= 1_000) {
        chunks.push(chunk)
        return
      }
      request.off('data', take)
      request.pause()
      // The rest of it is still on the connection, where the next request would begin.
      failed(wrong({ connection: 'close' }))
    }
    request.on('data', take)
    request.on('end', () => done(Buffer.concat(chunks).toString('utf8')))
    request.on('error', failed)
  })
  try {
    const { on } = JSON.parse(text)
    if (typeof on === 'boolean') return on
  } catch {
    // no JSON, or null
  }
  throw wrong()
}

/** @param {URL} url */
function limitOf(url) {
  const limit = url.searchParams.get('limit')
  if (limit === null) return 20
  if (!/^[1-9][0-9]{0,2}$/.test(limit) || Number(limit) > MOST_HITS) {
    throw new Refusal(400, `limit must be a whole number from 1 to ${MOST_HITS}.`)
  }
  return Number(limit)
}

/**
 * The one search by meaning of a server, for all its vaults.
 *
 * On is having the model's files, wherever they came from, so what is on the
 * disk is asked with every request and there is no setting that could disagree.
 * @param {object} [options]
 * @param {string | null} [options.dir] where the model lives; null turns this off for good
 * @param {Manifest} [options.manifest]
 * @param {() => void} [options.refuseChange] throws when nothing may be changed any more
 * @param {number[]} [options.waits] as in `fetchModel`
 * @param {number} [options.most] how many pieces a vault may have in memory
 * @returns {Meaning}
 */
export function createMeaning({
  dir = null,
  manifest = manifestInUse(),
  refuseChange = () => {},
  waits = WAITS_MS,
  most = MOST_PIECES,
} = {}) {
  const folder = dir === null ? '' : modelFolder(dir, manifest)

  /**
   * The model in use, with the index of each vault. A vault's goes with its store.
   * @type {{ files: string, model: Model, indexes: Map<VaultStore, VaultIndex> } | null}
   */
  let engine = null
  /** Files that were looked at and are not the model. @type {string | null} */
  let damaged = null
  /** Why the last download failed. @type {MeaningError | null} */
  let problem = null
  /** @type {{ stop: AbortController, received: number, done: Promise<void> } | null} */
  let fetching = null
  /** @type {Promise<void> | null} */
  let looking = null
  let opening = false
  let closed = false
  /** Turning on and off, one after the other. @type {Promise<unknown>} */
  let turning = Promise.resolve()

  function drop() {
    if (!engine) return
    for (const index of engine.indexes.values()) index.stop()
    engine.model.close()
    engine = null
  }

  /**
   * Whether that was the model breaking down. Then it is not used any more.
   * @param {unknown} error
   */
  function broke(error) {
    if (!(error instanceof Broken)) return false
    if (engine?.model === error.model) {
      damaged = engine.files
      drop()
    }
    return true
  }

  /** Which files are there, or null when not all are. */
  async function filesThere() {
    const infos = await Promise.all(manifest.files.map(({ name }) => stat(join(folder, name)).catch(() => null)))
    if (infos.some((info) => !info?.isFile())) return null
    return infos.map((info) => `${info?.size}:${info?.mtimeMs}:${info?.ino}`).join(' ')
  }

  /** See whether the model is there, and open it when it has come or changed. */
  function look() {
    if (dir === null || closed || fetching) return Promise.resolve()
    if (!looking) {
      looking = lookNow().finally(() => {
        looking = null
        opening = false
      })
      looking.catch(() => {})
    }
    return looking
  }

  async function lookNow() {
    const files = await filesThere()
    if (closed || (engine && engine.files === files)) return
    drop()
    if (files === null || files === damaged) {
      damaged = files
      return
    }
    damaged = null
    problem = null
    opening = true
    const right = await Promise.all(manifest.files.map((file) => isRight(join(folder, file.name), file)))
    // Changed while it was read, as a file still being copied is: the next request looks again.
    if ((await filesThere()) !== files || closed) return
    if (right.includes(false)) {
      damaged = files
      return
    }
    try {
      const model = await inSlices(Model.open(folder), () => closed)
      engine = { files, model, indexes: new Map() }
    } catch (error) {
      if (error instanceof Stopped) return
      damaged = files
    }
    if (closed) drop()
  }

  /** @param {VaultStore} store */
  function indexOf(store) {
    if (!engine) throw new Stopped()
    let index = engine.indexes.get(store)
    if (!index) engine.indexes.set(store, (index = new VaultIndex(store, engine.model, most)))
    return index
  }

  /** @param {Caller} caller */
  const mayChange = ({ actor }) =>
    dir !== null && actor.kind === 'person' && actor.id === 'owner' && actor.via === 'token'

  /** @param {Context} context @param {Caller} caller */
  function stateOf(context, caller) {
    const about = {
      model: manifest.id,
      licence: manifest.licence,
      from: manifest.from,
      bytes: sizeOf(manifest),
      mayChange: mayChange(caller),
    }
    if (fetching) return { state: 'downloading', ...about, received: fetching.received }
    if (engine || opening) {
      const index = engine?.indexes.get(context.store)
      const counts = { indexed: index?.notes.size ?? 0, total: index?.total ?? 0 }
      // How many there are would tell of those that are hidden.
      const known = isRestricted(caller.rules, caller.actor.kind) ? {} : counts
      return { state: index?.built ? 'ready' : 'building', ...about, ...known }
    }
    const error = damaged === null ? (mayChange(caller) ? problem?.message : problem?.others) : DAMAGED
    return error === undefined ? { state: 'off', ...about } : { state: 'failed', ...about, error }
  }

  /** @param {Context} context @param {Caller} caller */
  async function state(context, caller) {
    const deadline = performance.now() + WAIT_MS
    await within(look(), deadline)
    if (closed) throw new Refusal(503, `Search by meaning is not working: ${STOPPING}`)
    if (engine) {
      // An update under way will tell whether the folder is there. On a drive
      // that does not answer each further look would keep a thread for good, and
      // there are four for all files of this server.
      if (!indexOf(context.store).running) await within(context.store.checkRoot(), deadline)
      // Asking is what starts the first index. Nobody waits for it here.
      if (engine) indexOf(context.store).upToDate(0).catch(broke)
    }
    return stateOf(context, caller)
  }

  function startFetching() {
    const stop = new AbortController()
    /** @type {NonNullable<typeof fetching>} */
    const now = { stop, received: 0, done: Promise.resolve() }
    fetching = now
    problem = null
    damaged = null
    now.done = fetchModel({
      dir: /** @type {string} */ (dir),
      manifest,
      signal: stop.signal,
      waits,
      received: (bytes) => {
        now.received = bytes
      },
    })
      .then(
        () => {},
        (error) => {
          if (stop.signal.aborted) return
          problem = error instanceof MeaningError ? error : saveError(error, folder, manifest)
        },
      )
      .finally(() => {
        fetching = null
      })
  }

  /** @param {boolean} on @returns {Promise<number>} the status to answer with */
  async function turn(on) {
    refuseChange()
    if (closed) throw new Refusal(503, `Search by meaning is not working: ${STOPPING}`)
    if (on) {
      if (fetching) return 200
      await within(look(), performance.now() + WAIT_MS)
      if (engine || opening) return 200
      // Begun after `close`, a download would be stopped by nobody.
      if (closed) throw new Refusal(503, `Search by meaning is not working: ${STOPPING}`)
      startFetching()
      return 202
    }
    if (fetching) {
      fetching.stop.abort()
      await fetching.done
    }
    await looking
    drop()
    try {
      await removeModel({ dir: /** @type {string} */ (dir), manifest })
    } catch (error) {
      throw error instanceof MeaningError ? new Refusal(503, error.message) : error
    }
    problem = null
    damaged = null
    return 200
  }

  /** @param {Request} request @param {Response} response @param {Context} context @param {Caller} caller */
  async function answerTurn(request, response, context, caller) {
    if (!mayChange(caller)) {
      throw new Refusal(403, 'Only the owner of this server can turn search by meaning on or off.')
    }
    const on = await readOn(request)
    const turned = turning.then(() => turn(on))
    turning = turned.catch(() => {})
    const status = await turned
    sendJson(response, status, stateOf(context, caller))
  }

  /**
   * The index to answer from, when there is one.
   * @param {Context} context
   * @param {Caller} caller
   * @returns {Promise<{ index: VaultIndex | null, ready: boolean }>} null while the model is being opened
   */
  async function indexFor(context, caller) {
    const deadline = performance.now() + WAIT_MS
    await within(look(), deadline)
    if (closed) throw new Refusal(503, `Search by meaning is not working: ${STOPPING}`)
    if (!engine) {
      const { state, error } = /** @type {{ state: string, error?: string }} */ (stateOf(context, caller))
      if (state === 'building') return { index: null, ready: false }
      if (state === 'failed') throw new Refusal(503, `Search by meaning is not working: ${error}`)
      throw new Refusal(409, NO_SEARCH)
    }
    const index = indexOf(context.store)
    const ready = await index.upToDate(deadline)
    return { index, ready }
  }

  /** @param {Response} response @param {URL} url @param {Context} context @param {Caller} caller */
  async function search(response, url, context, caller) {
    const query = url.searchParams.get('q') ?? ''
    if (!query.trim()) throw new Refusal(400, 'Say what to look for, as ?q=...')
    const limit = limitOf(url)
    const { index, ready } = await indexFor(context, caller)
    const may = readableBy(caller)
    const question = () => {
      const sum = index?.model.sum([...query].slice(0, LONGEST_QUERY).join(''))
      return sum && vector(sum, null, null)
    }
    const hits = index ? await index.best(question, { whole: false, limit, may, wanted: () => !response.destroyed }) : []
    return {
      complete: ready && index !== null && !index.leavesOut(may),
      hits: hits.map(({ path, line, score, hash }) => ({ path, line, score: rounded(score), hash })),
    }
  }

  /** @param {Response} response @param {URL} url @param {Context} context @param {Caller} caller */
  async function related(response, url, context, caller) {
    const { relative: path } = context.store.resolvePath(url.searchParams.get('path') ?? '')
    if (!/\.md$/i.test(path)) throw new Refusal(400, `"${path}" is not a note.`)
    const limit = limitOf(url)
    const { index, ready } = await indexFor(context, caller)
    const may = readableBy(caller)
    // One that is hidden is one that is not there, also while the vault is still
    // being read and nobody can tell what is.
    const there = may(path) && (index?.notes.has(path) || index?.leftOut.has(path))
    if (ready && !there) throw new Refusal(404, `"${path}" is not in the vault.`)
    // The last row of all is the note as a whole.
    const whole = () => index?.notes.get(path)?.rows.at(-1)?.slice(-index.model.size)
    const others = (/** @type {string} */ other) => other !== path && may(other)
    const hits = index && there ? await index.best(whole, { whole: true, limit, may: others, wanted: () => !response.destroyed }) : []
    return {
      complete: ready && index !== null && !index.leavesOut(may),
      hits: hits.map(({ path: other, score }) => ({ path: other, score: rounded(score) })),
    }
  }

  /** @param {Caller} caller @returns {(path: string) => boolean} */
  const readableBy = (caller) => (path) => can(caller.rules, caller.actor.kind, path, 'read')

  /**
   * Answer with what the caller may see when the answer goes out. It can take
   * two seconds and longer, and a note in a folder that was hidden from them
   * meanwhile was still named, to a key that had been taken away as well.
   * @param {Response} response
   * @param {Caller} caller
   * @param {() => Promise<Caller>} askAgain
   * @param {(who: Caller) => Promise<unknown>} answer
   */
  async function answerAsOfNow(response, caller, askAgain, answer) {
    let who = caller
    for (;;) {
      const body = await answer(who)
      const now = await askAgain()
      if (JSON.stringify(now.rules) === JSON.stringify(who.rules)) return sendJson(response, 200, body)
      who = now
    }
  }

  return {
    async handle(request, response, url, context, caller, askAgain = async () => caller) {
      const asked = `${request.method} ${url.pathname}`
      try {
        const get = {
          'GET /api/meaning': (/** @type {Caller} */ who) => state(context, who),
          'GET /api/meaning/search': (/** @type {Caller} */ who) => search(response, url, context, who),
          'GET /api/meaning/related': (/** @type {Caller} */ who) => related(response, url, context, who),
        }[asked]
        if (get) await answerAsOfNow(response, caller, askAgain, get)
        else if (asked === 'POST /api/meaning') await answerTurn(request, response, context, caller)
        else return false
      } catch (error) {
        if (error instanceof Refusal) sendJson(response, error.status, { error: error.message }, error.headers)
        else if (error instanceof Stopped && closed) {
          sendJson(response, 503, { error: `Search by meaning is not working: ${STOPPING}` })
        } else if (broke(error) || (error instanceof Stopped && damaged !== null)) {
          sendJson(response, 503, { error: `Search by meaning is not working: ${DAMAGED}` })
        }
        // Turned off while this was being answered.
        else if (error instanceof Stopped) sendJson(response, 409, { error: NO_SEARCH })
        else throw error
      }
      return true
    },

    changed({ store }) {
      const index = engine?.indexes.get(store)
      if (index) index.marks += 1
    },

    forget({ store }) {
      engine?.indexes.get(store)?.stop()
      engine?.indexes.delete(store)
    },

    async close() {
      closed = true
      fetching?.stop.abort()
      await fetching?.done
      drop()
    },
  }
}
