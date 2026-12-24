/**
 * Links that very likely had a target.
 *
 * `[[A note I mean to write]]` is how people work here, so a link to nowhere is
 * no fault. It is one when the note is there and its heading is not, when a file
 * is shown that is not there, or when one note has the same name but for a slip.
 */
import type { LinkEdge, Note, NotePath, VaultIndex, WikiLink } from '../../types'
import { cleanTarget, resolveLinkTarget } from '../graph/index'
import { pathIn } from '../graph/paths'
import { slugifyHeading } from '../markdown/parse'
import { displayName, mimeTypeOf } from '../vault/paths'

/** Whether the file an embed names is there: the app's own way to find one, from the note it stands in. */
export type HasFile = (target: string, from: NotePath) => boolean

export interface BrokenLink {
  path: NotePath
  link: WikiLink
  why: 'file' | 'heading' | 'name'
  /** The note it leads to, or the one that was meant. */
  to: NotePath | null
  /** What the link has to say instead, between its brackets; null when that cannot be told. */
  instead: string | null
}

/** The links of a note that name a heading, or show a file. */
export function telling(note: Note): WikiLink[] {
  return note.parsed.links.filter((link) => link.heading !== undefined || (link.embed && isFile(link.target)))
}

/** `v1.2 plan` has a dot and is a note; only an extension the app knows makes a file. */
function isFile(target: string): boolean {
  const name = cleanTarget(target)
  return !/\.(?:md|markdown)$/i.test(name) && mimeTypeOf(name) !== 'application/octet-stream'
}

