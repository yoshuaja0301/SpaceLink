// @ts-check
/**
 * Changes an AI has suggested, waiting for a person to decide.
 *
 * They live in `<vault>/.spacelink/proposals/`:
 *
 *   <id>.json           what is suggested, never written again but to take out
 *                       the name of a task whose history was erased
 *   <id>.settled.json   what became of it. Made once: whoever makes it settles it
 *
 * The texts are with those of the history, which keeps them for as long as a
 * suggestion waits, whichever PC it was made on. The files are a contract with
 * the Rust server (`crates/spacelink-server/src/proposals.rs`), and of two
 * servers on one folder each sees at once what the other did.
 */
import { randomBytes } from 'node:crypto'
import { link, lstat, mkdir, open, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { sameActor } from './access.mjs'
// The history makes this and is imported by it: only what is used later may come from there.
import { ACTOR_KEYS, HistoryRefusal, blankIn, erasures, ignoredByGit, isActor, shaped, sideOf, withoutTask } from './history.mjs'

/** @typedef {import('./access.mjs').Actor} Actor */
/** @typedef {import('./history.mjs').Change} Change */
/** @typedef {import('./history.mjs').By} By */

/**
 * A suggestion, against the text the file had when it was made. `state` and
 * what comes after it are in a file of their own, made when it is settled.
 * @typedef {object} Proposal
 * @property {string} id
 * @property {number} time
 * @property {'create' | 'edit' | 'remove' | 'rename'} action
 * @property {string} path
 * @property {string} [from]
 * @property {string} [base] the hash of the text it was made against, also of the file to rename
 * @property {string} [after] the hash of the text suggested
 * @property {Actor} actor
 * @property {string} [session]
 * @property {string} [why] the reason the AI gave, on one line
 * @property {string} [task] the note of the task it is for. Whoever asks may not know of it: see `maySee`
 * @property {'waiting' | 'settled'} state
 * @property {'accepted' | 'rejected' | 'withdrawn'} [result]
 * @property {number} [settledAt]
 * @property {Actor} [by] who settled it
 * @property {string} [reason]
 * @property {string} [entry] the entry of the history it became
 */

/** @typedef {{ state?: 'waiting' | 'settled', path?: string, limit?: number, before?: string }} Query */
/** @typedef {{ proposals: Proposal[], next: string | null, waiting: number }} Page */
/** @typedef {{ result: 'accepted' | 'rejected' | 'withdrawn', by: Actor, reason?: string, entry?: string }} Decision */
/** What the file of a settled one says. @typedef {Decision & { time: number }} Settled */
/** @typedef {import('./history.mjs').Erasures} Erasures */

/**
 * @typedef {object} Proposals
 * @property {(change: Change, by: By) => Promise<{ proposal: Proposal, isNew: boolean }>} keep
 *   Throws when it cannot be kept. The same suggestion made again is the same
 *   one, and keeps the reason it was first made for.
 * @property {(id: string) => Promise<Proposal | null>} find
 *   As it is on the disk now. The caller asks whether it may be seen.
 * @property {(query: Query, can: (proposal: Proposal) => boolean, may?: import('./history.mjs').Can) => Promise<Page>} list
 *   Only what `can` lets the caller see, and `waiting` counts only those. For one
 *   from whom something is hidden, `may` says what they may do with a file (`isOpen`).
 * @property {(proposal: Proposal, may: import('./history.mjs').Can) => Promise<boolean>} isOpen
 *   Whether somebody from whom something is hidden may know of it: not when it is
 *   about a note that is hidden now, whatever that was called then.
 * @property {(id: string, side: 'base' | 'after') => Promise<{ proposal: Proposal, body: Buffer | null } | null>} text
 *   Null when there is no such suggestion; the caller asks whether it may be seen.
 * @property {(id: string, decision: Decision) => Promise<{ proposal: Proposal, already: boolean } | null>} settle
 *   Of several at once exactly one settles it. The others get `already`, and
 *   the proposal as that one left it.
 * @property {(id: string, entry: string | undefined) => Promise<void>} reopen
 *   The change it was accepted for, with this entry if it got one, was not made after all.
 * @property {(names: Set<string>) => Promise<Said[]>} about
 *   All about one of these names. Throws where one may be that cannot be read:
 *   nobody could say that all of them are erased.
 * @property {(erased: Erasures) => Promise<Set<string>>} erase
 *   What was known of some names has been erased: those that wait are turned
 *   down, and none names one of them as its task any more. Gives the texts of
 *   all that were about them.
 * @property {() => Promise<{ waiting: Set<string>, settled: Map<string, number>, isWhole: boolean }>} texts
 *   The texts that are in use, and when each of the settled ones was settled.
 *   Not `isWhole` when a file could not be read now: no text is to go then.
 * @property {(now: number) => Promise<void>} sweep take the old ones away
 */

/** How many of one AI may wait. */
const MOST_WAITING = 200
/** How long one stays after it was settled, so that the AI hears of it. */
const SETTLED_KEPT_MS = 30 * 24 * 60 * 60 * 1000
const TEMP_KEPT_MS = 24 * 60 * 60 * 1000
/** No file of these is nearly as long. */
const LONGEST_FILE = 256 * 1024
/** How often a file made in two steps is looked at again, on a disk without links. */
const LOOKS = 10
const READ_AT_ONCE = 16

const ID = /^[0-9a-z]{9}-[0-9a-f]{8}$/
const HASH = /^[0-9a-f]{64}$/
const NAME = /^([0-9a-z]{9}-[0-9a-f]{8})(\.settled)?\.json$/
const TEMP_PREFIX = '.tmp-'

export const ERASED = 'The history of this note was erased.'

const isString = (/** @type {unknown} */ value) => typeof value === 'string'
const isTime = (/** @type {any} */ value) => Number.isSafeInteger(value) && value >= 0
const isHash = (/** @type {any} */ value) => typeof value === 'string' && HASH.test(value)
const isId = (/** @type {any} */ value) => typeof value === 'string' && ID.test(value)
/** @param {...string} words */
const oneOf = (...words) => (/** @type {any} */ value) => words.includes(value)

/** @type {import('./history.mjs').Key[]} In the order they are written in. */
const PROPOSAL_KEYS = [
  ['id', isId, true],
  ['time', isTime, true],
  ['action', oneOf('create', 'edit', 'remove', 'rename'), true],
  ['path', isString, true],
  ['from', isString],
  ['base', isHash],
  ['after', isHash],
  ['actor', (value) => isActor(value), true],
  ['session', isString],
  ['why', isString],
  ['task', isString],
]

/** @type {import('./history.mjs').Key[]} */
const SETTLED_KEYS = [
  ['result', oneOf('accepted', 'rejected', 'withdrawn'), true],
  ['time', isTime, true],
  ['by', (value) => isActor(value), true],
  ['reason', isString],
  ['entry', isId],
]

/** Which texts each kind of change is made of. Of a rename only the hash is kept: its text stays where it is. */
/** @type {Record<Proposal['action'], string[]>} */
const SIDES = { create: ['after'], edit: ['base', 'after'], remove: ['base'], rename: ['base'] }

/** @typedef {Omit<Proposal, 'state' | 'result' | 'settledAt' | 'by' | 'reason' | 'entry'>} Said */

/** @param {any} error */
const codeOf = (error) => (typeof error?.code === 'string' ? error.code : 'unknown')
const temporaryName = () => `${TEMP_PREFIX}${randomBytes(8).toString('hex')}`

/**
 * As the API gives it.
 * @param {Said} said
 * @param {Settled | null} settled
 * @returns {Proposal}
 */
function whole(said, settled) {
  if (!settled) return { ...said, state: 'waiting' }
  const { result, time, by, reason, entry } = settled
  return {
    ...said,
    state: 'settled',
    result,
    settledAt: time,
    by,
    ...(reason === undefined ? {} : { reason }),
    ...(entry === undefined ? {} : { entry }),
  }
}

/**
 * What the history lends to the suggestions. Making them touches no disk.
 * @typedef {object} Lent
 * @property {() => Promise<void>} ready makes sure of its own folder, and that nothing is written through a link
 * @property {() => { id: string, time: number }} stamp a name that sorts after all before it, and its time
 * @property {{ has: (hash: string) => Promise<boolean>, keep: (hash: string, body: Buffer) => Promise<void>, read: (hash: string) => Promise<Buffer | null>, hold: (hashes: (string | undefined)[]) => () => void }} texts
 *   `keep` has the text on the disk itself when it is done
 * @property {(since: number) => Promise<Erasures>} erased the names erased since then
 * @property {(those: Said[], may: import('./history.mjs').Can) => Promise<Map<string, boolean>>} openTo
 *   the ids of those somebody may know of from whom something is hidden, each with whether its task may be named
 * @property {(path: string) => boolean} isPath whether this is a file of the vault, as a listing names it
 * @property {(proposal: Proposal) => void} [onSettled] told of each that nobody's request settled
 */

/**
 * @param {string} root the folder of notes
 * @param {Lent} lent
 * @returns {Proposals}
 */
export function createProposals(root, { ready, stamp, texts, erased, openTo, isPath, onSettled }) {
  const folder = join(root, '.spacelink', 'proposals')
  const fileOf = (/** @type {string} */ id) => join(folder, `${id}.json`)
  const settledFileOf = (/** @type {string} */ id) => join(folder, `${id}.settled.json`)

  // --- On the disk ---

  /**
   * Whether the folder is there. Nothing is read or written through a link.
   * @param {boolean} [throughLink] said to whoever is about to write
   */
  async function isThere(throughLink = false) {
    for (const place of [dirname(folder), folder]) {
      const info = await lstat(place).catch((error) => {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
        throw error
      })
      if (info?.isDirectory()) continue
      if (info && throughLink) throw Object.assign(new Error(`${place} is not a folder`), { code: 'ENOTDIR' })
      return false
    }
    return true
  }

  async function makeFolder() {
    await ready()
    if (!(await isThere(true))) {
      await mkdir(folder, { mode: 0o700 }).catch((error) => {
        if (error?.code !== 'EEXIST') throw error
      })
    }
    // Neither for git: what an AI only suggested is nobody's change yet.
    await ignoredByGit(folder)
  }

  /**
   * What a file says, or null for one that is not what it should be. Throws
   * where the disk does not say what it holds.
   * @param {string} file
   * @param {import('./history.mjs').Key[]} keys
   */
  async function readShaped(file, keys) {
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.size > LONGEST_FILE) return null
      return shaped(JSON.parse(await readFile(file, 'utf8')), keys)
    } catch (error) {
      if (error instanceof SyntaxError || error?.code === 'ENOENT') return null
      throw error
    }
  }

  /** @param {string} id @returns {Promise<Said | null>} */
  async function readSaid(id) {
    const said = await readShaped(fileOf(id), PROPOSAL_KEYS)
    if (!said || said.id !== id || !isPath(said.path)) return null
    const { action, from } = said
    if ((action === 'rename') !== (from !== undefined) || (from !== undefined && !isPath(from))) return null
    const sides = SIDES[/** @type {Proposal['action']} */ (action)]
    for (const side of ['base', 'after']) if ((said[side] !== undefined) !== sides.includes(side)) return null
    said.actor = shaped(said.actor, ACTOR_KEYS)
    return said
  }

  /** @param {string} id @returns {Promise<Settled | null>} */
  async function readSettled(id) {
    const settled = await readShaped(settledFileOf(id), SETTLED_KEYS)
    if (settled) settled.by = shaped(settled.by, ACTOR_KEYS)
    return settled
  }

  /**
   * One suggestion. `settled` is 'unknown' where somebody settled it and nobody
   * can read how: it does not wait any more, and more is not to be said.
   * @typedef {{ said: Said, settled: Settled | 'unknown' | null }} Found
   */

  /**
   * What was read already: an AI asks for the list with every note it reads. No
   * server writes either file again, but where two PCs settled one, the sync
   * program puts one file in the place of the other. So that has its stamp here.
   * @type {{ said: Map<string, Said>, settled: Map<string, { stamp: string, settled: Settled }> }}
   */
  const read = { said: new Map(), settled: new Map() }

  /** @param {string} id @returns {Promise<Settled | null>} */
  async function settledAs(id) {
    const info = await lstat(settledFileOf(id)).catch(() => null)
    const stamp = `${info?.mtimeMs} ${info?.size}`
    const before = read.settled.get(id)
    if (info && before?.stamp === stamp) return before.settled
    const settled = await readSettled(id)
    if (settled) read.settled.set(id, { stamp, settled })
    return settled
  }

  /**
   * All there are, whoever made them, in no order.
   * @param {(error: unknown) => void} [onUnread] told of a file that could not be read, which costs only itself
   * @returns {Promise<Found[]>}
   */
  async function all(onUnread = () => {}) {
    if (!(await isThere())) return []
    /** @type {Set<string>} */
    const ids = new Set()
    /** @type {Set<string>} */
    const settledIds = new Set()
    for (const name of await readdir(folder)) {
      const [, id, settled] = NAME.exec(name) ?? []
      if (id) (settled ? settledIds : ids).add(id)
    }
    for (const id of read.said.keys()) if (!ids.has(id)) read.said.delete(id)
    for (const id of read.settled.keys()) if (!settledIds.has(id)) read.settled.delete(id)
    /** @type {Found[]} */
    const found = []
    const left = [...ids]
    await Promise.all(
      Array.from({ length: READ_AT_ONCE }, async () => {
        for (let id = left.pop(); id !== undefined; id = left.pop()) {
          const said = read.said.get(id) ?? (await readSaid(id).catch(onUnread))
          if (!said) continue
          read.said.set(id, said)
          if (!settledIds.has(id)) {
            found.push({ said, settled: null })
            continue
          }
          const settled = await settledAs(id).catch(onUnread)
          found.push({ said, settled: settled ?? 'unknown' })
        }
      }),
    )
    return found
  }

  /** One as it is now, whatever was read before. @param {string} id @returns {Promise<Found | null>} */
  async function one(id) {
    if (!ID.test(id) || !(await isThere())) return null
    const said = await readSaid(id)
    if (!said) return null
    // Looked for before it is read: one that comes in between is no file that cannot be read.
    const isSettled = await lstat(settledFileOf(id)).then(() => true, (error) => {
      if (error?.code === 'ENOENT') return false
      throw error
    })
    return { said, settled: isSettled ? ((await readSettled(id)) ?? 'unknown') : null }
  }

  // --- What was erased ---

  /**
   * The erasing that counts for a suggestion: what came before it is not known any more.
   * @param {Said} said
   * @param {Erasures} lines
   */
  function erasingOf({ id, path, from }, lines) {
    const [a, b] = [lines.of(path, id), lines.of(from, id)]
    return a && b ? (a.time > b.time ? a : b) : (a ?? b ?? null)
  }

  /** @param {Found[]} found */
  const erasedFor = async (found) =>
    found.length === 0 ? erasures() : erased(Math.min(...found.map(({ said }) => parseInt(said.id.slice(0, 9), 36))))

  /** Whether the task it is for was erased since: another PC may have made it. @param {Said} said @param {Erasures} lines */
  const isTaskErased = ({ id, task }, lines) => lines.of(task, id) !== undefined

  /**
   * One as somebody may be told of it, or null. One that was settled when its
   * note's history was erased, or since, stays: that is how the AI hears why.
   * @param {Found} found
   * @param {Erasures} lines
   */
  function toldOf({ said, settled }, lines) {
    if (settled === 'unknown') return null
    const line = erasingOf(said, lines)
    if (line !== null && (settled === null || settled.time < line.time)) return null
    return { proposal: whole(isTaskErased(said, lines) ? withoutTask(said) : said, settled), isErased: line !== null }
  }

  /** @param {any} error */
  const notRead = (error) =>
    error instanceof HistoryRefusal ? error : new HistoryRefusal(503, `The suggestions could not be read. (${codeOf(error)})`)

  /** @param {string} id */
  async function known(id) {
    try {
      const found = await one(id)
      return found && toldOf(found, await erasedFor([found]))
    } catch (error) {
      throw notRead(error)
    }
  }

  // --- Making one ---

  let turn = Promise.resolve()
  /**
   * One at a time: ten alike sent at once are one, and the last that may wait
   * is not taken twice.
   * @template T @param {() => Promise<T>} work @returns {Promise<T>}
   */
  function inTurn(work) {
    const done = turn.then(work)
    turn = done.then(() => undefined, () => undefined)
    return done
  }

  /** @type {Proposals['keep']} */
  async function keep(change, by) {
    const { action, path, from } = change
    const [was, is] = [sideOf(change.before), sideOf(change.after)]
    // Known by its hash alone, so it may be of any size.
    if (action === 'rename' && was.hash) was.none = undefined
    if (was.none === 'too-big' || is.none === 'too-big') {
      throw new HistoryRefusal(413, `"${path}" is too big to keep a copy of, so an AI cannot change it.`)
    }
    try {
      if (was.none || is.none) throw new Error('nobody could read what it is about')
      return await inTurn(async () => {
        const found = await all()
        const lines = await erasedFor(found)
        const waiting = found.filter(({ said, settled }) => settled === null && sameActor(said.actor, by.actor) && !erasingOf(said, lines))
        /** @type {[string | undefined, Buffer | null][]} */
        const sides = [[was.hash, was.body], [is.hash, is.body]]
        const keepTexts = async () => {
          for (const [hash, body] of sides) if (hash && body && !(await texts.has(hash))) await texts.keep(hash, body)
        }
        const same = waiting.find(
          ({ said }) =>
            said.action === action && said.path === path && said.from === from && said.base === was.hash && said.after === is.hash,
        )
        if (same) {
          await keepTexts()
          return { proposal: whole(same.said, null), isNew: false }
        }
        if (waiting.length >= MOST_WAITING) {
          throw new HistoryRefusal(
            423,
            `${by.actor.name} has ${MOST_WAITING} changes waiting for approval already. Nothing was kept. Ask the user to look at them first.`,
          )
        }
        const release = texts.hold([was.hash, is.hash])
        try {
          await makeFolder()
          // Also one that is there: it is made young again.
          for (const [hash, body] of sides) if (hash && body) await texts.keep(hash, body)
          const { kind, id: name, name: label, via } = by.actor
          const { id, time } = stamp()
          /** @type {Said} */
          const said = shaped(
            {
              id, time, action, path, from, base: was.hash, after: is.hash,
              actor: { kind, id: name, name: label, ...(via === undefined ? {} : { via }) },
              session: by.session ?? 'none',
              why: by.why,
              task: by.task,
            },
            PROPOSAL_KEYS,
          )
          const temporary = join(folder, temporaryName())
          try {
            await writeFile(temporary, `${JSON.stringify(said)}\n`, { mode: 0o600, flag: 'wx', flush: true })
            await rename(temporary, fileOf(id))
          } catch (error) {
            await unlink(temporary).catch(() => {})
            throw error
          }
          // From here on it names them. Another process may have swept them away just before.
          await keepTexts()
          return { proposal: whole(said, null), isNew: true }
        } finally {
          release()
        }
      })
    } catch (error) {
      if (error instanceof HistoryRefusal && error.status === 423) throw error
      process.stderr.write(`SpaceLink: a suggestion could not be kept (${error?.message ?? error}).\n`)
      throw new HistoryRefusal(503, 'The suggestion could not be kept, and nothing was changed.')
    }
  }

  // --- Settling one ---

  /**
   * Make the file that settles one, whole or not at all.
   * @param {string} id
   * @param {Settled} settled
   * @returns {Promise<boolean>} false when somebody else did already
   */
  async function makeSettled(id, settled) {
    const text = `${JSON.stringify(shaped(settled, SETTLED_KEYS))}\n`
    const file = settledFileOf(id)
    const temporary = join(folder, temporaryName())
    try {
      await writeFile(temporary, text, { mode: 0o600, flag: 'wx', flush: true })
      try {
        // A link is never made over what is there.
        await link(temporary, file)
        return true
      } catch (error) {
        if (error?.code === 'EEXIST') return false
      }
      // Some disks know no links. This one is not whole at once, but it is one alone.
      const handle = await open(file, 'wx', 0o600).catch((error) => {
        if (error?.code === 'EEXIST') return null
        throw error
      })
      if (!handle) return false
      try {
        await handle.writeFile(text)
        await handle.sync()
      } catch (error) {
        await unlink(file).catch(() => {})
        throw error
      } finally {
        await handle.close()
      }
      return true
    } finally {
      await unlink(temporary).catch(() => {})
    }
  }

  /**
   * @param {string} id
   * @param {Decision} decision
   * @param {number} [time]
   * @returns {ReturnType<Proposals['settle']>}
   */
  async function settle(id, { result, by, reason, entry }, time = Date.now()) {
    const found = await known(id)
    if (!found) return null
    const { proposal: said } = found
    if (said.state === 'settled') return { proposal: said, already: true }
    /** @type {Settled} */
    const settled = { result, time, by, reason, entry }
    try {
      if (await makeSettled(id, settled)) return { proposal: whole(said, settled), already: false }
      for (let look = 1; ; look += 1) {
        const other = await readSettled(id)
        if (other) return { proposal: whole(said, other), already: true }
        if (look === LOOKS) return null
        await new Promise((done) => setTimeout(done, 20))
      }
    } catch (error) {
      throw new HistoryRefusal(503, `The suggestion could not be settled, and nothing was changed. (${codeOf(error)})`)
    }
  }

  /** @type {Proposals['reopen']} */
  async function reopen(id, entry) {
    const settled = await readSettled(id)
    if (settled?.result !== 'accepted' || settled.entry !== entry) return
    await unlink(settledFileOf(id))
    read.settled.delete(id)
  }

  // --- Asked about them ---

  /** @type {Proposals['list']} */
  async function list({ state, path, limit = 100, before }, can, may) {
    try {
      const found = await all()
      const lines = await erasedFor(found)
      const told = found.flatMap((some) => toldOf(some, lines)?.proposal ?? []).filter(can)
      const seen = may && (await openTo(told, may))
      const theirs = told
        .flatMap((one) => (!seen || seen.get(one.id) ? one : seen.has(one.id) ? withoutTask(one) : []))
        .sort((a, b) => (a.id < b.id ? 1 : -1))
      const fits = theirs.filter(
        (one) =>
          (state === undefined || one.state === state) &&
          (path === undefined || one.path === path || one.from === path) &&
          (before === undefined || one.id < before),
      )
      const proposals = fits.slice(0, limit)
      return {
        proposals,
        next: fits.length > limit ? proposals[limit - 1].id : null,
        waiting: theirs.filter((one) => one.state === 'waiting').length,
      }
    } catch (error) {
      throw notRead(error)
    }
  }

  /** @type {Proposals['text']} */
  async function text(id, side) {
    const found = await known(id)
    if (!found) return null
    const hash = found.isErased ? undefined : found.proposal[side]
    return { proposal: found.proposal, body: hash ? await texts.read(hash) : null }
  }

  // --- With the history ---

  /** @param {Said} said */
  const hashesOf = ({ base, after }) => [base, after].filter((hash) => hash !== undefined)

  /**
   * Those that wait and are erased: their AI is told that they were turned down.
   * @param {Found[]} found
   * @param {Erasures} lines
   */
  async function turnDown(found, lines) {
    for (const { said, settled } of found) {
      const line = settled === null ? erasingOf(said, lines) : null
      if (!line) continue
      // The clock may have been put back since that line.
      const decision = { result: /** @type {const} */ ('rejected'), time: Math.max(Date.now(), line.time), by: line.actor, reason: ERASED }
      if (await makeSettled(said.id, decision)) onSettled?.(whole(said, decision))
    }
  }

  return {
    keep, list, text, settle, reopen,

    isOpen: async (proposal, may) => (await openTo([proposal], may)).has(proposal.id),

    async find(id) {
      return (await known(id))?.proposal ?? null
    },

    async about(names) {
      const found = await all((error) => {
        throw error
      })
      return found.flatMap(({ said }) => (names.has(said.path) || names.has(said.from ?? '') ? [said] : []))
    },

    async erase(gone) {
      const those = await all()
      const found = those.filter(({ said }) => erasingOf(said, gone))
      await turnDown(found, gone)
      for (const { said } of those) {
        if (!isTaskErased(said, gone)) continue
        await blankIn(fileOf(said.id), () => said.task).catch(unlessGone)
        read.said.delete(said.id)
      }
      return new Set(found.flatMap(({ said }) => hashesOf(said)))
    },

    async texts() {
      let isWhole = true
      const found = await all(() => void (isWhole = false))
      const lines = await erasedFor(found)
      /** @type {Set<string>} */
      const waiting = new Set()
      /** @type {Map<string, number>} */
      const settledAt = new Map()
      for (const { said, settled } of found) {
        if (erasingOf(said, lines)) continue
        for (const hash of hashesOf(said)) {
          if (settled === null || settled === 'unknown') waiting.add(hash)
          else if ((settledAt.get(hash) ?? -Infinity) < settled.time) settledAt.set(hash, settled.time)
        }
      }
      return { waiting, settled: settledAt, isWhole }
    },

    async sweep(now) {
      if (!(await isThere())) return
      const found = await all()
      // From a PC that did not know of it yet. It would come back once that line is too old to be kept.
      await turnDown(found, await erasedFor(found))
      for (const name of await readdir(folder)) {
        const file = join(folder, name)
        const [, id, isSettled] = NAME.exec(name) ?? []
        if (!isSettled && !name.startsWith(TEMP_PREFIX)) continue
        const changedAt = async () => (await lstat(file).catch(() => null))?.mtimeMs ?? now
        // One the disk does not give now stays for another time.
        const settledAt = async () => (await readSettled(id).then((settled) => settled?.time, () => now)) ?? (await changedAt())
        const old = isSettled ? (await settledAt()) + SETTLED_KEPT_MS : (await changedAt()) + TEMP_KEPT_MS
        if (now <= old) continue
        // The other way round it would wait again if this ended in between.
        if (isSettled) await unlink(fileOf(id)).catch(unlessGone)
        await unlink(file).catch(unlessGone)
      }
    },
  }
}

/** @param {any} error */
function unlessGone(error) {
  if (error?.code !== 'ENOENT') throw error
}
