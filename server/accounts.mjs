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
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'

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
    throw new Error(`${file} is not valid JSON. Move it aside to start over, or repair it — it holds every account.`)
  }
  const accounts = Array.isArray(parsed?.accounts) ? parsed.accounts : []
  const sessions = Array.isArray(parsed?.sessions) ? parsed.sessions : []
  const usable = { accounts: accounts.filter(isRecord), sessions: sessions.filter(isRecord) }
  return {
    ...usable,
    unreadable: accounts.length - usable.accounts.length + (sessions.length - usable.sessions.length),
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
  // 0700 on a folder this server creates for its own secrets: the file inside
  // is 0600, but a folder anyone can walk into is what turns a moment of a
  // loose file into a read of it. Only what is created here — an existing
  // folder keeps the mode its owner chose.
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`
  const body = `${JSON.stringify({ accounts: store.accounts, sessions: store.sessions }, null, 2)}\n`
  await writeFile(temporary, body, { mode: 0o600 })
  await rename(temporary, file)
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
 * @template T
 * @param {string} file
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
async function withFileLock(file, work) {
  const lock = `${file}.lock`
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + LOCK_WAIT_MS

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
      if (Date.now() > deadline) {
        throw new Error(`Could not get exclusive access to ${file}: ${lock} has been held for too long.`)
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
  const key = resolve(file)
  const previous = inProcess.get(key) ?? Promise.resolve()
  const run = previous
    .catch(() => {})
    .then(() =>
      withFileLock(file, async () => {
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
      }),
    )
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
 * Emails differ only by case as often as by accident; compare them folded.
 * @param {unknown} a
 * @param {unknown} b
 */
export function sameEmail(a, b) {
  return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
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
 * @param {string} password
 * @returns {Promise<{ salt: string, hash: string, kdf: { N: number, r: number, p: number, keylen: number } }>}
 */
export async function hashPassword(password) {
  const salt = randomBytes(16)
  const derived = await scrypt(password, salt, SCRYPT.keylen, SCRYPT)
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
 * @param {Account[]} accounts
 * @param {string} email
 * @param {string} password
 * @returns {Promise<Account | null>}
 */
export async function verifyLogin(accounts, email, password) {
  const account = findAccount(accounts, email)
  if (!account) {
    await verifyPassword(password, /** @type {any} */ (DECOY))
    return null
  }
  return (await verifyPassword(password, account)) ? account : null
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
 * @param {unknown} text
 */
export function plainText(text) {
  // eslint-disable-next-line no-control-regex
  return String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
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
  if (/\s/.test(address)) throw new Error('An email address cannot contain spaces.')
  const at = address.indexOf('@')
  if (at <= 0 || at !== address.lastIndexOf('@') || at === address.length - 1) {
    throw new Error(`"${address}" does not look like an email address.`)
  }
}

/**
 * Create an account. The caller has already decided this is allowed — there is
 * no sign-up endpoint, only the command line.
 * @param {{ file: string, email: string, password: string, vault: string }} details
 * @returns {Promise<Account>}
 */
export async function addAccount({ file, email, password, vault }) {
  const address = String(email ?? '').trim()
  assertUsableEmail(address)
  if (String(password ?? '').length < MIN_PASSWORD_LENGTH) {
    throw new Error(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
  // Hashed before the lock is taken: it is 90ms of work that needs nothing from
  // the file, and holding a lock across it would stall every other write.
  const { salt, hash, kdf } = await hashPassword(password)
  return updateAccounts(file, (store) => {
    // Checked inside the lock, so two of these at once cannot both pass.
    if (findAccount(store.accounts, address)) throw new Error(`There is already an account for ${address}.`)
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
  if (String(password ?? '').length < MIN_PASSWORD_LENGTH) {
    throw new Error(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
  const { salt, hash, kdf } = await hashPassword(password)
  return updateAccounts(file, (store) => {
    const account = findAccount(store.accounts, email)
    if (!account) throw new Error(`There is no account for ${email}.`)
    account.salt = salt
    account.hash = hash
    account.kdf = kdf
    store.sessions = store.sessions.filter((session) => session.accountId !== account.id)
    return account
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
 * @param {{ file: string, account: Account, device?: string, now?: number }} details
 * @returns {Promise<{ token: string, session: Session }>}
 */
export async function createSession({ file, account, device = 'a device', now = Date.now() }) {
  const token = randomBytes(32).toString('base64url')
  /** @type {Session} */
  const session = {
    id: sessionId(token),
    accountId: account.id,
    // Cut by character, not by code unit: a label of emoji cut at eighty
    // units was stored with half a surrogate pair on the end, and the listing
    // printed a replacement mark where the last one should be. A label that
    // is blank once its control characters are gone is no label — the list
    // showed "signed in   —" with nothing before the dash.
    device: [...plainText(device)].slice(0, 80).join('').trim() || 'a device',
    createdAt: now,
    expiresAt: now + SESSION_DAYS * 24 * 60 * 60 * 1000,
  }
  await updateAccounts(file, (store) => {
    // Expired sessions are swept here rather than on a timer: this is the only
    // moment the file is being rewritten anyway.
    const live = liveSessions(store, now)
    const own = live.filter((existing) => existing.accountId === account.id)
    const dropped = new Set(own.slice(0, Math.max(0, own.length - (MAX_SESSIONS_PER_ACCOUNT - 1))))
    store.sessions = [...live.filter((existing) => !dropped.has(existing)), session]
  })
  return { token, session }
}

/**
 * The account a session token belongs to, or null.
 *
 * Takes the store it was handed rather than reading the file: this runs on
 * every request, and reading and parsing a file per request would be a poor
 * way to spend a save.
 * @param {AccountsFile} store
 * @param {string} token
 * @param {number} [now]
 * @returns {Account | null}
 */
export function accountForSession(store, token, now = Date.now()) {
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
  return owners.length === 1 ? owners[0] : null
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
    const folded = String(account?.email ?? '').trim().toLowerCase()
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
