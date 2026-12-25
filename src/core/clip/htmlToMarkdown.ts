/**
 * SpaceLink — a page of a website as the text of a note.
 *
 * The page is a stranger's. What it can bring into the vault is words, links to
 * websites and the shape of a text: headings, lists, quotes, code and simple
 * tables. Every word is written by `safeText.ts`, so a page that says `%%` or
 * `[[Private]]` gets a note that says the same. Nothing is asked of the website
 * either: pictures are links unless the person wants to see them.
 *
 * How it works: the elements are gone through once. Text and marks collect in a
 * line that is not written yet (`pieces`); where a block begins or ends, it is
 * written as a paragraph into the innermost of the open containers (a quote, an
 * item of a list, a cell). A container that ends puts its `> ` or its spaces
 * before the lines it got, and gives them to the one around it.
 */
import { readHtml } from './readHtml'
import type { HtmlElement, HtmlNode } from './readHtml'
import type { TaskSign } from '../markdown/taskStates'
import { taskStateOf } from '../markdown/taskStates'
import { beforeLink, escapeLineStart, escapeText, inLink, onOneLine, textWithLinks, wholeAddress, withoutUnseen } from './safeText'

export interface Clip {
  /** On one line, as it was: not yet a name for a file. */
  title: string
  markdown: string
  /** How many pictures the page has, shown or not. */
  pictures: number
  /** True when the page had more than was taken. */
  cut: boolean
  /** Of a paste, the words that formulas and diagrams showed: in the note is how they are written. */
  shown: string
}

export interface ClipOptions {
  title: string
  /** The address of the page, which its short links and pictures are read from. */
  url: string
  pictures: 'links' | 'shown'
  /**
   * A person chose it on the page they were reading, and it was copied by a
   * browser. So all that was seen is kept, also a menu, and formulas, boxes to
   * tick, callouts and the looks of a word processor become what they are in a
   * note. A page that is clipped gives only its text: it is a stranger's.
   */
  isPasted?: boolean
  /** Of a paste, what the addresses in the app itself begin with. Tags and footnotes of other pages are not ours. */
  app?: string
}

/** What is taken in. The clipper sends less; this is for a page that is pasted. */
export const MAX_HTML = 2_000_000
export const MAX_ELEMENTS = 20_000
/** The app draws lists and quotes to about this depth itself. It also bounds the calls inside each other below. */
export const MAX_DEPTH = 100
export const MAX_MARKDOWN = 100_000
export const MAX_TITLE = 300
/** A wider table is no table to read. */
const MAX_COLUMNS = 50

/** Left out with all that is in it: it is no text of the page, or it is not shown. */
const LEFT_OUT = new Set(
  (
    'script style noscript template iframe object embed form input button select svg canvas nav aside dialog ' +
    // The rest of the same kinds: what is typed in, and what a formula says a second time.
    'textarea title head audio video datalist annotation annotation-xml'
  ).split(' '),
)

/** The same for what is pasted, where the words that are left out would be missed. */
const LEFT_OUT_OF_PASTE = new Set([...LEFT_OUT].filter((tag) => !/^(?:form|input|button|nav|aside|dialog|annotation)$/.test(tag)))

/** What begins on a line of its own. Everything not named anywhere here is only text. */
const BLOCKS = new Set(
  (
    'html body address article caption center dd details div dl dt fieldset figcaption figure footer header hgroup ' +
    'legend li main menu p section summary table tbody td tfoot th thead tr search nav aside dialog form'
  ).split(' '),
)

const MARKS = new Map([
  ['b', '**'],
  ['strong', '**'],
  ['i', '*'],
  ['em', '*'],
  ['s', '~~'],
  ['strike', '~~'],
  ['del', '~~'],
  ['mark', '=='],
])

