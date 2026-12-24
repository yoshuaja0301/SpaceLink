/**
 * SpaceLink — comments in notes: a callout of the kind `comment` under what it
 * is about, with the name and the time in its title and each answer as a
 * paragraph that begins with `**name, time:**`.
 *
 * Nothing here reads or writes a file: text comes in, and what goes out is a
 * `TextEdit`, which looks for its place in the text as it is by then.
 *
 * ## One pass over the lines
 *
 * `scan` follows the quotes and list items a line stands in, as every Markdown
 * reader does, and knows of the rest only what ends what: enough to say where a
 * comment begins and ends and what stands above it. It is not the renderer, as
 * the memory of the AI apps does the same in Rust; `comments-cases.json` holds
 * the two together. A comment in code, in a formula or in something hidden is
 * none. In every other doubt it is one, since `withoutCommentCallouts` keeps
 * comments off a website.
 */
import type { TextEdit } from './tasks'
import { backtickRuns, hideComments, parseFrontmatter, toPlainText } from './markdown/parse'

export interface Entry {
  /** As it stands there. Anybody can write any name; who it was, the history knows. */
  name: string
  /** `2026-12-24 14:05` in the time of the writer, or empty. */
  time: string
  text: string
}

export interface Comment {
  /** Its first and its last line in the note, from 1. */
  line: number
  end: number
  /** The text of the block it stands under; empty when there is none. */
  about: string
  /** What was said first, and the answers. Never empty. */
  entries: Entry[]
  /** Which one it is, from 0, of those that say the same about the same. */
  nth: number
}

/** What a comment can be about: a paragraph, a list item, a heading, a table, code or a quote. */
export interface CommentBlock {
  /** Its first and its last line in the note, from 1. */
  line: number
  end: number
  /** Its text, for `addComment`. */
  about: string
  /** For a row of a table or a line of code, what the text of the comment begins with; else empty. */
  words: string
}

const CHANGED = 'This paragraph has changed in the meantime. Try again.'
const GONE = 'This comment is not there any more.'
const ANSWERED = 'This comment has a new answer.'
const NO_PLACE = 'A comment cannot be put here.'

/* ------------------------------------------------------------------ *
 * What stands where
 * ------------------------------------------------------------------ */

/** A quote or a list item. */
interface Container {
  kind: 'quote' | 'item'
  parent: Container | null
  depth: number
  /** How far the text of an item is indented from what the item stands in. */
  width: number
  /** Lines from 0; `to` is the first one after it. */
  from: number
  to: number
  /** The outermost quote it is in, or itself. */
  outer: Container | null
  /** For an outermost quote: where it begins on each of its lines. */
  starts: number[]
  /** The comment it is, or is in. */
  comment: Found | null
}

interface Leaf {
  kind: 'paragraph' | 'heading' | 'table' | 'code' | 'fence' | 'math' | 'html' | 'hidden'
  inside: Container | null
  from: number
  to: number
  /** Where the text begins on each line, behind the quotes and lists it is in. */
  starts: number[]
  /** `fence`: what it was opened with. `math`: the line that ends it. */
  mark: string
  until: number
}

interface Found {
  container: Container
  from: number
  starts: number[]
  under: Leaf | Container | null
}

interface Scan {
  /** The lines of the note, without their ends. */
  lines: string[]
  ends: string[]
  /** The first line that is not of the properties. */
  first: number
  leaves: Leaf[]
  comments: Found[]
}

/** As many as the reading view follows; what is deeper is text. */
const MAX_DEPTH = 100

const HEADING = /^#{1,6}(?:[ \t]|$)/
const UNDERLINE = /^(?:=+|-+)[ \t]*$/
const RULE = /^(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$/
const FENCE = /^(?:(`{3,})[^`]*|(~{3,})[^]*)$/
const MARKER = /^(?:[-+*]|(\d{1,9})[.)])(?=[ \t]|$)/
const FOOTNOTE = /^\[\^[^\]\s]+\]:/
const DIVIDER = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
const COMMENT = /^\[!comment\][+-]?[ \t]*/i
/** The HTML that is a block of its own wherever it stands, as CommonMark lists it. */
const HTML = new RegExp(
  `^</?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|
fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|
nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|
title|tr|track|ul)(?:[ \\t]|/?>|$)`.replace(/\n/g, ''),
  'i',
)

/** A place in a line: `at` counts characters and `column` what they take up, a tab up to four. */
interface Place {
  at: number
  column: number
}

/** The first character at or behind `from` that is no space. */
function textFrom(line: string, from: Place): Place {
  let { at, column } = from
  for (; line[at] === ' ' || line[at] === '\t'; at += 1) column += line[at] === '\t' ? 4 - (column % 4) : 1
  return { at, column }
}

/**
 * `columns` of space further on; it may end inside a tab. `line` is as it was
 * typed: a letter that is hidden looks like a space, and is none.
 */
function onward(line: string, from: Place, columns: number): Place {
  let { at, column } = from
  const to = column + columns
  while (column < to && (line[at] === ' ' || line[at] === '\t')) {
    const next = line[at] === '\t' ? column + 4 - (column % 4) : column + 1
    if (next > to) return { at, column: to }
    column = next
    at += 1
  }
  return { at, column }
}

