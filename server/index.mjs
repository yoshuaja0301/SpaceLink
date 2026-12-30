#!/usr/bin/env node
// @ts-check
/**
 * SpaceLink sync server.
 *
 * Holds one vault — a folder of Markdown files — and serves both the app and a
 * small HTTP API over it, so every device you install the app on reads and
 * writes the same notes.
 *
 * Design notes worth knowing before changing anything here:
 *
 *  - **The vault on disk is the truth.** The server keeps no database and no
 *    copy. Anything that edits the folder — another editor, a sync client, you
 *    at the terminal — is picked up by the watcher and pushed to every device.
 *  - **Writes are conditional.** A client sends the hash it believed it was
 *    editing; a mismatch is a 409 with the current hash, never a silent
 *    overwrite. Two devices editing the same note offline end up with a
 *    conflict copy, not a lost note.
 *  - **Events are deduplicated.** An API write is announced immediately and the
 *    watcher's echo for the same content is dropped, so a device does not get
 *    told about its own save.
 */
import { EventEmitter } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import { Server as SecureServer, createServer as createHttpsServer } from 'node:https'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, renameSync, rmSync, statSync, watch as watchDirectory, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { can, isRestricted, lowerOf, mayBeSecondName, mayLookInto, rulesOf, sameActor, toldOf } from './access.mjs'
import {
  accountForSession,
  accountProblems,
  addAccount,
  createAttemptLimiter,
  createSession,
  foldEmail,
  isBlank,
  loadAccounts,
  plainText,
  removeAccount,
  revokeSession,
  sameEmail,
  setAccess,
  setPassword,
  setVault,
  shortText,
  signedInWith,
  verifyLogin,
} from './accounts.mjs'
import {
  ACCOUNTS_FILE,
  HELP,
  loadOrCreateDevice,
  loadOrCreateToken,
  MEANING_DIRECTORY,
  MIN_TOKEN_LENGTH,
  parseArgs,
  tightenMode,
  tokensMatch,
} from './config.mjs'
import { createHistory } from './history.mjs'
import { createKeys, isKey, KEYS_OFF, KeysError, NobodyError, RuleError, wholeList } from './keys.mjs'
import { createMeaning, getMeaning, removeMeaning } from './meaning.mjs'
import { createModels, isOwner, listModels, refuseAmongNotes, removeModels } from './models.mjs'
import {
  TEMP_PREFIX,
  VaultConflictError,
  VaultNotFoundError,
  VaultPathError,
  VaultStore,
  VaultUnreachableError,
  MAX_FILE_BYTES,
  MAX_KEPT_BYTES,
  NO_SUGGESTION,
  ROOT_MISSING,
  attachmentHash,
  hashOf,
  isSkippedDirectory,
  makeFolder,
  tooBigToRead,
} from './vaultStore.mjs'

/**
 * Where the running server records its live address for local tools to find.
 * Beside the token and accounts, in the same private config directory.
 */
const RUNTIME_FILE = join(dirname(ACCOUNTS_FILE), 'runtime.json')

/**
 * Where this file lives, used only to find `dist/`.
 *
 * Guarded because a bundler can load this module under a non-file URL (the test
 * runner does), and failing to locate `dist/` must not stop the API from
 * working — a caller can always pass `distDir` explicitly.
 */
const HERE = (() => {
  try {
    return fileURLToPath(new URL('.', import.meta.url))
  } catch {
    return resolve(process.cwd(), 'server')
  }
})()
const DIST = resolve(HERE, '..', 'dist')

/** Bodies larger than this are refused outright rather than buffered. */
const MAX_BODY_BYTES = MAX_FILE_BYTES
const STOPPING_MESSAGE = 'The server is stopping. The change was not made; try again in a moment.'
/** What a change is told whose account has another folder than when it was sent. */
const FOLDER_CHANGED_MESSAGE = "This account's folder has just changed. Try again in a moment."
/** What somebody is told whose folder of notes would give them the keys of the AI models. */
const HOLDS_KEYS =
  'This folder also holds the keys of the AI models, so its notes are not given out. The owner of this server has to choose another folder.'
/** What a request without a credential that holds is told. */
const NO_CREDENTIAL = 'A valid access token is required.'

/**
 * The SHA-256 of a file's bytes, read a piece at a time so that a file of any
 * size is never held in memory whole.
 * @param {string} absolute
 * @returns {Promise<string>}
 */
async function hashFileOnDisk(absolute) {
  const hasher = createHash('sha256')
  for await (const chunk of createReadStream(absolute, { highWaterMark: 1024 * 1024 })) hasher.update(chunk)
  return hasher.digest('hex')
}
/** An email and a password, and nothing like a file. Unauthenticated, so small. */
const LOGIN_BODY_BYTES = 4 * 1024

/**
 * How often, at most, a big attachment is announced while it changes. Each
 * chunk of one being copied in is a change, and nothing is read to slow them.
 */
const BIG_FILE_EVERY_MS = 1000

/**
 * How long a file too big for its text to be kept has to be left alone before a
 * change of it is written down. It is one change that way, and not one for each
 * piece of a film on its way into the vault.
 */
const BIG_FILE_STILL_MS = 2000

/** How long, at most, a piece of the history's own work lets requests go first. */
const LET_GO_FIRST_MS = 500

/** How long an API write suppresses the watcher's echo for the same content. */
const ECHO_WINDOW_MS = 4000

/**
 * How often an open change stream, or a whole vault on its way to a device, is
 * asked whether its credential still holds.
 *
 * The bound on how long a revoked device keeps hearing about a vault. Short,
 * because that is the point; and cheap, because the accounts file is only read
 * again when its mtime has moved.
 */
const REVOCATION_CHECK_MS = 5000

/** How long after the last look a device that had to be waited for is asked about again, before it is given more of a bundle. */
const WAITED_CHECK_MS = 250

/**
 * How often an open change stream says it is still there.
 *
 * The heartbeat is a named event, not a comment. A comment kept proxies and
 * phone radios from closing an idle stream, but `EventSource` never shows one
 * to script, so a client could not tell a quiet stream from one whose
 * connection died without a word — a laptop that slept, Wi-Fi that roamed, a
 * NAT that forgot the mapping — and such a device stopped hearing every other
 * device's edits until something else reconnected it. A named event reaches
 * `addEventListener('ping')` and nothing else: a client that only listens with
 * `onmessage`, as every earlier one does, never sees it.
 *
 * One goes out the moment the stream opens, too, so a client knows from the
 * start that this server beats, and can tell silence from an older server
 * that never does.
 */
const SSE_PING_MS = 25_000
const SSE_PING = 'event: ping\ndata: {}\n\n'

/** How long a file operation may hold up the end of the process (`leave`). */
const STUCK_MS = 300

/** How long a change stream that was ended may take to be written out. */
const STREAM_END_GRACE_MS = 5000

/**
 * End a change stream, so its device reconnects and catches up.
 *
 * Ended is not closed: what is waiting to be sent goes out first, and a
 * device that has stopped reading — a laptop asleep — never takes it. Such a
 * stream is dropped after a moment, rather than kept until the connection
 * times out with everything it was still to be sent.
 * @param {import('node:http').ServerResponse} stream
 */
function endStream(stream) {
  if (stream.writableEnded || stream.destroyed) return
  stream.end()
  const drop = setTimeout(() => stream.destroy(), STREAM_END_GRACE_MS)
  drop.unref?.()
  for (const over of ['finish', 'close']) stream.once(over, () => clearTimeout(drop))
}

/**
 * How long to wait before trying again to watch a folder that is not there.
 *
 * A vault folder can be missing when the watch is first set up: an account
 * whose folder is made a moment after `--add-account`, a server started before
 * an external drive is plugged in, a folder that happened to be away when its
 * owner's first request came in. Without a retry the first failure was final —
 * that vault was read and written correctly for the rest of the run and never
 * announced a change again.
 *
 * The wait starts at `WATCH_FIRST_RETRY_MS` and doubles up to this: a folder
 * swapped for another in two steps (`mv`, then `mkdir` or `cp`) is missing for
 * a moment only, and is picked up as soon as it is back. This is also how
 * often the server looks whether the folder it watches is still the vault's.
 */
const WATCH_RETRY_MS = 5000
const WATCH_FIRST_RETRY_MS = 100

/**
 * The longest wait between tries when the folder is there and watching it
 * fails: a permission, the system out of watches, a drive that hiccuped. It
 * starts at `WATCH_FIRST_RETRY_MS` and doubles up to this. A watch has to hold
 * this long before the wait starts over, so one that is taken and lost again
 * at once cannot keep the server, or the devices told to catch up, busy.
 */
const WATCH_FAILING_RETRY_MS = 60_000

/** Where the server keeps what is its own, in a vault or in one inside it. */
const OWN_FOLDER = /(^|[\\/])\.spacelink([\\/]|$)/

/** How often, at most, reports that name nothing make the devices catch up. */
const NAMELESS_EVERY_MS = 1000

/** How long after a flood of reports the folders are looked through again. */
const LOOK_AGAIN_MS = 500

/**
 * How many watcher reports arriving at once mean some may have been lost.
 *
 * Linux keeps at most `max_queued_events` (16384 by default) unread reports
 * per watch, and drops the rest without a word. libuv throws away the one
 * notice that says so, so `fs.watch` never tells. What can be seen is the
 * flood itself: the queue is read until it is empty, in one go, so a queue
 * that overflowed arrives as one batch of reports as long as the queue. Half
 * of that is taken to mean "may have overflowed": a git checkout or a backup
 * unzipped into the vault, after which the devices are told to catch up.
 */
const MISSED_REPORTS_AT = (() => {
  try {
    const queued = Number(readFileSync('/proc/sys/fs/inotify/max_queued_events', 'utf8'))
    if (Number.isInteger(queued) && queued > 1) return Math.floor(queued / 2)
  } catch {
    // Not Linux, or not readable: the usual default.
  }
  return 8192
})()

/**
 * How long a look at the folder of another account may take before it is done
 * without. An account must not wait for a drive that is somebody else's and
 * does not answer.
 */
const OTHERS_LOOK_MS = 2000

/**
 * How long a request waits for the folder of its own vault to answer. A disk
 * that has to spin up first takes five to ten seconds.
 */
const OWN_LOOK_MS = 15_000

/**
 * How long a look may be out before the disk is asked once more. The usual way
 * out of a network drive that hangs is to unmount it and mount it anew, and
 * what was asked of the old one is never answered.
 */
const LOST_LOOK_MS = 30_000

/** @type {Record<string, string>} */
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.md': 'text/markdown; charset=utf-8',
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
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

/**
 * The 413 for a body `readBody` gave up on, and the end of its connection.
 *
 * Those unread bytes are still queued on the connection, and a keep-alive
 * connection is where the next request is parsed from: leaving it open meant
 * the megabytes of a refused note were read as somebody's next call. Measured
 * as three unrelated tests failing right after this one, with ECONNRESET and
 * a timeout. Saying `close` is what ends it, and the leftovers go with it.
 *
 * But Node ends such a connection as soon as the answer is, and a browser looks
 * for the answer only once it has sent everything: it was still sending, and saw
 * a broken connection. So the answer goes out at once, and is ended when the
 * rest has come and was thrown away. `requestTimeout` ends one that never stops.
 *
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {string} message
 */
function refuseTooLarge(request, response, message) {
  const payload = JSON.stringify({ error: message })
  response.writeHead(413, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    connection: 'close',
  })
  response.write(payload)
  if (request.readableEnded || request.destroyed) {
    response.end()
    return
  }
  request.once('end', () => response.end())
  request.once('close', () => response.end())
  request.resume()
}

/**
 * Buffer a request body, up to `limit` bytes.
 *
 * Over the limit it stops reading and rejects with a 413 the route turns into
 * an answer — but it does not destroy the connection, which is the whole point
 * of the change that put this comment here. Destroying it meant the 413 and
 * its message were written to a socket that was already gone, and the caller
 * saw a dropped connection instead: measured, a 40 MB note came back as
 * `fetch failed`, with "That file is too large to sync." never leaving the
 * building. Node closes a connection whose request body was not drained once
 * the response ends, so nothing is left half-read.
 *
 * @param {import('node:http').IncomingMessage} request
 * @param {number} [limit]
 * @param {string} [tooLarge] what to tell the caller, in the caller's terms
 */
function readBody(request, limit = MAX_BODY_BYTES, tooLarge = 'That file is too large to sync.') {
  return new Promise((resolvePromise, rejectPromise) => {
    /** @type {Buffer[]} */
    /** @type {Buffer[]} */
    const chunks = []
    let length = 0
    /** @param {Buffer} chunk */
    const onData = (chunk) => {
      length += chunk.length
      if (length > limit) {
        request.off('data', onData)
        request.pause()
        rejectPromise(Object.assign(new Error(tooLarge), { status: 413 }))
        return
      }
      chunks.push(chunk)
    }
    request.on('data', onData)
    request.on('end', () => resolvePromise(Buffer.concat(chunks)))
    request.on('error', rejectPromise)
  })
}

/**
 * The JSON object a request was sent with.
 *
 * Valid JSON is not the same as a JSON object: `null` parsed cleanly and then
 * threw on `.from`, which reached the caller as a 500.
 * @param {import('node:http').IncomingMessage} request
 * @param {string} holding what it is to hold, for whoever sent something else
 * @returns {Promise<Record<string, unknown>>}
 */
async function readObject(request, holding) {
  let body
  try {
    body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
  } catch {
    throw new VaultPathError('The request body is not valid JSON.')
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new VaultPathError(`The request body must be a JSON object with ${holding}.`)
  }
  return body
}

/**
 * What a look at a path found: the folder it leads to, or null, with the
 * error, if any, that kept it from being looked at.
 * @typedef {{ folder: FolderIdentity | null, error: any }} Look
 */

/**
 * The looks at folders under way, by path, and the one to be made after each.
 * @type {Map<string, { since: number, now: Promise<Look>, next: Promise<Look> | null }>}
 */
const looks = new Map()

/** Whether a look asked for once more is out: one for all drives, since it keeps a thread as well. */
let askingAgain = false

/**
 * Look at what `path` leads to.
 *
 * Never on the main thread, where one drive that is slow to answer held up
 * every request of every account. And one look at a path at a time: Node does
 * four such things at once, and four looks at that drive would hold up the
 * others all the same. Whoever asks meanwhile is given the next look, not the
 * one under way, which may have begun before the folder changed.
 * @param {string} path
 * @returns {Promise<Look>}
 */
function lookAt(path) {
  const going = looks.get(path)
  if (going) return (going.next ??= going.now.then(() => startLook(path)))
  return startLook(path)
}

/**
 * @param {string} path
 * @returns {Promise<Look>}
 */
function startLook(path) {
  const ask = () =>
    stat(path, { bigint: true }).then(
      (info) => ({ folder: info.isDirectory() ? folderIdentity(info) : null, error: null }),
      (error) => ({ folder: null, error }),
    )
  /** @type {(found: Look) => void} */
  let answered = () => {}
  // Whichever is answered first counts, for everybody who waits.
  const now = /** @type {Promise<Look>} */ (new Promise((done) => (answered = done)))
  void ask().then(answered)
  const again = setInterval(() => {
    if (askingAgain) return
    askingAgain = true
    void ask().then((found) => {
      askingAgain = false
      answered(found)
    })
  }, LOST_LOOK_MS)
  again.unref()
  const look = { since: performance.now(), now, next: null }
  looks.set(path, look)
  void now.then(() => {
    clearInterval(again)
    if (looks.get(path) === look) looks.delete(path)
  })
  return now
}

/**
 * The folder `path` leads to, or null when it is not one that can be looked at.
 * @param {string} path
 */
const folderIdentityOf = async (path) => (await lookAt(path)).folder

/**
 * What a look at a folder finds, or undefined when it takes too long: that says
 * nothing about the folder, unlike null.
 * @template T
 * @param {Promise<T>} look
 * @param {number} [limit] that for somebody else's folder, unless given
 * @returns {Promise<T | undefined>}
 */
function inTime(look, limit = OTHERS_LOOK_MS) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @type {Promise<undefined>} */
  const tooLate = new Promise((done) => (timer = setTimeout(() => done(undefined), limit)))
  return Promise.race([look, tooLate]).finally(() => clearTimeout(timer))
}

/**
 * What a look at the folder of a request's own vault finds.
 *
 * A drive that does not answer keeps the thread that asks it, and Node has four
 * for files: four requests to that vault stopped every other account. So each
 * asks here before it does anything there, where all of them together wait for
 * the one look, and are told that the folder is not there when it is overdue.
 * What the look finds, a missing folder included, is for the caller.
 * @param {string} path
 * @param {boolean} [fresh] whether it has to be a look begun from now on, and
 *   not only a sign that the drive answers
 * @returns {Promise<FolderIdentity | null>}
 */
async function ownFolder(path, fresh = false) {
  const going = looks.get(path)
  const left = OWN_LOOK_MS - (going ? performance.now() - going.since : 0)
  const found = await inTime(going && !fresh ? going.now : lookAt(path), left)
  if (!found) throw new VaultUnreachableError(ROOT_MISSING)
  return found.folder
}

/**
 * `{ id }`: which folder a vault is, whatever address or sign-in it is reached
 * by. A device with text it could not save asks, before saving that text into
 * the vault it reached next: two vaults can both have a `README.md`.
 *
 * The folder's inode and the time it was made, hashed so that neither is told
 * to anyone. A system that keeps no such time could give a new folder the old
 * one's inode, so there the vault has no id, `{}`, and the device treats it as
 * another vault.
 * @param {string} root
 * @returns {Promise<{ id?: string }>}
 */
async function vaultId(root) {
  try {
    const info = await stat(root, { bigint: true })
    const born = info.birthtimeNs / 1_000_000n
    if (info.ino === 0n || born <= 0n || !KEEPS_BIRTH_TIMES) return {}
    return { id: createHash('sha256').update(`${info.ino}:${born}`).digest('hex') }
  } catch {
    return {}
  }
}

/**
 * A value out of a JSON body, as text.
 *
 * `{"toString":1}` is an object JavaScript cannot turn into text: `String()`
 * throws. In a sign-in that was before the attempt was counted, so each such
 * request was a 500 and a line on stderr, for anyone on the network, without
 * end. It is taken for what any other object is, which no address, password or
 * path is.
 * @param {unknown} value
 */
function textOf(value) {
  try {
    return String(value)
  } catch {
    return '[object Object]'
  }
}

/**
 * The key an address is counted under, folded and bounded.
 *
 * The address comes from the request body, and the limiter holds ten thousand
 * keys — so its size is the caller's to choose. The sign-in body allows about
 * four thousand characters, and ten thousand of those measured 45 MB of heap,
 * spent by anyone on the network with no token and no account.
 *
 * Cut to the longest address an account can have, which `assertUsableEmail`
 * puts at 254: anything longer could never match one, so nothing is conflated
 * that was ever distinguishable. Nothing else about the answer changes — the
 * refusal is worded and timed the same, whatever was sent.
 *
 * @param {string} email
 */
function limiterKey(email) {
  return foldEmail(email).slice(0, 254)
}

/**
 * Who a request came from, for rate-limiting purposes only.
 *
 * The socket's own address, never `x-forwarded-for`: that header is written by
 * whoever is talking, so a limiter that trusted it would hand an attacker a
 * fresh identity per request — worse than having no address key at all. The
 * cost is that everyone behind one tunnel shares a key, which is why that key
 * gets the wider budget.
 *
 * @param {import('node:http').IncomingMessage} request
 */
function clientAddress(request) {
  return request.socket?.remoteAddress ?? 'unknown'
}

/**
 * The status on an error that was raised on purpose, or null.
 *
 * Everything this server refuses deliberately carries one — the vault store's
 * own errors, and the 413 a body over its limit gets — along with a message
 * written for the caller. Anything else is Node's, and those name the file on
 * disk, which is nobody's business.
 *
 * @param {unknown} error
 * @returns {number | null}
 */
function deliberateStatus(error) {
  if (!(error instanceof Error)) return null
  const status = /** @type {{ status?: unknown }} */ (/** @type {unknown} */ (error)).status
  return typeof status === 'number' ? status : null
}

