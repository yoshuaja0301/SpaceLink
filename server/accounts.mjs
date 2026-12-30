// @ts-check
/**
 * Accounts, passwords and sessions.
 *
 * The server has served one vault behind one long random token since it was
 * written. A token is unguessable, so nothing had to defend it: 43 random
 * characters cannot be brute-forced through an HTTP endpoint. A password can,
 * and that is the whole reason this file is careful.
 *
 * Three rules shape it:
 *
 *  - **Node builtins only.** The server has no dependencies and keeps none, so
 *    the password hash is `scrypt` out of `node:crypto` rather than bcrypt or
 *    argon2. scrypt is a memory-hard KDF and is the right tool; the parameters
 *    below are what make it worth having.
 *  - **The vault stays a folder of Markdown files.** An account record names
 *    the directory it owns. Nothing about a note moves into a database.
 *  - **A stolen file must not be a stolen account.** The password is stored as
 *    a salted scrypt hash, and a session token is stored as a SHA-256 of
 *    itself — so `accounts.json` in a backup, or in a screenshot, is not a way
 *    in.
 */
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { open, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'

import { openedSince, rulesOf } from './access.mjs'
import { makeFolder } from './vaultStore.mjs'

/**
 * The promisified `scrypt`.
 *
 * Typed by hand because `promisify` resolves to the three-argument overload and
 * loses the one that takes the cost parameters — the very argument this file
 * exists to get right. Written out, the `N`, `r` and `keylen` below are checked
 * against what `node:crypto` accepts rather than passed into a signature that
 * does not admit them.
 *
 * @type {(password: string | Buffer, salt: string | Buffer, keylen: number,
 *   options?: import('node:crypto').ScryptOptions) => Promise<Buffer>}
 */
const scrypt = /** @type {any} */ (promisify(scryptCallback))

/**
 * scrypt's cost. N=2^15 with r=8 needs 128·N·r = 32 MiB per hash, which is the
 * point — an attacker with a stolen file pays that for every guess. Node's
 * default `maxmem` is exactly 32 MiB and the call fails at the boundary, so it
 * is raised here rather than the cost lowered.
 *
 * These live in the stored record, not only in this constant: raising the cost
 * later must not lock out everyone hashed under the old one.
 */
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 96 * 1024 * 1024 }

/** How long a device stays signed in before it has to prove itself again. */
export const SESSION_DAYS = 30

/**
 * The most devices one account keeps signed in at once. Without a cap, each
 * sign-in added a session for thirty days, and anyone holding a password
 * could grow the accounts file (rewritten whole on every sign-in) without
 * end. The oldest session goes when a new one would pass it.
 */
export const MAX_SESSIONS_PER_ACCOUNT = 100

/** A password shorter than this is refused when the account is made. */
export const MIN_PASSWORD_LENGTH = 8

/**
 * @typedef {object} Account
 * @property {string} id            Stable, opaque, and what a session refers to.
 * @property {string} email         Stored as typed; compared case-insensitively.
 * @property {string} vault         Absolute path to this account's folder of notes.
 * @property {string} salt          Base64, 16 bytes.
 * @property {string} hash          Base64 scrypt output.
 * @property {{ N: number, r: number, p: number, keylen: number }} kdf
 * @property {number} createdAt
 * @property {import('./access.mjs').Rule[]} [access] What this account may see
 *   and change. Left out: everything.
 * @property {import('./access.mjs').Opened} [opened] Since when they may see
 *   what was hidden from them before. Left out: nothing was.
 */

/**
 * @typedef {object} Session
 * @property {string} id        SHA-256 of the token the device holds. Not the token.
 * @property {string} accountId
 * @property {string} device    A label the device sent, for the sessions list.
 * @property {number} createdAt
 * @property {number} expiresAt
 */

/**
 * @typedef {object} AccountsFile
 * @property {Account[]} accounts
 * @property {Session[]} sessions
 * @property {number} [unreadable] How many entries in the file were not records
 *   at all and were left out. Never written back — `saveAccounts` names the two
 *   fields it writes — so it says something about the file as it was read.
 */

/** An empty store, used for a file that is missing or unreadable. */
function emptyStore() {
  return { accounts: [], sessions: [], unreadable: 0 }
}

/**
 * Whether a value can be an account or a session at all.
 *
 * Nothing this server writes is anything else. A file edited by hand, or two
 * backups merged, holds `null` where a record was deleted, or a bare address
 * where a record was meant — and one of those took down whatever touched it
 * next: `--list-accounts` stopped on "Cannot read properties of null" and
 * listed nothing, and a single `null` among the accounts made every request
 * from every signed-in device a 500. Which of the two it broke depended on
 * where in the array it happened to sit.
 *
 * A record that is not a record cannot match anything, so dropping it loses
 * nothing that was ever reachable — but it is dropped *loudly*: the count
 * comes back with the store, and `--list-accounts` says it.
 */