/** Behind the `>` at `quote`, and the space that belongs to it. */
const behindQuote = (line: string, quote: Place): Place =>
  onward(line, { at: quote.at + 1, column: quote.column + 1 }, 1)

/** Whether a line of text that begins like this begins something else than a paragraph, quotes and lists apart. */
const beginsBlock = (text: string): boolean =>
  HEADING.test(text) || RULE.test(text) || FENCE.test(text) || FOOTNOTE.test(text) || text.startsWith('<!--') || HTML.test(text)

function linesOf(text: string): { lines: string[]; ends: string[] } {
  const lines: string[] = []
  const ends: string[] = []
  let from = 0
  for (const end of text.matchAll(/\r\n?|\n/g)) {
    lines.push(text.slice(from, end.index))
    ends.push(end[0])
    from = end.index + end[0].length
  }
  lines.push(text.slice(from))
  ends.push('')
  return { lines, ends }
}

function scan(text: string): Scan {
  const { lines, ends } = linesOf(text)
  // A line can end in a lone `\r` too. The same length, so every place stays where it is.
  const even = text.replace(/\r(?!\n)/g, '\n')
  const { body, bodyOffset } = parseFrontmatter(even)
  const before = linesOf(even.slice(0, bodyOffset)).lines
  // Properties that end the note have no line end behind them.
  const first = before.length - (before.at(-1) === '' ? 1 : 0)
  /** The note as a reader sees it, without what stands between `%%`. */
  const shown = linesOf(hideComments(body)).lines
  const asTyped = linesOf(body).lines
  const leaves: Leaf[] = []
  const comments: Found[] = []

  const open: Container[] = []
  let leaf: Leaf | null = null
  /** The last text that is no comment. */
  let last: Leaf | null = null
  /** The list item whose first line, the one before, has nothing in it. */
  let empty: Container | null = null
  /** Before this line no `$$` of a quote finds its end. */
  let noMathBefore = 0
  let nextMathEnd = 0
  const mathEnds = shown.flatMap((line, at) => (line.trimEnd().endsWith('$$') ? [at] : []))

  const closeTo = (depth: number, line: number): void => {
    for (const container of open.splice(depth)) container.to = line
  }
  const begin = (kind: Leaf['kind'], line: number, start: number, mark = '', until = line): void => {
    leaf = { kind, inside: open.at(-1) ?? null, from: line, to: line + 1, starts: [start], mark, until }
    if (kind === 'hidden' || leaf.inside?.comment) return
    leaves.push(leaf)
    last = leaf
  }
  const goOn = (line: number, start: number): void => {
    // Blank lines in code, which has gone on behind them.
    while (leaf!.starts.length < line - leaf!.from) leaf!.starts.push(Infinity)
    leaf!.starts.push(start)
    leaf!.to = line + 1
  }
  /** The line that ends the formula begun at `line`, which is in the first `depth` of the open quotes and items; or -1. */
  const mathEnd = (text: string, line: number, depth = open.length): number => {
    if (/^\$\$[^]*\$\$[ \t]*$/.test(text)) return line
    const quoted = open.slice(0, depth).some((container) => container.kind === 'quote')
    if (quoted && line < noMathBefore) return -1
    while (nextMathEnd < mathEnds.length && mathEnds[nextMathEnd]! <= line) nextMathEnd += 1
    const end = mathEnds[nextMathEnd] ?? -1
    for (let at = line + 1; quoted && at <= end; at += 1) {
      if (/^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*>/.test(shown[at]!)) continue
      noMathBefore = at
      return -1
    }
    return end
  }

  for (let line = 0; line < shown.length; line += 1) {
    const source = shown[line]!
    const typed = asTyped[line]!
    let place: Place = { at: 0, column: 0 }
    let text = textFrom(source, place)
    let matched = 0
    const note = (container: Container, before: number, behind: number): void => {
      if (container.outer === container) container.starts.push(before)
      if (container.comment?.container === container) container.comment.starts.push(behind)
    }

    // Which of the open quotes and items this line is in as well.
    for (; matched < open.length; matched += 1) {
      const container = open[matched]!
      const blank = text.at >= source.length
      if (container.kind === 'quote') {
        // Indented by any much: the renderer takes it for the same quote, and it must not get past us.
        if (source[text.at] !== '>') break
        const before = place.at
        place = behindQuote(typed, text)
        text = textFrom(source, place)
        note(container, before, place.at)
      } else if (!blank) {
        if (text.column - place.column < container.width) break
        place = onward(typed, place, container.width)
      }
    }
    const blank = text.at >= source.length

    const now = leaf as Leaf | null
    if (now?.kind === 'math' && line <= now.until) {
      for (const container of open.slice(matched)) note(container, text.at, text.at)
      goOn(line, place.at)
      continue
    }
    if ((now?.kind === 'fence' || now?.kind === 'hidden') && matched === open.length && now.until !== -1) {
      goOn(line, place.at)
      const rest = source.slice(text.at)
      const ended =
        now.kind === 'hidden'
          ? rest.includes('-->')
          : text.column - place.column <= 3 && rest.startsWith(now.mark) && /^(`+|~+)[ \t]*$/.test(rest)
      if (ended) now.until = -1
      continue
    }

    if (blank) {
      closeTo(matched, line)
      if (empty && open.at(-1) === empty) closeTo(open.length - 1, line)
      empty = null
      if (now?.kind !== 'code' || matched < (now.inside?.depth ?? 0)) leaf = null
      continue
    }
    empty = null

    let opened = false
    let indented = false
    for (;;) {
      const rest = source.slice(text.at)
      const goesOn = now?.kind === 'paragraph' && !opened
      indented = text.column - place.column > 3
      if (indented || (opened ? open.length : matched) >= MAX_DEPTH) break
      const marker = MARKER.exec(rest)
      const isQuote = rest.startsWith('>')
      if (!isQuote) {
        if (!marker || RULE.test(rest)) break
        // Inside a paragraph a number is most likely just that, and a lone sign the line under a heading.
        if (goesOn && matched === open.length && ((marker[1] !== undefined && Number(marker[1]) !== 1) || rest.trim() === marker[0])) break
      }
      if (!opened) closeTo(matched, line)
      opened = true
      leaf = null
      const parent = open.at(-1) ?? null
      const made: Container = {
        kind: isQuote ? 'quote' : 'item',
        parent,
        depth: open.length + 1,
        width: 0,
        from: line,
        to: line + 1,
        outer: parent?.outer ?? null,
        starts: [],
        comment: parent?.comment ?? null,
      }
      open.push(made)
      const before = place
      if (isQuote) {
        made.outer ??= made
        place = behindQuote(typed, text)
        note(made, before.at, place.at)
      } else {
        const behind = { at: text.at + marker![0].length, column: text.column + marker![0].length }
        const next = textFrom(source, behind)
        const none = next.at >= source.length
        const space = none || next.column - behind.column > 4 ? 1 : next.column - behind.column
        made.width = behind.column + space - before.column
        place = onward(typed, behind, space)
        if (none) empty = made
      }
      text = textFrom(source, place)
      if (text.at >= source.length) break
    }
    if (text.at >= source.length) continue

    const rest = source.slice(text.at)
    const breaks = !indented && beginsBlock(rest)
    const before = leaf as Leaf | null
    const isInside = opened || matched === open.length
    if (!isInside && before?.kind === 'paragraph' && !breaks && (indented || !rest.startsWith('$$') || mathEnd(rest, line, matched) === -1)) {
      // A paragraph goes on without the signs of the quote or the list it is in.
      for (const container of open.slice(matched)) note(container, text.at, text.at)
      goOn(line, text.at)
      continue
    }
    if (!isInside) {
      closeTo(matched, line)
      leaf = null
    }

    const inside = open.at(-1)
    if (inside?.kind === 'quote' && !inside.comment && !indented && COMMENT.test(rest)) {
      const from = last as Leaf | null
      let under: Leaf | Container | null = from
      // Of a quote that is over, the whole; of the one it is in itself, what stands above it there.
      for (let up = from?.inside ?? null; up; up = up.parent) if (up.kind === 'quote' && open[up.depth - 1] !== up) under = up
      inside.comment = { container: inside, from: line, starts: [place.at], under }
      comments.push(inside.comment)
      leaf = null
      begin('paragraph', line, place.at)
      continue
    }

    const same = leaf as Leaf | null
    if (indented) {
      if (same?.kind === 'paragraph' || same?.kind === 'code') goOn(line, place.at)
      else begin('code', line, place.at)
    } else if (same?.kind === 'paragraph' && UNDERLINE.test(rest)) {
      goOn(line, place.at)
      same.kind = 'heading'
      leaf = null
    } else if (RULE.test(rest)) {
      leaf = null
    } else if (HEADING.test(rest)) {
      begin('heading', line, place.at)
      leaf = null
    } else if (FENCE.test(rest)) {
      begin('fence', line, place.at, /^(?:`+|~+)/.exec(rest)![0])
    } else if (rest.startsWith('<!--')) {
      begin('hidden', line, place.at, '', rest.includes('-->', 4) ? -1 : line)
    } else if (rest.startsWith('$$') && mathEnd(rest, line) !== -1) {
      begin('math', line, place.at, '', mathEnd(rest, line))
    } else if (HTML.test(rest)) {
      begin('html', line, place.at)
    } else if (same?.kind === 'paragraph' && rest.includes('|') && DIVIDER.test(rest) && shown[line - 1]!.includes('|')) {
      // The heads of a table stand on the line above it, and what is above them is not of it.
      if (same.to - same.from === 1) {
        same.kind = 'table'
        goOn(line, place.at)
      } else {
        same.to -= 1
        const start = same.starts.pop()!
        begin('table', line - 1, start)
        goOn(line, place.at)
      }
    } else if ((same?.kind === 'paragraph' || same?.kind === 'table' || same?.kind === 'html') && !FOOTNOTE.test(rest)) {
      goOn(line, place.at)
    } else {
      begin('paragraph', line, place.at)
    }
  }
  closeTo(0, shown.length)

  // Counted from the start of the note.
  for (const leafOf of leaves) {
    leafOf.from += first
    leafOf.to += first
  }
  const moved = new Set<Container>()
  const move = (container: Container | null): void => {
    for (let up = container; up && !moved.has(up); up = up.parent) {
      moved.add(up)
      up.from += first
      up.to += first
    }
  }
  for (const { inside } of leaves) move(inside)
  for (const found of comments) {
    move(found.container)
    found.from += first
  }
  return { lines, ends, first, leaves, comments }
}

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

