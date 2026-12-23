import { describe, expect, it } from 'vitest'

import { applyHunks, countLines, diffLines, MOST_DIFFERING_LINES, splitLines } from './diff'
import { randomFrom, randomText } from './testing'

const all = (count: number): Set<number> => new Set(Array.from({ length: count }, (_, index) => index))

/** The length of a longest common run of lines, found the slow way. */
function commonLines(a: string[], b: string[]): number {
  let above = new Array<number>(b.length + 1).fill(0)
  for (const line of a) {
    const row = [0]
    for (let at = 0; at < b.length; at += 1) {
      row.push(line === b[at] ? above[at]! + 1 : Math.max(above[at + 1]!, row[at]!))
    }
    above = row
  }
  return above[b.length]!
}

describe('splitLines', () => {
  it('keeps every ending, and a last line without one', () => {
    expect(splitLines('')).toEqual([])
    expect(splitLines('a')).toEqual(['a'])
    expect(splitLines('a\r\nb\rc\n\nd')).toEqual(['a\r\n', 'b\r', 'c\n', '\n', 'd'])
  })
})

describe('diffLines', () => {
  it('finds what was changed, added and taken out', () => {
    expect(diffLines('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n')).toEqual([
      { at: 1, to: 1, removed: ['b\n'], added: ['B\n'] },
      { at: 4, to: 4, removed: [], added: ['e\n'] },
    ])
    expect(diffLines('same\n', 'same\n')).toEqual([])
    expect(diffLines('', 'new')).toEqual([{ at: 0, to: 0, removed: [], added: ['new'] }])
    expect(diffLines('gone\n', '')).toEqual([{ at: 0, to: 0, removed: ['gone\n'], added: [] }])
  })

  it('tells lines apart by their endings', () => {
    expect(countLines(diffLines('a\nb\n', 'a\r\nb'))).toEqual({ added: 2, removed: 2 })
  })

  it('gives the new text back, and the old, with as few lines as there can be (2,000 random pairs)', () => {
    const random = randomFrom(1)
    for (let round = 0; round < 2000; round += 1) {
      const a = randomText(random)
      const b = randomText(random)
      const hunks = diffLines(a, b)
      expect(applyHunks(a, hunks, all(hunks.length))).toBe(b)
      expect(applyHunks(a, hunks, new Set())).toBe(a)
      const [linesA, linesB] = [splitLines(a), splitLines(b)]
      const common = commonLines(linesA, linesB)
      expect(countLines(hunks)).toEqual({ added: linesB.length - common, removed: linesA.length - common })
      for (const hunk of hunks) {
        expect(linesA.slice(hunk.at, hunk.at + hunk.removed.length)).toEqual(hunk.removed)
        expect(linesB.slice(hunk.to, hunk.to + hunk.added.length)).toEqual(hunk.added)
      }
    }
  })

  it('takes over only the chosen parts', () => {
    const hunks = diffLines('a\nb\nc\nd\ne\n', 'A\nb\nC\nd\nE\n')
    expect(applyHunks('a\nb\nc\nd\ne\n', hunks, new Set([0, 2]))).toBe('A\nb\nc\nd\nE\n')
  })

  it('makes one part of the whole middle when more differs than anybody reads', () => {
    // The same lines in another order, so that none can be left out of the search.
    const count = MOST_DIFFERING_LINES + 2000
    const lines = Array.from({ length: count }, (_, index) => `${index}\n`)
    const a = `top\n${lines.join('')}end\n`
    const b = `top\n${lines.reverse().join('')}end\n`
    const hunks = diffLines(a, b)
    expect(hunks.map(({ at, removed, added }) => [at, removed.length, added.length])).toEqual([[1, count, count]])
    expect(applyHunks(a, hunks, new Set([0]))).toBe(b)
  })

  it('is quick for a long text that was written anew, and for one with many small changes', () => {
    const lines = (word: string): string[] => Array.from({ length: 200_000 }, (_, index) => `${word} ${index}\n`)
    const old = lines('old')
    const began = performance.now()
    expect(diffLines(old.join(''), lines('new').join(''))).toHaveLength(1)
    const edited = old.map((line, index) => (index % 100 === 0 ? 'edited\n' : line))
    expect(diffLines(old.join(''), edited.join(''))).toHaveLength(2000)
    expect(performance.now() - began).toBeLessThan(10_000)
  })
})