/** @param {unknown} value */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @param {string} file */
const notValid = (file) =>
  new Error(`${file} is not valid JSON. Move it aside to start over, or repair it — it holds every account.`)

/**
 * One of the two lists in the file, empty when it is left out or null.
 *
 * Anything else that is not a list — one account written without the brackets
 * around it, say — is a file that needs repair. Read as an empty list, it was
 * listed as "No accounts yet. Make one", and making one wrote the file back
 * without the account that was in it.
 * @param {string} file
 * @param {unknown} value
 * @returns {any[]}
 */
function listIn(file, value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw notValid(file)
  return value
}

/**
 * Read the accounts file. A file that is missing is an empty store; a file that
 * is corrupt is an error, because silently treating it as empty would let a
 * server start with no accounts and no explanation for where they went.
 * @param {string} file
 * @returns {Promise<AccountsFile>}
 */
export async function loadAccounts(file) {
  /** @type {string} */
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyStore()
    // Named, and said in the terms the person used. The line below already
    // does this for a file that is not JSON; a path that is a folder, or one
    // that cannot be read, escaped as Node wrote it — "EISDIR: illegal
    // operation on a directory, read", with no path in it at all. Somebody who
    // mistyped --accounts had nothing to go on, and the sibling case one line
    // down told them exactly what was wrong.
    if (error?.code === 'EISDIR') {
      throw new Error(`${file} is a folder, not a file. --accounts wants the file the accounts live in.`)
    }
    throw new Error(`${file} could not be read (${error?.code ?? error?.message ?? error}).`)
  }
  if (raw.trim() === '') return emptyStore()
  /** @type {any} */
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw notValid(file)
  }
  const accounts = listIn(file, parsed?.accounts)
  const sessions = listIn(file, parsed?.sessions)
  const usable = { accounts: accounts.filter(isRecord), sessions: sessions.filter(isRecord) }
  return {
    ...usable,
    unreadable: accounts.length - usable.accounts.length + (sessions.length - usable.sessions.length),
  }
}

/** How many links are followed to a file that is not there yet. */
const MAX_LINKS = 40

/**
 * The file an accounts path leads to, through any links.
 *
 * A rename puts the new file in the link's place, not where the link leads.
 * The two then went their own ways: a password changed through the link was
 * reported as changed, while the server on the file itself went on taking the
 * old one. So the lock, the scratch file and the new file all belong beside
 * the real file. Asked again for every write, so a link pointed elsewhere
 * while the server runs is followed.
 *
 * `realpath` cannot answer for a link to a file that is not there yet, so
 * such a link is followed here a step at a time.
 * @param {string} file
 * @returns {Promise<string>}
 */
export async function realFile(file) {
  try {
    return await realpath(file)
  } catch (error) {
    if (error?.code !== 'ENOENT') return file
  }
  let at = file
  for (let step = 0; step < MAX_LINKS; step += 1) {
    const target = await readlink(at).catch(() => null)
    if (target === null) return at
    // Read from the folder the link is really in, as the system reads it.
    const folder = await realpath(dirname(at)).catch(() => dirname(at))
    at = resolve(folder, target)
  }
  return file
}

/**
 * Make the folder a file is to go in, if it is not there.
 *
 * 0700 on a folder this server creates for its own secrets: the file inside
 * is 0600, but a folder anyone can walk into is what turns a moment of a
 * loose file into a read of it. Only what is created here — an existing
 * folder keeps the mode its owner chose.
 * @param {string} real
 */
async function makeFolderOf(real) {
  const folder = dirname(real)
  try {
    await makeFolder(folder, { mode: 0o700 })
  } catch (error) {
    // Named for the folder that was wanted, not for the one above it that
    // could not be made or the look that found out why.
    if (error instanceof Error) error.message = error.message.replace(/, \w+ '.*'$/s, () => `, mkdir '${folder}'`)
    throw error
  }
}

/**
 * Write the accounts file, whole or not at all.
 *
 * Through a temporary file and a rename, for the same reason a note is: an
 * interrupted write here would leave every account unreachable. Mode 0600
 * because it holds password hashes.
 * @param {string} file
 * @param {AccountsFile} store
 */
export async function saveAccounts(file, store) {
  await writePrivately(file, { accounts: store.accounts, sessions: store.sessions })
}

/**
 * Put JSON in the place of a file only its owner may read, as `saveAccounts`
 * does. The keys file is written with it too.
 * @param {string} file
 * @param {unknown} value
 */
