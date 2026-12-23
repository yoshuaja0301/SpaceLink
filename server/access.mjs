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
/** @typedef {'none' | 'read' | 'propose' | 'write'} Access */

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
const LEVELS = ['none', 'read', 'propose', 'write']

/** @param {Access} a @param {Access} b */
const lower = (a, b) => (LEVELS.indexOf(a) <= LEVELS.indexOf(b) ? a : b)

const PLAIN = /^[\x20-\x7e]*$/

/**
 * A name as a disk that ignores letter case compares it, whatever way its
 * accents are composed. Small letters that share a capital are one (σ and ς, s
 * and ſ), which `foldName` tells apart outside ASCII. An accented letter whose
 * capital takes two characters (ΐ) comes apart in capitals, so composing it once
 * more is what makes both spellings one.
 * @param {string} name
 */
function fold(name) {
  let folded = ''
  for (const character of name.normalize('NFC')) {
    const upper = character.toUpperCase()
    folded += ([...upper].length === 1 ? upper : character).toLowerCase()
  }
  return folded.normalize('NFC')
}

/**
 * A path as names to compare: folded as a disk that ignores letter case does,
 * accents composed, and without the dots and spaces at the end of a name that
 * Windows does not see. Null for one that climbs, or that has a name with
 * nothing left in it.
 * @param {unknown} path
 * @returns {string[] | null}
 */
function keyOf(path) {
  if (typeof path !== 'string' || path.includes('\0')) return null
  const names = path
    .split(/[\\/]/)
    .filter((name) => name !== '')
    .map((name) => {
      // Most names are plain letters, and this is asked of every file listed.
      const folded = PLAIN.test(name) ? name.toLowerCase() : fold(name)
      let end = folded.length
      while (end > 0 && (folded[end - 1] === '.' || folded[end - 1] === ' ')) end -= 1
      return folded.slice(0, end)
    })
  return names.includes('') ? null : names
}

/**
 * @param {unknown} word
 * @param {ActorKind} kind
 * @returns {Access}
 */
function levelOf(word, kind) {
  const level = LEVELS.find((one) => one === word)
  // A word from a newer version may mean less than any known here.
  if (!level) return 'none'
  // Suggesting is for AIs. A person who may not write may still read.
  return level === 'propose' && kind === 'person' ? 'read' : level
}

/** @typedef {{ names: string[], level: Access }[]} Parsed */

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
 * back, so everything not named otherwise is.
 * @param {unknown} rules
 * @param {ActorKind} kind
 * @returns {Parsed}
 */
function parse(rules, kind) {
  /** @type {Parsed} */
  const list = (Array.isArray(rules) ? rules : [null]).map((rule) => {
    const names = keyOf(rule?.folder)
    return names ? { names, level: levelOf(rule.access, kind) } : { names: [], level: 'none' }
  })
  // Nothing said about the rest: a person may, an AI may not.
  if (!list.some(({ names }) => names.length === 0)) list.push({ names: [], level: kind === 'person' ? 'write' : 'none' })
  return list
}

/**
 * Whether a rule for `folder` counts for `path`: the folder itself, what is in
 * it, and the note beside it with its name (`Private` is `Private.md` too).
 * @param {string[]} folder
 * @param {string[]} path
 */
function covers(folder, path) {
  if (folder.length > path.length) return false
  const last = folder.length - 1
  return folder.every(
    (name, at) => name === path[at] || (at === last && path.length === folder.length && `${name}.md` === path[at]),
  )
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
  const names = keyOf(path)
  if (!names || names.length === 0) return 'none'
  let depth = -1
  /** @type {Access} */
  let level = 'none'
  for (const rule of parsed(rules, kind)) {
    if (rule.names.length < depth || !covers(rule.names, names)) continue
    level = rule.names.length > depth ? rule.level : lower(level, rule.level)
    depth = rule.names.length
  }
  return level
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
  return rules !== null && rules !== undefined && parsed(rules, kind).some(({ level }) => level === 'none')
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
