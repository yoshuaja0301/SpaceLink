/**
 * `Review.md`: what AI apps filed, and everything that was settled.
 *
 * It is an ordinary note, and people may write in it. So only this counts: a
 * list item with a checkbox that ends in ` ^` and an id. Ticked anywhere it is
 * settled; unticked with a verdict it is shown. Headings, order and all other
 * text are free, and stay as they are when a line is added.
 */
import type { Note, NotePath, VaultIndex } from '../../types'
import { resolveLinkTarget } from '../graph/index'
import { pathIn } from '../graph/paths'
import type { TextEdit } from '../tasks'
import { comparePaths, displayName } from '../vault/paths'
import { quoteOf } from './blocks'
import { dayAt } from './dates'
import type { Finding, Place, Verdict } from './types'

export interface Entry {
  id: string
  /** From 1. */
  line: number
  isTicked: boolean
  /** The AI app that wrote it; null for the person. */
  by: string | null
  verdict: Verdict | null
  /** What it says, without the links at its end. */
  why: string
  /** Targets of links, in order. */
  links: string[]
}

export interface Review {
  entries: Entry[]
  /** What is not shown: ids of ticked lines. */
  settled: ReadonlySet<string>
  /** Of these, the ones an AI app judged fine and the person has not looked at. */
  fine: ReadonlyMap<string, string>
}

/** One finding. */
export const ENTRY = /^\s*[-*+] \[([ xX])\] (.*) \^([rp]-[0-9a-f]{16})\s*$/
const WHEN = /^\d{4}-\d\d-\d\d(?: \(([^()]+)\))?(:)? ?/
const LINK = /\[\[([^[\]|\n]*)(?:\|[^[\]\n]*)?\]\]/g

/** More lines than this no person and no AI app has written. */
const LINES = 50_000

/** `text` without the links at its end. From the end on, as a search from the start tries every link of a line full of them. */
function withoutLinks(text: string): string {
  let said = text.trim()
  while (said.endsWith(']]')) {
    const start = said.lastIndexOf('[[')
    if (start === -1 || /[[\]]/.test(said.slice(start + 2, -2))) break
    said = said.slice(0, start).trimEnd()
  }
  return said
}

export function readReview(content: string): Review {
  const entries: Entry[] = []
  for (const [nth, line] of content.split('\n', LINES).entries()) {
    const found = line.length > 5_000 ? null : ENTRY.exec(line)
    if (!found) continue
    const said = found[2]!
    const when = WHEN.exec(said)
    const text = said.slice(when?.[0].length ?? 0)
    const verdict = /^(contradiction|outdated): ?/.exec(text)
    entries.push({
      id: found[3]!,
      line: nth + 1,
      isTicked: found[1] !== ' ',
      by: when?.[1] ?? null,
      verdict: (verdict?.[1] as Verdict | undefined) ?? null,
      why: withoutLinks(text.slice(verdict?.[0].length ?? 0)),
      links: [...text.matchAll(LINK)].map((link) => pathIn(link[1]!)).filter((target) => target !== ''),
    })
  }
  const settled = new Set(entries.filter(({ isTicked }) => isTicked).map(({ id }) => id))
  const fine = entries.filter(({ isTicked, by, verdict }) => isTicked && by !== null && verdict === null)
  return { entries, settled, fine: new Map(fine.map(({ id, by }) => [id, by!])) }
}

/**
 * The review note: the one in the memory folder, else the first that is one.
 * `type: review` alone does not make it one. People review books, and what is
 * settled here would be written into the first of these.
 */
export function reviewNote(notes: ReadonlyMap<NotePath, Note>, folder: string): Note | null {
  const usual = notes.get(reviewPath(folder))
  if (usual) return usual
  const others = [...notes.values()].filter(
    ({ parsed, name, content }) =>
      String(parsed.frontmatter.type ?? '').toLowerCase() === 'review' &&
      (name.toLowerCase() === 'review' || content.split('\n', LINES).some((line) => line.length < 5_000 && ENTRY.test(line))),
  )
  return others.sort((a, b) => comparePaths(a.path, b.path))[0] ?? null
}

/** Where a new one goes. */
export const reviewPath = (folder: string): NotePath => (folder === '' ? 'Review.md' : `${folder}/Review.md`)

/**
 * The notes a line names; null when one of them is not there. It was deleted, or
 * is hidden from this person: then what the line says of it is not shown either.
 */
export function pathsOf(links: readonly string[], from: NotePath, index: VaultIndex): NotePath[] | null {
  const paths = links.flatMap((target) => resolveLinkTarget(target, from, index) ?? [])
  return paths.length < links.length ? null : [...new Set(paths)]
}

