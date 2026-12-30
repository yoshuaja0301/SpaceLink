/**
 * A note cut into passages: at its headings, and a long section at its lines.
 */
import type { HeadingRef } from '../../types'
import { extractHeadings, parseFrontmatter } from '../markdown/parse'

/** The longest passage, in characters. Only a single line that is longer makes a longer one. */
export const PASSAGE = 1200

export interface Passage {
  /** Its lines, from 1, both ends included. */
  from: number
  to: number
  /** The headings it stands under, the biggest first, without their marks. Never its own. */
  headings: string[]
  text: string
}

/** What is known of a note that was read already: `Note.parsed` has it. */
export interface Outline {
  /** Their lines count from the start of the note. */
  headings: readonly Pick<HeadingRef, 'level' | 'text' | 'line'>[]
  /** Where its properties end. */
  bodyOffset: number
}

function linesIn(text: string, end: number): number {
  let lines = 0
  for (let at = text.indexOf('\n'); at !== -1 && at < end; at = text.indexOf('\n', at + 1)) lines += 1
  return lines
}

function outlineOf(text: string): Outline {
  const { body, bodyOffset } = parseFrontmatter(text)
  const before = linesIn(text, bodyOffset)
  return { bodyOffset, headings: extractHeadings(body, bodyOffset).map((one) => ({ ...one, line: one.line + before })) }
}

const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*\r?$/

/** The headings line `line` of a note stands under, the biggest first; its own is none of them, and ends those it is no part of. */
export function headingsAt(line: number, headings: Outline['headings']): string[] {
  let trail: Outline['headings'][number][] = []
  for (const heading of headings) {
    if (heading.line > line) break
    trail = trail.filter((above) => above.level < heading.level)
    if (heading.line < line) trail.push(heading)
  }
  return trail.map(({ text }) => text)
}

/**
 * The passages of a note, in their order. Its properties are none, and a `#` in
 * a code block is no heading. A note without text gives none. The headings are
 * those the app knows, so that a link to one of them leads there.
 */
export function cutPassages(text: string, { headings, bodyOffset }: Outline = outlineOf(text)): Passage[] {
  const lines = text.split('\n')
  const found: Passage[] = []
  const isEmpty = (at: number): boolean => lines[at]!.trim() === ''

  /** Lines `from` up to `end`, counted from 0, as one passage or several. */
  const cut = (from: number, end: number, under: string[]): void => {
    let start = from
    let last = from - 1
    let size = 0
    const push = (): void => {
      if (last >= start) found.push({ from: start + 1, to: last + 1, headings: under, text: lines.slice(start, last + 1).join('\n') })
    }
    for (let at = from; at < end; at += 1) {
      const next = size + lines[at]!.length
      if (isEmpty(at)) {
        // Neither the first nor the last line of a passage.
        if (last < start) start = at + 1
        else size = next + 1
        continue
      }
      if (last >= start && next > PASSAGE) {
        push()
        start = at
        size = lines[at]!.length + 1
      } else size = next + 1
      last = at
    }
    push()
  }

  let trail: Outline['headings'][number][] = []
  let from = linesIn(text, bodyOffset)
  headings.forEach((heading, nth) => {
    cut(from, heading.line - 1, trail.map((above) => above.text))
    const next = headings[nth + 1]
    const until = next ? next.line - 1 : lines.length
    trail = trail.filter((above) => above.level < heading.level)
    from = heading.line
    // One that is marked by the line under it.
    if (!/^ {0,3}#/.test(lines[from - 1]!)) {
      let under = from
      while (under < until && !UNDERLINE.test(lines[under]!)) under += 1
      if (under < until) from = under + 1
    }
    // With nothing under it, not even a smaller one, it says it all itself.
    if ((!next || next.level <= heading.level) && lines.slice(from, until).every((line) => line.trim() === '')) {
      cut(heading.line - 1, from, trail.map((above) => above.text))
    }
    trail.push(heading)
  })
  cut(from, lines.length, trail.map((above) => above.text))
  return found
}
