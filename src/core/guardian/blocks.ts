/**
 * A note as the rules read it: its headings, list items and paragraphs, without
 * what is no statement of the person's own at this time. Code, comments, quotes and
 * tables are left out, struck-through text is taken out, and what stands under a
 * ticked box is marked as settled.
 */
import type { Note } from '../../types'
import { dropGaps, headingText, hideComments } from '../markdown/parse'

export interface Block {
  kind: 'heading' | 'item' | 'text'
  /** The line in the note it begins on, from 1. */
  line: number
  /** What each of its lines says; the first may stand behind a list mark and a checkbox. */
  lines: string[]
  /** All of it in one line. */
  text: string
  /** Of a heading, 1 to 6; else 0. */
  level: number
  box: 'open' | 'done' | null
  /** Ticked, struck through, or below an item that is. */
  settled: boolean
  /** The item it stands below. */
  parent: Block | null
  /** The heading it stands under; of a heading the one above it. */
  heading: Block | null
  /** The line right above its list, when that says what the list is about (`Server A:`). */
  label: Block | null
}

const FENCE = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?(`{3,}|~{3,})([^`]*)$/
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/
const UNDERLINE = /^ {0,3}(=+|-{2,})[ \t]*$/
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const ITEM = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/
const BOX = /^\[([^[\]])\](?:[ \t]+|$)/

/** The body without its `<!-- comments -->`; the line breaks stay. One that is never closed is text. */
function withoutHtmlComments(text: string): string {
  let out = ''
  let from = 0
  for (;;) {
    const start = text.indexOf('<!--', from)
    const end = start === -1 ? -1 : text.indexOf('-->', start + 4)
    if (end === -1) return out + text.slice(from)
    out += text.slice(from, start) + text.slice(start, end).replace(/[^\n]+/g, '')
    from = end + 3
  }
}

/** How far in the sign at `end` stands. */
function widthOf(line: string, end: number): number {
  let width = 0
  for (let at = 0; at < end; at += 1) width += line[at] === '\t' ? 4 - (width % 4) : 1
  return width
}

const STRUCK = /~~(?=\S)[^~\n]*~~/g

