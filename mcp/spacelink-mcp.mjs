#!/usr/bin/env node
// @ts-check
/**
 * SpaceLink MCP server.
 *
 * Lets an AI assistant reach a running SpaceLink vault: list and read notes,
 * search them, write notes, and import an outside file or folder into the vault
 * *by copying* — the source on disk is only ever read, never written, so opening
 * something through SpaceLink cannot change the original.
 *
 * It speaks the Model Context Protocol over stdio (newline-delimited JSON-RPC
 * 2.0) and has no dependencies, so it runs with a bare `node` and nothing to
 * install. The desktop app has a fuller one built in, `spacelink-desktop mcp`
 * (docs/DESKTOP.md, "AI memory"); this one is for a server run by hand.
 *
 * For shared tasks, use the memory built into the SpaceLink desktop app. To this
 * one a task is a note like any other: it knows nothing of who has taken it.
 *
 * It finds the running server through the discovery file the server writes when
 * it is started with `--print-ready` — `~/.spacelink/runtime.json` — so nobody
 * has to hand it a port or a token.
 *
 * What it changes is in the history of the notes under the name of the app that
 * runs it. `--app my-app` gives that app an id of your own choice; without it
 * the id comes from the name the app gives itself.
 */
import { randomBytes } from 'node:crypto'
import { readFile as fsReadFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'

const NAME = 'spacelink'
const VERSION = '0.5.0'

/** Files that can be read as Markdown when imported. */
const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.mdx',
  '.txt',
  '.text',
  '.org',
  '.rst',
  '.log',
  '.csv',
  '.json',
  '.yaml',
  '.yml',
])

/** Directories never walked on import — the same heavy ones the vault skips. */
const SKIP_DIRECTORIES = new Set(['.git', '.obsidian', '.spacelink', '.spacefore', 'md.spacelink.desktop', 'node_modules', '.trash', 'Library', 'Applications'])

const log = (message) => process.stderr.write(`spacelink-mcp: ${message}\n`)

/* ------------------------------------------------------------------- the app */

/**
 * What an app calls itself holds the first of these; the second is its id, the
 * third what people call it. As in crates/spacelink-memory/src/app.rs, so that
 * an app is one in the history however it is connected.
 */
const KNOWN_APPS = [
  ['codex', 'codex', 'ChatGPT Codex'],
  ['chatgpt', 'codex', 'ChatGPT'],
  ['openai', 'codex', 'ChatGPT'],
  ['claude-code', 'claude-code', 'Claude Code'],
  ['claude code', 'claude-code', 'Claude Code'],
  ['claude', 'claude-desktop', 'Claude'],
  ['antigravity', 'antigravity', 'Gemini Antigravity'],
  ['gemini', 'gemini-cli', 'Gemini'],
  ['openclaw', 'openclaw', 'OpenClaw'],
  ['copilot', 'copilot', 'GitHub Copilot'],
  ['cursor', 'cursor', 'Cursor'],
]

/** @param {string} name */
const knownApp = (name) => KNOWN_APPS.find(([part]) => name.toLowerCase().includes(part))

/** Small letters, digits and single hyphens: all that an id may be made of. @param {string} name */
const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 40)
    .replace(/-$/, '')

/** A name without the signs and the ending that say nothing. @param {string} name */
const plain = (name) => {
  const words = name.replace(/[^\p{L}\p{N}_.-]+/gu, ' ').trim()
  // In the history, that is somebody else.
  if (/^(the user|user|me|you|human|spacelink)$/i.test(words)) return ''
  return [...words.replace(/(-mcp-client)+$/, '')].slice(0, 40).join('').trim()
}

/** What `--app` says, or nothing. */
function givenApp(words = process.argv.slice(2)) {
  const at = words.findIndex((word) => word === '--app' || word.startsWith('--app='))
  if (at === -1) return ''
  return words[at] === '--app' ? (words[at + 1] ?? '') : words[at].slice('--app='.length)
}

