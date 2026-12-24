/**
 * SpaceLink — a note as slides.
 *
 * A line of only `---` with an empty line before and after it begins a new
 * slide. The properties, code, formulas and comments hold no such line, by the
 * rules of the reading view (`readBlocks`).
 */
import { readBlocks } from './markdown/render'

export interface Slide {
  text: string
  /** Where it is in the note, in characters. */
  from: number
  to: number
}

/** The slides of a note, in order. One with nothing on it is left out. */
export function slidesOf(content: string): Slide[] {
  const { lines, rules } = readBlocks(content)
  const empty = (line: number): boolean => (lines[line] ?? '').trim() === ''
  const breaks = rules.filter((line) => lines[line]!.trimEnd() === '---' && empty(line - 1) && empty(line + 1))

  const starts = [0]
  for (const { index, 0: end } of content.matchAll(/\r\n?|\n/g)) starts.push(index + end.length)
  // The properties are no slide, and what is written in a comment is on none.
  let first = 0
  const slides: Slide[] = []
  for (const line of [...breaks, lines.length]) {
    if (lines.slice(first, line).some((one) => one.trim() !== '')) {
      while (empty(first)) first += 1
      const from = starts[first]!
      const to = starts[line] ?? content.length
      slides.push({ text: content.slice(from, to).trimEnd(), from, to })
    }
    first = line + 1
  }
  return slides
}

export const splitSlides = (content: string): string[] => slidesOf(content).map(({ text }) => text)

/** The slide that `offset` is in, counted from 0: between two, the one before it. */
export function slideAt(slides: readonly Slide[], offset: number): number {
  const after = slides.findIndex(({ from }) => from > offset)
  return Math.max(0, (after === -1 ? slides.length : after) - 1)
}
