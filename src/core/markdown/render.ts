/**
 * SpaceLink — markdown → sanitized HTML.
 *
 * Everything here is implemented as markdown-it rules (block / inline / core)
 * plus renderer rules. That matters: a naive "render then regex the HTML"
 * approach corrupts code fences, code spans and attribute values. Because the
 * SpaceLink extensions live inside the tokenizer, `[[link]]`, `#tag` and `$x$`
 * inside a fence or a backtick span are left completely untouched — the
 * tokenizer never offers those characters to our rules in the first place.
 *
 * The one exception is `%%comments%%`: they run over blocks of every kind, so
 * no rule can hold one. `withoutComments` takes them out before the tokenizer
 * starts, by the same function the index uses, which knows code from text.
 *
 * The final HTML always goes through DOMPurify. Sanitization is not optional:
 * notes can contain raw HTML (`html: true`), and a vault may well be shared.
 *
 * The markdown-it instance is built once at module scope. Nothing that depends
 * on a `RenderContext` is cached — the context travels through markdown-it's
 * `env`, so `renderMarkdown` stays safe to call at animation frame rate.
 *
 * ## Task checkbox ownership (binding — the reading view writes files from it)
 *
 * Every task checkbox is emitted as
 * `<input class="task-checkbox" type="checkbox" data-src="PATH" data-line="N" … disabled>`.
 *
 * - `data-src` names the note the task text actually lives in and `data-line`
 *   is a 0-based line index into **that** note's source, frontmatter included.
 * - Inside a `![[Note]]` transclusion both refer to the *embedded* note, never
 *   to the note being displayed — `![[Note#Heading]]` and `![[Note#^block]]`
 *   included, where `data-line` still counts from the top of the embedded file
 *   rather than from the top of the extracted slice.
 * - So the UI has a single rule: rewrite line `data-line` of the note named by
 *   `data-src`. `data-src` is omitted only when the context names no note
 *   (`currentPath === ''`), which is why that rule is written
 *   `checkbox.dataset.src ?? <displayed path>`.
 *
 * Heading ids follow the same "must agree with the other module" discipline:
 * they are `slugifyHeading(text)` de-duplicated per note exactly the way
 * `extractHeadings` in ./parse numbers repeats (`log`, `log-2`, `log-3`), so
 * `document.getElementById(headingElementId(heading.slug))` finds the heading
 * the parser meant. (The id is prefixed: see `headingElementId`.)
 */
import MarkdownIt from 'markdown-it'
import type {
  Env,
  MarkdownIt as MarkdownItInstance,
  StateBlock,
  StateCore,
  StateInline,
  Token,
} from 'markdown-it'
import DOMPurify from 'dompurify'
import type { Config as PurifyConfig } from 'dompurify'

import type { NoteFrontmatter, NotePath } from '../../types'
import { mediaKindOf } from '../mediaKinds'
import { withoutPiles } from './openTags'
import { partReady } from './ready'
import { TASK_SIGN, clickedSign, taskStateOf } from './taskStates'
import {
  backtickRuns,
  blockElementId,
  dropGaps,
  findComments,
  GAP,
  headingElementId,
  headingText,
  hideComments,
  isInternalUrl,
  parseFrontmatter,
  slugifyHeading,
  splitBlockId,
} from './parse'

export interface RenderContext {
  currentPath: NotePath
  /** Resolve `[[target]]` to a vault path, or null when the note does not exist. */
  resolveLink(target: string, fromPath: NotePath): NotePath | null
  /** Resolve an embedded image/attachment to a URL usable in `<img src>`. */
  resolveAsset?(target: string, fromPath: NotePath): string | null
  /**
   * Resolve a target to a file of the vault that is not a note. With it, a PDF, a
   * sound, a film, a base and a canvas get a place in the page (see
   * `renderLiveEmbed`); without it, nothing would ever be drawn there.
   */
  resolveFile?(target: string, fromPath: NotePath): NotePath | null
  /** Raw markdown of an embedded note for `![[Note]]` transclusion. */
  getEmbedContent?(path: NotePath): string | null
  /** Recursion guard used internally by embeds. */
  depth?: number
  /**
   * Show only this part of the note: `#Heading`, or `#^id` for a block. One that
   * is not there shows the whole note. The properties belong to no part.
   */
  part?: string
  /**
   * The note that `source` was cut out of. Its footnotes and `[name]: address`
   * lines then count for the piece as well, wherever in the note they stand.
   */
  whole?: string
  /**
   * False leaves out what a website would be asked for: pictures, sounds and
   * films, whose words stand in their place. For a note nobody opened.
   */
  web?: boolean
  /**
   * Whether to print the frontmatter as a table above the note.
   *
   * On by default, which is what it has always done. The preview turns it off:
   * the page header above it shows the same properties and lets them be
   * *edited*, and printing them again underneath is the same list twice.
   */
  showProperties?: boolean
  /** `source` leaves formulas as they were typed, in `<span class="math">`, for one who draws them another way. */
  math?: 'source'
  /** Code as HTML with its words in colours, or null. For one who waits for the languages first; everybody else gets them by themselves. */
  colour?(info: string, code: string): string | null
  /** A single line break is one on the page too, and not a space. */
  breaks?: boolean
}

/** `![[Note]]` transclusions never nest deeper than this. */
const MAX_EMBED_DEPTH = 3
/**
 * And all of them in one drawing are at most so many, with so many letters. Notes
 * that show each other grow with every level: 20 of them made 25,000 pieces.
 */
const MAX_EMBEDS = 300
const MAX_EMBED_LETTERS = 1_000_000
/** To find a part of a note all of it is read, which takes about a tenth of the time that drawing it does. */
const READ_FOR_ONE_DRAWN = 10

/* ------------------------------------------------------------------ *
 * Small utilities
 * ------------------------------------------------------------------ */

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Escape text for use in both element content and double-quoted attributes. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] as string)
}

function countLines(text: string): number {
  let n = 0
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 0x0a) n += 1
  return n
}

function basenameOf(path: string): string {
  const file = path.slice(path.lastIndexOf('/') + 1)
  return file.toLowerCase().endsWith('.md') ? file.slice(0, -3) : file
}

/** `#note`, `note/sub` … → an id-safe token. */
function idSafe(text: string): string {
  return text.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'
}

/* ------------------------------------------------------------------ *
 * Render environment
 *
 * markdown-it hands `env` to every rule and every renderer rule, which makes it
 * the natural place to hang per-call state. Nothing context dependent is ever
 * stored on the shared parser instance.
 * ------------------------------------------------------------------ */

interface SfEnv {
  ctx: RenderContext
  /** Lines of the original source consumed by frontmatter (task `data-line` offset). */
  lineOffset: number
  /** True when `ctx` can actually resolve links (false for `renderInline`). */
  resolves: boolean
  /** `[^label]` → definition markdown, filled by the block rule, and by `^[inline ones]` as they are met. */
  footnoteDefs: Map<string, string>
  /** True while re-parsing a footnote definition, so refs inside it stay literal. */
  inFootnoteDef: boolean
  /** Where each definition stands, for `readBlocks`. */
  footnotes: FootnoteText[]
}

interface RenderEnv extends Env {
  sf: SfEnv
}

const NEUTRAL_CTX: RenderContext = {
  currentPath: '',
  resolveLink: () => null,
}

function makeEnv(ctx: RenderContext, lineOffset: number, resolves: boolean): RenderEnv {
  return {
    sf: {
      ctx,
      lineOffset,
      resolves,
      footnoteDefs: new Map<string, string>(),
      inFootnoteDef: false,
      footnotes: [],
    },
  }
}

function sfOf(env: unknown): SfEnv {
  const holder = env as { sf?: SfEnv } | undefined | null
  if (holder && holder.sf) return holder.sf
  // Defensive: a rule invoked without our env still renders, just inertly.
  return makeEnv(NEUTRAL_CTX, 0, false).sf
}

/* The vault callbacks come from other modules; never let them break a render. */

function safeResolveLink(ctx: RenderContext, target: string): NotePath | null {
  try {
    return ctx.resolveLink(target, ctx.currentPath)
  } catch {
    return null
  }
}

function safeResolveAsset(ctx: RenderContext, target: string): string | null {
  try {
    return ctx.resolveAsset ? ctx.resolveAsset(target, ctx.currentPath) : null
  } catch {
    return null
  }
}

function safeResolveFile(ctx: RenderContext, target: string): NotePath | null {
  try {
    return ctx.resolveFile ? ctx.resolveFile(target, ctx.currentPath) : null
  } catch {
    return null
  }
}

/** Whether a link leads somewhere: to a note, or to another file. */
function leadsSomewhere(ctx: RenderContext, target: string): boolean {
  return safeResolveLink(ctx, target) !== null || safeResolveFile(ctx, target) !== null
}