/** @param {import('node:http').IncomingMessage} request */
function bearerToken(request) {
  const header = request.headers.authorization
  // The scheme is matched without regard to case, as RFC 7235 says it is. The
  // app always sends `Bearer`; a person at a terminal who types `bearer` was
  // told their token was not accepted, which sends them to copy it again when
  // it was fine all along.
  const match = typeof header === 'string' ? /^bearer\s+(.*)$/i.exec(header) : null
  return match ? match[1].trim() : ''
}

/**
 * The version a request says it was based on, from `If-Match`: a hash with
 * its quotes taken off, `*`, or undefined when there is no precondition. Read
 * the same way for a save, a delete and a rename, so they make the same promise.
 * @param {import('node:http').IncomingMessage} request
 */
function ifMatchOf(request) {
  const header = request.headers['if-match']
  return typeof header === 'string' ? header.replace(/^"|"$/g, '') : undefined
}

/** What a page on another origin may send along: the app opened from elsewhere. */
const ALLOW_HEADERS = [
  'authorization',
  'content-type',
  'if-match',
  'x-spacelink-client',
  'x-spacelink-device',
  'x-spacelink-actor',
  'x-spacelink-actor-name',
  'x-spacelink-session',
  'x-spacelink-undo',
  'x-spacelink-restore',
  'x-spacelink-proposal',
  'x-spacelink-why',
  'x-spacelink-task',
].join(', ')

/** The features `GET /api/vault` names: only what this version really does. With a place for their keys, `models` too. */
const FEATURES = ['history', 'proposals', 'access', 'meaning']

/** What an AI app may call itself, and what it may group its changes by. */
const APP_ID = /^[a-z0-9-]{1,40}$/
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/
const ENTRY_ID = /^[0-9a-z]{9}-[0-9a-f]{8}$/

/** @typedef {import('./access.mjs').Actor} Actor */
/** @typedef {import('./history.mjs').By} By */
/** @typedef {import('./history.mjs').Entry} Entry */
/** @typedef {import('./proposals.mjs').Proposal} Proposal */

/** The longest reason somebody can give an AI, in characters. */
const LONGEST_REASON = 500
/** How much is kept of the reason for a change, and the longest name of its task. */
const LONGEST_WHY = 300
const LONGEST_TASK = 1000

/** A refusal with its status. @param {number} status @param {string} message */
const refusal = (status, message) => Object.assign(new Error(message), { status })

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {string} name in lower case
 */
function headerOf(request, name) {
  const value = request.headers[name]
  return typeof value === 'string' ? value : undefined
}

/**
 * Who a request comes from: whoever its credential belongs to, or the AI app
 * it says it is. That can only take something away from the credential.
 *
 * An AI with a key of its own is that AI, whatever it says of itself.
 *
 * An app whose name is no name is an AI all the same: a mistake must not turn
 * one into the owner. And so is every memory command from before this header,
 * which says no more than that it is an assistant.
 * @param {import('node:http').IncomingMessage} request
 * @param {Actor} credential
 * @returns {Actor}
 */
function actorOf(request, credential) {
  if (credential.kind === 'ai') return credential
  const id = headerOf(request, 'x-spacelink-actor')
  if (id === undefined && headerOf(request, 'x-spacelink-client') !== 'assistant') {
    if (credential.device) return credential
    const device = shortText(headerOf(request, 'x-spacelink-device'), 80)
    return device ? { ...credential, device } : credential
  }
  if (id === undefined || !APP_ID.test(id)) return { kind: 'ai', id: 'ai-app', name: 'An AI app', via: 'app' }
  return { kind: 'ai', id, name: appName(headerOf(request, 'x-spacelink-actor-name')) || id, via: 'app' }
}

/** What a header says, or nothing where that cannot be read. @param {string} [sent] percent-encoded UTF-8 */
function decoded(sent = '') {
  if (!/^[\x20-\x7e]*$/.test(sent)) return ''
  try {
    return decodeURIComponent(sent)
  } catch {
    return ''
  }
}

/** @param {string} [sent] */
const appName = (sent) => shortText(decoded(sent), 64)

/** Line breaks, and everything else that is no character to read. */
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g

/**
 * Why a change is made, on one line, and the task it is for. Neither ever stops
 * a save: what cannot be read is left out, and so is a task that is no name of
 * a file here, or one with something in it that nobody sees. Half a name would
 * be another note, so that is not cut.
 * @param {import('node:http').IncomingMessage} request
 * @param {(path: string) => string} pathOf the name a listing has for a path
 */
function reasonsOf(request, pathOf) {
  const why = shortText(decoded(headerOf(request, 'x-spacelink-why')).replace(CONTROLS, ' '), LONGEST_WHY) || undefined
  const sent = decoded(headerOf(request, 'x-spacelink-task'))
  if (isBlank(sent) || plainText(sent) !== sent || [...sent].length > LONGEST_TASK) return { why }
  try {
    return { why, task: pathOf(sent) || undefined }
  } catch {
    return { why }
  }
}

/**
 * The changes a header names, or undefined when it is not there.
 * @param {import('node:http').IncomingMessage} request
 * @param {string} name
 * @param {number} most
 */
function changesNamed(request, name, most) {
  const sent = headerOf(request, name.toLowerCase())
  if (sent === undefined) return undefined
  const ids = sent.split(',').map((id) => id.replace(/^[ \t]+|[ \t]+$/g, ''))
  if (ids.length > most || !ids.every((id) => ENTRY_ID.test(id))) throw new VaultPathError(`${name} does not name a change.`)
  return ids
}

/**
 * Who asks for a change, and what the request says about it, for the history.
 * @param {import('node:http').IncomingMessage} request
 * @param {Actor} actor
 * @param {(path: string) => string} pathOf
 * @returns {By}
 */
function byOf(request, actor, pathOf) {
  const client = headerOf(request, 'x-spacelink-client') || undefined
  const reasons = reasonsOf(request, pathOf)
  if (actor.kind === 'ai') {
    const session = headerOf(request, 'x-spacelink-session') ?? ''
    return { actor, client, session: SESSION_ID.test(session) ? session : 'none', ...reasons }
  }
  return {
    actor,
    client,
    ...reasons,
    undoes: changesNamed(request, 'X-SpaceLink-Undo', 100),
    restores: changesNamed(request, 'X-SpaceLink-Restore', 1)?.[0],
  }
}

/**
 * A text from the history, whole.
 * @param {import('node:http').ServerResponse} response
 * @param {string} path the file it is of
 * @param {Buffer} body
 * @param {string | undefined} hash
 */
function sendText(response, path, body, hash) {
  response.writeHead(200, {
    'content-type': CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'content-length': body.length,
    etag: `"${hash}"`,
    'cache-control': 'no-store',
  })
  response.end(body)
}

/**
 * What `GET /api/history` is asked for. A parameter that cannot be read is
 * refused: left out, the answer would be about something else.
 * @param {URLSearchParams} asked
 * @param {(path: string) => string} pathOf the name a listing has for a path
 * @returns {import('./history.mjs').Query}
 */
function historyQuery(asked, pathOf) {
  /** @param {string} sentence */
  const bad = (sentence) => new VaultPathError(sentence)
  /** @param {string} name @param {string} what @param {number} least @param {number} most */
  const number = (name, what, least, most) => {
    const typed = asked.get(name)
    if (typed === null) return undefined
    const value = /^\d{1,15}$/.test(typed) ? Number(typed) : -1
    if (value < least || value > most) throw bad(`${name} must be ${what}.`)
    return value
  }
  /** @type {import('./history.mjs').Query} */
  const query = {}
  query.limit = number('limit', 'a number from 1 to 500', 1, 500) ?? 100
  query.since = number('since', 'a time in milliseconds', 0, Infinity)
  query.until = number('until', 'a time in milliseconds', 0, Infinity)
  const kind = asked.get('kind')
  if (kind !== null) {
    if (kind !== 'person' && kind !== 'ai' && kind !== 'outside') throw bad('kind must be person, ai or outside.')
    query.kind = kind
  }
  const before = asked.get('before')
  if (before !== null) {
    if (!ENTRY_ID.test(before)) throw bad('before does not name a change.')
    query.before = before
  }
  const path = asked.get('path')
  if (path !== null) query.path = pathOf(path)
  query.actor = asked.get('actor') ?? undefined
  query.session = asked.get('session') ?? undefined
  return query
}

/**
 * What `GET /api/proposals` is asked for, refused like that of the history.
 * @param {URLSearchParams} asked
 * @param {(path: string) => string} pathOf
 * @returns {import('./proposals.mjs').Query}
 */
function proposalsQuery(asked, pathOf) {
  const [limit, state, before, path] = ['limit', 'state', 'before', 'path'].map((name) => asked.get(name))
  /** @type {import('./proposals.mjs').Query} */
  const query = { limit: 100 }
  if (limit !== null) {
    query.limit = /^\d{1,15}$/.test(limit) ? Number(limit) : 0
    if (query.limit < 1 || query.limit > 500) throw new VaultPathError('limit must be a number from 1 to 500.')
  }
  if (state !== null) {
    if (state !== 'waiting' && state !== 'settled') throw new VaultPathError('state must be waiting or settled.')
    query.state = state
  }
  if (before !== null) {
    if (!ENTRY_ID.test(before)) throw new VaultPathError('before does not name a suggestion.')
    query.before = before
  }
  if (path !== null) query.path = pathOf(path)
  return query
}

/**
 * Why somebody turned a suggestion down, as the AI is told it; undefined when
 * they did not say.
 * @param {unknown} typed
 */
function reasonOf(typed) {
  if (typed === undefined || typed === null) return undefined
  const reason = typeof typed === 'string' ? typed.trim() : null
  // Nothing of it is cut off without a word.
  if (reason === null || [...reason].length > LONGEST_REASON) {
    throw new VaultPathError(`reason must be a text of at most ${LONGEST_REASON} characters.`)
  }
  // eslint-disable-next-line no-control-regex
  const said = reason.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
  return isBlank(said) ? undefined : said
}

/** Addresses this machine can be reached on, for the startup banner. */
function localAddresses() {
  /** @type {string[]} */
  const found = []
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) found.push(address.address)
    }
  }
  return found
}

/** @typedef {{ mayRead: (path: string) => boolean, maySee: (proposal: Proposal) => boolean, isRestricted: boolean }} Reader */

/**
 * @param {{ vault: string, token: string, distDir?: string }} options
 */
/**
 * Everything that belongs to one folder of notes: the store, the devices
 * listening to it, and the watcher that tells them what changed.
 *
 * One per account. It has to be: the change stream and the echo window were a
 * single set and a single map when the server held a single vault, and left
 * that way one account would be told about another account's notes — by path,
 * with a hash of their contents.
 *
 * @param {string} root
 * @param {(folder: FolderIdentity | null) => void} [onLook] told which folder
 *   the watch finds at `root`, each time it looks
 * @param {{ days?: number, megabytes?: number, device?: string, recordOutside?: boolean }} [kept]
 *   how its history is kept
 * @param {() => void} [onChange] told once a change to a file is on disk,
 *   whoever made it
 */
