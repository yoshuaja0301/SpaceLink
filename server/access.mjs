// @ts-check
/**
 * Who may see and change what: the rules of a key, an account or an AI app,
 * asked about one path.
 *
 * Every answer the server gives about a file goes through here, so there is one
 * place where a rule is read. What it cannot read, it answers with less and
 * never with more. `crates/spacelink-server/src/access.rs` is the same in Rust,
 * and `testing/fixtures/access-cases.json` is what both are held to.
 */
/** `propose` is for an AI: a person decides on what it suggests. @typedef {'none' | 'read' | 'propose' | 'write'} Access */

/**
 * One line of a list of rules: what may be done in `folder`, in everything
 * under it, and to the note that carries its name. `''` is everything that no
 * other rule names.
 * @typedef {{ folder: string, access: string }} Rule
 */

/**
 * A list as it stands in the keys or the accounts file. Null, or nothing at
 * all, is somebody nobody made rules for, who may do everything.
 * @typedef {Rule[] | null | undefined} Rules
 */

/** @typedef {'person' | 'ai' | 'outside'} ActorKind */

/**
 * Who made a change. `id` is 'owner', an account's, a key's, an app's or
 * 'outside'; `via` is what they came in with, and `device` a label for people.
 * @typedef {object} Actor
 * @property {ActorKind} kind
 * @property {string} id
 * @property {string} name for people to read
 * @property {'token' | 'account' | 'key' | 'app'} [via]
 * @property {string} [device]
 */

/** @type {Access[]} From the least to the most. */
export const LEVELS = ['none', 'read', 'propose', 'write']

/** @param {Access} a @param {Access} b */
const lower = (a, b) => (LEVELS.indexOf(a) <= LEVELS.indexOf(b) ? a : b)

/** A path most of them are: plain letters, and nothing in it that is to be taken off. */
const PLAIN = /^[\x20-\x7e]*$/
const UNTIDY = /\\|\/\/|[. ](?:\/|$)|^\/|\/$/

/**
 * Characters nobody sees, which the disks of older Macs do not see either:
 * `Priv\u200cate` opens `Private` there.
 */
const UNSEEN = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g

/**
 * A name as a disk that ignores letter case compares it, whatever way its
 * accents are composed. Every letter is the small one of its capital, so those
 * that share one are the same (σ and ς, s and ſ), and one whose capital is two
 * is two (ß is ss, as a Mac has it); small first, or ẞ stays itself. An accented
 * letter may come apart in capitals (ΐ), so composing it once more is what makes
 * both spellings one.
 * @param {string} name
 */
function fold(name) {
  return name
    .replace(UNSEEN, '')
    .normalize('NFC')
    .toLowerCase()
    // Each by itself: at the end of a word Σ becomes another small letter. Only
    // those that have a capital: most scripts and all pictures have none.
    .replace(/(?![a-z])\p{Changes_When_Uppercased}/gu, (letter) => Array.from(letter.toUpperCase(), (capital) => capital.toLowerCase()).join(''))
    .normalize('NFC')
}

/**
 * A path to compare, its names joined by `/`: folded as a disk that ignores
 * letter case does, accents composed, and without the dots and spaces at the
 * end of a name that Windows does not see. Null for one that climbs, or that
 * has a name with nothing left in it.
 * @param {unknown} path
 * @returns {string | null}
 */
export function keyOf(path) {
  if (typeof path !== 'string' || path.includes('\0')) return null
  // Asked of every file listed.
  if (PLAIN.test(path) && !UNTIDY.test(path)) return path.toLowerCase()
  const names = path
    .split(/[\\/]/)
    .filter((name) => name !== '')
    .map((name) => {
      const folded = PLAIN.test(name) ? name.toLowerCase() : fold(name)
      let end = folded.length
      while (end > 0 && (folded[end - 1] === '.' || folded[end - 1] === ' ')) end -= 1
      return folded.slice(0, end)
    })
  return names.includes('') ? null : names.join('/')
}

/**
 * @param {unknown} word
 * @param {ActorKind} kind
 * @returns {Access}
 */
function levelOf(word, kind) {
  // A person decides on suggestions and makes none. One who was given no more may read.
  if (word === 'propose' && kind === 'person') return 'read'
  // A word from a newer version may mean less than any known here.
  return LEVELS.find((one) => one === word) ?? 'none'
}

/** What counts in each folder a rule names; `''` is everything not named. @typedef {Map<string, Access>} Parsed */

/**
 * Lists asked about before, ready to compare: a listing asks once for every
 * file, and with twenty rules reading them again was most of the work.
 * @type {Record<'person' | 'ai', WeakMap<object, Parsed>>}
 */