function safeEmbedContent(ctx: RenderContext, path: NotePath): string | null {
  try {
    return ctx.getEmbedContent ? ctx.getEmbedContent(path) : null
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ *
 * Wiki link / embed target parsing
 * ------------------------------------------------------------------ */

interface WikiTarget {
  target: string
  heading: string
  blockId: string
  /** The `|…` part: a display alias for links, a size for image embeds. */
  alias: string
}

function parseWikiTarget(source: string): WikiTarget {
  const inner = dropGaps(source)
  const bar = inner.indexOf('|')
  // `[[Note\|words]]`, as it has to be in a table, is the same beside one.
  const linkPart = (bar === -1 ? inner : inner.slice(0, bar).replace(/\\$/, '')).trim()
  const alias = bar === -1 ? '' : inner.slice(bar + 1).trim()

  let target = linkPart
  let heading = ''
  let blockId = ''
  const hash = linkPart.indexOf('#')
  if (hash !== -1) {
    target = linkPart.slice(0, hash).trim()
    const fragment = linkPart.slice(hash + 1).trim()
    if (fragment.startsWith('^')) blockId = fragment.slice(1)
    else heading = fragment
  }
  return { target, heading, blockId, alias }
}

/** alias → "Target > Heading" → Target. */
function wikiDisplay(t: WikiTarget): string {
  if (t.alias) return t.alias
  // `[[#Heading]]` is a same-note link: there is no target to prefix with.
  if (t.heading) return t.target ? `${t.target} > ${t.heading}` : t.heading
  if (t.blockId) return t.target || `^${t.blockId}`
  return t.target
}

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico', 'avif'])

function extensionOf(target: string): string {
  const dot = target.lastIndexOf('.')
  const slash = target.lastIndexOf('/')
  return dot > slash + 1 ? target.slice(dot + 1).toLowerCase() : ''
}

/* ------------------------------------------------------------------ *
 * %%Comments%%
 * ------------------------------------------------------------------ */

/**
 * `body` with its comments taken out and every line still on its own line, as
 * the `data-line` of a task needs. What stands in for a comment is one `GAP`,
 * which `finish` removes, or nothing at the end of a line.
 */
export function withoutComments(body: string): string {
  const hidden = hideComments(body)
  if (hidden === body) return body
  const before = body.split('\n')
  return hidden
    .split('\n')
    .map((line, index) => {
      const was = before[index] as string
      if (line === was) return line
      const short = line.replace(/\uFDD0+/g, GAP)
      // Two spaces before a comment that ended the line are not a hard break.
      return line.trimEnd().length < was.trimEnd().length ? short.trimEnd() : short
    })
    .join('\n')
}

/**
 * The second lock on the same door. `hideComments` tells code from text without
 * parsing the note, so it can take text for code: two stray backticks in two
 * cells of a table, say. A `%%…%%` that the tokenizer reaches is text for sure.
 */
function commentRule(state: StateInline): boolean {
  const { src, pos } = state
  if (src.charCodeAt(pos) !== 0x25 /* % */ || src.charCodeAt(pos + 1) !== 0x25) return false
  const close = src.indexOf('%%', pos + 2)
  if (close === -1 || close + 2 > state.posMax) return false
  state.pos = close + 2
  return true
}

/* ------------------------------------------------------------------ *
 * Inline rule: [[wiki links]] and ![[embeds]]
 * ------------------------------------------------------------------ */

const WIKI_END = /\]\]|\[\[|\n/g

function wikiLinkRule(state: StateInline, silent: boolean): boolean {
  const src = state.src
  const start = state.pos
  let pos = start
  let embed = false
  if (src.charCodeAt(pos) === 0x21 /* ! */) {
    embed = true
    pos += 1
  }
  if (src.charCodeAt(pos) !== 0x5b /* [ */ || src.charCodeAt(pos + 1) !== 0x5b) return false

  // Wiki links never span lines and never nest. The search ends at either, or
  // each `[[` of a long row of them would read all that follows, in vain.
  WIKI_END.lastIndex = pos + 2
  const close = WIKI_END.exec(src)?.index ?? -1
  if (close === -1 || src[close] !== ']' || close + 2 > state.posMax) return false

  const inner = src.slice(pos + 2, close)
  if (inner.length === 0) return false

  if (!silent) {
    const token = state.push(embed ? 'sf_embed' : 'sf_wikilink', '', 0)
    token.content = inner
    token.markup = src.slice(start, close + 2)
  }
  state.pos = close + 2
  return true
}

function renderWikiLink(tokens: Token[], idx: number, _options: unknown, env: unknown): string {
  const sf = sfOf(env)
  const t = parseWikiTarget(tokens[idx]!.content)
  // An empty target means "this note" (`[[#Heading]]`), which always resolves.
  const href = t.target || sf.ctx.currentPath
  const resolved = t.target ? leadsSomewhere(sf.ctx, t.target) : true
  const unresolved = sf.resolves && !resolved

  const cls = unresolved ? 'internal-link is-unresolved' : 'internal-link'
  const heading = t.heading ? ` data-heading="${escapeHtml(t.heading)}"` : ''
  const block = t.blockId ? ` data-block="${escapeHtml(t.blockId)}"` : ''
  return (
    `<a class="${cls}" data-href="${escapeHtml(href)}"${heading}${block} href="#">` +
    `${escapeHtml(wikiDisplay(t))}</a>`
  )
}

/* ------------------------------------------------------------------ *
 * Embeds
 * ------------------------------------------------------------------ */

/**
 * Chain of note paths currently being rendered. `renderBody` pushes/pops it, so
 * `A → B → A` is detected even when the depth budget has not run out. A module
 * level stack is safe because rendering is synchronous and strictly nested.
 */
const embedStack: NotePath[] = []

/** The same for parts, `path#part`: a note may show another part of itself, only not the one it is in. */
const partStack: string[] = []
/** What is left for embeds in the drawing that is being made. */
const embedsLeft = { count: 0, letters: 0 }

/* ------------------------------------------------------------------ *
 * What is the renderer's own
 * ------------------------------------------------------------------ */

/**
 * A note may hold HTML, and HTML may be written like that of an embedded note or
 * of a task, to have a click write in another file. So what a click goes by is
 * kept here, and the page has only its number, with a word in it that nobody who
 * writes a note can know. What HTML of a note says of itself is not listened to.
 */
const SECRET = `own${[...globalThis.crypto.getRandomValues(new Uint32Array(4))].map((part) => part.toString(36)).join('')}`
const OWN = 'data-own'
/** The last three are never in what is drawn here: with them HTML would pass for what the app puts in a note (`markdown.css`). */
const OWN_CLASSES = ['embed', 'live-embed', 'task-checkbox', 'live-embed-body', 'context-menu', 'modal-backdrop']
const OWN_NAMES = ['data-src', 'data-line', 'data-kind', 'data-path', 'data-subpath', 'data-from']
let own: Readonly<Record<string, string>>[] = []

/** These attributes, for an element that is the renderer's own. */
function ownAttributes(attributes: Readonly<Record<string, string>>): string {
  own.push(attributes)
  const written = Object.entries(attributes).map(([name, value]) => `${name}="${escapeHtml(value)}"`)
  return `${written.join(' ')} ${OWN}="${SECRET}-${own.length - 1}"`
}

/** Code in colours, which is clean already: with 6,000 words in colours, cleaning it again takes longer than all the rest. */
let inColour: string[] = []
const COLOURED = new RegExp(`(<code class="[^"<>]*">)${SECRET}:(\\d+);(?=</code>)`, 'g')
const LEFT_OVER = new RegExp(`${SECRET}(?:-\\d+|:\\d+;)`, 'g')

function renderEmbed(tokens: Token[], idx: number, _options: unknown, env: unknown): string {
  const token = tokens[idx]!
  const html = embedHtml(token, sfOf(env))
  const alone = (token.meta as { alone?: boolean } | null)?.alone === true
  return alone && !html.startsWith('<div') ? `<p>${html}</p>` : html
}

function embedHtml(token: Token, sf: SfEnv): string {
  const raw = token.markup || `![[${token.content}]]`
  const t = parseWikiTarget(token.content)
  if (IMAGE_EXTENSIONS.has(extensionOf(t.target))) return renderImageEmbed(t, raw, sf)
  // A note called `Report.pdf.md` comes first, as it does for a click on the link.
  const file = t.target && safeResolveLink(sf.ctx, t.target) === null ? safeResolveFile(sf.ctx, t.target) : null
  if (file !== null) return renderLiveEmbed(t, file, sf)
  return renderNoteEmbed(t, raw, sf)
}

/** The kinds of file that are drawn in a note; of another there is a link. */
function liveKindOf(path: NotePath): string | null {
  const extension = extensionOf(path)
  if (extension === 'base' || extension === 'canvas') return extension
  const kind = mediaKindOf(path)
  return kind === 'pdf' || kind === 'audio' || kind === 'video' ? kind : null
}

/** `300` or `300x200`, after the `|` of an embed. */
const EMBED_SIZE = /^(\d+)(?:x(\d+))?$/

/**
 * A file that has to be read first, or a view of its own, cannot be drawn by a
 * function that answers at once with text. So this gives the place for it, and
 * `LiveEmbeds` draws there. What stands in the place meanwhile, and in HTML
 * that leaves the app, is a link with the name of the file.
 */
function renderLiveEmbed(t: WikiTarget, path: NotePath, sf: SfEnv): string {
  const sized = EMBED_SIZE.test(t.alias)
  const name = t.alias && !sized ? t.alias : basenameOf(path)
  const heading = t.heading ? ` data-heading="${escapeHtml(t.heading)}"` : ''
  const link = `<a class="internal-link" data-href="${escapeHtml(path)}"${heading} href="#">${escapeHtml(name)}</a>`
  const kind = liveKindOf(path)
  if (kind === null) return link
  return (
    `<div ${ownAttributes({ class: 'live-embed', 'data-kind': kind, 'data-path': path, ...(t.heading && { 'data-subpath': t.heading }), 'data-from': sf.ctx.currentPath })}` +
    (sized ? ` data-size="${escapeHtml(t.alias)}"` : '') +
    `>${link}</div>`
  )
}

function missingEmbed(raw: string): string {
  return `<span class="embed-missing">${escapeHtml(raw)}</span>`
}

function renderImageEmbed(t: WikiTarget, raw: string, sf: SfEnv): string {
  const url = safeResolveAsset(sf.ctx, t.target)
  if (!url) return missingEmbed(raw)

  // For image embeds the `|…` slot carries a size: `300` or `300x200`.
  const size = EMBED_SIZE.exec(t.alias)
  let dims = ''
  if (size) {
    dims = ` width="${size[1]}"`
    if (size[2]) dims += ` height="${size[2]}"`
  }
  const alt = t.alias && !size ? t.alias : t.target
  return `<img class="embed-image" src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${dims}>`
}

function renderNoteEmbed(t: WikiTarget, raw: string, sf: SfEnv): string {
  const path = t.target ? safeResolveLink(sf.ctx, t.target) : sf.ctx.currentPath
  if (!path) return missingEmbed(raw)

  const depth = sf.ctx.depth ?? 0
  const label = t.target || basenameOf(path)

  const part = t.heading ? `${path}#${t.heading}` : t.blockId ? `${path}#^${t.blockId}` : null
  const onlyTitle = (why: string): string => {
    const title = t.alias || (t.heading ? `${label} > ${t.heading}` : label)
    return (
      `<div ${ownAttributes({ class: 'embed embed-cycle' })} data-href="${escapeHtml(label)}">` +
      `<div class="embed-title">${escapeHtml(title)}</div>` +
      `<div class="embed-body">Not shown here: ${why}.</div>` +
      `</div>`
    )
  }
  const isEnough = embedsLeft.count <= 0 || embedsLeft.letters <= 0
  // Those of which only the title is shown count too: there can be as many of them in each of the others.
  embedsLeft.count -= 1
  if (depth >= MAX_EMBED_DEPTH || (part === null ? embedStack.includes(path) : partStack.includes(part))) {
    return onlyTitle('it holds itself, or too many notes are inside one another')
  }
  if (isEnough) return onlyTitle('there are too many notes in this one')

  const content = safeEmbedContent(sf.ctx, path)
  if (content === null || content === undefined) return missingEmbed(raw)

  const parsed = parseFrontmatter(content)
  const fmTitle = typeof parsed.frontmatter.title === 'string' ? parsed.frontmatter.title : ''
  const title =
    t.alias ||
    (t.heading
      ? `${fmTitle || label} > ${t.heading}`
      : t.blockId
        ? `${fmTitle || label} > ^${t.blockId}`
        : fmTitle || basenameOf(path))

  // Before the slice is cut: a part from inside a comment has no `%%` of its own.
  const body = withoutComments(parsed.body)

  // `data-line` inside the embed has to index the embedded note's own source,
  // so the offset is that note's frontmatter plus wherever the slice starts.
  const slice: BodySlice = t.heading
    ? extractHeadingSection(body, t.heading)
    : t.blockId
      ? extractBlock(body, t.blockId)
      : { text: body, line: 0 }
  const lineOffset = countLines(content.slice(0, parsed.bodyOffset)) + slice.line
  embedsLeft.letters -= slice.text.length + content.length / READ_FOR_ONE_DRAWN

  const parent = sf.ctx
  const childCtx: RenderContext = {
    currentPath: path,
    depth: depth + 1,
    resolveLink: (target, fromPath) => parent.resolveLink(target, fromPath),
    resolveAsset: (target, fromPath) =>
      parent.resolveAsset ? parent.resolveAsset(target, fromPath) : null,
    ...(parent.resolveFile && { resolveFile: (target, fromPath) => parent.resolveFile?.(target, fromPath) ?? null }),
    getEmbedContent: (p) => (parent.getEmbedContent ? parent.getEmbedContent(p) : null),
    ...(parent.math && { math: parent.math }),
    ...(parent.colour && { colour: parent.colour }),
    ...(parent.breaks && { breaks: true }),
  }
  if (part !== null) partStack.push(part)
  let inner: string
  try {
    inner = renderBody(slice.text, childCtx, lineOffset, slice.text === body ? undefined : body)
  } finally {
    if (part !== null) partStack.pop()
  }

  return (
    `<div ${ownAttributes({ class: 'embed' })} data-href="${escapeHtml(label)}">` +
    `<div class="embed-title">${escapeHtml(title)}</div>` +
    `<div class="embed-body">${inner}</div>` +
    `</div>`
  )
}

const FENCE_LINE = /^\s{0,3}(?:```|~~~)/

/** A slice of an embedded note: its text plus the 0-based body line it starts on. */
interface BodySlice {
  text: string
  line: number
}

/**
 * Slice out the section owned by `heading`: the heading line itself plus
 * everything up to the next heading of the same or higher level. Fenced code is
 * skipped so a `# comment` inside a shell block does not end the section.
 */
function extractHeadingSection(body: string, heading: string): BodySlice {
  const wanted = slugifyHeading(heading)
  const wantedText = heading.trim().toLowerCase()
  const lines = body.split('\n')

  let inFence = false
  let startIdx = -1
  let level = 0
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string
    if (FENCE_LINE.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^ {0,3}(#{1,6})\s+(.*?)\s*$/.exec(line)
    if (!m) continue
    const text = headingText(m[2] as string).trim()
    if (slugifyHeading(text) === wanted || text.toLowerCase() === wantedText) {
      startIdx = i
      level = (m[1] as string).length
      break
    }
  }
  if (startIdx === -1) return { text: '', line: 0 }

  inFence = false
  let endIdx = lines.length
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i] as string
    if (FENCE_LINE.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^ {0,3}(#{1,6})\s+/.exec(line)
    if (m && (m[1] as string).length <= level) {
      endIdx = i
      break
    }
  }
  return { text: lines.slice(startIdx, endIdx).join('\n'), line: startIdx }
}

/** A line that is a block of its own: a heading, a fence or a thematic break. */
const OWN_BLOCK = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|```|~~~|(?:[-*_][ \t]*){3,}$)/
const LIST_ITEM_START = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+/

/**
 * `![[Note#^id]]` — the block (paragraph / list item) tagged with `^id`: the
 * lines above the marker back to the start of *that* block, not back to the
 * previous blank line. A heading, a fence or a rule is never part of it, and a
 * list item begins it — `- item\nmore ^id` is one item, the second line its
 * continuation, and the item is what gets embedded.
 */
function extractBlock(body: string, blockId: string): BodySlice {
  const lines = body.split('\n')
  const marker = new RegExp(`\\s\\^${blockId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`)
  for (let i = 0; i < lines.length; i += 1) {
    if ((lines[i] as string).trim() === `^${blockId}`) {
      const above = blockAbove(lines, i)
      if (above) return above
    }
    if (!marker.test(lines[i] as string)) continue
    let from = i
    const own = lines[i] as string
    if (!OWN_BLOCK.test(own) && !LIST_ITEM_START.test(own)) {
      while (from > 0) {
        const above = lines[from - 1] as string
        if (above.trim() === '' || OWN_BLOCK.test(above)) break
        from -= 1
        if (LIST_ITEM_START.test(above)) break
      }
    }
    const block = lines.slice(from, i + 1)
    block[block.length - 1] = (block[block.length - 1] as string).replace(marker, '')
    return { text: block.join('\n'), line: from }
  }
  return { text: '', line: 0 }
}

/** The block that a line with only `^id` on it names: the one above, a whole list, table, quote or fence. */
function blockAbove(lines: string[], marker: number): BodySlice | null {
  const isBlank = (index: number): boolean => (lines[index] as string).trim() === ''
  let end = marker - 1
  while (end >= 0 && isBlank(end)) end -= 1
  if (end < 0) return null

  let from = end
  if (FENCE_LINE.test(lines[end] as string)) {
    do from -= 1
    while (from > 0 && !FENCE_LINE.test(lines[from] as string))
    from = Math.max(from, 0)
  } else {
    while (from > 0 && !OWN_BLOCK.test(lines[from] as string)) {
      let above = from - 1
      while (above > 0 && isBlank(above)) above -= 1
      const text = lines[above] as string
      if (OWN_BLOCK.test(text) || isBlank(above)) break
      // Over a blank line only from one item of a list to what is above it in the same list.
      const inList = LIST_ITEM_START.test(lines[from] as string) || /^[ \t]/.test(lines[from] as string)
      if (above < from - 1 && !(inList && (LIST_ITEM_START.test(text) || /^[ \t]/.test(text)))) break
      from = above
    }
  }
  return { text: lines.slice(from, end + 1).join('\n'), line: from }
}

/* ------------------------------------------------------------------ *
 * Inline rule: #tags
 * ------------------------------------------------------------------ */

/**
 * A `#` only opens a tag when it is not glued to the end of a word. Rejecting
 * these characters is what keeps `https://x.dev/page#frag` and `issue#12` from
 * turning into tags, while still allowing `**#tag**` and `(#tag)`.
 */
const TAG_BLOCKED_PREFIX = /[\p{L}\p{N}/\\.\-&=?%#]/u
const TAG_NAME = /^[\p{L}\p{N}_\-/]+/u

function tagRule(state: StateInline, silent: boolean): boolean {
  const src = state.src
  const pos = state.pos
  if (src.charCodeAt(pos) !== 0x23 /* # */) return false
  if (pos > 0 && TAG_BLOCKED_PREFIX.test(src[pos - 1] as string)) return false

  const m = TAG_NAME.exec(src.slice(pos + 1, state.posMax))
  if (!m) return false

  // Trailing separators belong to the surrounding prose, not the tag.
  const name = (m[0] as string).replace(/[-/_]+$/, '')
  if (!name) return false
  // `#1` is a number, not a tag.
  if (/^\d+$/.test(name)) return false

  if (!silent) {
    const token = state.push('sf_tag', '', 0)
    token.content = name
  }
  state.pos = pos + 1 + name.length
  return true
}

function renderTag(tokens: Token[], idx: number): string {
  const name = tokens[idx]!.content
  return `<a class="tag" data-tag="${escapeHtml(name)}" href="#">#${escapeHtml(name)}</a>`
}

/* ------------------------------------------------------------------ *
 * ==Highlights==
 * ------------------------------------------------------------------ */

const EQUALS = 0x3d

/** Like `~~`, but only for exactly two signs, so `a === b` and `====` stay what they are. */
function highlightRule(state: StateInline, silent: boolean): boolean {
  if (silent || state.src.charCodeAt(state.pos) !== EQUALS) return false
  const run = state.scanDelims(state.pos, true)
  const token = state.push('text', '', 0)
  token.content = '='.repeat(run.length)
  if (run.length === 2) {
    state.delimiters.push({
      marker: EQUALS,
      length: 0, // not 2: the "rule of three" is for `*` alone
      token: state.tokens.length - 1,
      end: -1,
      open: run.can_open,
      close: run.can_close,
    })
  }
  state.pos += run.length
  return true
}

/** Turn the pairs that `balance_pairs` found into `<mark>`. */
function highlightPairsRule(state: StateInline): void {
  for (const delimiters of [state.delimiters, ...state.tokens_meta.map((meta) => meta?.delimiters ?? [])]) {
    for (const opener of delimiters) {
      if (opener.marker !== EQUALS || opener.end === -1) continue
      const closer = delimiters[opener.end]
      if (!closer) continue
      for (const [index, nesting] of [
        [opener.token, 1],
        [closer.token, -1],
      ] as const) {
        const token = state.tokens[index] as Token
        token.type = nesting === 1 ? 'mark_open' : 'mark_close'
        token.tag = 'mark'
        token.nesting = nesting
        token.markup = '=='
        token.content = ''
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * Math ($inline$ / $$block$$)
 * ------------------------------------------------------------------ */

/**
 * KaTeX, and the fonts and stylesheet that come with it, is the largest single
 * thing this app could ship — a third of the bundle — and most vaults contain
 * no mathematics at all. So it is not shipped up front: the first `$…$` that
 * anything actually renders fetches it, and until it lands the expression is
 * shown as the TeX its author typed, which is at least readable. `onPartReady`
 * is how the preview learns to render again.
 */
type KatexRender = (tex: string, options: Record<string, unknown>) => string

let katexRender: KatexRender | null = null
let katexLoading: Promise<void> | null = null

/** True once math renders as mathematics rather than as its source. */
export function isMathReady(): boolean {
  return katexRender !== null
}

/**
 * Fetch KaTeX. Safe to call repeatedly — the work happens once — and awaited
 * by callers that would rather wait than show the TeX briefly.
 */
export function loadMath(): Promise<void> {
  if (katexRender) return Promise.resolve()
  katexLoading ??= (async () => {
    const [katex] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')])
    // KaTeX ships as CommonJS, and whether the named export or the default one
    // carries `renderToString` depends on the bundler's interop. Both are read.
    const shapes = katex as unknown as { renderToString?: KatexRender; default?: { renderToString?: KatexRender } }
    const render = shapes.renderToString ?? shapes.default?.renderToString
    if (!render) throw new Error('KaTeX loaded without a renderer')
    katexRender = render
    partReady()
  })().catch(() => {
    // A failed fetch must not poison every later attempt — a reader who comes
    // back online should get their equations.
    katexLoading = null
  })
  return katexLoading
}

function katexHtml(tex: string, displayMode: boolean, raw: string): string {
  if (!katexRender) {
    void loadMath()
    return `<span class="math-pending">${escapeHtml(raw)}</span>`
  }
  try {
    // `throwOnError: false` already renders malformed TeX in red; the try/catch
    // covers the cases KaTeX still escalates (e.g. unrecoverable internals).
    return katexRender(tex, {
      throwOnError: false,
      displayMode,
      output: 'html',
      strict: 'ignore',
    })
  } catch {
    return `<span class="math-error">${escapeHtml(raw)}</span>`
  }
}

/**
 * A `$` is only a delimiter when it hugs its content. Mirrors the classic
 * markdown-it-katex heuristic, which is what makes `$5 and $10` plain text.
 */
function delimKinds(src: string, pos: number, max: number): { canOpen: boolean; canClose: boolean } {
  const prev = pos > 0 ? src.charCodeAt(pos - 1) : -1
  const next = pos + 1 <= max ? src.charCodeAt(pos + 1) : -1
  let canOpen = true
  let canClose = true
  // A closer may not follow whitespace, and may not be followed by a digit —
  // that second clause is what rules out currency amounts.
  if (prev === 0x20 || prev === 0x09 || (next >= 0x30 && next <= 0x39)) canClose = false
  if (next === 0x20 || next === 0x09 || next === -1) canOpen = false
  return { canOpen, canClose }
}

function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const src = state.src
  const start = state.pos
  if (src.charCodeAt(start) !== 0x24 /* $ */) return false

  const display = src.charCodeAt(start + 1) === 0x24
  const markerLen = display ? 2 : 1
  if (!display && !delimKinds(src, start, state.posMax).canOpen) return false
  if (display && start + 2 >= state.posMax) return false

  let pos = start + markerLen
  let found = -1
  while (pos < state.posMax) {
    const code = src.charCodeAt(pos)
    if (code === 0x5c /* \ */) {
      pos += 2
      continue
    }
    if (code === 0x24) {
      if (display) {
        if (src.charCodeAt(pos + 1) === 0x24) {
          found = pos
          break
        }
        pos += 1
        continue
      }
      if (delimKinds(src, pos, state.posMax).canClose) {
        found = pos
        break
      }
      pos += 1
      continue
    }
    pos += 1
  }
  if (found === -1 || found + markerLen > state.posMax) return false

  const content = src.slice(start + markerLen, found)
  if (content.trim().length === 0) return false

  if (!silent) {
    const token = state.push('sf_math_inline', '', 0)
    token.content = content
    token.markup = src.slice(start, found + markerLen)
    token.meta = { display }
  }
  state.pos = found + markerLen
  return true
}

function mathBlockRule(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false
  const begin = state.bMarks[startLine]! + state.tShift[startLine]!
  const max = state.eMarks[startLine]!
  if (begin + 2 > max) return false
  if (state.src.charCodeAt(begin) !== 0x24 || state.src.charCodeAt(begin + 1) !== 0x24) return false

  const firstLine = state.src.slice(begin + 2, max)
  const trimmedFirst = firstLine.trimEnd()

  let content: string
  let lastLine = startLine

  if (trimmedFirst.endsWith('$$') && trimmedFirst.length >= 2) {
    // Single line: `$$ x = y $$`
    content = trimmedFirst.slice(0, -2)
  } else {
    const parts: string[] = []
    if (firstLine.trim()) parts.push(firstLine)
    let next = startLine
    let closed = false
    for (;;) {
      next += 1
      if (next >= endLine) break
      const b = state.bMarks[next]! + state.tShift[next]!
      const e = state.eMarks[next]!
      const line = state.src.slice(b, e)
      const trimmed = line.trimEnd()
      if (trimmed.endsWith('$$')) {
        const tail = trimmed.slice(0, -2)
        if (tail.trim()) parts.push(tail)
        closed = true
        lastLine = next
        break
      }
      parts.push(line)
    }
    if (!closed) return false
    content = parts.join('\n')
  }

  if (silent) return true

  state.line = lastLine + 1
  const token = state.push('sf_math_block', 'div', 0)
  token.block = true
  token.content = content
  token.markup = '$$'
  token.map = [startLine, state.line]
  return true
}

/** `data-display` stands on a formula that has a line of its own. */
const mathSource = (tex: string, display: boolean): string =>
  `<span class="math"${display ? ' data-display=""' : ''}>${escapeHtml(tex)}</span>`

/** How it is written, for who copies the page: from the drawing nobody can tell. */
const texAttribute = (tex: string): string => ` data-tex="${escapeHtml(dropGaps(tex).trim())}"`

function renderMathInline(tokens: Token[], idx: number, _options: unknown, env: unknown): string {
  const token = tokens[idx]!
  const display = Boolean((token.meta as { display?: boolean } | null)?.display)
  if (sfOf(env).ctx.math === 'source') return mathSource(dropGaps(token.content), display)
  const html = katexHtml(dropGaps(token.content), display, token.markup)
  return `<span class="math ${display ? 'math-display' : 'math-inline'}"${texAttribute(token.content)}>${html}</span>`
}

function renderMathBlock(tokens: Token[], idx: number, _options: unknown, env: unknown): string {
  const token = tokens[idx]!
  const tex = dropGaps(token.content)
  const html =
    sfOf(env).ctx.math === 'source' ? mathSource(tex, true) : katexHtml(tex, true, `$$${token.content}$$`)
  return `<div class="math-block"${idAttribute(token)}${sfOf(env).ctx.math === 'source' ? '' : texAttribute(tex)}>${html}</div>\n`
}

/* ------------------------------------------------------------------ *
 * Fenced / indented code
 * ------------------------------------------------------------------ */

/** For the blocks that are drawn here and not by markdown-it: the id a `^block-id` gave them. */
function idAttribute(token: Token): string {
  const id = token.attrGet('id')
  return id === null ? '' : ` id="${escapeHtml(String(id))}"`
}

/** A part of the app that is fetched when a note first needs it: null until then. */
function fetched<T>(fetch: () => Promise<T>): () => T | null {
  let part: T | null = null
  let isOnItsWay = false
  return () => {
    if (part === null && !isOnItsWay) {
      isOnItsWay = true
      fetch()
        .then((it) => {
          part = it
          partReady()
        })
        // The next drawing asks again.
        .catch(() => (isOnItsWay = false))
    }
    return part
  }
}
const colours = fetched(() => import('../code/colour'))
const diagrams = fetched(() => import('../diagram'))

/** A longer base in a note is shown as its text. */
const MAX_BASE_BLOCK = 100 * 1024

function renderFence(tokens: Token[], idx: number, _options: unknown, env: unknown): string {
  const token = tokens[idx]!
  const lang = languageOf(token)
  const codeClass = lang ? ` class="language-${escapeHtml(lang)}"` : ''
  const { ctx } = sfOf(env)
  // Nobody looks at what is drawn without a path: it is asked for an id, or for its words.
  const isShown = ctx.math !== 'source' && ctx.currentPath !== ''
  const inColours = lang === '' || lang === 'mermaid' ? undefined : (ctx.colour ?? (isShown ? colours()?.coloured : undefined))
  const words = (): string => {
    const drawn = inColours?.(lang, token.content)
    return typeof drawn === 'string' ? `${SECRET}:${inColour.push(drawn) - 1};` : escapeHtml(token.content)
  }
  const code = (id: string, isComing = false): string =>
    `<pre class="code-block${isComing ? ' is-coming' : ''}" data-lang="${escapeHtml(lang)}"${id}>` +
    `<code${codeClass}>${words()}</code></pre>`
  if (lang === 'mermaid' && isShown) {
    const link = ({ target, words }: { target: string; words: string }): string =>
      renderWikiLink([{ content: `${target}|${words}` } as Token], 0, null, env)
    const [id, source] = [idAttribute(token), code('')]
    const drawn = diagrams()?.diagramHtml({ text: token.content, from: ctx.currentPath, id, source, link })
    if (drawn) return drawn
    // Whoever prints the note waits for it.
    return `${code(id, typeof Worker !== 'undefined')}\n`
  }
  if (lang === 'base' && ctx.resolveFile && token.content.length <= MAX_BASE_BLOCK) {
    // The text is in the place and not in an attribute: DOMPurify drops an
    // attribute with `]>` in it, as in `scores[0]>3`, and here it can be read.
    return (
      `<div ${ownAttributes({ class: 'live-embed', 'data-kind': 'base', 'data-from': ctx.currentPath })}${idAttribute(token)}>` +
      `${code('')}</div>\n`
    )
  }
  return `${code(idAttribute(token))}\n`
}

function renderCodeBlock(tokens: Token[], idx: number): string {
  const token = tokens[idx]!
  return `<pre class="code-block" data-lang=""${idAttribute(token)}><code>${escapeHtml(token.content)}</code></pre>\n`
}

/* ------------------------------------------------------------------ *
 * Links
 * ------------------------------------------------------------------ */

function isExternalHref(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')
}

const APP_LINK = /^spacelink:/i

/** What a `spacelink:` link may ask of the app. It opens something, and never changes anything. */
export type AppLink = { open: 'search'; query: string } | { open: 'folder'; path: string } | { open: 'graph' } | { open: 'brain' }

/** The four links there are, or null: `search?q=…`, `folder?path=…`, `graph` and `brain`. */
export function readAppLink(href: string): AppLink | null {
  const [, what = '', asked = ''] = /^spacelink:([a-z]+)(?:\?(.*))?$/is.exec(href) ?? []
  const given = new URLSearchParams(asked)
  if (what === 'graph' || what === 'brain') return { open: what }
  const query = given.get('q')
  if (what === 'search' && query !== null) return { open: 'search', query }
  const path = given.get('path')
  if (what === 'folder' && path !== null) return { open: 'folder', path: path.replace(/^\/+|\/+$/g, '') }
  return null
}

function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch {
    return href
  }
}

function renderLinkOpen(
  tokens: Token[],
  idx: number,
  options: Parameters<MarkdownItInstance['renderer']['renderToken']>[2],
  env: unknown,
  self: MarkdownItInstance['renderer'],
): string {
  const token = tokens[idx]!
  const cls = String(token.attrGet('class') ?? '')
  // Guard against re-decorating: token streams are rendered once, but a plugin
  // or a re-render must not stack duplicate classes.
  if (!cls.includes('external-link') && !cls.includes('internal-link')) {
    const href = String(token.attrGet('href') ?? '')
    if (APP_LINK.test(href)) {
      const asked = dropGaps(href.replace(/%EF%B7%90/gi, ''))
      if (readAppLink(asked) === null) {
        // Not one of ours: the text alone. Links do not nest, so the next end is its own.
        let end = idx + 1
        while (end < tokens.length && tokens[end]!.type !== 'link_close') end += 1
        if (tokens[end]) tokens[end]!.hidden = true
        // As it was typed: with its spaces taken for spaces, nobody can tell any more where it ends.
        if (token.markup === 'autolink' && tokens[idx + 1]?.type === 'text') tokens[idx + 1]!.content = asked
        return ''
      }
      token.attrJoin('class', 'internal-link')
      token.attrSet('data-app', asked)
      token.attrSet('href', '#')
    } else if (isExternalHref(href)) {
      token.attrJoin('class', 'external-link')
      token.attrSet('target', '_blank')
      token.attrSet('rel', 'noopener noreferrer')
    } else if (href && !href.startsWith('#')) {
      const sf = sfOf(env)
      const target = dropGaps(decodeHref(href))
      const resolved = leadsSomewhere(sf.ctx, target)
      token.attrJoin('class', sf.resolves && !resolved ? 'internal-link is-unresolved' : 'internal-link')
      token.attrSet('data-href', target)
      token.attrSet('href', '#')
    }
  }
  return self.renderToken(tokens, idx, options)
}

/** `![words](../img/a%20b.png)`: a picture of the vault is found and shown as `![[a b.png]]` is. */
function renderImage(
  tokens: Token[],
  idx: number,
  options: Parameters<MarkdownItInstance['renderer']['renderToken']>[2],
  env: unknown,
  self: MarkdownItInstance['renderer'],
): string {
  const token = tokens[idx]!
  const { ctx } = sfOf(env)
  const src = dropGaps(decodeHref(String(token.attrGet('src') ?? '')))
  const words = self.renderInlineAsText(token.children ?? [], options, env as Env)
  // `![words|300](…)`: the size stands behind the words, as it does in `![[a.png|300]]`.
  const pipe = words.lastIndexOf('|')
  const size = EMBED_SIZE.exec(words.slice(pipe + 1).trim())
  const alt = pipe !== -1 && size ? words.slice(0, pipe).trim() : words
  if (alt !== words && size) {
    token.attrSet('width', size[1]!)
    if (size[2]) token.attrSet('height', size[2])
  }
  if (ctx.resolveAsset && src !== '' && isInternalUrl(src)) {
    const url = safeResolveAsset(ctx, src) ?? safeResolveAsset(ctx, src.split('#', 1)[0]!)
    if (!url) return `<span ${ownAttributes({ class: 'embed-missing', 'data-src': src })}>${escapeHtml(`![${alt}](${src})`)}</span>`
    token.attrSet('src', url)
  }
  token.attrSet('alt', alt)
  return self.renderToken(tokens, idx, options)
}

/* ------------------------------------------------------------------ *
 * Core rule: callouts (`> [!note] Title`)
 * ------------------------------------------------------------------ */

const CALLOUT_MARKER = /^\[!([^\]\s]+)\]([+-]?)[ \t]*(.*)$/

function calloutTitleFallback(kind: string): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1)
}

/** The marker of the callout whose quote opens at `i`: its kind, its fold sign and its title. Null for a plain quote. */
function calloutMarker(tokens: Token[], i: number): RegExpExecArray | null {
  const inline = tokens[i + 2]
  if (tokens[i]!.type !== 'blockquote_open' || tokens[i + 1]?.type !== 'paragraph_open' || inline?.type !== 'inline') return null
  return CALLOUT_MARKER.exec(inline.content.split('\n', 1)[0]!)
}

function calloutRule(state: StateCore): void {
  const tokens = state.tokens
  for (let i = 0; i < tokens.length; i += 1) {
    const m = calloutMarker(tokens, i)
    if (!m) continue
    const open = tokens[i] as Token
    const pOpen = tokens[i + 1] as Token
    const inline = tokens[i + 2] as Token
    const pClose = tokens[i + 3] as Token
    const newline = inline.content.indexOf('\n')

    let closeIdx = -1
    for (let j = i + 1; j < tokens.length; j += 1) {
      const t = tokens[j] as Token
      if (t.type === 'blockquote_close' && t.level === open.level) {
        closeIdx = j
        break
      }
    }
    if (closeIdx === -1) continue

    const kind = (m[1] as string).toLowerCase()
    const fold = m[2] as string
    const titleText = (m[3] as string).trim() || calloutTitleFallback(kind)
    const rest = newline === -1 ? '' : inline.content.slice(newline + 1)

    // A fold marker makes it a real `<details>`. It used to make it a `<div>`
    // carrying `data-callout-fold`, which nothing anywhere read: a note written
    // in Obsidian as `> [!note]- Title` arrived collapsed there and permanently
    // open here, with no way to close it. `<details>` folds without a line of
    // script, takes the keyboard for free, and survives being exported.
    const foldable = fold === '+' || fold === '-'
    open.tag = foldable ? 'details' : 'div'
    open.attrJoin('class', 'callout')
    open.attrSet('data-callout', kind)
    if (fold) open.attrSet('data-callout-fold', fold)
    // `+` is "foldable, and starts open"; `-` is "foldable, and starts closed".
    if (fold === '+') open.attrSet('open', '')
    ;(tokens[closeIdx] as Token).tag = open.tag

    const titleOpen = new state.Token('callout_title_open', foldable ? 'summary' : 'div', 1)
    titleOpen.attrSet('class', 'callout-title')
    titleOpen.block = true
    titleOpen.level = open.level + 1

    const titleInline = new state.Token('inline', '', 0)
    titleInline.content = titleText
    titleInline.children = []
    titleInline.level = open.level + 2
    state.md.inline.parse(titleText, state.md, state.env, titleInline.children)

    const titleClose = new state.Token('callout_title_close', foldable ? 'summary' : 'div', -1)
    titleClose.block = true
    titleClose.level = open.level + 1

    const bodyOpen = new state.Token('callout_body_open', 'div', 1)
    bodyOpen.attrSet('class', 'callout-body')
    bodyOpen.block = true
    bodyOpen.level = open.level + 1

    const bodyClose = new state.Token('callout_body_close', 'div', -1)
    bodyClose.block = true
    bodyClose.level = open.level + 1

    let replacement: Token[]
    if (rest.trim()) {
      // Text after the `[!kind]` line stays a paragraph, inside the body.
      inline.content = rest
      inline.children = []
      state.md.inline.parse(rest, state.md, state.env, inline.children)
      replacement = [titleOpen, titleInline, titleClose, bodyOpen, pOpen, inline, pClose]
    } else {
      replacement = [titleOpen, titleInline, titleClose, bodyOpen]
    }

    tokens.splice(i + 1, 3, ...replacement)
    const shift = replacement.length - 3
    tokens.splice(closeIdx + shift, 0, bodyClose)
    // Not skipped to the close: a callout can hold another callout, and the
    // inner one's `blockquote_open` is up ahead inside this one's body.
  }
}

/* ------------------------------------------------------------------ *
 * Core rule: ^block-ids
 * ------------------------------------------------------------------ */

const LONE_BLOCK_ID = /^\s*\^([A-Za-z0-9-]+)\s*$/

/** The id, when that is all this text consists of. */
function loneBlockId(content: string): string {
  return LONE_BLOCK_ID.exec(dropGaps(content))?.[1] ?? ''
}

/** Take ` ^id` off the end of `inline`; '' when it ends in something else, such as code. */
function takeBlockId(inline: Token): string {
  const { text, id } = splitBlockId(inline.content)
  const children = inline.children ?? []
  const last = children[children.length - 1]
  if (!id || last?.type !== 'text' || !last.content.trimEnd().endsWith(`^${id}`)) return ''

  inline.content = text
  last.content = last.content.trimEnd().slice(0, -id.length - 1).trimEnd()
  while (children.length > 0) {
    const { type, content } = children[children.length - 1] as Token
    if (type !== 'softbreak' && type !== 'hardbreak' && !(type === 'text' && content === '')) break
    children.pop()
  }
  return id
}

/**
 * `text ^id` names the block it ends, and a `^id` alone under a list, a table,
 * a quote or a fence names that. The id is not shown; the block gets it as
 * `blockElementId(id)`, for `[[Note#^id]]` to go to.
 */
function blockIdRule(state: StateCore): void {
  const tokens = state.tokens
  if (!state.src.includes('^')) return

  const used = new Set<string>()
  const out: Token[] = []
  let lines: string[] | null = null
  /** By level: the block seen last there, or whose inside we are in. */
  const blocks: Array<Token | undefined> = []

  /** Put the id on `block`; where it cannot be, a token of its own that carries it. */
  const place = (id: string, block: Token): Token | null => {
    if (used.has(id)) return null
    used.add(id)
    // A heading's own id is what the outline looks for, and raw HTML takes none.
    if (block.type !== 'heading_open' && block.type !== 'html_block' && block.attrGet('id') === null) {
      block.attrSet('id', blockElementId(id))
      return null
    }
    const anchor = new state.Token('sf_block_anchor', 'span', 0)
    anchor.attrSet('id', blockElementId(id))
    return anchor
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as Token
    const next = tokens[i + 1]

    if (token.type === 'paragraph_open' && next?.type === 'inline') {
      const above = blocks[token.level]
      const id = above ? loneBlockId(next.content) : ''
      if (above && id && next.children?.every((child) => child.type === 'text')) {
        const anchor = place(id, above)
        if (anchor) out.push(anchor)
        i += 2
        continue
      }
    }

    // Right under a table, markdown-it reads the `^id` as one more row.
    if (token.type === 'tr_open' && blocks[token.level - 1]?.type === 'tbody_open') {
      const table = blocks[token.level - 2]
      const end = loneIdRow(tokens, i)
      if (table && end !== -1 && !(lines ??= state.src.split('\n'))[token.map?.[0] ?? -1]?.includes('|')) {
        const anchor = place(loneBlockId((tokens[i + 2] as Token).content), table)
        if (anchor) out.push(anchor)
        i = end
        continue
      }
    }

    if (token.type === 'inline') {
      const open = tokens[i - 1]
      const outer = tokens[i - 2]
      let block: Token | undefined
      if (open?.type === 'paragraph_open') block = outer?.type === 'list_item_open' ? outer : open
      else if (open?.type === 'heading_open') block = open
      else if (open?.type === 'callout_title_open') block = outer
      const id = block ? takeBlockId(token) : ''
      const anchor = block && id ? place(id, block) : null
      if (anchor) token.children = [anchor, ...(token.children ?? [])]
    } else if (token.nesting >= 0) {
      blocks[token.level] = token
      blocks.length = token.level + 1
    }
    out.push(token)
  }
  state.tokens = out
}

/** The index of the `tr_close` when the row at `row` is the last of its table and holds only a `^id`, or -1. */
function loneIdRow(tokens: Token[], row: number): number {
  const first = tokens[row + 2]
  if (!first || !loneBlockId(first.content)) return -1
  let end = row + 1
  for (; tokens[end] && tokens[end]!.type !== 'tr_close'; end += 1) {
    const cell = tokens[end] as Token
    if (cell !== first && cell.type === 'inline' && cell.content !== '') return -1
  }
  return tokens[end + 1]?.type === 'tbody_close' ? end : -1
}

function renderBlockAnchor(tokens: Token[], idx: number): string {
  return `<span class="block-anchor"${idAttribute(tokens[idx]!)}></span>`
}

/* ------------------------------------------------------------------ *
 * Core rule: lift standalone note embeds out of their paragraph
 * ------------------------------------------------------------------ */

/** The first `![[…]]` of a paragraph that holds nothing but such and at least one that is no picture. */
function loneEmbed(children: Token[]): Token | null {
  let first: Token | null = null
  for (const child of children) {
    if (child.type === 'sf_embed') {
      if (!IMAGE_EXTENSIONS.has(extensionOf(parseWikiTarget(child.content).target))) first ??= child
      continue
    }
    if (child.type === 'softbreak' || child.type === 'hardbreak') continue
    if ((child.type === 'text' || child.type === 'text_special') && child.content.trim() === '') continue
    return null
  }
  return first
}

/**
 * `![[Note]]` renders a `<div>`, and a `<div>` inside a `<p>` makes the HTML
 * parser split the paragraph, leaving empty `<p></p>` shards behind. When a
 * paragraph holds nothing but note transclusions we hide its wrapper instead.
 * Image embeds stay inline — they are legitimate paragraph content.
 */
function blockEmbedRule(state: StateCore): void {
  const tokens = state.tokens
  for (let i = 1; i < tokens.length - 1; i += 1) {
    const inline = tokens[i] as Token
    if (inline.type !== 'inline') continue
    const open = tokens[i - 1] as Token
    const close = tokens[i + 1] as Token
    if (open.type !== 'paragraph_open' || close.type !== 'paragraph_close') continue

    const children = inline.children ?? []
    if (loneEmbed(children) === null) continue

    // A `^block-id` needs an element to stand on.
    if (open.attrGet('id') !== null) {
      open.tag = 'div'
      close.tag = 'div'
      continue
    }
    // What turns out to be a line of text after all gets its paragraph back.
    if (!open.hidden) for (const child of children) if (child.type === 'sf_embed') child.meta = { alone: true }
    open.hidden = true
    close.hidden = true
  }
}

/* ------------------------------------------------------------------ *
 * Core rule: task lists
 * ------------------------------------------------------------------ */

const TASK_MARKER = new RegExp(`^\\[(${TASK_SIGN})\\](?:[ \\t]+|$)`)

/** Before the text is read: in it the `*` of `[*]` would begin something, and `[x]` could be a link. */
function taskSignRule(state: StateCore): void {
  const tokens = state.tokens
  const sf = sfOf(state.env)

  for (let i = 2; i < tokens.length; i += 1) {
    const inline = tokens[i] as Token
    if (inline.type !== 'inline') continue
    const pOpen = tokens[i - 1] as Token
    const liOpen = tokens[i - 2] as Token
    if (pOpen.type !== 'paragraph_open' || liOpen.type !== 'list_item_open') continue

    const m = TASK_MARKER.exec(inline.content)
    if (!m) continue

    // `data-line` indexes the ORIGINAL source of `data-src`, frontmatter
    // included: the UI toggles a task by rewriting exactly that line of exactly
    // that note. Inside an embed both belong to the embedded note, so a
    // transcluded task edits the file it came from, not the one on screen.
    const line = (liOpen.map?.[0] ?? inline.map?.[0] ?? 0) + sf.lineOffset

    inline.content = inline.content.slice((m[0] as string).length)
    inline.meta = { sign: m[1], line, src: sf.ctx.currentPath } satisfies TaskMeta

    liOpen.attrJoin('class', 'task-item')

    // Mark the enclosing list. The parent list open token sits one nesting
    // level below the item, so the nearest such token walking backwards wins.
    for (let j = i - 3; j >= 0; j -= 1) {
      const t = tokens[j] as Token
      if (
        (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') &&
        t.level === liOpen.level - 1
      ) {
        if (!String(t.attrGet('class') ?? '').includes('task-list')) t.attrJoin('class', 'task-list')
        break
      }
    }
  }
}

interface TaskMeta {
  sign: string
  line: number
  src: string
}

/** At the end, as what other rules look for comes first in a text. */
function taskBoxRule(state: StateCore): void {
  for (const token of state.tokens) {
    const { type, meta } = token as Token & { meta: TaskMeta | null }
    if (type !== 'inline' || !meta?.sign) continue
    const checkbox = new state.Token('sf_task_checkbox', 'input', 0)
    checkbox.meta = meta
    token.children = [checkbox, ...(token.children ?? [])]
  }
}

function renderTaskCheckbox(tokens: Token[], idx: number): string {
  const meta = tokens[idx]!.meta as unknown as TaskMeta
  const { sign, name, isOpen } = taskStateOf(meta.sign)!
  // The plain two are seen from `checked`.
  const task = sign === ' ' || sign === 'x' ? '' : ` data-task="${escapeHtml(sign)}"`
  return (
    `<input ${ownAttributes({ class: 'task-checkbox', ...(meta.src && { 'data-src': meta.src }), 'data-line': String(meta.line) })} type="checkbox"${task} ` +
    `aria-label="${name}"${isOpen ? '' : ' checked'} disabled>`
  )
}

/** Up to the bracket, which may stand in a quote; the sign; and what comes after. */
const TASK_LINE = new RegExp(`^([ \\t]*(?:>[ \\t]*)*(?:[-*+]|\\d{1,9}[.)])[ \\t]+\\[)(${TASK_SIGN})(?=\\](?:[ \\t]|$))`)

/** `text` as a click on the box in its line, counted from 0, leaves it. Unchanged when there is no box. */
export function clickTask(text: string, line: number): string {
  const lines = text.split('\n')
  if (lines[line] === undefined) return text
  lines[line] = lines[line].replace(TASK_LINE, (_all, before: string, sign: string) => before + clickedSign(sign))
  return lines.join('\n')
}

/* ------------------------------------------------------------------ *
 * Core rule: text from right to left
 * ------------------------------------------------------------------ */

/** Hebrew, Arabic and the others that are written so. */
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u
const LINES = /^(?:paragraph|heading|td|th|callout_title)_open$/
const AROUND_LINES = /^(?:blockquote|bullet_list|ordered_list|list_item|table)_(open|close)$/

/**
 * Each line goes by its own first letter, which `dir="auto"` does. A list, a
 * quote and a table go by the first in them: `auto` there does not look into
 * what has a `dir` of its own. A page without such letters stays as it is.
 */
function directionRule(state: StateCore): void {
  if (!RIGHT_TO_LEFT.test(state.src)) return
  const around: Token[] = []
  for (const token of state.tokens as Token[]) {
    const way = AROUND_LINES.exec(token.type)?.[1]
    if (way === 'open') around.push(token)
    else if (way === 'close') around.pop()
    else if (LINES.test(token.type)) token.attrSet('dir', 'auto')
    else if (token.type === 'inline') {
      const first = /\p{L}/u.exec(inlineText(token))?.[0]
      if (first === undefined) continue
      for (const one of around) if (one.attrGet('dir') === null) one.attrSet('dir', RIGHT_TO_LEFT.test(first) ? 'rtl' : 'ltr')
    }
  }
}

/* ------------------------------------------------------------------ *
 * Core rule: heading ids + anchors
 * ------------------------------------------------------------------ */

/** Readable text of an inline token, used to build heading slugs. */
function inlineText(token: Token): string {
  let out = ''
  for (const child of token.children ?? []) {
    switch (child.type) {
      case 'text':
      case 'text_special':
      case 'code_inline':
        out += child.content
        break
      case 'sf_wikilink':
        out += wikiDisplay(parseWikiTarget(child.content))
        break
      case 'sf_tag':
        out += `#${child.content}`
        break
      case 'sf_math_inline':
        out += child.content
        break
      case 'softbreak':
      case 'hardbreak':
        out += ' '
        break
      default:
        break
    }
  }
  return out
}

const ATX_SOURCE = /^ {0,3}#{1,6}(?:[ \t]+(.*))?$/

/**
 * The heading's text as written in the source — what `extractHeadings` slugs.
 * Null when the heading sits inside a container (`> # Quoted`), which the
 * parser does not index either.
 */
function headingSourceText(lines: string[], open: Token): string | null {
  const map = open.map
  if (!map) return null
  if (open.markup.startsWith('#')) {
    const m = ATX_SOURCE.exec(lines[map[0]] ?? '')
    return m ? headingText(m[1] ?? '') : null
  }
  // Setext: every line above the underline is the heading.
  return splitBlockId(dropGaps(lines.slice(map[0], map[1] - 1).join('\n'))).text
}

function headingRule(state: StateCore): void {
  const tokens = state.tokens
  // Repeats are numbered per note, exactly as `extractHeadings` numbers them —
  // core rules run once per `render`, and an embed renders through its own
  // `renderBody`, so this counter never leaks across a note boundary.
  const slugCounts = new Map<string, number>()
  let lines: string[] | null = null
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const open = tokens[i] as Token
    if (open.type !== 'heading_open') continue
    const inline = tokens[i + 1] as Token
    if (inline.type !== 'inline') continue

    // The outline panel and the command palette look the heading up by the slug
    // `extractHeadings` reported, so the id has to match that one exactly —
    // numbering included, and duplicate ids would break `getElementById` anyway.
    // It is slugged from the same source text the parser read: `_em_`, `&amp;`,
    // inline HTML and a wiki link all render to something other than their
    // spelling, and the parser never sees the rendering.
    lines ??= state.src.split('\n')
    const base = slugifyHeading(headingSourceText(lines, open) ?? inlineText(inline))
    if (!base) continue
    const seen = slugCounts.get(base) ?? 0
    slugCounts.set(base, seen + 1)
    const slug = seen === 0 ? base : `${base}-${seen + 1}`
    open.attrSet('id', headingElementId(slug))

    const anchor = new state.Token('sf_heading_anchor', '', 0)
    anchor.meta = { slug }
    inline.children = [...(inline.children ?? []), anchor]
  }
}

function renderHeadingAnchor(tokens: Token[], idx: number): string {
  const slug = String((tokens[idx]!.meta as { slug?: string } | null)?.slug ?? '')
  return `<a class="heading-anchor" href="#${escapeHtml(slug)}" aria-hidden="true">#</a>`
}

/* ------------------------------------------------------------------ *
 * Footnotes
 * ------------------------------------------------------------------ */

const FOOTNOTE_DEF = /^\[\^([^\]\s]+)\]:[ \t]*(.*)$/

function footnoteDefRule(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false
  const begin = state.bMarks[startLine]! + state.tShift[startLine]!
  const max = state.eMarks[startLine]!
  if (state.src.charCodeAt(begin) !== 0x5b /* [ */ || state.src.charCodeAt(begin + 1) !== 0x5e) {
    return false
  }
  const m = FOOTNOTE_DEF.exec(state.src.slice(begin, max))
  if (!m) return false
  if (silent) return true

  const parts: string[] = []
  if (m[2]) parts.push(m[2] as string)

  // Lazy continuation: keep swallowing lines until a blank line or a new
  // definition. Footnote bodies are single paragraphs in practice.
  let next = startLine + 1
  while (next < endLine && !state.isEmpty(next)) {
    const b = state.bMarks[next]! + state.tShift[next]!
    const e = state.eMarks[next]!
    const text = state.src.slice(b, e)
    if (/^\[\^[^\]\s]+\]:/.test(text)) break
    parts.push(text)
    next += 1
  }

  const label = m[1] as string
  const text = parts.join('\n').trim()
  const sf = sfOf(state.env)
  sf.footnoteDefs.set(label, text)
  sf.footnotes.push({ label, text, from: startLine, to: next })
  state.line = next
  return true
}

function footnoteRefRule(state: StateInline, silent: boolean): boolean {
  const src = state.src
  const pos = state.pos
  if (src.charCodeAt(pos) !== 0x5b /* [ */ || src.charCodeAt(pos + 1) !== 0x5e) return false

  const close = src.indexOf(']', pos + 2)
  if (close === -1 || close >= state.posMax) return false
  const label = src.slice(pos + 2, close)
  if (!label || /\s/.test(label)) return false
  // At the start of a line that is the text of a footnote; behind a word, a mark and then a colon.
  if (src.charCodeAt(close + 1) === 0x3a /* : */ && (pos === 0 || src.charCodeAt(pos - 1) === 0x0a)) return false

  const sf = sfOf(state.env)
  // Block parsing runs first, so every definition is already known here.
  if (sf.inFootnoteDef || !sf.footnoteDefs.has(label)) return false

  if (!silent) {
    const token = state.push('sf_footnote_ref', '', 0)
    token.content = label
    token.meta = { label }
  }
  state.pos = close + 1
  return true
}

/** For every `[` of `src`, the `]` that closes it, or -1. Code spans and `\\]` close nothing. */
function closingBrackets(src: string): Int32Array {
  const close = new Int32Array(src.length).fill(-1)
  const nextRun = backtickRuns(src)
  const open: number[] = []
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]
    if (c === '\\') {
      i += 1
    } else if (c === '`') {
      let run = 1
      while (src[i + run] === '`') run += 1
      const end = nextRun(i + run, run)
      i = (end === -1 ? i : end) + run - 1
    } else if (c === '[') {
      open.push(i)
    } else if (c === ']') {
      const from = open.pop()
      if (from !== undefined) close[from] = i
    }
  }
  return close
}

/** One pass for each text, however many `^[` are in it: a search from every one would be quadratic. */
const bracketsOf = new WeakMap<StateInline, Int32Array>()

/** `^[text]`: a footnote where it is used. Its text joins the named ones, under a label nobody can type. */
function inlineFootnoteRule(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state
  if (src.charCodeAt(pos) !== 0x5e /* ^ */ || src.charCodeAt(pos + 1) !== 0x5b /* [ */) return false
  const sf = sfOf(state.env)
  if (sf.inFootnoteDef) return false

  let brackets = bracketsOf.get(state)
  if (!brackets) bracketsOf.set(state, (brackets = closingBrackets(src)))
  const close = brackets[pos + 1] as number
  if (close === -1 || close >= state.posMax) return false
  // `^[[Note]]` is a wiki link after a caret.
  if (src.charCodeAt(pos + 2) === 0x5b && brackets[pos + 2] === close - 1) return false
  const text = src.slice(pos + 2, close)
  if (dropGaps(text).trim() === '') return false

  if (!silent) {
    const label = ` ${sf.footnoteDefs.size}`
    sf.footnoteDefs.set(label, text)
    const token = state.push('sf_footnote_ref', '', 0)
    token.content = label
    token.meta = { label }
  }
  state.pos = close + 1
  return true
}

/** Named and inline footnotes cannot share an id: `idSafe` leaves no name that begins with a dash. */
function footnoteId(label: string): string {
  return label.startsWith(' ') ? `-${label.slice(1)}` : idSafe(label)
}

function footnoteSectionRule(state: StateCore): void {
  const sf = sfOf(state.env)
  if (sf.footnoteDefs.size === 0) return

  const order: string[] = []
  const numbers = new Map<string, number>()
  const uses = new Map<string, number>()

  for (const token of state.tokens) {
    if (token.type !== 'inline') continue
    for (const child of token.children ?? []) {
      if (child.type !== 'sf_footnote_ref') continue
      const label = String((child.meta as { label?: string } | null)?.label ?? '')
      let index = numbers.get(label)
      if (index === undefined) {
        index = order.push(label)
        numbers.set(label, index)
      }
      const occurrence = (uses.get(label) ?? 0) + 1
      uses.set(label, occurrence)
      child.meta = { label, index, occurrence }
    }
  }
  if (order.length === 0) return

  const out: Token[] = []
  const sectionOpen = new state.Token('sf_footnotes_open', 'section', 1)
  sectionOpen.block = true
  out.push(sectionOpen)

  sf.inFootnoteDef = true
  try {
    for (const label of order) {
      const itemOpen = new state.Token('sf_footnote_open', 'li', 1)
      itemOpen.block = true
      itemOpen.meta = { label }
      out.push(itemOpen)

      const body = new state.Token('inline', '', 0)
      body.content = sf.footnoteDefs.get(label) ?? ''
      body.children = []
      state.md.inline.parse(body.content, state.md, state.env, body.children)
      out.push(body)

      const backref = new state.Token('sf_footnote_backref', '', 0)
      backref.meta = { label, uses: uses.get(label) ?? 1 }
      out.push(backref)

      const itemClose = new state.Token('sf_footnote_close', 'li', -1)
      itemClose.block = true
      out.push(itemClose)
    }
  } finally {
    sf.inFootnoteDef = false
  }

  const sectionClose = new state.Token('sf_footnotes_close', 'section', -1)
  sectionClose.block = true
  out.push(sectionClose)

  state.tokens = state.tokens.concat(out)
}

function renderFootnoteRef(tokens: Token[], idx: number): string {
  const meta = (tokens[idx]!.meta ?? {}) as { label?: string; index?: number; occurrence?: number }
  const id = footnoteId(meta.label ?? '')
  const suffix = (meta.occurrence ?? 1) > 1 ? `-${meta.occurrence}` : ''
  return (
    `<sup class="footnote-ref">` +
    `<a href="#fn-${id}" id="fnref-${id}${suffix}">${meta.index ?? 1}</a></sup>`
  )
}

function renderFootnoteBackref(tokens: Token[], idx: number): string {
  const meta = (tokens[idx]!.meta ?? {}) as { label?: string; uses?: number }
  const id = footnoteId(meta.label ?? '')
  const total = meta.uses ?? 1
  let html = ''
  for (let n = 1; n <= total; n += 1) {
    const suffix = n > 1 ? `-${n}` : ''
    html += ` <a class="footnote-backref" href="#fnref-${id}${suffix}">↩</a>`
  }
  return html
}

/* ------------------------------------------------------------------ *
 * Frontmatter property table
 * ------------------------------------------------------------------ */

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value) ?? ''
}

