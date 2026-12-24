/**
 * SpaceLink — bookmarks, which are a note.
 *
 * ## What counts
 *
 * A list item that is one link is a bookmark, and plain text with a list under
 * it is a group of them. Everything else in the note belongs to whoever wrote
 * it: it is not shown among the bookmarks, and it is not touched.
 *
 * ## Changing it
 *
 * Every change here goes from a text to a text, for `changeNote`, which makes
 * it on what the vault holds at that moment. That may no longer be what was on
 * the screen, so a bookmark is named by what is written in it and by its groups
 * (`BookmarkRef`), and not by its line. One that cannot be found again is not
 * guessed at. Lines move whole, with all that hangs under them, and only the
 * spaces in front of them change.
 */
import { dropGaps, hideComments, parseFrontmatter } from './markdown/parse'
import { readAppLink } from './markdown/render'

export type BookmarkTarget =
  /** A note or another file, as a link names it: `Plans/Launch`, and the part behind `#`. */
  | { kind: 'file'; target: string; subpath: string }
  /** One of the three `spacelink:` links. */
  | { kind: 'app'; href: string }
  | { kind: 'web'; href: string }
  /** A link to something SpaceLink does not open. Shown as text. */
  | { kind: 'none' }

export interface BookmarkRef {
  /** What is written in the item, and in the groups around it from the outside in. */
  source: string
  groups: readonly string[]
  /** Which one, when the same is written there more than once. */
  nth: number
}

export interface BookmarkItem {
  ref: BookmarkRef
  label: string
  /** null: a group. */
  target: BookmarkTarget | null
  items: BookmarkItem[]
}

export const BOOKMARKS_HEADING = '# Bookmarks'

const CHANGED = 'The bookmarks have changed in the meantime. Try again.'
const NO_PLACE = 'There is no safe place for this in the note. Edit it as a note.'

export type Edited = string | null | { refused: string }

/* ------------------------------------------------------------------ *
 * The lists of a note
 * ------------------------------------------------------------------ */

/** One item of a list, whatever is in it. Lines count from 0. */
interface Item {
  line: number
  /** After the last line that belongs to it, blank lines at its end left out. */
  end: number
  /** The spaces before its sign, as they are written. */
  indent: string
  marker: string
  /** The column its text begins in: what is under it is indented as much. */
  column: number
  source: string
  /** There is more in it than its first line and the lists under it. */
  more: boolean
  parent: Item | null
  items: Item[]
}

const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\S.*)$/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const FENCE = /^[ \t]*(`{3,}(?!.*`)|~{3,})/
/** What ends a paragraph without a blank line before it. */
const BEGINS = /^ {0,3}(?:#{1,6}(?:\s|$)|>|<)/

/** Columns in `space`, where a tab goes to the next multiple of four. */
function widthOf(space: string, from = 0): number {
  let at = from
  for (const character of space) at += character === '\t' ? 4 - (at % 4) : 1
  return at - from
}

const indentOf = (line: string): string => /^[ \t]*/.exec(line)![0]

/** The items at the top level, each with its own under it. */
function readLists(text: string): Item[] {
  // `hideComments` keeps every line where it is, so the numbers are those of the text.
  const { body, bodyOffset } = parseFrontmatter(text)
  const skipped = bodyOffset === 0 ? 0 : text.slice(0, bodyOffset).split('\n').length - 1
  const lines = hideComments(body).split('\n')
  const top: Item[] = []
  let open: Item[] = []
  let fence: { sign: string; column: number } | null = null
  /** In raw HTML: what it ends with. A blank line ends most of it. */
  let html: '-->' | 'blank' | null = null
  let blank = true

  /** The line belongs to all that is open. */
  const takes = (at: number): void => {
    for (const item of open) item.end = at + 1
  }

  lines.forEach((shown, index) => {
    const at = index + skipped
    const line = shown.replace(/\r$/, '')
    if (line.trim() === '') {
      blank = true
      if (html === 'blank') html = null
      return
    }
    const wasBlank = blank
    blank = false
    const column = widthOf(indentOf(line))

    if (html) {
      if (html !== 'blank' && line.includes(html)) html = null
      return
    }
    if (fence) {
      // A fence in an item ends with the item, closed or not.
      if (column >= fence.column) {
        const { sign } = fence
        const closing = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1]
        if (closing && closing[0] === sign[0] && closing.length >= sign.length) fence = null
        takes(at)
        return
      }
      fence = null
    }

    const inside = open.filter((item) => column >= item.column)
    const base = inside.at(-1)?.column ?? 0
    const found = RULE.test(line) ? null : ITEM.exec(line)
    // Four further in it is code, or the text above going on.
    if (found && column - base < 4) {
      const [, indent = '', marker = '', gap = '', rest = ''] = found
      const parent = inside.at(-1) ?? null
      const wide = widthOf(gap, column + marker.length)
      const item: Item = {
        line: at,
        end: at + 1,
        indent,
        marker,
        column: column + marker.length + (wide > 4 ? 1 : wide),
        source: dropGaps(rest).trim(),
        // Behind so many spaces it is code.
        more: wide > 4,
        parent,
        items: [],
      }
      ;(parent?.items ?? top).push(item)
      open = [...inside, item]
      takes(at)
      const opens = FENCE.exec(rest)
      if (opens) {
        fence = { sign: opens[1]!, column: item.column }
        item.more = true
      }
      return
    }

    const opens = FENCE.exec(line)
    // The text of the item above goes on, however little it is indented.
    const goesOn = !wasBlank && !opens && !RULE.test(line) && !BEGINS.test(line)
    if (!goesOn) open = inside
    const last = open.at(-1)
    if (last) last.more = true
    if (opens) fence = { sign: opens[1]!, column: last?.column ?? 0 }
    if (last || goesOn) return takes(at)
    if (/^ {0,3}<!--/.test(line)) html = line.includes('-->') ? null : '-->'
    else if (/^ {0,3}<\/?[a-z]/i.test(line)) html = 'blank'
    takes(at)
  })
  return top
}