function createVault(root, onLook = () => {}, kept = {}, onChange = () => {}) {
  const store = new VaultStore(root)
  /** How many requests are being answered, and what waits for there to be none. */
  let serving = 0
  /** @type {Set<() => void>} */
  const waiting = new Set()

  /**
   * Do what a request asks for, ahead of what this server does by itself.
   * @template T
   * @param {() => Promise<T>} work
   */
  async function serve(work) {
    serving += 1
    try {
      return await work()
    } finally {
      serving -= 1
      if (serving === 0) for (const go of [...waiting]) go()
    }
  }

  /**
   * What the history does by itself asks here before each piece of it. It lets
   * requests go first, or the first look at a vault of 5,000 notes took twice
   * as long while they were being copied; but not for ever, since somebody may
   * always be asking. And as a request does it asks whether the drive answers:
   * see `ownFolder`.
   */
  async function answering() {
    if (serving > 0) {
      await new Promise((done) => {
        const go = () => {
          clearTimeout(timer)
          waiting.delete(go)
          done(undefined)
        }
        const timer = setTimeout(go, LET_GO_FIRST_MS)
        waiting.add(go)
      })
    }
    await ownFolder(store.root)
  }
  const options = { ...kept, store, onEntry: tellEntry, onSettled: tellProposal, answering }
  const history = createHistory(root, options)
  store.history = history

  /** @type {Set<import('node:http').ServerResponse>} */
  const listeners = new Set()
  /**
   * What each listener may read, and which suggestions they may see: it is told
   * of nothing else. One that is not in here hears of every file, and nothing of
   * the history.
   * @type {WeakMap<object, Reader>}
   */
  const readers = new WeakMap()
  /**
   * Every hash a path was given in the last few seconds, not only the latest.
   *
   * The store notes a change just before it lands, so a save that follows
   * close behind another — an autosave, or a rename and then a delete — is
   * noted while the watcher may still be reading the first. Keeping only the
   * latest, the watcher then found the first version on disk, took it for
   * nobody's, and announced it, stale, to every device.
   *
   * `seq` is when the change landed on disk, counted across every path, so
   * the watcher can tell which had landed before it began to read a file and
   * which may have since (`noteSeen`); null while it has not landed.
   * @type {Map<string, { hash: string, at: number, seq: number | null }[]>}
   */
  const recentWrites = new Map()
  /** The `seq` of the change that landed last. */
  let lastLanded = 0
  /**
   * When each path was last announced as gone, for the same few seconds.
   *
   * One deletion reaches the watcher as several events — `sed -i`'s scratch
   * file is reported three or four times, a folder deleted whole is reported
   * by its own watch and again by its parent's — and each one, handled after
   * the file was already gone, went out to every device as another remove.
   * Kept apart from `recentWrites` because a file that comes back is noted
   * there, and a remove noted among those would then excuse the next real
   * deletion as an echo. Anything written to the path since — by the API or
   * seen by the watcher — clears it, so a note deleted, restored and deleted
   * again is announced gone twice.
   * @type {Map<string, number>}
   */
  const recentRemoves = new Map()

  /**
   * When each big attachment was last announced, for `BIG_FILE_EVERY_MS`.
   * @type {Map<string, number>}
   */
  const bigFiles = new Map()

  /**
   * Tell of a change to a file, or of a rename. For somebody who may read only
   * one of its names a rename is a file that came, or one that went.
   * @param {{ type: 'upsert' | 'remove', path: string, hash?: string, origin?: string } | { type: 'rename', from: string, to: string, origin?: string }} event
   * @param {string} [hash] what the renamed file holds
   */
  function broadcast(event, hash) {
    const dataOf = (/** @type {object} */ one) => `data: ${JSON.stringify(one)}\n\n`
    const whole = dataOf(event)
    send((reader) => {
      if (!reader) return whole
      const { mayRead } = reader
      if (event.type !== 'rename') return mayRead(event.path) ? whole : null
      const { from, to, origin } = event
      if (!mayRead(to)) return mayRead(from) ? dataOf({ type: 'remove', path: from, origin }) : null
      return mayRead(from) ? whole : dataOf({ type: 'upsert', path: to, hash, origin })
    })
  }

  /**
   * Tell of a new entry in the history. A named event, as the heartbeat is:
   * an app from before it, which listens with `onmessage` only, never sees it.
   * @param {Entry | null | undefined} entry
   */
  function tellEntry(entry) {
    if (!entry) return
    const { id, action, path, from, actor } = entry
    const payload = `event: history\ndata: ${JSON.stringify({ id, action, path, from, actor })}\n\n`
    send((reader) => (reader?.mayRead(path) && (from === undefined || reader.mayRead(from)) ? payload : null))
  }

  /** What is told only once the history was asked, one after another. */
  let telling = Promise.resolve()

  /**
   * Tell of a suggestion that waits, or that somebody settled.
   * @param {Proposal | null | undefined} proposal
   */
  function tellProposal(proposal) {
    if (!proposal) return
    const { id, path, state } = proposal
    const payload = `event: proposal\ndata: ${JSON.stringify({ id, path, state })}\n\n`
    send((reader) => (reader?.maySee(proposal) && !reader.isRestricted ? payload : null))
    // For anybody else its note may have been moved to where it is hidden since.
    for (const listener of listeners) {
      const reader = readers.get(listener)
      if (!reader?.isRestricted || !reader.maySee(proposal)) continue
      telling = telling
        .then(() => store.readHistory((history) => history.proposals.isOpen(proposal, reader.mayRead)))
        .then((isOpen) => void (isOpen && write(listener, payload)), () => {})
    }
  }

  /**
   * @param {(reader: Reader | undefined) => string | null} payloadFor
   *   what a listener is told that may read this much, or null for nothing
   */
  function send(payloadFor) {
    for (const listener of listeners) {
      const payload = payloadFor(readers.get(listener))
      if (payload !== null) write(listener, payload)
    }
  }

  /**
   * @param {import('node:http').ServerResponse} listener
   * @param {string} payload
   */
  function write(listener, payload) {
    /*
     * A listener the server has ended itself — a stream dropped because the
     * credential behind it stopped holding — stays in this set until its
     * connection's `close` fires, which is a later tick. Writing to it in
     * between does not fail where a caller could see it: `write()` returns
     * false and raises an `error` event with nothing listening, and that
     * ends the process. One reader losing its stream at the wrong moment
     * must not take everyone else's sync down with it.
     */
    if (listener.writableEnded || listener.destroyed) {
      listeners.delete(listener)
      return
    }
    try {
      listener.write(payload)
    } catch {
      listeners.delete(listener)
    }
  }

  /** The outside changes on their way into the history, one after another. */
  let writingDown = Promise.resolve()
  /**
   * Big files that changed a moment ago, and the timers that write that down.
   * @type {Map<string, ReturnType<typeof setTimeout>>}
   */
  const unsettled = new Map()

  /**
   * Write down a change nobody made through this server. Behind the
   * announcements and not in their way: a `git checkout` is thousands.
   * @param {string} path
   * @param {number} size
   */
  function writeDown(path, size) {
    clearTimeout(unsettled.get(path))
    unsettled.delete(path)
    if (size > MAX_KEPT_BYTES) {
      const timer = setTimeout(() => writeDown(path, 0), BIG_FILE_STILL_MS)
      timer.unref?.()
      unsettled.set(path, timer)
      return
    }
    writingDown = writingDown.then(() => ownFolder(store.root)).then(() => store.noteOutside(path)).catch((error) => {
      // One raised on purpose: the vault's folder, or the path to this file, is
      // not what it was when the change was seen.
      if (deliberateStatus(error) === null) sayUnwritten(error)
    })
  }

  /** @param {any} error */
  function sayUnwritten(error) {
    process.stderr.write(`SpaceLink: could not write a change down (${error?.message ?? error}).\n`)
  }

  /** @type {Promise<void> | null} */
  let closing = null
  /**
   * Write down what the history still has only in memory, and let another
   * process look after this folder. Done once, for all who ask.
   */
  function closeHistory() {
    closing ??= (async () => {
      for (const timer of unsettled.values()) clearTimeout(timer)
      unsettled.clear()
      await writingDown
      await history.close().catch(sayUnwritten)
    })()
    return closing
  }

  /**
   * Remember what an API call just wrote, so the watcher's echo can be dropped.
   * @param {string} path
   * @param {string} hash
   */
  function noteOwnWrite(path, hash) {
    const now = Date.now()
    recentWrites.set(path, [...(recentWrites.get(path) ?? []), { hash, at: now, seq: null }])
    forgetExpired(now)
    if (hash !== '') recentRemoves.delete(path)
  }

  /**
   * That change is on disk now, or failed. Told nothing, the watcher took a
   * save noted but not in place yet for one the file it read had replaced,
   * forgot it, and announced it as nobody's when it did land.
   * @param {string} path
   * @param {string} hash
   */
  function noteLanded(path, hash) {
    lastLanded += 1
    for (const write of recentWrites.get(path) ?? []) {
      if (write.seq === null && write.hash === hash) write.seq = lastLanded
    }
    onChange()
  }

  /** @param {number} now */
  function forgetExpired(now) {
    for (const [key, writes] of recentWrites) {
      const current = writes.filter((write) => now - write.at <= ECHO_WINDOW_MS)
      if (current.length === 0) recentWrites.delete(key)
      else if (current.length !== writes.length) recentWrites.set(key, current)
    }
  }

  /**
   * The watcher found `hash` at `path` — or nothing, for `''` — and it was
   * nobody's echo. What had landed at the path before the watcher began to
   * read it (`mark`) is behind what the file holds now, so it is forgotten:
   * kept, an editor's undo back to the text an API save wrote a moment ago,
   * or a second delete of a note the API deleted and the host put back, was
   * taken for that save's echo and never announced. Saves not landed by then
   * may still be on their way, and stay.
   * @param {string} path
   * @param {string} hash
   * @param {number} mark `lastLanded` when the watcher began to read
   */
  function noteSeen(path, hash, mark) {
    const now = Date.now()
    const later = (recentWrites.get(path) ?? []).filter((write) => write.seq === null || write.seq > mark)
    const seen = hash === '' ? [] : [{ hash, at: now, seq: mark }]
    if (seen.length + later.length === 0) recentWrites.delete(path)
    else recentWrites.set(path, [...seen, ...later])
    forgetExpired(now)
    if (hash !== '') recentRemoves.delete(path)
  }

  /**
   * Whether `path` was announced as gone a moment ago; records that it is now.
   * @param {string} path
   */
  function alreadyAnnouncedGone(path) {
    const now = Date.now()
    for (const [key, at] of recentRemoves) if (now - at > ECHO_WINDOW_MS) recentRemoves.delete(key)
    if (recentRemoves.has(path)) return true
    recentRemoves.set(path, now)
    return false
  }

  // Every change the API makes is noted by the store itself, under the path a
  // listing uses and before the change lands on disk, so the watcher can never
  // see it first and announce it again as nobody's.
  store.beforeChange = noteOwnWrite
  store.afterChange = noteLanded

  /**
   * Whether what the watcher found at `path` is what an API call put there.
   *
   * An earlier save found again after a later one had landed is no echo: the
   * later one replaced it on disk, so somebody has put it back since — an
   * editor on the sharing PC still holding the older text, a backup restored.
   * Excused, every other device went on showing the later one.
   * @param {string} path
   * @param {string} hash
   * @param {number} mark `lastLanded` when the watcher began to read
   */
  function isOwnEcho(path, hash, mark) {
    const now = Date.now()
    const writes = (recentWrites.get(path) ?? []).filter((write) => now - write.at <= ECHO_WINDOW_MS)
    const index = writes.findLastIndex((write) => write.hash === hash)
    if (index === -1) return false
    if (writes.slice(index + 1).some((write) => write.seq !== null && write.seq <= mark)) return false
    // The file holds this write now, so everything noted before it has
    // already been replaced on disk. Forgotten, so that a later change which
    // happens to repeat one of them — an editor restoring the earlier text, a
    // note deleted outside the app after the API deleted and re-created it —
    // is announced rather than excused as an echo.
    recentWrites.set(path, writes.slice(index))
    return true
  }

  /**
   * Tell every listening device what one changed file now looks like.
   * Returns how long to wait before asking again, when it is too soon.
   * @param {string | Buffer | null | undefined} filename
   * @returns {Promise<number | void>}
   */
  async function announceChange(filename) {
    if (!filename) return
    const relativePath = String(filename).split(/[\\/]/).join('/')
    // Dot-files are not part of the vault, and the scratch file an atomic
    // write moves into place must never be announced as a note.
    const leaf = relativePath.split('/').pop() ?? ''
    if (leaf.startsWith('.') || leaf.startsWith(TEMP_PREFIX)) return
    // Whatever lands from here on may be a save the read below misses.
    const mark = lastLanded
    let entry
    try {
      entry = await store.resolveOnDisk(relativePath)
    } catch {
      return // hidden, inside a skipped directory, through a link, or otherwise not ours
    }
    const info = await stat(entry.absolute).catch(() => null)
    if (info && !info.isFile()) return // a folder appearing is not a note going away
    // Hashed as it is read, never held whole: a video copied into the vault
    // used to be read into memory on every report of it, and one over 2 GiB,
    // which `readFile` refuses, was announced to every device as gone.
    const big = info !== null && tooBigToRead(entry.relative, info)
    if (big) {
      const now = performance.now()
      for (const [path, at] of bigFiles) if (now - at >= BIG_FILE_EVERY_MS) bigFiles.delete(path)
      const last = bigFiles.get(entry.relative)
      if (last !== undefined) return last + BIG_FILE_EVERY_MS - now
    }
    let gone = !info
    let hash = big ? attachmentHash(info) : info
      ? await hashFileOnDisk(entry.absolute).catch((error) => {
          // Deleted or renamed since the `stat`, by the API as often as not.
          gone = error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
          return null
        })
      : null
    if (hash === null && info && !gone && !/\.md$/i.test(entry.relative)) {
      // An attachment that is there but cannot be read just now — locked by
      // the program still copying it in, or not ours to read — is listed all
      // the same, by size and mtime. So it is announced, not taken for gone.
      hash = attachmentHash(info)
    }
    if (hash === null) {
      if (isOwnEcho(entry.relative, '', mark)) return
      if (alreadyAnnouncedGone(entry.relative)) return
      // The file is gone, and with it what was last written there: a file
      // that comes back with the same bytes is news, not an echo of that write.
      noteSeen(entry.relative, '', mark)
      onChange()
      broadcast({ type: 'remove', path: entry.relative })
      writeDown(entry.relative, 0)
      return
    }
    if (isOwnEcho(entry.relative, hash, mark)) return
    if (big) bigFiles.set(entry.relative, performance.now())
    noteSeen(entry.relative, hash, mark)
    onChange()
    broadcast({ type: 'upsert', path: entry.relative, hash })
    writeDown(entry.relative, info?.size ?? 0)
  }

  /**
   * End every change stream of this folder: each device reconnects and
   * catches up from a listing, which holds whatever the watch did not see.
   * Left open, the streams stayed quiet about it until each device happened
   * to reconnect.
   */
  function endListeners() {
    for (const stream of listeners) {
      listeners.delete(stream)
      endStream(stream)
    }
  }

  /** Ends the watch, once there is one (`startWatching`). */
  let stopWatching = () => {}

  /**
   * Let go of a context another one has taken the place of: its watch ends,
   * and its devices reconnect and are given the other.
   */
  function abandon() {
    stopWatching()
    endListeners()
    void closeHistory()
  }

  /**
   * Watch the folder so edits made outside the app reach every device.
   *
   * On macOS and Windows the operating system offers a recursive watch and
   * `fs.watch` uses it. Linux offers none, and Node emulates one in
   * JavaScript — an emulation that, once a file has been replaced by an
   * atomic save (which is every save this server makes), reports nothing
   * more about that file: its later deletion and return go unseen, and the
   * other devices are never told the note is gone, or back. So on Linux every
   * folder is watched on its own. inotify on a folder reports each entry that
   * appears, changes or goes, and a folder that appears is watched as it comes.
   *
   * Either way what comes back is one emitter with `change` (the event type
   * and a path relative to the vault) and `error` events, and a `close()`.
   * Its `error` listener matters: a folder deleted while it is being scanned
   * is reported by *emitting* ENOENT, and an emitter with no listener rethrows
   * what it is given — deleting a folder inside your vault at the wrong moment
   * used to take the server with it. A test puts an error through the emitter
   * to prove the listener is there; nothing else needs the return value.
   *
   * The watch is on the folder, not on its path. A vault folder replaced while
   * the server runs — a drive unplugged and plugged back in, a restore from a
   * copy — left the watch on the old folder, or on nothing: reads found the new
   * folder at once, and the change feed stayed silent until a restart. So the
   * watch is taken again whenever the folder at the vault's path is no longer
   * the one being watched: when the watch itself reports its folder gone, and
   * otherwise at the next look, one `stat` every few seconds, which also
   * catches a drive mounted over an empty mount point without a word. A watch
   * that fails for any other reason is taken again the same way.
   *
   * Whatever changed while there was no watch was seen by nobody, so once it
   * is back every device is made to catch up (`endListeners`).
   *
   * @param {AbortSignal} [signal]
   * @param {'folders' | 'recursive'} [mode]
   * @param {boolean} [there] false when the folder was just found missing: it
   *   is then waited for from the start
   */
  function startWatching(signal, mode = process.platform === 'linux' ? 'folders' : 'recursive', there = true) {
    if (signal?.aborted) return null
    // The `close` it is handed back by is part of what this is, not something
    // bolted on afterwards — and a no-op until the real one is set below, so
    // the `error` handler cannot call a method that is not there yet.
    const watcher = Object.assign(new EventEmitter(), { close: () => {} })
    let stop = () => {}

    watcher.on('error', (error) => {
      // A folder that went away mid-scan. There is nothing to do about it and
      // nothing is lost: the watch on the rest of the vault carries on.
      if (error?.code === 'ENOENT') return
      rearm(error)
    })

    // One at a time, in order: two events for the same file processed
    // together would race over `isOwnEcho`.
    let queue = Promise.resolve()
    // Paths whose turn has not come yet. A second report of one adds nothing:
    // the one waiting reads the file when its turn comes, and so sees this
    // change too. Without it, a big file copied in reported every chunk, each
    // report hashed the whole file again, and a note edited meanwhile waited
    // behind all of them — seconds, past the echo window.
    /** @type {Set<string>} */
    const waiting = new Set()
    // Paths looked at too soon, and the timer that looks again.
    /** @type {Map<string, ReturnType<typeof setTimeout>>} */
    const later = new Map()
    // Reports seen in this turn of the event loop, and whether a flood of them
    // has been reported yet (`MISSED_REPORTS_AT`).
    let atOnce = 0
    let saidMissed = false
    /** @type {ReturnType<typeof setTimeout> | null} */
    let nameless = null
    // When a report without a name last ended the streams.
    let namelessAt = -Infinity
    watcher.on('change', (_eventType, filename) => {
      // What this server keeps for itself. Nothing in there is announced, and
      // the first copy of a big vault's notes looked like a flood of changes.
      if (OWN_FOLDER.test(String(filename ?? ''))) return
      if (!filename) {
        // Windows drops every report waiting when its buffer runs over, and
        // libuv says so with a change to nothing. It was passed over, and what
        // had been dropped was never announced. They come several at once
        // during a flood, so the devices are told at most once a second.
        if (nameless !== null) return
        const wait = Math.max(0, namelessAt + NAMELESS_EVERY_MS - performance.now())
        nameless = setTimeout(() => {
          nameless = null
          namelessAt = performance.now()
          missedSome()
        }, wait)
        nameless.unref?.()
        return
      }
      atOnce += 1
      if (atOnce === 1) setImmediate(() => (atOnce = 0))
      if (atOnce === MISSED_REPORTS_AT) missedSome()
      const key = String(filename)
      if (waiting.has(key)) return
      waiting.add(key)
      queue = queue.then(() => {
        waiting.delete(key)
        return announceChange(filename)
      }).then((wait) => {
        if (wait === undefined || later.has(key) || closed) return
        const timer = setTimeout(() => {
          later.delete(key)
          watcher.emit('change', 'change', key)
        }, wait)
        timer.unref?.()
        later.set(key, timer)
      }).catch((error) => {
        process.stderr.write(`SpaceLink: could not announce a change (${error?.message ?? error}).\n`)
      })
    })

    /** Some changes may never have been reported: thousands at once. */
    function missedSome() {
      if (!saidMissed) {
        saidMissed = true
        process.stderr.write(`SpaceLink: may have missed some changes under ${root} (too many at once); devices were told to catch up.\n`)
      }
      endListeners()
      lookAgainSoon()
    }

    /** @type {ReturnType<typeof setTimeout> | null} */
    let settling = null
    /** Finds the folders not watched, or watched no longer; set with the watch (`attach`). */
    let lookAgain = async () => false

    /**
     * A folder made, or replaced by another, while reports were being dropped
     * was not heard of, so nothing in it was announced from then on, until the
     * server was restarted. The folders are walked again once the flood is
     * over; a flood during the walk brings another one. The devices reconnected
     * long before that, so where it found something they catch up once more.
     */
    function lookAgainSoon() {
      if (settling !== null || closed) return
      settling = setTimeout(async () => {
        settling = null
        const taken = watching
        const found = await lookAgain()
        if (closed || watching !== taken) return
        if (found) endListeners()
        void history.catchUp()
      }, LOOK_AGAIN_MS)
      settling.unref?.()
    }

    /** @type {ReturnType<typeof setTimeout> | null} */
    let retry = null
    /**
     * The folder the watch was taken on, as the disk names it, while there is
     * one: what the vault's path must still lead to for the watch to be worth
     * anything.
     * @type {FolderIdentity | null}
     */
    let watching = null
    /**
     * The folder the watch was last on, kept while there is none.
     * @type {FolderIdentity | null}
     */
    let watchedLast = null
    /** Whether that is another one than the history was last told of. */
    let replaced = false
    /** When that watch was taken, by a clock that only goes forward. */
    let takenAt = 0
    /** Whether there was a time without a watch that no device has caught up on. */
    let behind = false
    /** Whether there has been a watch at all. */
    let watched = false
    /** Tries since the folder was last there, and since a watch last held. */
    let missing = 0
    let failing = 0
    let saidFailing = false
    /**
     * Folders below the vault's own already reported as impossible to watch.
     * @type {Set<string>}
     */
    const refused = new Set()
    let closed = false
    // Nothing should be kept alive by the look: a server with nothing else to
    // do must still be able to exit.
    const looking = setInterval(() => void checkFolder(), WATCH_RETRY_MS)
    looking.unref?.()
    watcher.close = () => {
      closed = true
      clearInterval(looking)
      if (retry) clearTimeout(retry)
      if (settling) clearTimeout(settling)
      if (nameless) clearTimeout(nameless)
      for (const timer of later.values()) clearTimeout(timer)
      later.clear()
      retry = null
      settling = null
      watching = null
      stop()
    }

    /**
     * Say why there is no watch, once until one has held for a while: a limit
     * or a permission stays as it is for hours, and each try would say it again.
     * @param {string} what
     * @param {any} error
     */
    const sayFailing = (what, error) => {
      if (saidFailing) return
      saidFailing = true
      process.stderr.write(`SpaceLink: ${what} (${error?.message ?? error}); trying again until it can be watched.\n`)
    }

    /**
     * Take the watch later: after a moment at first, then half as often each time.
     * @param {number} tries
     * @param {number} longest
     */
    const attachLater = (tries, longest) => {
      retry = setTimeout(attachOnceThere, Math.min(WATCH_FIRST_RETRY_MS * 2 ** tries, longest))
      // Nothing should be kept alive by the wait: a server with nothing else
      // to do must still be able to exit.
      retry.unref?.()
    }

    /** The folder is not there: say so, once, and look again later. */
    const waitForFolder = () => {
      if (missing === 0) {
        process.stderr.write(
          watched
            ? `SpaceLink: ${store.root} has gone; watching for it to come back.\n`
            : `SpaceLink: ${store.root} is not there yet; watching for it.\n`,
        )
      }
      attachLater(missing++, WATCH_RETRY_MS)
    }

    /**
     * Take the watch, once the folder is there. Taking it blocks, and a drive
     * that is away can need seconds to say so, during which no other account
     * was served, every few seconds. So it is asked for here first.
     */
    const attachOnceThere = async () => {
      const { error } = await lookAt(store.root)
      if (closed) return
      if (error?.code === 'ENOENT') waitForFolder()
      else attach()
    }

    /**
     * Take the watch, or arrange to take it later.
     *
     * What happened while there was no watch is not announced: nothing was
     * there to see it. So the devices are made to catch up, and only once
     * every folder is watched again: one that listed the vault before that
     * could still miss a change made in a folder not reached yet. While the
     * folder is missing their streams are left alone, since there would be
     * nothing to list.
     */
    const attach = () => {
      const starting = !behind
      retry = null
      behind = true
      try {
        // Which folder this is, taken before the watch: one swapped in between
        // is then told apart at the next look, and the watch taken again.
        const folder = statSync(store.root, { bigint: true })
        if (!folder.isDirectory()) throw new Error(`${store.root} is not a folder`)
        const identity = folderIdentity(folder)
        onLook(identity)
        const taken = mode === 'recursive' ? watchRecursively(store.root, watcher) : watchEachFolder(store.root, watcher, refused)
        stop = taken.stop
        lookAgain = taken.lookAgain
        watching = identity
        takenAt = performance.now()
        missing = 0
        watched = true
        // What the history knows of another folder says nothing about this one:
        // compared with an empty mount point, every note had been deleted.
        if (watchedLast !== null && !sameIdentity(watchedLast, identity)) replaced = true
        watchedLast = identity
        if (starting) behind = false
        void taken.walked.then(() => {
          if (watching !== identity) return // lost again: the next one tells them
          void history.catchUp({ replaced })
          replaced = false
          if (starting) return
          behind = false
          endListeners()
        })
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          sayFailing('could not watch the vault', error)
          attachLater(failing++, WATCH_FAILING_RETRY_MS)
          return
        }
        waitForFolder()
      }
    }

    /**
     * Let go of a watch that failed, or that is on a folder no longer the
     * vault's, and take it again in a moment.
     * @param {any} [error] why it failed, if it did
     */
    const rearm = (error) => {
      if (closed || !watching) return
      stop()
      stop = () => {}
      if (performance.now() - takenAt >= WATCH_FAILING_RETRY_MS) {
        failing = 0
        saidFailing = false
      }
      if (error) sayFailing('stopped watching the vault', error)
      watching = null
      behind = true
      attachLater(failing++, WATCH_FAILING_RETRY_MS)
    }

    /** Whether a look at the vault's folder has not come back yet. */
    let asking = false
    /**
     * Whether the vault's path still leads to the folder being watched.
     *
     * Not asked again while the last look has not come back. A drive that
     * never answers was looked at every five seconds, each look kept one of
     * Node's four file threads, and after twenty no account was served.
     */
    const checkFolder = async () => {
      const taken = watching
      if (!taken || asking) return // not watching: waiting to take it again
      asking = true
      const now = await folderIdentityOf(store.root)
      asking = false
      if (watching !== taken) return // taken again meanwhile
      onLook(now)
      if (now && sameIdentity(now, taken)) return
      rearm()
    }

    // The per-folder watch saying its own folder went: deleted, moved away, or
    // its drive unmounted.
    watcher.on('gone', () => rearm())

    if (there) attach()
    else {
      behind = true
      attachLater(0, WATCH_RETRY_MS)
    }

    signal?.addEventListener(
      'abort',
      () => {
        watcher.close()
        void closeHistory()
      },
      { once: true },
    )
    stopWatching = () => watcher.close()
    return watcher
  }

  return { root, store, history, serve, listeners, readers, broadcast, tellEntry, tellProposal, noteOwnWrite, isOwnEcho, announceChange, startWatching, abandon, closeHistory }
}

/**
 * @typedef {object} ServerOptions
 * @property {string} vault
 * @property {string} token
 * @property {string} [distDir]
 * @property {string | null} [accountsFile]
 * @property {string | null} [keysFile] where the keys and the rules of the AI apps live
 * @property {boolean} [secondNames] whether the disk knows a file by other names
 *   than its own, as Windows does
 * @property {string | null} [device] which PC this is, in the names of the
 *   history files it writes; left out, a new name for each server
 * @property {{ days?: number, megabytes?: number }} [history] how long old
 *   versions are kept, and how much room they may take
 * @property {boolean} [recordOutside] whether changes made without a server are
 *   written down too
 * @property {string | null} [meaningDir] where the language model for search by
 *   meaning lives, or will; null leaves that off, and nobody can turn it on
 * @property {string | null} [modelsFile] where the connected AI models and their
 *   keys live, or will; null leaves them off, and nobody can connect one
 */

/**
 * Who a credential belongs to, and which notes are theirs.
 * @typedef {object} Caller
 * @property {'token' | 'account' | 'key'} kind
 * @property {import('./accounts.mjs').Account} [account]
 * @property {Actor} actor who it is that asks: the credential's, or the AI app that came in with it
 * @property {import('./access.mjs').Rule[] | null} rules
 *   the least of what the credential and the app may do; null is everything
 * @property {string} rulesKey the same for the same rules
 * @property {ReturnType<typeof createVault>} context
 * @property {boolean} remembered only memory says that the account's path leads there
 */

