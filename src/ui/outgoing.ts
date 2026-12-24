/**
 * SpaceLink — what a note leads to, and what it could.
 *
 * The names of all notes are put in one table, and the note is read once: at
 * each word that a name begins with, the table is asked. So what it costs grows
 * with the note, and next to nothing with the vault.
 */
import { resolveLinkTarget } from '../core/graph/index'
import { hideComments } from '../core/markdown/parse'
import { resolveFileTarget } from '../state/store'
import type { Note, NotePath, VaultFile, VaultIndex } from '../types'
import { linkMention, maskNonProse, mentionNames } from './BacklinksPanel'
import type { UnlinkedMention } from './BacklinksPanel'

/* ------------------------------------------------------------------ *
 * Links that are there
 * ------------------------------------------------------------------ */

export interface OutgoingLink {
  /** As it is written, without the part behind `#`. */
  target: string
  /** Where it leads; null: there is no such file. */
  path: NotePath | null
  /** How often it is there. */
  times: number
}

function decoded(url: string): string {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

/** Every place in the vault the note links to, once each, in the order they come in the note. */
export function outgoingLinks(note: Note, index: VaultIndex, files: readonly VaultFile[]): OutgoingLink[] {
  const found = new Map<string, OutgoingLink>()
  const written = [
    ...note.parsed.links.map(({ target, start }) => ({ target, start })),
    ...note.parsed.markdownLinks.flatMap(({ internal, url, start }) => (internal ? [{ target: decoded(url), start }] : [])),
  ].sort((a, b) => a.start - b.start)
  for (const { target: whole } of written) {
    const target = whole.split('#', 1)[0]!.trim()
    // A place in the note itself.
    if (target === '') continue
    const path = resolveLinkTarget(target, note.path, index) ?? resolveFileTarget(target, note.path, files)
    if (path === note.path) continue
    const key = path ?? `? ${target.toLowerCase()}`
    const link = found.get(key)
    if (link) link.times += 1
    else found.set(key, { target, path, times: 1 })
  }
  return [...found.values()]
}

/* ------------------------------------------------------------------ *
 * Names without a link
 * ------------------------------------------------------------------ */

/** Shorter ones are in every other sentence. */
const SHORTEST = 3

const WORD = /[\p{L}\p{N}_]+/uy
const WORD_CHAR = /[\p{L}\p{N}_]/u

export interface NameTable {
  /** Name in small letters -> the notes called so. */
  paths: ReadonlyMap<string, readonly NotePath[]>
  /**
   * The word a name begins with, or the sign -> how long such names are, the
   * longest first. A vault can have thousands that begin alike, but of few
   * lengths: so each is one look into `paths`, not a comparison with all.
   */
  lengths: ReadonlyMap<string, readonly number[]>
}

/** Small letters, each in its place: a few capitals are two characters as small ones. */
function small(text: string): string {
  const lower = text.toLowerCase()
  if (lower.length === text.length) return lower
  return Array.from(text, (one) => (one.toLowerCase().length === one.length ? one.toLowerCase() : one)).join('')
}

/** The word at `at`, or the one character there when it is none. */
function wordAt(text: string, at: number): string {
  WORD.lastIndex = at
  return WORD.exec(text)?.[0] ?? String.fromCodePoint(text.codePointAt(at)!)
}

export function namesOf(notes: ReadonlyMap<NotePath, Note>): NameTable {
  const paths = new Map<string, NotePath[]>()
  const lengths = new Map<string, Set<number>>()
  for (const [path, note] of notes) {
    for (const name of mentionNames(note)) {
      if (name.length < SHORTEST) continue
      const text = small(name)
      const same = paths.get(text)
      if (same) {
        same.push(path)
        continue
      }
      paths.set(text, [path])
      const first = wordAt(text, 0)
      const beside = lengths.get(first)
      if (beside) beside.add(text.length)
      else lengths.set(first, new Set([text.length]))
    }
  }
  return { paths, lengths: new Map([...lengths].map(([first, all]) => [first, [...all].sort((a, b) => b - a)])) }
}

const blank = (text: string): string => text.replace(/[^\n]/g, ' ')

/** The body with only what is prose left in it, each character in its place. */
function proseOf(note: Note): string {
  return maskNonProse(hideComments(note.parsed.body))
    .replace(/\$\$[^$]*\$\$/g, blank)
    .replace(/<[^<>\n]*>/g, blank)
    .replace(/\b[a-z][a-z\d+.-]*:\/\/\S+|\bwww\.\S+/gi, blank)
    .replace(/(^|[\s(])#[^\s#]+/g, blank)
}

export interface NamedNote {
  path: NotePath
  mentions: UnlinkedMention[]
}

/** The notes that `note` names in its text without a link to them anywhere, in the order it names them. */
export function namesWithoutLink(note: Note, table: NameTable, linked: ReadonlySet<NotePath>, index: VaultIndex): NamedNote[] {
  const text = small(proseOf(note))
  const { content, path: here } = note
  const { bodyOffset } = note.parsed
  const found = new Map<NotePath, NamedNote>()

  /** Which of those with this name: the one a link with it would lead to. */
  const chosen = (name: string, paths: readonly NotePath[]): NotePath | null => {
    const others = paths.filter((path) => path !== here)
    if (others.length < 2) return others[0] ?? null
    const first = resolveLinkTarget(name, here, index)
    return first !== null && others.includes(first) ? first : others[0]!
  }

  for (let at = 0; at < text.length; ) {
    const character = text[at]!
    if (character === ' ' || character === '\n' || character === '\t') {
      at += 1
      continue
    }
    const word = wordAt(text, at)
    const isWord = WORD_CHAR.test(word)
    let next = at + word.length
    for (const length of table.lengths.get(word) ?? []) {
      const end = at + length
      const name = text.slice(at, end)
      const paths = table.paths.get(name)
      if (!paths || (WORD_CHAR.test(text[end - 1]!) && end < text.length && WORD_CHAR.test(text[end]!))) continue
      // The longest one has the words, linked already or not.
      next = Math.max(next, end)
      const path = chosen(name, paths)
      if (path === null || linked.has(path)) break
      const start = bodyOffset + at
      const lineStart = content.lastIndexOf('\n', start - 1) + 1
      const lineEnd = content.indexOf('\n', start)
      const raw = content.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
      const lead = raw.length - raw.trimStart().length
      let one = found.get(path)
      if (!one) found.set(path, (one = { path, mentions: [] }))
      one.mentions.push({
        start,
        end: bodyOffset + end,
        text: content.slice(start, bodyOffset + end),
        line: 0,
        context: raw.trim(),
        contextStart: Math.max(0, start - lineStart - lead),
      })
      break
    }
    // Behind a sign a word may begin; behind a word it may not.
    at = isWord ? next : Math.max(next, at + 1)
  }

  // Counted at the end, and once: most notes have few.
  const all = [...found.values()].flatMap((one) => one.mentions).sort((a, b) => a.start - b.start)
  let line = 1
  let counted = 0
  for (const mention of all) {
    for (let i = content.indexOf('\n', counted); i !== -1 && i < mention.start; i = content.indexOf('\n', i + 1)) {
      line += 1
      counted = i + 1
    }
    mention.line = line
  }
  return [...found.values()]
}

/** How a link in the note `from` names `path`: by its name alone where that finds it. */
export function shortestTarget(path: NotePath, from: NotePath, index: VaultIndex): string {
  const whole = path.replace(/\.md$/i, '')
  const name = whole.slice(whole.lastIndexOf('/') + 1)
  return [name, whole].find((target) => resolveLinkTarget(target, from, index) === path) ?? path
}

/** `content` with a link at each of `mentions`; null when it does not say there what it did. */
export function linkMentions(content: string, mentions: readonly UnlinkedMention[], target: string): string | null {
  let next: string | null = content
  // From the end, so that the places before stay where they are.
  for (const mention of [...mentions].sort((a, b) => b.start - a.start)) {
    next = linkMention(next, mention, target)
    if (next === null) return null
  }
  return next
}
