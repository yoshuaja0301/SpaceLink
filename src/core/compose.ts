/**
 * SpaceLink — joining the text of two notes, and cutting a part out of one.
 *
 * Pure: what is saved, in which order, and what follows in other notes is in
 * `ui/composeNotes.ts`. Texts have `\n` for line ends.
 */
import { apartFrom } from './footnotes'
import { copyProperty, editProperty, hasProperty, readProperties } from './markdown/frontmatter'
import type { PropertyValue } from './markdown/frontmatter'
import { parseFrontmatter } from './markdown/parse'

export type Where = 'end' | 'start'

/** A property both notes have, with another value in each. That of the note joined to stays. */
export interface Difference {
  key: string
  /** What is left behind, and what stays. */
  from: string
  into: string
}

export interface JoinedProperties {
  text: string
  differences: Difference[]
  /** Properties that could not be written into the other note. */
  lost: string[]
}

/** Lists of names: those of both notes are kept. */
const LISTS = new Set(['tags', 'aliases', 'cssclasses'])
/** Read as the lists above, by the parser too. */
const SINGLE = new Set(['tag', 'alias'])

/** Where the text begins, after the properties. */
export function bodyStart(content: string): number {
  // The parser does not see the block behind a byte order mark.
  const mark = content.startsWith('\uFEFF') ? 1 : 0
  return mark + parseFrontmatter(content.slice(mark)).bodyOffset
}

const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)

/** A value in a sentence. */
function inWords(value: unknown): string {
  const text = Array.isArray(value)
    ? value.map((one) => (typeof one === 'object' ? JSON.stringify(one) : String(one))).join(', ')
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value)
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

function namesOf(value: unknown): string[] {
  if (typeof value === 'string') return value.split(/[,\s]+/).filter(Boolean)
  return Array.isArray(value) ? value.filter((one) => one !== null && typeof one !== 'object').map(String) : []
}

/** The names of both, each once whatever its capitals. */
function together(a: readonly string[], b: readonly string[]): string[] {
  const seen = new Set<string>()
  return [...a, ...b].filter((name) => !seen.has(name.toLowerCase()) && seen.add(name.toLowerCase()))
}

/**
 * `into` with the properties of `from` added. One it has a value for keeps it,
 * and the lists of names are put together.
 */
export function joinProperties(into: string, from: string): JoinedProperties {
  const joined: JoinedProperties = { text: into, differences: [], lost: [] }
  const mine = readProperties(into)
  const theirs = readProperties(from)
  for (const [key, value] of Object.entries(theirs)) {
    if (SINGLE.has(key) || isEmpty(value)) continue
    const here = Object.hasOwn(mine, key) ? mine[key] : undefined
    if (LISTS.has(key)) {
      const names = together(namesOf(here), namesOf(value))
      const copied = hasProperty(joined.text, key) ? undefined : copyProperty(joined.text, from, key)
      // Written as it was, unless it has to join names of `tag:`, which this one would hide.
      const edit = copied && !copied.refused && isEmpty(here) ? copied : editProperty(joined.text, key, names)
      if (edit.refused) joined.lost.push(key)
      else joined.text = edit.source
    } else if (isEmpty(here)) {
      // One that is there without a value gets it where it is.
      const edit = hasProperty(joined.text, key)
        ? editProperty(joined.text, key, value as PropertyValue)
        : copyProperty(joined.text, from, key)
      if (edit.refused) joined.lost.push(key)
      else joined.text = edit.source
    } else if (JSON.stringify(here) !== JSON.stringify(value)) {
      joined.differences.push({ key, from: inWords(value), into: inWords(here) })
    }
  }
  return joined
}

const withoutBlankStart = (text: string): string => text.replace(/^(?:[^\S\n]*\n)+/, '')

/** A text of its own that starts with a line of `---` would be read as properties. */
const guarded = (text: string): string => (bodyStart(text) > 0 ? `\n${text}` : text)

/** `into` with `text` as paragraphs of its own, one empty line apart, and its properties first as before. The footnotes of the two are kept apart. */
export function addText(into: string, text: string, where: Where): string {
  const added = withoutBlankStart(apartFrom(into, text)).trimEnd()
  if (added.trim() === '') return into
  const at = bodyStart(into)
  const body = into.slice(at)
  const properties = at === 0 ? '' : `${into.slice(0, at).trimEnd()}\n\n`
  if (body.trim() === '') return properties === '' ? guarded(`${added}\n`) : `${properties}${added}\n`
  if (where === 'end') return `${into.trimEnd()}\n\n${added}\n`
  const joined = `${added}\n\n${withoutBlankStart(body)}`
  return properties === '' ? guarded(joined) : properties + joined
}

/** The whole note `from` joined to `into`: its properties, and its text at the end or before the first line. */
export function joinNotes(into: string, from: string, where: Where): string {
  return addText(joinProperties(into, from).text, from.slice(bodyStart(from)), where)
}

/** `content` with `leave` in place of what is from `start` to `end`. Blank ends of that stay, so nothing runs together. */
export function cutOut(content: string, start: number, end: number, leave: string): string {
  const before = content.slice(0, start)
  const cut = content.slice(start, end)
  let after = content.slice(end)
  if (leave !== '') {
    const from = cut.length - cut.trimStart().length
    return before + cut.slice(0, from) + leave + cut.slice(Math.max(from, cut.trimEnd().length)) + after
  }
  // Two empty lines where the text was would be one too many.
  if (before === '' || /\n[^\S\n]*\n$/.test(before)) after = withoutBlankStart(after)
  return before === '' ? guarded(after) : before + after
}

/** Where `text` is by now: at `start` as before, or else in the one place that has it. Null when that is not to be told. */
export function findAgain(content: string, start: number, text: string): number | null {
  if (text === '') return null
  if (content.startsWith(text, start)) return start
  const first = content.indexOf(text)
  return first !== -1 && content.indexOf(text, first + 1) === -1 ? first : null
}