/**
 * What a server is told of the app with every request: with its reads too, for
 * a server may keep something from it. The changes of one run are one session.
 * @param {string} client what the app calls itself
 */
function introduce(client) {
  const given = givenApp()
  const known = knownApp(client)
  return {
    'x-spacelink-client': 'assistant',
    'x-spacelink-actor': slug(given) || known?.[1] || slug(client.replace(/(-mcp-client)+$/, '')) || 'ai-app',
    'x-spacelink-actor-name': encodeURIComponent(
      (known ?? knownApp(given))?.[2] ?? (plain(client) || plain(given) || 'An AI app'),
    ),
    'x-spacelink-session': SESSION,
  }
}

const SESSION = randomBytes(16).toString('base64url')

let introduction = introduce('')

/* ------------------------------------------------------------------ discovery */

/**
 * Whether the process that wrote the discovery file still runs. A server that
 * was killed leaves the file behind, and its port may belong to any program by
 * now. A process this user may not signal is somebody else's, so not that one.
 * @param {unknown} pid
 */
function isRunning(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Whether a SpaceLink server answers there. Asked without the token, which is
 * not for whatever else may be listening.
 * @param {string} url
 */
async function isSpaceLink(url) {
  const response = await fetch(`${url}/api/health`, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
  return response.ok && (await response.json())?.service === 'spacelink'
}

/**
 * Read the running server's address and token from the discovery file the
 * server writes, once it is sure that server is still the one there. Throws a
 * sentence a person can act on when it is not.
 * @returns {Promise<{ url: string, token: string, vault: string }>}
 */
async function discoverServer() {
  const candidates = [join(homedir(), '.spacelink', 'runtime.json'), join(homedir(), '.spacefore', 'runtime.json')]
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(await fsReadFile(file, 'utf8'))
      if (!parsed?.url || !parsed?.token) continue
      // A file without a pid is taken as it is: the check below still holds.
      if (parsed.pid != null && !isRunning(parsed.pid)) continue
      const url = String(parsed.url).replace(/\/$/, '')
      if (!(await isSpaceLink(url))) continue
      return { url, token: String(parsed.token), vault: String(parsed.vault ?? '') }
    } catch {
      // Not this one, or nobody answers there; try the next.
    }
  }
  throw new Error(
    'No SpaceLink server was found. Start one with --print-ready. The SpaceLink desktop app has a connection of its own instead: Settings, AI memory.',
  )
}

/**
 * A call to the running SpaceLink server.
 * @param {string} path
 * @param {{ method?: string, body?: Buffer | string, headers?: Record<string,string>, raw?: boolean }} [options]
 */
async function api(path, options = {}) {
  const response = await request(path, options)
  if (options.raw) return Buffer.from(await response.arrayBuffer())
  const text = await response.text()
  return text ? JSON.parse(text) : null
}

/** An answer of 409: the note is not the version the write was meant for. */
class ConflictError extends Error {}

/** An answer of 404. */
class GoneError extends Error {}

/**
 * What a server will not do, and why: not allowed, too big to keep a copy of,
 * no history kept of it. Its sentence is for whoever asked, and says it all.
 */
const REFUSALS = new Set([403, 413, 423, 503])

/** An answer of 403 with a sentence: whoever asks may not change this. Or of 413: nobody may. */
class NotAllowedError extends Error {}

/** An answer of 423: the change is kept, and made once a person agrees to it. */
class WaitingError extends Error {}

/** What a tool says of such a change. No error: AI apps try again what failed. @param {string} path */
const notSavedYet = (path) =>
  `Not saved yet: the user has to approve this change of "${path}" first. Do not send it again. Tell the user it is waiting in SpaceLink, under Changes.`

/**
 * The sentence in an answer of the server, if it has one, and whether the change
 * became a suggestion: a 423 without one means that too many wait already.
 * @param {string} answer
 */
