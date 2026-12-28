// @ts-check
/**
 * Every filesystem operation the sync server performs, and the only place that
 * touches disk.
 *
 * Two rules hold throughout:
 *  - a request can never escape the vault directory, however the path is spelled;
 *  - a write either replaces a file completely or leaves the old one untouched,
 *    so a dropped connection cannot truncate somebody's note.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

/** Prefix for the scratch file an atomic write moves into place. */
/**
 * Gives a new file the group, owner and mode of the one it takes the place of.
 * Each alone: anyone may give a file to a group of theirs, and only root to a
 * user. Some disks know none of them, which is no reason to refuse a save.
 * @param {import('node:fs/promises').FileHandle} handle
 * @param {import('node:fs').Stats} old
 */
async function takeAfter(handle, old) {
  const now = await handle.stat()
  let mode = old.mode & 0o777
  if (now.gid !== old.gid) {
    await handle.chown(-1, old.gid).catch(() => {
      // What the group could do was not meant for this other one.
      mode = (mode & 0o707) | ((mode & 0o007) << 3)
    })
  }
  if (now.uid !== old.uid) await handle.chown(old.uid, -1).catch(() => {})
  if ((now.mode & 0o777) !== mode) await handle.chmod(mode).catch(() => {})
}

export const TEMP_PREFIX = '.spacelink-tmp-'

/** Directories never walked, watched, written to, or served, at any depth. */
// `.spacefore` is the old name of this app's own folder, kept beside the new
// one: a vault that has been synced before may still hold it, and a folder that
// stopped being skipped would start being served as notes.
const SKIP_DIRECTORIES = new Set([
  '.git',
  '.obsidian',
  '.spacelink',
  '.spacefore',
  'node_modules',
  '.trash',
  '.DS_Store',
])

/**
 * Heavy system folders that never hold notes, skipped only directly inside the
 * vault. Pointing a vault at a whole home folder or a disk is only usable if
 * the walk does not descend into them: `Library` alone (caches, DerivedData,
 * application support) is larger than most people's entire document tree, and
 * `Applications` is bundles.
 *
 * Only at the top, because that is the only place the system puts them. One
 * level down the same names are ordinary note folders — `Reading/Library` for
 * book notes, `Work/Applications` for job applications — and skipping them at
 * every depth dropped those notes from every device without a word, and
 * refused new ones with a 400.
 */
const SKIP_TOP_LEVEL_DIRECTORIES = new Set(['Library', 'Applications'])

/**
 * Package folders that hold a media library's thousands of internal files.
 * They are never notes, and any one of them (a Photos library especially) is
 * large enough on its own to make a whole-home or whole-disk vault hang. Their
 * names end in a known extension but do not start with a dot, so the dot-file
 * rule does not already exclude them.
 */
const SKIP_DIRECTORY_PATTERN =
  /\.(photoslibrary|photolibrary|aplibrary|migratedaplibrary|musiclibrary|tvlibrary|imovielibrary|theater|fcpbundle|logicx|band)$/i

/**
 * Whether the walk, the watcher and the file API all leave `name` alone.
 * @param {string} name one path segment
 * @param {boolean} topLevel whether it sits directly inside the vault
 */
export function isSkippedDirectory(name, topLevel) {
  const folded = foldName(name)
  return SKIP_FOLDED.has(folded) || SKIP_DIRECTORY_PATTERN.test(folded) || (topLevel && SKIP_TOP_LEVEL_FOLDED.has(folded))
}

/**
 * A name as a case-insensitive disk compares it, near enough for the skip
 * rules: every letter in lower case, and a letter whose upper case is plain
 * ASCII taken as that letter (ſ is s and ı is i, as NTFS sees them).
 *
 * APFS and NTFS treat `library` and `Library` as one folder, so comparing the
 * skipped names exactly let `library/LaunchAgents` through on a Mac whose
 * vault is the home folder, and `Node_Modules/` past the folder rule. On a
 * case-sensitive disk this only refuses spellings nobody syncs.
 *
 * @param {string} name
 */
export function foldName(name) {
  let folded = ''
  for (const character of name) {
    const upper = character.toUpperCase()
    folded += upper.length === 1 && upper.charCodeAt(0) < 128 ? upper.toLowerCase() : character.toLowerCase()
  }
  return folded
}

const SKIP_FOLDED = new Set([...SKIP_DIRECTORIES].map(foldName))
const SKIP_TOP_LEVEL_FOLDED = new Set([...SKIP_TOP_LEVEL_DIRECTORIES].map(foldName))

/**
 * The error a path the disk itself refuses becomes, or null for any other.
 *
 * A name longer than the filesystem allows (255 bytes is about 85 CJK
 * characters), a path past the system's limit, and a file and a folder of the
 * same name created at the same moment by two devices are the caller's
 * mistake or an ordinary race — not a fault in the server. Left alone they
 * reached the device as a bare 500, "Something went wrong.", which says
 * nothing a person can act on.
 *
 * @param {any} error
 * @param {string} rel
 */
function pathRefusal(error, rel) {
  if (error?.code === 'ENAMETOOLONG') {
    return new VaultPathError('That path, or a name in it, is too long for the disk the vault is on.')
  }
  if (error?.code === 'EISDIR') return new VaultPathError(`"${rel}" is a folder, not a file.`)
  if (error?.code === 'ENOTDIR') {
    return new VaultPathError(`"${rel}" cannot be created: a file sits where one of its folders would be.`)
  }
  return null
}

/**
 * Make a folder, and the ones above it that are missing.
 *
 * Not `mkdir` with `recursive`, which goes round for ever in a folder that is
 * there and answers that it is not when one is made in it: `/proc`, or a place
 * where drives are mounted on demand and this one is away. A command then held
 * the accounts file, and a server its launcher, for as long as it was left
 * running.
 * @param {string} path
 * @param {{ mode?: number, below?: string }} [options] the mode of every
 *   folder made, and a folder above `path` that is never made itself
 * @returns {Promise<boolean>} whether there was anything to make
 */
export async function makeFolder(path, { mode, below } = {}) {
  try {
    return await makeOneFolder(path, mode)
  } catch (error) {
    const above = dirname(path)
    if (error?.code !== 'ENOENT' || above === path || above === below) throw error
    await makeFolder(above, { mode, below })
    // Tried once more and no further: what fails now stays that way.
    return makeOneFolder(path, mode)
  }
}

/**
 * @param {string} path
 * @param {number} [mode]
 * @returns {Promise<boolean>} false when it is there already, which two saves
 *   into one new folder at the same moment both have to live with
 */
