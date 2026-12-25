/**
 * SpaceLink — what other apps write, as SpaceLink and most others read it: old
 * names of properties, marks, tags of several words, to-dos, and links that hold
 * only the number a note begins with.
 *
 * Only a few letters are changed, each where it stands. What is in code, maths,
 * HTML, a comment or an address is left alone, and so is all that could be meant
 * another way. Whatever is changed is not found a second time.
 */
import type { NotePath } from '../../types'
import { editProperty, editPropertyName } from '../markdown/frontmatter'
import type { PropertyValue } from '../markdown/frontmatter'
import { backtickRuns, extractTags, extractWikiLinks, findAddresses, GAP, getContext, parseFrontmatter } from '../markdown/parse'
import { blocksOf, renderMarkdown } from '../markdown/render'
import { baseName } from '../vault/paths'

export const KINDS = ['properties', 'marks', 'tags', 'todo', 'names'] as const
export type Kind = (typeof KINDS)[number]

/** One change: what stands there and what will, short enough to be shown. */
export interface Found {
  kind: Kind
  /** From 1. */
  line: number
  before: string
  after: string
}

/** What the notes of the vault are called. */
export interface Names {
  /** Whether a note is called so. */
  has(name: string): boolean
  /** The name of the only note that begins with this number. */
  startingWith(number: string): string | undefined
}

export function longNames(paths: Iterable<NotePath>): Names {
  const names = new Set<string>()
  const byNumber = new Map<string, string | null>()
  for (const path of paths) {
    const name = baseName(path).replace(/\.md$/i, '')
    names.add(name.toLowerCase())
    const number = /^\d{8,17}(?=\D)/.exec(name)?.[0]
    if (number !== undefined) byNumber.set(number, byNumber.has(number) ? null : name)
  }
  return {
    has: (name) => names.has(name.toLowerCase()),
    startingWith: (number) => byNumber.get(number) ?? undefined,
  }
}

/** Whether it is worth reading the note: most hold nothing of all this. */
export const mayHave = (text: string): boolean =>
  /\^\^\S|::[^\s:]|#\[\[|#[^\s#][^\n#]* [^\n#]*[^\s#]#|\{\{(?:\[\[)?(?:TODO|DONE)|\[\[\d{8}/.test(text) || /^(?:alias|tag|cssclass)[ \t]*:/m.test(text)

/* ---- properties ----------------------------------------------------------- */

const OLD_KEYS = [
  { from: 'alias', to: 'aliases', split: /,/ },
  { from: 'tag', to: 'tags', split: /[,\s]+/ },
  { from: 'cssclass', to: 'cssclasses', split: /[,\s]+/ },
] as const