export async function writePrivately(file, value) {
  const real = await realFile(file)
  await makeFolderOf(real)
  const temporary = `${real}.${randomBytes(6).toString('hex')}.tmp`
  const body = `${JSON.stringify(value, null, 2)}\n`
  try {
    await writeFile(temporary, body, { mode: 0o600 })
    await rename(temporary, real)
  } catch (error) {
    // It holds every hash, and nobody would know to look for it.
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/* ------------------------------------------------------------------ *
 * Changing the file safely
 * ------------------------------------------------------------------ */

/** How long a lock may be held before it is assumed to belong to a dead process. */
const LOCK_STALE_MS = 10_000
/** How long to keep trying for a lock before giving up on it. */
const LOCK_WAIT_MS = 5_000

/** One promise chain per file, so calls in this process queue instead of racing. */
const inProcess = new Map()

/** @param {number} ms */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Hold an exclusive claim on `file` across processes, for as long as `work`
 * takes.
 *
 * `open(…, 'wx')` fails when the file is already there, which is the whole
 * mechanism: whoever creates it holds the lock. A lock left behind by a process
 * that died would block every later write forever, so one older than
 * `LOCK_STALE_MS` is taken away — the region it guards is a read and a write of
 * one small file, so ten seconds is far longer than holding it can honestly
 * take.
 *
 * A lock dated in the future never gets that old: one left behind before the
 * clock was set back stopped every sign-in until the clock had caught up with
 * it. It is not taken away at sight, since on a network drive whose clock runs
 * ahead a lock that is really held has such a date. It is waited for like any
 * other, and taken away only when it is still the very same one at the end.
 *
 * @template T
 * @param {string} file
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
async function withFileLock(file, work) {
  const real = await realFile(file)
  const lock = `${real}.lock`
  await makeFolderOf(real)
  // By a clock that only goes forward: this wait is what a changed clock
  // must not stretch.
  const deadline = performance.now() + LOCK_WAIT_MS
  /** @type {import('node:fs').Stats | null} The lock this wait began behind. */
  let first = null

  for (;;) {
    /** @type {import('node:fs/promises').FileHandle | null} */
    let handle = null
    try {
      handle = await open(lock, 'wx')
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const held = await stat(lock).catch(() => null)
      if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
        // Whoever held this is gone. Taking it away is safe precisely because
        // the guarded region is short: nobody legitimate is still in it.
        await rm(lock, { force: true })
        continue
      }
      first ??= held
      if (performance.now() > deadline) {
        const unchanged = held && first && held.mtimeMs === first.mtimeMs && held.ino === first.ino
        if (unchanged && held.mtimeMs - Date.now() > LOCK_STALE_MS) {
          await rm(lock, { force: true })
          continue
        }
        throw new Error(
          `Could not get exclusive access to ${file}: ${lock} has been held for too long.` +
            ' If no SpaceLink server or command is running, delete that file.',
        )
      }
      await wait(15 + Math.floor(Math.random() * 20))
      continue
    }

    try {
      return await work()
    } finally {
      await handle.close().catch(() => {})
      await rm(lock, { force: true }).catch(() => {})
    }
  }
}

/**
 * Returned by a change that decided there was nothing to do: the file is left
 * exactly as it was, and not rewritten.
 */
export const UNCHANGED = Symbol('the accounts file needs no change')

/**
 * Read the file, change it, and write it back — with nothing else allowed in
 * between.
 *
 * Every change to this file used to be a bare read-modify-write, and two of
 * them at once lost one of the two. That is not a rare shape here: it is what
 * happens when several devices sign in at the same moment, and what happens
 * when `--add-account` is run from the terminal while the server is up — which
 * is the documented way to make an account. Measured, six simultaneous sign-ins
 * kept three sessions, and one terminal command took every session with it.
 *
 * @template T
 * @param {string} file
 * @param {(store: AccountsFile) => T | Promise<T>} change
 * @returns {Promise<T>}
 */
export async function updateAccounts(file, change) {
  return holdingFile(file, async () => {
    // Read *inside* the lock: anything read before it could already be out
    // of date by the time the write happens.
    const store = await loadAccounts(file)
    const result = await change(store)
    // A change that found nothing to do writes nothing. Without this, an
    // endpoint that can be reached without credentials — signing out is
    // one — hands an anonymous caller a way to make the server rewrite this
    // file, and to hold its lock while doing it.
    if (result !== UNCHANGED) await saveAccounts(file, store)
    return result
  })
}

/**
 * Do `work` while nobody else, in this process or another, changes `file`.
 * @template T
 * @param {string} file
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function holdingFile(file, work) {
  const key = resolve(file)
  const previous = inProcess.get(key) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(() => withFileLock(file, work))
  // Kept so the next caller queues behind this one; dropped once it is the
  // last, so the map does not grow with every file ever touched.
  inProcess.set(key, run)
  try {
    return await run
  } finally {
    if (inProcess.get(key) === run) inProcess.delete(key)
  }
}

/**
 * An address as it is compared: without the case, and with each accented
 * letter as one character. Some systems type é as e and an accent after it.
 * That looks the same and was another address, so a second account could be
 * made beside the first and neither the listing nor a reader could tell.
 * @param {unknown} email
 */
export function foldEmail(email) {
  return String(email ?? '').trim().normalize('NFC').toLowerCase()
}

/**
 * Emails differ only by case as often as by accident; compare them folded.
 * @param {unknown} a
 * @param {unknown} b
 */
export function sameEmail(a, b) {
  return foldEmail(a) === foldEmail(b)
}

/**
 * @param {Account[]} accounts
 * @param {string} email
 * @returns {Account | null}
 */
export function findAccount(accounts, email) {
  return accounts.find((account) => sameEmail(account.email, email)) ?? null
}

/**
 * Hash a password for storage. The salt is fresh per account, so two people
 * with the same password do not share a hash.
 *
 * Accents are composed first, so the hash does not depend on how the system it
 * was typed on spells them (`verifyLogin` does the other half).
 * @param {string} password
 * @returns {Promise<{ salt: string, hash: string, kdf: { N: number, r: number, p: number, keylen: number } }>}
 */
export async function hashPassword(password) {
  const salt = randomBytes(16)
  const derived = await scrypt(password.normalize('NFC'), salt, SCRYPT.keylen, SCRYPT)
  return {
    salt: salt.toString('base64'),
    hash: derived.toString('base64'),
    kdf: { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen },
  }
}

/**
 * Is this the account's password?
 *
 * Hashed with the parameters stored on the record rather than today's, so a
 * later change of cost does not lock anybody out. Compared in constant time:
 * a comparison that returns early tells an attacker how much of a guess was
 * right.
 * @param {string} password
 * @param {Account} account
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(password, account) {
  try {
    const parameters = account.kdf ?? { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen }
    const expected = Buffer.from(account.hash, 'base64')
    const derived = await scrypt(password, Buffer.from(account.salt, 'base64'), parameters.keylen, {
      N: parameters.N,
      r: parameters.r,
      p: parameters.p,
      maxmem: SCRYPT.maxmem,
    })
    if (derived.length !== expected.length) return false
    return timingSafeEqual(derived, expected)
  } catch {
    // A record with a broken salt or unusable parameters is not a password
    // that matches. Never an exception that reads as a server fault.
    return false
  }
}

/**
 * A record no password can match, hashed at the same cost as a real one.
 *
 * Its salt is fixed and its "hash" is 64 zero bytes: `verifyPassword` will
 * derive a key and fail the comparison, which is all this is for.
 */
const DECOY = {
  salt: Buffer.alloc(16).toString('base64'),
  hash: Buffer.alloc(SCRYPT.keylen).toString('base64'),
  kdf: { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen },
}

/**
 * The account this email and password belong to, or null.
 *
 * An address with no account still costs one full hash. Without that, the two
 * refusals are worded identically and take visibly different times — about
 * 90 ms against 1 — which is an oracle for which addresses have accounts, with
 * extra steps. Answering slowly is the price of answering the same.
 *
 * The password is tried as it was sent, which is how earlier versions stored
 * it, and then with its accents composed, which is how it is stored now. The
 * second try is made for an address with no account as well, for the reason
 * above.
 *
 * @param {Account[]} accounts
 * @param {string} email
 * @param {string} password
 * @returns {Promise<Account | null>}
 */
export async function verifyLogin(accounts, email, password) {
  const account = findAccount(accounts, email)
  const record = account ?? /** @type {any} */ (DECOY)
  const composed = password.normalize('NFC')
  const right =
    (await verifyPassword(password, record)) || (composed !== password && (await verifyPassword(composed, record)))
  return right ? account : null
}

/**
 * Text that is safe to print, from text that came from somewhere else.
 *
 * The device label arrives in a request header, and ends up in
 * `--list-accounts` — the one command whose whole job is to tell the truth
 * about who is signed in. A label carrying `\u001b[2K` would erase the line it
 * was printed on. Control characters are dropped rather than escaped: nothing
 * of value is ever lost, because nothing of value was ever in them.
 *
 * What nobody sees goes too. The characters that turn the direction of writing
 * round make a line read as something it does not say, and with the others two
 * names that look the same are two, or a text says something to an AI that no
 * person finds in it. Only the joiners stay, and what chooses between the forms
 * of a character: emoji are held together by them, and so are some scripts. And
 * three flags.
 *
 * @param {unknown} text
 */
export function plainText(text) {
  return String(text ?? '').replace(UNSEEN, '$1')
}

/**
 * Control characters, breaks of a line, and what Unicode says is not to be drawn.
 *
 * Before them, to be kept, the flags of England, Scotland and Wales: a black flag,
 * `gbeng`, `gbsct` or `gbwls` in letters nobody sees, and their end. There is no
 * other emoji of that kind, and with any other letters it would carry a text.
 */
const UNSEEN =
  // eslint-disable-next-line no-control-regex, no-misleading-character-class
  /(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f})|[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e00ff}\u{e01f0}-\u{e0fff}]/gu