function tagChip(value: string): string {
  const name = value.trim().replace(/^#/, '')
  if (!name) return ''
  return `<a class="tag" data-tag="${escapeHtml(name)}" href="#">#${escapeHtml(name)}</a>`
}

function chip(text: string): string {
  return `<span class="frontmatter-chip">${escapeHtml(text)}</span>`
}

function isTagKey(key: string): boolean {
  const k = key.toLowerCase()
  return k === 'tag' || k === 'tags'
}

function frontmatterValue(key: string, value: unknown): string {
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => (isTagKey(key) ? tagChip(scalarText(item)) : chip(scalarText(item))))
      .filter(Boolean)
    return parts.join(' ')
  }
  if (isTagKey(key) && typeof value === 'string') {
    return value
      .split(/[,\s]+/)
      .map((part) => tagChip(part))
      .filter(Boolean)
      .join(' ')
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => chip(`${k}: ${scalarText(v)}`))
      .join(' ')
  }
  return escapeHtml(scalarText(value))
}

function renderFrontmatterTable(frontmatter: NoteFrontmatter): string {
  const keys = Object.keys(frontmatter)
  if (keys.length === 0) return ''
  const rows = keys
    .map(
      (key) =>
        `<tr class="frontmatter-row">` +
        `<th class="frontmatter-key" scope="row">${escapeHtml(key)}</th>` +
        `<td class="frontmatter-value">${frontmatterValue(key, frontmatter[key])}</td></tr>`,
    )
    .join('')
  return `<div class="frontmatter"><table class="frontmatter-table"><tbody>${rows}</tbody></table></div>`
}

