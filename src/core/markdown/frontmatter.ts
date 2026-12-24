/**
 * SpaceLink — writing frontmatter back into a note.
 *
 * ## Only the lines of the property that changed
 *
 * The block at the top of a note holds more than this app understands:
 * comments, keys with several levels, text over many lines, spellings somebody
 * chose. So an edit never writes the block from what the parser made of it. It
 * finds the lines of the one property, replaces those, and leaves every other
 * character of the note where it was — the body included.
 *
 * ## Refusing rather than guessing
 *
 * `parseFrontmatter` reads a subset of YAML, and reads some of the rest wrongly
 * without saying so. An edit that cannot be told to be safe is refused, with
 * the sentence to show, and the note stays as it is. What was written is also
 * read back before it is given to anyone: the property must have the wanted
 * value, and every other one must still be the same lines with the same value.
 */
import type { NoteFrontmatter } from '../../types'
import { parseFrontmatter } from './parse'

export type PropertyScalar = string | number | boolean | null

/** A property value this can write. */
export type PropertyValue = PropertyScalar | readonly PropertyScalar[]

export interface PropertyEdit {
  source: string
  /** Set when nothing was changed, with the sentence to show. */
  refused?: string
}

const UNSAFE =
  'These properties are written in a way SpaceLink cannot change safely. Edit them in the text of the note.'
const LEVELS = 'This property has several levels. Edit it in the text of the note.'
const LINES = 'This property has several lines. Edit it in the text of the note.'

/* ------------------------------------------------------------------ *
 * Values and keys as YAML
 * ------------------------------------------------------------------ */

/**
 * Characters that make a scalar mean something other than itself in YAML.
 *
 * Anything matching goes in quotes. The list is deliberately wide — a quoted
 * string always reads back as the same string, so over-quoting costs nothing
 * but a pair of characters, while under-quoting silently changes a value.
 */
const NEEDS_QUOTES = /^$|^[\s>|*&!%@`'"[{\]},#-]|^\?(?:\s|$)|[:#]\s|\s#|:$|\s$|[\t\r\n]/
const NOT_TEXT =
  /^(?:true|false|yes|no|on|off|null|~|0x[\da-f]+|0o[0-7]+|[+-]?\.inf|\.nan|[+-]?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i

/** Characters YAML does not allow in a file, in any spelling the parser reads. */
const UNPRINTABLE = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/

/** Where a value is written, which decides what it may hold without quotes. */
interface Place {
  /** Inside `[a, b]`. */
  flow?: boolean
  /** Followed by a comment on the same line. */
  commented?: boolean
}

function quoted(value: string): string {
  // Single quotes for a value that holds quotes or backslashes: they need no
  // escapes there. Only double quotes can hold a line break.
  if (/["\\]/.test(value) && !/[\t\r\n]/.test(value)) return `'${value.replace(/'/g, "''")}'`
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return `"${escaped.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`
}