/** A link with one of these for its words stands beside a heading, for whoever wants the address of it. */
const ANCHOR_SIGN = /^\s*(?:[#¶§]|🔗\ufe0f?)\s*$/u

/** What cannot stand in a heading or in a cell of a table. */
const NOT_IN_A_LINE = new Set('table ul ol menu pre blockquote hr h1 h2 h3 h4 h5 h6 dl'.split(' '))

export function clipOf(html: string, options: ClipOptions): Clip {
  const { isPasted = false } = options
  const { root, cut } = readHtml(html.slice(0, MAX_HTML), isPasted ? LEFT_OUT_OF_PASTE : LEFT_OUT, { elements: MAX_ELEMENTS, depth: MAX_DEPTH }, isPasted)
  const h1 = findHeading(root)
  const title = tidyTitle(options.title) || tidyTitle(h1)
  // The note has the title over it already, so what is under the title in the page goes one lower.
  const lower = holdsWords(title, tidyTitle(h1))
  const writer = new Writer(options, lower, baseOf(html, options.url))
  for (const node of root.children) writer.write(node)
  const markdown = writer.end()
  return { title, markdown, pictures: writer.pictures, cut: cut || writer.full || html.length > MAX_HTML, shown: writer.shown }
}

/** What the short addresses of the page begin with: its own address, unless it names another one. */
function baseOf(html: string, url: string): string {
  const [, value = ''] = /<base\s[^>]{0,500}?\bhref\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/i.exec(html.slice(0, 100_000)) ?? []
  return wholeAddress(value.replace(/^["']|["']$/g, '').replace(/&amp;/g, '&').trim() || url, url) || url
}

/** The addresses in a `srcset`. A comma can be part of one, but not its end. */
const addressesIn = (srcset: string): string[] =>
  [...srcset.matchAll(/([^\s,]\S*)(?:\s[^,]*)?/g)].map(([, one]) => one!.replace(/,+$/, ''))

/** Whether `text` in an attribute of a page's own is the address of a picture, and not a number or a word for its script. */
const isAddress = (text: string): boolean => /^(?:https?:)?\/|\.(?:jpe?g|png|webp|gif|avif|svg)\b/i.test(text)

/** Whether `words` stand in `text`, and not only as a part of a word. */
function holdsWords(text: string, words: string): boolean {
  const at = words === '' ? -1 : text.toLowerCase().indexOf(words.toLowerCase())
  return at !== -1 && !/[\p{L}\p{N}]$/u.test(text.slice(0, at)) && !/^[\p{L}\p{N}]/u.test(text.slice(at + words.length))
}

/** A title on one line, and no longer than anybody reads. */
export function tidyTitle(title: string): string {
  return withoutHalf(onOneLine(title.slice(0, 4 * MAX_TITLE)).trim().slice(0, MAX_TITLE)).trimEnd()
}

/** `text` was cut, perhaps through the middle of an emoji. */
const withoutHalf = (text: string): string => text.replace(/[\ud800-\udbff]$/, '')

/** The words of the first `h1`. */
function findHeading(root: HtmlElement): string {
  const waiting: HtmlNode[] = [root]
  while (waiting.length > 0) {
    const node = waiting.pop() as HtmlNode
    if (typeof node === 'string') continue
    if (node.tag === 'h1') return textOf(node).trim()
    for (let i = node.children.length - 1; i >= 0; i -= 1) waiting.push(node.children[i] as HtmlNode)
  }
  return ''
}

/** The text of a node; with `lines` as it stands in a `pre`, where a `br` and a block end a line. */
function textOf(node: HtmlNode, lines = false): string {
  const out: string[] = []
  const collect = (one: HtmlNode): void => {
    if (typeof one === 'string') {
      out.push(one)
      return
    }
    if (one.tag === 'annotation') return
    if (one.tag === 'br') out.push('\n')
    const ownLine = lines && (one.tag === 'div' || one.tag === 'p' || one.tag === 'li' || one.tag === 'tr')
    if (ownLine && out.length > 0 && !out[out.length - 1]!.endsWith('\n')) out.push('\n')
    one.children.forEach(collect)
    if (ownLine && !out[out.length - 1]?.endsWith('\n')) out.push('\n')
  }
  collect(node)
  return out.join('')
}

/* ------------------------------------------------------------------ *
 * One line of text and marks
 * ------------------------------------------------------------------ */

interface Mark {
  /** `**`, `*`, `~~`, `==`, or the end of a link: `](address)`. */
  end: string
  start: string
}

type Piece =
  /** Escaped, on one line; the spaces at its ends count. */
  | { kind: 'text'; text: string }
  /** A picture, a formula or a tag, written as it is. */
  | { kind: 'whole'; text: string }
  /** What stands between backticks. */
  | { kind: 'code'; text: string }
  | { kind: 'break' }
  | { kind: 'open' | 'close'; mark: Mark }

/** A part of a finished line. `pair` is, for one end of a mark, where the other is. */
interface Part {
  text: string
  /** For code, of which `text` is only the sign it begins and ends with. */
  code?: string
  pair?: number
}

const isMark = ({ text, pair }: Part): boolean => pair !== undefined && /^[*~=]/.test(text)

/** What would go on with a tag, and what keeps a `$` from ending a formula, right behind them. */
const GOES_ON: Record<string, RegExp> = { '#': /^[-/]*[\p{L}\p{N}]/u, $: /^\d/ }

/** The line `pieces` make; in a heading and in a cell a line break is a space. */
function joinPieces(pieces: readonly Piece[], into: 'text' | 'line' | 'cell'): string {
  const out: Part[] = []
  let gap = ''
  const waiting: Mark[] = []
  const begun = new Map<Mark, number>()

  const add = (text: string, code?: string): void => {
    if (gap !== '' && out.length > 0) out.push({ text: gap })
    gap = ''
    for (const mark of waiting) {
      begun.set(mark, out.length)
      out.push({ text: mark.start, pair: -1 })
    }
    waiting.length = 0
    out.push({ text, ...(code !== undefined && { code }) })
  }

  for (const piece of pieces) {
    if (piece.kind === 'text') {
      const words = piece.text.trim()
      if (piece.text.startsWith(' ')) gap ||= ' '
      if (words === '') continue
      add(words)
      if (piece.text.endsWith(' ')) gap = ' '
    } else if (piece.kind === 'whole') {
      add(piece.text)
    } else if (piece.kind === 'code') {
      add('`', piece.text)
    } else if (piece.kind === 'break') {
      gap = into === 'text' ? '\\\n' : ' '
    } else if (piece.kind === 'open') {
      waiting.push(piece.mark)
    } else {
      const at = waiting.indexOf(piece.mark)
      if (at !== -1) {
        // Nothing in it, so neither end is written.
        waiting.splice(at, 1)
        continue
      }
      // Before the gap: `**bold **` is not bold.
      const start = begun.get(piece.mark) as number
      out[start]!.pair = out.length
      out.push({ text: piece.mark.end, pair: start })
    }
  }

  joinNeighbours(out)
  dropDeadMarks(out)

  let line = ''
  /** The sign that the tag or formula at the end of the line begins with. In a text both have a `\` before them. */
  let whole = ''
  let code: string[] = []
  const endCode = (): void => {
    if (code.length > 0) line += writeCode(code.join(''), into === 'cell')
    code = []
  }
  for (const part of out) {
    // Code beside code would be read as one with backticks in it, so it is written as one.
    if (part.code !== undefined) {
      code.push(part.code)
      whole = ''
    } else if (part.text !== '') {
      endCode()
      if (GOES_ON[whole]?.test(part.text)) line += ' '
      if (whole !== '#' || !/^[-/]+$/.test(part.text)) whole = /^[#$]/.exec(part.text)?.[0] ?? ''
      line = (part.text.startsWith('[') ? beforeLink(line) : line) + part.text
    }
  }
  endCode()
  return line.split('\n').map(escapeLineStart).join('\n')
}

/** `text` between backticks, one more of them than stand together in it. In a cell a `|` would end the cell, in code as well. */
function writeCode(text: string, inCell: boolean): string {
  const fence = '`'.repeat(longestRun(text, '`') + 1)
  const pad = /^`|`$/.test(text) ? ' ' : ''
  return fence + pad + (inCell ? text.replace(/\|/g, '\\|') : text) + pad + fence
}

/** `**a****b**` is not two bold words to Markdown, so they become one. */
function joinNeighbours(out: Part[]): void {
  let last = 0
  for (let i = 1; i < out.length; i += 1) {
    const [end, start] = [out[last]!, out[i]!]
    if (isMark(end) && isMark(start) && end.text === start.text && end.pair! < last && start.pair! > i) {
      out[end.pair!]!.pair = start.pair!
      out[start.pair!]!.pair = end.pair!
      out[last] = out[i] = { text: '' }
      while (last > 0 && out[last]!.text === '') last -= 1
    } else {
      last = i
    }
  }
}

const SPACE = /^\s?$/
const SIGN = /[\p{P}\p{S}]/u

/**
 * Take out the marks that Markdown would show as stars. Whether `**` begins or
 * ends something depends on the signs around it: in `**"so"**he` the second
 * does neither. Then the words stay and only their look is lost.
 */
function dropDeadMarks(out: Part[]): void {
  /** The next part that is still there, or -1. */
  const next = (index: number, step: 1 | -1): number => {
    let at = index + step
    while (out[at]?.text === '') at += step
    return out[at] ? at : -1
  }
  const isSame = (one: Part, other: Part): boolean => isMark(other) && one.text[0] === other.text[0]
  /** The sign beside a mark, over all marks made of the same sign. */
  const beside = (index: number, step: 1 | -1): string => {
    let at = next(index, step)
    while (at !== -1 && isSame(out[index]!, out[at]!)) at = next(at, step)
    const text = out[at]?.text ?? ' '
    return step === 1 ? String.fromCodePoint(text.codePointAt(0)!) : (/[\ud800-\udbff]?[^]$/.exec(text)?.[0] ?? ' ')
  }
  /** Whether a mark at `index` belongs to what stands on the side `step`. In another of its kind it must do only that. */
  const holdsOn = (index: number, step: 1 | -1, isInside: boolean): boolean => {
    const inner = beside(index, step)
    const outer = beside(index, step === 1 ? -1 : 1)
    const near = next(index, step === 1 ? -1 : 1)
    // `*a***b**`: the end of one and the start of another are one row of stars.
    if (near !== -1 && isSame(out[index]!, out[near]!) && out[near]!.pair! < near === (step === 1)) return false
    const holds = (to: string, from: string): boolean =>
      !SPACE.test(to) && (!SIGN.test(to) || SPACE.test(from) || SIGN.test(from))
    return holds(inner, outer) && !(isInside && holds(outer, inner))
  }

  // Taking one out changes what stands beside the next one, so more than once; in the end all go.
  for (let round = 0, dead = true; dead; round += 1) {
    dead = false
    const open: number[] = []
    for (let i = 0; i < out.length; i += 1) {
      const { pair } = out[i]!
      if (pair === undefined || !isMark(out[i]!)) continue
      if (pair < i) {
        open.pop()
        continue
      }
      const isInside = open.some((index) => isSame(out[i]!, out[index]!))
      if (round < 8 && holdsOn(i, 1, isInside) && holdsOn(pair, -1, isInside)) {
        open.push(i)
        continue
      }
      out[i] = { text: '' }
      out[pair] = { text: '' }
      dead = true
    }
  }
}

/* ------------------------------------------------------------------ *
 * The writer
 * ------------------------------------------------------------------ */

interface Block {
  text: string
  /** `-`, `+`, `.` or `)` for a list, the signs its items stand behind. */
  marker?: string
  /** The number a list starts with. */
  start?: number
}

interface Container {
  kind: 'page' | 'quote' | 'list' | 'item' | 'line' | 'cell'
  blocks: Block[]
  /** How much each line in it gets put before it. */
  width: number
}

class Writer {
  pictures = 0
  full = false
  shown = ''

  private readonly containers: Container[] = [{ kind: 'page', blocks: [], width: 0 }]
  private pieces: Piece[] = []
  private marks: Mark[] = []
  private link: Mark | null = null
  /** The address of the page, without a `#`. */
  private page: string | null = null
  /** How many more characters fit. */
  private room = MAX_MARKDOWN

  constructor(
    private readonly options: ClipOptions,
    private readonly lower: boolean,
    private readonly base: string,
  ) {}

  end(): string {
    this.flush()
    const { blocks } = this.containers[0]!
    let length = blocks.reduce((sum, { text }) => sum + text.length + 2, 0)
    // The counting on the way is close, not exact. What is over goes as a whole
    // block, since half a table or half a fence would take in what comes after.
    while (length > MAX_MARKDOWN + 2) {
      length -= (blocks.pop() as Block).text.length + 2
      this.full = true
    }
    return joinBlocks(blocks)
  }

  write(node: HtmlNode): void {
    if (this.room <= 0) this.full = true
    if (this.full) return
    if (typeof node === 'string') {
      this.text(node)
      return
    }
    const { tag } = node
    if (this.options.isPasted && this.asInTheApp(node)) return
    const mark = this.options.isPasted ? markOf(node) : MARKS.get(tag)
    if (mark) this.inMark({ start: mark, end: mark }, node)
    else if (tag === 'a') this.anchor(node)
    else if (tag === 'br') this.lineBreak()
    else if (tag === 'code') this.code(textOf(node))
    else if (tag === 'img') this.picture(node)
    else if (tag === 'picture') this.pictureOf(node)
    else if (/^h[1-6]$/.test(tag)) this.heading(node)
    else if (tag === 'hr') this.rule()
    else if (tag === 'pre') this.fence(node)
    else if (tag === 'blockquote') this.contain('quote', 2, node.children)
    else if (tag === 'ul' || tag === 'ol' || tag === 'menu') this.list(node)
    else if (tag === 'table') this.table(node)
    else if (BLOCKS.has(tag)) this.block(node.children)
    else this.all(node.children)
  }

  /** What a page has no element for, and a note a way to write. False when it is none of these. */
  private asInTheApp(node: HtmlElement): boolean {
    const { tag, attributes } = node
    const classes = attributes.get('class') ?? ''
    if (tag === 'input' || tag === 'annotation') return true
    // An article about mathematics can have the class as well.
    if (tag === 'math' || (hasClass(node, 'math', 'math-block', 'katex', 'katex-display') && isOneFormula(node))) {
      const own = attributes.get('data-tex')
      const math = tag === 'math' ? node : find(node, ({ tag: one }) => one === 'math')
      const tex = safeTex(own ?? (math ? texOf(math) : ''))
      if (this.shown.length < MAX_HTML) this.shown += ` ${textOf(node)}`
      if (tex === '') {
        // The rest of it says the same once more.
        this.all((math ?? node).children)
        return true
      }
      this.formula(tex, own === undefined ? math?.attributes.get('display') === 'block' : /math-(?:block|display)/.test(classes))
      return true
    }
    const picture = tag === 'figure' && hasClass(node, 'diagram') && !this.isInLine() ? find(node, ({ tag: one }) => one === 'img') : null
    // The app has the picture in the page itself; one with an address is that of a website.
    const diagram = picture && !/^\s*https?:/i.test(picture.attributes.get('src') ?? '') ? decoded(attributes.get('data-source')) : ''
    if (diagram !== '') {
      this.shown += ` ${textOf(node)} ${picture!.attributes.get('alt') ?? ''}`
      this.flush()
      this.fenced(diagram, 'mermaid')
      return true
    }
    // What somebody said about a note is not theirs to say in another one.
    const kind = /^[a-z][\w-]{0,29}$/i.exec(attributes.get('data-callout') ?? '')?.[0]
    if (kind && !/^comment$/i.test(kind) && hasClass(node, 'callout') && !this.isInLine()) {
      this.callout(kind, node)
      return true
    }
    return false
  }

  private formula(tex: string, isDisplay: boolean): void {
    if (isDisplay && !this.isInLine()) {
      this.flush()
      this.add({ text: `$$\n${tex}\n$$` })
    } else this.pieces.push({ kind: 'whole', text: `$${tex.replace(/\s+/g, ' ')}$` })
    this.spend(tex.length + 6)
  }

  private callout(kind: string, node: HtmlElement): void {
    this.flush()
    const head = node.children.find((one): one is HtmlElement => typeof one !== 'string' && hasClass(one, 'callout-title'))
    const words = head ? this.lineOf(head.children) : ''
    const fold = /^[+-]$/.exec(node.attributes.get('data-callout-fold') ?? '')?.[0] ?? ''
    // The name of its kind is what it has for a title when it is given none.
    const title = words.toLowerCase() === kind.toLowerCase() ? '' : words
    const body = this.contain('item', 2, node.children.filter((one) => one !== head)).blocks
    this.addDone({ text: before(`[!${kind}]${fold} ${title}`.trimEnd() + (body.length > 0 ? `\n${joinBlocks(body)}` : ''), '> ', '> ') })
    this.spend(kind.length + 8)
  }

  private all(nodes: readonly HtmlNode[]): void {
    for (const node of nodes) this.write(node)
  }

  private block(nodes: readonly HtmlNode[]): void {
    this.flush()
    this.all(nodes)
    this.flush()
  }

  /* ---- what stands in a line ---------------------------------------- */

  private spend(length: number): void {
    this.room -= length
  }

  private text(raw: string): void {
    let text = onOneLine(raw.length > this.room ? raw.slice(0, this.room) : raw)
    if (text === '') return
    // A link in a link is none, so in one an address is only words.
    const write = this.link ? escapeText : textWithLinks
    let safe = write(text)
    while (safe.length > this.room && text.length > 1) {
      this.full = true
      text = withoutHalf(text.slice(0, text.length >> 1))
      safe = write(text)
    }
    if (raw.length > this.room) this.full = true
    this.spend(safe.length)
    this.pieces.push({ kind: 'text', text: safe })
  }

  private lineBreak(): void {
    // Old pages end a paragraph with two of them.
    let last = this.pieces.length - 1
    while (last >= 0) {
      const piece = this.pieces[last]!
      if (piece.kind !== 'text' || piece.text.trim() !== '') break
      last -= 1
    }
    if (this.pieces[last]?.kind === 'break') this.flush()
    else this.pieces.push({ kind: 'break' })
    this.spend(2)
  }

  private inMark(mark: Mark, node: HtmlElement): void {
    if (this.marks.some(({ start }) => start === mark.start)) {
      this.all(node.children)
      return
    }
    this.marks.push(mark)
    this.pieces.push({ kind: 'open', mark })
    this.spend(mark.start.length + mark.end.length)
    this.all(node.children)
    this.pieces.push({ kind: 'close', mark })
    this.marks.pop()
  }

  /** Whether `address` is only another place on the page itself. */
  private isOnPage(address: string): boolean {
    this.page ??= wholeAddress(this.options.url).replace(/#.*/, '')
    return this.page !== '' && address.startsWith(`${this.page}#`)
  }

  private anchor(node: HtmlElement): void {
    const href = node.attributes.get('href')
    const address = href === undefined || this.link ? '' : wholeAddress(href.trim(), this.base)
    const isOnPage = this.isOnPage(address)
    if ((isOnPage || (this.options.isPasted && address.includes('#'))) && ANCHOR_SIGN.test(textOf(node))) return
    // A link in the app has only `#` and a name for an address, to which the browser adds where the app is.
    const { isPasted, app } = this.options
    const place = isPasted && (href?.startsWith('#') || (app && href?.startsWith(app))) ? /#[^#]*$/.exec(href.trim())?.[0] : undefined
    if (place?.startsWith('#fnref-') && hasClass(node, 'footnote-backref')) return
    if (place?.startsWith('#fn-') && /^fnref-/.test(node.attributes.get('id') ?? '')) {
      // Only words: its name could be one that the note has already. Without brackets `2020` and a 1 are 20201.
      const number = textOf(node)
      if (number !== '') this.text(`[${number}]`)
      return
    }
    const isOwnTag = place === '#' && hasClass(node, 'tag')
    if (isOwnTag && isTag(node)) {
      const text = textOf(node)
      this.spend(text.length)
      this.pieces.push({ kind: 'whole', text })
      return
    }
    const isOwnLink = isPasted && hasClass(node, 'internal-link') && /#\s*$/.test(href ?? '')
    if (address === '' || isOwnTag || isOwnLink || (isOnPage && this.innermost().kind === 'line')) {
      this.all(node.children)
      return
    }
    this.link = { start: '[', end: `](${inLink(address)})` }
    this.inMark(this.link, node)
    this.link = null
  }

  private code(raw: string): void {
    const text = onOneLine(raw.slice(0, Math.max(this.room, 0))).replace(/^ (?=.)| $/g, '')
    if (text.trim() === '') {
      if (raw !== '') this.pieces.push({ kind: 'text', text: ' ' })
      return
    }
    this.spend(text.length + 2 * longestRun(text, '`') + 4)
    this.pieces.push({ kind: 'code', text })
  }

  private pictureOf(node: HtmlElement): void {
    const isSource = (one: HtmlNode): one is HtmlElement => typeof one !== 'string' && one.tag === 'source'
    const more = node.children.filter(isSource).flatMap(({ attributes }) =>
      ['srcset', 'data-srcset', 'data-lazy-srcset'].flatMap((name) => addressesIn(attributes.get(name) ?? '')),
    )
    for (const one of node.children) {
      if (typeof one !== 'string' && one.tag === 'img') this.picture(one, more)
      else this.write(one)
    }
  }

  /** `more` are the addresses that a `picture` gives beside those of its `img`. */
  private picture({ attributes }: HtmlElement, more: readonly string[] = []): void {
    // A dot of one pixel is there to count readers.
    if (/^[01](?:px)?$/.test(attributes.get('width') ?? '') || /^[01](?:px)?$/.test(attributes.get('height') ?? '')) return
    const given = (...names: string[]): string[] => names.map((name) => attributes.get(name)?.trim() ?? '')
    // Many pages put the real address aside until the picture comes into view, and a grey one in its place.
    const aside = [
      ...given('data-src', 'data-lazy-src', 'data-original'),
      ...given('data-srcset', 'data-lazy-srcset').flatMap(addressesIn),
    ].filter(isAddress)
    let address = ''
    for (const one of [...aside, ...given('src'), ...given('srcset').flatMap(addressesIn), ...more]) {
      if (one !== '') address = wholeAddress(one, this.base)
      if (address !== '' && !address.startsWith('mailto:')) break
      address = ''
    }
    if (address === '') return
    this.pictures += 1
    const words = tidyTitle(attributes.get('alt') || attributes.get('title') || '') || 'Picture'
    const text =
      this.options.pictures === 'shown'
        ? `![${escapeText(words)}](${inLink(address)})`
        : this.link
          ? escapeText(words)
          : `[${escapeText(words)}](${inLink(address)})`
    this.spend(text.length)
    this.pieces.push({ kind: 'whole', text })
  }

  /* ---- blocks -------------------------------------------------------- */

  /** Write the line that is waiting. Marks that are still open end with it, and begin again in the next. */
  private flush(): void {
    const open = this.marks
    const pieces = this.pieces
    this.pieces = open.map((mark) => ({ kind: 'open', mark }))
    if (!pieces.some(({ kind }) => kind !== 'open' && kind !== 'break')) return
    for (let i = open.length - 1; i >= 0; i -= 1) pieces.push({ kind: 'close', mark: open[i]! })
    const { kind } = this.innermost()
    const line = joinPieces(pieces, kind === 'line' || kind === 'cell' ? kind : 'text')
    if (line !== '') this.add({ text: line })
  }

  private innermost(): Container {
    return this.containers[this.containers.length - 1]!
  }

  /** In a heading or a cell, which are one line whatever is in them. */
  private isInLine(): boolean {
    const { kind } = this.innermost()
    return kind === 'line' || kind === 'cell'
  }

  private add(block: Block): void {
    let { text } = block
    let lines = 1
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines += 1
    this.spend(2 + lines * this.containers.reduce((sum, { width }) => sum + width, 0))
    const into = this.innermost()
    // Text that stands in a list but in no item belongs to the one before it.
    if (into.kind === 'list') {
      const last = into.blocks[into.blocks.length - 1]
      if (last) {
        last.text = joinBlocks([last, block])
        return
      }
    }
    if (this.isInLine()) text = text.replace(/\n/g, ' ')
    into.blocks.push({ ...block, text })
  }

  private contain(kind: Container['kind'], width: number, nodes: readonly HtmlNode[]): Container {
    this.flush()
    const container: Container = { kind, blocks: [], width }
    this.containers.push(container)
    this.all(nodes)
    this.flush()
    this.containers.pop()
    if (kind === 'quote' && container.blocks.length > 0) {
      this.addDone({ text: before(joinBlocks(container.blocks), '> ', '> ') })
    }
    return container
  }

  /** A container that ended: its lines were paid for when they came. */
  private addDone(block: Block): void {
    const { room } = this
    this.add(block)
    this.room = room
  }

  /** The text of `nodes` on one line. */
  private lineOf(nodes: readonly HtmlNode[], kind: 'line' | 'cell' = 'line'): string {
    return this.contain(kind, 0, nodes)
      .blocks.map(({ text }) => text)
      .join(' ')
  }

  private heading(node: HtmlElement): void {
    if (this.isInLine() || holds(node, NOT_IN_A_LINE)) {
      this.block(node.children)
      return
    }
    const text = this.lineOf(node.children)
    const level = Math.min(6, Number(node.tag[1]) + (this.lower ? 1 : 0))
    if (text !== '') this.addDone({ text: `${'#'.repeat(level)} ${text}` })
    this.spend(level + 1)
  }

  private rule(): void {
    this.flush()
    // Not `---`, which would begin properties at the top of a note, and make a heading of a line above it.
    if (!this.isInLine()) this.add({ text: '***' })
  }

  private fence(node: HtmlElement): void {
    if (this.isInLine()) {
      this.code(textOf(node))
      return
    }
    this.flush()
    const text = withoutUnseen(textOf(codeIn(node), true).replace(/\r\n?|[\u0085\u2028\u2029\v\f]/g, '\n'))
      .replace(/\u00a0/g, ' ')
      .replace(/^(?:[ \t]*\n)+|\s+$/g, '')
    if (text === '') return
    this.fenced(text, languageOf(node))
  }

  private fenced(text: string, language: string): void {
    const width = this.containers.reduce((sum, one) => sum + one.width, 0)
    const lines: string[] = []
    // The fence is written twice and is as long as the longest row of backticks in the text.
    let left = this.room - 12
    for (const line of text.split('\n')) {
      left -= line.length + 1 + width + 2 * longestRun(line, '`')
      if (left < 0) {
        this.full = true
        break
      }
      lines.push(line)
    }
    if (lines.length === 0) return
    const inner = lines.join('\n')
    this.spend(inner.length)
    const fence = '`'.repeat(Math.max(3, longestRun(inner, '`') + 1))
    this.add({ text: `${fence}${language}\n${inner}\n${fence}` })
  }

  private list(node: HtmlElement): void {
    if (this.isInLine()) {
      this.block(node.children)
      return
    }
    this.flush()
    const ordered = node.tag === 'ol'
    const given = /^\s*(\d{1,8})\s*$/.exec(node.attributes.get('start') ?? '')
    const start = given ? Number(given[1]) : 1
    const list: Container = { kind: 'list', blocks: [], width: 0 }
    this.containers.push(list)
    let number = start
    for (const child of node.children) {
      if (typeof child === 'string' || child.tag !== 'li') {
        this.write(child)
        continue
      }
      this.flush()
      const width = ordered ? `${number}. `.length : 2
      const { blocks } = this.contain('item', width, child.children)
      const sign = this.options.isPasted ? taskSignOf(child) : null
      if (sign !== null) {
        const [first] = blocks
        if (first && !first.marker && isWords(first.text)) first.text = `[${sign}] ${first.text}`
        else blocks.unshift({ text: `[${sign}]` })
        this.spend(4)
      }
      // An empty item is only a `-`, which under a line of text would make a heading of it.
      if (blocks.length === 0) continue
      list.blocks.push({ text: joinBlocks(blocks, true) })
      number += 1
    }
    this.flush()
    this.containers.pop()
    if (list.blocks.length === 0) return

    // Two lists one after the other would be read as one, unless their signs differ.
    const siblings = this.innermost().blocks
    const last = siblings[siblings.length - 1]?.marker
    const marker = ordered ? (last === '.' ? ')' : '.') : last === '-' ? '+' : '-'
    const items = list.blocks.map(({ text }, index) => {
      const sign = ordered ? `${start + index}${marker} ` : `${marker} `
      return before(text, sign, ' '.repeat(sign.length))
    })
    this.addDone({ text: items.join('\n'), marker, ...(ordered && { start }) })
  }

  private table(node: HtmlElement): void {
    const found = this.isInLine() ? null : readTable(node)
    if (!found) {
      this.block(node.children)
      return
    }
    const { rows, caption, columns, hasSpans, hasHead } = found
    if (caption) this.block(caption.children)
    this.flush()
    if (hasSpans) {
      // Markdown has no wide cells, and a table with cells in the wrong place says something else.
      for (const row of rows) {
        const cells = row.map((cell) => this.lineOf(cell.children)).filter((text) => text !== '')
        if (cells.length > 0) this.addDone({ text: cells.join(' \\| ') })
      }
      return
    }
    const width = this.containers.reduce((sum, one) => sum + one.width, 0)
    const lineOf = (cells: readonly string[]): string =>
      `| ${Array.from({ length: columns }, (_, index) => cells[index] ?? '').join(' | ')} |`
    const lines: string[] = []
    for (const row of rows) {
      if (this.full || this.room <= 0) break
      lines.push(lineOf(row.map((cell) => this.lineOf(cell.children, 'cell'))))
      this.spend(3 * columns + 2 + width)
    }
    // Markdown knows no table without a head.
    const head = hasHead ? (lines.shift() ?? lineOf([])) : lineOf([])
    this.addDone({ text: [head, `|${' --- |'.repeat(columns)}`, ...lines].join('\n') })
  }
}

/** Blocks one under the other, with the empty line that Markdown needs between them. */
function joinBlocks(blocks: readonly Block[], inItem = false): string {
  let text = ''
  let last: Block | undefined
  for (const block of blocks) {
    // A list right under the words of an item keeps the list around it close.
    // Markdown only sees it there if it begins with 1.
    const isClose = inItem && last && !last.marker && block.marker && (block.start ?? 1) === 1 && isWords(last.text)
    text += (last ? (isClose ? '\n' : '\n\n') : '') + block.text
    last = block
  }
  return text
}

const isWords = (text: string): boolean => !/^[#`|>*]|\n/.test(text)

/** `text` with `first` before its first line and `next` before the others; an empty line gets no spaces at its end. */
function before(text: string, first: string, next: string): string {
  return text
    .split('\n')
    .map((line, index) => (index === 0 ? first : next) + line)
    .map((line) => (/^[ >]*$/.test(line) ? line.trimEnd() : line))
    .join('\n')
}

function longestRun(text: string, sign: string): number {
  let longest = 0
  let run = 0
  for (const one of text) {
    run = one === sign ? run + 1 : 0
    if (run > longest) longest = run
  }
  return longest
}

/** The code in a `pre`, without the name of its language and the buttons that some pages put behind it. */
function codeIn(pre: HtmlElement): HtmlElement {
  const inside = pre.children.filter((child) => typeof child !== 'string' || child.trim() !== '')
  const [first, ...rest] = inside
  // Longer than a label it may be code as well.
  const isAlone = rest.every((child) => typeof child !== 'string' && child.tag === 'div' && textOf(child).trim().length < 30)
  return typeof first === 'object' && first.tag === 'code' && isAlone ? first : pre
}

/** What a page says its code is written in: `language-ts` on the `code` or the `pre`. */
function languageOf(pre: HtmlElement): string {
  const code = pre.children.find((node): node is HtmlElement => typeof node !== 'string' && node.tag === 'code')
  const classes = `${code?.attributes.get('class') ?? ''} ${pre.attributes.get('class') ?? ''}`.slice(0, 500)
  const name = /(?:^|\s)lang(?:uage)?-([a-z][a-z0-9+#-]{0,29})(?=\s|$)/i.exec(classes)?.[1]?.toLowerCase() ?? ''
  // The app draws a table of the vault for a block with this name.
  return name === 'base' ? '' : name
}

function decoded(text = ''): string {
  try {
    return withoutUnseen(decodeURIComponent(text)).trimEnd()
  } catch {
    return ''
  }
}

/** The mark for `node` as it was seen: a word processor writes bold as a style, and wraps all of a text in a `b` that is none. */
function markOf({ tag, attributes }: HtmlElement): string | undefined {
  const style = attributes.get('style') ?? ''
  const value = (name: string): string => new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;!]*)`, 'i').exec(style)?.[1]!.trim().toLowerCase() ?? ''
  const weight = value('font-weight')
  const slant = value('font-style')
  const mark = MARKS.get(tag)
  if (mark === '**') return /^(?:normal|lighter|[1-5]\d\d)$/.test(weight) ? undefined : mark
  if (mark === '*') return slant === 'normal' ? undefined : mark
  if (mark || (tag !== 'span' && tag !== 'font')) return mark
  if (/^(?:bold|bolder|[6-9]\d\d|1000)$/.test(weight)) return /^(?:italic|oblique)/.test(slant) ? '***' : '**'
  return /^(?:italic|oblique)/.test(slant) ? '*' : undefined
}

/** Whether `node` has one of these classes. */
const hasClass = ({ attributes }: HtmlElement, ...names: string[]): boolean => attributes.get('class')?.split(/\s+/).some((one) => names.includes(one)) ?? false

/** Whether `node` is a tag as the app draws one, with a name that is a tag again where it is typed. */
function isTag(node: HtmlElement): boolean {
  const name = node.attributes.get('data-tag') ?? ''
  return textOf(node) === `#${name}` && /^[\p{L}\p{N}_\-/]*[\p{L}\p{N}]$/u.test(name) && !/^\d+$/.test(name)
}

/** Whether there is nothing in `node` but one formula, as KaTeX draws it or as the app shows one that was not drawn. */
function isOneFormula(node: HtmlElement): boolean {
  const parts = node.children.filter((one) => typeof one !== 'string' || one.trim() !== '')
  const isEach = (is: (one: HtmlElement) => boolean): boolean => parts.every((one) => typeof one !== 'string' && is(one))
  // Once for who listens and once for who sees.
  if (hasClass(node, 'katex')) return parts.length <= 2 && isEach((one) => hasClass(one, 'katex-mathml', 'katex-html'))
  return (
    parts.length === 1 &&
    isEach((one) => one.tag === 'math' || hasClass(one, 'katex-error', 'math-pending', 'math-error') || (hasClass(one, 'katex', 'katex-display') && isOneFormula(one)))
  )
}

/** The first element in `node` that `is` it, not looked for in what `isWall` says. */
function find(node: HtmlElement, is: (one: HtmlElement) => boolean, isWall?: (one: HtmlElement) => boolean): HtmlElement | null {
  for (const child of node.children) {
    if (typeof child === 'string' || isWall?.(child)) continue
    const found = is(child) ? child : find(child, is, isWall)
    if (found) return found
  }
  return null
}

/** The sign between the brackets for an item with a box to tick, or null. */
function taskSignOf(item: HtmlElement): TaskSign | null {
  const said = item.attributes.get('aria-checked')
  if (item.attributes.get('role') === 'checkbox' && said !== undefined) return said === 'true' ? 'x' : ' '
  const box = find(item, ({ tag, attributes }) => tag === 'input' && attributes.get('type')?.toLowerCase() === 'checkbox', ({ tag }) => tag === 'ul' || tag === 'ol')
  if (!box) return null
  return taskStateOf(box.attributes.get('data-task') ?? '')?.sign ?? (box.attributes.has('checked') ? 'x' : ' ')
}

/** `tex` as it can stand between two `$`, or '' when it would end there, or begin something else of the app. */
function safeTex(tex: string): string {
  const text = withoutUnseen(tex).replace(/\n\s*\n/g, '\n').replace(/\[(?=\[)/g, '[ ').trim()
  return /(?<!\\)(?:\\\\)*\$|%%|`|(?<!\\)(?:\\\\)*\\$/.test(text) ? '' : text
}

/** Names that TeX knows. */
const FUNCTIONS = /^(?:sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|arcsin|arccos|arctan|exp|log|ln|lim|max|min|sup|inf|det|dim|gcd|ker|arg)$/

/** What letters look like can be what they mean: ℝ is not R. */
const LOOKS: Record<string, string> = {
  'double-struck': 'mathbb',
  bold: 'mathbf',
  'bold-italic': 'boldsymbol',
  italic: 'mathit',
  script: 'mathcal',
  fraktur: 'mathfrak',
  'sans-serif': 'mathsf',
  monospace: 'mathtt',
}
/** The same for a sign. */
const LOOKS_OF_SIGNS: Record<string, string> = { bold: 'boldsymbol', 'bold-italic': 'boldsymbol' }
/** The same for words in a formula. */
const LOOKS_OF_WORDS: Record<string, string> = { bold: 'textbf', italic: 'textit', 'sans-serif': 'textsf', monospace: 'texttt' }

/** Whether `node` is for one letter or sign, but holds elements: KaTeX has one around all of a `\boldsymbol`, and around what has something over it. */
const isAroundMore = ({ tag, children }: HtmlElement): boolean => /^m[ion]$/.test(tag) && children.some((one) => typeof one !== 'string')

/** A formula as MathML in TeX, or '' when there is something in it that is not known here. Browsers leave out the TeX when they copy one. */
function texOf(math: HtmlElement): string {
  const given = find(math, ({ tag, attributes }) => tag === 'annotation' && /tex/i.test(attributes.get('encoding') ?? ''))
  if (given) return given.children.filter((one) => typeof one === 'string').join('')
  let isKnown = true
  const words = (text: string): string => text.replace(/[\u2061-\u2064]/g, '').replace(/[\\^~\u0338]/g, () => ((isKnown = false), '')).replace(/[{}$&#%_]/g, '\\$&')
  const all = (nodes: readonly HtmlNode[]): string => nodes.map(read).join('')
  const group = (node: HtmlNode | undefined): string => {
    const text = node === undefined ? '' : read(node)
    return [...text].length === 1 ? text : `{${text}}`
  }
  const read = (node: HtmlNode): string => {
    if (typeof node === 'string') return node.trim() === '' ? '' : ((isKnown = false), '')
    const { tag, attributes } = node
    // KaTeX has a sign that nobody sees behind the name of a function, also where only a base and an index may stand.
    const children = node.children.filter((one) => (typeof one === 'string' ? one.trim() !== '' : one.tag !== 'mo' || textOf(one).trim() !== '\u2061'))
    const [base, one, other] = children
    const hasMore = isAroundMore(node)
    const look = attributes.get('mathvariant')?.trim().toLowerCase() ?? 'normal'
    if (look !== 'normal') {
      if (hasMore) isKnown = false
      const names = tag === 'mi' || tag === 'mn' ? LOOKS : tag === 'mo' ? LOOKS_OF_SIGNS : tag === 'mtext' ? LOOKS_OF_WORDS : {}
      if (!Object.hasOwn(names, look)) isKnown = false
      return `\\${names[look]}{${words(tag === 'mtext' ? textOf(node) : textOf(node).trim())}}`
    }
    if (hasMore) return all(children)
    if (tag === 'mi' && attributes.has('mathvariant') && /^\s*[a-z]\s*$/i.test(textOf(node))) return `\\mathrm{${textOf(node).trim()}}`
    if (tag === 'mi' || tag === 'mo' || tag === 'mn') {
      const text = textOf(node).trim()
      // A line through a sign.
      if (/^.\u0338$/su.test(text)) return `\\not ${words(text.slice(0, -1))}`
      if (FUNCTIONS.test(text)) return `\\${text} `
      return tag === 'mi' && /^[a-z]{2,}$/i.test(text) ? `\\operatorname{${text}}` : words(text)
    }
    if (tag === 'mtext' || tag === 'ms') return textOf(node).trim() === '' ? ' ' : `\\text{${words(textOf(node))}}`
    if (tag === 'annotation' || tag === 'mspace') return ''
    if (tag === 'math' || tag === 'semantics' || tag === 'mrow' || tag === 'mstyle') return all(children)
    if (tag === 'msqrt') return `\\sqrt{${all(children)}}`
    const isAround = tag === 'munder' || tag === 'mover' || tag === 'munderover'
    const isAccent = attributes.get('accent') === 'true' || attributes.get('accentunder') === 'true'
    if (isAround && !isAccent && typeof base === 'object' && isAroundMore(base)) {
      const under = tag === 'mover' ? read(base) : `\\underset{${read(one ?? '')}}{${read(base)}}`
      return tag === 'munder' ? under : `\\overset{${read((tag === 'mover' ? one : other) ?? '')}}{${under}}`
    }
    // Over a letter it is an arrow or a hat, which TeX has names for.
    if (isAround && (isAccent || !(typeof base === 'object' && (base.tag === 'mo' || FUNCTIONS.test(textOf(base).trim()))))) isKnown = false
    if (tag === 'msup' || tag === 'mover') return `${group(base)}^${group(one)}`
    if (tag === 'msub' || tag === 'munder') return `${isAround ? read(base!) : group(base)}_${group(one)}`
    if (tag === 'msubsup' || tag === 'munderover') return `${isAround ? read(base!) : group(base)}_${group(one)}^${group(other)}`
    if (tag === 'mfrac' && !attributes.has('linethickness')) return `\\frac{${read(base ?? '')}}{${read(one ?? '')}}`
    if (tag === 'mroot') return `\\sqrt[${read(one ?? '')}]{${read(base ?? '')}}`
    isKnown = false
    return ''
  }
  const tex = read(math)
  return isKnown ? tex : ''
}

/** Whether one of `tags` is somewhere in `node`. */
function holds(node: HtmlElement, tags: ReadonlySet<string>): boolean {
  return node.children.some((child) => typeof child !== 'string' && (tags.has(child.tag) || holds(child, tags)))
}

interface TableRead {
  rows: HtmlElement[][]
  caption: HtmlElement | null
  columns: number
  hasSpans: boolean
  hasHead: boolean
}

/**
 * The rows of a table that Markdown can show, or null for one that only places
 * things on the page: with a list or another table in a cell, or a single row
 * or column. The text of such a one is read cell after cell.
 */
function readTable(table: HtmlElement): TableRead | null {
  const rows: HtmlElement[][] = []
  let caption: HtmlElement | null = null
  let hasHead = false
  let hasSpans = false

  const read = (nodes: readonly HtmlNode[], section: string): boolean =>
    nodes.every((node) => {
      if (typeof node === 'string') return node.trim() === ''
      if (node.tag === 'caption' && section === 'table') {
        caption = node
        return !holds(node, NOT_IN_A_LINE)
      }
      if (node.tag === 'colgroup' || node.tag === 'col') return true
      if (section === 'table' && /^t(?:head|body|foot)$/.test(node.tag)) return read(node.children, node.tag)
      if (node.tag !== 'tr') return false
      const cells: HtmlElement[] = []
      for (const cell of node.children) {
        if (typeof cell === 'string' && cell.trim() === '') continue
        if (typeof cell === 'string' || (cell.tag !== 'td' && cell.tag !== 'th')) return false
        if (cells.length === MAX_COLUMNS || holds(cell, NOT_IN_A_LINE)) return false
        if (isWide(cell, 'colspan') || isWide(cell, 'rowspan')) hasSpans = true
        cells.push(cell)
      }
      if (cells.length === 0) return true
      if (rows.length === 0) hasHead = section === 'thead' || cells.every(({ tag }) => tag === 'th')
      rows.push(cells)
      return true
    })

  if (!read(table.children, 'table')) return null
  const columns = Math.max(0, ...rows.map((cells) => cells.length))
  if (columns < 2 || (rows.length < 2 && !hasHead)) return null
  return { rows, caption, columns, hasSpans, hasHead }
}

const isWide = (cell: HtmlElement, name: string): boolean => Number(cell.attributes.get(name) ?? 1) !== 1