const isLeaf = (target: Leaf | Container): target is Leaf => 'inside' in target

/** What a comment on `leaf` is about: the whole quote for a text in one. */
const targetOf = (leaf: Leaf): Leaf | Container => leaf.inside?.outer ?? leaf

/** The text of a block, without the signs of what it stands in. Made once, as many comments can be about one. */
function readsAbout(lines: readonly string[]): (target: Leaf | Container | null) => string {
  const made = new Map<Leaf | Container, string>()
  return (target) => {
    if (target === null) return ''
    let text = made.get(target)
    if (text === undefined) {
      const asIs = isLeaf(target) && (target.kind === 'code' || target.kind === 'fence')
      text = lines
        .slice(target.from, target.to)
        .map((line, at) => {
          const own = line.slice(target.starts[at])
          return asIs ? own.trimEnd() : own.trim()
        })
        .join('\n')
      made.set(target, text)
    }
    return text
  }
}

const TIME = /(?:^|[ \t,])(\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d)?)?)$/
/** An answer. The name is short in truth; the limit keeps a long line of stars from costing anything. */
const ANSWER = /^ {0,3}\*\*([^\n]{0,300}?),? {0,3}(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d)?):\*\*(?=[ \t]|$)[ \t]*/

/** The name and the time in a title. */
function readTitle(title: string): { name: string; time: string } {
  const text = title.trim()
  const time = TIME.exec(text.slice(-21))?.[1] ?? ''
  const name = text.slice(0, text.length - time.length).trimEnd()
  return { name: time === '' ? name : name.replace(/,$/, '').trimEnd(), time }
}