async function makeOneFolder(path, mode) {
  try {
    await mkdir(path, { mode })
    return true
  } catch (error) {
    // Something has that name. For a link that leads nowhere, or round in a
    // circle, `stat` says so; that it exists would help nobody. The root of a
    // disk is not called there everywhere (EISDIR on macOS).
    if ((error?.code === 'EEXIST' || error?.code === 'EISDIR') && (await stat(path)).isDirectory()) return false
    throw error
  }
}

/**
 * A file's bytes and its size and mtime, through one open handle.
 *
 * Reading and stat-ing by path are two lookups, and an atomic save that lands
 * between them swaps the file underneath: the bytes come from the old version
 * and the size and mtime from the new one. Remembered together, that pairing
 * outlives the race — every later listing trusts the new size and mtime and
 * reports the old version's hash beside the new text, and a device that saves
 * on top of exactly what it was given gets a 409. One handle is one inode, so
 * the three always describe the same bytes.
 *
 * @param {string} absolute
 * @returns {Promise<{ body: Buffer, info: import('node:fs').Stats }>}
 */
async function readWithStats(absolute) {
  const handle = await open(absolute, 'r')
  try {
    const info = await handle.stat()
    const body = await handle.readFile()
    return { body, info }
  } finally {
    await handle.close()
  }
}

/** The most `readFile` reads. What nobody could be shown has no hash either. */
const MAX_READ_BYTES = 2 ** 31 - 1

/**
 * The hash of the bytes of a file, which are not held: it may be a film.
 * @param {string} absolute
 */
async function hashOnDisk(absolute) {
  const { size } = await stat(absolute)
  if (size > MAX_READ_BYTES) throw Object.assign(new Error(`${absolute} is too large`), { code: 'ERR_FS_FILE_TOO_LARGE' })
  const hash = createHash('sha256')
  for await (const part of createReadStream(absolute)) hash.update(part)
  return hash.digest('hex')
}

/**
 * What a file holds, as the history takes it: read, unless it is too big for
 * its text to be kept.
 * @param {string} absolute
 */
async function readToKeep(absolute) {
  const found = await stat(absolute)
  if (!found.isFile()) throw Object.assign(new Error(`${absolute} is not a file`), { code: 'EISDIR' })
  if (found.size > MAX_KEPT_BYTES) return versionOf('', null, found.size)
  const { body } = await readWithStats(absolute)
  return versionOf(hashOf(body), body, body.length)
}

/** @typedef {{ path: string, size: number, mtime: number, hash: string, isMarkdown: boolean }} VaultEntry */
/** @typedef {import('./history.mjs').By} By */
/** @typedef {import('./history.mjs').Entry} Entry */
/** @typedef {import('./history.mjs').Change} Change */
/** @typedef {import('./history.mjs').History} History */
/** @typedef {import('./proposals.mjs').Proposal} Proposal */
/**
 * What became of a suggestion here: the one a change was kept as and not made,
 * or the one it accepted.
 * @typedef {{ suggested?: { proposal: Proposal, isNew: boolean }, accepted?: Proposal }} Suggestions
 */
/**
 * What `History.prepare` gives, or null when there is none. `late` is still to
 * come: it was not waited for.
 * @typedef {{ entry?: Entry | null, late?: Promise<import('./history.mjs').Token> } | null} Prepared
 */

export class VaultPathError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message)
    this.name = 'VaultPathError'
    this.status = 400
  }
}

export class VaultNotFoundError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message)
    this.name = 'VaultNotFoundError'
    this.status = 404
  }
}

/**
 * The vault's own folder is not there.
 *
 * Its own class because the honest answer differs from every other failure
 * here: a missing *note* is a 404 the app can act on, while a missing *vault*
 * means nothing the app is showing can be trusted. 503, because it is very
 * often temporary — an unmounted drive, a folder being moved — and the app
 * should come back rather than conclude anything.
 */
export class VaultUnreachableError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message)
    this.name = 'VaultUnreachableError'
    this.status = 503
  }
}

const ROOT_NOT_A_FOLDER = 'The path this vault points at is not a folder.'
export const ROOT_MISSING =
  'The folder this vault lives in is not there. It may have been moved or renamed, or its drive may not be mounted.'

export class VaultConflictError extends Error {
  /**
   * @param {string} message
   * @param {string} currentHash
   */
  constructor(message, currentHash) {
    super(message)
    this.name = 'VaultConflictError'
    this.status = 409
    this.currentHash = currentHash
  }
}

/** The history of a change could not be kept, and it was an AI's: it is not made. */
class HistoryError extends Error {
  /** @param {any} error why */
  constructor(error) {
    super(`The change was not saved, because its history could not be kept. (${error?.code ?? 'unknown'})`)
    this.name = 'HistoryError'
    this.status = 503
  }
}

/** The history did not answer in time; `late` is the answer, which may still come. */
class HistoryLateError extends Error {
  /** @param {Promise<any> | null} late */
  constructor(late) {
    super('it does not answer')
    this.name = 'HistoryLateError'
    this.code = 'ETIMEDOUT'
    this.late = late
  }
}

/** What is said of a suggestion that is not there, or that may not be seen. */
export const NO_SUGGESTION = 'There is no such suggestion.'

/** @param {string | undefined} result what became of it already */
export const settledAlready = (result) =>
  Object.assign(new Error(`That suggestion was already ${result}.`), { name: 'SettledError', status: 409 })

