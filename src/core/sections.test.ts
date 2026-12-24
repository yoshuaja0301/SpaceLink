import { describe, expect, it } from 'vitest'

import { moveSection, headingsOf, placesFor, stepOf } from './sections'

const levels = (text: string): { level: number }[] => [...text].map((level) => ({ level: Number(level) }))

function moved(content: string, index: number, at: number): string | null {
  const move = moveSection(content, index, at)
  if (!move) return null
  const after = content.slice(0, move.from) + move.insert + content.slice(move.to)
  expect(headingsOf(after)).toContainEqual(move.heading)
  return after
}

describe('placesFor', () => {
  it('is before or after one of the same rank, with all that is under it', () => {
    //                 0123456
    const headings = levels('1232322')
    expect(placesFor(headings, 1)).toEqual([5, 6, 7])
    expect(placesFor(headings, 5)).toEqual([1, 3, 7])
    // Under another parent of the same rank, at its beginning too.
    expect(placesFor(headings, 2)).toEqual([4, 5, 6, 7])
    expect(placesFor(headings, 0)).toEqual([])
  })

  it('never goes above the title it is under, nor under one of another rank', () => {
    expect(placesFor(levels('122'), 1)).toEqual([3])
    expect(placesFor(levels('123'), 2)).toEqual([])
    expect(placesFor(levels('12132'), 3)).toEqual([1])
    expect(placesFor(levels('1223'), 1)).toEqual([4])
  })

  it('goes a step at a time', () => {
    const headings = levels('123223')
    expect([stepOf(headings, 3, -1), stepOf(headings, 3, 1)]).toEqual([1, 6])
    expect([stepOf(headings, 1, -1), stepOf(headings, 4, 1)]).toEqual([null, null])
  })
})

describe('moveSection', () => {
  const NOTE = '---\nx: 1\n---\nintro\n\n# T\n\n## A\na\n\n### A1\n\n\n## B\n\nb\n'

  it('changes places with its neighbour, and the empty lines stay where they were', () => {
    const after = '---\nx: 1\n---\nintro\n\n# T\n\n## B\n\nb\n\n\n## A\na\n\n### A1\n'
    expect(moved(NOTE, 1, 4)).toBe(after)
    expect(moved(after, 2, 1)).toBe(NOTE)
  })

  it('says which heading it is now', () => {
    const move = moveSection('# A\n\n# Log\n1\n\n# Log\n2', 2, 0)!
    expect(move.heading).toMatchObject({ slug: 'log', line: 1 })
  })

  it('works at the end of a note without a last line end', () => {
    expect(moved('# A\n\na\n\n# B', 1, 0)).toBe('# B\n\n# A\n\na')
    expect(moved('# A\r\na\r\n# B\r\nb', 0, 2)).toBe('# B\r\nb\r\n# A\r\na')
  })

  it('leaves the texts of the footnotes at the end', () => {
    expect(moved('# A\n\na[^1]\n\n# B\n\nb\n\n[^1]: one\n[^2]: two\nmore\n', 0, 2)).toBe('# B\n\nb\n\n# A\n\na[^1]\n\n[^1]: one\n[^2]: two\nmore\n')
    // One in the middle goes along with what it stands in.
    expect(moved('# A\n\n[^1]: one\n\n# B\n\nb\n', 0, 2)).toBe('# B\n\nb\n\n# A\n\n[^1]: one\n')
  })

  it('keeps headings apart that are underlined', () => {
    expect(moved('# A\na\n# B\nb\n\nC\n=\n', 2, 1)).toBe('# A\na\n\nC\n=\n\n# B\nb\n')
  })

  it('does not take a line of code for a heading', () => {
    expect(moved('# A\n\n```\n# no\n```\n\n# B\n', 1, 0)).toBe('# B\n\n# A\n\n```\n# no\n```\n')
  })

  it('moves nothing when the headings would not stay the same', () => {
    expect(moveSection('# A\n\na\n\n# B\n\n```\nnot closed', 1, 0)).toBeNull()
    expect(moveSection('# A\n', 0, 1)).toBeNull()
    expect(moveSection('# A\n', 3, 0)).toBeNull()
  })
})