const wordsOf = (value: string, split: RegExp, isTag: boolean): string[] =>
  value.split(split).map((part) => (isTag ? part.trim().replace(/^#/, '') : part.trim())).filter((part) => part !== '')

const hasKey = (text: string, key: string): boolean => new RegExp(`^["']?${key}["']?[ \\t]*:`, 'm').test(parseFrontmatter(text).raw)

/** The new names, each with a list, which is what the new names stand for. */
function convertProperties(text: string): { text: string; found: Found[] } {
  let out = text
  const found: Found[] = []
  for (const { from, to, split } of OLD_KEYS) {
    // `hasProperty` says of `tag` that it is `tags` already.
    if (!hasKey(out, from) || hasKey(out, to)) continue
    const value = (parseFrontmatter(out).frontmatter as Record<string, unknown>)[from]
    const isList = Array.isArray(value) && value.every((one) => one === null || typeof one !== 'object')
    if (!isList && value !== null && typeof value === 'object') continue
    const words = isList || value === null || value === undefined ? null : wordsOf(String(value), split, from === 'tag')
    // First the list: by its new name, `a, b` is read as one already.
    const listed = words === null ? { source: out } : editProperty(out, from, words as PropertyValue)
    const edited = listed.refused === undefined ? editPropertyName(listed.source, from, to) : listed
    if (edited.refused !== undefined || edited.source === out) continue
    const line = out.split('\n').findIndex((one) => new RegExp(`^["']?${from}["']?[ \\t]*:`).test(one)) + 1
    const shown = (words ?? (isList ? (value as unknown[]) : [])).map(String).join(', ')
    found.push({ kind: 'properties', line, before: `${from}: ${words === null ? shown : String(value)}`.trimEnd(), after: `${to}: ${shown}`.trimEnd() })
    out = edited.source
  }
  return { text: out, found }
}

/* ---- the text --------------------------------------------------------------- */

interface Edit {
  start: number
  end: number
  text: string
  /** What is said of it. The second half of a mark says nothing. */
  shown?: Omit<Found, 'line'>
}

/** Blocks in which every sign is only itself. */
const CLOSED = new Set(['properties', 'code', 'math', 'html', 'comment'])

const blank = (text: string): string => text.replace(/[^\n]/g, '\0')

/** Code in a line, once the blocks are covered: a mark in one of those begins nothing outside. */
function coverCode(text: string, cover: (from: number, to: number) => void): void {
  const closing = backtickRuns(text)
  const run = /\\[^]|`+/g
  for (let found = run.exec(text); found; found = run.exec(text)) {
    if (found[0][0] === '\\') continue
    const end = closing(run.lastIndex, found[0].length)
    if (end === -1 || /\0|\n[ \t>]*\n/.test(text.slice(found.index, end))) continue
    run.lastIndex = end + found[0].length
    cover(found.index, run.lastIndex)
  }
}

/**
 * The body, letter for letter, with a `\0` for each that is in code, maths, HTML
 * or a comment; in `prose` also for those in links and addresses.
 */
function openText(source: string, body: string, bodyOffset: number): { mask: string; prose: string } {
  const context = getContext(body)
  const chars = [...context.mask.split('')]
  const cover = (from: number, to: number): void => {
    for (let at = from; at < to; at += 1) if (chars[at] !== '\n') chars[at] = '\0'
  }
  for (let at = 0; at < body.length; at += 1) if (chars[at] !== body[at] || chars[at] === GAP) cover(at, at + 1)
  const starts = [0]
  for (let at = source.indexOf('\n'); at !== -1; at = source.indexOf('\n', at + 1)) starts.push(at + 1)
  for (const { type, from, to } of blocksOf(source)) {
    if (CLOSED.has(type)) cover(Math.max(0, (starts[from] ?? source.length) - bodyOffset), (starts[to] ?? source.length) - bodyOffset)
  }
  coverCode(chars.join(''), cover)
  // Maths in a line; that of several is covered above. Two prices are taken for it as well.
  const mask = chars.join('').replace(/\$(?:[^$\n]|\n(?![ \t]*\n))*\$/g, blank)
  let prose = mask.replace(/<\/?[a-z][^<>\n]*>/gi, blank).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s<>\0]+/gi, blank)
  for (const { start, end } of extractWikiLinks(body, 0)) prose = prose.slice(0, start) + blank(prose.slice(start, end)) + prose.slice(end)
  for (const { textEnd, end } of findAddresses(context, true)) prose = prose.slice(0, textEnd) + blank(prose.slice(textEnd, end)) + prose.slice(end)
  return { mask, prose }
}

const isEscaped = (text: string, at: number): boolean => (/\\*$/.exec(text.slice(Math.max(0, at - 20), at))![0].length & 1) === 1

const MARKS = [
  /(?<![\p{L}\p{N}^])\^\^(?![\s^])([^\n^|]*[^\s^|])\^\^(?![\p{L}\p{N}^])/gu,
  // Not `std::string::npos`, and not the fields some write as `due:: today`.
  /(?<![\p{L}\p{N}:])::(?![\s:])([^\n|]*?[^\s:|])::(?![\p{L}\p{N}:])/gu,
]

/** Whether `at` stands in a mark that is written the new way. */
const isMarked = (text: string, at: number): boolean => (text.slice(text.lastIndexOf('\n', at - 1) + 1, at).split('==').length & 1) === 0

function marksIn(body: string, prose: string): Edit[] {
  const taken: [number, number][] = []
  const edits: Edit[] = []
  for (const mark of MARKS) {
    mark.lastIndex = 0
    for (let found = mark.exec(prose); found; found = mark.exec(prose)) {
      const { index } = found
      const end = index + found[0].length
      const inner = body.slice(index + 2, end - 2)
      // With letters in it, and none of the signs it is going to be written with.
      const isNone = isEscaped(prose, index) || inner.includes('==') || !/[\p{L}\p{N}]/u.test(inner) || isMarked(body, index)
      if (isNone || taken.some(([from, to]) => index < to && from < end)) {
        // Its end may be the beginning of one that is.
        mark.lastIndex = index + 2
        continue
      }
      taken.push([index, end])
      edits.push(
        { start: index, end: index + 2, text: '==', shown: { kind: 'marks', before: body.slice(index, end), after: `==${inner}==` } },
        { start: end - 2, end, text: '==' },
      )
    }
  }
  return edits
}

const BEFORE_TAG = '(?<!\\]\\()(?<![\\p{L}\\p{N}/\\\\.\\-&=?%#\\0])'
const BEHIND_TAG = '(?![\\p{L}\\p{N}_/#-])'
/** `#[[some words]]` */
const LINKED_TAG = new RegExp(`${BEFORE_TAG}#\\[\\[([^[\\]\\n|#]+)\\]\\]${BEHIND_TAG}`, 'gu')
/** `#some words#`, up to five. */
const WORDS_TAG = new RegExp(`${BEFORE_TAG}#([\\p{L}\\p{N}_/-]+(?: [\\p{L}\\p{N}_/-]+){1,4})#${BEHIND_TAG}`, 'gu')
const BEGINS_WITH_WORDS = new RegExp(`^${WORDS_TAG.source}`, 'u')

function tagsIn(mask: string, prose: string, names: Names): Edit[] {
  const edit = (index: number, before: string, words: string): Edit[] => {
    // In brackets that are not closed: a part of something nobody can read.
    const line = mask.slice(mask.lastIndexOf('\n', index - 1) + 1, index)
    if (index > 0 && line.lastIndexOf('[[') > line.lastIndexOf(']]')) return []
    const tag = words.trim().replace(/\s+/g, '-')
    const text = `#${tag}`
    // The parser says what a tag is. A tag of one word stays one if it was one.
    if (extractTags(text, 0)[0]?.tag !== tag) return []
    return [{ start: index, end: index + before.length, text, shown: { kind: 'tags', before, after: text } }]
  }
  return [
    // A note of that name is what it leads to now, and that is not taken away.
    ...[...mask.matchAll(LINKED_TAG)].flatMap(({ index, 0: all, 1: words }) => (names.has(words!.trim()) ? [] : edit(index, all, words!))),
    ...[...prose.matchAll(WORDS_TAG)].flatMap(({ index, 0: all, 1: words }) => (/^\p{N}+ /u.test(words!) ? [] : edit(index, all, words!))),
    // `#[[a b]] c#` would become `#a-b c#`, which reads as a tag of two words.
  ].filter(({ text, end }) => !BEGINS_WITH_WORDS.test(text + mask.slice(end, end + LONGEST)))
}

/** More than this is not shown, and no tag is as long. */
const LONGEST = 120

const TODO = /^((?:[ \t]*>)*[ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+)?\{\{(?:\[\[(TODO|DONE)\]\]|(TODO|DONE))\}\}[ \t]*/gm

const todosIn = (body: string, mask: string): Edit[] =>
  [...mask.matchAll(TODO)].map(({ index, 0: all, 1: lead = '', 2: bullet, 3: linked, 4: bare }) => {
    const start = index + lead.length + (bullet ?? '').length
    const text = `${bullet === undefined ? '- ' : ''}[${(linked ?? bare) === 'DONE' ? 'x' : ' '}] `
    const end = index + all.length
    const rest = body.slice(end, (body.indexOf('\n', end) + body.length + 1) % (body.length + 1) || undefined).trimEnd()
    return { start, end, text, shown: { kind: 'todo', before: body.slice(start, end) + rest, after: text + rest } }
  })

function namesIn(body: string, mask: string, names: Names): Edit[] {
  return extractWikiLinks(body, 0).flatMap(({ target, start, end, raw }): Edit[] => {
    if (!/^\d{8,17}$/.test(target) || mask[start] === '\0' || mask.slice(start, end) !== raw || names.has(target)) return []
    const name = names.startingWith(target)
    if (name === undefined || /[[\]|#^\\]/.test(name)) return []
    const at = start + raw.indexOf(target)
    return [{ start: at, end: at + target.length, text: name, shown: { kind: 'names', before: raw, after: raw.replace(target, () => name) } }]
  })
}

const short = (text: string): string => (text.length > LONGEST ? `${text.slice(0, LONGEST)}\u2026` : text)

/** The code and the formulas a reader sees. */
const fixedIn = (source: string): string =>
  JSON.stringify(renderMarkdown(source, READER).match(/<code[^>]*>[^]*?<\/code>|<(span|div) class="math[^]*?<\/\1>/g) ?? [])
const READER = { currentPath: '', resolveLink: () => null, math: 'source', web: false, showProperties: false } as const

/** The note with these kinds of old writing made new, and what that changes. */
export function convert(source: string, kinds: ReadonlySet<Kind>, names: Names): { text: string; found: Found[] } {
  const done = convertAll(source, kinds, names)
  // The last word is the reading view's, which knows more than what is looked for here. A line that
  // becomes a list also takes the code below it in, which is then code no more.
  if (done.found.length === 0 || fixedIn(done.text) === fixedIn(source)) return done
  return kinds.has('todo') ? convert(source, new Set([...kinds].filter((kind) => kind !== 'todo')), names) : { text: source, found: [] }
}

function convertAll(source: string, kinds: ReadonlySet<Kind>, names: Names): { text: string; found: Found[] } {
  if (!mayHave(source)) return { text: source, found: [] }
  const { text, found } = kinds.has('properties') ? convertProperties(source) : { text: source, found: [] }
  const { body, bodyOffset } = parseFrontmatter(text)
  const { mask, prose } = openText(text, body, bodyOffset)
  const edits = [
    ...(kinds.has('todo') ? todosIn(body, mask) : []),
    ...(kinds.has('marks') ? marksIn(body, prose) : []),
    ...(kinds.has('tags') ? tagsIn(mask, prose, names) : []),
    ...(kinds.has('names') ? namesIn(body, mask, names) : []),
  ].sort((a, b) => a.start - b.start)

  let out = text.slice(0, bodyOffset)
  let kept = 0
  let line = 1 + (source.slice(0, source.length - body.length).match(/\n/g)?.length ?? 0)
  for (const { start, end, text: written, shown } of edits) {
    const between = body.slice(kept, start)
    line += between.match(/\n/g)?.length ?? 0
    out += between + written
    kept = end
    if (shown) found.push({ kind: shown.kind, line, before: short(shown.before), after: short(shown.after) })
  }
  return { text: out + body.slice(kept), found }
}