const known = { person: new WeakMap(), ai: new WeakMap() }

/**
 * The rules, ready to compare. A list is not to be changed once it has been
 * asked about: whoever has new rules has a new list.
 * @param {unknown} rules a list that is there
 * @param {ActorKind} kind
 * @returns {Parsed}
 */
function parsed(rules, kind) {
  if (typeof rules !== 'object' || rules === null) return parse(rules, kind)
  const lists = kind === 'person' ? known.person : known.ai
  let list = lists.get(rules)
  if (!list) lists.set(rules, (list = parse(rules, kind)))
  return list
}

/**
 * One that does not say which folder it is about was meant to keep something
 * back, so everything not named otherwise is. Of two for one folder the one
 * that allows less counts.
 * @param {unknown} rules
 * @param {ActorKind} kind
 * @returns {Parsed}
 */
function parse(rules, kind) {
  /** @type {Parsed} */
  const list = new Map()
  for (const rule of Array.isArray(rules) ? rules : [null]) {
    const key = keyOf(rule?.folder)
    const level = key === null ? 'none' : levelOf(rule.access, kind)
    const before = list.get(key ?? '')
    list.set(key ?? '', before ? lower(before, level) : level)
  }
  // Nothing said about the rest: a person may, an AI may not.
  if (!list.has('')) list.set('', kind === 'person' ? 'write' : 'none')
  return list
}

/**
 * What counts at `key`: the rule that names the most folders on the way to it.
 *
 * A rule for a folder counts for what is in it and for the note beside it with
 * its name (`Private` is `Private.md` too), and for what would be in a folder
 * with the name of that note: a save there goes wrong when the note is there,
 * which would tell.
 * @param {Parsed} rules
 * @param {string} key
 * @returns {Access}
 */
function levelAt(rules, key) {
  for (let end = key.length; end > 0; end = key.lastIndexOf('/', end - 1)) {
    const folder = key.slice(0, end)
    const named = rules.get(folder)
    const asNote = folder.endsWith('.md') ? rules.get(folder.slice(0, -3)) : undefined
    if (named && asNote) return lower(named, asNote)
    if (named ?? asNote) return /** @type {Access} */ (named ?? asNote)
  }
  return rules.get('') ?? 'none'
}

/**
 * What somebody with these rules may do with the file at `path`.
 *
 * The rule that names the most folders on the way to it counts, and of two
 * that name as many the one that allows less.
 * @param {Rules} rules
 * @param {ActorKind} kind anybody but a person is held to what an AI is
 * @param {string} path relative to the vault, as `VaultStore.resolvePath` gives it
 * @returns {Access}
 */
export function accessFor(rules, kind, path) {
  if (rules === null || rules === undefined) return 'write'
  const key = keyOf(path)
  return key ? levelAt(parsed(rules, kind), key) : 'none'
}

/**
 * Whether somebody may see anything in this folder: itself, or one in it that a
 * rule of its own opens.
 * @param {Rules} rules
 * @param {ActorKind} kind
 * @param {string} folder
 */
export function mayLookInto(rules, kind, folder) {
  if (accessFor(rules, kind, folder) !== 'none') return true
  const key = keyOf(folder)
  return key !== null && [...parsed(rules, kind)].some(([named, level]) => level !== 'none' && named.startsWith(`${key}/`))
}

/**
 * Whether that is at least `level`.
 * @param {Rules} rules
 * @param {ActorKind} kind
 * @param {string} path
 * @param {Access} level
 */
export function can(rules, kind, path, level) {
  const wanted = LEVELS.indexOf(level)
  // A level that does not exist is nobody's, rather than everybody's.
  return wanted !== -1 && LEVELS.indexOf(accessFor(rules, kind, path)) >= wanted
}

/**
 * Whether anything may be hidden from somebody with these rules. A count of all
 * the notes would tell them of it.
 * @param {Rules} rules
 * @param {ActorKind} kind
 */
export function isRestricted(rules, kind) {
  return rules !== null && rules !== undefined && [...parsed(rules, kind).values()].includes('none')
}

/**
 * The one list of somebody held to several, each asked as the kind of actor it
 * was made for: at every folder one of them names, the least that all of them
 * allow. `''` is always in it, and first, so it means the same whoever reads
 * it. Null when there is no list at all.
 * @param {{ rules: Rules, kind: ActorKind }[]} lists
 * @returns {{ folder: string, access: Access }[] | null}
 */