/** A scalar, quoted when it would not read back as itself. */
function scalar(value: PropertyScalar, place: Place = {}): string {
  if (typeof value !== 'string') return String(value)
  // An apostrophe or a bracket is harmless on its own, but the parser takes it
  // for the start of something when a comma or a comment follows.
  const unclear = (place.flow && /[,[\]{}"']/.test(value)) || (place.commented && /["'[\]{}]/.test(value))
  return unclear || !isPlain(value) ? quoted(value) : value
}

/** Whether a text reads back as itself without quotes, where no comma or comment follows. */
export const isPlain = (value: string): boolean => !NEEDS_QUOTES.test(value) && !NOT_TEXT.test(value)

/** A key, quoted when it would not read back as itself. */
function keyText(key: string): string {
  return /^[\s\-?:,[\]{}#&*!|>'"%@`]|["'\t\r\n]|:\s|\s#|:$|\s$|^<<$/.test(key) ? quoted(key) : key
}

function isScalar(value: unknown): value is PropertyScalar {
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return !UNPRINTABLE.test(value)
  return value === null || typeof value === 'boolean'
}

/** A new `key: value`, or a key with a list under it. Null when it has no spelling. */
function newEntry(key: string, value: unknown): string[] | null {
  if (key === '' || UNPRINTABLE.test(key)) return null
  const name = keyText(key)
  if (value === null) return [`${name}:`]
  if (Array.isArray(value)) {
    if (!value.every(isScalar)) return null
    if (value.length === 0) return [`${name}: []`]
    return [`${name}:`, ...value.map((item) => `  - ${scalar(item)}`)]
  }
  return isScalar(value) ? [`${name}: ${scalar(value)}`] : null
}

/**
 * The YAML for a set of properties, without the `---` fences.
 *
 * What has no spelling is left out, so this is only for a note that has no
 * block yet.
 */
export function serializeFrontmatter(properties: Readonly<Record<string, unknown>>): string {
  return Object.entries(properties)
    .flatMap(([key, value]) => newEntry(key, value) ?? [])
    .join('\n')
}

/* ------------------------------------------------------------------ *
 * The block, line by line
 * ------------------------------------------------------------------ */

interface Block {
  /** Everything up to the first line of the block, a byte order mark included. */
  open: string
  /** The lines between the fences, each with its line ending. */
  lines: string[]
  /** The closing fence and everything after it. */
  rest: string
  body: string
  values: NoteFrontmatter
}

function readBlock(source: string): Block | null {
  // The parser looks for `---` at the very start, where some Windows programs
  // put a byte order mark.
  const from = source.startsWith('\uFEFF') ? 1 : 0
  const { frontmatter, raw, body, bodyOffset } = parseFrontmatter(source.slice(from))
  if (bodyOffset === 0) return null
  const start = source.indexOf('\n') + 1
  let end = start + raw.length
  if (source.startsWith('\r\n', end)) end += 2
  else if (source[end] === '\n') end += 1
  return {
    open: source.slice(0, start),
    lines: source.slice(start, end).match(/[^\n]*\n/g) ?? [],
    rest: source.slice(end),
    body,
    values: frontmatter,
  }
}

/** What the parser makes of some YAML. */
function read(yaml: string): NoteFrontmatter {
  return parseFrontmatter(`---\n${yaml}\n---\n`).frontmatter
}

function own(values: NoteFrontmatter, key: string): unknown {
  return Object.hasOwn(values, key) ? values[key] : undefined
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => Object.hasOwn(b, key) && same((a as never)[key], (b as never)[key]))
}

const withoutEnding = (line: string): string => line.replace(/\r?\n$/, '')
const endingOf = (line: string): string => (line.endsWith('\r\n') ? '\r\n' : '\n')
/** A line with a tab is not blank: YAML and its readers disagree about it. */
const isBlank = (text: string): boolean => /^ *$/.test(text)
const isComment = (text: string): boolean => /^[ \t]*#/.test(text)
/** `|` or `>` with its signs: the text is on the lines below. */
const TEXT_BELOW = /^[|>][-+\d]*(?:[ \t]+#.*)?[ \t]*$/
/** The same with a `+`, at any level: blank lines at the end are part of the text. */
const KEEPS_BLANKS = /(?:^|[ \t])[|>]\d?\+/

interface KeyMatch {
  key: string
  /** Where the characters of the key end, quotes included. */
  keyEnd: number
  /** Where the value begins: right after the colon. */
  valueAt: number
}

/** The key a text starts with, when it is `key:` followed by a space or nothing. */
function matchKey(text: string): KeyMatch | null {
  if (/^["']/.test(text)) {
    const { stack, end } = consume(text, 0, '')
    const colon = /^[ \t]*:(?=[ \t]|$)/.exec(text.slice(end))
    if (stack !== '' || !colon) return null
    const written = text.slice(0, end)
    return { key: Object.keys(read(`${written}: 0`))[0] ?? written, keyEnd: end, valueAt: end + colon[0].length }
  }
  if (/^[\s,[\]{}#&*!|>%@`]|^[-?:](?:\s|$)/.test(text)) return null
  const colon = /:(?=[ \t]|$)/.exec(text)
  if (!colon) return null
  const key = text.slice(0, colon.index).trimEnd()
  if (/\t|\s#/.test(key)) return null
  return { key, keyEnd: key.length, valueAt: colon.index + 1 }
}

/**
 * Read on through quotes and brackets until the last one is closed.
 *
 * `stack` holds what was open before and what still is after. Stops at a
 * comment, and at the end of the text.
 */
function consume(text: string, from: number, stack: string): { stack: string; end: number; anchored: boolean } {
  let anchored = false
  // Quotes only mean something where a value may begin: `[it's, "b"]`.
  let begins = true
  let i = from
  for (; i < text.length; i += 1) {
    const c = text[i]!
    const top = stack.at(-1)
    if (top === '"' || top === "'") {
      if (top === '"' && c === '\\') i += 1
      else if (top === "'" && c === top && text[i + 1] === top) i += 1
      else if (c === top) {
        stack = stack.slice(0, -1)
        begins = false
      }
    } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]!))) {
      break
    } else if (c === '[' || c === '{' || (begins && (c === '"' || c === "'"))) {
      stack += c
      begins = true
      continue
    } else if (c === ']' || c === '}') {
      // The wrong bracket is left open, which refuses the block.
      if (top === (c === ']' ? '[' : '{')) stack = stack.slice(0, -1)
    } else {
      if (begins && /[&*!]/.test(c)) anchored = true
      begins = c === ',' || c === ':' || (begins && /\s/.test(c))
    }
    if (stack === '') return { stack, end: i + 1, anchored }
  }
  return { stack, end: i, anchored }
}

interface Entry extends KeyMatch {
  /** The line of the key. */
  start: number
  /** The line after the last one that belongs to it. */
  end: number
  /**
   * Where the value is: on the line of the key, in `- item` lines, in a text
   * under `|` or `>`, in other lines below, or begun on the line of the key
   * and ended on another.
   */
  style: 'line' | 'list' | 'text' | 'below' | 'several'
  /** Uses `&`, `*` or `!`, so its meaning may lie elsewhere, or be used there. */
  anchored: boolean
}

/** The entries of a block, or null when it is not plain `key: value` lines. */
function findEntries(lines: readonly string[]): Entry[] | null {
  const entries: Entry[] = []
  let entry: Entry | undefined
  let keepsBlanks = false
  for (const [i, line] of lines.entries()) {
    const text = withoutEnding(line)
    // A line ending of an old Mac: YAML sees two lines where the parser sees one.
    if (text.includes('\r')) return null
    if (isBlank(text)) {
      if (entry?.end === i && keepsBlanks) entry.end = i + 1
      continue
    }
    // In doubt it does: then a blank line stays that could have gone.
    keepsBlanks = (keepsBlanks && /^[ \t]/.test(text)) || KEEPS_BLANKS.test(text)
    if (/^[ \t]/.test(text)) {
      // A comment that is indented is about the value above, not the key below.
      if (!isComment(text)) {
        if (!entry) return null
        if (entry.style === 'line') {
          // The text left under a key that was made a comment: YAML reads it
          // while nothing follows, and gives up on the block once something does.
          const isText = !/^ *-(?: |$)/.test(text) && !matchKey(text.trim())
          if (isText && lines.slice(entry.start + 1, i).some((one) => one.startsWith('#'))) return null
          entry.style = valueOf(lines, entry).text !== '' ? 'several' : /^ *-(?: |$)/.test(text) ? 'list' : 'below'
        }
      }
      if (entry) entry.end = i + 1
      continue
    }
    if (text.startsWith('#')) continue
    if (/^-(?: |$)/.test(text)) {
      if (!entry) return null
      if (entry.style === 'line' && valueOf(lines, entry).text === '') entry.style = 'list'
      else if (entry.style !== 'list' || !lines.slice(entry.start, i).some((one) => one.startsWith('-'))) return null
      entry.end = i + 1
      continue
    }
    if (/^[\]}]/.test(text) && entry && valueOf(lines, entry).text !== '') {
      if (entry.style === 'line') entry.style = 'several'
      entry.end = i + 1
      continue
    }
    const match = matchKey(text)
    if (!match) return null
    const style = TEXT_BELOW.test(text.slice(match.valueAt).trimStart()) ? 'text' : 'line'
    entry = { ...match, start: i, end: i + 1, style, anchored: false }
    entries.push(entry)
  }
  return entries.every((one) => isWhole(lines, one)) ? entries : null
}

/**
 * Whether every quote and bracket of an entry is closed inside it.
 *
 * If one is not, the next `key:` line may be text of this value, and nobody can
 * say where the entry ends. Notes the anchors on the way.
 */
function isWhole(lines: readonly string[], entry: Entry): boolean {
  let stack = ''
  // Lines indented more than this are text under a `|`.
  let textUnder: number | null = null
  let textIndent = 0
  let ended = false
  for (let i = entry.start; i < entry.end; i += 1) {
    const text = withoutEnding(lines[i]!)
    if (isBlank(text)) continue
    const indent = /^ */.exec(text)![0].length
    if (textUnder !== null) {
      if (indent > textUnder) {
        textIndent ||= indent
        // Indented less than the text, and more than its key: it is neither.
        if (indent < textIndent) return false
        continue
      }
      textUnder = null
    }
    if (text[indent] === '\t') return false
    if (stack === '' && isComment(text)) continue
    // The value on the line of the key is over: this belongs to nothing.
    if (ended) return false
    let at = 0
    if (stack === '') {
      let parent = indent
      at = i === entry.start ? entry.valueAt : indent
      if (i !== entry.start) {
        for (let dash; (dash = /^-(?: +|$)/.exec(text.slice(at))); at += dash[0].length) parent = at
        const key = matchKey(text.slice(at))
        if (key) {
          parent = at
          at += key.valueAt
        }
      }
      while (text[at] === ' ' || text[at] === '\t') at += 1
      if (/^[&*!]/.test(text.slice(at))) entry.anchored = true
      at += /^(?:[&!]\S*[ \t]+)*/.exec(text.slice(at))![0].length
      if (TEXT_BELOW.test(text.slice(at))) {
        textUnder = parent
        textIndent = 0
        continue
      }
      if (/^[\]}]|^:(?:\s|$)/.test(text.slice(at))) return false
      if (!/^["'[{]/.test(text.slice(at))) continue
    }
    const begunAbove = i !== entry.start && stack !== ''
    const read = consume(text, at, stack)
    stack = read.stack
    entry.anchored ||= read.anchored
    if (stack === '' && entry.style === 'several') ended = true
    if (stack === '' && begunAbove && !/^[ \t]*(?:[,\]}]*|[ \t]#.*)$/.test(text.slice(read.end))) return false
  }
  return stack === ''
}

/* ------------------------------------------------------------------ *
 * One value
 * ------------------------------------------------------------------ */

/** What stands after a colon or a dash: spaces, the value, and a comment. */
interface Piece {
  lead: string
  text: string
  /** The spaces and the comment after the value. */
  tail: string
  /** False when the parser would read something else than YAML does. */
  clear: boolean
}

function pieceOf(rest: string): Piece {
  const lead = /^[ \t]*/.exec(rest)![0]
  const from = rest.slice(lead.length)
  if (from.startsWith('#')) return { lead: '', text: '', tail: rest, clear: true }
  let end: number
  let clear = true
  if (/^["'[{]/.test(from)) {
    const read = consume(from, 0, '')
    end = read.end
    // Not closed here: it goes on in the lines below, one that begins with # included.
    clear = read.stack === '' && /^(?:[ \t]*|[ \t]+#.*)$/.test(from.slice(end))
    if (!clear) end = from.length
    // The parser knows no other escapes than these.
    if (from.startsWith('"') && !/^(?:[^\\]|\\["\\nrt])*$/.test(from.slice(0, end))) clear = false
  } else {
    end = from.search(/[ \t]#/)
    if (end === -1) end = from.length
    while (/[ \t]/.test(from[end - 1] ?? '')) end -= 1
  }
  const text = from.slice(0, end)
  const tail = from.slice(end)
  if (text.includes('\t')) clear = false
  if (tail.includes('#') && !same(read(`x: ${text}`).x, read(`x: ${text}${tail}`).x)) clear = false
  return { lead, text, tail, clear }
}

function valueOf(lines: readonly string[], entry: Entry): Piece {
  return pieceOf(withoutEnding(lines[entry.start]!).slice(entry.valueAt))
}

interface Item extends Piece {
  /** The comments above it and its own line. Only for `- item` lines. */
  above: string
  indent: string
}

/** Keys the parser always reads as a list of names, whatever was written. */
const NAME_LISTS = new Set(['tags', 'aliases'])

/** One item of the list `key`, as the parser reads it. */
function itemValue(key: string, text: string): unknown {
  const name = NAME_LISTS.has(key) ? key : 'x'
  const list = read(`${name}:\n  - ${text}`)[name]
  return Array.isArray(list) && list.length === 1 ? list[0] : undefined
}

/** The items between the brackets of `[a, b]`. */
function inlineItems(text: string): Item[] {
  const items: Item[] = []
  const inside = text.slice(1, -1)
  let from = 0
  while (from < inside.length) {
    from += /^\s*/.exec(inside.slice(from))![0].length
    let end = /^["'[{]/.test(inside.slice(from)) ? consume(inside, from, '').end : from
    while (end < inside.length && inside[end] !== ',') end += 1
    const piece = pieceOf(inside.slice(from, end))
    if (piece.text !== '') items.push({ ...piece, above: '', indent: '' })
    from = end + 1
  }
  return items
}

/** The `- item` lines of an entry, or null when an item is more than one line. */
function listItems(lines: readonly string[], entry: Entry): { items: Item[]; after: string } | null {
  const items: Item[] = []
  let above = ''
  for (const line of lines.slice(entry.start + 1, entry.end)) {
    const text = withoutEnding(line)
    if (isBlank(text) || isComment(text)) {
      above += line
      continue
    }
    const dash = /^( *)-(?= |$)/.exec(text)
    if (!dash || (items[0] && items[0].indent !== dash[1])) return null
    const piece = pieceOf(text.slice(dash[0].length))
    // What looks like a comment below it is its text.
    if (TEXT_BELOW.test(piece.text)) return null
    // `- - a` is a list in a list, which the parser takes for text.
    if (/^[-?](?: |$)/.test(piece.text)) piece.clear = false
    items.push({ ...piece, above, indent: dash[1]! })
    above = ''
  }
  return { items, after: above }
}

/** The value of an entry before the parser makes names of tags and aliases. */
function rawValue(lines: readonly string[], entry: Entry): unknown {
  const first = lines[entry.start]!.slice(entry.valueAt)
  return read(withoutEnding(`x:${first}${lines.slice(entry.start + 1, entry.end).join('')}`)).x
}

/** Why the value of an entry cannot be replaced, if it cannot. */
function obstacle(lines: readonly string[], entry: Entry): string | undefined {
  if (entry.anchored) return UNSAFE
  if (entry.style === 'text') return undefined
  // Most values: one line of plain text, with nothing to misread.
  const written = withoutEnding(lines[entry.start]!).slice(entry.valueAt)
  if (entry.style === 'line' && /^[^"'[\]{}#\t]*$/.test(written)) return undefined
  const value = rawValue(lines, entry)
  // Text that begins on the next line is read as a map without keys.
  if (entry.style === 'below' && same(value, {})) return LINES
  if ((Array.isArray(value) ? value : [value]).some((item) => item instanceof Object)) return LEVELS
  if (entry.style === 'below' || entry.style === 'several') return LINES
  const piece = valueOf(lines, entry)
  if (!piece.clear) return UNSAFE
  let items: Item[] = []
  if (entry.style === 'list') {
    const list = listItems(lines, entry)
    if (!list) return LINES
    items = list.items
  } else if (piece.text.startsWith('[')) {
    items = inlineItems(piece.text)
    // Where the two disagree, the parser has read the list wrongly.
    if (!same(value, items.map((item) => itemValue('x', item.text)))) return UNSAFE
  }
  return items.every((item) => item.clear) ? undefined : UNSAFE
}

/**
 * The properties a one-line field cannot show in full, each with the sentence
 * that says so. They are shown, but only the text of the note can change them.
 */
export function lockedProperties(source: string): ReadonlyMap<string, string> {
  const locked = new Map<string, string>()
  const block = readBlock(source)
  for (const entry of (block && findEntries(block.lines)) ?? []) {
    const value = own(block!.values, entry.key)
    const all: unknown[] = Array.isArray(value) ? value : [value]
    const broken = all.some((item) => typeof item === 'string' && /[\r\n]/.test(item))
    const why = entry.style === 'text' || broken ? LINES : obstacle(block!.lines, entry)
    if (why) locked.set(entry.key, why)
  }
  return locked
}

/** Whether a note has a property, read or not: adding one must not replace it. */
export function hasProperty(source: string, key: string): boolean {
  const block = readBlock(source)
  if (!block) return false
  return Object.hasOwn(block.values, key) || (findEntries(block.lines) ?? []).some((entry) => entry.key === key)
}

/* ------------------------------------------------------------------ *
 * Changing one entry
 * ------------------------------------------------------------------ */

/** The line of the key with another value on it; its spaces and comment stay. */
function keyLine(lines: readonly string[], entry: Entry, write: (place: Place) => string): string {
  const line = lines[entry.start]!
  const { lead, tail } = valueOf(lines, entry)
  const comment = tail.includes('#') ? tail : ''
  const text = write({ commented: comment !== '' })
  return line.slice(0, entry.valueAt) + (text === '' ? '' : (lead || ' ') + text) + comment + endingOf(line)
}

interface Match {
  /** The item it is written over, undefined for a new one. */
  old: Item | undefined
  /** The old item has this very value, so it keeps its characters. */
  kept: boolean
}

/** Which old item each wanted one is written over: the same one, else the one in its place. */
function matchItems(key: string, items: readonly Item[], wanted: readonly PropertyScalar[]): Match[] {
  const values = items.map((item) => itemValue(key, item.text))
  const free = new Set(items.keys())
  const found = wanted.map((value, i) => (values[i] === value && free.delete(i) ? i : -1))
  for (const [i, value] of wanted.entries()) {
    if (found[i] !== -1) continue
    for (const at of free) {
      if (values[at] !== value) continue
      free.delete(at)
      found[i] = at
      break
    }
  }
  return found.map((at, i) => {
    if (at !== -1) return { old: items[at], kept: true }
    return { old: free.delete(i) ? items[i] : undefined, kept: false }
  })
}

/** The lines of an entry with another value. */
function changedEntry(lines: readonly string[], entry: Entry, value: PropertyValue): string {
  const under = lines.slice(entry.start + 1, entry.end).join('')
  if (!Array.isArray(value)) {
    const single = value as PropertyScalar
    const line = keyLine(lines, entry, (place) => (single === null ? '' : scalar(single, place)))
    // Under a value of one line there are only comments.
    return entry.style === 'line' ? line + under : line
  }
  const wanted = value as readonly PropertyScalar[]
  const piece = valueOf(lines, entry)
  const inline = entry.style === 'line' && piece.text.startsWith('[') ? inlineItems(piece.text) : []
  if (inline.length > 0 && wanted.length > 0) {
    const [, open, inside, close] = /^(\[\s*)(.*?)(\s*\])$/.exec(piece.text)!
    const comma = inline.length > 1 && !inside!.includes(', ') ? ',' : ', '
    const matched = matchItems(entry.key, inline, wanted)
    const texts = matched.map(({ old, kept }, i) => (kept ? old!.text : scalar(wanted[i]!, { flow: true })))
    return keyLine(lines, entry, () => open + texts.join(comma) + close) + under
  }
  if (wanted.length === 0) return keyLine(lines, entry, () => '[]') + (entry.style === 'line' ? under : '')

  const list = entry.style === 'list' ? listItems(lines, entry)! : { items: [], after: '' }
  const ending = endingOf(lines[entry.start]!)
  const written = matchItems(entry.key, list.items, wanted).map(({ old, kept }, i) => {
    const item = wanted[i]!
    if (!old) return `${list.items[0]?.indent ?? '  '}-${list.items[0]?.lead || ' '}${scalar(item)}${ending}`
    const start = `${old.above}${old.indent}-`
    if (kept) return start + old.lead + old.text + old.tail + ending
    const commented = old.tail.includes('#')
    return start + (old.lead || ' ') + scalar(item, { commented }) + (commented ? old.tail : '') + ending
  })
  return keyLine(lines, entry, () => '') + written.join('') + (entry.style === 'line' ? under : list.after)
}

/** The first line that goes when an entry is removed: that of its comments. */
function firstLineOf(lines: readonly string[], entry: Entry, after: number): number {
  let from = entry.start
  while (from > after && lines[from - 1]!.startsWith('#')) from -= 1
  while (from > after && isBlank(withoutEnding(lines[from - 1]!))) from -= 1
  return from
}

/** A note without its block, and without the blank line that followed it. */
function withoutBlock(block: Block): string {
  const mark = block.open.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = block.body.replace(/^\r?\n/, '')
  // A body that begins with a line of its own would become the block.
  return parseFrontmatter(body).bodyOffset > 0 ? block.open + block.rest : mark + body
}

/** A note that had no block, with one. */
function withNewBlock(source: string, yaml: readonly string[]): string {
  const mark = source.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = source.slice(mark.length)
  const ending = /^[^\n]*\r\n/.test(body) ? '\r\n' : '\n'
  // A blank line after it, unless the body opens with one or there is no body.
  const separator = body === '' || /^\r?\n/.test(body) ? '' : ending
  return `${mark}${['---', ...yaml, '---', ''].join(ending)}${separator}${body}`
}

/**
 * Whether `source` is the old block with only one entry changed.
 *
 * `was` and `is` are the key of that entry before and after, undefined when it
 * was or is not there.
 */
function proved(block: Block | null, source: string, was?: string, is?: string, value?: unknown): boolean {
  const next = readBlock(source)
  if (!next) return is === undefined
  const entries = findEntries(next.lines)
  if (!entries || (block && next.rest !== block.rest)) return false
  if (is !== undefined && !same(own(next.values, is), value)) return false
  const others = (lines: readonly string[], list: readonly Entry[], without?: string): [string, string][] =>
    list.filter((one) => one.key !== without).map((one) => [one.key, lines.slice(one.start, one.end).join('')])
  const before = block ? others(block.lines, findEntries(block.lines) ?? [], was) : []
  const after = others(next.lines, entries, is)
  return same(before, after) && before.every(([key]) => same(own(block!.values, key), own(next.values, key)))
}

/**
 * `source` with one property set, added or removed (`undefined`).
 *
 * A property keeps its place, and a new one goes last. When it cannot be done
 * safely the source comes back as it was, with the reason.
 */
export function editProperty(source: string, key: string, value: PropertyValue | undefined): PropertyEdit {
  const refuse = (refused: string): PropertyEdit => ({ source, refused })
  const block = readBlock(source)
  const entries = block ? findEntries(block.lines) : []
  if (!entries) return refuse(UNSAFE)
  const mine = entries.filter((one) => one.key === key)
  if (mine.length > 1) return refuse(`"${key}" is there twice. Edit the properties in the text of the note.`)
  const entry = mine[0]

  if (value === undefined) {
    // Read from another key, as `tags` is from `tag`, so there is no line to remove.
    if (!entry) return block && own(block.values, key) !== undefined ? refuse(UNSAFE) : { source }
    if (entry.anchored) return refuse(UNSAFE)
    const { open, lines, rest } = block!
    const from = firstLineOf(lines, entry, entries[entries.indexOf(entry) - 1]?.end ?? 0)
    const left = lines.slice(0, from).concat(lines.slice(entry.end))
    const empty = left.every((line) => isBlank(withoutEnding(line)))
    const next = empty ? withoutBlock(block!) : open + left.join('') + rest
    return proved(block, next, key) ? { source: next } : refuse(UNSAFE)
  }

  // What the parser must read back, checked first on the property alone.
  const alone = newEntry(key, value)
  if (!alone || !same(read(newEntry('x', value)!.join('\n')).x, value)) return refuse(UNSAFE)
  const wanted = own(read(alone.join('\n')), key)
  if (wanted === undefined) return refuse(UNSAFE)

  let next: string
  if (!block) {
    next = withNewBlock(source, alone)
  } else if (!entry) {
    next = block.open + block.lines.join('') + alone.map((line) => line + endingOf(block.open)).join('') + block.rest
  } else {
    if (same(own(block.values, key), value)) return { source }
    const why = obstacle(block.lines, entry)
    if (why) return refuse(why)
    const { open, lines, rest } = block
    const changed = changedEntry(lines, entry, value)
    next = open + lines.slice(0, entry.start).join('') + changed + lines.slice(entry.end).join('') + rest
  }
  return proved(block, next, entry && key, key, wanted) ? { source: next } : refuse(UNSAFE)
}

/**
 * `source` with a property renamed: only the characters of the key change.
 *
 * An empty name removes the property.
 */
export function editPropertyName(source: string, from: string, to: string): PropertyEdit {
  if (from === to) return { source }
  if (to === '') return editProperty(source, from, undefined)
  const refuse = (refused: string): PropertyEdit => ({ source, refused })
  const block = readBlock(source)
  if (!block) return { source }
  const entries = findEntries(block.lines)
  if (!entries) return refuse(UNSAFE)
  const mine = entries.filter((one) => one.key === from)
  if (mine.length > 1) return refuse(`"${from}" is there twice. Edit the properties in the text of the note.`)
  const entry = mine[0]
  if (!entry) return own(block.values, from) === undefined ? { source } : refuse(UNSAFE)
  if (entries.some((one) => one.key === to)) return refuse(`This note already has a property called "${to}".`)
  if (entry.anchored || UNPRINTABLE.test(to)) return refuse(UNSAFE)

  const lines = [...block.lines]
  lines[entry.start] = keyText(to) + lines[entry.start]!.slice(entry.keyEnd)
  const next = block.open + lines.join('') + block.rest
  const wanted = own(read(withoutEnding(lines.slice(entry.start, entry.end).join(''))), to)
  return wanted !== undefined && proved(block, next, from, to, wanted) ? { source: next } : refuse(UNSAFE)
}

/**
 * `into` with the property `key` of `from` as its last, in the characters it is
 * written in there, with the comments above it. So one of several levels or
 * lines comes along too. One that `into` has already is refused.
 */
export function copyProperty(into: string, from: string, key: string): PropertyEdit {
  const refuse: PropertyEdit = { source: into, refused: UNSAFE }
  const theirs = readBlock(from)
  const entries = (theirs && findEntries(theirs.lines)) ?? []
  const mine = entries.filter((one) => one.key === key)
  const entry = mine[0]
  if (!theirs || !entry || mine.length > 1 || entry.anchored || hasProperty(into, key)) return refuse
  let start = entry.start
  while (start > 0 && theirs.lines[start - 1]!.startsWith('#')) start -= 1
  const lines = theirs.lines.slice(start, entry.end).map(withoutEnding)
  const block = readBlock(into)
  if (block && !findEntries(block.lines)) return refuse
  const added = lines.map((line) => line + endingOf(block?.open ?? '')).join('')
  const next = block ? block.open + block.lines.join('') + added + block.rest : withNewBlock(into, lines)
  return proved(block, next, undefined, key, own(theirs.values, key)) ? { source: next } : refuse
}

/** `editProperty` for a caller that has nobody to tell: the source, unchanged when refused. */
export function setProperty(source: string, key: string, value: PropertyValue | undefined): string {
  return editProperty(source, key, value).source
}

/** `editPropertyName` for a caller that has nobody to tell. */
export function renameProperty(source: string, from: string, to: string): string {
  return editPropertyName(source, from, to).source
}

/**
 * `source` with its whole block replaced by `properties`.
 *
 * For a note that has no block yet: comments and whatever has no spelling here
 * are lost from one that has. An empty set of properties removes the block.
 */
export function withFrontmatter(source: string, properties: Readonly<Record<string, unknown>>): string {
  const block = readBlock(source)
  const yaml = serializeFrontmatter(properties)
  if (!block) return yaml === '' ? source.replace(/^\r?\n/, '') : withNewBlock(source, yaml.split('\n'))
  if (yaml === '') return withoutBlock(block)
  const ending = endingOf(block.open)
  return block.open + yaml.replaceAll('\n', ending) + ending + block.rest
}

/** The properties of a note, in the order the file holds them. */
export function readProperties(source: string): NoteFrontmatter {
  return parseFrontmatter(source.replace(/^\uFEFF/, '')).frontmatter
}