/** Follows the code blocks in the text of a comment: what closes the one that is open, or empty. */
function fenceAfter(line: string, open: string): string {
  const mark = /^ {0,3}(`{3,}|~{3,})([^]*)$/.exec(line)
  if (!mark) return open
  if (open !== '') return mark[1]!.startsWith(open) && mark[2]!.trim() === '' ? '' : open
  return mark[1]![0] === '`' && mark[2]!.includes('`') ? '' : mark[1]!
}

function readEntries(lines: readonly string[], found: Found): Entry[] {
  const [title, ...rest] = lines
    .slice(found.from, found.container.to)
    .map((line, at) => line.slice(found.starts[at]).trimEnd())
  const entries: { name: string; time: string; lines: string[] }[] = [
    { ...readTitle(title!.trimStart().replace(COMMENT, '')), lines: [] },
  ]
  let fence = ''
  for (const line of rest) {
    const answer = fence === '' ? ANSWER.exec(line) : null
    if (answer) entries.push({ name: answer[1]!.trim(), time: answer[2]!, lines: [] })
    const text = answer ? line.slice(answer[0].length) : line
    fence = fenceAfter(text, fence)
    entries.at(-1)!.lines.push(text)
  }
  return entries.map(({ name, time, lines: said }) => {
    const start = said.findIndex((line) => line !== '')
    return { name, time, text: start === -1 ? '' : said.slice(start).join('\n').trimEnd() }
  })
}

const sameEntry = (a: Entry, b: Entry): boolean => a.name === b.name && a.time === b.time && a.text === b.text

/** Whether `longer` begins with all of `entries`. */
const beginsWith = (longer: readonly Entry[], entries: readonly Entry[]): boolean =>
  longer.length >= entries.length && entries.every((entry, at) => sameEntry(entry, longer[at]!))

function commentsIn({ lines, comments }: Scan): Comment[] {
  const about = readsAbout(lines)
  const seen = new Map<string, Map<string, number>>()
  return comments.map((found) => {
    const entries = readEntries(lines, found)
    const text = about(found.under)
    const said = JSON.stringify(entries)
    let same = seen.get(text)
    if (!same) seen.set(text, (same = new Map()))
    const nth = same.get(said) ?? 0
    same.set(said, nth + 1)
    return { line: found.from + 1, end: found.container.to, about: text, entries, nth }
  })
}

/** Every comment of a note, or of a text card, in order. One inside another is part of its text. */
export function readComments(text: string): Comment[] {
  return /\[!comment\]/i.test(text) ? commentsIn(scan(text)) : []
}

/** `comment` as it stands in `text` by now, wherever it has moved to; null when it is gone. */
export const commentNow = (text: string, comment: Comment): Comment | null => find(scan(text), comment)?.now ?? null

/** The Markdown of a comment as it stands in `text`, for `restoreComment`. */
export function sourceOf(text: string, comment: Comment): string {
  const seen = scan(text)
  const place = find(seen, comment)
  return place ? sourceLines(seen, place.found).join('\n') : ''
}

const sourceLines = ({ lines }: Scan, found: Found): string[] =>
  lines.slice(found.from, found.container.to).map((line, at) => `> ${line.slice(found.starts[at])}`.trimEnd())

/** The first words of what a comment is about, in one line, to be shown. */
export function aboutWords(about: string, most = 80): string {
  // Code has no prose in it; then its own first words say most.
  const text = (toPlainText(about.slice(0, 4_000)).trim() || about.slice(0, 4_000).replace(/^[`~]{3,}.*\n/, '')).replace(/\s+/g, ' ').trim()
  if (text.length <= most) return text
  const cut = text.slice(0, most)
  const space = cut.lastIndexOf(' ')
  return `${cut.slice(0, space > most / 2 ? space : most).trimEnd()}…`
}