export function brokenIn(
  note: Note,
  links: readonly WikiLink[],
  notes: ReadonlyMap<NotePath, Note>,
  index: VaultIndex,
  hasFile: HasFile | undefined,
): BrokenLink[] {
  const found: BrokenLink[] = []
  for (const link of links) {
    if (link.embed && isFile(link.target)) {
      if (hasFile && !hasFile(pathIn(link.target), note.path)) {
        found.push({ path: note.path, link, why: 'file', to: null, instead: null })
      }
      continue
    }
    const to = resolveLinkTarget(link.target, note.path, index)
    const there = to === null ? undefined : notes.get(to)
    if (!there || !link.heading) continue
    // `[[Note#Part#Section]]` goes by its last heading.
    const wanted = slugifyHeading(link.heading.split('#').at(-1)!)
    const whole = slugifyHeading(link.heading)
    if (wanted === '') continue
    // Several headings of one text have a number behind their slug, and are all meant by the text.
    const slugs = new Set(there.parsed.headings.flatMap(({ slug, text }) => [slug, slugifyHeading(text)]))
    if (slugs.has(wanted) || slugs.has(whole)) continue
    const near = there.parsed.headings.filter(({ text }) => isSlip(link.heading!, text))
    const instead = near.length === 1 && !/[[\]|#^]/.test(near[0]!.text) ? `${link.target}#${near[0]!.text}` : null
    found.push({ path: note.path, link, why: 'heading', to: there.path, instead })
  }
  return found
}

const squeezed = (name: string): string => name.toLowerCase().replace(/[\s_-]+/g, '')

/** The part of a target that is a name, without the folders before it. */
const lastOf = (target: string): string => target.slice(target.lastIndexOf('/') + 1).replace(/\.md$/i, '')

/** From these lengths of a word on, one letter more and one other letter are a slip. `Andre` and `Andri` are two people. */
const LONG_FOR_MORE = 6
const LONG_FOR_OTHER = 8

/**
 * Whether two names are one with a slip in it: the same but for case, spaces,
 * `-` and `_`, two letters changed about, a letter doubled or not, an `s` at the
 * end, or one letter in a long word. Never the first letter, where Indonesian
 * makes other words (`menulis`, `penulis`), and never a digit: `Week 51`.
 */
export function isSlip(written: string, name: string): boolean {
  const [a, b] = [squeezed(written), squeezed(name)]
  if (a === '' || b === '') return false
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5 || a[0] !== b[0]) return false
  let at = 0
  while (a[at] === b[at]) at += 1
  let end = 0
  while (end < Math.min(a.length, b.length) - at && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  const [x, y] = [a.slice(at, a.length - end), b.slice(at, b.length - end)]
  if (/[^\p{L}]/u.test(x + y)) return false
  if ((x || y) === 's' && x.length + y.length === 1 && end === 0) return true
  if (Math.min(a.length, b.length) < 6) return false
  if (x.length === 2 && y.length === 2) return x[0] === y[1] && x[1] === y[0]
  if (x.length + y.length > 2) return false
  const one = x || y
  if (x === '' || y === '') {
    const [longer, place] = x === '' ? [b, at] : [a, at]
    if (longer[place - 1] === one || longer[place + 1] === one) return true
  }
  // The word it is in, in either name: `Plan A` and `Plan B` differ in one letter as well.
  return Math.min(wordAt(written, at).length, wordAt(name, at).length) >= (x === '' || y === '' ? LONG_FOR_MORE : LONG_FOR_OTHER)
}

/** The word that holds the letter `at` of the squeezed name. */
function wordAt(name: string, at: number): string {
  let left = at
  for (const word of name.split(/[\s_-]+/)) {
    if (left <= word.length) return word
    left -= word.length
  }
  return ''
}

/** The word of `written` in which it differs from `name`. */
function wrongWord(written: string, name: string): string {
  const [a, b] = [squeezed(written), squeezed(name)]
  let at = 0
  while (at < a.length && a[at] === b[at]) at += 1
  return wordAt(written, at).toLowerCase()
}

/**
 * Which of these words the notes use more than the once in the link. That word is
 * no slip, however near it comes to another: `Contact` beside a note
 * `Contract`.
 */
function* inUse(words: ReadonlySet<string>, notes: ReadonlyMap<NotePath, Note>): Generator<undefined, Set<string>> {
  const used = new Set<string>()
  if (words.size === 0) return used
  const once = new Set<string>()
  const each = [...words].map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('|')
  const any = new RegExp(`(?<![\\p{L}\\p{N}])(?:${each})(?![\\p{L}\\p{N}])`, 'giu')
  for (const { content } of notes.values()) {
    for (const [word] of content.matchAll(any)) {
      const small = word.toLowerCase()
      if (once.has(small)) used.add(small)
      once.add(small)
    }
    yield
  }
  return used
}

/** More links to nowhere than any vault has; of the rest nothing is said. */
const TARGETS = 5_000
/** Names that are held against each other, in all. */
const COMPARED = 200_000
/** Slips that are looked up in the notes: each word makes that slower. */
const LOOKED_UP = 200

/** Of a name that is written wrong all over, the links that are shown. */
const EDGES = 20

/** `[[Greenhouses]]` in `Greenhouse`: that is another note, or will be one. */
function isPlural(written: string, name: string): boolean {
  const [a, b] = [squeezed(lastOf(cleanTarget(written))), squeezed(name)]
  return a === `${b}s` || b === `${a}s`
}

/** Links to a name that is there but for a slip. In steps, as the words of a slip are looked up in all notes. */
export function* nearMisses(notes: ReadonlyMap<NotePath, Note>, index: VaultIndex): Generator<undefined, BrokenLink[]> {
  if (index.unresolved.size === 0) return []

  const same = new Map<string, NotePath[]>()
  const alike = new Map<string, NotePath[]>()
  const push = (into: Map<string, NotePath[]>, key: string, path: NotePath): void => {
    const paths = into.get(key)
    if (paths) paths.push(path)
    else into.set(key, [path])
  }
  for (const path of notes.keys()) {
    const name = squeezed(displayName(path))
    push(same, name, path)
    if (name.length >= 5) push(alike, `${name[0]} ${name.length}`, path)
  }

  yield
  const meant: { edges: readonly LinkEdge[]; to: NotePath; slip: string | null }[] = []
  let left = COMPARED
  let slips = 0
  for (const edges of [...index.unresolved.values()].slice(0, TARGETS)) {
    const written = lastOf(cleanTarget(edges[0]!.targetText))
    const name = squeezed(written)
    if (name === '') continue
    const equal = same.get(name)
    if (equal) {
      if (equal.length === 1) meant.push({ edges, to: equal[0]!, slip: null })
      continue
    }
    // With a letter that differs, a name that is written twice is a note somebody means to write.
    if (name.length < 5 || edges.length > 1 || slips >= LOOKED_UP) continue
    const near = [-1, 0, 1].flatMap((by) => alike.get(`${name[0]} ${name.length + by}`) ?? [])
    left -= near.length
    if (left < 0) break
    const alone = near.filter((path) => isSlip(written, displayName(path)))
    if (alone.length !== 1) continue
    slips += 1
    meant.push({ edges, to: alone[0]!, slip: wrongWord(written, displayName(alone[0]!)) })
  }

  yield
  const used = yield* inUse(new Set(meant.flatMap(({ slip }) => slip ?? [])), notes)
  const found: BrokenLink[] = []
  for (const { edges, to, slip } of meant) {
    if (slip !== null && used.has(slip)) continue
    for (const edge of edges.slice(0, EDGES)) {
      const note = notes.get(edge.from)
      const link = note?.parsed.links.find((one) => one.line === edge.line && one.target === edge.targetText)
      if (!note || !link || (note.path === to && isPlural(edge.targetText, note.name))) continue
      found.push({ path: note.path, link, why: 'name', to, instead: nameFor(to, index, note.path) })
    }
  }
  return found
}

/** How a link in the note `from` names the note `to`: by its name when that leads there. */
function nameFor(to: NotePath, index: VaultIndex, from: NotePath): string | null {
  const name = displayName(to)
  const target = resolveLinkTarget(name, from, index) === to ? name : to.replace(/\.md$/i, '')
  return /[[\]|#^]/.test(target) ? null : target
}

/** The link with what it has to say instead; its heading, block and alias stay. */
export function mended({ link, why, instead }: BrokenLink): string | null {
  if (instead === null) return null
  const rest = /^!?\[\[[^#^|\]]*(.*)\]\]$/s.exec(link.raw)?.[1] ?? ''
  const alias = rest.includes('|') ? rest.slice(rest.indexOf('|')) : ''
  return `${link.embed ? '!' : ''}[[${instead}${why === 'heading' ? alias : rest}]]`
}