function refusalIn(answer) {
  try {
    const { error, proposal } = JSON.parse(answer)
    return { sentence: typeof error === 'string' ? error : '', kept: typeof proposal?.id === 'string' }
  } catch {
    return { sentence: '', kept: false }
  }
}

/** @param {string} path @param {{ method?: string, body?: Buffer | string, headers?: Record<string,string> }} options */
async function request(path, options) {
  const { url, token } = await discoverServer()
  const response = await fetch(`${url}${path}`, {
    method: options.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...introduction, ...(options.headers ?? {}) },
    body: options.body,
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    const { sentence, kept } = refusalIn(detail)
    if (REFUSALS.has(response.status) && sentence) {
      if (response.status === 423 && kept) throw new WaitingError(sentence)
      throw new ([403, 413].includes(response.status) ? NotAllowedError : Error)(sentence)
    }
    const message = `SpaceLink API ${response.status} on ${options.method ?? 'GET'} ${path}${detail ? `: ${detail}` : ''}`
    const Kind = { 404: GoneError, 409: ConflictError }[response.status] ?? Error
    throw new Kind(message)
  }
  return response
}

/* ------------------------------------------------------------------ vault ops */

/** What parts a line, or cannot be seen in one. */
const BREAKS = /[\p{Cc}\u2028\u2029]/gu

/**
 * The files of the vault. One with a line break in its name is left out: the rest
 * of it would read as a line of this program's own. No program for notes makes one.
 * @returns {Promise<Array<{ path: string, size: number, mtime: number, isMarkdown: boolean }>>}
 */
async function listFiles() {
  const data = await api('/api/files')
  return Array.isArray(data?.files) ? data.files.filter(({ path }) => path.search(BREAKS) === -1) : []
}

/**
 * What the server lets this app do, in a line, or nothing when it told of no
 * rules. What is kept back is not named, whatever the server says of it.
 * @param {any} access
 */
function reach(access) {
  if (!Array.isArray(access)) return ''
  const words = { read: 'read', propose: 'suggest changes', write: 'change' }
  const may = access.filter((rule) => typeof rule?.folder === 'string' && Object.hasOwn(words, rule.access))
  if (!may.length) return 'You are not allowed to see any of these notes. The user can change that in SpaceLink.'
  const rest = may.length > 1 ? 'everywhere else' : 'everywhere'
  const places = may.map(({ folder, access }) => {
    const within = access === 'propose' && folder ? 'in ' : ''
    return `${words[access]} ${within}${folder || rest}`
  })
  const waits = may.some((rule) => rule.access === 'propose') ? '. The user has to approve what you suggest.' : ''
  return `You may: ${places.join(', ')}${waits}`
}

/**
 * The changes this app suggested, newest first: those that wait, or those a
 * person decided on. None when the server keeps none or cannot say: that is no
 * reason to leave out what was asked for.
 * @param {string} query
 * @param {any} [about] the answer of /api/vault, when it is known
 * @returns {Promise<any[]>}
 */
async function suggested(query, about) {
  try {
    const { features } = about ?? (await api('/api/vault'))
    if (!features?.includes('proposals')) return []
    const { proposals } = await api(`/api/proposals?${query}`)
    return proposals.filter((one) => typeof one?.path === 'string')
  } catch {
    return []
  }
}

/** How long an app is told that a change was turned down. */
const REMEMBERED = 7 * 24 * 60 * 60 * 1000