/** The same, with what is only seen beside another character, and what is empty. */
// eslint-disable-next-line no-misleading-character-class
const EMPTY = /^[\s\u180b-\u180d\u180f\u200c\u200d\u2800\ufe00-\ufe0f\u{e0100}-\u{e01ef}]*$/u

/** Whether there is nothing in a text that somebody could read. @param {string} text */
export const isBlank = (text) => EMPTY.test(plainText(text))

/**
 * A label somebody sent along, safe to print and at most `longest` characters.
 * Empty when nothing of it can be seen.
 *
 * Cut by character, not by code unit: a label of emoji cut at eighty units was
 * stored with half a surrogate pair on the end, and the listing printed a
 * replacement mark where the last one should be. Of a flag that is cut, only the
 * black flag stays.
 * @param {unknown} text
 * @param {number} longest
 */
export function shortText(text, longest) {
  const short = plainText([...plainText(text)].slice(0, longest).join('')).trim()
  return isBlank(short) ? '' : short
}

/**
 * Refuse an address that would not survive being written down and read back.
 *
 * Not an attempt at RFC 5322 — addresses are stranger than anyone expects and
 * a strict pattern would refuse real ones. This asks only what this program
 * actually needs of the text: that it be one line, without control characters,
 * with something either side of a single `@`.
 *
 * Which sounds like tidiness and is not. `--list-accounts` prints these to a
 * terminal, and it is the command you run to see who has access. An address
 * holding a newline forges an entry in that listing; one holding `\u001b[2K`
 * erases the line it was printed on and writes a different address in its
 * place. The command that answers "who can reach my notes?" must not be
 * something an address can lie to.
 *
 * @param {string} address
 */