/* ------------------------------------------------------------------ *
 * What an item says
 * ------------------------------------------------------------------ */

const WIKI = /^\[\[([^[\]\n]+)\]\]$/
const LINK = /^\[((?:\\.|[^[\]\\])*)\]\((?:<([^<>]*)>|((?:[^\s()<]|\([^\s()]*\))[^\s()]*(?:\([^\s()]*\)[^\s()]*)*))(?:[ \t]+(?:"[^"]*"|'[^']*'))?\)$/
const BARE = /^<?(https?:\/\/[^\s<>]+)>?$/i

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** `Plan` of `Plans/Plan.md`. */
const lastName = (target: string): string => target.slice(target.lastIndexOf('/') + 1).replace(/\.md$/i, '')

function splitAt(text: string, sign: string): [string, string] {
  const at = text.indexOf(sign)
  return at === -1 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)]
}

/** The link that is all of `source`; null when it is anything else. */
export function readLink(source: string): { label: string; target: BookmarkTarget } | null {
  const inner = WIKI.exec(source)?.[1]
  if (inner !== undefined) {
    const [written, alias] = splitAt(inner, '|')
    const [target, subpath] = splitAt(written, '#').map((part) => part.trim()) as [string, string]
    // `[[#Heading]]` is a place in the bookmarks themselves.
    if (target === '') return null
    const label = alias.trim() || (subpath && !subpath.startsWith('^') ? `${lastName(target)} > ${subpath}` : lastName(target))
    return { label, target: { kind: 'file', target, subpath } }
  }
  const bare = BARE.exec(source)?.[1]
  if (bare !== undefined) return { label: bare, target: { kind: 'web', href: bare } }
  const found = LINK.exec(source)
  if (!found) return null
  const label = found[1]!.replace(/\\([!-/:-@[-`{-~])/g, '$1').trim()
  const href = (found[2] ?? found[3] ?? '').trim()
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) return { label: label || href, target: { kind: 'web', href } }
  if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith('//')) {
    return { label: label || href, target: readAppLink(href) ? { kind: 'app', href } : { kind: 'none' } }
  }
  const [target, subpath] = splitAt(href, '#').map(decoded) as [string, string]
  if (target === '') return null
  return { label: label || lastName(target), target: { kind: 'file', target: target.replace(/^\/+/, ''), subpath } }
}

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

/** The items to show, each with the lines it stands in. */
function shownOf(items: readonly Item[], groups: readonly string[] = [], at = new Map<BookmarkItem, Item>()): [BookmarkItem[], Map<BookmarkItem, Item>] {
  const shown: BookmarkItem[] = []
  const seen = new Map<string, number>()
  for (const item of items) {
    const nth = seen.get(item.source) ?? 0
    seen.set(item.source, nth + 1)
    // A link with more text under it is text with a link in it.
    const link = item.more ? null : readLink(item.source)
    const [inner] = shownOf(item.items, [...groups, item.source], at)
    if (!link && inner.length === 0) continue
    const one: BookmarkItem = {
      ref: { source: item.source, groups, nth },
      label: link?.label ?? item.source,
      target: link?.target ?? null,
      items: inner,
    }
    at.set(one, item)
    shown.push(one)
  }
  return [shown, at]
}

/** The bookmarks and groups of the note, in its order. */
export const readBookmarks = (text: string): BookmarkItem[] => shownOf(readLists(text))[0]

const sameRef = (a: BookmarkRef, b: BookmarkRef): boolean =>
  a.source === b.source && a.nth === b.nth && a.groups.length === b.groups.length && a.groups.every((group, i) => group === b.groups[i])

export const refKey = (ref: BookmarkRef): string => JSON.stringify([ref.groups, ref.source, ref.nth])

interface Found {
  item: BookmarkItem
  lines: Item
  /** Those it stands among, itself included. */
  among: BookmarkItem[]
}

/** The text as it is now, with the ways to find something in it. */
function openNote(text: string) {
  const lists = readLists(text)
  const [shown, at] = shownOf(lists)
  const all: Found[] = []
  const walk = (items: BookmarkItem[]): void => {
    for (const item of items) {
      all.push({ item, lines: at.get(item)!, among: items })
      walk(item.items)
    }
  }
  walk(shown)
  return {
    lines: text.split('\n'),
    lists,
    shown,
    at,
    find(ref: BookmarkRef): Found | null {
      const exact = all.find((one) => sameRef(one.item.ref, ref))
      if (exact) return exact
      // Somebody moved it to another group: it is still the one, if there is only one.
      const same = all.filter((one) => one.item.ref.source === ref.source)
      return same.length === 1 ? same[0]! : null
    },
  }
}

/* ------------------------------------------------------------------ *
 * Changing
 * ------------------------------------------------------------------ */

/** `lines` that began with `from` begin with `to` instead. */
const indented = (lines: readonly string[], from: string, to: string): string[] =>
  lines.map((line) => (line.trim() !== '' && line.startsWith(from) ? to + line.slice(from.length) : line))

/** The spaces before what is put under `group`. */
function indentUnder(note: ReturnType<typeof openNote>, group: Item): string {
  const first = group.items[0]
  if (first) return first.indent
  if (note.lines.some((line) => /^\t+(?:[-*+]|\d{1,9}[.)])[ \t]/.test(line))) return `${group.indent}\t`
  return group.indent + ' '.repeat(Math.max(1, group.column - widthOf(group.indent)))
}

const joined = (lines: readonly string[]): string => lines.join('\n')

/** Every item with its text, wherever it is: what no change may lose. */
const written = (text: string): string => {
  const { bodyOffset } = parseFrontmatter(text)
  const lines = text.slice(bodyOffset).split('\n')
  return lines.map((line) => line.trim()).filter(Boolean).sort().join('\n')
}

const countIn = (text: string): number => [...allBookmarks(readBookmarks(text))].length

/** Whether `source` is a bookmark or group under `groups` of `text`. */
const isThere = (text: string, source: string, groups: readonly string[]): boolean => {
  const at = (items: BookmarkItem[], depth: number): boolean =>
    items.some((item) =>
      depth === groups.length ? item.ref.source === source : item.ref.source === groups[depth] && at(item.items, depth + 1),
    )
  return at(readBookmarks(text), 0)
}

/** Every bookmark, in its groups or not. */
export function* allBookmarks(items: readonly BookmarkItem[]): Generator<BookmarkItem> {
  for (const item of items) {
    if (item.target) yield item
    yield* allBookmarks(item.items)
  }
}

export const targetKey = (target: BookmarkTarget): string =>
  target.kind === 'file'
    ? `${target.target.toLowerCase().replace(/\.md$/, '')}#${target.subpath.toLowerCase()}`
    : target.kind === 'none'
      ? ''
      : target.href

/**
 * The note with `link` as its last bookmark. null: it is among them already,
 * which `keyOf` says; the same note can be named in several ways.
 */
export function addBookmark(text: string, link: string, keyOf: (target: BookmarkTarget) => string = targetKey): Edited {
  const wanted = readLink(link)
  if (!wanted) return { refused: NO_PLACE }
  const note = openNote(text)
  const key = keyOf(wanted.target)
  for (const one of allBookmarks(note.shown)) if (keyOf(one.target!) === key) return null

  if (text.trim() === '') return `${BOOKMARKS_HEADING}\n\n- ${link}\n`
  // After the last bookmark, else after the last list, else at the end.
  const last = note.shown.length > 0 ? note.at.get(note.shown.at(-1)!)! : note.lists.at(-1)
  const lines = [...note.lines]
  if (last) lines.splice(last.end, 0, `${last.indent}${/\d/.test(last.marker) ? nextNumber(last.marker) : last.marker} ${link}`)
  else {
    while (lines.length > 0 && lines.at(-1)!.trim() === '') lines.pop()
    lines.push('', `- ${link}`, '')
  }
  const next = joined(lines)
  // At the end of an open fence or comment it would be there and yet not count.
  return isThere(next, link, []) ? next : { refused: NO_PLACE }
}

const nextNumber = (marker: string): string => `${Number.parseInt(marker, 10) + 1}${marker.at(-1)}`

/**
 * The note without this one. What is in a group, or under a bookmark, takes its
 * place and stays.
 */
export function removeBookmark(text: string, ref: BookmarkRef): Edited {
  const note = openNote(text)
  const found = note.find(ref)
  // Somebody else was faster.
  if (!found) return null
  const { lines } = found
  if (lines.more) return { refused: `There is more text in "${found.item.label}". Take it out in the note.` }
  const inner = lines.items[0]
  const kept = inner ? indented(note.lines.slice(lines.line + 1, lines.end), inner.indent, lines.indent) : []
  const next = joined([...note.lines.slice(0, lines.line), ...kept, ...note.lines.slice(lines.end)])
  return countIn(next) === countIn(text) - (found.item.target ? 1 : 0) ? next : { refused: NO_PLACE }
}

export type Place = { before: BookmarkRef } | { after: BookmarkRef } | { into: BookmarkRef | null }

/** The note with this one, and all that is under it, somewhere else. null: it is there already. */
export function moveBookmark(text: string, ref: BookmarkRef, place: Place): Edited {
  const note = openNote(text)
  const found = note.find(ref)
  const by = 'before' in place ? place.before : 'after' in place ? place.after : place.into
  const beside = by === null ? null : note.find(by)
  if (!found || (by !== null && !beside)) return { refused: CHANGED }
  const { lines: moving } = found

  let at: number
  let indent: string
  let groups: readonly string[]
  if ('into' in place) {
    if (beside) {
      const last = beside.lines.items.at(-1)
      at = last?.end ?? beside.lines.line + 1
      indent = indentUnder(note, beside.lines)
      groups = [...beside.item.ref.groups, beside.item.ref.source]
      if (last === moving) return null
    } else {
      const last = note.at.get(note.shown.at(-1)!)!
      if (last === moving) return null
      at = last.end
      indent = last.indent
      groups = []
    }
  } else {
    at = 'before' in place ? beside!.lines.line : beside!.lines.end
    indent = beside!.lines.indent
    groups = beside!.item.ref.groups
  }
  // Nothing goes into itself.
  if (at > moving.line && at < moving.end) return null
  if (beside?.lines === moving) return null
  for (let over: Item | null = beside?.lines ?? null; over; over = over.parent) if (over === moving) return null

  const block = indented(note.lines.slice(moving.line, moving.end), moving.indent, indent)
  const next = [...note.lines]
  // The later place first, so that the numbers before it still hold.
  if (at >= moving.end) {
    next.splice(at, 0, ...block)
    next.splice(moving.line, moving.end - moving.line)
  } else {
    next.splice(moving.line, moving.end - moving.line)
    next.splice(at, 0, ...block)
  }
  const result = joined(next)
  if (result === text) return null
  if (written(result) !== written(text) || countIn(result) !== countIn(text) || !isThere(result, moving.source, groups)) {
    return { refused: NO_PLACE }
  }
  return result
}

/** One place up or down among those shown beside it. */
export function stepBookmark(text: string, ref: BookmarkRef, step: 1 | -1): Edited {
  const found = openNote(text).find(ref)
  if (!found) return { refused: CHANGED }
  const beside = found.among[found.among.indexOf(found.item) + step]
  if (!beside) return null
  return moveBookmark(text, ref, step === 1 ? { after: beside.ref } : { before: beside.ref })
}

/** The note with this one in a new group, where it stood itself. */
export function groupBookmark(text: string, ref: BookmarkRef, name: string): Edited {
  const label = name.replace(/\s+/g, ' ').trim()
  const note = openNote(text)
  const found = note.find(ref)
  if (!found) return { refused: CHANGED }
  const { lines } = found
  const tabs = note.lines.some((line) => /^\t+(?:[-*+]|\d{1,9}[.)])[ \t]/.test(line))
  const inner = lines.indent + (tabs ? '\t' : ' '.repeat(lines.marker.length + 1))
  const next = joined([
    ...note.lines.slice(0, lines.line),
    `${lines.indent}${lines.marker} ${label}`,
    ...indented(note.lines.slice(lines.line, lines.end), lines.indent, inner),
    ...note.lines.slice(lines.end),
  ])
  // A name such as `# x` or `[[x]]` would be something else than a name.
  if (readLink(label) || countIn(next) !== countIn(text) || !isThere(next, lines.source, [...found.item.ref.groups, label])) {
    return { refused: `"${label}" cannot be the name of a group.` }
  }
  return next
}

/** The groups there are, with the names of those around each. */
export function groupsIn(items: readonly BookmarkItem[]): { ref: BookmarkRef; label: string }[] {
  return items.flatMap((item) => [
    ...(item.target ? [] : [{ ref: item.ref, label: [...item.ref.groups, item.label].join(' / ') }]),
    ...groupsIn(item.items),
  ])
}

/* ------------------------------------------------------------------ *
 * Writing a link
 * ------------------------------------------------------------------ */

const escaped = (label: string): string => label.replace(/\s+/g, ' ').trim().replace(/([\\[\]])/g, '\\$1')
/** Brackets end a link, and `encodeURIComponent` leaves them. */
const encoded = (text: string): string => encodeURIComponent(text).replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16)}`)

/** A link to a file, or a part of it, that reads back as that. `target` is what a wiki link would name it. */
export function fileLink(target: string, subpath = '', label = ''): string {
  // What a heading cannot have in a link, its slug leaves out as well.
  const part = subpath.startsWith('^') ? subpath : subpath.replace(/[[\]|#^\s]+/g, ' ').trim()
  const alias = label.replace(/[[\]|\s]+/g, ' ').trim()
  const wiki = `[[${target}${part ? `#${part}` : ''}${alias ? `|${alias}` : ''}]]`
  const read = readLink(wiki)
  if (read?.target.kind === 'file' && read.target.target === target && read.target.subpath === part) return wiki
  const href = target.split('/').map(encoded).join('/')
  return `[${escaped(label || lastName(target))}](${href}${part ? `#${encoded(part)}` : ''})`
}

export const searchLink = (query: string): string => `[${escaped(query)}](spacelink:search?q=${encoded(query)})`

export const folderLink = (path: string, label: string): string => `[${escaped(label)}](spacelink:folder?path=${encoded(path)})`

export const GRAPH_LINK = '[Graph](spacelink:graph)'

/** The note with every bookmark of the folder `from`, or of one in it, at `to`. */
export function followFolder(text: string, from: string, to: string): string | null {
  // Written by hand, an address may stand in `<>`, with spaces and brackets as they are.
  const next = text.replace(/\]\((?:<(spacelink:folder\?path=[^<>\n]*)>|(spacelink:folder\?path=[^\s()<>]*))\)/gi, (whole, inside?: string, plain?: string) => {
    const asked = readAppLink((inside ?? plain)!)
    if (asked?.open !== 'folder') return whole
    const { path } = asked
    if (path !== from && !path.startsWith(`${from}/`)) return whole
    return `](spacelink:folder?path=${encoded(to + path.slice(from.length))})`
  })
  return next === text ? null : next
}

/* ------------------------------------------------------------------ *
 * A name for a block
 * ------------------------------------------------------------------ */

const LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** Six characters that `text` does not use as a name yet. */
export function newBlockId(text: string): string {
  for (;;) {
    const id = [...crypto.getRandomValues(new Uint8Array(6))].map((n) => LETTERS[n % LETTERS.length]).join('')
    if (!text.toLowerCase().includes(`^${id}`)) return id
  }
}