export function blocksOf(note: Note): Block[] {
  const { body, bodyOffset } = note.parsed
  let first = 1
  for (let at = 0; at < bodyOffset; at += 1) if (note.content[at] === '\n') first += 1

  const blocks: Block[] = []
  /** The items the next line may stand below, each with how far in it is. */
  let open: { block: Block; width: number }[] = []
  let heading: Block | null = null
  let label: Block | null = null
  /** The block a further line would be part of. */
  let current: Block | null = null
  let fence: string | null = null

  const add = (kind: Block['kind'], line: number, said: string, more: Partial<Block> = {}): Block => {
    const block: Block = {
      kind, line, lines: [said], text: '', level: 0, box: null, settled: false,
      parent: open.at(-1)?.block ?? null, heading, label: null, ...more,
    }
    blocks.push(block)
    return block
  }

  const lines = dropGaps(withoutHtmlComments(hideComments(body))).split('\n')
  for (const [nth, line] of lines.entries()) {
    if (fence !== null) {
      const mark = line.trim()
      if (mark.startsWith(fence) && mark.replaceAll(fence[0]!, '') === '') fence = null
      continue
    }
    let at = 0
    while (line[at] === ' ' || line[at] === '\t') at += 1
    // Most lines are plain text, and their first sign tells that at once.
    const sign = line[at]
    if (sign === undefined || line.trim() === '') {
      current = null
      continue
    }
    const isMarked = sign < '0' || (sign >= '0' && sign <= '9') || '=_`~>|'.includes(sign)
    const fenced = isMarked && (line.includes('```') || line.includes('~~~')) ? FENCE.exec(line) : null
    if (fenced) {
      fence = fenced[1]!
      current = null
      continue
    }
    // Quotes, and rows of a table.
    if (sign === '>' || sign === '|') {
      current = null
      label = null
      continue
    }
    const titled = sign === '#' ? HEADING.exec(line) : null
    const underlined = (sign === '=' || sign === '-') && current?.kind === 'text' && current.parent === null ? UNDERLINE.exec(line) : null
    if (titled || underlined) {
      const level = titled ? titled[1]!.length : underlined![1]!.startsWith('=') ? 1 : 2
      while (heading !== null && heading.level >= level) heading = heading.heading
      open = []
      if (titled) heading = add('heading', nth + first, headingText(titled[2] ?? ''), { heading, level })
      else heading = Object.assign(current!, { kind: 'heading', heading, level })
      current = null
      label = null
      continue
    }
    if ((sign === '*' || sign === '-' || sign === '_') && RULE.test(line)) {
      current = null
      label = null
      open = []
      continue
    }
    const width = widthOf(line, at)
    const item = isMarked ? ITEM.exec(line) : null
    // Far in, and below nothing: a block of code.
    if (width >= 4 && open.length === 0 && current === null) continue
    if (item) {
      while (open.length > 0 && open.at(-1)!.width >= width) open.pop()
      // The line above a list belongs to it, blank line or not.
      const above = blocks.at(-1)
      if (open.length === 0 && above?.kind === 'text') label = isLabel(above) ? above : null
      const parent = open.at(-1)?.block ?? null
      const said = item[2] ?? ''
      // `[-]` and the like are "cancelled" and "moved" in the themes that know them; `[/]` is half done.
      const box = BOX.exec(said)
      const state = box === null ? null : box[1] === ' ' || box[1] === '/' ? 'open' : 'done'
      current = add('item', nth + first, box === null ? said : said.slice(box[0].length), {
        box: state, settled: state === 'done' || (parent?.settled ?? false), parent, label: parent === null ? label : null,
      })
      open.push({ block: current, width })
      continue
    }
    if (current !== null) {
      current.lines.push(line.trim())
      continue
    }
    while (open.length > 0 && open.at(-1)!.width >= width) open.pop()
    if (open.length === 0) label = null
    current = add('text', nth + first, line.trim(), { settled: open.at(-1)?.block.settled ?? false })
  }

  return blocks.filter((block) => {
    const whole = block.lines.length === 1 ? block.lines[0]! : block.lines.join(' ')
    block.text = whole.includes('~~') ? whole.replace(STRUCK, ' ').replace(/ +/g, ' ').trim() : whole.trim()
    // An item that was struck through stays, as what stands below it is settled too.
    if (block.text === '' && whole.trim() !== '') block.settled = true
    if (block.parent?.settled) block.settled = true
    return block.text !== ''
  })
}

/** Whether a paragraph names what comes below it: `Server A:`, or `**Server A**` alone. */
function isLabel(block: Block): boolean {
  const said = block.lines.join(' ').trim()
  return /[:：][*_]*$/.test(said) || /^(\*\*|__)[^*_]+\1$/.test(said)
}

/** The text without the signs that only shape it: a link is what it shows, code what is in it. */
export function plain(text: string): string {
  return text
    .replace(/!?\[\[([^[\]\n|]*)(?:\|([^[\]\n]*))?\]\]/g, (_all, target: string, shown?: string) => shown || target)
    .replace(/!?\[([^[\]\n]*)\]\([^()\s]*\)/g, '$1')
    .replace(/\*\*|__|==|`+|(?<![\p{L}\p{N}])[*_](?=\S)|(?<=\S)[*_](?![\p{L}\p{N}])/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** `text` without the signs of `signs` at its end. By hand: `/[.]+$/` tries every full stop of a line of them. */
export function trimmedOf(text: string, signs: string): string {
  let end = text.length
  while (end > 0 && signs.includes(text[end - 1]!)) end -= 1
  return text.slice(0, end)
}

/** The words of a text, in small letters. */
export const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

const QUOTE_LIMIT = 300

/** A line as the panel shows it. */
export function quoteOf(text: string): string {
  const said = text.replace(/\s+/g, ' ').trim()
  if (said.length <= QUOTE_LIMIT) return said
  // Not between the halves of an emoji.
  return `${said.slice(0, QUOTE_LIMIT).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`
}