/** @param {ServerOptions} options */
export function createSyncServer({ vault, token, distDir = DIST, accountsFile = null, keysFile = null, secondNames = process.platform === 'win32', device = null, history = {}, recordOutside = true, meaningDir = null, modelsFile = null }) {
  const kept = { ...history, device: device ?? randomBytes(4).toString('hex'), recordOutside }
  const meaning = createMeaning({ dir: meaningDir, refuseChange: refuseWhileStopping })
  const models = createModels({ file: modelsFile || null, refuseChange: refuseWhileStopping, rulesMade: () => keys.said(), readers: comingInto })
  const features = modelsFile ? [...FEATURES, 'models'] : FEATURES

  // The folder named on the command line. It is what the static token serves —
  // the macOS app, and every device paired before accounts existed — and it is
  // what an account gets when none was chosen for it.
  const primary = openVault(vault)
  /** Set by `beginStopping`: changes to the vault are refused from then on. */
  let stopping = false

  /**
   * The answers that are not wholly sent yet, the open change streams among them.
   * @type {Set<import('node:http').ServerResponse>}
   */
  const answering = new Set()
  /** Called after each answer; set by `stopServing`. */
  let answered = () => {}

  /**
   * One context per *folder*, not per account, keyed by its resolved path.
   *
   * Two accounts can name the same folder — the guide's own "several people,
   * several vaults" section describes exactly that — and giving each its own
   * would put two watchers and two echo windows over one folder. The folder on
   * the command line is simply the first entry.
   */
  const byFolder = new Map([[resolve(vault), primary]])
  /**
   * Every open context, and the folder it was last found on, or null while
   * that is not known. A new account's folder is compared with these, not with
   * the disk: somebody else's drive that does not answer held up everybody
   * who came after. The watch keeps them up to date (`checkFolder`).
   * @type {Map<ReturnType<typeof createVault>, FolderIdentity | null>}
   */
  const foundOn = new Map([[primary, null]])
  /**
   * Contexts not told apart from every other one yet (`settle`): their own
   * folder was not there, or has changed, or one that seems to be the same did
   * not answer. True for the last of these: a request does not wait for that.
   *
   * Two contexts on one folder announce each other's saves as edits made
   * outside the app. So of any two found on the same folder, at least one is
   * in here.
   * @type {Map<ReturnType<typeof createVault>, boolean>}
   */
  const unresolved = new Map([[primary, false]])
  /**
   * Held so a vault opened after the server started is watched too.
   * @type {AbortSignal | null}
   */
  let watchSignal = null

  /** Password guessing is slowed per address; the token has never needed it. */
  // The email key uses the default budget; the address key a wider one, since
  // a tunnel puts a whole household behind a single address.
  const attempts = createAttemptLimiter({ freeAttempts: 5 })
  const byAddress = createAttemptLimiter({ freeAttempts: 25 })

  /**
   * The accounts file, re-read only when it has changed on disk.
   *
   * This is consulted on every authenticated request, and parsing a file that
   * many times would be a poor way to spend a save. Keyed on mtime rather than
   * a timer so an account added from the terminal is live at once. And on which
   * file it is and how big: on a disk that counts in whole seconds, rules given
   * to an account in the second somebody signed in were never read.
   */
  /** @type {{ of: string, store: import('./accounts.mjs').AccountsFile | null }} */
  let cachedAccounts = { of: '', store: null }
  async function accountsStore() {
    if (!accountsFile) return { accounts: [], sessions: [] }
    const info = await stat(accountsFile).catch((error) => {
      /*
       * Only "there is no such file" is an empty store. That is a server whose
       * accounts have not been made yet, and it is the ordinary first run.
       *
       * Anything else is a file that is there and could not be looked at — a
       * mistyped `--accounts`, a folder in the path that turned into a file, a
       * symlink pointing at itself — and answering that with an empty store is
       * answering a question nobody asked. Measured: every signed-in device got
       * 401 and was told its sign-in had ended, the owner's own password was
       * refused as not matching an account, and every open change stream was
       * closed — while `--list-accounts` on the very same path said exactly
       * what was wrong. `loadAccounts` one line down already refuses to call an
       * unreadable file empty; this is the same rule one step earlier.
       */
      if (error?.code === 'ENOENT') return null
      throw new Error(`${accountsFile} could not be read (${error?.code ?? error?.message ?? error}).`)
    })
    if (!info) return { accounts: [], sessions: [] }
    const of = `${info.mtimeMs} ${info.size} ${info.ino}`
    if (cachedAccounts.store && cachedAccounts.of === of) return cachedAccounts.store
    const loaded = await loadAccounts(accountsFile)
    cachedAccounts = { of, store: loaded }
    return loaded
  }
  /** After a write of our own, so the next request does not read a stale file. */
  const forgetAccounts = () => {
    cachedAccounts = { of: '', store: null }
  }

  const keys = createKeys(keysFile || null)

  /**
   * A context on `path`, whose watch says which folder it finds there.
   * @param {string} path
   */
  function openVault(path) {
    /** @type {ReturnType<typeof createVault>} */
    const context = createVault(path, (folder) => {
      remember(context, folder)
      if (folder) void settle(context)
    }, kept, () => meaning.changed(context))
    return context
  }

  /**
   * Take down which folder a context was found on. Another one than before has
   * to be compared with the others again.
   * @param {ReturnType<typeof createVault>} context
   * @param {FolderIdentity | null} folder
   * @returns {boolean} whether it is another one
   */
  function remember(context, folder) {
    const before = foundOn.get(context)
    if (before === undefined) return false // given up meanwhile
    if (folder === before || (folder && before && sameIdentity(folder, before))) return false
    foundOn.set(context, folder)
    unresolved.set(context, false)
    return true
  }

  /**
   * The vault an account owns, opened and watched the first time it is asked for.
   *
   * Looking at a folder takes a moment, and other requests go on meanwhile. So
   * what was found is only acted on when nobody has entered the same path
   * since, and between the last look and the entry nothing is waited for:
   * two devices arriving together by two spellings of one folder would each
   * find it not open yet, and open it twice.
   * @param {{ vault: string }} account or a key
   * @returns {Promise<{ context: ReturnType<typeof createVault>, remembered: boolean }>}
   *   `remembered`: only memory says that the account's path leads there
   */
  async function vaultFor(account) {
    const root = resolve(account.vault)
    if (models.lieIn(root)) throw new VaultUnreachableError(HOLDS_KEYS)
    for (;;) {
      const existing = byFolder.get(root)
      // Whether that is the folder the server was started on or one another
      // account is already using: a folder is watched once and its changes are
      // announced once, to everyone reading it.
      const leads = existing ? await stillLeadsTo(root, existing) : 'no'
      if (existing && leads !== 'no') {
        await settled(existing)
        // Asked for again: it may have become one with another just now.
        return { context: byFolder.get(root) ?? existing, remembered: leads === 'remembered' }
      }
      // A spelling not seen before that leads to a folder already open (through
      // a link, in another letter case) shares that folder's context and is
      // known by it from now on.
      const folder = await ownFolder(root, true)
      const alike = folder ? openOn(folder) : []
      const { same, known } = folder && alike.length > 0 ? await confirm(alike, folder) : { same: null, known: true }
      // From here on nothing is waited for.
      if (byFolder.get(root) !== existing || (same && !foundOn.has(same))) continue
      if (same) {
        byFolder.set(root, same)
        return { context: same, remembered: false }
      }
      // Each of them turned out to be elsewhere by now: look once more.
      if (known && alike.length > 0) continue
      const context = openVault(account.vault)
      byFolder.set(root, context)
      foundOn.set(context, folder)
      if (!folder || !known) unresolved.set(context, !known)
      if (watchSignal && !watchSignal.aborted) context.startWatching(watchSignal, undefined, folder !== null)
      return { context, remembered: false }
    }
  }

  /**
   * Whether `root` still leads to the folder of the context it is known by.
   *
   * Only for a spelling that is not the context's own is there anything to
   * look at. Two paths that led to one folder can part: a link replaced by a
   * folder of the account's own. Known by the old context for ever, that
   * account went on reading and writing the other one's notes until a restart.
   *
   * The disk is asked, not what is remembered, or a save could follow the
   * other one's link to wherever it was pointed just now. When it does not
   * answer, nothing says that the two have parted, and they stay together,
   * unless `root` itself leads to another folder than the one they shared.
   * That is said, because nothing may be written on the strength of it.
   * @param {string} root
   * @param {ReturnType<typeof createVault>} context
   * @returns {Promise<'yes' | 'no' | 'remembered'>}
   */
  async function stillLeadsTo(root, context) {
    if (root === context.store.root) return 'yes'
    const here = await ownFolder(root, true)
    if (!here) return 'no'
    const answer = await inTime(folderIdentityOf(context.store.root))
    const there = answer === undefined ? foundOn.get(context) : answer
    if (there == null || !sameIdentity(here, there)) return 'no'
    return answer === undefined ? 'remembered' : 'yes'
  }

  /**
   * The open contexts last found on this folder.
   *
   * By their own path only: another spelling may no longer lead where it did.
   * A system that numbers its folders 0 tells none of them apart.
   * @param {FolderIdentity} folder
   * @param {ReturnType<typeof createVault>} [except]
   */
  function openOn(folder, except) {
    if (!folder.dev && !folder.ino) return []
    return [...foundOn].filter(([context, on]) => context !== except && on && sameIdentity(on, folder)).map(([context]) => context)
  }

  /**
   * Ask the disk which of these contexts really is on `folder`, since what is
   * remembered may be seconds old.
   * @param {ReturnType<typeof createVault>[]} contexts
   * @param {FolderIdentity} folder
   * @returns {Promise<{ same: ReturnType<typeof createVault> | null, known: boolean }>}
   *   `same` may have been given up by the time the caller goes on; `known` is
   *   false when one of them did not answer
   */
  async function confirm(contexts, folder) {
    const found = await Promise.all(contexts.map((context) => inTime(folderIdentityOf(context.store.root))))
    let same = null
    for (const [index, context] of contexts.entries()) {
      const on = found[index]
      if (on === undefined) continue
      if (remember(context, on) && on) void settle(context)
      if (on && sameIdentity(on, folder)) same ??= context
    }
    return { same, known: !found.includes(undefined) }
  }

  /**
   * Make one of two contexts that turn out to be on the same folder.
   *
   * Two spellings of one folder that were both first asked for while it was
   * missing — a drive not mounted yet — each got a context of their own. Once
   * the folder is there, the two become one. Never at the cost of the primary
   * one, which the access token is given without a look at the map.
   * @param {ReturnType<typeof createVault>} context
   */
  async function settle(context) {
    while (unresolved.has(context)) {
      const folder = await folderIdentityOf(context.store.root)
      remember(context, folder)
      if (!folder || !unresolved.has(context)) return
      const alike = openOn(folder, context)
      if (alike.length === 0) {
        unresolved.delete(context)
        return
      }
      const { same, known } = await confirm(alike, folder)
      if (!unresolved.has(context)) return
      // Given up meanwhile, for this one or for a third: look again.
      if (same && !foundOn.has(same)) continue
      if (same) {
        const [kept, left] = context === primary ? [context, same] : [same, context]
        for (const [root, open] of byFolder) if (open === left) byFolder.set(root, kept)
        foundOn.delete(left)
        unresolved.delete(left)
        left.abandon()
        meaning.forget(left)
      } else if (!known) {
        unresolved.set(context, true)
        return
      }
    }
  }

  /**
   * `settle`, as far as a request waits for it. When another drive did not
   * answer last time, it goes on without the request, whose own folder is fine.
   * @param {ReturnType<typeof createVault>} context
   */
  async function settled(context) {
    if (unresolved.has(context)) await ownFolder(context.store.root)
    const done = settle(context)
    if (!unresolved.get(context)) await done
  }

  /**
   * Who is asking, and which notes are theirs.
   *
   * Three credentials are accepted at the same door. The static token is the one
   * the server has always taken, and the macOS app still passes it on the
   * command line; a session token belongs to an account and is what a device
   * gets by signing in; a key belongs to one person or one AI. None can be
   * mistaken for another: the static token is compared in constant time, and
   * the others are looked up by the hash of themselves, a key by what it begins
   * with only among the keys.
   *
   * An AI app comes in with one of these and says who it is. It is held to its
   * own rules as well as to those of the credential.
   *
   * @param {unknown} presented
   * @param {import('node:http').IncomingMessage} request
   * @returns {Promise<Caller | null>}
   */
  async function identify(presented, request) {
    const found = await whose(presented)
    if (!found) return null
    const { rules: own, ...credential } = found
    const actor = actorOf(request, credential.actor)
    const app = actor.via === 'app' ? await keys.appRules(actor.id) : null
    const rules = lowerOf([{ rules: own, kind: credential.actor.kind }, { rules: app, kind: 'ai' }])
    // Only now: a folder is not looked at for an app whose rules are not known.
    return { ...credential, ...(await credential.open()), actor, rules, rulesKey: JSON.stringify(rules) }
  }

  /**
   * Whom a credential belongs to, and how their notes are opened.
   * @param {unknown} presented
   * @returns {Promise<{
   *   kind: Caller['kind'], account?: Caller['account'], actor: Actor, rules: import('./access.mjs').Rules,
   *   open: () => ReturnType<typeof vaultFor>,
   * } | null>}
   */
  async function whose(presented) {
    // No credential is never a credential. `tokensMatch` compares two strings,
    // and two empty strings are equal — so a server built with an empty token
    // served every note to a caller who sent no `Authorization` header at all.
    // The command line refuses `--token ""` now, which is how that used to
    // happen; this is the door itself refusing to be opened by nothing.
    if (typeof presented !== 'string' || presented === '') return null
    if (tokensMatch(presented, token)) {
      const open = async () => (await settled(primary), { context: primary, remembered: false })
      return { kind: 'token', actor: { kind: 'person', id: 'owner', name: 'Owner', via: 'token' }, rules: null, open }
    }
    if (isKey(presented)) {
      const key = await keys.find(presented)
      if (!key) return null
      const { id, name, access: rules, vault: folder } = key
      const kind = key.kind === 'person' ? 'person' : 'ai'
      return { kind: 'key', actor: { kind, id, name, via: 'key' }, rules, open: () => vaultFor({ vault: folder }) }
    }
    const signedIn = signedInWith(await accountsStore(), presented)
    if (!signedIn) return null
    const { account, session } = signedIn
    /** @type {Actor} */
    const actor = { kind: 'person', id: account.id, name: account.email, via: 'account' }
    const device = shortText(session.device, 80)
    if (device) actor.device = device
    return { kind: 'account', account, actor, rules: rulesOf('person', account.access), open: () => vaultFor(account) }
  }

  /** The look at somebody's folder that `lookInTurn` has out. @type {{ folder: string, found: Promise<FolderIdentity | null> } | null} */
  let theirLook = null

  /**
   * The folder somebody else's path leads to. One look at a time for the whole
   * server: a drive that does not answer keeps the thread that asks it, and with a
   * look for each folder on it nobody could read or save anything.
   * @param {string} folder
   */
  async function lookInTurn(folder) {
    while (theirLook && theirLook.folder !== folder) await theirLook.found
    theirLook ??= { folder, found: folderIdentityOf(folder).finally(() => (theirLook = null)) }
    return theirLook.found
  }

  /**
   * The rules of everybody who comes into this vault: the people and AIs whose
   * folder it is, and the AI apps, which come into each. Those nobody made rules
   * for are left out. One whose folder has not answered in time is taken along,
   * since nobody can tell that it is another one.
   * @param {ReturnType<typeof createVault>} context
   * @returns {Promise<{ kind: 'person' | 'ai', rules: import('./access.mjs').Rules }[]>}
   */
  async function comingInto(context) {
    const { accounts } = await accountsStore()
    /** @type {{ kind: 'person' | 'ai', rules: import('./access.mjs').Rules, vault?: string }[]} */
    const all = accounts.map(({ vault: folder, access }) => ({ kind: 'person', rules: rulesOf('person', access), vault: folder }))
    for (const { kind, access: rules, vault: folder } of await keys.list()) all.push({ kind: kind === 'person' ? kind : 'ai', rules, vault: folder })
    const root = resolve(context.store.root)
    const theirs = all.filter(({ rules }) => rules !== null)
    const others = new Set(theirs.map(({ vault: folder }) => (folder === undefined ? root : resolve(folder))))
    others.delete(root)
    /** @type {Set<string>} */
    const elsewhere = new Set()
    let isOver = false
    const look = async () => {
      const own = others.size === 0 ? null : await folderIdentityOf(root)
      for (const folder of others) {
        const here = await lookInTurn(folder)
        if (isOver) return
        if (!here || !own || !sameIdentity(here, own)) elsewhere.add(folder)
      }
    }
    await inTime(look())
    isOver = true
    return theirs.filter(({ vault: folder }) => folder === undefined || !elsewhere.has(resolve(folder)))
  }

  /**
   * Every request, and no exception gets past here: the listener drops this
   * promise, so one that rejected would end the process — one badly spelled
   * address, from anyone on the network, no token needed.
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handle(request, response) {
    answering.add(response)
    response.once('close', () => {
      answering.delete(response)
      answered()
    })
    if (stopping) response.setHeader('connection', 'close')
    try {
      await route(request, response)
    } catch (error) {
      // Without what is asked: the change stream has its token there, and a log is read by others.
      const address = String(request.url).split('?')[0]
      process.stderr.write(`SpaceLink: ${request.method} ${address} failed (${error?.message ?? error}).\n`)
      if (response.headersSent) response.destroy()
      else sendJson(response, 500, { error: 'Something went wrong.' })
    }
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function route(request, response) {
    // `request.url` is a path, and a path is all it is — but `new URL(path,
    // base)` reads a leading `//` as the start of an authority. `GET //` threw
    // "Invalid URL" from here, and `GET //api/health` quietly became the host
    // `api` with the path `/health`, missing the API entirely. Prefixing the
    // origin keeps the whole path, whatever it begins with.
    const path = request.url?.startsWith('/') ? request.url : '/'
    const url = new URL(`http://localhost${path}`)
    const origin = request.headers.origin

    // The API is protected by a bearer token, never by a cookie, so a page on
    // another origin cannot make authenticated calls just by being open.
    if (typeof origin === 'string') {
      response.setHeader('access-control-allow-origin', origin)
      response.setHeader('vary', 'Origin')
      response.setHeader('access-control-allow-headers', ALLOW_HEADERS)
      response.setHeader('access-control-allow-methods', 'GET, PUT, POST, DELETE, OPTIONS')
      response.setHeader('access-control-expose-headers', 'etag, x-spacelink-mtime, retry-after')
      response.setHeader('access-control-max-age', '600')
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204)
      response.end()
      return
    }

    if (!url.pathname.startsWith('/api/')) {
      await serveStatic(url.pathname, response, distDir)
      return
    }

    // Unauthenticated: just enough for a device to tell a SpaceLink server from
    // anything else at that address. It reveals nothing about the vault.
    if (url.pathname === '/api/health') {
      sendJson(response, 200, { ok: true, service: 'spacelink' })
      return
    }

    // EventSource cannot send an Authorization header, so the change stream —
    // and only the change stream — also accepts the token as a query parameter.
    // Keeping it off every other endpoint limits how often it can end up in a
    // proxy log.
    // Signing in happens before the door, because it is how you get a key.
    try {
      if (await handleAuth(request, response, url)) return
    } catch (error) {
      process.stderr.write(`SpaceLink: ${request.method} ${url.pathname} failed (${error?.message ?? error}).\n`)
      sendJson(response, 500, { error: 'Something went wrong.' })
      return
    }

    // Trimmed here as `bearerToken` trims the header it reads, so a credential
    // is the same credential whichever door it arrives at. It was not: a token
    // pasted with the newline a terminal copy brings was accepted everywhere —
    // Node strips the padding off a header value on the way in — and refused
    // here, where a query parameter arrives exactly as it was written. The
    // vault opened, listed, saved, and never received a single change from
    // another device, with nothing anywhere saying why.
    const presented =
      url.pathname === '/api/events' && url.searchParams.has('token')
        ? String(url.searchParams.get('token')).trim()
        : bearerToken(request)

    /** @type {Caller | null} */
    let caller
    try {
      caller = await identify(presented, request)
    } catch (error) {
      if (error instanceof KeysError) process.stderr.write(`SpaceLink: ${request.method} ${url.pathname} failed (${error.reason}).\n`)
      // The caller's own folder does not answer, which was asked about already.
      else if (!(error instanceof VaultUnreachableError)) throw error
      sendJson(response, error.status, { error: error.message })
      return
    }
    if (!caller) {
      sendJson(response, 401, { error: NO_CREDENTIAL })
      return
    }

    if (url.pathname === '/api/auth/me' && request.method === 'GET') {
      sendJson(response, 200, {
        signedIn: caller.kind === 'account',
        email: caller.account?.email ?? null,
        vault: caller.context.store.root.split(/[\\/]/).pop() || 'vault',
      })
      return
    }

    try {
      // The credential is handed along so an open change stream can ask again
      // later whether it is still one, and whose, and a change whose body took
      // its time can ask before it is made.
      const answer = () => handleApi(request, response, url, caller, () => identify(presented, request))
      await (url.pathname === '/api/events' ? answer() : caller.context.serve(answer))
    } catch (error) {
      // Only an error raised on purpose carries a status and a message written
      // for the caller. Anything else is Node's own, and those name the file
      // on disk — the vault's whole path — which is nobody's business.
      const known = deliberateStatus(error)
      if (known === null || error instanceof KeysError) {
        process.stderr.write(`SpaceLink: ${request.method} ${url.pathname} failed (${error?.reason ?? error?.message ?? error}).\n`)
      }
      if (response.headersSent) {
        // A streamed response that failed part-way. The status is already out
        // and cannot be revised; all that is left is to stop cleanly rather
        // than throw a second error on top of the first.
        process.stderr.write(`SpaceLink: ${request.method} ${url.pathname} stopped part-way (${error?.message ?? error}).\n`)
        response.end()
        return
      }
      /** @type {{ error: string, currentHash?: string }} */
      const body = { error: known === null ? 'Something went wrong.' : error.message }
      if (error instanceof VaultConflictError) body.currentHash = error.currentHash
      if (known === 413) refuseTooLarge(request, response, body.error)
      else sendJson(response, known ?? 500, body)
    }
  }

  /**
   * A change to the vault is refused once the server has begun to stop.
   *
   * Stopping waits a while for requests already under way, and a save whose
   * body was still arriving went on to land and be answered 200. When the
   * stop is a restart onto another folder (the desktop app's folder setting)
   * that save landed in the folder the vault had just left: the device took
   * it as saved, then found it missing from the new folder's listing and
   * dropped it. A 503 leaves it unsaved, and the device saves it again once
   * the server is back.
   */
  function refuseWhileStopping() {
    if (stopping) throw new VaultUnreachableError(STOPPING_MESSAGE)
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {URL} url
   * @param {Caller} caller
   * @param {() => ReturnType<typeof identify>} askAgain who the request's credential belongs to now
   */
  async function handleApi(request, response, url, caller, askAgain) {
    const { context } = caller
    const path = url.searchParams.get('path') ?? ''
    const client = String(request.headers['x-spacelink-client'] ?? '')
    const opened = performance.now()

    /** Before anything is done in the vault: see `ownFolder`. */
    const answering = () => ownFolder(context.store.root)

    /**
     * Who asks, as of now, for an answer that took its time. Refused is whoever
     * was signed out meanwhile, or has another folder by now.
     * @returns {Promise<NonNullable<Awaited<ReturnType<typeof askAgain>>>>}
     */
    const asOfNow = async () => {
      const now = await askAgain()
      if (!now) throw Object.assign(new Error(NO_CREDENTIAL), { status: 401 })
      if (now.context !== context) throw new VaultUnreachableError(FOLDER_CHANGED_MESSAGE)
      return now
    }

    /**
     * Refuse a change whose body has arrived after its device was signed out,
     * or after the server was told to stop. A body can take minutes, and a
     * device whose password was changed meanwhile still replaced the note.
     *
     * And one whose account has been given another folder, or whose folder is
     * known by a path that was pointed elsewhere: written where the request
     * began, it ended up in a folder the account no longer has, or in somebody
     * else's. A 503 leaves it unsaved, and the device sends it again. The same
     * when that path does not answer: it may have been pointed elsewhere, and a
     * save on a disk that was only slow followed it there.
     * @returns {Promise<Caller>} who asks for the change, as of now
     */
    const refuseIfTooLate = async () => {
      const now = await asOfNow()
      if (now.remembered) throw new VaultUnreachableError(FOLDER_CHANGED_MESSAGE)
      await answering()
      refuseWhileStopping()
      return now
    }

    /**
     * Whether somebody may do as much as `level` with the file at `path`, as a
     * listing has it. Everything that names a file asks here first.
     * @param {string} file
     * @param {import('./access.mjs').Access} level
     * @param {Caller} [who]
     */
    const may = (file, level, who = caller) => can(who.rules, who.actor.kind, file, level)

    /** The name a listing has for a path. Throws for one that is none of a file here. @param {string} asked */
    const listed = (asked) => context.store.resolvePath(asked).relative

    /**
     * Who asks for the change, and which it takes back. Somebody held to rules
     * calls no change undone that they could not have made: the mark would tell
     * the owner that what an AI did in a folder they may only read is gone. It is
     * left out without a word, like one for a change that is not there, and when
     * nobody can tell. The change itself is made.
     * @param {Caller} now
     * @returns {Promise<By>}
     */
    const marked = async (now) => {
      const by = byOf(request, now.actor, listed)
      if (!by.undoes?.length || !now.rules) return by
      const { undoes } = by
      const theirs = await context.store
        .readHistory((history) =>
          history.mayTakeBack(undoes, (file, level = 'read') => may(file, level, now), isRestricted(now.rules, now.actor.kind)),
        )
        .catch(() => undefined)
      return { ...by, undoes: theirs?.length ? theirs : undefined }
    }

    /**
     * Whether somebody may know of a suggestion: a person of one about files they
     * may read, an AI only of its own.
     * @param {Proposal} proposal
     * @param {Caller} [who]
     */
    const maySee = ({ path: file, from, actor }, who = caller) =>
      may(file, 'read', who) && (from === undefined || may(from, 'read', who)) && (who.actor.kind === 'person' || sameActor(actor, who.actor))

    /**
     * The same, and whether its note is hidden from them now, whatever it was
     * called then.
     * @param {Proposal} proposal
     * @param {Caller} [who]
     */
    const mayKnow = async (proposal, who = caller) =>
      maySee(proposal, who) &&
      (!isRestricted(who.rules, who.actor.kind) ||
        context.store.readHistory((history) => history.proposals.isOpen(proposal, (name) => may(name, 'read', who))))

    /**
     * Who asks for a change to these files, all of which they may at least
     * suggest one to, and what becomes of it: an AI that may do no more has it
     * kept for a person, and a person may accept with it what an AI suggested.
     * @param {Caller} now
     * @param {Proposal['action'][]} actions what the request can be
     * @param {string} file the path it is about
     * @param {string} [from]
     * @param {Buffer} [body] what it saves
     * @returns {Promise<By>}
     */
    const askedBy = async (now, actions, file, from, body) => {
      const by = await marked(now)
      if (by.actor.kind === 'ai') return namedOf(now, from, file) === undefined ? by : { ...by, suggests: true }
      const id = changesNamed(request, 'X-SpaceLink-Proposal', 1)?.[0]
      if (id === undefined) return by
      const proposal = await context.store.readHistory((history) => history.proposals.find(id))
      if (!proposal || !(await mayKnow(proposal, now))) throw new VaultNotFoundError(NO_SUGGESTION)
      if (!actions.includes(proposal.action) || proposal.path !== file || proposal.from !== from) {
        throw new VaultPathError('That suggestion is about another note.')
      }
      const edited = body !== undefined && hashOf(body) !== proposal.after
      // The reason is the AI's as well: whoever agrees gives none of their own.
      const { actor, session, why, task } = proposal
      return { actor, session, why, task, accepts: { proposal: id, by: by.actor, edited } }
    }

    /**
     * The first of these files that somebody may not simply change.
     * @param {Caller} now
     * @param {(string | undefined)[]} files
     */
    const namedOf = (now, ...files) => files.find((file) => file !== undefined && !may(file, 'write', now))

    /**
     * Say that a change was not made and waits for a person.
     * @param {NonNullable<import('./vaultStore.mjs').Suggestions['suggested']>} suggested
     * @param {string | undefined} file
     */
    const sendWaiting = ({ proposal, isNew }, file) => {
      if (isNew) context.tellProposal(proposal)
      const { id, action, path: about, from } = proposal
      sendJson(response, 423, {
        error: `"${file}" was not changed. The change is waiting for the user's approval.`,
        proposal: { id, action, path: about, from },
      })
    }

    /**
     * The same for a path the caller sent. On Windows the disk may know another
     * file by it, so it is refused where any rule could be got round that way.
     * @param {string} file
     * @param {'read' | 'propose' | 'write'} level
     * @param {Caller} [who]
     */
    const mayReach = (file, level, who = caller) => {
      const held = who.rules?.some(({ access }) => access === 'none' || (level !== 'read' && access !== 'write'))
      return may(file, level, who) && !(secondNames && held && mayBeSecondName(file))
    }

    /**
     * Refuse a change to a file that may not be changed, nor a change to it
     * suggested, which only an AI ever may. One that may not even
     * be seen is refused in the same words, whether it is there or not.
     * @param {string} file
     * @param {Caller} [who]
     */
    const refuseUnlessTheirs = (file, who = caller) => {
      if (mayReach(file, who.actor.kind === 'ai' ? 'propose' : 'write', who)) return
      throw Object.assign(new Error(`You are not allowed to change "${file}".`), { status: 403 })
    }

    /** What a listing is made of; nothing is asked for somebody who may see it all. */
    const sees = isRestricted(caller.rules, caller.actor.kind)
      ? {
          file: (/** @type {string} */ file) => may(file, 'read'),
          folder: (/** @type {string} */ folder) => mayLookInto(caller.rules, caller.actor.kind, folder),
        }
      : undefined

    /** Whether a stream or a bundle opened for this caller is still theirs. @param {Caller | null} now */
    const stillTheirs = (now) => now !== null && now.context === context && now.rulesKey === caller.rulesKey

    if (url.pathname === '/api/vault' && request.method === 'GET') {
      // The folder is checked, not just named. This is the call a device makes
      // to decide whether a pairing is worth keeping, and answering from the
      // path string alone said yes to a vault the server cannot read: the
      // device saved the pairing, opened, failed on its first listing, and
      // reconnected to the same unreadable vault on every launch afterwards.
      await answering()
      await context.store.checkRoot()
      const { actor, rules } = caller
      // Whoever may do everything here is the one who can update that PC.
      const older = actor.kind === 'person' && !rules && (await context.store.historyOlder())
      const working = context.store.historyWorking()
      sendJson(response, 200, {
        name: context.store.root.split(/[\\/]/).pop() || 'vault',
        writable: rules === null || rules.some(({ access }) => access === 'write'),
        ...(await vaultId(context.store.root)),
        features,
        you: { kind: actor.kind, id: actor.id, name: actor.name, via: actor.via },
        access: toldOf(rules),
        history: working && older ? { ...working, older } : working,
      })
      return
    }

    if (url.pathname === '/api/files' && request.method === 'GET') {
      await answering()
      sendJson(response, 200, { files: await context.store.list(sees) })
      return
    }

    // Every note's text in one response, as newline-delimited JSON.
    //
    // This is what a device uses to open the vault. One request instead of one
    // per note matters more than it sounds: a browser will only hold six
    // connections open to an origin, so five thousand reads queue six deep and
    // the vault takes minutes to appear. It streams, so neither the server nor
    // the client ever holds the whole vault in memory as one string.
    if (url.pathname === '/api/bundle' && request.method === 'GET') {
      // Listed before a byte of the response goes out. Once the head is
      // written the status cannot be taken back, so a failure after it —
      // a vault whose folder is not there, a disk that stopped answering —
      // can only drop the connection, and the app is left with a socket error
      // where a sentence would have done.
      await answering()
      const files = await context.store.list(sees)
      response.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        // Nothing downstream should try to buffer this to add a length.
        'transfer-encoding': 'chunked',
      })
      // A device that goes away half-way through — a tab closed, a phone that
      // lost its signal — must release this handler: waiting on a `drain`
      // that a closed socket will never send would keep the vault's files
      // being read for nobody, once per such device, for as long as the
      // server runs.
      let gone = response.destroyed || response.writableEnded
      response.once('close', () => {
        gone = true
      })
      // A device that stops reading holds this open for as long as it likes.
      // Asked only at the start, one signed out meanwhile was still handed
      // notes written long after; and so was one whose account has been given
      // another folder, or other rules.
      let asked = opened
      const notTheirs = async () => {
        asked = performance.now()
        try {
          return !stillTheirs(await askAgain())
        } catch {
          // Not being able to look is not a no, as for the change stream.
          return false
        }
      }
      response.write(JSON.stringify({ type: 'head', files: files.length, notes: files.filter((f) => f.isMarkdown).length }) + '\n')
      // The same listing: walking a large vault twice per device that opens
      // it is pure cost, and the notes are read fresh below either way.
      for await (const note of context.store.readAllMarkdown(files)) {
        if (gone) return
        // Broken off, not ended: an end is what tells the device that it has
        // the whole vault.
        if (performance.now() - asked >= REVOCATION_CHECK_MS && (await notTheirs())) {
          response.destroy()
          return
        }
        // Back-pressure: a fast disk must not outrun a slow connection into an
        // unbounded write buffer.
        if (!response.write(JSON.stringify({ type: 'note', ...note }) + '\n')) {
          await new Promise((done) => {
            const go = () => {
              // Neither is left behind: a big vault waits thousands of times.
              response.off('drain', go).off('close', go)
              done(undefined)
            }
            response.once('drain', go).once('close', go)
          })
          // Not after each of the thousands of short waits of a fast device: a
          // look at the keys every time was a tenth of the work.
          if (!gone && performance.now() - asked >= WAITED_CHECK_MS && (await notTheirs())) {
            response.destroy()
            return
          }
        }
      }
      if (gone) return
      for (const file of files) {
        if (file.isMarkdown) continue
        response.write(JSON.stringify({ type: 'attachment', ...file }) + '\n')
      }
      response.end(JSON.stringify({ type: 'end' }) + '\n')
      return
    }

    if (url.pathname === '/api/file') {
      if (request.method === 'GET') {
        const { relative: file } = context.store.resolvePath(path)
        await answering()
        if (!mayReach(file, 'read')) {
          // Not there for them, and the disk is not asked whether it is: that
          // takes longer, or fails in other words, when it is.
          await context.store.checkRoot()
          throw new VaultNotFoundError(`"${file}" is not in the vault.`)
        }
        const found = await context.store.read(path)
        response.writeHead(200, {
          'content-type': CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
          'content-length': found.body.length,
          etag: `"${found.hash}"`,
          'x-spacelink-mtime': String(found.mtime),
          'cache-control': 'no-store',
        })
        response.end(found.body)
        return
      }

      // Announced and answered under the path the store resolved, never the
      // one in the query. `Ideas\\Plan.md`, `Ideas//Plan.md` and `./Plan.md`
      // all name a note the listing calls something else: announced as given,
      // every open device filed a second, phantom note beside the real one,
      // and the watcher — whose echo window is keyed by the listing's path —
      // announced the same write again, anonymously.
      if (request.method === 'PUT') {
        const { relative: file } = context.store.resolvePath(path)
        // Before the body is taken in, and again once it is: the rules may be
        // others by then.
        refuseUnlessTheirs(file)
        const body = await readBody(request)
        const now = await refuseIfTooLate()
        refuseUnlessTheirs(file, now)
        const by = await askedBy(now, ['create', 'edit'], file, undefined, body)
        const written = await context.store.write(path, body, ifMatchOf(request), by)
        if (written.suggested) return sendWaiting(written.suggested, file)
        // A save that changed nothing is not news: every other device would
        // read the note again to find exactly what it already has.
        if (written.changed) context.broadcast({ type: 'upsert', path: written.path, hash: written.hash, origin: client })
        context.tellEntry(written.entry)
        context.tellProposal(written.accepted)
        sendJson(response, 200, { path: written.path, hash: written.hash, mtime: written.mtime, changed: written.changed }, { etag: `"${written.hash}"` })
        return
      }

      if (request.method === 'DELETE') {
        // Conditional exactly as a save is. No header still deletes whatever is
        // there, which is what every client written before this expects.
        const { relative: file } = context.store.resolvePath(path)
        refuseUnlessTheirs(file)
        const now = await refuseIfTooLate()
        refuseUnlessTheirs(file, now)
        const by = await askedBy(now, ['remove'], file)
        const removed = await context.store.remove(path, ifMatchOf(request), by)
        if (removed.suggested) return sendWaiting(removed.suggested, file)
        if (removed.changed) context.broadcast({ type: 'remove', path: removed.path, origin: client })
        context.tellEntry(removed.entry)
        context.tellProposal(removed.accepted)
        sendJson(response, 200, { path: removed.path, removed: true })
        return
      }
    }

    if (url.pathname === '/api/rename' && request.method === 'POST') {
      const body = await readObject(request, 'a from and a to')
      // Both names, old and new, are noted by the store before the move: the
      // watcher sees a file go and one appear, and without that it would
      // announce them as an anonymous delete and write — which the renaming
      // device, whose note is still marked unsaved, takes for somebody else's
      // edit.
      let now = await refuseIfTooLate()
      const [from, to] = [textOf(body.from ?? ''), textOf(body.to ?? '')]
      const both = [from, to].map((name) => context.store.resolvePath(name).relative)
      for (const file of both) refuseUnlessTheirs(file, now)
      let by = await askedBy(now, ['rename'], both[1], both[0])
      if (!by.suggests) {
        // What an AI suggested is its idea, whoever agrees to it.
        const byOwner = isOwner(now) && !by.accepts
        const list = (/** @type {any} */ sees) => context.store.list(sees)
        if (await models.follow({ from: both[0], to: both[1], byOwner, list })) {
          // It took a while.
          now = await refuseIfTooLate()
          for (const file of both) refuseUnlessTheirs(file, now)
          by = await askedBy(now, ['rename'], both[1], both[0])
        }
      }
      const renamed = await context.store.rename(from, to, by, ifMatchOf(request))
      if (renamed.suggested) return sendWaiting(renamed.suggested, namedOf(now, ...both))
      if (renamed.changed) context.broadcast({ type: 'rename', from: renamed.from, to: renamed.to, origin: client }, renamed.hash)
      context.tellEntry(renamed.entry)
      context.tellProposal(renamed.accepted)
      sendJson(response, 200, { from: renamed.from, to: renamed.to, renamed: true })
      return
    }

    if (url.pathname === '/api/history' && request.method === 'GET') {
      const query = historyQuery(url.searchParams, listed)
      await answering()
      const page = await context.store.readHistory((history) => history.list(query, (file) => may(file, 'read'), sees !== undefined))
      sendJson(response, 200, page)
      return
    }

    if (url.pathname === '/api/history/text' && request.method === 'GET') {
      const side = url.searchParams.get('side')
      if (side !== 'before' && side !== 'after') throw new VaultPathError('side must be before or after.')
      await answering()
      const found = await context.store.readHistory((history) => history.text(url.searchParams.get('id') ?? '', side, (file) => may(file, 'read'), sees !== undefined))
      // One that may not be seen is one that is not there, in the same words.
      if (!found) {
        sendJson(response, 404, { error: 'There is no such change.' })
        return
      }
      if (!found.body) {
        sendJson(response, 410, { error: 'That version is no longer kept.' })
        return
      }
      sendText(response, found.entry.path, found.body, found.entry[side])
      return
    }

    if (url.pathname === '/api/history/forget' && request.method === 'POST') {
      const body = await readObject(request, 'a path')
      const now = await refuseIfTooLate()
      if (now.actor.kind !== 'person') {
        sendJson(response, 403, { error: 'Only a person can erase history.' })
        return
      }
      const { relative: file } = context.store.resolvePath(textOf(body.path ?? ''))
      refuseUnlessTheirs(file, now)
      const by = byOf(request, now.actor, listed)
      const restricted = isRestricted(now.rules, now.actor.kind)
      sendJson(response, 200, await context.store.forget(file, by, (name, level = 'read') => may(name, level, now), restricted))
      return
    }

    if (url.pathname === '/api/proposals' && request.method === 'GET') {
      const query = proposalsQuery(url.searchParams, listed)
      await answering()
      const mayRead = sees && ((/** @type {string} */ file) => may(file, 'read'))
      sendJson(response, 200, await context.store.readHistory((history) => history.proposals.list(query, (proposal) => maySee(proposal), mayRead)))
      return
    }

    if (url.pathname === '/api/proposals/text' && request.method === 'GET') {
      const side = url.searchParams.get('side')
      if (side !== 'base' && side !== 'after') throw new VaultPathError('side must be base or after.')
      await answering()
      const found = await context.store.readHistory((history) => history.proposals.text(url.searchParams.get('id') ?? '', side))
      if (!found || !(await mayKnow(found.proposal))) throw new VaultNotFoundError(NO_SUGGESTION)
      if (!found.body) throw refusal(410, 'That version is no longer kept.')
      sendText(response, found.proposal.path, found.body, found.proposal[side])
      return
    }

    if (url.pathname === '/api/proposals/settle' && request.method === 'POST') {
      const body = await readObject(request, 'an id and a result')
      const now = await refuseIfTooLate()
      const { id, result } = body
      if (typeof id !== 'string') throw new VaultPathError('The request body must be a JSON object with an id and a result.')
      if (result !== 'rejected' && result !== 'withdrawn') throw new VaultPathError('result must be rejected or withdrawn.')
      const reason = reasonOf(body.reason)
      const person = now.actor.kind === 'person'
      if (!person && result === 'rejected') throw refusal(403, 'Only a person can decide on a suggestion.')
      const proposal = await context.store.readHistory((history) => history.proposals.find(id))
      if (!proposal || !(await mayKnow(proposal, now))) throw new VaultNotFoundError(NO_SUGGESTION)
      if (person) {
        if (result === 'withdrawn') throw refusal(403, 'Only the AI that made a suggestion can take it back.')
        for (const file of [proposal.from, proposal.path]) if (file !== undefined) refuseUnlessTheirs(file, now)
      }
      const settled = await context.store.settle(id, { result, by: now.actor, reason })
      context.tellProposal(settled)
      sendJson(response, 200, { id, state: 'settled', result })
      return
    }

    if (url.pathname === '/api/meaning' || url.pathname.startsWith('/api/meaning/')) {
      await answering()
      const answered = await meaning.handle(request, response, url, context, caller, asOfNow)
      // Given up meanwhile for another context on the same folder (`settle`).
      if (!foundOn.has(context)) meaning.forget(context)
      if (answered) return
    }

    if (url.pathname === '/api/models' || url.pathname.startsWith('/api/models/')) {
      // The others are about no note, so a folder that is not there keeps nobody from them.
      if (url.pathname === '/api/models/ask') await answering()
      if (await models.handle(request, response, url, context, caller, asOfNow)) return
    }

    if (url.pathname === '/api/events' && request.method === 'GET') {
      // Gone while its folder was being looked at: the `close` that takes a
      // stream off the list below has been, and does not come again.
      if (response.destroyed) return
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      response.write(': connected\n\n')
      response.write(SSE_PING)
      // Asked for just before the open ones were ended (`endStreams`).
      if (stopping) {
        response.end()
        return
      }
      context.readers.set(response, {
        mayRead: (file) => may(file, 'read'), maySee: (proposal) => maySee(proposal), isRestricted: sees !== undefined,
      })
      context.listeners.add(response)
      // A heartbeat every 25s keeps proxies and phone radios from closing an
      // idle stream, and lets the client notice one that died (SSE_PING_MS).
      const keepAlive = setInterval(() => {
        // A stream ended by the server stays open while its device reads what
        // is left, or forever if it has stopped reading; `close` below comes
        // only then. A beat written meanwhile was an error nobody caught, and
        // one sleeping laptop took the whole server down with it.
        if (response.writableEnded || response.destroyed) clearInterval(keepAlive)
        else response.write(SSE_PING)
      }, SSE_PING_MS)
      // Whatever else a write to a dying connection may raise ends that
      // stream, never the process.
      response.on('error', () => response.destroy())

      /*
       * A stream is authorised when it opens, and it can stay open for days.
       * Without this it is never asked again: a device whose session has been
       * revoked — signed out, or its account's password changed, which is the
       * command that promises to sign every device out — kept receiving every
       * change to the vault, by path and by hash, for as long as the connection
       * happened to last. Measured: a note written *after* the password change
       * still arrived.
       *
       * So the credential is re-checked while the stream is open. Often enough
       * to matter, cheaply enough not to: the accounts file is read only when
       * its mtime has changed, so this is a `stat` a few times a minute.
       *
       * And so is the folder it leads to. An account pointed at another one is
       * served that one from its next request on, while its stream went on
       * telling it about the notes in the old one, which can be somebody
       * else's. The device reconnects, and hears of the folder it now has. So
       * does one whose rules are others now: it lists the vault again, and
       * drops what it may no longer see.
       */
      let complained = false
      const recheck = setInterval(async () => {
        try {
          const now = await askAgain()
          if (stillTheirs(now)) return
          // Stop asking, and end it. Everything else — the keep-alive, the
          // listeners set — the connection's `close` handler below already
          // owns, and ending the response is what fires it.
          clearInterval(recheck)
          endStream(response)
        } catch (error) {
          /*
           * A check that could not be made is not an answer of "no". An
           * accounts file missing a brace, or a drive answering EIO, is the
           * same failure an ordinary request meets — and a request that
           * meets it gets a 500 and keeps its credential, rather than being
           * signed out. So the stream is kept, and the next tick decides
           * once the file can be read again.
           *
           * Unhandled, this was worse than either answer: the rejection
           * escaped the interval and ended the process, so one unreadable
           * file took down every device's sync rather than none. Said once
           * per stream — every five seconds would bury the reason.
           */
          if (complained) return
          complained = true
          process.stderr.write(`SpaceLink: could not re-check an open stream (${error?.reason ?? error?.message ?? error}).\n`)
        }
      }, REVOCATION_CHECK_MS)

      request.on('close', () => {
        clearInterval(keepAlive)
        clearInterval(recheck)
        context.listeners.delete(response)
      })
      return
    }

    sendJson(response, 404, { error: `No such endpoint: ${request.method} ${url.pathname}` })
  }

  /**
   * Signing in, signing out, and saying who is signed in.
   *
   * There is no way to *make* an account here. Accounts are made with a command
   * on the machine that holds the notes, which is the whole reason this server
   * has no sign-up form to attack.
   *
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {URL} url
   */
  async function handleAuth(request, response, url) {
    if (url.pathname === '/api/auth/login' && request.method === 'POST') {
      if (!accountsFile) {
        sendJson(response, 404, { error: 'This server has no accounts. It is reached with an access token.' })
        return true
      }
      /** @type {Buffer} */
      let raw
      try {
        // A kilobyte, not the 32 MB a note may be. This is the one endpoint an
        // unauthenticated caller can reach, and buffering whatever they care to
        // send would make it a way to spend the server's memory for free.
        raw = await readBody(request, LOGIN_BODY_BYTES, 'That sign-in request is too large.')
      } catch (error) {
        // A body over the limit is not a syntax error, and calling it one
        // sends somebody hunting for a typo in a request that was only too big.
        if (deliberateStatus(error) === 413) refuseTooLarge(request, response, error.message)
        else sendJson(response, 400, { error: 'The request body is not valid JSON.' })
        return true
      }
      /** @type {any} */
      let body
      try {
        body = JSON.parse(raw.toString('utf8') || '{}')
      } catch {
        sendJson(response, 400, { error: 'The request body is not valid JSON.' })
        return true
      }
      // Valid JSON is not the same as a JSON object. `null` parsed cleanly and
      // then threw on `.email`, which reached the caller as a 500 — and, being
      // thrown before the limiter counted anything, wrote a line to stderr per
      // request for anyone on the network, no token needed, at no cost.
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        sendJson(response, 400, { error: 'The request body must be a JSON object with an email and a password.' })
        return true
      }
      const email = textOf(body.email ?? '').trim()
      const password = textOf(body.password ?? '')
      // Two keys, and an attempt has to clear both.
      //
      // The address alone is not enough: it is the account being guessed at,
      // and someone may reach the server from anywhere. The email alone is not
      // enough either, and that is the less obvious half — every attempt names
      // its own email, so a caller who never repeats one is never counted,
      // while each miss still costs a deliberate 90ms and 32 MiB of scrypt.
      // Limiting only by email leaves the whole endpoint free to exhaust.
      //
      // Behind a tunnel every request shares one address, so that key is given
      // a wider budget than the email's: enough that a household mistyping
      // passwords is never locked out, small enough to bound the cost.
      /** @type {[ReturnType<typeof createAttemptLimiter>, string][]} */
      const limits = [
        [attempts, limiterKey(email)],
        [byAddress, clientAddress(request)],
      ]

      const wait = Math.max(...limits.map(([limiter, key]) => limiter.retryAfter(key)))
      if (wait > 0) {
        // A password can be guessed; the wait is what makes guessing it cost
        // something. Told in seconds so a person who mistyped theirs knows.
        sendJson(response, 429, { error: `Too many attempts. Try again in ${Math.ceil(wait / 1000)}s.` }, {
          'retry-after': String(Math.ceil(wait / 1000)),
        })
        return true
      }
      // Counted here, before the hash rather than after it. Checking and then
      // spending 90ms before recording anything lets a burst of concurrent
      // requests all pass the check together — measured, and it is not a
      // slower attack but an unlimited one. Nothing is awaited between the
      // check above and this, so the whole burst is counted in order.
      for (const [limiter, key] of limits) limiter.fail(key)

      const store = await accountsStore()
      // The same answer either way, and the same time either way: which
      // addresses have accounts is not something an unauthenticated caller
      // gets to learn, by reading the message or by timing it.
      const account = await verifyLogin(store.accounts, email, password)
      const refuse = () => sendJson(response, 401, { error: 'That email and password do not match an account.' })
      if (!account) {
        refuse()
        return true
      }
      for (const [limiter, key] of limits) limiter.succeed(key)
      const device = textOf(request.headers['x-spacelink-device'] ?? body.device ?? 'a device')
      const made = await createSession({ file: accountsFile, account, device })
      forgetAccounts()
      // The password was right for an account that has been given another one,
      // or removed, while this was under way.
      if (!made) {
        refuse()
        return true
      }
      sendJson(response, 200, {
        token: made.token,
        email: account.email,
        vault: account.vault.split(/[\\/]/).pop() || 'vault',
      })
      return true
    }

    if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
      const presented = bearerToken(request)
      if (accountsFile && presented) {
        // Checked against the store already in memory before the file is
        // touched at all. This endpoint takes no credentials — it cannot, since
        // its whole job is to retire one — so a token nobody has ever held must
        // cost nothing beyond this lookup.
        const store = await accountsStore()
        if (accountForSession(store, presented)) {
          await revokeSession({ file: accountsFile, token: presented })
          forgetAccounts()
        }
      }
      // Always the same answer: whether that token was a session is not news
      // an unauthenticated caller needs.
      sendJson(response, 200, { ok: true })
      return true
    }

    return false
  }

  /**
   * @param {AbortSignal} [signal]
   * @param {'folders' | 'recursive'} [mode]
   */
  function startWatching(signal, mode) {
    watchSignal = signal ?? null
    const watcher = primary.startWatching(signal, mode)
    // Before anybody asks, so that an account on the same folder by another
    // path shares it from the start.
    void settle(primary)
    for (const context of new Set(byFolder.values())) {
      if (context !== primary) context.startWatching(signal, mode)
    }
    return watcher
  }

  /**
   * From now on every change to the vault is refused (`refuseWhileStopping`),
   * nothing is searched by meaning, no AI model is asked, and a connection is
   * closed with its answer.
   * @returns {Promise<void>} once the language model is not being fetched any
   *   more, and what the AI models were used for is written down
   */
  function beginStopping() {
    stopping = true
    for (const response of answering) if (!response.headersSent) response.setHeader('connection', 'close')
    return Promise.all([meaning.close(), models.close()]).then(() => undefined)
  }

  /**
   * Stop answering on `listener`. Resolves once every request has its answer
   * and the history is written down; whoever cannot wait for a slow one sets a
   * limit of their own.
   *
   * `close` ends the connections that are idle when it is called, and waits for
   * the others. One in the middle of an answer was kept for the next request
   * after it, and a device that goes on asking kept it for as long as it asked:
   * the server did not stop by itself. And one that nothing was asked on yet,
   * as a browser opens ahead of time, does not count as idle. So they are looked
   * at again after each answer, and nothing is left open after the last.
   * @param {import('node:http').Server | import('node:https').Server} listener
   * @returns {Promise<void>}
   */
  async function stopServing(listener) {
    const fetched = beginStopping()
    // Beside the requests that still end, so that a drive that no longer
    // answers keeps nobody waiting twice.
    const written = closeHistory()
    const closed = new Promise((resolve) => listener.close(resolve))
    answered = () => {
      if (answering.size === 0) listener.closeAllConnections()
      else listener.closeIdleConnections()
    }
    answered()
    // On their own these never would.
    void endStreams()
    await closed
    await Promise.all([written, fetched])
    // Again: the last request may have been the first one to open a vault.
    await closeHistory()
  }

  /**
   * End every open change stream, in every vault, so the server can stop.
   *
   * A stream is a request that never finishes on its own, and closing the
   * listening socket waits for every request to finish: with one device
   * connected, every stop or restart sat out the whole fallback timer. Ending
   * them is what a device would see from a server going away anyway — its
   * `EventSource` reconnects, and catches up, when the server is back.
   * @returns {Promise<void>} once each stream has been written out
   */
  function endStreams() {
    /** @type {Promise<void>[]} */
    const ended = []
    for (const context of byFolder.values()) {
      for (const stream of context.listeners) {
        context.listeners.delete(stream)
        if (stream.writableEnded || stream.destroyed) continue
        ended.push(new Promise((resolve) => stream.end(resolve)))
      }
    }
    return Promise.all(ended).then(() => undefined)
  }

  /**
   * Write down, in every vault, what the history still has only in memory: the
   * last minute of somebody's typing. For when the server stops.
   */
  async function closeHistory() {
    await Promise.all([...new Set(byFolder.values())].map((context) => context.closeHistory()))
  }

  return { store: primary.store, handle, startWatching, listeners: primary.listeners, identify, endStreams, beginStopping, stopServing, closeHistory }
}