export function lowerOf(lists) {
  const there = lists.filter(({ rules }) => rules !== null && rules !== undefined)
  if (there.length === 0) return null
  /** The folders, as they were first written. @type {Map<string, string>} */
  const folders = new Map([['', '']])
  for (const { rules } of there) {
    for (const rule of Array.isArray(rules) ? rules : []) {
      const key = keyOf(rule?.folder)
      if (key !== null && !folders.has(key)) folders.set(key, rule.folder)
    }
  }
  return [...folders].map(([key, folder]) => ({
    folder,
    access: there.map(({ rules, kind }) => levelAt(parsed(rules, kind), key)).reduce(lower),
  }))
}

/**
 * That list as whoever is held to it is told of it: without the folders that
 * are hidden from them, whose names would tell of them.
 * @param {Rule[] | null} list as `lowerOf` gives it
 * @returns {Rule[]}
 */
export function toldOf(list) {
  if (!list) return [{ folder: '', access: 'write' }]
  return list.filter(({ folder, access }) => access !== 'none' || folder === '')
}

/**
 * The rules an entry of the keys or the accounts file holds. Without a list a
 * person may do everything; an AI has to be let in.
 * @param {ActorKind} kind
 * @param {unknown} access
 * @returns {Rules}
 */
export function rulesOf(kind, access) {
  if (access === undefined || access === null) return kind === 'person' ? null : []
  return /** @type {Rules} */ (access)
}

/** Since when a folder may be read, by its name; 0 is always. Of two the deeper one counts. @typedef {Record<string, number>} Opened */

/**
 * Since when somebody may read each folder, worked out anew as their rules are
 * replaced. A folder that opens for them has a past from when it was not for
 * them, and nothing but this says so: the rules only say what holds now.
 *
 * Written down is only what differs from the folder around it, and a time that
 * stands there already stays. A folder that is hidden has none: should it open
 * again, it does so from then on.
 * @param {{ rules: Rules, opened?: unknown }} before what the entry said until now
 * @param {Rules} rules what it says from now on
 * @param {ActorKind} kind
 * @param {number} now
 * @returns {Opened | undefined} nothing when all of it was always to be read
 */
export function openedSince(before, rules, kind, now) {
  /** The folders, as they are written. @type {Map<string, string>} */
  const folders = new Map([['', '']])
  /** @type {Map<string, number>} */
  const was = new Map()
  for (const list of [before.rules, rules]) {
    for (const rule of Array.isArray(list) ? list : []) {
      const key = keyOf(rule?.folder)
      if (key) folders.set(key, rule.folder)
    }
  }
  const { opened } = before
  for (const [folder, time] of typeof opened === 'object' && opened !== null && !Array.isArray(opened) ? Object.entries(opened) : []) {
    const key = keyOf(folder)
    if (key === null || !Number.isSafeInteger(time) || time < 0) continue
    if (key) folders.set(key, folder)
    was.set(key, time)
  }

  const mayRead = (/** @type {Rules} */ list, /** @type {string} */ key) =>
    list === null || list === undefined || levelAt(parsed(list, kind), key) !== 'none'
  const depthOf = (/** @type {string} */ key) => (key === '' ? 0 : key.split('/').length)
  /** What counts at `key` by such a list: its own time, or that of the nearest folder around it. */
  const timeAt = (/** @type {Map<string, number>} */ times, /** @type {string} */ key) => {
    for (let end = key.length; end > 0; end = key.lastIndexOf('/', end - 1)) {
      const time = times.get(key.slice(0, end))
      if (time !== undefined) return time
    }
    return times.get('') ?? 0
  }

  /** @type {Map<string, number>} */
  const is = new Map()
  for (const key of [...folders.keys()].sort((a, b) => depthOf(a) - depthOf(b))) {
    if (!mayRead(rules, key)) continue
    const time = mayRead(before.rules, key) ? timeAt(was, key) : now
    if (time === now || was.has(key) || time !== timeAt(is, key)) is.set(key, time)
  }
  return is.size > 0 ? Object.fromEntries([...is].map(([key, time]) => [folders.get(key), time])) : undefined
}

/**
 * Whether Windows may know something else by this path: `PRIVAT~1` is `Private`
 * there, and `x.md::$DATA` is `x.md`. No rule sees through that.
 * @param {string} path
 */
export function mayBeSecondName(path) {
  return /:|~[0-9]/.test(path)
}

/**
 * Whether two actors are one. An app may call itself by the id of a key, and is
 * still not that key; the name and the device are only labels.
 * @param {Actor} a
 * @param {Actor} b
 */
export function sameActor(a, b) {
  return a.kind === b.kind && a.via === b.via && a.id === b.id
}
