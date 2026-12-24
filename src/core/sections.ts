/**
 * SpaceLink — moving a section of a note: a heading with all that is under it,
 * up to the next heading of its rank or a higher one.
 *
 * It goes only where it means the same: under a parent of the same rank as now,
 * and never where it would take in what comes after it. The empty lines between
 * two sections stay where they are, and so do the texts of the footnotes at the
 * end of the note, which are of the whole note.
 */
import { extractHeadings, parseFrontmatter } from './markdown/parse'
import { readBlocks } from './markdown/render'
import type { HeadingRef } from '../types'

type Rank = Pick<HeadingRef, 'level'>

/** The first heading after `index` that is not under it; the count of them when there is none. */
export function sectionEnd(headings: readonly Rank[], index: number): number {
  const next = headings.findIndex(({ level }, at) => at > index && level <= headings[index]!.level)
  return next === -1 ? headings.length : next
}

/** The rank of the heading that one of rank `level` would be under, right before heading `at`; 0 for none. */
function rankAbove(headings: readonly Rank[], at: number, level: number): number {
  for (let i = at - 1; i >= 0; i -= 1) if (headings[i]!.level < level) return headings[i]!.level
  return 0
}

/**
 * Before which headings section `index` can be moved, in order; the count of
 * headings stands for the end of the note. Where it is now is not among them.
 */
export function placesFor(headings: readonly Rank[], index: number): number[] {
  const { level } = headings[index]!
  const end = sectionEnd(headings, index)
  const above = rankAbove(headings, index, level)
  const places: number[] = []
  for (let at = 0; at <= headings.length; at += 1) {
    if (at >= index && at <= end) continue
    if (at < headings.length && headings[at]!.level > level) continue
    if (rankAbove(headings, at, level) === above) places.push(at)
  }
  return places
}

/** The place one step up or down, or null: it is the first or the last already. */
export function stepOf(headings: readonly Rank[], index: number, way: -1 | 1): number | null {
  const places = placesFor(headings, index)
  return (way === -1 ? places.findLast((at) => at < index) : places.find((at) => at > index)) ?? null
}

export const headingsOf = (content: string): HeadingRef[] => {
  const { body, bodyOffset } = parseFrontmatter(content)
  return extractHeadings(body, bodyOffset)
}

const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1

/** `text` without the empty lines at its end, and those lines. */
function withoutGap(text: string): [string, string] {
  const gap = /(?:\r?\n[ \t]*)*$/.exec(text.slice(text.trimEnd().length))![0]
  return [text.slice(0, text.length - gap.length), gap]
}

/** Where the note ends for a section: before the texts of the footnotes that end it. */
function endOf(content: string): number {
  const { lines, footnotes } = readBlocks(content)
  let last = lines.findLastIndex((line) => line.trim() !== '') + 1
  let end = lines.length
  for (const { from, to } of footnotes.toReversed()) {
    if (to < last) break
    end = from
    last = lines.findLastIndex((line, at) => at < from && line.trim() !== '') + 1
  }
  if (end === lines.length) return content.length
  let offset = 0
  for (let line = 0; line < end; line += 1) offset = content.indexOf('\n', offset) + 1
  return offset
}

/** The part of the note that changes, and the heading that was moved, as it stands then. */
export interface SectionMove {
  from: number
  to: number
  insert: string
  heading: HeadingRef
}

/**
 * Section `index` moved to before heading `at` (one of `placesFor`). Null when
 * the headings would not be the same ones afterwards, as with code that is
 * never closed: then nothing is moved.
 */
export function moveSection(content: string, index: number, at: number): SectionMove | null {
  const headings = headingsOf(content)
  if (!headings[index] || !placesFor(headings, index).includes(at)) return null
  const endOfNote = endOf(content)
  const startOf = (heading: number): number =>
    heading < headings.length ? Math.min(lineStart(content, headings[heading]!.start), endOfNote) : endOfNote

  const after = sectionEnd(headings, index)
  // Two neighbours change places: the section, and all it is moved past.
  const [from, middle, to] = at < index ? [startOf(at), startOf(index), startOf(after)] : [startOf(index), startOf(after), startOf(at)]
  const [first, gap] = withoutGap(content.slice(from, middle))
  const [second, end] = withoutGap(content.slice(middle, to))

  const moved = headings.slice(index, after)
  const others = [...headings.slice(0, index), ...headings.slice(after)]
  const place = at < index ? at : at - moved.length
  const wanted = [...others.slice(0, place), ...moved, ...others.slice(place)]
  const lineEnd = content.includes('\r\n') ? '\r\n' : '\n'
  // Without an empty line a heading of the underlined kind takes in the line above it.
  for (const apart of [false, true]) {
    // The last line of a note may have no line end, but one before other text must.
    const tail = end === '' && to < content.length ? lineEnd : end
    const insert = (apart ? lineEnd : '') + second + (apart ? lineEnd + lineEnd : gap || lineEnd) + first + tail
    const found = headingsOf(content.slice(0, from) + insert + content.slice(to))
    if (found.length === wanted.length && found.every(({ level, text }, i) => level === wanted[i]!.level && text === wanted[i]!.text)) {
      return { from, to, insert, heading: found[place]! }
    }
  }
  return null
}