/** @param {string | Buffer} content */
export function hashOf(content) {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * The hash a listing gives an attachment: of its size and mtime, not its bytes.
 * @param {import('node:fs').Stats} info
 */
export function attachmentHash(info) {
  return hashOf(`${info.size}:${Math.round(info.mtimeMs)}`)
}

/** The biggest file the API takes, and the biggest attachment read to be told apart. */
export const MAX_FILE_BYTES = 32 * 1024 * 1024

/**
 * How long somebody's typing waits for its history. The disk has just taken the
 * text itself, so it is awake, and this is some milliseconds. But a network
 * drive that was mounted anew can leave a call without an answer for ever, and
 * the save waited for it, with every save of that file after it.
 */
const TYPING_WAITS_MS = 3_000
/** How long whoever cannot do without an answer waits for it. */
const OTHERS_WAIT_MS = 10_000

/** The biggest file whose text from before a change is kept. */
export const MAX_KEPT_BYTES = 8 * 1024 * 1024

/**
 * A version of a file as the history takes it.
 * @param {string} hash of its bytes, or '' when nobody read them
 * @param {Buffer | null} body
 * @param {number} size
 */
function versionOf(hash, body, size) {
  return { hash, body: size > MAX_KEPT_BYTES ? null : body, size }
}

/**
 * Whether a file goes by its `attachmentHash` wherever it changes, too. A
 * recording of a few GiB takes seconds to read, every time it changes, and
 * everything else in the vault waited its turn behind that.
 * @param {string} rel
 * @param {import('node:fs').Stats} info
 */
export function tooBigToRead(rel, info) {
  return info.size > MAX_FILE_BYTES && !/\.md$/i.test(rel)
}

/**
 * One promise per file, for whatever is running against it, under the file's
 * real path (`VaultStore.serialized`).
 *
 * One table for the whole process, not one per store. Two accounts can have
 * folders inside one another, or a folder and a link to it: that is two stores
 * and one file, and with a table each, two devices saving it at the same
 * moment were both let through.
 * @type {Map<string, Promise<void>>}
 */
const locks = new Map()

/**
 * What is at a place, and whether the disk says that nothing is. One that
 * cannot be seen just now is not gone.
 * @param {string} absolute
 */
async function lookFor(absolute) {
  let isGone = false
  const info = await stat(absolute).catch((error) => {
    isGone = error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
    return null
  })
  return { info, isGone }
}

/**
 * A vault-relative path, normalised to POSIX and proven to stay inside the root.
 *
 * Rejecting `..` textually is not enough — on a case-insensitive filesystem, or
 * through a symlink, a path can still resolve outside. The resolved path is
 * compared against the resolved root, which is the only check that holds.
 */
export class VaultStore {
  /** @param {string} root */
  constructor(root) {
    this.root = resolve(root)
    /**
     * Content hashes, keyed by absolute path.
     *
     * A listing has to report a hash per file, and computing one means reading
     * the file — so an unguarded `list()` reads the entire vault every time a
     * device asks what has changed. Size and mtime together are what every
     * backup tool in existence uses to decide a file is unchanged, and they are
     * free: `readdir` has already returned the entry. A file whose size and
     * mtime both match keeps its remembered hash and is not read again.
     *
     * The cost of being wrong is bounded: a file edited within the same
     * millisecond, to exactly the same length, would keep a stale hash — and
     * the watcher would still announce the change, so a device refetches it.
     * @type {Map<string, { size: number, mtimeMs: number, hash: string }>}
     */
    this.hashes = new Map()
    /**
     * Told what a write, delete or rename is about to put on disk — the
     * vault-relative path and the hash it will hold, `''` for gone — just
     * before the change lands.
     *
     * The server's watcher sees every change this store makes, and drops the
     * ones it was told about as echoes of an API call the server has already
     * announced with the device that made it. Telling it afterwards was a race
     * the watcher could win: the rename is visible to `fs.watch` at once, the
     * request handler only once its awaits come back, and under load — a
     * hundred devices — the watcher got there first and announced the save a
     * second time with no origin, so the writer was told its own save came
     * from elsewhere.
     * @type {((path: string, hash: string) => void) | null}
     */
    this.beforeChange = null
    /**
     * Told the same once that change has landed, or has failed to: from then
     * on, what the disk holds instead is newer than it.
     * @type {((path: string, hash: string) => void) | null}
     */
    this.afterChange = null
    /**
     * Where each change is written down before it is made (`prepare`). Null for
     * a store nobody keeps the history of.
     * @type {History | null}
     */
    this.history = null
    /**
     * How many changes the history was told of and has not answered yet, that
     * nobody waits for any more. While there is one it is not told of others,
     * which would wait for the same drive.
     */
    this.overdue = 0
    /** Whether it has been said that the history could not be kept. */
    this.saidUnkept = false
  }

  /**
   * Ask the history something, and wait at most this long for the answer.
   * @template T
   * @param {number} most in milliseconds
   * @param {(history: History) => Promise<T>} question
   * @returns {Promise<T>}
   */
  async askHistory(most, question) {
    const history = this.history
    if (!history || this.overdue > 0) throw new HistoryLateError(null)
    const answer = question(history)
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer
    /** @type {Promise<never>} */
    const tooLate = new Promise((_, refuse) => {
      timer = setTimeout(() => refuse(new HistoryLateError(answer)), most)
    })
    return Promise.race([answer, tooLate]).finally(() => clearTimeout(timer))
  }

  /**
   * What the history says to somebody who asks to read it.
   * @template T
   * @param {(history: History) => Promise<T>} question
   * @returns {Promise<T>}
   */
  async readHistory(question) {
    return this.askHistory(OTHERS_WAIT_MS, question).catch((error) => {
      throw error instanceof HistoryLateError ? new VaultUnreachableError(ROOT_MISSING) : error
    })
  }

  /**
   * Whether a PC with an older program looks after this folder too (`older` in
   * the history). Nobody waits for it: what cannot be told is not said.
   */
  async historyOlder() {
    return this.askHistory(TYPING_WAITS_MS, (history) => history.older()).catch(() => false)
  }

  /** Whether the history is kept, as `/api/vault` says it. */
  historyWorking() {
    const said = this.history?.working()
    if (!said || this.overdue === 0) return said
    return { ...said, working: false, problem: 'History cannot be kept (ETIMEDOUT). Notes are saved as usual; AI changes are refused.' }
  }

  /**
   * Write a change down, with the texts from before and after, while the file
   * is held and before anything is done to it.
   *
   * A person's change is made whatever becomes of this: nothing they typed may
   * be lost because its history could not be kept. An AI's is refused then, so
   * that every change of one can be undone.
   * @param {Change} change
   * @param {By} [by] left out when nobody asked who it was
   * @returns {Promise<Prepared>}
   */
  async prepare(change, by) {
    if (!this.history || !by) return null
    const person = by.actor.kind === 'person'
    try {
      return await this.askHistory(person ? TYPING_WAITS_MS : OTHERS_WAIT_MS, async (history) => history.prepare(change, by))
    } catch (error) {
      const late = this.countLate(error)
      if (!person) {
        await this.takeBack(late && { late })
        throw typeof error?.status === 'number' ? error : new HistoryError(error)
      }
      if (!this.saidUnkept) {
        this.saidUnkept = true
        process.stderr.write(`SpaceLink: the history of a change could not be kept (${error?.message ?? error}). It was made as usual.\n`)
      }
      return late && { entry: null, late }
    }
  }

  /**
   * Count an answer nobody waits for any more until it comes.
   * @param {any} error
   * @returns {Promise<any> | null} that answer
   */
  countLate(error) {
    const late = error instanceof HistoryLateError ? error.late : null
    if (late) {
      this.overdue += 1
      const answered = () => void (this.overdue -= 1)
      void late.then(answered, answered)
    }
    return late
  }

  /**
   * Ask about the suggestions something that writes, with the file held.
   * @template T
   * @param {(proposals: import('./proposals.mjs').Proposals) => Promise<T>} question
   * @param {string} refusal what is said when no answer comes
   * @param {(answer: T, proposals: import('./proposals.mjs').Proposals) => Promise<unknown> | undefined} takeBack
   *   makes good what an answer that came too late has done: whoever asked was
   *   told that it was not
   * @returns {Promise<T>}
   */
  async askProposals(question, refusal, takeBack) {
    try {
      return await this.askHistory(OTHERS_WAIT_MS, async ({ proposals }) => question(proposals))
    } catch (error) {
      if (typeof error?.status === 'number') throw error
      const proposals = this.history?.proposals
      if (proposals) void this.countLate(error)?.then((answer) => takeBack(answer, proposals)).catch(() => {})
      throw Object.assign(new Error(refusal), { status: 503 })
    }
  }

  /**
   * Keep a change for a person to decide on. Everything that would refuse the
   * change itself was asked before.
   * @param {Change} change
   * @param {By} by
   */
  suggest(change, by) {
    return this.askProposals(
      (proposals) => proposals.keep(change, by),
      'The suggestion could not be kept, and nothing was changed.',
      ({ proposal, isNew }, proposals) => (isNew ? proposals.settle(proposal.id, { result: 'withdrawn', by: by.actor }) : undefined),
    )
  }

  /**
   * Refuse to accept a suggestion that was settled already. That is asked before
   * what the file holds: after a first accept that has always changed.
   * @param {By} [by]
   * @param {boolean} [again] whether one that was accepted may be accepted again,
   *   since the file is as it would be then: an answer was lost
   */
  async refuseSettled(by, again = false) {
    if (!by?.accepts) return
    const { proposal: id } = by.accepts
    const proposal = await this.readHistory((history) => history.proposals.find(id))
    if (!proposal) throw new VaultNotFoundError(NO_SUGGESTION)
    if (proposal.state === 'settled' && !(again && proposal.result === 'accepted')) throw settledAlready(proposal.result)
    return proposal
  }

  /**
   * Settle the suggestion a change accepts, just before that is made: of two
   * who accept it at once, one makes it.
   * @param {By} by
   * @param {Prepared} [prepared] left out when there is nothing to change
   * @returns {Promise<Proposal | undefined>} it, when this settled it
   */
  async accept({ accepts }, prepared) {
    if (!accepts) return
    const entry = prepared?.entry?.id
    const answer = await this.askProposals(
      (proposals) => proposals.settle(accepts.proposal, { result: 'accepted', by: accepts.by, entry }),
      'The suggestion could not be settled, and nothing was changed. (ETIMEDOUT)',
      (late, proposals) => (late && !late.already && prepared !== undefined ? proposals.reopen(accepts.proposal, entry) : undefined),
    )
    if (answer && !answer.already) return answer.proposal
    // Nothing had to be changed: then whoever settled it is no reason to refuse.
    if (prepared === undefined) return
    throw answer ? settledAlready(answer.proposal.result) : new VaultNotFoundError(NO_SUGGESTION)
  }

  /**
   * Turn a suggestion down, or take it back.
   * @param {string} id
   * @param {import('./proposals.mjs').Decision} decision
   * @returns {Promise<Proposal>}
   */
  async settle(id, decision) {
    const answer = await this.askProposals(
      (proposals) => proposals.settle(id, decision),
      'The suggestion could not be settled, and nothing was changed. (ETIMEDOUT)',
      // Nothing was lost by it: the next to ask is told that it is settled.
      () => undefined,
    )
    if (!answer) throw new VaultNotFoundError(NO_SUGGESTION)
    if (answer.already) throw settledAlready(answer.proposal.result)
    return answer.proposal
  }

  /**
   * Write a change down, and settle the suggestion it accepts.
   * @param {Change} change
   * @param {By} [by]
   */
  async prepareAccepted(change, by) {
    const prepared = await this.prepare(change, by)
    try {
      return { prepared, accepted: by?.accepts ? await this.accept(by, prepared) : undefined }
    } catch (error) {
      await this.takeBack(prepared)
      throw error
    }
  }

  /**
   * The change it was accepted for was not made: it waits again.
   * @param {Proposal | undefined} accepted
   */
  async reopen(accepted) {
    if (!accepted) return
    const { id, entry } = accepted
    await this.askHistory(TYPING_WAITS_MS, ({ proposals }) => proposals.reopen(id, entry)).catch((error) => {
      process.stderr.write(`SpaceLink: a suggestion that was not made is still called accepted (${error?.message ?? error}).\n`)
    })
  }

  /**
   * The change that was prepared was not made. What the caller is told is why
   * that was, so nothing that goes wrong here may take its place.
   * @param {Prepared} prepared
   */
  async takeBack(prepared) {
    const history = this.history
    if (!history || !prepared) return
    const undone = Promise.resolve(prepared.late ?? prepared).then((token) => history.failed(token))
    // Whenever the answer comes, and with nobody waiting for it.
    if (prepared.late) return void undone.catch(() => {})
    await new Promise((done) => {
      const timer = setTimeout(done, TYPING_WAITS_MS)
      void undone.catch(() => {}).then(() => (clearTimeout(timer), done(undefined)))
    })
  }

  /**
   * Write down what a file holds that was changed without this server.
   *
   * Read again here, with the file held: a save made since the watcher read it
   * has already written down what it found, and is not somebody else's change.
   * @param {string} path
   */
  async noteOutside(path) {
    if (!this.history) return
    const { absolute, relative: rel, real } = await this.resolveOnDisk(path)
    await this.serialized([real], async () => {
      const read = await readToKeep(absolute).catch((error) => {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
        return undefined // there, but not to be read or no file: nothing is known of it
      })
      if (read === undefined) return
      // One that is not told in time is found by the next look at the folder.
      await this.askHistory(TYPING_WAITS_MS, (history) => history.outside({ path: rel, after: read })).catch((error) => {
        if (!(error instanceof HistoryLateError)) throw error
      })
    })
  }

  /**
   * Erase what is known of a file, which need not be there any more.
   * @param {string} path
   * @param {By} by
   * @param {import('./history.mjs').Can} [can] what they may do with a file
   * @param {boolean} [restricted] whether anything is hidden from them
   * @returns {Promise<{ path: string, forgotten: number }>}
   */
  async forget(path, by, can, restricted) {
    const { relative: rel, real } = await this.resolveOnDisk(path)
    return this.serialized([real], async () => {
      if (!this.history) return { path: rel, forgotten: 0 }
      const forgotten = await this.askHistory(OTHERS_WAIT_MS, (history) => history.forget(rel, by, can, restricted)).catch((error) => {
        if (!(error instanceof HistoryLateError)) throw error
        throw Object.assign(new Error(`The history of this note could not be erased. (${error.code})`), { status: 503 })
      })
      return { path: rel, forgotten }
    })
  }

  /**
   * The hash of a file, from the cache when size and mtime say it cannot have
   * changed. Returns null if the file could not be read.
   *
   * @param {string} absolute
   * @param {import('node:fs').Stats} info
   * @returns {Promise<string | null>}
   */
  async hashFor(absolute, info) {
    const remembered = this.hashes.get(absolute)
    if (remembered && remembered.size === info.size && remembered.mtimeMs === info.mtimeMs) {
      return remembered.hash
    }
    const read = await readWithStats(absolute).catch(() => null)
    if (!read) {
      this.hashes.delete(absolute)
      return null
    }
    const hash = hashOf(read.body)
    // Filed under the size and mtime of the bytes actually hashed, not the
    // `info` the listing stat-ed a moment earlier: a save in between would
    // otherwise pair one version's hash with another's size and mtime.
    this.rememberHash(absolute, read.info, hash)
    return hash
  }

  /** Record what a write just put on disk, so the next listing does not re-read it. */
  /**
   * @param {string} absolute
   * @param {import('node:fs').Stats} info
   * @param {string} hash
   */
  rememberHash(absolute, info, hash) {
    this.hashes.set(absolute, { size: info.size, mtimeMs: info.mtimeMs, hash })
  }

  /**
   * @param {string} inputPath
   * @returns {{ relative: string, absolute: string }}
   */
  resolvePath(inputPath) {
    if (typeof inputPath !== 'string' || inputPath.trim() === '') {
      throw new VaultPathError('A path is required.')
    }
    if (inputPath.includes('\0')) throw new VaultPathError('That path is not valid.')

    const cleaned = inputPath.replace(/\\/g, '/').replace(/\/+/g, '/')
    // Vault paths are relative by contract. Silently reinterpreting "/etc/passwd"
    // as a vault-relative path would keep the request inside the vault but hide
    // the fact that the caller asked for something else entirely.
    if (cleaned.startsWith('/')) throw new VaultPathError(`"${inputPath}" must be relative to the vault.`)
    if (cleaned === '' || cleaned === '.') throw new VaultPathError('A path is required.')

    const absolute = resolve(this.root, cleaned)
    const inside = relative(this.root, absolute)
    if (inside === '' || inside.startsWith('..') || inside.startsWith(`..${sep}`)) {
      throw new VaultPathError(`"${inputPath}" is outside the vault.`)
    }
    // A skipped directory anywhere in the path is off limits, in both directions:
    // the server neither serves from it nor writes into it. So is anything
    // hidden: the listing walks past every dot-entry, and a note the listing
    // does not show must not be announced, served or written either — a device
    // would add it, then lose it on the next reload.
    for (const [index, segment] of inside.split(sep).entries()) {
      if (isSkippedDirectory(segment, index === 0)) {
        throw new VaultPathError(`"${inputPath}" is in a directory the vault does not sync.`)
      }
      if (segment.startsWith('.')) {
        throw new VaultPathError(`"${inputPath}" is hidden, and hidden files are not part of the vault.`)
      }
    }
    return { relative: inside.split(sep).join('/'), absolute }
  }

  /**
   * The vault's own folder with symlinks resolved, and the check that it is
   * there at all.
   *
   * Every path resolves through this, and so does anything that only needs to
   * know whether the vault can be read: a device asking what it is about to
   * pair with deserves the same answer as one asking for a file.
   *
   * `resolve` is lexical: a path that stays inside the root on paper can still
   * lead anywhere on disk through a symlink, and only `realpath` can tell. It
   * is asked every time, because the answer changes: remembered, a folder that
   * had gone was still said to be there, and one moved away with a link left in
   * its place refused every note as "through a link" until a restart.
   *
   * @returns {Promise<string>}
   */
  async realRootPath() {
    try {
      return await realpath(this.root)
    } catch (error) {
      // The vault's folder is not there. Said plainly: the drive may be
      // mounted again a moment later.
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
        throw new VaultUnreachableError(error?.code === 'ENOTDIR' ? ROOT_NOT_A_FOLDER : ROOT_MISSING)
      }
      throw error
    }
  }

  /**
   * Refuse a vault that cannot be listed, in the words the listing has for it.
   *
   * `realRootPath` is content with a file where the folder was, and a device
   * asking whether to keep its pairing was told yes about a vault it could not
   * open.
   */
  async checkRoot() {
    const info = await stat(await this.realRootPath()).catch(() => null)
    if (!info?.isDirectory()) throw new VaultUnreachableError(info ? ROOT_NOT_A_FOLDER : ROOT_MISSING)
  }

  /**
   * `resolvePath`, then the check only the filesystem can make: that no link
   * on the way leads out of the vault, or anywhere at all. Links are not
   * followed — the listing skips them — so the file API must not quietly
   * read, write or delete through one. A path that does not exist yet is
   * judged by its deepest existing ancestor.
   *
   * `real` is where the file is, or would be, whatever path the vault goes by.
   * @param {string} inputPath
   * @returns {Promise<{ relative: string, absolute: string, real: string }>}
   */
  async resolveOnDisk(inputPath) {
    const { relative: inside, absolute } = this.resolvePath(inputPath)
    const realRoot = await this.realRootPath()
    const entry = { relative: inside, absolute, real: join(realRoot, inside) }
    let probe = entry.absolute
    for (;;) {
      /** @type {string | null} */
      let real = null
      try {
        real = await realpath(probe)
      } catch (error) {
        if (error?.code === 'ENAMETOOLONG') throw pathRefusal(error, entry.relative)
        if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error
      }
      if (real !== null) {
        if (real !== join(realRoot, relative(this.root, probe))) {
          throw new VaultPathError(`"${inputPath}" goes through a link, and the vault does not follow links.`)
        }
        return entry
      }
      if (probe === this.root) return entry
      probe = dirname(probe)
    }
  }

  /**
   * Run `operation` once everything already running against `keys` is done.
   *
   * `write` reads the file, compares its hash and then writes. Two of them
   * interleaved both read the old hash, both pass the check, and both land:
   * the first device's edit is gone with no conflict to show for it. One
   * operation at a time per file is what makes the If-Match promise true.
   * @template T
   * @param {string[]} keys the files' real paths (`resolveOnDisk`)
   * @param {() => Promise<T>} operation
   * @returns {Promise<T>}
   */
  serialized(keys, operation) {
    // One key for every spelling the disk may take for one file: letter case
    // (APFS, NTFS) and composed or decomposed accents (APFS). Two files that
    // differ only so on a disk that tells them apart share a lock, which costs
    // nothing but a moment's wait.
    const sorted = [...new Set(keys.map((key) => key.normalize('NFC').toLowerCase()))].sort()
    const earlier = Promise.all(sorted.map((key) => locks.get(key) ?? Promise.resolve()))
    const run = earlier.then(operation, operation)
    const settled = run.then(
      () => undefined,
      () => undefined,
    )
    for (const key of sorted) locks.set(key, settled)
    void settled.then(() => {
      for (const key of sorted) if (locks.get(key) === settled) locks.delete(key)
    })
    return run
  }

  /** Create the vault directory if it is not there yet. */
  async ensureRoot() {
    await makeFolder(this.root)
  }

  /**
   * Every file in the vault, with a content hash so clients can tell what changed.
   * @param {{ file: (path: string) => boolean, folder: (path: string) => boolean }} [sees]
   *   what whoever asks may see: which files, and which folders there may be one
   *   of those in. Nothing else is looked at, or the time it takes would tell.
   * @returns {Promise<VaultEntry[]>}
   */
  async list(sees) {
    /** @type {VaultEntry[]} */
    const entries = []

    /**
     * An arrow function on purpose: it reads `this.hashFor`.
     * @param {string} absolute
     * @param {string} prefix
     */
    const walk = async (absolute, prefix, isRoot = false) => {
      /** @type {import('node:fs').Dirent[]} */
      let contents
      try {
        contents = await readdir(absolute, { withFileTypes: true })
      } catch (error) {
        // A folder inside the vault that went away mid-scan is nothing to
        // report: the walk simply has no more to say about it.
        //
        // The vault's own root is a different question, and answering it the
        // same way was a real defect. A folder that has been moved, renamed or
        // left on an unmounted drive would list as an empty vault — the app
        // told, with a 200, that the person has no notes. "I cannot see your
        // notes" and "you have no notes" must never be the same answer.
        if (!isRoot) return
        // ENOTDIR is a different sentence: the path is there, it is simply not
        // a folder — a vault pointed at a file. Telling that person their
        // folder has been moved or unmounted sends them looking for something
        // that never happened.
        throw new VaultUnreachableError(error?.code === 'ENOTDIR' ? ROOT_NOT_A_FOLDER : ROOT_MISSING)
      }
      for (const entry of contents) {
        if (entry.name.startsWith('.') || isSkippedDirectory(entry.name, isRoot)) continue
        const childAbsolute = join(absolute, entry.name)
        const childPath = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (sees && !sees.folder(childPath)) continue
          await walk(childAbsolute, childPath)
          continue
        }
        if (!entry.isFile() || (sees && !sees.file(childPath))) continue
        try {
          const info = await stat(childAbsolute)
          const isMarkdown = /\.md$/i.test(entry.name)
          let hash
          if (isMarkdown) {
            // Notes are read and content-hashed: they are small, few, and their
            // text is what the app actually shows.
            hash = await this.hashFor(childAbsolute, info)
            if (hash === null) continue
          } else {
            // Attachments can be large and are not read until a note embeds one.
            // Hashing their bytes on every listing is what makes a broad vault —
            // a whole home folder, a disk — hang. Size and mtime identify a
            // change well enough for a device to refetch, the same heuristic
            // every backup tool uses, and cost nothing: `stat` already has them.
            hash = attachmentHash(info)
          }
          entries.push({
            path: childPath,
            size: info.size,
            mtime: Math.round(info.mtimeMs),
            hash,
            isMarkdown,
          })
        } catch {
          // A file that vanished mid-walk simply is not in this listing.
        }
      }
    }

    await walk(this.root, '', true)
    entries.sort((a, b) => a.path.localeCompare(b.path))
    return entries
  }

  /**
   * @param {string} path
   * @returns {Promise<{ body: Buffer, hash: string, mtime: number }>}
   */
  async read(path) {
    const { absolute, relative: rel } = await this.resolveOnDisk(path)
    try {
      const { body, info } = await readWithStats(absolute)
      const hash = hashOf(body)
      this.rememberHash(absolute, info, hash)
      return { body, hash, mtime: Math.round(info.mtimeMs) }
    } catch (error) {
      // A path too long for the disk cannot name a note at all, and saying so
      // tells the person more than "not found" does.
      if (error?.code === 'ENAMETOOLONG') throw pathRefusal(error, rel)
      throw new VaultNotFoundError(`"${rel}" is not in the vault.`)
    }
  }

  /**
   * Every Markdown file in the vault, one at a time.
   *
   * A device opening a vault needs the text of every note. Asking for them one
   * request at a time is fine for a folder of twenty and hopeless for a folder
   * of five thousand: a browser opens six connections to an origin, so the
   * requests queue and the vault takes minutes to appear. Yielding them here
   * lets the API hand the whole vault over in a single response.
   *
   * Attachments are deliberately left out. They are binary, often far larger
   * than the notes, and nothing needs them until a note that embeds one is
   * actually rendered.
   *
   * The hash on each note is the hash of the text beside it, read at the same
   * moment. Not the listing's: the listing is taken before the first note is
   * sent, and a large bundle over a slow link takes seconds, so another device
   * saving meanwhile used to send its new text with the old version's hash.
   * The device opening the vault then held the newest text and a stale hash,
   * and its first edit came back as a conflict copy of a conflict that never
   * happened.
   *
   * @param {VaultEntry[]} [listing] a listing just taken, so a caller that
   *   needed one anyway does not walk the vault twice
   * @returns {AsyncGenerator<{ path: string, mtime: number, hash: string, text: string }>}
   */
  async *readAllMarkdown(listing) {
    for (const entry of listing ?? (await this.list())) {
      if (!entry.isMarkdown) continue
      const { absolute } = this.resolvePath(entry.path)
      const read = await readWithStats(absolute).catch(() => null)
      // A note that vanished between the listing and the read is simply not in
      // this bundle; the change feed will tell every device it is gone.
      if (read === null) continue
      const hash = hashOf(read.body)
      this.rememberHash(absolute, read.info, hash)
      yield { path: entry.path, mtime: Math.round(read.info.mtimeMs), hash, text: read.body.toString('utf8') }
    }
  }

  /** @param {string} path */
  async createReadStream(path) {
    const { absolute } = await this.resolveOnDisk(path)
    const info = await stat(absolute).catch(() => null)
    if (!info || !info.isFile()) throw new VaultNotFoundError(`"${path}" is not in the vault.`)
    const body = await readFile(absolute)
    return { stream: createReadStream(absolute), size: info.size, hash: hashOf(body) }
  }

  /**
   * Replace a file's contents.
   *
   * `expectedHash` is the hash the client believed it was editing:
   *  - omitted        → unconditional write
   *  - `'*'`          → the file must not exist yet
   *  - a hash         → the file must still match, otherwise it is a conflict
   *
   * A body identical to what the file already holds is accepted whatever the
   * precondition says: nothing can be lost by it.
   *
   * What comes back names the file the way a listing does, whatever spelling
   * it was asked for by, and says whether anything on disk changed.
   *
   * @param {string} path
   * @param {Buffer} body
   * @param {string} [expectedHash]
   * @param {By} [by] who asked for it, for the history
   * @returns {Promise<{ path: string, hash: string, mtime: number, changed: boolean, entry?: Entry | null } & Suggestions>}
   *   `entry` is the one of the history that this change was given
   */
  async write(path, body, expectedHash, by) {
    const { absolute, relative: rel, real } = await this.resolveOnDisk(path)
    return this.serialized([real], () => this.writeNow(absolute, rel, body, expectedHash, by))
  }

  /**
   * `write`, once it holds the file.
   * @param {string} absolute
   * @param {string} rel
   * @param {Buffer} body
   * @param {string} [expectedHash]
   * @param {By} [by]
   * @returns {ReturnType<VaultStore['write']>}
   */
  async writeNow(absolute, rel, body, expectedHash, by) {
    const target = await stat(absolute).catch(() => null)
    if (target && !target.isFile()) throw new VaultPathError(`"${rel}" is a folder, not a file.`)
    // Whether something is there is the stat's answer, not the read's. A note
    // the server cannot read — another program holding it, its permissions — is
    // still there, and taking it for absent let `If-Match: *`, whose whole point
    // is never to replace anything, replace it.
    let unreadable = ''
    const existing = await readWithStats(absolute).catch((error) => {
      if (target !== null && error?.code !== 'ENOENT') unreadable = error?.code ?? 'unknown'
      return null
    })
    const current = existing ? hashOf(existing.body) : ''
    const incoming = hashOf(body)

    // Same-content writes are dropped: an editor that saves on every keystroke
    // must not wake every other device for nothing. `changed: false` is what
    // tells the caller not to announce it.
    //
    // Checked before the precondition, not after. A save whose answer was lost
    // on the way back — Wi-Fi dropping between the write and the 200 — is
    // retried with the same body against the same base, and by then the file
    // holds exactly that body. Refusing it as a conflict made the device write
    // a conflict copy of its own text and report another device that never
    // existed. Accepting it loses nothing, whatever If-Match says, `*` included.
    if (existing && current === incoming) {
      this.rememberHash(absolute, existing.info, current)
      const accepted = by?.accepts ? await this.accept(by) : undefined
      return { path: rel, hash: current, mtime: Math.round(existing.info.mtimeMs), changed: false, accepted }
    }
    await this.refuseSettled(by)

    if (expectedHash === '*') {
      if (existing || unreadable) throw new VaultConflictError('That file already exists.', current)
    } else if (expectedHash !== undefined) {
      // A precondition about bytes that cannot be read cannot be shown to hold.
      if (unreadable || current !== expectedHash) {
        throw new VaultConflictError('The file changed since you last read it.', current)
      }
    }

    /** @type {Change} */
    const change = { action: 'create', path: rel, after: versionOf(incoming, body, body.length) }
    if (existing || unreadable) change.action = 'edit'
    if (existing) change.before = versionOf(current, existing.body, existing.body.length)
    else if (unreadable) change.before = { unreadable }

    if (by?.suggests) {
      await this.refuseFileInTheWay(absolute, rel)
      return { path: rel, hash: current, mtime: 0, changed: false, suggested: await this.suggest(change, by) }
    }
    await this.makeFolderFor(absolute, rel)
    // Write beside the target and move it into place, so a failure part-way
    // through leaves the previous version whole rather than a truncated file.
    // A dot prefix keeps the half-written file out of both the listing and the
    // change feed; otherwise every save announces a phantom `.tmp` note.
    const temporary = join(dirname(absolute), `${TEMP_PREFIX}${randomUUID()}`)
    /** @type {Prepared} */
    let prepared = null
    /** @type {Proposal | undefined} */
    let accepted
    try {
      // Open to nobody the old file is closed to: a note its owner alone could
      // read must not become everyone's with the next save.
      const handle = await open(temporary, 'wx', target ? target.mode & 0o600 : 0o666)
      try {
        if (target && process.platform !== 'win32') await takeAfter(handle, target)
        await handle.writeFile(body)
      } finally {
        await handle.close()
      }
      // Only now that the text has its place on the disk. On a full one the
      // history took the last of it, and the note was not saved for that.
      prepared = await this.prepare(change, by)
      if (by?.accepts) accepted = await this.accept(by, prepared)
      this.beforeChange?.(rel, incoming)
      await rename(temporary, absolute).finally(() => this.afterChange?.(rel, incoming))
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {})
      await this.reopen(accepted)
      await this.takeBack(prepared)
      await this.checkRootAfter(error)
      // Another device turning this path into a folder, or one of its folders
      // into a file, between the check above and here.
      throw pathRefusal(error, rel) ?? error
    }
    const info = await stat(absolute)
    this.rememberHash(absolute, info, incoming)
    return { path: rel, hash: incoming, mtime: Math.round(info.mtimeMs), changed: true, entry: prepared?.entry, accepted }
  }

  /**
   * Say so when a change found something missing because the vault's own folder
   * went away after `resolveOnDisk` had seen it.
   * @param {any} error what the change failed with
   */
  async checkRootAfter(error) {
    if (error?.code === 'ENOENT') await this.checkRoot()
  }

  /**
   * The folder `absolute` lives in, created as needed. A file sitting where a
   * folder is needed is the caller's mistake, not a server failure — and the
   * error Node raises for it names the whole path on disk.
   *
   * Never the vault's own folder. One that was moved away, or whose drive went,
   * just before this was made anew, empty but for the one note, and every
   * device was then told that the others were gone.
   * @param {string} absolute
   * @param {string} rel
   */
  async makeFolderFor(absolute, rel) {
    if (dirname(absolute) === this.root) return
    try {
      await makeFolder(dirname(absolute), { below: this.root })
    } catch (error) {
      await this.checkRootAfter(error)
      // Further up, a link that leads nowhere is in the way just as a file is.
      const linkInTheWay = error?.syscall === 'stat' && error.path !== dirname(absolute)
      if (error?.code === 'EEXIST' || error?.code === 'ENOTDIR' || linkInTheWay) {
        throw new VaultPathError(`"${rel}" cannot be created: a file sits where one of its folders would be.`)
      }
      throw pathRefusal(error, rel) ?? error
    }
  }

  /**
   * What `makeFolderFor` would refuse, asked without making anything: a change
   * that is only suggested leaves no folder behind.
   * @param {string} absolute
   * @param {string} rel
   */
  async refuseFileInTheWay(absolute, rel) {
    for (let above = dirname(absolute); above !== this.root; above = dirname(above)) {
      // A link that leads somewhere was refused before; one that leads nowhere is in the way.
      const info = await lstat(above).catch((error) => {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
        throw pathRefusal(error, rel) ?? error
      })
      if (info?.isDirectory()) return
      if (info) throw new VaultPathError(`"${rel}" cannot be created: a file sits where one of its folders would be.`)
    }
  }

  /**
   * Delete a file.
   *
   * `expectedHash` is the hash the client believed it was deleting, as for
   * `write`: omitted (or `'*'`, "whatever is there") deletes unconditionally,
   * a hash must still match or it is a conflict. A delete is the one change
   * that leaves nothing behind — no conflict copy, no trash — so a device that
   * had not yet seen another device's save must be refused here rather than
   * destroy it.
   *
   * @param {string} path
   * @param {string} [expectedHash]
   * @param {By} [by] who asked for it, for the history
   * @returns {Promise<{ path: string, changed: boolean, entry?: Entry | null } & Suggestions>}
   *   the file's vault-relative path
   */
  async remove(path, expectedHash, by) {
    const { absolute, relative: rel, real } = await this.resolveOnDisk(path)
    return this.serialized([real], async () => {
      const { info, isGone } = await lookFor(absolute)
      await this.refuseSettled(by, isGone)
      // Gone already is what was suggested.
      if (isGone && by?.accepts) return { path: rel, changed: false, accepted: await this.accept(by) }
      if (!info) throw new VaultNotFoundError(`"${rel}" is not in the vault.`)
      if (!info.isFile()) throw new VaultPathError(`"${rel}" is a folder, not a file.`)
      const conditional = expectedHash !== undefined && expectedHash !== '*'
      // Read for its history, unless it is too big for that. A version the
      // device saw is told by the bytes, whatever their number.
      /** @type {{ hash: string, body: Buffer | null, size: number } | { unreadable: string }} */
      let before = versionOf('', null, info.size)
      if (conditional || info.size <= MAX_KEPT_BYTES) {
        before = await readFile(absolute).then(
          (body) => versionOf(hashOf(body), body, body.length),
          (error) => ({ unreadable: error?.code ?? 'unknown' }),
        )
      }
      if (conditional) {
        // There, but unreadable: it cannot be shown to be the version the device
        // saw, so it is kept, and the answer says so rather than "not there".
        // An empty hash names nothing, and must not match one nobody could read.
        if (!('hash' in before)) throw new VaultConflictError('The file changed since you last read it.', '')
        if (before.hash !== expectedHash) throw new VaultConflictError('The file changed since you last read it.', before.hash)
      }
      /** @type {Change} */
      const change = { action: 'remove', path: rel, before }
      if (by?.suggests) return { path: rel, changed: false, suggested: await this.suggest(change, by) }
      const { prepared, accepted } = await this.prepareAccepted(change, by)
      this.beforeChange?.(rel, '')
      try {
        await rm(absolute, { force: true })
      } catch (error) {
        await this.reopen(accepted)
        await this.takeBack(prepared)
        throw error
      } finally {
        this.afterChange?.(rel, '')
      }
      this.hashes.delete(absolute)
      return { path: rel, changed: true, entry: prepared?.entry, accepted }
    })
  }

  /**
   * @param {string} from
   * @param {string} to
   * @param {By} [by] who asked for it, for the history
   * @param {string} [expectedHash] the version the device saw, as for `remove`
   * @returns {Promise<{ hash: string, from: string, to: string, changed: boolean, entry?: Entry | null } & Suggestions>}
   *   the moved file's hash, and both paths as a listing names them
   */
  async rename(from, to, by, expectedHash) {
    const source = await this.resolveOnDisk(from)
    const target = await this.resolveOnDisk(to)
    return this.serialized([source.real, target.real], async () => {
      const { info, isGone } = await lookFor(source.absolute)
      const there = isGone && by?.accepts ? await stat(target.absolute).catch(() => null) : null
      const settled = await this.refuseSettled(by, there !== null)
      if (settled?.state === 'settled') return { hash: '', from: source.relative, to: target.relative, changed: false }
      if (!info) throw new VaultNotFoundError(`"${source.relative}" is not in the vault.`)
      if (!info.isFile()) throw new VaultPathError(`"${source.relative}" is a folder, not a file.`)
      const clash = await stat(target.absolute).catch(() => null)
      if (clash) throw new VaultConflictError(`"${target.relative}" already exists.`, '')
      const conditional = expectedHash !== undefined && expectedHash !== '*'
      // Told by its bytes, whatever their number: a listing knows an attachment
      // by its size and time alone. Without either there is nothing to read for.
      /** @type {Change['before']} */
      const before =
        conditional || by?.suggests
          ? await hashOnDisk(source.absolute).then(
              (seen) => versionOf(seen, null, info.size),
              (error) => ({ unreadable: error?.code ?? 'unknown' }),
            )
          : undefined
      if (conditional) {
        // As for a deletion: one that nobody can read is not the one that was seen.
        const current = before && 'hash' in before ? before.hash : ''
        if (!current || current !== expectedHash) throw new VaultConflictError('The file changed since you last read it.', current)
      }
      if (by?.suggests) {
        await this.refuseFileInTheWay(target.absolute, target.relative)
        // What it holds may be changed while this waits, by an AI that may write
        // there and not where it is to go.
        const suggested = await this.suggest({ action: 'rename', path: target.relative, from: source.relative, before }, by)
        return { hash: '', from: source.relative, to: target.relative, changed: false, suggested }
      }
      await this.makeFolderFor(target.absolute, target.relative)
      // Known before the move, so the watcher can be told what the new name
      // will hold before it can see it.
      const hash = tooBigToRead(source.relative, info)
        ? attachmentHash(info) // a rename keeps the mtime
        : ((await this.hashFor(source.absolute, info)) ?? '')
      const { prepared, accepted } = await this.prepareAccepted(
        {
          action: 'rename',
          path: target.relative,
          from: source.relative,
          after: versionOf(info.size > MAX_KEPT_BYTES ? '' : hash, null, info.size),
        },
        by,
      )
      this.beforeChange?.(source.relative, '')
      this.beforeChange?.(target.relative, hash)
      try {
        await rename(source.absolute, target.absolute)
      } catch (error) {
        await this.reopen(accepted)
        await this.takeBack(prepared)
        await this.checkRootAfter(error)
        throw pathRefusal(error, target.relative) ?? error
      } finally {
        this.afterChange?.(source.relative, '')
        this.afterChange?.(target.relative, hash)
      }
      // The hash travels with the bytes; only the key it is filed under changes.
      const moved = this.hashes.get(source.absolute)
      this.hashes.delete(source.absolute)
      if (moved) this.hashes.set(target.absolute, moved)
      return { hash, from: source.relative, to: target.relative, changed: true, entry: prepared?.entry, accepted }
    })
  }

  /** @param {string} path */
  async exists(path) {
    try {
      const { absolute } = await this.resolveOnDisk(path)
      const info = await stat(absolute).catch(() => null)
      return info !== null && info.isFile()
    } catch {
      return false
    }
  }
}

export { SKIP_DIRECTORIES }