/**
 * Keep an eye on the connections of a TLS listener that have not said a word of
 * TLS yet: a browser opens some ahead of time, and a phone whose network went
 * leaves one. Node waits for them when it stops, and does not count them among
 * those that `closeAllConnections` closes, so each stop took its whole two seconds.
 * @param {import('node:http').Server | import('node:https').Server} listener
 * @returns {() => void} hangs up on them
 */
export function watchHandshakes(listener) {
  /** By where they come from: the greeted one is another object. @type {Map<string, import('node:net').Socket>} */
  const silent = new Map()
  const from = (/** @type {import('node:net').Socket} */ socket) => `${socket.remoteAddress} ${socket.remotePort}`
  if (listener instanceof SecureServer) {
    listener.on('connection', (socket) => {
      const key = from(socket)
      silent.set(key, socket)
      socket.once('close', () => {
        if (silent.get(key) === socket) silent.delete(key)
      })
    })
    listener.on('secureConnection', (socket) => silent.delete(from(socket)))
  }
  return () => {
    for (const socket of silent.values()) socket.destroy()
  }
}

/**
 * Whether the time a file was made is one it keeps.
 *
 * Linux tells it only through `statx`, which kernels before 4.11 lack and an
 * older Docker refuses. Node then gives the time of the last change to the file
 * in its place, which for a folder is every save into it: the vault's folder
 * looked replaced each time, its id was another one, and every device's stream
 * was ended. The two are never the same for all of these, except there.
 */