/** What of its suggestions waits, and what was turned down lately and why. @param {any} about */
async function suggestions(about) {
  const change = ({ action, path, from }) =>
    action === 'remove' ? `delete ${path}` : action === 'rename' ? `rename ${from} to ${path}` : path
  const lines = []
  const counted = new Map()
  for (const one of await suggested('state=waiting&limit=200', about)) {
    counted.set(change(one), (counted.get(change(one)) ?? 0) + 1)
  }
  if (counted.size) {
    const named = [...counted].slice(0, 10).map(([what, times]) => (times > 1 ? `${what} (${times})` : what))
    const more = counted.size > named.length ? ` and ${counted.size - named.length} more` : ''
    lines.push(`Waiting for the user's approval, so not in the notes yet: ${named.join(', ')}${more}.`)
  }
  const refused = (await suggested('state=settled&limit=500', about))
    .filter((one) => one.result === 'rejected' && one.settledAt >= Date.now() - REMEMBERED)
    .sort((a, b) => b.settledAt - a.settledAt)
  if (refused.length) {
    lines.push('Turned down by the user:')
    for (const one of refused.slice(0, 10)) {
      // Between quotes, so with none inside: it would seem to end there.
      const why = String(one.reason ?? '').replace(/\s+/g, ' ').replaceAll('"', "'").trim()
      lines.push(`- ${change(one)}${why && `: "${why}"`}`)
    }
  }
  return lines.map((line) => `\n${line}`).join('')
}

/**
 * The version (ETag) of each note the assistant was shown, or wrote. A note is
 * replaced only over this version, so nothing it has not seen is ever lost.
 * @type {Map<string, string>}
 */
const seen = new Map()

/**
 * Text that is UTF-8 to the last byte, or null: text put back with its odd
 * bytes replaced would be damage.
 * @param {Buffer} bytes
 */
function strictText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

/** @param {string} path @param {boolean} [shown] whether the assistant gets the whole text */
async function readNote(path, shown = false) {
  const response = await request(`/api/file?path=${encodeURIComponent(path)}`, {}).catch((error) => {
    // Gone since it was read: it may be written anew.
    if (error instanceof GoneError) seen.delete(path)
    throw error
  })
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!shown) return bytes.toString('utf8')
  const text = strictText(bytes)
  if (text === null) throw new Error(`${path} is not text in UTF-8, so it cannot be read here.`)
  const etag = response.headers.get('etag')
  if (etag) seen.set(path, etag)
  return text
}

/**
 * Creates a note, or replaces one over the version `over` names. The server
 * answers a write with the hash of what it wrote, so an answer without one is
 * not a write that happened.
 * @param {string} path
 * @param {string} content
 * @param {string} [over]
 */
async function writeNote(path, content, over = '*') {
  const result = await api(`/api/file?path=${encodeURIComponent(path)}`, {
    method: 'PUT',
    headers: { 'content-type': 'text/markdown; charset=utf-8', 'if-match': over },
    body: Buffer.from(content, 'utf8'),
  }).catch((error) => {
    // What `fetch` throws when no answer came, or half of one.
    if (!(error instanceof TypeError)) throw error
    throw new Error(`${path}: the connection broke while it was being saved. It may have been saved or not: read the note before you try again.`)
  })
  if (typeof result?.hash !== 'string' || !result.hash) {
    throw new Error(`The server did not confirm that it wrote ${path}. Read the note to see what it holds.`)
  }
  return result
}

/** A vault-relative path, on one line, cleaned so it cannot escape the vault. */
function vaultPath(...parts) {
  return parts
    .join('/')
    .replace(/\\/g, '/')
    .replace(BREAKS, ' ')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/')
}

/** SpaceLink's own folders: the keys and tokens in the home folder and the settings of the desktop app, the history in a vault. */
const OWN_FOLDERS = new Set(['.spacelink', '.spacefore', 'md.spacelink.desktop'])

/** Which folder or file this is, whatever it is called; nothing when it is not there. @param {string} path */
async function identity(path) {
  const info = await stat(path, { bigint: true }).catch(() => null)
  return info && `${info.dev}:${info.ino}`
}

/**
 * This program may read more of the disk than the app that runs it may read of
 * the vault: a copy of a note that is kept from that app would tell it all.
 * Whether there is anything at `absolute` makes no difference to the answer.
 * @param {string} source as it was asked for
 * @param {string} absolute
 * @param {string | null} vault the identity of the vault's folder
 */