/** What the words for a row or a line are put together from: one line, short, without the quotes around it. */
const quoted = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').replace(/"/g, "'").trim()
  return line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line
}

/** Which row or line of `leaf` is meant, and what is in it. */
function wordsFor({ lines }: Scan, leaf: Leaf, line: number, column: number): string {
  const row = line - leaf.from
  const start = leaf.starts[row] ?? 0
  const text = lines[line]!.slice(start)
  const say = (name: string, inside: string): string => `"${name}${inside === '' ? '' : `, ${inside}`}":`
  if (leaf.kind === 'fence' && row > 0 && line < leaf.to - 1) return say(`Line ${row}`, quoted(text))
  if (leaf.kind === 'code') return say(`Line ${row + 1}`, quoted(text))
  if (leaf.kind !== 'table' || row === 1) return ''
  const cells = text.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(quoted)
  const before = lines[line]!.slice(start, Math.max(start, column)).trimStart().replace(/^\|/, '')
  const cell = cells[before.split(/(?<!\\)\|/).length - 1] || cells.find((one) => one !== '') || ''
  return say(row === 0 ? 'Heading' : `Row ${row - 1}`, cell)
}

/**
 * What a comment would be about that is written at `line` (from 1) and `column`
 * (from 0). Null where there is nothing: an empty line, the properties, a line
 * that divides, a comment.
 */
export function blockAt(text: string, line: number, column = 0): CommentBlock | null {
  const seen = scan(text)
  const leaf = seen.leaves.find(({ from, to }) => from < line && line <= to)
  if (!leaf || seen.comments.some(({ from, container }) => from < line && line <= container.to)) return null
  const target = targetOf(leaf)
  return {
    line: target.from + 1,
    end: target.to,
    about: readsAbout(seen.lines)(target),
    words: target === leaf ? wordsFor(seen, leaf, line - 1, column) : '',
  }
}

/* ------------------------------------------------------------------ *
 * Writing
 * ------------------------------------------------------------------ */

const two = (value: number): string => String(value).padStart(2, '0')

/** The time of an entry, by the clock of this device. */
export function entryTime(now: number): string {
  const at = new Date(now)
  const day = `${String(at.getFullYear()).padStart(4, '0')}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
  return `${day} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** Signs nobody sees: with them a name reads backwards, or passes for that of another. */
const UNSEEN = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069]/g
/** One line, without what would end the title or the bold words it stands in, or turn them around. */
const cleanName = (name: string): string =>
  name
    .replace(UNSEEN, '')
    .replace(/[\0-\x1f\x7f\s*`%$<>[\]\\^]+/g, ' ')
    .trim()
    .slice(0, 100)
    // Half of a sign such as an emoji is none.
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd()

/** A tag, and not a new line or an address between `<` and `>`. */
const TAG = /^<(?=[a-z/!?])(?!br\s*\/?>|[a-z][a-z0-9+.-]+:|[^\s<>]+@)/i
/** `$a<b$`, where `<` means less. With a `>` behind it, it can still be a tag. */
const FORMULA = /^\$(?![\s$])(?:\\[^]|<(?![/!?]|[a-z][^$>]*>)|[^$\\<])*(?<!\s)\$(?!\d)/i
/**
 * What the word in the brackets leads to, for the whole note: it is not shown
 * where it stands. Or a `<br>` alone on its line: the lines below it would be
 * HTML as well, and what is a formula elsewhere is a tag there.
 */
const DEFINITION = /^(?:[ \t]*(?:>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*(?=\[[^[\]]+\]:|<br\s*\/?>\s*$)/i

/**
 * `line` with what would find its other half somewhere else in the note, and
 * hide all that is between the two, made plain text. So is a tag: one that is
 * not closed takes the rest of the note with it. In code it is plain already.
 */
function harmless(line: string): string {
  if (!/%%|\$\$|<[a-z/!?]/i.test(line)) return line
  const next = backtickRuns(line)
  let out = ''
  let at = 0
  let formula: RegExpExecArray | null = null
  while (at < line.length) {
    const run = /^(?:`+|%%+|\$\$+|<!--|\\[^]|[^`%$<\\]+|[^])/.exec(line.slice(at, at + 2_000))![0]
    let end = at + run.length
    if (run[0] === '`') {
      const close = next(end, run.length)
      if (close !== -1) end = close + run.length
      out += line.slice(at, end)
    } else if (run === '$' && (formula = FORMULA.exec(line.slice(at, at + 2_000)))) {
      out += formula[0]
      end = at + formula[0].length
    } else if (run === '<' && TAG.test(line.slice(at, at + 200))) out += '\\<'
    else out += run === '<!--' ? '<\\!--' : run.length > 1 && /^[%$]/.test(run) ? run.replace(/[%$]/g, '\\$&') : run
    at = end
  }
  return out
}