const KEEPS_BIRTH_TIMES =
  process.platform !== 'linux' ||
  ['/proc', '/', process.execPath].some((path) => {
    const info = statSync(path, { throwIfNoEntry: false })
    return info !== undefined && info.birthtimeMs !== info.ctimeMs
  })

/**
 * Which folder a path leads to, as the disk tells it: what a watch is on.
 *
 * The device and inode number name a folder while it exists; a folder made
 * the moment another was deleted can be given the same number, so its birth
 * time is part of it as well, where one is kept. Where it is
 * not (`born` is 0 on both sides), a folder deleted and made again under the
 * same number cannot be told from the one before.
 * @typedef {{ dev: number | bigint, ino: number | bigint, born: number | bigint }} FolderIdentity
 * @param {import('node:fs').Stats | import('node:fs').BigIntStats} info
 * @returns {FolderIdentity}
 */
function folderIdentity(info) {
  return { dev: info.dev, ino: info.ino, born: KEEPS_BIRTH_TIMES ? info.birthtimeMs : 0 }
}

/**
 * @param {FolderIdentity} one
 * @param {FolderIdentity} other taken from the same kind of `Stats`
 */
function sameIdentity(one, other) {
  return one.dev === other.dev && one.ino === other.ino && one.born === other.born
}

/**
 * @param {import('node:fs').Stats} info
 * @param {FolderIdentity} identity
 */
function sameFolder(info, identity) {
  return sameIdentity(folderIdentity(info), identity)
}

/**
 * A watch taken: what stops it, when every folder there at the start is
 * watched, and a look for folders missed since (`missedSome`), which says
 * whether it found any.
 * @typedef {{ stop: () => void, walked: Promise<void>, lookAgain: () => Promise<boolean> }} Watching
 */

/**
 * The operating system's own recursive watch, relayed. Returns what stops it;
 * there is nothing to walk.
 * @param {string} root
 * @param {EventEmitter} facade
 * @returns {Watching}
 */
function watchRecursively(root, facade) {
  const native = watchDirectory(root, { recursive: true })
  native.on('error', (error) => facade.emit('error', error))
  native.on('change', (type, name) => facade.emit('change', type, name))
  return { stop: () => native.close(), walked: Promise.resolve(), lookAgain: async () => false }
}

/**
 * One plain watch per folder, folders that appear included. Returns what
 * stops them all, and when every folder there at the start is watched.
 *
 * A folder that goes takes its files with it, and inotify says nothing about
 * those: the ones this watch has seen in it — every file, attachments as well
 * as notes, whether or not a device has listed the vault yet — are announced
 * as gone from here, one by one. A folder that appears whole — moved in from
 * elsewhere — has its files announced the same way, since no watch was there
 * to see them arrive.
 *
 * A watch follows the folder, not its name. Deleted, the folder's watch ends;
 * moved, the watch goes with it and reports what happens there under the old
 * name. Either way, a new folder made under the old name at once (`git
 * checkout`, `rm -rf d && mkdir d`, `mv Inbox Inbox-old && mkdir Inbox`) found
 * that name still taken, was never watched, and nothing in it was ever
 * announced. So a folder's watch saying the folder itself went, or a folder
 * that is not the one the watch was taken on, ends the old watch and walks
 * what is there now.
 *
 * Nothing in here may stop the rest. A folder the system will not let the
 * server watch — `lost+found` at the root of a drive, another user's folder —
 * is reported once and left out; before, it stopped the watch on the whole
 * vault, or, arriving while the server ran, took the server down with it.
 * Only the vault's own folder failing is a failure to watch at all, and the
 * caller deals with that.
 *
 * @param {string} root
 * @param {EventEmitter} facade `change` for each entry, and `gone` when the
 *   vault's own folder is
 * @param {Set<string>} refused folders already reported as impossible to
 *   watch, so each is said once, however often the watch is taken again
 * @returns {Watching}
 */