async function refuseOwn(source, absolute, vault) {
  let there = absolute
  while (dirname(there) !== there && !(await identity(there))) there = dirname(there)
  const real = await realpath(there).catch(() => there)
  if ([absolute, real].some((path) => path.split(/[\\/]/).some((name) => OWN_FOLDERS.has(name.toLowerCase())))) {
    throw new Error(`"${source}" belongs to SpaceLink, and is not for an AI app to read.`)
  }
  for (let at = real; ; at = dirname(at)) {
    if (vault && (await identity(at)) === vault) {
      throw new Error(`"${source}" is in the vault already. Use list_notes and read_note.`)
    }
    if (dirname(at) === at) return
  }
}

/**
 * Copy every readable text file under `source` into the vault under `into`,
 * naming non-Markdown text files `.md` so they open as notes. The source is
 * only read; nothing is written back to it. Returns what was copied, what waits
 * for the user's approval and what was skipped; and when something ended it on
 * the way, why, and how many files it did not come to.
 * @param {string} source
 * @param {string} into
 */
async function importPath(source, into) {
  const absolute = resolve(source.replace(/^~(?=$|\/)/, homedir()))
  const { vault: root } = await discoverServer()
  const vault = root ? await identity(root) : null
  await refuseOwn(source, absolute, vault)
  const info = await stat(absolute).catch(() => null)
  if (!info) throw new Error(`Nothing at "${source}".`)

  const base = into ? vaultPath(into) : vaultPath(basename(absolute).replace(/\.[^.]+$/, '') || 'imported')
  const copied = []
  const waiting = []
  const skipped = []
  let left = 0
  let stopped = ''

  /** @param {string} filePath @param {string} destRelative */
  const importFile = async (filePath, destRelative) => {
    if (stopped) {
      left++
      return
    }
    const raw = await fsReadFile(filePath).catch(() => null)
    if (!raw) {
      skipped.push({ path: destRelative, reason: 'unreadable' })
      return
    }
    // A NUL byte means binary; it cannot be shown as Markdown, so it is left out.
    if (raw.includes(0)) {
      skipped.push({ path: destRelative, reason: 'binary' })
      return
    }
    if (strictText(raw) === null) {
      skipped.push({ path: destRelative, reason: 'not UTF-8 text' })
      return
    }
    const ext = extname(filePath).toLowerCase()
    const isMarkdown = ext === '.md' || ext === '.markdown' || ext === '.mdx'
    const dest = isMarkdown ? destRelative : `${destRelative}.md`
    try {
      await writeNote(dest, raw.toString('utf8'))
    } catch (error) {
      // One that may not be written is no reason to say nothing of the others.
      if (error instanceof WaitingError) waiting.push(dest)
      else if (error instanceof NotAllowedError) skipped.push({ path: dest, reason: error.message.replace(/\.$/, '') })
      else if (error instanceof ConflictError) skipped.push({ path: dest, reason: 'the vault has another note there' })
      else if (!copied.length && !waiting.length) throw error
      else {
        // What is done already has to be told, and the rest would fare no better.
        stopped = error.message
        left++
      }
      return
    }
    copied.push(dest)
  }

  if (info.isFile()) {
    await importFile(absolute, vaultPath(base, basename(absolute)))
    return { source: absolute, into: base, copied, waiting, skipped, left, stopped }
  }

  /** @param {string} dir */
  const walk = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP_DIRECTORIES.has(entry.name)) continue
      const child = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (vault && (await identity(child)) === vault) {
          skipped.push({ path: vaultPath(relative(absolute, child)), reason: 'the vault itself' })
          continue
        }
        await walk(child)
        continue
      }
      if (!entry.isFile()) continue
      if (!TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        skipped.push({ path: vaultPath(relative(absolute, child)), reason: 'not text' })
        continue
      }
      const destRelative = vaultPath(base, relative(absolute, child).split(sep).join('/'))
      await importFile(child, destRelative)
    }
  }
  await walk(absolute)
  return { source: absolute, into: base, copied, waiting, skipped, left, stopped }
}

