/**
 * SpaceLink — reading and writing a canvas.
 *
 * Other programs write these files too, with keys of their own and laid out in
 * their own way. So a canvas is not written anew: what changed is put into the
 * text that was there, and every other byte stays. One moved card is one
 * changed line in the history, and nothing somebody else keeps in the file is lost.
 *
 * That needs to know where each value stands, which `JSON.parse` does not
 * tell. It also words its errors differently in every browser, often without
 * the place. Hence the small scanner here; the values themselves still come
 * from `JSON.parse`.
 */
import { emptyCanvas, MOST_BYTES, MOST_EDGES, MOST_NODES } from './types'
import type { CanvasEdge, CanvasModel, CanvasNode, CanvasReadResult } from './types'

/** Lists in lists in lists: more than anybody writes, less than any stack holds. */
const DEEPEST = 200

class Damaged extends Error {
  constructor(
    readonly at: number,
    message: string,
  ) {
    super(message)
  }
}

/** One entry of a list or one member of an object, and where it stands. */
interface Piece {
  /** Of a member. */
  key?: string
  /** White space before it, and after it up to the comma or the closing bracket. */
  lead: string
  trail: string
  /** From the key, or the value in a list, to the end of the value. */
  start: number
  value: number
  end: number
}

const TAB = 9
const LF = 10
const CR = 13
const SPACE = 32
const QUOTE = 34
const COMMA = 44
const COLON = 58
const OPEN_LIST = 91
const BACKSLASH = 92
const CLOSE_LIST = 93
const OPEN_OBJECT = 123
const CLOSE_OBJECT = 125

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
/** The browser steps over plain text many times faster than a loop here does. */
const PLAIN = /[^"\\\u0000-\u001f]*/y
const ESCAPE = /\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/y

function matchAt(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at
  return pattern.test(text) ? pattern.lastIndex : -1
}

function skipSpace(text: string, at: number): number {
  for (; ; at += 1) {
    const code = text.charCodeAt(at)
    if (code !== SPACE && code !== TAB && code !== LF && code !== CR) return at
  }
}

function wrong(text: string, at: number, message: string): Damaged {
  return new Damaged(at, at >= text.length ? 'the file ends too early.' : message)
}

function skipString(text: string, start: number): number {
  let at = start + 1
  for (;;) {
    at = matchAt(PLAIN, text, at)
    const code = text.charCodeAt(at)
    if (code === QUOTE) return at + 1
    if (code === BACKSLASH) {
      const next = matchAt(ESCAPE, text, at)
      if (next === -1) throw wrong(text, at + 1, 'a text has a "\\" that means nothing.')
      at = next
    }
    // Said where the text starts: its end may be missed only at the end of the file.
    else throw new Damaged(start, 'a text is not closed.')
  }
}

function skipScalar(text: string, at: number): number {
  if (text.charCodeAt(at) === QUOTE) return skipString(text, at)
  for (const word of ['true', 'false', 'null']) if (text.startsWith(word, at)) return at + word.length
  const end = matchAt(NUMBER, text, at)
  if (end === -1) throw wrong(text, at, 'a value was expected.')
  return end
}

/** Past a key and its colon, to the value. */
function skipKey(text: string, at: number): number {
  if (text.charCodeAt(at) !== QUOTE) throw wrong(text, at, 'a name in quotes was expected.')
  const colon = skipSpace(text, skipString(text, at))
  if (text.charCodeAt(colon) !== COLON) throw wrong(text, colon, 'a ":" was expected.')
  return skipSpace(text, colon + 1)
}

/** The end of the value that starts at `at`. A loop and not a recursion, so no file can use up the stack. */
function skipValue(text: string, at: number): number {
  const closing: number[] = []
  for (;;) {
    const code = text.charCodeAt(at)
    if (code === OPEN_LIST || code === OPEN_OBJECT) {
      if (closing.length === DEEPEST) throw new Damaged(at, 'this is nested too deeply.')
      const close = code === OPEN_LIST ? CLOSE_LIST : CLOSE_OBJECT
      at = skipSpace(text, at + 1)
      if (text.charCodeAt(at) !== close) {
        closing.push(close)
        if (close === CLOSE_OBJECT) at = skipKey(text, at)
        continue
      }
      at += 1
    } else at = skipScalar(text, at)

    for (;;) {
      const close = closing.at(-1)
      if (close === undefined) return at
      at = skipSpace(text, at)
      if (text.charCodeAt(at) === close) {
        closing.pop()
        at += 1
      } else if (text.charCodeAt(at) === COMMA) {
        at = skipSpace(text, at + 1)
        if (close === CLOSE_OBJECT) at = skipKey(text, at)
        break
      } else throw wrong(text, at, `a "," or "${String.fromCharCode(close)}" was expected.`)
    }
  }
}

/** The pieces of the list or object that starts at `at`, which `skipValue` has found to be sound. */
const piecesAt = (text: string, at: number): Piece[] => split(text, at, Infinity).pieces

/** The first `most` pieces, and how many there are: a file may hold millions of them, only to use up the memory. */
function split(text: string, at: number, most: number): { pieces: Piece[]; many: number } {
  const close = text.charCodeAt(at) === OPEN_LIST ? CLOSE_LIST : CLOSE_OBJECT
  const pieces: Piece[] = []
  let many = 0
  let from = at + 1
  let start = skipSpace(text, from)
  if (text.charCodeAt(start) === close) return { pieces, many }
  for (;;) {
    const value = close === CLOSE_OBJECT ? skipKey(text, start) : start
    const end = skipValue(text, value)
    const after = skipSpace(text, end)
    many += 1
    if (many <= most) {
      const piece: Piece = { lead: text.slice(from, start), trail: text.slice(end, after), start, value, end }
      if (close === CLOSE_OBJECT) piece.key = JSON.parse(text.slice(start, skipString(text, start))) as string
      pieces.push(piece)
    }
    if (text.charCodeAt(after) === close) return { pieces, many }
    from = after + 1
    start = skipSpace(text, from)
  }
}

/** Where the text itself begins: some programs put a mark for the encoding first. */
const beginOf = (text: string): number => skipSpace(text, text.charCodeAt(0) === 0xfeff ? 1 : 0)

/** The pieces of a list of the canvas. A name given twice counts the last time, as `JSON.parse` has it. */
function listNamed(
  text: string,
  top: readonly Piece[],
  name: ListName,
  most: number,
): ReturnType<typeof split> & { layout: Layout } {
  const member = top.findLast((piece) => piece.key === name)
  if (!member) return { pieces: [], many: 0, layout: NOT_THERE }
  if (text.charCodeAt(member.value) !== OPEN_LIST) throw new Damaged(member.start, `"${name}" is not a list.`)
  const { pieces, many } = split(text, member.value, most)
  return { pieces, many, layout: layoutOf(pieces, many === 0 ? text.slice(member.value + 1, member.end - 1) : '') }
}

const count = (many: number): string => many.toLocaleString('en-US')

/** Only the start of a long one: it goes into a sentence on the screen. */
const shortened = (id: string): string => (id.length > 40 ? `${id.slice(0, 40)}…` : id)

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const PLACE = ['x', 'y', 'width', 'height']

/** The text is the one `JSON.stringify` gives: no need to keep it. */
const AS_JSON = Symbol('as JSON')

/**
 * How a model that was read or written here stood in the file, so that undoing
 * gives back the very bytes: the text of a card or an arrow, the space around
 * each entry of a list, and the text of a canvas that was not there yet.
 */
const written = new WeakMap<object, string | typeof AS_JSON>()
const layouts = new WeakMap<object, Layout>()
const blanks = new WeakMap<CanvasModel, string>()

/** What is noted while writing keeps the text it was cut from in memory, once for each step of undo. */
const MOST_NOTED = 1_000_000

interface Layout {
  /** Before each entry, and after each counted from the last. What repeats up to the end is there once. */
  leads: readonly string[]
  trails: readonly string[]
  /** Between the brackets of a list with nothing in it; null when the file had no such list. */
  empty: string | null
}

const NOT_THERE: Layout = { leads: [], trails: [], empty: null }

function layoutOf(gaps: readonly { lead: string; trail: string }[], empty = ''): Layout {
  const once = (all: string[]): string[] => all.slice(0, all.findLastIndex((gap, at) => gap !== all[at - 1]) + 1)
  return { leads: once(gaps.map((gap) => gap.lead)), trails: once(gaps.map((gap) => gap.trail).reverse()), empty }
}

const gapAt = (gaps: readonly string[], index: number): string => gaps[Math.min(index, gaps.length - 1)] ?? ''

function readItems(text: string, pieces: readonly Piece[], what: 'card' | 'arrow'): Record<string, unknown>[] {
  const ids = new Set<string>()
  return pieces.map((piece) => {
    const raw = text.slice(piece.start, piece.end)
    const item: unknown = JSON.parse(raw)
    const an = what === 'card' ? 'a card' : 'an arrow'
    if (!isObject(item)) throw new Damaged(piece.start, `${an} was expected.`)
    const id = Object.hasOwn(item, 'id') ? item['id'] : undefined
    if (typeof id !== 'string' || id === '') throw new Damaged(piece.start, `${an} has no id.`)
    if (ids.has(id)) throw new Damaged(piece.start, `two ${what}s have the same id "${shortened(id)}".`)
    ids.add(id)
    if (what === 'card') {
      const missing = PLACE.find((key) => !Object.hasOwn(item, key) || !Number.isFinite(item[key]))
      if (missing) throw new Damaged(piece.start, `the "${missing}" of the card "${shortened(id)}" is not a number.`)
    }
    written.set(item, raw)
    return item
  })
}

function lineAt(text: string, at: number): number {
  let line = 1
  for (let next = text.indexOf('\n'); next !== -1 && next < at; next = text.indexOf('\n', next + 1)) line += 1
  return line
}

export function readCanvas(text: string): CanvasReadResult {
  if (text.length > MOST_BYTES)
    return { ok: false, message: 'This canvas is too large to open here. The limit is 5 MB.' }
  try {
    const begin = beginOf(text)
    if (begin >= text.length) {
      const model = emptyCanvas()
      blanks.set(model, text)
      return { ok: true, model }
    }
    if (text.charCodeAt(begin) !== OPEN_OBJECT) throw new Damaged(begin, 'a "{" was expected.')
    const end = skipSpace(text, skipValue(text, begin))
    if (end < text.length) throw new Damaged(end, 'the file goes on after its end.')

    const top = piecesAt(text, begin)
    const nodes = listNamed(text, top, 'nodes', MOST_NODES)
    if (nodes.many > MOST_NODES) return tooMany(nodes.many, 'cards', MOST_NODES)
    const edges = listNamed(text, top, 'edges', MOST_EDGES)
    if (edges.many > MOST_EDGES) return tooMany(edges.many, 'arrows', MOST_EDGES)

    const lists: Record<ListName, unknown[]> = {
      nodes: readItems(text, nodes.pieces, 'card'),
      edges: readItems(text, edges.pieces, 'arrow'),
    }
    layouts.set(lists.nodes, nodes.layout)
    layouts.set(lists.edges, edges.layout)
    // `fromEntries` and not `model[key] =`, which would take a key `__proto__` for something else.
    const model = Object.fromEntries(
      top.map(({ key = '', value, end: stop }) => [
        key,
        isList(key) ? lists[key] : (JSON.parse(text.slice(value, stop)) as unknown),
      ]),
    )
    return { ok: true, model: { ...model, ...lists } as CanvasModel }
  } catch (error) {
    if (error instanceof Damaged) return { ok: false, line: lineAt(text, error.at), message: error.message }
    throw error
  }
}

function tooMany(many: number, what: string, most: number): CanvasReadResult {
  return { ok: false, message: `This canvas has ${count(many)} ${what}. SpaceLink opens up to ${count(most)}.` }
}

/** Whether two values from JSON are the same; the order of keys means nothing. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((value, index) => sameValue(value, b[index]))
  }
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>]
  // A key set to `undefined` is one that is not written.
  const keys = Object.keys(left).filter((key) => left[key] !== undefined)
  if (keys.length !== Object.keys(right).filter((key) => right[key] !== undefined).length) return false
  return keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
}

/**
 * The text of a model. `before` is the text of the document as it is now: what
 * did not change since is written as it stands there. Without it everything is
 * written the way this app does, one card on a line.
 *
 * Throws when `before` cannot be read. Somebody is repairing it as text then,
 * and must not find it replaced. Throws too when nobody could open the result
 * again: saved, it could not even be undone.
 */
export function writeCanvas(model: CanvasModel, before = ''): string {
  const text = textOf(model, before)
  if (text.length > MOST_BYTES) throw new Error('This canvas would be too large to open again. The limit is 5 MB.')
  return text
}

/** The text itself, however long it is. */
export function textOf(model: CanvasModel, before: string): string {
  const old = readCanvas(before)
  if (!old.ok) throw new Error('This canvas could not be changed safely. Use "Edit as text".')
  const begin = beginOf(before)
  const blank = blanks.get(model)
  if (blank !== undefined && sameValue(model, emptyCanvas())) return blank
  if (begin >= before.length) return sameValue(old.model, model) ? before : newCanvas(model)

  const top = piecesAt(before, begin)
  const bare = old.model.nodes.length + old.model.edges.length === 0
  const text = changedObject(before, begin, old.model, model, (name) => {
    const member = top.findLast((piece) => piece.key === name)
    const style = styleFor(before, member ?? top[0], bare)
    const items = model[name]
    return member
      ? changedList(before, member.value, items, old.model[name], style)
      : listOf(
          items,
          items.map((item) => ({ text: itemText(item) })),
          style,
        )
  })
  return before.slice(0, begin) + text + before.slice(skipValue(before, begin))
}

type ListName = 'nodes' | 'edges'

const isList = (key: string): key is ListName => key === 'nodes' || key === 'edges'

/** A piece as it is to be written. */
interface Part {
  text: string
  /** What it was; a new one has none. */
  piece?: Piece
}

/** How entries are set apart: what is before each, and what is after the last. */
interface Style {
  lead: string
  trail: string
}

/**
 * For a list that is still empty: each entry on a line of its own, one step
 * further in than the list. Only a file that keeps its cards on one line stays on it.
 */
function styleFor(text: string, member: Piece | undefined, bare: boolean): Style {
  const own = member?.lead ?? '\n\t'
  const line = own.lastIndexOf('\n')
  if (line === -1) return bare || text.includes('\n') ? { lead: '\n\t\t', trail: '\n\t' } : { lead: '', trail: '' }
  const start = own[line - 1] === '\r' ? line - 1 : line
  return { lead: own.slice(start) + (own.slice(line + 1) || '\t'), trail: own.slice(start) }
}

/** The text a card had in the file before. */
function textBefore(item: CanvasNode | CanvasEdge): string | undefined {
  const raw = written.get(item)
  if (raw === AS_JSON) return JSON.stringify(item)
  // Compared, since somebody may have changed the object itself after all.
  return raw !== undefined && sameValue(JSON.parse(raw), item) ? raw : undefined
}

/** The text of a card that the file does not have. */
function itemText(item: CanvasNode | CanvasEdge): string {
  const text = textBefore(item)
  if (text !== undefined) return text
  written.set(item, AS_JSON)
  return JSON.stringify(item)
}

function changedList(
  text: string,
  at: number,
  items: readonly (CanvasNode | CanvasEdge)[],
  old: readonly (CanvasNode | CanvasEdge)[],
  empty: Style,
): string {
  const pieces = piecesAt(text, at)
  const places = new Map(old.map((item, index) => [item.id, index]))
  let touched = items.length !== old.length
  const parts = items.map((item, index): Part => {
    const place = places.get(item.id)
    if (place !== index) touched = true
    if (place === undefined) return { text: itemText(item) }
    const piece = pieces[place]!
    if (sameValue(old[place], item)) return { text: text.slice(piece.start, piece.end), piece }
    touched = true
    const raw = textBefore(item)
    if (raw !== undefined) return { text: raw, piece }
    const now = changedObject(text, piece.start, old[place]!, item)
    if (now === JSON.stringify(item)) written.set(item, AS_JSON)
    else if (text.length <= MOST_NOTED) written.set(item, now)
    return { text: now, piece }
  })
  if (touched) return listOf(items, parts, empty, pieces, text.length <= MOST_NOTED)
  // Another list with the same in it: what is noted of the one goes for the other.
  const layout = layouts.get(old)
  if (layout) layouts.set(items, layout)
  return text.slice(at, skipValue(text, at))
}

/** The text of `items`, spaced as that very list was before, else as the entries around are. */
function listOf(
  items: readonly unknown[],
  parts: readonly Part[],
  empty: Style,
  old: readonly Piece[] = [],
  noted = true,
): string {
  const layout = layouts.get(items)
  if (layout && parts.length === 0) return `[${layout.empty ?? ''}]`
  const known = layout && layout.leads.length > 0
  const gaps = known
    ? parts.map((_, index) => ({
        lead: gapAt(layout.leads, index),
        trail: gapAt(layout.trails, parts.length - 1 - index),
      }))
    : gapsFor(parts, empty, old)
  if (!known && noted) layouts.set(items, layoutOf(gaps))
  return `[${joined(parts, gaps)}]`
}

const joined = (parts: readonly Part[], gaps: readonly Style[]): string =>
  parts.map(({ text }, index) => gaps[index]!.lead + text + gaps[index]!.trail).join(',')

/**
 * The space around each part. The one before the first and after the last
 * belongs to the brackets: it stays there, whichever parts those are now.
 */
function gapsFor(parts: readonly Part[], empty: Style, old: readonly Piece[]): Style[] {
  const [first, second] = old
  const last = old.at(-1)
  // A new one is set apart as the second is, which has no bracket beside it.
  const lead = second?.lead ?? first?.lead ?? empty.lead
  const trail = second ? first!.trail : ''
  return parts.map(({ piece }, index) => ({
    lead: index === 0 ? (first?.lead ?? empty.lead) : piece && piece !== first ? piece.lead : lead,
    trail: index === parts.length - 1 ? (last?.trail ?? empty.trail) : piece && piece !== last ? piece.trail : trail,
  }))
}

/**
 * The object at `at` with the keys that changed, and nothing else touched.
 * `list` writes the two lists; it is given for the canvas itself only, since a
 * card may have a key `nodes` that means something else.
 */
function changedObject(
  text: string,
  at: number,
  old: Readonly<Record<string, unknown>>,
  now: Readonly<Record<string, unknown>>,
  list?: (name: ListName) => string,
): string {
  const pieces = piecesAt(text, at)
  const last = new Map(pieces.map((piece) => [piece.key!, piece]))
  const has = (key: string): boolean => Object.hasOwn(now, key) && now[key] !== undefined
  const valueText = (key: string): string => (list && isList(key) ? list(key) : JSON.stringify(now[key]))

  const parts: Part[] = []
  for (const piece of pieces) {
    const { key = '', start, value, end } = piece
    if (!has(key)) continue
    // A list the file did not have, before the change that is being undone.
    if (list && isList(key) && layouts.get(now[key] as object) === NOT_THERE && (now[key] as unknown[]).length === 0)
      continue
    // Of a key that is there twice, the last one counts.
    const same = last.get(key) !== piece || (!(list && isList(key)) && sameValue(old[key], now[key]))
    parts.push({ text: text.slice(start, value) + (same ? text.slice(value, end) : valueText(key)), piece })
  }
  const colon = pieces[0] ? text.slice(skipString(text, pieces[0].start), pieces[0].value) : ':'
  for (const key of Object.keys(now)) {
    if (!has(key) || last.has(key)) continue
    // A list that the file does not have, and that is still empty, is not news.
    if (list && isList(key) && (now[key] as unknown[]).length === 0) {
      layouts.set(now[key] as object, NOT_THERE)
      continue
    }
    parts.push({ text: JSON.stringify(key) + colon + valueText(key) })
  }
  // Nothing in it before and now: whatever space is between the brackets stays.
  if (pieces.length + parts.length === 0) return text.slice(at, skipValue(text, at))
  return `{${joined(parts, gapsFor(parts, list ? { lead: '\n\t', trail: '\n' } : { lead: '', trail: '' }, pieces))}}`
}

function newCanvas(model: CanvasModel): string {
  const parts = Object.keys(model)
    .filter((key) => model[key] !== undefined)
    .map((key): Part => {
      const text = isList(key)
        ? listOf(
            model[key],
            model[key].map((item) => ({ text: itemText(item) })),
            { lead: '\n\t\t', trail: '\n\t' },
          )
        : JSON.stringify(model[key])
      return { text: `${JSON.stringify(key)}:${text}` }
    })
  return `{${joined(parts, gapsFor(parts, { lead: '\n\t', trail: '\n' }, []))}}`
}