function watchEachFolder(root, facade, refused) {
  /**
   * Every folder watched: its watch, which folder it is on disk, so another
   * folder under the same name is told apart from it, and the names of the
   * files seen in it, which are what is announced when it goes.
   * @typedef {{ native: import('node:fs').FSWatcher, files: Set<string> } & FolderIdentity} Watched
   * @type {Map<string, Watched>}
   */
  const watchers = new Map()
  /**
   * Folders whose watch was ended a moment ago because they went, and when.
   * A folder's going is reported twice, by its own watch and by its parent's,
   * and whichever comes second finds no watch under the name any more: that
   * one must not go out as a note, named like the folder, that went away.
   * @type {Map<string, number>}
   */
  const forgotten = new Map()
  let closed = false
  /**
   * When the report before has been passed on. Each needs a look at the disk
   * first, and those come back in any order: a note moved to another folder was
   * now and then announced as made there before it was gone from here, and the
   * history, which tells a move by what went first, wrote down two changes.
   * @type {Promise<void>}
   */
  let earlier = Promise.resolve()
  /** How many watches were taken so far. */
  let watchesTaken = 0

  // The listing's own rule, so the watch covers exactly the folders the
  // listing shows: `Library` is skipped directly inside the vault, and watched
  // like any other folder anywhere below it.
  /**
   * @param {string} name
   * @param {string} folder the folder `name` is in
   */
  const skipped = (name, folder) => name.startsWith('.') || isSkippedDirectory(name, folder === root)

  /**
   * Say, once, that `folder` will not be watched, and why.
   * @param {string} folder
   * @param {NodeJS.ErrnoException} error
   */
  const refuse = (folder, error) => {
    // Gone again before it could be watched: nothing to say.
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return
    if (refused.has(folder)) return
    refused.add(folder)
    process.stderr.write(
      error?.code === 'ENOSPC'
        ? `SpaceLink: too many folders to watch; changes under ${folder} will not be noticed (raise fs.inotify.max_user_watches).\n`
        : `SpaceLink: cannot watch ${folder} (${error?.code ?? error?.message ?? error}); changes under it will not be noticed.\n`,
    )
  }

  /**
   * Stop watching `folder` and everything under it, and announce every file
   * seen there. Each is checked against the disk as it is announced: one that
   * is gone is a remove, and one still there — the folder replaced by another
   * holding a file of the same name — is announced for what it holds now.
   * @param {string} folder
   */
  const forget = (folder) => {
    for (const file of drop(folder)) facade.emit('change', 'rename', relative(root, file))
  }

  /**
   * Stop watching `folder` and everything under it. Returns every file seen
   * there.
   * @param {string} folder
   */
  const drop = (folder) => {
    const now = Date.now()
    for (const [gone, at] of forgotten) if (now - at > ECHO_WINDOW_MS) forgotten.delete(gone)
    forgotten.set(folder, now)
    /** @type {string[]} */
    const seen = []
    for (const [watched, entry] of watchers) {
      if (watched === folder || watched.startsWith(`${folder}${sep}`)) {
        entry.native.close()
        watchers.delete(watched)
        for (const name of entry.files) seen.push(join(watched, name))
      }
    }
    return seen
  }

  /**
   * Start watching one folder. False when it is already watched, or when the
   * system will not watch it — that folder is then reported and skipped
   * rather than costing the rest of the vault its watch.
   * @param {string} folder
   * @param {import('node:fs').Stats} identity which folder it is on disk
   */
  const watchFolder = (folder, identity) => {
    if (closed || watchers.has(folder)) return false
    let native
    try {
      native = watchDirectory(folder)
    } catch (error) {
      if (folder === root) throw error
      refuse(folder, /** @type {NodeJS.ErrnoException} */ (error))
      return false
    }
    refused.delete(folder)
    forgotten.delete(folder)
    /** @type {Watched} */
    const entry = { native, ...folderIdentity(identity), files: new Set() }
    native.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      if (watchers.get(folder) !== entry) return
      if (folder === root) {
        // Either way the caller takes the watch again.
        if (error?.code === 'ENOENT') facade.emit('gone')
        else facade.emit('error', error)
        return
      }
      // One folder's watch failing is that folder's problem, not the vault's.
      refuse(folder, error)
      forget(folder)
    })
    native.on('change', (type, name) => {
      // A watch that has been replaced, or closed, has nothing more to say.
      if (!name || watchers.get(folder) !== entry) return
      const turn = earlier
      let next = () => {}
      earlier = new Promise((done) => (next = done))
      onEntry(folder, entry, String(type), String(name), turn, next).catch((error) => {
        process.stderr.write(`SpaceLink: could not follow a change in ${folder} (${error?.message ?? error}).\n`)
      }).finally(next)
    })
    watchers.set(folder, entry)
    watchesTaken += 1
    return true
  }

  /**
   * Watch `folder` and every folder below it; with `announce`, report every
   * file found as well.
   * @param {string} folder
   * @param {boolean} announce
   */
  const walk = async (folder, announce) => {
    // The root is watched before the walk starts; everything below it is
    // watched here, and a folder the system cannot watch is not walked.
    let entry = watchers.get(folder)
    if (!entry) {
      // `lstat`: whatever is at this name now, never what a link there leads to.
      const info = await lstat(folder).catch(() => null)
      if (!info?.isDirectory() || !watchFolder(folder, info)) return
      entry = /** @type {Watched} */ (watchers.get(folder))
    }
    /** @type {import('node:fs').Dirent[]} */
    let entries = []
    try {
      entries = await readdir(folder, { withFileTypes: true })
    } catch {
      return // gone again already
    }
    if (announce) {
      // A note found here may have been moved here, and the report that it left
      // is waiting still. It goes first, or the history takes one move for two
      // changes. Twice, since the first turn may be the one this was read in.
      for (let turn = 0; turn < 2; turn += 1) await new Promise((done) => setImmediate(done))
      await earlier
    }
    for (const dirent of entries) {
      if (skipped(dirent.name, folder)) continue
      const child = join(folder, dirent.name)
      // A `Dirent` describes the entry itself, so a link is neither: like
      // the listing, the walk never follows one.
      if (dirent.isDirectory()) await walk(child, announce)
      else if (dirent.isFile()) {
        entry.files.add(dirent.name)
        if (announce) facade.emit('change', 'rename', relative(root, child))
      }
    }
  }

  /**
   * The watch on `folder` reported the folder itself: it went, or something
   * that is not it now has its name — or only its own details changed.
   * @param {string} folder
   * @param {Watched} entry
   */
  const folderGone = async (folder, entry) => {
    if (watchers.get(folder) !== entry) return // already dealt with
    // The vault's own path may be a link to where the notes are; nothing
    // below it is ever followed.
    const now = await (folder === root ? stat : lstat)(folder).catch(() => null)
    if (watchers.get(folder) !== entry) return
    // Linux reports `chmod` or `touch` on a folder exactly as it reports the
    // folder going. Still the same folder, it is no news: re-walking it
    // would announce every file in it again, and `chmod -R` on the vault had
    // every device re-read every note.
    if (now && sameFolder(now, entry)) return
    if (folder === root) {
      facade.emit('gone') // the caller takes the whole watch again
      return
    }
    forget(folder)
    if (now?.isDirectory()) await walk(folder, true)
  }

  /**
   * @param {string} folder
   * @param {Watched} entry the watch on `folder` that reported this
   * @param {string} type
   * @param {string} name
   * @param {Promise<void>} turn when the reports before this one were passed on
   * @param {() => void} next lets the one after it go: called before a folder
   *   is walked, which no other report waits for
   */
  const onEntry = async (folder, entry, type, name, turn, next) => {
    const absolute = join(folder, name)
    // Looked at right away, whatever is waited for: many at once cost no more than one.
    const look = async () => {
      const [info] = await Promise.all([lstat(absolute).catch(() => null), turn])
      return info
    }
    // A watch reports its own folder going — deleted, moved, or its drive
    // unmounted — under the folder's own name, as if it were an entry inside
    // it, and a change to the folder's own details (`chmod`, `touch`) the
    // same way. Both were announced as a note called `<folder>/<folder>` that
    // had gone. It is only the folder itself if nothing inside has that name,
    // or had it a moment ago; and a change to its details is no news.
    if (name === basename(folder) && !entry.files.has(name) && !watchers.has(absolute)) {
      if (!(await look())) {
        next()
        if (type === 'rename') await folderGone(folder, entry)
        return
      }
    }
    if (!skipped(name, folder)) {
      // `lstat`, not `stat`: a link made while the server runs is not
      // followed, any more than the listing follows one. Following one into
      // a big tree, or to `/`, ran the system out of watches for the vault.
      const info = await look()
      const watched = watchers.get(absolute)
      if (info?.isDirectory()) {
        entry.files.delete(name)
        // A folder deleted and made again under the same name before this
        // was handled: the watch kept under the name is on the old one.
        if (watched && !sameFolder(info, watched)) forget(absolute)
        next()
        if (!watchers.has(absolute)) await walk(absolute, true)
        return
      }
      if (info?.isFile()) entry.files.add(name)
      else entry.files.delete(name)
      if (watched) {
        // A watched folder is gone, or something else now has its name; its
        // files are announced from `forget`, the folder itself is not a note.
        forget(absolute)
        if (!info) return
      } else if (!info && forgotten.has(absolute)) {
        return // the second report of a folder going, already dealt with
      }
    }
    facade.emit('change', type, relative(root, absolute))
  }

  // The root is watched now, so a failure there is a failure to start; the
  // rest of the tree follows as fast as it can be read.
  watchFolder(root, statSync(root))
  const walked = walk(root, false).catch((error) => {
    process.stderr.write(`SpaceLink: could not watch every folder of the vault (${error?.message ?? error}).\n`)
  })
  /**
   * Make the watch fit the folders there are, after reports of them may have
   * been dropped: every watch whose folder went or was replaced is ended,
   * then every folder without one is watched. Nothing is announced; the
   * caller has the devices catch up when this found anything new.
   */
  const lookAgain = async () => {
    const before = watchesTaken
    // Ended first: a folder that was renamed keeps its watch under the old
    // name, and the system has only the one for both.
    for (const [folder, entry] of [...watchers]) {
      if (folder === root || watchers.get(folder) !== entry) continue
      const info = await lstat(folder).catch(() => null)
      if (watchers.get(folder) !== entry || (info?.isDirectory() && sameFolder(info, entry))) continue
      drop(folder)
    }
    await walk(root, false)
    return watchesTaken > before
  }

  /** @type {Promise<unknown>} */
  let looked = walked
  return {
    // One at a time, and after the first walk.
    lookAgain: () => {
      const found = looked.then(lookAgain).catch((error) => {
        process.stderr.write(`SpaceLink: could not watch every folder of the vault (${error?.message ?? error}).\n`)
        return false
      })
      looked = found
      return found
    },
    stop: () => {
      closed = true
      for (const entry of watchers.values()) entry.native.close()
      watchers.clear()
    },
    walked,
  }
}

/**
 * No other website may show the app in a frame and lay something over it. The
 * app itself may: that is how it shows a PDF. The second is for browsers that do
 * not know the first.
 *
 * The rest of the policy is a second wall behind the cleaning of notes: should
 * a script ever get through that, the browser does not run it. Styles stay
 * free, as the editor, formulas and somebody's own look need them.
 *
 * The third takes the window away from a website that has opened the app in it.
 * It could count the frames there, and a PDF is shown in one: so it learned
 * whether the vault has a file of the name it had put in the link.
 */
const FOR_NO_OTHER_SITE = {
  'content-security-policy':
    "frame-ancestors 'self'; script-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'",
  'x-frame-options': 'SAMEORIGIN',
  'cross-origin-opener-policy': 'same-origin',
}

/**
 * The built app for every address outside `/api/`, whatever the method. What is
 * posted there is not looked at.
 * @param {string} pathname
 * @param {import('node:http').ServerResponse} response
 * @param {string} distDir
 */
async function serveStatic(pathname, response, distDir) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // `/%ZZ` is not an address, and it is not a reason to stop serving.
    sendJson(response, 400, { error: 'That address is not valid.' })
    return
  }
  const candidate = resolve(distDir, `.${decoded}`)
  const inside = candidate === distDir || candidate.startsWith(`${distDir}/`) || candidate.startsWith(`${distDir}\\`)
  const shell = join(distDir, 'index.html')
  let target = inside && decoded !== '/' ? candidate : shell

  let body = await readFile(target).catch(() => null)
  if (body === null) {
    // Unknown path: hand back the app shell so client-side routing still works,
    // as the page it is and not as what the address looks like.
    target = shell
    body = await readFile(shell).catch(() => null)
    if (body === null) {
      sendJson(response, 404, {
        error: 'The app has not been built yet. Run `npm run build`, then start the server again.',
      })
      return
    }
  }
  const type = CONTENT_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream'
  const isPage = type.startsWith('text/html')
  const isHashed = /^assets[\\/]/.test(relative(distDir, target)) && !target.endsWith('.html')
  response.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    // The bundle is content-hashed. What keeps its name must never be held onto:
    // the page, the worker, what the phone knows of the installed app.
    'cache-control': isHashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(isPage ? FOR_NO_OTHER_SITE : {}),
  })
  response.end(body)
}

/**
 * Ask for a password without printing it.
 *
 * A password typed into a terminal that echoes it is a password on someone's
 * screen and in their scrollback. Where the input is not a terminal — a pipe,
 * a script — it is read as an ordinary line, because there is nothing to hide
 * it from.
 * @param {string} prompt
 * @returns {Promise<string>}
 */
/**
 * Fold one chunk of raw-mode keystrokes into what has been typed so far.
 *
 * A chunk is not a keystroke. Typing delivers one character at a time, but a
 * paste delivers the whole clipboard in one chunk — and a password manager's
 * clipboard ends in a newline. Read as a single "character", that chunk went
 * straight into the password, newline and all, and the prompt then sat
 * waiting for an Enter that had already been pasted. Measured at a real
 * terminal: the account was made with a password ending in `\n`, the reader
 * typed it into the app without one, and was refused with nothing said.
 * "Again:" agreed, because it was pasted the same way.
 *
 * So the chunk is walked key by key, and the entry ends at the first Enter in
 * it; whatever follows the Enter is dropped, not carried into the next prompt.
 * Backspace removes a code point, not a code unit, so a password containing an
 * emoji is not left holding half of one.
 *
 * Pure, and exported for the test that types at it.
 *
 * @param {string} typed
 * @param {string} chunk
 * @returns {{ typed: string, done: boolean, interrupted: boolean }}
 */
export function takeKeys(typed, chunk) {
  for (const key of chunk) {
    switch (key) {
      case '\n':
      case '\r':
      case '\u0004': // Ctrl-D
        return { typed, done: true, interrupted: false }
      case '\u0003': // Ctrl-C
        return { typed, done: true, interrupted: true }
      case '\u007f': // backspace
      case '\b':
        typed = [...typed].slice(0, -1).join('')
        break
      default:
        typed += key
    }
  }
  return { typed, done: false, interrupted: false }
}

/**
 * Everything a pipe had to say, read once and handed out a line at a time.
 *
 * Two prompts, one pipe. The first prompt used to read stdin to its end and
 * take the first line; the second then listened for an `end` that had already
 * happened, on a stream with nothing left to keep the process alive — so Node
 * exited, code 0, with the account unmade and not a word said. To a script that
 * is success. Now the pipe is read once, each prompt takes the next line, and a
 * prompt the pipe has no line for fails out loud.
 *
 * @type {Promise<string[]> | null}
 */
let pipedLines = null

/** @param {string} prompt */
function askPassword(prompt) {
  const input = process.stdin
  process.stdout.write(prompt)

  if (!input.isTTY) {
    pipedLines ??= new Promise((done, fail) => {
      /** @type {Buffer[]} */
      const chunks = []
      input.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      input.on('end', () => {
        // Decoded strictly. Every byte that is not UTF-8 used to become the
        // same replacement mark, in both lines alike, so an accented password
        // from an older script was stored as one nobody can type.
        try {
          done(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)).split(/\r?\n/))
        } catch {
          fail(new Error('The password that was piped in is not UTF-8 text. Send it as UTF-8, or type it when asked.'))
        }
      })
      input.on('error', fail)
    })
    return pipedLines.then((lines) => {
      process.stdout.write('\n')
      const line = lines.shift()
      if (line === undefined || (line === '' && lines.length === 0)) {
        throw new Error(
          'The input ended before the password was confirmed. Pipe it in twice, once per prompt, or pass --password.',
        )
      }
      return line
    })
  }

  return new Promise((done) => {
    let typed = ''
    input.setRawMode(true)
    input.resume()
    input.setEncoding('utf8')
    /** @param {string} chunk */
    const onData = (chunk) => {
      const next = takeKeys(typed, chunk)
      typed = next.typed
      if (!next.done) return
      input.setRawMode(false)
      input.pause()
      input.removeListener('data', onData)
      process.stdout.write('\n')
      if (next.interrupted) process.exit(130)
      done(typed)
    }
    input.on('data', onData)
  })
}

/**
 * When a device signed in, as a number that can be compared and a date that can
 * be printed.
 *
 * A record with no `createdAt`, or one holding text, is not something this
 * server writes — but a file edited by hand is exactly what this command is for
 * looking at, and `new Date('yesterday').toISOString()` throws `RangeError:
 * Invalid time value`. Measured: the listing stopped there and printed no
 * accounts at all, over one session out of one.
 *
 * @param {{ createdAt?: unknown }} session
 */
function signedInAt(session) {
  return Number.isFinite(session.createdAt) ? Number(session.createdAt) : 0
}

/** @param {{ createdAt?: unknown }} session */
function signedInOn(session) {
  return Number.isFinite(session.createdAt) ? new Date(Number(session.createdAt)).toISOString().slice(0, 10) : 'a date this file does not say'
}

/**
 * The folder a new account or key is given. One that does not exist yet is
 * fine, and is made (`make`) when nothing else is in the way. A path that
 * exists and is not one is not: the account was made cheerfully, and the device
 * that signed in to it got a 503 on everything. This is the moment to say so,
 * with the person standing right here.
 * @param {string} path
 */
async function folderToGive(path) {
  const chosen = await stat(path).catch(() => null)
  if (chosen && !chosen.isDirectory()) throw notAFolder(path)
  let made = false
  return {
    async make() {
      if (chosen) return
      try {
        made = await makeFolder(path)
      } catch (error) {
        throw new Error(`${path} could not be made (${error?.code ?? error?.message ?? error}).`)
      }
    },
    // Said when it is made, since the path may also be a mistyped one, or on
    // a drive that is not mounted: then this is the only thing that shows it.
    made: () => made,
  }
}

/**
 * The account commands, which run instead of a server.
 *
 * Making an account needs the machine that holds the notes, which is the
 * reason this server has no sign-up form for anyone to find.
 * @param {ReturnType<typeof parseArgs>} options
 * @param {string} accountsFile
 * @returns {Promise<boolean>} whether a command ran
 */