/* --------------------------------------------------------------------- tools */

const TOOLS = [
  {
    name: 'list_notes',
    description: 'List the Markdown notes in the SpaceLink vault. Optionally filter by a folder prefix.',
    inputSchema: {
      type: 'object',
      properties: { folder: { type: 'string', description: 'Only list notes under this folder (vault-relative).' } },
    },
    run: async (args) => {
      const files = await listFiles()
      const folder = args?.folder ? vaultPath(args.folder) : ''
      const notes = files
        .filter((f) => f.isMarkdown && (!folder || f.path === folder || f.path.startsWith(`${folder}/`)))
        .map((f) => f.path)
      return `${notes.length} note(s):\n${notes.join('\n')}`
    },
  },
  {
    name: 'read_note',
    description: 'Read the full Markdown text of one note in the vault.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Vault-relative path, e.g. "Ideas/Plan.md".' } },
      required: ['path'],
    },
    run: async (args) => {
      const path = vaultPath(args.path)
      const text = await readNote(path, true)
      const { length } = await suggested(`state=waiting&limit=200&path=${encodeURIComponent(path)}`)
      if (!length) return text
      // Beside the text, not in it: the text may come back as it is.
      const those = length > 1 ? `${length} changes` : '1 change'
      return [
        text,
        `(${those} you suggested to this note ${length > 1 ? 'are' : 'is'} waiting for approval. The text above is without ${length > 1 ? 'them' : 'it'}.)`,
      ]
    },
  },
  {
    name: 'search_notes',
    description: 'Search the text of every note in the vault and return matching notes with a snippet.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to look for (case-insensitive).' },
        limit: { type: 'number', description: 'Maximum notes to return (default 20).' },
      },
      required: ['query'],
    },
    run: async (args) => {
      const query = String(args.query ?? '')
      const limit = Number.isInteger(args.limit) ? args.limit : 20
      const needle = query.toLowerCase()
      const files = (await listFiles()).filter((f) => f.isMarkdown)
      const hits = []
      for (const file of files) {
        if (hits.length >= limit) break
        const text = await readNote(file.path).catch(() => '')
        const at = text.toLowerCase().indexOf(needle)
        if (at === -1) continue
        const start = Math.max(0, at - 40)
        const snippet = text.slice(start, at + query.length + 40).replace(/\s+/g, ' ').trim()
        hits.push(`${file.path}\n  …${snippet}…`)
      }
      return hits.length ? `${hits.length} match(es):\n\n${hits.join('\n\n')}` : `No notes contain "${query}".`
    },
  },
  {
    name: 'write_note',
    description:
      'Create a note in the vault, or replace one you read with read_note. Refused when the note has changed since you read it, and in folders you may not change (vault_info names those you may). Never touches files outside the vault.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Vault-relative path, e.g. "Ideas/New.md".' },
        content: { type: 'string', description: 'The Markdown text to write.' },
        create_only: { type: 'boolean', description: 'Fail if the note already exists (default false).' },
      },
      required: ['path', 'content'],
    },
    run: async (args) => {
      if (typeof args.content !== 'string') throw new Error('`content` is missing.')
      const path = vaultPath(args.path)
      // Written whole, a canvas loses the cards the app did not think of.
      if (/\.canvas\s*$/i.test(path)) {
        throw new Error('Use the SpaceLink memory command to change a canvas (docs/DESKTOP.md, "AI memory").')
      }
      const over = args.create_only ? undefined : seen.get(path)
      const result = await writeNote(path, args.content, over).catch((error) => {
        if (error instanceof WaitingError) return null
        if (!(error instanceof ConflictError)) throw error
        throw new Error(
          over
            ? `${path} has changed since you read it. Nothing was written. Read it again and keep what changed.`
            : `${path} already exists. Nothing was written. Read it first to replace it.`,
        )
      })
      if (!result) return notSavedYet(path)
      seen.set(path, `"${result.hash}"`)
      return `Wrote ${result.path ?? args.path} (hash ${result.hash.slice(0, 12)}).`
    },
  },
  {
    name: 'import_path',
    description:
      'Copy an outside file or folder INTO the vault, so it can be read as Markdown. The original on disk is only read, never changed. Text files that are not Markdown are copied with a .md extension. Binary files are skipped, and so is a file whose place in the vault holds another note, or is one you may not change. The vault itself is not copied.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Absolute path to a file or folder on disk (e.g. "~/Desktop/notes").' },
        into: { type: 'string', description: 'Vault folder to copy into (default: the source name).' },
      },
      required: ['source'],
    },
    run: async (args) => {
      const result = await importPath(String(args.source), args.into ? String(args.into) : '')
      const skippedNote = result.skipped.length
        ? `\nSkipped ${result.skipped.length}:\n${result.skipped.map((s) => `${s.path} (${s.reason})`).join('\n')}`
        : ''
      const waitingNote = result.waiting.length
        ? `\nNot saved yet, the user has to approve ${result.waiting.length} first. Do not send them again. They are waiting in SpaceLink, under Changes:\n${result.waiting.join('\n')}`
        : ''
      const leftNote = result.left ? `\nNot copied ${result.left} more: ${result.stopped}` : ''
      return `Imported ${result.copied.length} file(s) into "${result.into}" from ${result.source}. Originals unchanged.${waitingNote}${skippedNote}${leftNote}\n\n${result.copied.join('\n')}`
    },
  },
  {
    name: 'vault_info',
    description: 'Where the vault is, how many notes and files it holds, and which folders you may change.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const { vault } = await discoverServer()
      const files = await listFiles()
      const notes = files.filter((f) => f.isMarkdown).length
      const about = await api('/api/vault')
      const may = reach(about?.access)
      return `Vault: ${vault}\nNotes: ${notes}\nFiles total: ${files.length}${may && `\n${may}`}${await suggestions(about)}`
    },
  },
]

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]))