/* ------------------------------------------------------------------ *
 * The parser instance
 * ------------------------------------------------------------------ */

let cachedMd: MarkdownItInstance | null = null

function createMd(): MarkdownItInstance {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    breaks: false,
    typographer: false,
  })

  // Block rules. Footnote definitions must beat the reference-definition rule,
  // since `[^x]: y` is also a valid link reference.
  md.block.ruler.before('reference', 'sf_footnote_def', footnoteDefRule, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  })
  md.block.ruler.before('fence', 'sf_math_block', mathBlockRule, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  })

  // Inline rules run before `link`/`image`, but after `escape` and `backticks`
  // — which is exactly why `\#tag` and `` `[[x]]` `` are left alone.
  md.inline.ruler.before('link', 'sf_comment', commentRule)
  md.inline.ruler.before('link', 'sf_wikilink', wikiLinkRule)
  md.inline.ruler.before('link', 'sf_footnote_ref', footnoteRefRule)
  md.inline.ruler.before('link', 'sf_footnote_inline', inlineFootnoteRule)
  md.inline.ruler.before('link', 'sf_tag', tagRule)
  md.inline.ruler.before('link', 'sf_math_inline', mathInlineRule)

  // After `escape` and `backticks` as well; the pairs are made where `~~` makes its own.
  md.inline.ruler.after('strikethrough', 'sf_highlight', highlightRule)
  md.inline.ruler2.after('strikethrough', 'sf_highlight', highlightPairsRule)

  md.core.ruler.before('inline', 'sf_task_signs', taskSignRule)
  // The other core rules run after `inline`, so token children already exist.
  // Straight after `inline`: these two read a text again, and what comes after that
  // rule (addresses, escaped signs) has to see the result. At the end, `\*` was `<>`.
  md.core.ruler.after('inline', 'sf_callouts', calloutRule)
  md.core.ruler.after('sf_callouts', 'sf_footnotes', footnoteSectionRule)
  md.core.ruler.push('sf_block_ids', blockIdRule)
  md.core.ruler.push('sf_block_embeds', blockEmbedRule)
  md.core.ruler.push('sf_tasks', taskBoxRule)
  md.core.ruler.push('sf_headings', headingRule)
  md.core.ruler.push('sf_direction', directionRule)

  const rules = md.renderer.rules
  rules.sf_wikilink = renderWikiLink
  rules.sf_embed = renderEmbed
  rules.sf_tag = renderTag
  rules.sf_math_inline = renderMathInline
  rules.sf_math_block = renderMathBlock
  rules.sf_task_checkbox = renderTaskCheckbox
  rules.sf_heading_anchor = renderHeadingAnchor
  rules.sf_block_anchor = renderBlockAnchor
  rules.sf_footnote_ref = renderFootnoteRef
  rules.sf_footnote_backref = renderFootnoteBackref
  rules.sf_footnotes_open = () => '<section class="footnotes"><hr class="footnotes-sep">\n<ol class="footnotes-list">\n'
  rules.sf_footnotes_close = () => '</ol>\n</section>\n'
  rules.sf_footnote_open = (tokens, idx) => {
    const label = String((tokens[idx]!.meta as { label?: string } | null)?.label ?? '')
    return `<li id="fn-${footnoteId(label)}" class="footnote-item">`
  }
  rules.sf_footnote_close = () => '</li>\n'
  // Not code either, whatever backticks stand in it: see `commentRule`.
  rules.softbreak = (_tokens, _idx, _options, env) => (sfOf(env).ctx.breaks ? '<br>\n' : '\n')
  rules.html_block = (tokens, idx) => tokens[idx]!.content.replace(/%%[^]*?%%/g, '')
  rules.fence = renderFence
  rules.code_block = renderCodeBlock
  rules.link_open = renderLinkOpen
  rules.image = renderImage

  return md
}