/** The findings AI apps filed that are not settled. */
export function filed({ entries, settled }: Review, from: NotePath, index: VaultIndex): Finding[] {
  const found = new Map<string, Finding>()
  for (const { id, verdict, by, why, links } of entries) {
    if (verdict === null || settled.has(id) || found.has(id) ) continue
    const paths = pathsOf(links, from, index)
    if (paths === null) continue
    const places: Place[] = paths.slice(0, 4).map((path) => ({ path, line: 1, quote: '' }))
    const text = quoteOf(why) || (verdict === 'outdated' ? 'One of these is out of date.' : 'These contradict each other.')
    found.set(id, { id, rule: verdict, by: by ?? 'An AI app', text, places, names: paths.slice(4) })
  }
  return [...found.values()]
}

/** The start of a review note. */
export const NEW_REVIEW = `---
type: review
---
# Review

Ticked lines are settled and will not be shown again. SpaceLink adds to this note; you may edit it.
`

const DISMISSED = '## Dismissed'

/** What a link cannot hold ends it: such a note is named without one. */
export const linkTo = (path: NotePath): string => {
  const name = path.replace(/\.md$/i, '')
  return /[[\]|#^\r\n]/.test(name) ? `"${displayName(path).replace(/[[\]^\r\n]/g, ' ')}"` : `[[${name}]]`
}

const pad = (value: number): string => String(value).padStart(2, '0')

function lineFor(finding: Finding, now: number): string {
  const { year, month, day } = dayAt(now)
  const places = [...new Set(finding.places.map(({ path }) => path))].map(linkTo)
  return `- [x] ${year}-${pad(month)}-${pad(day)}: ${finding.rule}${places.length > 0 ? ` in ${places.join(' ')}` : ''} ^${finding.id}`
}

const endingOf = (text: string): string => (/^[^\n]*\r\n/.test(text) ? '\r\n' : '\n')

/** `text` with the lines of the entry `id` changed by `change`; null takes a line away. */
function withEntries(text: string, id: string, change: (line: string) => string | null): string {
  const lines = text.split('\n')
  const kept = lines.flatMap((line) => {
    const own = line.endsWith('\r') ? line.slice(0, -1) : line
    if (own.length > 5_000 || ENTRY.exec(own)?.[3] !== id) return [line]
    const next = change(own)
    return next === null ? [] : [next + line.slice(own.length)]
  })
  return kept.join('\n')
}

const mark = (line: string, sign: 'x' | ' '): string => line.replace(/\[[ xX]\]/, `[${sign}]`)

/**
 * Settles a finding: its line is ticked, or one is added. For `changeNote`, and
 * for a note that is not there yet with `NEW_REVIEW` as its text.
 */
export function dismiss(finding: Finding, now: number): TextEdit {
  return (text) => {
    const { entries, settled } = readReview(text.replaceAll('\r\n', '\n'))
    if (settled.has(finding.id)) return null
    if (entries.some(({ id }) => id === finding.id)) return withEntries(text, finding.id, (line) => mark(line, 'x'))
    return addUnder(text, DISMISSED, lineFor(finding, now))
  }
}

/** Shows a finding again: the line that settled it is taken away, or unticked when an AI app wrote it. */
export function showAgain(id: string): TextEdit {
  return (text) => {
    const next = withEntries(text, id, (line) => {
      const [entry] = readReview(line).entries
      return entry!.by === null && entry!.verdict === null ? null : mark(line, ' ')
    })
    return next === text ? null : next
  }
}

/**
 * `text` with a line at the end of the section `heading`, which is made when it
 * is missing. Without a heading it goes to the end.
 */
export function addUnder(text: string, heading: string | null, line: string): string {
  const ending = endingOf(text)
  const lines = text.split(/\r?\n/)
  const from = heading === null ? -1 : lines.findIndex((one) => one.trimEnd().toLowerCase() === heading.toLowerCase())
  if (from === -1) {
    const above = text.trimEnd()
    const title = heading === null ? '' : `${heading}${ending}${ending}`
    return `${above}${above === '' ? '' : ending + ending}${title}${line}${ending}`
  }
  const next = lines.findIndex((one, at) => at > from && /^#{1,2} /.test(one))
  let at = next === -1 ? lines.length : next
  while (at > from + 1 && lines[at - 1]!.trim() === '') at -= 1
  // Cut out of the text itself: a note may mix its line ends, and the rest stays as it is.
  let place = 0
  for (let nth = 0; nth < at; nth += 1) place = nth === lines.length - 1 ? text.length : text.indexOf('\n', place) + 1
  const before = text.slice(0, place)
  const gap = (before.endsWith('\n') ? '' : ending) + (at === from + 1 ? ending : '')
  return `${before}${gap}${line}${ending}${text.slice(place)}`
}