/** What somebody typed, as lines that stay inside the comment and are read as one entry. */
function typedLines(text: string): string[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/[\0-\x08\x0b-\x1f\x7f\uFDD0]/g, '')
    .replace(/^(?:[ \t]*\n)+/, '')
    .trimEnd()
    .split('\n')
  let fence = ''
  const out = lines.map((line) => {
    const isCode = fence !== ''
    fence = fenceAfter(line, fence)
    if (isCode || fence !== '') return line.trimEnd()
    let safe = harmless(ANSWER.test(line) ? line.replace('**', '\\*\\*') : line)
    // It may not take a name in the note for itself: that of a paragraph, or of what a link leads to.
    safe = safe.replace(/(^|\s)\^(?=[\w-]+\s*$)/, '$1\\^')
    const before = DEFINITION.exec(safe)?.[0]
    return (before === undefined ? safe : `${before}\\${safe.slice(before.length)}`).trimEnd()
  })
  return fence === '' ? out : [...out, fence]
}

/** Whether nothing is left of what was typed. */
const saysNothing = (text: string): boolean => typedLines(text).every((line) => line === '')

const quotedLines = (lines: readonly string[]): string[] => lines.map((line) => (line === '' ? '>' : `> ${line}`))

/** An entry as it is read back. */
const cleaned = (entry: Entry): Entry => ({ name: cleanName(entry.name), time: entry.time, text: typedLines(entry.text).join('\n') })

/** Whether a line under the first words would make a heading of them, and of the name before them. */
function hasUnderline(lines: readonly string[]): boolean {
  const end = lines.indexOf('')
  return lines.slice(0, end === -1 ? undefined : end).some((line, at) => UNDERLINE.test(line.trim()) || (at === 0 && DIVIDER.test(line.trim())))
}