/* ----------------------------------------------------------- MCP over stdio */

/** @param {object} message */
function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

/** @param {any} id @param {any} result */
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
/** @param {any} id @param {number} code @param {string} message */
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

async function handle(message) {
  const { id, method, params } = message
  // A notification (no id) never gets a response.
  const isRequest = id !== undefined && id !== null

  if (method === 'initialize') {
    introduction = introduce(String(params?.clientInfo?.name ?? ''))
    return reply(id, {
      protocolVersion: params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: NAME, version: VERSION },
    })
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return
  if (method === 'ping') return isRequest && reply(id, {})
  if (method === 'tools/list') {
    return reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
  }
  if (method === 'tools/call') {
    const tool = TOOL_BY_NAME.get(params?.name)
    if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`)
    try {
      const texts = [await tool.run(params?.arguments ?? {})].flat()
      return reply(id, { content: texts.map((text) => ({ type: 'text', text: String(text) })) })
    } catch (error) {
      // A tool failure is reported inside the result, not as a protocol error,
      // so the model sees what went wrong and can react.
      return reply(id, { content: [{ type: 'text', text: `Error: ${error?.message ?? error}` }], isError: true })
    }
  }
  if (isRequest) return fail(id, -32601, `Method not found: ${method}`)
}

function main() {
  log('starting (stdio)')
  let buffer = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        log(`ignored non-JSON line`)
        continue
      }
      Promise.resolve(handle(message)).catch((error) => log(`handler error: ${error?.message ?? error}`))
    }
  })
  process.stdin.on('end', () => process.exit(0))
}

main()