function getMd(): MarkdownItInstance {
  if (!cachedMd) cachedMd = createMd()
  return cachedMd
}

/* ------------------------------------------------------------------ *
 * Sanitization
 * ------------------------------------------------------------------ */

/**
 * Same shape as DOMPurify's default, plus `blob:` (object URLs handed back by
 * the vault adapters) and inline base64 images. `javascript:`, `vbscript:` and
 * `data:text/html` still fail every branch.
 */
const ALLOWED_URI =
  /^(?:(?:https?|mailto|tel|callto|sms|cid|xmpp|blob):|data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml);base64,|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i

const PURIFY_CONFIG: PurifyConfig = {
  ALLOWED_URI_REGEXP: ALLOWED_URI,
  ADD_ATTR: [
    'target',
    'data-href',
    'data-heading',
    'data-block',
    'data-tag',
    'data-src',
    'data-line',
    'data-lang',
    'data-callout',
    'data-callout-fold',
    'data-app',
    'data-kind',
    'data-path',
    'data-subpath',
    'data-from',
    'data-size',
  ],
  FORBID_TAGS: [
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'form',
    'link',
    'meta',
    'base',
    'noscript',
    'template',
    'textarea',
    'select',
    'button',
  ],
  FORBID_ATTR: ['action', 'formaction', 'ping', 'srcdoc'],
  ALLOW_DATA_ATTR: true,
}

