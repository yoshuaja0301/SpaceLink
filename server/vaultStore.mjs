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
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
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

/** @typedef {{ path: string, size: number, mtime: number, hash: string, isMarkdown: boolean }} VaultEntry */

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
     * The root with every link resolved, found once. `resolve` is lexical: a
     * path that stays inside the root on paper can still lead anywhere on disk
     * through a symlink, and only `realpath` can tell.
     * @type {Promise<string> | null}
     */
    this.realRoot = null
    /**
     * One promise per absolute path, for whatever is running against it.
     * @type {Map<string, Promise<void>>}
     */
    this.locks = new Map()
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
   * @returns {Promise<string>}
   */
  async realRootPath() {
    this.realRoot ??= realpath(this.root)
    try {
      return await this.realRoot
    } catch (error) {
      // The vault's folder is not there. Said plainly, and not cached as a
      // rejected promise: the drive may be mounted again a moment later, and a
      // remembered failure would outlast the problem.
      this.realRoot = null
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
        throw new VaultUnreachableError(
          error?.code === 'ENOTDIR'
            ? 'The path this vault points at is not a folder.'
            : 'The folder this vault lives in is not there. It may have been moved or renamed, or its drive may not be mounted.',
        )
      }
      throw error
    }
  }

  /**
   * `resolvePath`, then the check only the filesystem can make: that no link
   * on the way leads out of the vault, or anywhere at all. Links are not
   * followed — the listing skips them — so the file API must not quietly
   * read, write or delete through one. A path that does not exist yet is
   * judged by its deepest existing ancestor.
   * @param {string} inputPath
   * @returns {Promise<{ relative: string, absolute: string }>}
   */
  async resolveOnDisk(inputPath) {
    const entry = this.resolvePath(inputPath)
    const realRoot = await this.realRootPath()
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
   * @param {string[]} keys
   * @param {() => Promise<T>} operation
   * @returns {Promise<T>}
   */
  serialized(keys, operation) {
    // One key for every spelling the disk may take for one file: letter case
    // (APFS, NTFS) and composed or decomposed accents (APFS). Two files that
    // differ only so on a disk that tells them apart share a lock, which costs
    // nothing but a moment's wait.
    const sorted = [...new Set(keys.map((key) => key.normalize('NFC').toLowerCase()))].sort()
    const earlier = Promise.all(sorted.map((key) => this.locks.get(key) ?? Promise.resolve()))
    const run = earlier.then(operation, operation)
    const settled = run.then(
      () => undefined,
      () => undefined,
    )
    for (const key of sorted) this.locks.set(key, settled)
    void settled.then(() => {
      for (const key of sorted) if (this.locks.get(key) === settled) this.locks.delete(key)
    })
    return run
  }

  /** Create the vault directory if it is not there yet. */
  async ensureRoot() {
    await mkdir(this.root, { recursive: true })
  }

  /**
   * Every file in the vault, with a content hash so clients can tell what changed.
   * @returns {Promise<VaultEntry[]>}
   */
  async list() {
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
        throw new VaultUnreachableError(
          error?.code === 'ENOTDIR'
            ? 'The path this vault points at is not a folder.'
            : 'The folder this vault lives in is not there. It may have been moved or renamed, or its drive may not be mounted.',
        )
      }
      for (const entry of contents) {
        if (entry.name.startsWith('.') || isSkippedDirectory(entry.name, isRoot)) continue
        const childAbsolute = join(absolute, entry.name)
        const childPath = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          await walk(childAbsolute, childPath)
          continue
        }
        if (!entry.isFile()) continue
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
   * @returns {Promise<{ path: string, hash: string, mtime: number, changed: boolean }>}
   */
  async write(path, body, expectedHash) {
    const { absolute, relative: rel } = await this.resolveOnDisk(path)
    return this.serialized([absolute], () => this.writeNow(absolute, rel, body, expectedHash))
  }

  /**
   * `write`, once it holds the file.
   * @param {string} absolute
   * @param {string} rel
   * @param {Buffer} body
   * @param {string} [expectedHash]
   * @returns {Promise<{ path: string, hash: string, mtime: number, changed: boolean }>}
   */
  async writeNow(absolute, rel, body, expectedHash) {
    const target = await stat(absolute).catch(() => null)
    if (target && !target.isFile()) throw new VaultPathError(`"${rel}" is a folder, not a file.`)
    // Whether something is there is the stat's answer, not the read's. A note
    // the server cannot read — another program holding it, its permissions — is
    // still there, and taking it for absent let `If-Match: *`, whose whole point
    // is never to replace anything, replace it.
    let unreadable = false
    const existing = await readWithStats(absolute).catch((error) => {
      unreadable = target !== null && error?.code !== 'ENOENT'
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
      return { path: rel, hash: current, mtime: Math.round(existing.info.mtimeMs), changed: false }
    }

    if (expectedHash === '*') {
      if (existing || unreadable) throw new VaultConflictError('That file already exists.', current)
    } else if (expectedHash !== undefined) {
      // A precondition about bytes that cannot be read cannot be shown to hold.
      if (unreadable || current !== expectedHash) {
        throw new VaultConflictError('The file changed since you last read it.', current)
      }
    }

    await this.makeFolderFor(absolute, rel)
    // Write beside the target and move it into place, so a failure part-way
    // through leaves the previous version whole rather than a truncated file.
    // A dot prefix keeps the half-written file out of both the listing and the
    // change feed; otherwise every save announces a phantom `.tmp` note.
    const temporary = join(dirname(absolute), `${TEMP_PREFIX}${randomUUID()}`)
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
      this.beforeChange?.(rel, incoming)
      await rename(temporary, absolute).finally(() => this.afterChange?.(rel, incoming))
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {})
      // Another device turning this path into a folder, or one of its folders
      // into a file, between the check above and here.
      throw pathRefusal(error, rel) ?? error
    }
    const info = await stat(absolute)
    this.rememberHash(absolute, info, incoming)
    return { path: rel, hash: incoming, mtime: Math.round(info.mtimeMs), changed: true }
  }

  /**
   * The folder `absolute` lives in, created as needed. A file sitting where a
   * folder is needed is the caller's mistake, not a server failure — and the
   * error Node raises for it names the whole path on disk.
   * @param {string} absolute
   * @param {string} rel
   */
  async makeFolderFor(absolute, rel) {
    try {
      await mkdir(dirname(absolute), { recursive: true })
    } catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ENOTDIR') {
        throw new VaultPathError(`"${rel}" cannot be created: a file sits where one of its folders would be.`)
      }
      throw pathRefusal(error, rel) ?? error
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
   * @returns {Promise<{ path: string }>} the file's vault-relative path
   */
  async remove(path, expectedHash) {
    const { absolute, relative: rel } = await this.resolveOnDisk(path)
    return this.serialized([absolute], async () => {
      const info = await stat(absolute).catch(() => null)
      if (!info) throw new VaultNotFoundError(`"${rel}" is not in the vault.`)
      if (!info.isFile()) throw new VaultPathError(`"${rel}" is a folder, not a file.`)
      if (expectedHash !== undefined && expectedHash !== '*') {
        // There, but unreadable: it cannot be shown to be the version the device
        // saw, so it is kept, and the answer says so rather than "not there".
        const existing = await readFile(absolute).catch(() => null)
        if (!existing) throw new VaultConflictError('The file changed since you last read it.', '')
        const current = hashOf(existing)
        if (current !== expectedHash) throw new VaultConflictError('The file changed since you last read it.', current)
      }
      this.beforeChange?.(rel, '')
      await rm(absolute, { force: true }).finally(() => this.afterChange?.(rel, ''))
      this.hashes.delete(absolute)
      return { path: rel }
    })
  }

  /**
   * @param {string} from
   * @param {string} to
   * @returns {Promise<{ hash: string, from: string, to: string }>} the moved
   *   file's hash, and both paths as a listing names them
   */
  async rename(from, to) {
    const source = await this.resolveOnDisk(from)
    const target = await this.resolveOnDisk(to)
    return this.serialized([source.absolute, target.absolute], async () => {
      const info = await stat(source.absolute).catch(() => null)
      if (!info) throw new VaultNotFoundError(`"${source.relative}" is not in the vault.`)
      if (!info.isFile()) throw new VaultPathError(`"${source.relative}" is a folder, not a file.`)
      const clash = await stat(target.absolute).catch(() => null)
      if (clash) throw new VaultConflictError(`"${target.relative}" already exists.`, '')
      await this.makeFolderFor(target.absolute, target.relative)
      // Known before the move, so the watcher can be told what the new name
      // will hold before it can see it.
      const hash = tooBigToRead(source.relative, info)
        ? attachmentHash(info) // a rename keeps the mtime
        : ((await this.hashFor(source.absolute, info)) ?? '')
      this.beforeChange?.(source.relative, '')
      this.beforeChange?.(target.relative, hash)
      try {
        await rename(source.absolute, target.absolute)
      } catch (error) {
        throw pathRefusal(error, target.relative) ?? error
      } finally {
        this.afterChange?.(source.relative, '')
        this.afterChange?.(target.relative, hash)
      }
      // The hash travels with the bytes; only the key it is filed under changes.
      const moved = this.hashes.get(source.absolute)
      this.hashes.delete(source.absolute)
      if (moved) this.hashes.set(target.absolute, moved)
      return { hash, from: source.relative, to: target.relative }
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