async function runAccountCommand(options, accountsFile) {
  if (options.listAccounts) {
    const store = await loadAccounts(accountsFile)
    if (store.accounts.length === 0) {
      process.stdout.write(`\n  No accounts yet. Make one:\n\n    npm run server -- --vault <folder> --add-account you@example.com\n\n`)
      return true
    }
    const now = Date.now()
    // Nothing this server writes produces these; a hand-edited file or two
    // backups merged do. The listing is where somebody looks to see who can
    // reach the notes, so it is where an account that cannot has to say so.
    const problems = accountProblems(store.accounts)
    process.stdout.write(`\n  Accounts in ${accountsFile}\n\n`)
    // Said before the list, because it changes what the list means: entries
    // that are not records at all were left out of it, and the next thing that
    // writes this file will not write them back.
    if (store.unreadable) {
      process.stdout.write(
        `  ** ${store.unreadable} ${store.unreadable === 1 ? 'entry is' : 'entries are'} not an account or a session` +
          ` at all and had to be left out. They will be gone from the file the next time it is written.\n\n`,
      )
    }
    for (const [index, account] of store.accounts.entries()) {
      const devices = store.sessions.filter((session) => session.accountId === account.id && session.expiresAt > now)
      // Printed through `plainText` even though what is written now is clean:
      // this file can be older than that rule, or edited by hand.
      process.stdout.write(`    ${plainText(account.email)}\n      notes  ${plainText(account.vault)}\n`)
      // Looked at, not just printed. This is the one place an owner would
      // catch a folder mistyped in --add-account, or a drive that is not
      // mounted — and a path that is not there used to be listed exactly like
      // one that is, while every device on that account got 503.
      const there = await stat(account.vault).then((info) => info.isDirectory()).catch(() => false)
      if (!there) process.stdout.write('             not there — moved, renamed, unmounted, or mistyped in --add-account\n')
      if (account.access) process.stdout.write(`      may    ${mayOf('person', account.access, 13)}\n`)
      const wrong = problems.get(index)
      if (wrong) process.stdout.write(`      ** ${wrong}\n`)
      if (devices.length === 0) process.stdout.write('      no device signed in\n')
      // Each device by what it said it was and when, so it is obvious whether
      // the list holds one you no longer recognise.
      for (const device of devices.sort((a, b) => signedInAt(a) - signedInAt(b))) {
        process.stdout.write(`      signed in  ${plainText(device.device)} — ${signedInOn(device)}\n`)
      }
      process.stdout.write('\n')
    }
    return true
  }

  const changes = options.addAccount || options.setPassword || options.setVault || options.removeAccount
  if (changes && accountsFile === '') {
    // Said before a password is asked for. Without this the account was
    // written to a scratch file in the current folder, password hash and all,
    // and left there when it could not be moved to a file with no name.
    throw new Error('--accounts "" turns accounts off, so there is nowhere to keep an account.')
  }

  if (options.addAccount) {
    if (!options.vaultChosen) throw new Error('--add-account needs --vault, so the account has a folder of notes.')
    const folder = await folderToGive(options.vault)
    const password = options.password ?? (await askPassword(`  Password for ${options.addAccount}: `))
    const again = options.password ?? (await askPassword('  Again: '))
    if (password !== again) throw new Error('Those did not match.')
    const account = await addAccount({
      file: accountsFile, email: options.addAccount, password, vault: options.vault, beforeAdding: folder.make,
    })
    process.stdout.write(
      `\n  Made an account for ${account.email}\n    notes  ${account.vault}${folder.made() ? ' (new folder)' : ''}\n\n  Sign in from any device with that email and password.\n\n`,
    )
    return true
  }

  if (options.setPassword) {
    const password = options.password ?? (await askPassword(`  New password for ${options.setPassword}: `))
    const again = options.password ?? (await askPassword('  Again: '))
    if (password !== again) throw new Error('Those did not match.')
    await setPassword({ file: accountsFile, email: options.setPassword, password })
    process.stdout.write(`\n  Changed the password for ${options.setPassword}.\n  Every device that was signed in has been signed out.\n\n`)
    return true
  }

  if (options.setVault) {
    if (!options.vaultChosen) throw new Error('--set-vault needs --vault, so the account has a folder to move to.')
    // Not made here, unlike for a new account: this one has notes, and a
    // mistyped path would open an empty folder in their place.
    const chosen = await stat(options.vault).catch(() => null)
    if (!chosen) {
      throw new Error(`${options.vault} is not there. Move the notes there first, or make the folder, then run this again.`)
    }
    if (!chosen.isDirectory()) throw notAFolder(options.vault)
    const account = await setVault({ file: accountsFile, email: options.setVault, vault: options.vault })
    process.stdout.write(
      `\n  ${account.email} now uses\n    notes  ${account.vault}\n\n  The password is unchanged. Devices that are signed in stay signed in and open the new folder.\n\n`,
    )
    return true
  }

  if (options.removeAccount) {
    const account = await removeAccount({ file: accountsFile, email: options.removeAccount })
    process.stdout.write(
      `\n  Removed the account for ${account.email}.\n  Every device that was signed in has been signed out. The notes in ${account.vault} were not touched.\n\n`,
    )
    return true
  }

  return false
}

/**
 * What somebody may do, a line for each folder, everything not named first.
 * @param {'person' | 'ai'} kind
 * @param {import('./access.mjs').Rules} access
 * @param {number} indent where the lines after the first begin
 */
function mayOf(kind, access, indent) {
  const [rest, ...folders] = lowerOf([{ rules: access, kind }]) ?? [{ folder: '', access: 'write' }]
  const words = { none: 'not see', read: 'read', propose: 'suggest changes', write: 'change' }
  return [
    `${words[rest.access]} everywhere${folders.length > 0 ? ' else' : ''}`,
    // A folder can come from a file edited by hand, and this is a terminal.
    ...folders.map(({ folder, access: level }) => `${words[level]}${level === 'propose' ? ' in' : ''} ${plainText(folder)}`),
  ].join(`\n${' '.repeat(indent)}`)
}

/**
 * Whether there is something in these notes a rule for `folder` counts for. One
 * mistyped keeps nothing back, and nothing else would say so.
 * @param {string} root
 * @param {string} folder
 */
async function isInNotes(root, folder) {
  let at = root
  for (const name of folder.split('/')) {
    const names = await readdir(at).catch(() => null)
    // Notes that cannot be looked at are not known to be without it.
    if (names === null) return at === root
    const found = names.filter((one) => !can([{ folder: '', access: 'read' }, { folder: name, access: 'none' }], 'person', one, 'read'))
    if (found.length === 0) return false
    at = join(at, found.find((one) => !/\.md$/i.test(one)) ?? found[0])
  }
  return true
}

/**
 * The commands for keys and rules, which run instead of a server too.
 * @param {ReturnType<typeof parseArgs>} options
 * @param {string} accountsFile
 * @param {string} keysFile
 * @returns {Promise<boolean>} whether a command ran
 */
async function runKeysCommand(options, accountsFile, keysFile) {
  const { addAi, addPerson, setAccess: who, removeKey, listKeys, access } = options
  const keys = createKeys(keysFile || null)
  const called = { ai: 'AI', person: 'person', app: 'AI app' }

  /** What is said of the rules just given for folders there are none of. @param {string} [root] */
  const mistyped = async (root) => {
    let said = ''
    for (const { folder } of root === undefined ? [] : access) {
      if (folder !== '' && !(await isInNotes(root ?? '', folder))) {
        said += `  There is no "${plainText(folder)}" in these notes yet. Check how it is written.\n`
      }
    }
    return said
  }

  if (listKeys) {
    const all = await keys.list()
    if (all.length === 0) {
      process.stdout.write('\n  No keys yet. Make one:\n\n    npm run server -- --vault <folder> --add-ai "Claude"\n\n')
      return true
    }
    process.stdout.write(`\n  Keys in ${keysFile}\n\n`)
    for (const { id, kind, name, vault, access: rules } of all) {
      process.stdout.write(`    ${plainText(name)} (${called[kind]})\n      id     ${plainText(id)}\n`)
      if (vault !== undefined) {
        process.stdout.write(`      notes  ${plainText(vault)}\n`)
        const there = await stat(vault).then((info) => info.isDirectory()).catch(() => false)
        if (!there) process.stdout.write('             not there — moved, renamed, unmounted, or mistyped in --add-ai or --add-person\n')
      }
      process.stdout.write(`      may    ${mayOf(kind === 'person' ? 'person' : 'ai', rules, 13)}\n\n`)
    }
    return true
  }

  const adding = addAi ?? addPerson
  if (adding !== null) {
    const kind = addAi !== null ? 'ai' : 'person'
    if (!options.vaultChosen) throw new Error(`--add-${kind} needs --vault, so the key has a folder of notes.`)
    const folder = await folderToGive(options.vault)
    // An AI that is told nothing else reads everything, asks before it changes any of it, and has a place of its own.
    /** @type {import('./access.mjs').Rule[]} */
    const usual = kind === 'ai' ? [{ folder: '', access: 'propose' }, { folder: 'Memory', access: 'write' }] : []
    const { key, token } = await keys.add({
      kind, name: adding, vault: options.vault, access: access.length > 0 ? access : usual, beforeAdding: folder.make,
    })
    process.stdout.write(
      `\n  Made a key for ${key.name} (${called[kind]})\n    notes  ${key.vault}${folder.made() ? ' (new folder)' : ''}\n` +
        `    may    ${mayOf(kind, key.access, 11)}\n    key    ${token}\n\n` +
        `  The key is shown only now. Give it to ${kind === 'ai' ? 'the AI as its access token' : `${key.name}, who uses it as the access token`}.\n` +
        `${await mistyped(key.vault)}\n`,
    )
    return true
  }

  if (who !== null) {
    if (access.length === 0) throw new Error('--set-access needs at least one --access.')
    const key = await keys.setAccess(who, access).catch((error) => {
      // Not one of these, so it may be an account.
      if (error instanceof NobodyError) return null
      throw error
    })
    if (key) {
      const kind = key.kind === 'person' ? 'person' : 'ai'
      process.stdout.write(
        `\n  Changed the rules for ${plainText(key.name)} (${called[key.kind]})\n    may    ${mayOf(kind, key.access, 11)}\n${await mistyped(key.vault)}\n`,
      )
      return true
    }
    const { accounts } = accountsFile ? await loadAccounts(accountsFile) : { accounts: [] }
    const meant = accounts.find(({ email }) => sameEmail(email, who) || sameEmail(plainText(email), who))
    if (!meant) throw keysFile ? new NobodyError(who) : new Error(KEYS_OFF)
    const account = await setAccess({ file: accountsFile, email: who, access: wholeList(access, 'account', meant.email) })
    process.stdout.write(
      `\n  Changed the rules for ${plainText(account.email)} (account)\n    may    ${mayOf('person', account.access ?? null, 11)}\n\n` +
        `  An older SpaceLink server does not know these rules. Do not run one on these accounts.\n${await mistyped(account.vault)}\n`,
    )
    return true
  }

  if (removeKey !== null) {
    const { kind, name } = await keys.remove(removeKey)
    process.stdout.write(
      kind === 'app'
        ? `\n  Removed the rules for ${plainText(name)}.\n  From now on it may do what any other AI app may.\n\n`
        : `\n  Removed the key of ${plainText(name)}.\n  Whoever used it is cut off within seconds.\n\n`,
    )
    return true
  }

  return false
}

/**
 * End the process, with status 0 unless a file operation never comes back.
 *
 * `process.exit` waits for each one under way, so with a drive that does not
 * answer the server could not be stopped at all. One that takes this long is
 * taken for such a drive, and then only a kill ends the process.
 */
function leave() {
  // Node lists them by kind in public, and one by one only here. A write to a
  // device that has stopped reading is in the list too, and holds up nothing.
  // Closing a file is a kind of its own, and on a network drive it is where
  // what was written is sent.
  /** @returns {object[]} */
  const underWay = () =>
    (/** @type {any} */ (process)._getActiveRequests?.() ?? []).filter((/** @type {object} */ one) =>
      /^(FSReq|FileHandleClose)/.test(one.constructor.name),
    )
  let waitingFor = underWay()
  const since = performance.now()
  const look = () => {
    const now = new Set(underWay())
    waitingFor = waitingFor.filter((one) => now.has(one))
    if (waitingFor.length === 0) process.exit(0)
    if (performance.now() - since >= STUCK_MS) process.kill(process.pid, 'SIGKILL')
    setTimeout(look, 20)
  }
  look()
}

/** @param {string} path */
const notAFolder = (path) => new Error(`${path} is not a folder, so it cannot hold an account's notes.`)

/**
 * Write `runtime.json`, the discovery file beside the token, so a local tool —
 * the MCP server — can find the running server without being told its port. The
 * port is chosen by the OS (`--port 0`) and printed only on the ready line,
 * which the launching app consumes; nothing else can see it. Written 0600
 * because it carries the token.
 *
 * Whole or not at all, since a tool may read it at any moment. And in one go:
 * written in the background, the file of a server stopped right after its
 * ready line could still land once that server had cleaned up behind itself.
 * @param {Record<string, unknown>} details
 */
function writeRuntimeFile(details) {
  const temporary = `${RUNTIME_FILE}.${randomBytes(6).toString('hex')}.tmp`
  try {
    // The config directory may not exist yet: when a token is passed on the
    // command line — as the macOS app does — nothing has created it.
    mkdirSync(dirname(RUNTIME_FILE), { recursive: true, mode: 0o700 })
    writeFileSync(temporary, `${JSON.stringify({ ...details, pid: process.pid }, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, RUNTIME_FILE)
  } catch {
    // Discovery is a convenience; a server that cannot write it still runs.
    try {
      rmSync(temporary, { force: true })
    } catch {
      // The folder itself is not one, so there is nothing in it.
    }
  }
}

/**
 * Remove the discovery file, so it never points a tool at a port nobody is
 * listening on — unless another server, started after this one, has put its
 * own there. In one go: the process may exit before anything later runs.
 */
function removeRuntimeFile() {
  try {
    if (JSON.parse(readFileSync(RUNTIME_FILE, 'utf8'))?.pid === process.pid) rmSync(RUNTIME_FILE, { force: true })
  } catch {
    // Already gone, or not something this server wrote.
  }
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    // A rule that is none is told as any other mistake in a command is.
    process.stderr.write(error instanceof RuleError ? `\n  ${error.message}\n\n` : `${error.message}\n\n${HELP}`)
    process.exit(1)
    return
  }
  if (options.help) {
    process.stdout.write(HELP)
    return
  }

  const accountsFile = options.accounts ?? ACCOUNTS_FILE
  // Before anything reads it, and whatever this command turns out to be. The
  // token file has been tightened on the way past since it was measured 644 in
  // and 644 out; this file holds every password hash and every session id and
  // was not. A file this server wrote is already 0600 and this costs a `stat`;
  // one restored from a backup, or unpacked from an archive that did not carry
  // modes, was readable by every account on the machine until somebody
  // happened to sign in — a server nobody signs in to never writes it at all.
  await tightenMode(accountsFile).catch(() => {})
  // Beside the accounts, and off when those are, unless it is named.
  const keysFile = options.keys ?? (accountsFile && join(dirname(resolve(accountsFile)), 'keys.json'))
  if (keysFile) await tightenMode(keysFile).catch(() => {})
  // The keys of the AI models, and what they were used for: always beside the accounts.
  const besideAccounts = (/** @type {string} */ name) => accountsFile && join(dirname(resolve(accountsFile)), name)
  const modelsFile = besideAccounts('models.json') || null
  const modelsFiles = modelsFile ? [modelsFile, besideAccounts('models-use.json')] : []
  for (const file of modelsFiles) await tightenMode(file).catch(() => {})

  try {
    // As when a server starts, which would no longer do so.
    if (options.vaultChosen && [options.addAccount, options.setVault, options.addAi, options.addPerson].some(Boolean)) {
      await refuseAmongNotes(modelsFiles, [options.vault])
    }
    if (await runAccountCommand(options, accountsFile)) return
    if (await runKeysCommand(options, accountsFile, keysFile)) return
    if (options.getMeaning || options.removeMeaning) {
      const said = await (options.getMeaning ? getMeaning : removeMeaning)(MEANING_DIRECTORY)
      process.stdout.write(`\n  ${said}\n\n`)
      return
    }
    if (options.models || options.removeModels) {
      const said = await (options.models ? listModels : removeModels)(modelsFile)
      process.stdout.write(`\n${said.replace(/^(?=.)/gm, '  ')}\n\n`)
      return
    }
  } catch (error) {
    process.stderr.write(`\n  ${error instanceof KeysError ? error.reason : error.message}\n\n`)
    process.exit(1)
    return
  }

  // Read once before anything is listening, so a path that cannot be read is
  // said here, to the person who typed it, rather than to every device as
  // "that email and password do not match an account". A path that is simply
  // not there yet is not an error: that is a server with no accounts, which is
  // how most of them run.
  const vaults = [options.vault]
  try {
    const { accounts } = await loadAccounts(accountsFile)
    vaults.push(...accounts.map(({ vault: folder }) => folder))
  } catch (error) {
    process.stderr.write(`\n  ${error.message}\n\n`)
    process.exit(1)
    return
  }

  // This one does not keep the server from starting: whoever has the access
  // token or an account can still come in.
  try {
    for (const { vault: folder } of await createKeys(keysFile || null).list()) if (folder !== undefined) vaults.push(folder)
  } catch (error) {
    process.stderr.write(`SpaceLink: ${error.reason ?? error.message}\n`)
  }

  try {
    await refuseAmongNotes(modelsFiles, vaults)
  } catch (error) {
    process.stderr.write(`\n  ${error.message}\n\n`)
    process.exit(1)
    return
  }

  const stored =
    options.token !== null
      ? { token: options.token, created: false, file: '(passed on the command line)' }
      : await loadOrCreateToken()
  if (options.token !== null && options.token.length < MIN_TOKEN_LENGTH) {
    // Nothing slows down a caller guessing at the token, so its length is all
    // that keeps one out. A short one is still taken, as it always was, but
    // the person who typed it is told.
    process.stderr.write(
      `SpaceLink: the token given with --token is shorter than ${MIN_TOKEN_LENGTH} characters, and nothing slows down a device guessing at it. Leave --token out to use the stored token, or pass a long random one.\n`,
    )
  }
  const server = createSyncServer({
    vault: options.vault,
    token: stored.token,
    accountsFile,
    keysFile: keysFile || null,
    device: accountsFile || keysFile ? await loadOrCreateDevice(dirname(resolve(accountsFile || keysFile))) : null,
    history: { days: options.historyDays, megabytes: options.historySize },
    meaningDir: MEANING_DIRECTORY,
    modelsFile,
    ...(options.dist !== null ? { distDir: options.dist } : {}),
  })
  try {
    await server.store.ensureRoot()
  } catch (error) {
    process.stderr.write(`SpaceLink: could not make the vault folder ${server.store.root} (${error?.code ?? error?.message ?? error}).\n`)
    process.exit(1)
    return
  }

  const controller = new AbortController()
  void server.startWatching(controller.signal)

  const listener =
    options.tlsCert && options.tlsKey
      ? createHttpsServer(
          { cert: await readFile(options.tlsCert), key: await readFile(options.tlsKey) },
          (request, response) => void server.handle(request, response),
        )
      : createHttpServer((request, response) => void server.handle(request, response))

  const hangUpOnSilent = watchHandshakes(listener)

  /** Set by `shutdown`: the discovery file must not be written after it. */
  let stopping = false

  listener.listen(options.port, options.host, () => {
    const scheme = options.tlsCert ? 'https' : 'http'
    // Never `options.port`: with `--port 0` the operating system chose one, and
    // the number the caller asked for is not the number anyone can connect to.
    const address = listener.address()
    const port = typeof address === 'object' && address ? address.port : options.port

    // One line of JSON, before the banner, for a program that launched this
    // server and needs to know where it ended up. Printed only when asked, so
    // the token never appears in a log nobody meant to hold one.
    if (options.printReady) {
      process.stdout.write(
        `${JSON.stringify({
          spacelink: 'ready',
          url: `${scheme}://127.0.0.1:${port}/`,
          port,
          token: stored.token,
          vault: server.store.root,
        })}\n`,
      )
      if (!stopping) writeRuntimeFile({ url: `${scheme}://127.0.0.1:${port}/`, port, token: stored.token, vault: server.store.root })
    }

    const lines = [
      '',
      '  SpaceLink sync server',
      `  vault    ${server.store.root}`,
      `  token    ${stored.file}`,
      '',
      `  this Mac       ${scheme}://localhost:${port}/`,
    ]
    if (options.host === '0.0.0.0' || options.host === '::') {
      for (const networkAddress of localAddresses()) {
        lines.push(`  same network   ${scheme}://${networkAddress}:${port}/`)
      }
    } else {
      lines.push('  (bound to loopback — pass --host 0.0.0.0 to reach it from other devices)')
    }
    lines.push('', '  Connect a device: open the address above, choose "Access token",', '  and paste this:', '', `    ${stored.token}`, '')
    if (stored.created) lines.push('  (a new token was generated and saved; it will be reused next time)', '')
    lines.push('  Reaching it from outside your network: see docs/SERVER.md', '')
    process.stdout.write(`${lines.join('\n')}\n`)
  })

  const shutdown = () => {
    if (stopping) return
    controller.abort()
    stopping = true
    if (options.printReady) removeRuntimeFile()
    void server.stopServing(listener).then(leave)
    hangUpOnSilent()
    // A drive that does not answer, or a device that does not take its answer,
    // does not keep the process.
    setTimeout(leave, 2000).unref()
  }
  // A second one means at once, whatever is still under way. Only of these
  // two: a terminal closing sends a hang-up and the end of stdin together, and
  // that is one stop, not somebody losing patience.
  let signals = 0
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      signals += 1
      if (signals > 1) leave()
      shutdown()
    })
  }

  // A server started by another program outlives it if that program crashes,
  // and then sits on a port and a file watcher with nobody to stop it. So when
  // we were launched by one — which `--print-ready` says — the parent's end of
  // stdin becomes the leash: the moment it closes, we go too. The terminal it
  // was launched from closing is the same thing, and says so with SIGHUP; a
  // server started by hand keeps the usual meaning of that one, so that
  // `nohup` still keeps it running.
  if (options.printReady) {
    process.on('SIGHUP', shutdown)
    process.stdin.on('end', shutdown)
    process.stdin.on('close', shutdown)
    process.stdin.resume()
  }
}

// Run as a program, not when imported by a test. Compared as paths: a file URL
// percent-encodes a space or a non-ASCII letter (`My%20Apps`) while argv[1] is
// the raw path, so building a URL by hand matched only paths that happened to
// contain nothing worth encoding — and inside an app bundle under such a path
// the server loaded, did nothing, and exited without a word.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main()
}