function assertUsableEmail(address) {
  if (address.length < 3 || address.length > 254) {
    throw new Error(`"${address}" does not look like an email address.`)
  }
  // C0 and C1 control characters, and anything that would break a line.
  if (/[\u0000-\u001f\u007f-\u009f]/.test(address)) {
    throw new Error('An email address cannot contain control characters.')
  }
  // An address copied from a web page can bring one along. It then looks like
  // the address it is not, and nobody can sign in by typing what they see.
  if (/\p{Cf}/u.test(address)) {
    throw new Error('That email address contains an invisible character. Type it instead of pasting it.')
  }
  if (/\s/.test(address)) throw new Error('An email address cannot contain spaces.')
  const at = address.indexOf('@')
  if (at <= 0 || at !== address.lastIndexOf('@') || at === address.length - 1) {
    throw new Error(`"${address}" does not look like an email address.`)
  }
}

/**
 * Refuse a password shorter than `MIN_PASSWORD_LENGTH`, counted in the form it
 * is hashed in, so an accent typed apart from its letter does not count twice.
 * @param {string} password
 */
function assertLongEnough(password) {
  if (String(password ?? '').normalize('NFC').length < MIN_PASSWORD_LENGTH) {
    throw new Error(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
}

/**
 * Create an account. The caller has already decided this is allowed — there is
 * no sign-up endpoint, only the command line.
 *
 * `beforeAdding` runs once nothing is left to refuse the account for, and one
 * that throws stops it from being made. The command line makes the folder of
 * notes there: any earlier, and a refused command left an empty folder behind.
 * @param {{ file: string, email: string, password: string, vault: string, beforeAdding?: () => Promise<void> }} details
 * @returns {Promise<Account>}
 */
export async function addAccount({ file, email, password, vault, beforeAdding }) {
  const address = String(email ?? '').trim()
  assertUsableEmail(address)
  assertLongEnough(password)
  // Hashed before the lock is taken: it is 90ms of work that needs nothing from
  // the file, and holding a lock across it would stall every other write.
  const { salt, hash, kdf } = await hashPassword(password)
  return updateAccounts(file, async (store) => {
    // Checked inside the lock, so two of these at once cannot both pass.
    if (findAccount(store.accounts, address)) throw new Error(`There is already an account for ${address}.`)
    await beforeAdding?.()
    /** @type {Account} */
    const account = {
      id: randomBytes(9).toString('base64url'),
      email: address,
      vault: resolve(vault),
      salt,
      hash,
      kdf,
      createdAt: Date.now(),
    }
    store.accounts.push(account)
    return account
  })
}

/**
 * Change an account's password, and sign out every device it was signed in on.
 *
 * Signing the devices out is the point: a password is changed because it may
 * be known, and a session that outlived it would make the change decorative.
 * @param {{ file: string, email: string, password: string }} details
 * @returns {Promise<Account>}
 */
export async function setPassword({ file, email, password }) {
  assertLongEnough(password)
  const { salt, hash, kdf } = await hashPassword(password)
  return updateAccounts(file, (store) => {
    const [account] = accountsMeant(store.accounts, email, file)
    account.salt = salt
    account.hash = hash
    account.kdf = kdf
    store.sessions = store.sessions.filter((session) => session.accountId !== account.id)
    return account
  })
}

/**
 * The accounts a command at the terminal means by `email`: every record of
 * that address, or, when there is none, the one account the listing shows as
 * it. Never empty: without either this throws.
 *
 * Earlier versions took an address with an invisible mark in it, which the
 * listing leaves out. Its owner saw the account there and was told there was
 * none. Only for these commands: signing in takes an address as it is stored.
 * @param {Account[]} accounts
 * @param {string} email
 * @param {string} file named when only a change in it can tell two apart
 * @returns {Account[]}
 */
function accountsMeant(accounts, email, file) {
  const exactly = accounts.filter((account) => sameEmail(account.email, email))
  if (exactly.length > 0) return exactly
  const shownAs = accounts.filter((account) => sameEmail(plainText(account.email), email))
  if (shownAs.length === 0) throw new Error(`There is no account for ${email}.`)
  if (shownAs.length > 1) {
    throw new Error(
      `More than one account reads as ${email}. Change the address of one of them in ${file}, then run this again.`,
    )
  }
  return shownAs
}

/**
 * Point an account at another folder of notes.
 *
 * The devices stay signed in: who may read has not changed, only where the
 * notes are, and that is asked for on every request.
 * @param {{ file: string, email: string, vault: string }} details
 * @returns {Promise<Account>}
 */
export async function setVault({ file, email, vault }) {
  return updateAccounts(file, (store) => {
    const [account] = accountsMeant(store.accounts, email, file)
    account.vault = resolve(vault)
    return account
  })
}

/**
 * Say what an account may see and change, in the place of what it might before.
 *
 * Every record of the address is given it: of a file merged from two backups
 * only the first can be signed in to, and that must not hang on which it is.
 * The devices stay signed in, and are held to it within seconds.
 * @param {{ file: string, email: string, access: import('./access.mjs').Rule[] }} details
 * @returns {Promise<Account>}
 */
export async function setAccess({ file, email, access }) {
  return updateAccounts(file, (store) => {
    const meant = accountsMeant(store.accounts, email, file)
    for (const account of meant) {
      const before = { rules: rulesOf('person', account.access), opened: account.opened }
      account.access = access
      account.opened = openedSince(before, access, 'person', Date.now())
    }
    return meant[0]
  })
}

/**
 * Remove an account, and sign out every device it was signed in on.
 *
 * Every record of the address goes. A file merged from two backups can hold
 * two, of which only the first can be signed in to: taking that one alone
 * would let the second one in.
 * @param {{ file: string, email: string }} details
 * @returns {Promise<Account>} the first of the records removed
 */
export async function removeAccount({ file, email }) {
  return updateAccounts(file, (store) => {
    const removed = accountsMeant(store.accounts, email, file)
    const ids = new Set(removed.map((account) => account.id))
    store.accounts = store.accounts.filter((account) => !removed.includes(account))
    store.sessions = store.sessions.filter((session) => !ids.has(session.accountId))
    return removed[0]
  })
}

/* ------------------------------------------------------------------ *
 * Sessions
 * ------------------------------------------------------------------ */

/**
 * The stored form of a session token: what the file holds instead of the token.
 * @param {unknown} token
 */
export function sessionId(token) {
  return createHash('sha256').update(String(token)).digest('hex')
}

/**
 * Sessions that have not expired, oldest first.
 * @param {AccountsFile} store
 * @param {number} now
 */
export function liveSessions(store, now) {
  return store.sessions.filter((session) => session.expiresAt > now)
}

/**
 * Sign a device in. Returns the token the device keeps — the only time it
 * exists outside that device.
 *
 * `account` is the record the password was found right for, and that was a
 * moment ago: hashing takes a while, and so can waiting for the file. The
 * password may have been changed since, which promises to sign every device
 * out, or the account removed. Then nothing is written and the answer is null.
 * @param {{ file: string, account: Account, device?: string, now?: number }} details
 * @returns {Promise<{ token: string, session: Session } | null>}
 */
export async function createSession({ file, account, device = 'a device', now = Date.now() }) {
  const token = randomBytes(32).toString('base64url')
  /** @type {Session} */
  const session = {
    id: sessionId(token),
    accountId: account.id,
    // A label that is blank once its control characters are gone is no label —
    // the list showed "signed in   —" with nothing before the dash.
    device: shortText(device, 80) || 'a device',
    createdAt: now,
    expiresAt: now + SESSION_DAYS * 24 * 60 * 60 * 1000,
  }
  const outcome = await updateAccounts(file, (store) => {
    const current = store.accounts.find((candidate) => candidate.id === account.id)
    if (!current || current.salt !== account.salt || current.hash !== account.hash) return UNCHANGED
    // Expired sessions are swept here rather than on a timer: this is the only
    // moment the file is being rewritten anyway.
    const live = liveSessions(store, now)
    const own = live.filter((existing) => existing.accountId === account.id)
    const dropped = new Set(own.slice(0, Math.max(0, own.length - (MAX_SESSIONS_PER_ACCOUNT - 1))))
    store.sessions = [...live.filter((existing) => !dropped.has(existing)), session]
    return true
  })
  return outcome === UNCHANGED ? null : { token, session }
}

/**
 * The account a session token belongs to, with that session, or null.
 *
 * Takes the store it was handed rather than reading the file: this runs on
 * every request, and reading and parsing a file per request would be a poor
 * way to spend a save.
 * @param {AccountsFile} store
 * @param {string} token
 * @param {number} [now]
 * @returns {{ account: Account, session: Session } | null}
 */
export function signedInWith(store, token, now = Date.now()) {
  if (typeof token !== 'string' || token === '') return null
  const id = sessionId(token)
  const session = store.sessions.find((candidate) => candidate.id === id)
  if (!session || session.expiresAt <= now) return null
  // The id is the only link between a session and an account, so two accounts
  // carrying one id make that link unreadable — and picking the first is a
  // guess about whose notes these are. Measured on a hand-edited file: an
  // account signed in with its own password, was told it had opened its own
  // vault, and was served somebody else's notes, silently. There is no answer
  // here that is better than none.
  const owners = store.accounts.filter((account) => account.id === session.accountId)
  return owners.length === 1 ? { account: owners[0], session } : null
}

/**
 * The account a session token belongs to, or null.
 * @param {AccountsFile} store
 * @param {string} token
 * @param {number} [now]
 * @returns {Account | null}
 */
export function accountForSession(store, token, now = Date.now()) {
  return signedInWith(store, token, now)?.account ?? null
}

/**
 * What is wrong with an accounts file, if anything, said per account.
 *
 * Nothing here writes these; `addAccount` refuses a second account for one
 * address, and ids are random. They come from a file edited by hand, or two
 * backups merged — and both leave an account that does not work in a way the
 * listing showed as working.
 *
 * @param {Account[]} accounts
 * @returns {Map<number, string>} index in `accounts` to what is wrong with it
 */
export function accountProblems(accounts) {
  /** @type {Map<number, string>} */
  const problems = new Map()
  /** @type {Map<string, number>} */
  const addresses = new Map()
  /** @type {Map<string, number[]>} */
  const ids = new Map()

  accounts.forEach((account, index) => {
    const folded = foldEmail(account?.email)
    if (addresses.has(folded)) {
      problems.set(index, 'another account already has this address, so this one can never be signed in to')
    } else {
      addresses.set(folded, index)
    }
    const id = String(account?.id ?? '')
    ids.set(id, [...(ids.get(id) ?? []), index])
  })

  for (const shared of ids.values()) {
    if (shared.length < 2) continue
    for (const index of shared) {
      // Said for every one of them: none of these can be signed in to, and
      // which of them a session was meant for is exactly what has been lost.
      problems.set(index, 'this account shares its id with another, so no device can sign in to either')
    }
  }
  return problems
}

/**
 * Sign one device out.
 * @param {{ file: string, token: string }} details
 * @returns {Promise<boolean>} whether there was a session to end
 */
export async function revokeSession({ file, token }) {
  const id = sessionId(token)
  const outcome = await updateAccounts(file, (store) => {
    const before = store.sessions.length
    store.sessions = store.sessions.filter((session) => session.id !== id)
    // Nothing matched, so nothing is written. This is reachable without
    // credentials, and a token nobody has ever held must not cost a write.
    return store.sessions.length === before ? UNCHANGED : true
  })
  return outcome !== UNCHANGED
}

/* ------------------------------------------------------------------ *
 * Slowing down a password guesser
 * ------------------------------------------------------------------ */

/**
 * How many keys the limiter will remember at once. Ten thousand is far more
 * than a household of people mistyping passwords and far less than a way to
 * spend the server's memory.
 */
const MAX_KEYS = 10_000
/** Failures allowed before the wait starts growing. */
const FREE_ATTEMPTS = 5
/** The wait doubles per failure past that, up to this. */
const MAX_DELAY_MS = 15 * 60 * 1000
/** A quiet spell this long forgets a run of failures. */
const FORGET_AFTER_MS = 60 * 60 * 1000

/**
 * A count of recent failures per key, and how long that key must wait.
 *
 * The token the server has always used cannot be guessed; a password can, and
 * anyone on the same Wi-Fi can reach the port. This is what stands between a
 * weak password and a script — in memory, because a restart losing the
 * counters is a smaller problem than a file rewritten on every failed login.
 */
export function createAttemptLimiter({
  freeAttempts = FREE_ATTEMPTS,
  maxDelayMs = MAX_DELAY_MS,
  forgetAfterMs = FORGET_AFTER_MS,
  maxKeys = MAX_KEYS,
} = {}) {
  /** @type {Map<string, { failures: number, last: number }>} */
  const seen = new Map()

  /**
   * Keep the map from becoming somewhere an anonymous caller can put things.
   *
   * Every attempt names its own key — an email typed into the request — so
   * without this, a run of logins for made-up addresses grows this map for as
   * long as it is fed. Expired entries go first; if that is not enough, the
   * least recently touched go, which is exactly the run nobody is still making.
   */
  /** @param {number} now @param {string} except the key just counted, which is never evicted */
  const prune = (now, except) => {
    for (const [key, record] of seen) {
      notAhead(record, now)
      if (now - record.last > forgetAfterMs) seen.delete(key)
    }
    // Map iterates in insertion order and `fail` re-inserts, so the front is
    // the least recently touched.
    //
    // Not any key, though: a key that is serving a lock-out is the one the
    // cap must not give up. Measured with the cap at 50 — lock a target out
    // for 64 s, then fail 60 made-up addresses once each, and the target's
    // wait was 0: its record had been evicted to make room, and the five free
    // guesses were back. At the real cap that is ten thousand requests, each
    // paying a hash, to buy five more guesses at one account — dear from one
    // address, which its own limiter shuts, and cheap from many. So the run
    // of fresh keys evicts fresh keys. Only when every key held is serving a
    // lock-out does the oldest of those go, which is what keeps this a cap.
    //
    // Never the key that was just counted, though. With the map full of
    // locked-out keys it was the one unlocked key, and so the one evicted —
    // on every attempt, so it never accumulated a count and never locked out.
    // Sixty thousand requests to fill the map that way, and then guesses at
    // one account were free of this limiter for as long as the fill lasted.
    if (seen.size <= maxKeys) return
    for (const [key, record] of seen) {
      if (seen.size <= maxKeys) return
      if (key === except) continue
      if (record.failures > freeAttempts && lockedUntil(record) > now) continue
      seen.delete(key)
    }
    for (const key of seen.keys()) {
      if (seen.size <= maxKeys) return
      if (key !== except) seen.delete(key)
    }
  }

  /**
   * A record from after `now` was made before the clock was set back. It is
   * taken as made now: its wait is then the ordinary one from here on, where
   * it used to be as long as the clock had moved.
   * @param {{ last: number }} record
   * @param {number} now
   */
  const notAhead = (record, now) => {
    if (record.last > now) record.last = now
  }

  /**
   * When `record`'s current wait, if any, is over.
   * @param {{ failures: number, last: number }} record
   */
  const lockedUntil = (record) => {
    if (record.failures <= freeAttempts) return 0
    return record.last + Math.min(maxDelayMs, 1000 * 2 ** (record.failures - freeAttempts - 1))
  }

  /**
   * How long `key` must wait before another attempt is worth making.
   * @param {string} key
   * @param {number} now
   */
  const retryAfterMs = (key, now) => {
    const record = seen.get(key)
    if (!record) return 0
    notAhead(record, now)
    if (now - record.last > forgetAfterMs) {
      seen.delete(key)
      return 0
    }
    return Math.max(0, lockedUntil(record) - now)
  }

  return {
    /**
     * @param {string} key
     * @param {number} [now]
     * @returns {number} milliseconds to wait, 0 when the attempt may proceed
     */
    retryAfter(key, now = Date.now()) {
      return retryAfterMs(key, now)
    },
    /**
     * Count one attempt against `key`.
     *
     * Called when an attempt *starts*, not when it turns out to have failed.
     * Checking the count and then spending 90ms on a hash before recording
     * anything is a check-then-act race, and a burst of concurrent requests
     * all pass the check together — which is not a slower attack, it is no
     * limit at all. Counting first makes concurrency count against the
     * attacker rather than for them; `succeed` clears the run afterwards.
     */
    /** @param {string} key @param {number} [now] */
    fail(key, now = Date.now()) {
      const record = seen.get(key)
      // Delete before setting, so the re-insert moves this key to the back of
      // the map's order and `prune` can read that order as recency.
      seen.delete(key)
      if (!record || now - record.last > forgetAfterMs) seen.set(key, { failures: 1, last: now })
      else seen.set(key, { failures: record.failures + 1, last: now })
      prune(now, key)
    },
    /**
     * A password that worked clears the run — the person is who they said.
     * @param {string} key
     */
    succeed(key) {
      seen.delete(key)
    },
    get size() {
      return seen.size
    },
  }
}