function firstLines(entry: Entry): string[] {
  const title = [cleanName(entry.name), entry.time].filter((part) => part !== '').join(', ')
  const said = typedLines(entry.text)
  // A page does not show `\*` and `&amp;` well in the paragraph the title is in.
  const apart = hasUnderline(said) || said.some((line) => /\\|&#?\w+;/.test(line))
  return quotedLines([`[!comment] ${title}`.trimEnd(), ...(apart ? [''] : []), ...said])
}

/** What lines in `container` begin with. */
function prefixOf(container: Container | null): string {
  let prefix = ''
  for (let up = container; up; up = up.parent) prefix = (up.kind === 'quote' ? '> ' : ' '.repeat(up.width)) + prefix
  return prefix
}

/** Whether `line` has nothing in it but the signs of what `container` stands in. */
function isBlank(line: string | undefined, container: Container | null): boolean {
  if (line === undefined) return true
  if (!/^[ \t>]*$/.test(line)) return false
  let quotes = line.split('>').length - 1
  for (let up = container; up; up = up.parent) if (up.kind === 'quote') quotes -= 1
  return quotes <= 0
}

/**
 * How new lines end: as the first one does. Where some end in a lone `\r`, only
 * both signs cannot grow together with what stands next to them.
 */
function endingOf(ends: readonly string[]): string {
  const some = ends.filter((end) => end !== '')
  return some.includes('\r') && some.some((end) => end !== '\r') ? '\r\n' : (some[0] ?? '\n')
}

/** The note with `lines` in place of those from `from` up to `to`, in its own line ends. */
function withLines({ lines, ends }: Scan, from: number, to: number, put: readonly string[]): string {
  const ending = endingOf(ends)
  let out = ''
  for (let at = 0; at < from; at += 1) out += lines[at]! + ends[at]!
  // What ended the note had no line end, and has one now that something follows.
  if (put.length > 0 && from > 0 && ends[from - 1] === '') out += ending
  const isLast = to >= lines.length
  put.forEach((line, at) => (out += line + (isLast && at === put.length - 1 ? '' : ending)))
  for (let at = to; at < lines.length; at += 1) out += lines[at]! + ends[at]!
  return put.length === 0 && isLast && from > 0 ? out.slice(0, out.length - ends[from - 1]!.length) : out
}

/** `written`, a comment without the signs of what it stands in, under `target`; null for the start of the note. */
function putUnder(text: string, seen: Scan, target: Leaf | Container | null, written: readonly string[]): string | null {
  const inside = target && (isLeaf(target) ? target.inside : target.parent)
  const beside = seen.comments.filter((one) => one.under === target && one.container.parent === inside).at(-1)
  const at = beside ? beside.container.to : (target?.to ?? seen.first)
  const prefix = prefixOf(inside)
  const next = seen.lines[at]
  const isEnd = at >= seen.lines.length || (at === seen.lines.length - 1 && next === '')
  // In a list it stands close, so that the list stays one; but two quotes would grow together,
  // and other text would go on in it. HTML takes in every line up to an empty one.
  const endsInQuote = beside !== undefined || (target !== null && !isLeaf(target))
  const goesClose = inside !== null && !endsInQuote && !(isLeaf(target!) && target.kind === 'html')
  const behind = (next ?? '').trimStart()
  const isNextClose = inside !== null && (MARKER.test(behind) || HEADING.test(behind) || FENCE.test(behind))
  const above = target === null && !beside ? [] : goesClose ? [] : ['']
  const below = isEnd || isBlank(next, inside) || isNextClose ? [] : ['']
  const all = [...above, ...written, ...below].map((line) => (prefix + line).trimEnd())
  const made = withLines(seen, at, at, all)

  // It must be there now, under the same text, and all others as they were.
  const before = commentsIn(seen)
  const after = readComments(made)
  const about = readsAbout(seen.lines)(target)
  const index = beside ? seen.comments.indexOf(beside) + 1 : seen.comments.filter(({ from }) => from < at).length
  const fits =
    after.length === before.length + 1 &&
    after[index]!.about === about &&
    before.every((one, i) => {
      const now = after[i < index ? i : i + 1]!
      return now.entries.length === one.entries.length && beginsWith(now.entries, one.entries)
    })
  return fits && made !== text ? made : null
}

const reads = (written: readonly string[]): Entry[] => readComments(written.join('\n'))[0]?.entries ?? []

/** Whether the same comment, and not one of `others` like it, is under `target` already: the change was made, and is only asked for again. */
const isThere = (seen: Scan, target: Leaf | Container | null, entries: readonly Entry[], others = 0): boolean =>
  seen.comments.filter((one) => one.under === target && beginsWith(readEntries(seen.lines, one), entries)).length > others

/**
 * A new comment under the block at `line` whose text is `about`, both from
 * `blockAt`. A block that has only moved is found by its text, if there is one
 * of it; else it is refused.
 */
export function addComment(line: number, about: string, entry: Entry): TextEdit {
  return (text) => {
    if (saysNothing(entry.text)) return null
    const seen = scan(text)
    const aboutOf = readsAbout(seen.lines)
    const targets = [...new Set(seen.leaves.map(targetOf))].filter((target) => aboutOf(target) === about)
    const target = targets.find(({ from, to }) => from < line && line <= to) ?? (targets.length === 1 ? targets[0]! : null)
    if (!target) return { refused: CHANGED }
    const written = firstLines(entry)
    if (isThere(seen, target, reads(written))) return null
    return putUnder(text, seen, target, written) ?? { refused: NO_PLACE }
  }
}

/** Where `comment` is by now: as it was read, or with more answers. */
function find(seen: Scan, comment: Comment): { found: Found; now: Comment } | null {
  const all = commentsIn(seen).map((now, at) => ({ now, found: seen.comments[at]! }))
  const alike = all.filter(({ now }) => beginsWith(now.entries, comment.entries))
  const same = alike.filter(({ now }) => now.entries.length === comment.entries.length)
  const exact = same.filter(({ now }) => now.about === comment.about)
  if (exact.length > 0) return exact[comment.nth] ?? null
  // What it is about was changed, or it was answered: then only one that cannot be mistaken.
  const near = alike.filter(({ now }) => now.about === comment.about)
  for (const some of [same, near, alike]) if (some.length === 1) return some[0]!
  return null
}

/** An answer at the end of `comment`, also behind one that came meanwhile. */
export function answerComment(comment: Comment, entry: Entry): TextEdit {
  return (text) => {
    if (saysNothing(entry.text)) return null
    const seen = scan(text)
    const place = find(seen, comment)
    if (!place) return { refused: GONE }
    const { found, now } = place
    const { name, time, text: said } = cleaned(entry)
    const [first, ...rest] = said.split('\n')
    // Code and lists begin on a line of their own.
    const apart = hasUnderline(said.split('\n')) || /^(?: {0,3}(?:[`~]{3}|>|#)|[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]| {4}|\t|\|)/.test(first!)
    const answer = [`**${[name, time].filter((part) => part !== '').join(', ')}:**${apart ? '' : ` ${first}`}`]
    answer.push(...(apart ? ['', first!] : []), ...rest)
    const wanted = reads(quotedLines(['[!comment]', '', ...answer])).at(-1)!
    if (sameEntry(now.entries.at(-1)!, wanted) && now.entries.length > 1) return null

    let to = found.container.to
    const own = (at: number): string => seen.lines[at]!.slice(found.starts[at - found.from]).trimEnd()
    while (to > found.from + 1 && own(to - 1) === '') to -= 1
    let fence = ''
    for (let at = found.from + 1; at < to; at += 1) fence = fenceAfter(own(at), fence)
    // A quote with nothing in it says nothing either.
    while (fence === '' && to > found.from + 1 && /^[>\s]*$/.test(own(to - 1))) to -= 1
    const written = quotedLines([...(fence === '' ? [] : [fence]), '', ...answer])
    const prefix = prefixOf(found.container.parent)
    const made = withLines(seen, to, found.container.to, written.map((line) => prefix + line))
    const after = readComments(made).find(({ line }) => line === now.line)
    const fits = after?.entries.length === now.entries.length + 1 && sameEntry(after.entries.at(-1)!, wanted)
    return fits ? made : { refused: NO_PLACE }
  }
}

/** The lines that go with a comment, and what is left in their place. */
function cut({ lines, ends, first, comments }: Scan, index: number): { from: number; to: number; put: string[] } {
  const found = comments[index]!
  let { from } = found
  let { to } = found.container
  const { parent } = found.container
  const isEnd = to >= lines.length || (to === lines.length - 1 && lines[to] === '' && ends[to] === '')
  const line = lines[from]!
  // On the line of its list item: the item stays when it has more in it.
  const behind = (at: number): boolean => at < lines.length && !isBlank(lines[at], parent)
  if (parent?.kind === 'item' && parent.from === from) {
    let next = to
    while (next < parent.to && isBlank(lines[next], parent)) next += 1
    if (next < parent.to) return { from, to: next, put: [line.slice(0, line.indexOf('>', found.starts[0]! - 2)).trimEnd()] }
    return { from, to, put: [] }
  }
  const above = from > first && isBlank(lines[from - 1], parent)
  const below = isEnd || isBlank(lines[to], parent)
  const inItem = parent?.kind === 'item'
  const isComment = (at: number, way: 'from' | 'to'): boolean => {
    const next = comments[index + (way === 'from' ? 1 : -1)]
    return next !== undefined && (way === 'from' ? next.from : next.container.to) === at
  }
  if (above && (below || (inItem && isComment(from - 1, 'to')))) from -= 1
  else if (!above && below && inItem && isComment(to + 1, 'from')) to += 1
  else if (from === first && below && !isEnd) to += 1
  else if (!above && !below && from > first && behind(to)) {
    const next = lines[to]!.trimStart()
    const isApart = HEADING.test(next) || FENCE.test(next) || (inItem && MARKER.test(next))
    if (!isApart) return { from, to, put: [prefixOf(parent).trimEnd()] }
  }
  return { from, to, put: [] }
}

/** Take a comment out. One with an answer that was not there when it was read stays. */
export function removeComment(comment: Comment): TextEdit {
  return (text) => {
    const seen = scan(text)
    const place = find(seen, comment)
    if (!place) return { refused: GONE }
    if (place.now.entries.length > comment.entries.length) return { refused: ANSWERED }
    const { from, to, put } = cut(seen, seen.comments.indexOf(place.found))
    return withLines(seen, from, to, put)
  }
}

/**
 * Where `about` is by now, which was the text of the block that ended at or
 * before line `end` of `was` and is there no more: of what stands in the place
 * that changed, the block with the most of its words. Else what is above it.
 */
function changedInto(was: Scan, about: string, end: number, now: Scan, targets: readonly (Leaf | Container)[]): Leaf | Container | null {
  const aboutThen = readsAbout(was.lines)
  const old = was.leaves.flatMap((leaf) => [leaf, targetOf(leaf)]).filter((target) => target.to <= end && aboutThen(target) === about).at(-1)
  if (!old) return null
  const [before, after] = [was.lines, now.lines]
  const most = Math.min(before.length, after.length)
  let top = 0
  while (top < most && before[top] === after[top]) top += 1
  let bottom = 0
  while (bottom < most - top && before[before.length - 1 - bottom] === after[after.length - 1 - bottom]) bottom += 1
  const from = Math.min(old.from, top)
  const to = Math.max(old.to + after.length - before.length, after.length - bottom)
  const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const words = new Set(wordsOf(about))
  const aboutNow = readsAbout(after)
  let best: Leaf | Container | null = null
  let score = 0
  for (const target of targets) {
    if (target.from >= to || target.to <= from) continue
    const own = new Set(wordsOf(aboutNow(target)))
    const shared = [...own].filter((word) => words.has(word)).length / Math.max(1, own.size, words.size)
    if (shared > score) [best, score] = [target, shared]
  }
  return best ?? targets.filter((target) => target.to <= to).sort((a, b) => a.to - b.to).at(-1) ?? null
}

/**
 * Put a comment that was taken out back under the block it was about. `source`:
 * from `sourceOf`, before it went. With `was`, the note right after it went, it
 * also comes back when that block was changed or is gone.
 */
export function restoreComment(comment: Comment, source: string, was?: string): TextEdit {
  return (text) => {
    const written = source.split('\n')
    const seen = scan(text)
    const aboutOf = readsAbout(seen.lines)
    const all = [...new Set(seen.leaves.flatMap((leaf) => [leaf, targetOf(leaf)]))]
    const targets = all.filter((target) => aboutOf(target) === comment.about)
    const between = (from: number, to: number): boolean =>
      seen.lines.slice(from, to).every((line, at) => isBlank(line, null) || seen.comments.some((one) => one.from <= from + at && from + at < one.container.to))
    // Of several alike, the one it stood under when nothing has moved since.
    const near = targets.filter(({ to }) => to < comment.line).sort((a, b) => a.to - b.to).at(-1)
    let target = targets.length === 1 ? targets[0]! : near && between(near.to, comment.line - 1) ? near : null
    if (!target && comment.about !== '') {
      if (was === undefined) return { refused: CHANGED }
      target = changedInto(scan(was), comment.about, comment.line - 1, seen, [...new Set(seen.leaves.map(targetOf))])
    }
    const entries = reads(written)
    if (entries.length === 0) return { refused: NO_PLACE }
    const alike = was === undefined ? 0 : commentsIn(scan(was)).filter((one) => one.about === comment.about && beginsWith(one.entries, entries)).length
    if (isThere(seen, target, entries, alike)) return null
    return putUnder(text, seen, target, written) ?? { refused: NO_PLACE }
  }
}

/** `text` without its comments, for a website. `%%…%%` is the business of the renderer. */
export function withoutCommentCallouts(text: string): string {
  if (!/\[!comment\]/i.test(text)) return text
  const seen = scan(text)
  const { lines, ends } = seen
  const ending = endingOf(ends)
  let out = ''
  let at = 0
  seen.comments.forEach((_, index) => {
    const { from, to, put } = cut(seen, index)
    for (; at < from; at += 1) out += lines[at]! + ends[at]!
    for (const line of put) out += line + ending
    at = Math.max(at, to)
  })
  for (; at < lines.length; at += 1) out += lines[at]! + ends[at]!
  return out
}