let isCleaning = false
/** True while a note is cleaned that may ask no website for anything (`ctx.web`). */
let offline = false
/** What a browser fetches by itself. A link is an address too, but only a click follows it. */
const FETCHED = new Set(['src', 'srcset', 'poster', 'background', 'href', 'xlink:href'])

if (DOMPurify.isSupported) {
  DOMPurify.addHook('beforeSanitizeAttributes', (element) => {
    if (!isCleaning || element.nodeType !== 1) return
    const [secret, number = ''] = (element.getAttribute(OWN) ?? '').split('-')
    const attributes = secret === SECRET ? own[Number(number)] : undefined
    element.removeAttribute(OWN)
    for (const name of OWN_NAMES) if (!attributes?.[name]) element.removeAttribute(name)
    if (attributes) for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    else if (element.hasAttribute('class')) element.classList.remove(...OWN_CLASSES)
    // A field to write in could ask for a password in the name of the app.
    if (element.nodeName === 'INPUT' && element.getAttribute('type')?.toLowerCase() !== 'checkbox') element.setAttribute('type', 'hidden')
  })
  // Typed as HTML it would open in the place of the app, with what was not saved yet. Any address: which one leads
  // out only a browser can tell, as it leaves out line breaks and takes `\` for `/`.
  DOMPurify.addHook('afterSanitizeAttributes', (element) => {
    if (!isCleaning) return
    const name = element.nodeName.toLowerCase()
    if (name !== 'a' && name !== 'area') return
    if ((element.getAttribute('href') ?? element.getAttribute('xlink:href') ?? '#').startsWith('#')) return
    element.setAttribute('target', '_blank')
    element.setAttribute('rel', 'noopener noreferrer')
  })
  DOMPurify.addHook('uponSanitizeAttribute', (element, attribute) => {
    if (!offline) return
    const { attrName: name, attrValue: value } = attribute
    const asks = FETCHED.has(name)
      ? element.nodeName.toLowerCase() !== 'a' && !/^\s*(?:blob:|data:|#)/i.test(value)
      : name !== 'alt' && name !== 'title' && !name.startsWith('data-') && /url\s*\(|image|\\/i.test(value)
    if (asks) attribute.keepAttr = false
  })
  DOMPurify.addHook('afterSanitizeAttributes', (element) => {
    if (!offline || element.nodeName !== 'IMG' || element.hasAttribute('src')) return
    if (!element.getAttribute('alt')) element.setAttribute('alt', 'Picture')
  })
}

function sanitize(html: string): string {
  // No DOM (plain node, no jsdom) means DOMPurify is a no-op — refuse to emit
  // markup we could not clean rather than silently returning it raw.
  if (!DOMPurify.isSupported) return escapeHtml(html)
  isCleaning = true
  try {
    return DOMPurify.sanitize(html, PURIFY_CONFIG)
  } finally {
    isCleaning = false
  }
}

/* ------------------------------------------------------------------ *
 * Public API
 * ------------------------------------------------------------------ */

/**
 * Take out what stood in for comments, and sanitize. In this order: a gap in
 * `java%%x%%script:` or `<scr%%x%%ipt>` must be closed before DOMPurify looks,
 * not after it. (In a link's address the gap has been percent-encoded.)
 */
function finish(html: string, web = true): string {
  offline = !web
  const withoutGaps = (text: string): string => text.replace(/\uFDD0|%EF%B7%90/gi, '')
  try {
    // Only as the text of `<code class="…">`: within an attribute no `"` stands as it is.
    return sanitize(withoutPiles(withoutGaps(html)))
      .replace(COLOURED, (_all, start: string, at: string) => start + withoutGaps(inColour[Number(at)] ?? ''))
      .replace(LEFT_OVER, '')
  } finally {
    offline = false
  }
}

/**
 * Render a note body (frontmatter and comments already stripped) without sanitizing.
 * Also maintains `embedStack`, so a transclusion cycle is caught even when the
 * depth budget has not run out. The pop lives in `finally` to keep the stack
 * balanced if a rule throws.
 */
function renderBody(body: string, ctx: RenderContext, lineOffset: number, whole?: string): string {
  const env = makeEnv(ctx, lineOffset, true)
  // The names only: what the piece itself defines again is the same.
  if (whole !== undefined) parseBlocks(whole, env)
  const path = ctx.currentPath
  if (path) embedStack.push(path)
  try {
    return getMd().render(body, env)
  } finally {
    if (path) embedStack.pop()
  }
}

/** The blocks of `body`, and into `env` the names they define. Nothing inside a block is read. */
function parseBlocks(body: string, env: RenderEnv): Token[] {
  const md = getMd()
  const tokens: Token[] = []
  md.block.parse(body.replace(/\r\n?/g, '\n'), md, env, tokens)
  return tokens
}

/** The lines of each `[name]: address` in `body`, from 0; the second is the first one after it. */
export function definitionLines(body: string): [number, number][] {
  const tokens = parseBlocks(body, makeEnv(NEUTRAL_CTX, 0, false))
  return tokens.flatMap(({ type, map }) => (type === 'reference_definition' && map ? [map] : []))
}

/** The text of a footnote: lines from 0, `to` is the first one after it. */
export interface FootnoteText {
  label: string
  text: string
  from: number
  to: number
}

/** What stands where in a note, by its lines, exactly as the reading view takes them. */
export interface NoteBlocks {
  /** As in the note, but the properties are empty lines and the comments are gone. */
  lines: string[]
  /** False for code, a formula, HTML, the properties and the text of a footnote. */
  isText: boolean[]
  /** The lines that divide the note itself (`---`, `***`), and not a quote or a list in it. */
  rules: number[]
  footnotes: FootnoteText[]
}

const NOT_TEXT = new Set(['fence', 'code_block', 'html_block', 'sf_math_block'])

export function readBlocks(source: string): NoteBlocks {
  const { body, bodyOffset } = parseFrontmatter(source)
  const before = countLines(source.slice(0, bodyOffset))
  const env = makeEnv(NEUTRAL_CTX, 0, false)
  const shown = withoutComments(body)
  const tokens = parseBlocks(shown, env)
  const lines = [...new Array<string>(before).fill(''), ...shown.split(/\r\n?|\n/)]
  const isText = lines.map((_, line) => line >= before)
  const rules: number[] = []
  const not = (from: number, to: number): void => void isText.fill(false, from + before, to + before)
  for (const { type, map, level } of tokens) {
    if (!map) continue
    if (NOT_TEXT.has(type)) not(map[0], map[1])
    if (type === 'hr' && level === 0) rules.push(map[0] + before)
  }
  const footnotes = env.sf.footnotes.map((one) => {
    not(one.from, one.to)
    return { ...one, from: one.from + before, to: one.to + before }
  })
  return { lines, isText, rules, footnotes }
}

/** What a block of a note is. `embed` is a paragraph of nothing but `![[…]]`, and not only of pictures. */
export type BlockType =
  | 'properties'
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'quote'
  | 'callout'
  | 'code'
  | 'math'
  | 'html'
  | 'table'
  | 'rule'
  | 'embed'
  | 'footnote'
  | 'definition'
  | 'comment'

export interface Block {
  type: BlockType
  /** Lines of the note from 0, its properties counted; `to` is the first one after it. No blank lines at the end. */
  from: number
  to: number
  /** In how many lists, quotes and callouts it stands. */
  depth: number
  /**
   * Of code the language (`mermaid`, '' where a fence names none, nothing when it is only indented),
   * of a callout its kind (`note`), of an embed the note or file of the first one (`Plan`, '' for this note).
   */
  info?: string
}

const BLOCK_TYPES: Readonly<Record<string, BlockType>> = {
  heading_open: 'heading',
  paragraph_open: 'paragraph',
  bullet_list_open: 'list',
  ordered_list_open: 'list',
  blockquote_open: 'quote',
  fence: 'code',
  code_block: 'code',
  sf_math_block: 'math',
  html_block: 'html',
  table_open: 'table',
  hr: 'rule',
  reference_definition: 'definition',
}

/** The language of a fence: the first word behind its marks. */
const languageOf = (fence: Token): string => fence.info.trim().split(/\s+/, 1)[0] ?? ''

/**
 * Every block of a note, in the order they begin and an outer one before those
 * in it: what the reading view makes of each line, for the editor to draw by.
 * The items of a list are none, and neither are the rows of a table.
 */
export function blocksOf(source: string): Block[] {
  const { body, bodyOffset } = parseFrontmatter(source)
  const before = countLines(source.slice(0, bodyOffset)) + (bodyOffset > 0 && source[bodyOffset - 1] !== '\n' ? 1 : 0)
  const env = makeEnv(NEUTRAL_CTX, 0, false)
  const shown = withoutComments(body)
  const tokens = parseBlocks(shown, env)
  const lines = shown.split(/\r\n?|\n/)
  const blocks: Block[] = before > 0 ? [{ type: 'properties', from: 0, to: before, depth: 0 }] : []
  const add = (type: BlockType, [from, to]: readonly [number, number], depth = 0, info?: string): void => {
    let end = to
    // The empty lines of a fence without an end are its own; a list or a footnote only looked past them.
    if (type !== 'code' && type !== 'math' && type !== 'comment') while (end > from + 1 && !lines[end - 1]?.trim()) end -= 1
    blocks.push({ type, from: from + before, to: end + before, depth, ...(info === undefined ? {} : { info }) })
  }

  let depth = 0
  tokens.forEach((token, i) => {
    const holds = /^(?:blockquote|bullet_list|ordered_list)_(open|close)$/.exec(token.type)?.[1]
    if (holds === 'close') depth -= 1
    const type = BLOCK_TYPES[token.type]
    if (type && token.map) {
      const callout = calloutMarker(tokens, i)
      const text = type === 'paragraph' ? tokens[i + 1]!.content.trimStart() : ''
      const embed = text.startsWith('![[') ? loneEmbed(getMd().parseInline(splitBlockId(text).text, makeEnv(NEUTRAL_CTX, 0, false))[0]?.children ?? []) : null
      if (callout) add('callout', token.map, depth, callout[1]!.toLowerCase())
      else if (embed) add('embed', token.map, depth, parseWikiTarget(embed.content).target)
      else add(type, token.map, depth, token.type === 'fence' ? languageOf(token) : undefined)
    }
    if (holds === 'open') depth += 1
  })
  for (const { from, to } of env.sf.footnotes) add('footnote', [from, to])
  for (const lines of commentLines(body, shown)) add('comment', lines)

  return blocks.sort((a, b) => a.from - b.from || b.to - a.to || a.depth - b.depth)
}

/** The lines, from 0, of the comments that have their lines for themselves. */
function commentLines(body: string, shown: string): [number, number][] {
  if (shown === body) return []
  const lines = shown.split('\n')
  const starts = [0]
  for (let at = body.indexOf('\n'); at !== -1; at = body.indexOf('\n', at + 1)) starts.push(at + 1)
  let line = 0
  const lineAt = (offset: number): number => {
    while (line + 1 < starts.length && starts[line + 1]! <= offset) line += 1
    return line
  }
  const found: [number, number][] = []
  for (const [start, end] of findComments(body)) {
    const from = lineAt(start)
    const to = lineAt(end - 1) + 1
    const last = found.at(-1)
    if (lines.slice(from, to).some((text) => dropGaps(text).trim() !== '')) continue
    // Two on one line are one block.
    if (last && from < last[1]) last[1] = Math.max(last[1], to)
    else found.push([from, to])
  }
  return found
}

/** The part of a note its `#Heading`, `#Heading#Below it` or `#^id` names. */
function partOf(body: string, part: string): BodySlice | null {
  const name = part.replace(/^#/, '')
  for (const one of [name, name.slice(name.lastIndexOf('#') + 1)]) {
    const slice = one.startsWith('^') ? extractBlock(body, one.slice(1)) : extractHeadingSection(body, one)
    if (slice.text !== '') return slice
  }
  return null
}

/** For one drawing its own lists: a piece of a page is drawn while the page is. */
function drawing(draw: () => string): string {
  const [before, coloured] = [own, inColour]
  ;[own, inColour] = [[], []]
  try {
    return draw()
  } finally {
    ;[own, inColour] = [before, coloured]
  }
}

/** Returns sanitized HTML. Never returns untrusted markup. */
export function renderMarkdown(source: string, ctx: RenderContext): string {
  Object.assign(embedsLeft, { count: MAX_EMBEDS, letters: MAX_EMBED_LETTERS })
  return drawing(() => renderNote(source, ctx))
}

function renderNote(source: string, ctx: RenderContext): string {
  const { frontmatter, body, bodyOffset } = parseFrontmatter(source)
  const lineOffset = countLines(source.slice(0, bodyOffset))
  const shown = withoutComments(body)
  const slice = ctx.part ? partOf(shown, ctx.part) : null
  if (slice) return finish(renderBody(slice.text, ctx, lineOffset + slice.line, shown), ctx.web)
  const whole = ctx.whole === undefined ? undefined : withoutComments(parseFrontmatter(ctx.whole).body)
  const html = renderBody(shown, ctx, lineOffset, whole)
  return finish((ctx.showProperties === false ? '' : renderFrontmatterTable(frontmatter)) + html, ctx.web)
}

/** Rendered HTML for a heading-anchored table of contents. */
export function renderInline(source: string): string {
  // No vault context here, so internal links render neutrally rather than
  // claiming every target is missing.
  const env = makeEnv(NEUTRAL_CTX, 0, false)
  return drawing(() => finish(getMd().renderInline(withoutComments(source), env)))
}
