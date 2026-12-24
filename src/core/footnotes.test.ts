import { describe, expect, it } from 'vitest'

import { applied, footnoteStep, footnotesOf } from './footnotes'
import { renderMarkdown } from './markdown/render'

const brief = (content: string): unknown[] =>
  footnotesOf(content).map(({ number, label, text, mark, definition }) => [number, label, text, mark?.line ?? null, definition?.line ?? null])

/** The note after the step, with `|` where the cursor is. */
function step(note: string): string | null {
  const offset = note.indexOf('|')
  const content = note.slice(0, offset) + note.slice(offset + 1)
  const found = footnoteStep(content, offset)
  if (!found) return null
  const after = applied(content, found.changes)
  return `${after.slice(0, found.cursor)}|${after.slice(found.cursor)}`
}

describe('footnotesOf', () => {
  it('counts them by their first mark, with their text and their places', () => {
    const note = 'a[^x] b[^2] a[^x]\n\n[^2]: two\n[^x]: the *first*\nand on'
    expect(brief(note)).toEqual([
      [1, 'x', 'the *first*\nand on', 0, 3],
      [2, '2', 'two', 0, 2],
    ])
    const [x] = footnotesOf(note)
    expect(note.slice(x!.mark!.offset)).toMatch(/^\[\^x\] b/)
    expect(note.slice(x!.definition!.offset)).toMatch(/^the \*first/)
  })

  it('tells one without a text, and one without a mark', () => {
    expect(brief('a[^x] b[^y]\n\n[^y]: yes\n[^z]: alone')).toEqual([
      [null, 'x', '', 0, null],
      [1, 'y', 'yes', 0, 2],
      [null, 'z', 'alone', null, 3],
    ])
  })

  it('has those written where they are used', () => {
    expect(brief('a^[one [link](x)] b[^n]\n\nc^[two]\n\n[^n]: named')).toEqual([
      [1, '', 'one [link](x)', 0, 0],
      [2, 'n', 'named', 0, 4],
      [3, '', 'two', 2, 2],
    ])
  })

  it.each([
    ['code', '`a[^x]`'],
    ['code over two lines', '`a[^x]\nb`'],
    ['a block of code', '```\na[^x]\n```'],
    ['a formula', '$a[^x]$'],
    ['a block of formula', '$$\na[^x]\n$$'],
    ['a comment', '%%a[^x]%%'],
    ['a comment over blocks', '%%a\n\n[^x]%%'],
    ['the properties', '---\na: b[^x]\n---'],
    ['a link', '[[a[^x]]]'],
    ['an escape', 'a\\[^x]'],
  ])('does not take one in %s', (_what, note) => {
    expect(footnotesOf(note)).toEqual([])
  })

  it('counts lines and places from the top of the note, whatever its line ends are', () => {
    for (const end of ['\n', '\r\n']) {
      const note = ['---', 'a: 1', '---', '', '%%x%% `y', 'z` b[^1]', '', '[^1]:  text', ''].join(end)
      const [one] = footnotesOf(note)
      expect([one!.mark!.line, one!.definition!.line]).toEqual([5, 7])
      expect(note.slice(one!.mark!.offset, one!.mark!.offset + 4)).toBe('[^1]')
      expect(note.slice(one!.definition!.offset).trim()).toBe('text')
    }
  })

  it('has the numbers of the reading view', () => {
    const note = 'x[^b] $5 and $6[^c] ^[in] [^none] "`" [^a]: no\n\n- item[^a]\n\n| t[^d] |\n| - |\n| `x` |\n\n[^a]: A\n[^b]: B\n[^c]: C\n[^d]: D\n'
    const page = document.createElement('div')
    page.innerHTML = renderMarkdown(note, { currentPath: '', resolveLink: () => null })
    const shown = [...page.querySelectorAll('.footnote-item')].map((item) => item.textContent!.replace(/( ↩)+$/, ''))
    expect(footnotesOf(note).filter(({ number }) => number !== null).map(({ text }) => text)).toEqual(shown)
    expect(shown).toHaveLength(5)
  })
})

describe('a note made to hang the list', () => {
  it.each(['^[', '[^', '^[a '])('reads 100,000 characters of "%s" at once', (piece) => {
    const started = performance.now()
    footnotesOf(`One[^1] ^[two [with] brackets]\n\n${piece.repeat(100_000 / piece.length)}\n\n[^1]: a`)
    expect(performance.now() - started).toBeLessThan(1_500)
  })

  it('still finds the end of one in brackets', () => {
    expect(footnotesOf('a^[two [with \\] ] brackets] [ b^[c]').map(({ text }) => text)).toEqual(['two [with \\] ] brackets', 'c'])
  })
})

describe('footnoteStep', () => {
  it('puts in the next number that is free, and its text at the end', () => {
    expect(step('One| two.')).toBe('One[^1] two.\n\n[^1]: |')
    expect(step('One[^1] two|.\n\n[^1]: a\n')).toBe('One[^1] two[^2].\n\n[^1]: a\n[^2]: |')
    expect(step('One[^1] two|. x[^3]\n\n[^1]: a')).toBe('One[^1] two[^2]. x[^3]\n\n[^1]: a\n[^2]: |')
    expect(step('One|\r\n')).toBe('One[^1]\r\n\r\n[^1]: |')
    expect(step('|')).toBe('[^1]\n\n[^1]: |')
  })

  it('goes back from the text, and to it from inside the mark', () => {
    expect(step('One[^1] two.\n\n[^1]: a|b')).toBe('One[^1]| two.\n\n[^1]: ab')
    expect(step('One[^1] two.\n\n[^1]: |')).toBe('One[^1]| two.\n\n[^1]: ')
    expect(step('One[|^1] two.\n\n[^1]: ab')).toBe('One[^1] two.\n\n[^1]: |ab')
  })

  it('writes the text that a mark does not have yet', () => {
    expect(step('One[^wh|y] two.')).toBe('One[^why] two.\n\n[^why]: |')
  })

  it.each([
    ['the properties', '---\na: b|\n---\n\ntext'],
    ['code', 'text\n\n```\nco|de\n```'],
    ['a code span', 'a `co|de` b'],
    ['a formula', 'a $x|y$ b'],
    ['a note whose code is not closed', 'te|xt\n\n```\ncode'],
  ])('puts none in %s', (_what, note) => {
    expect(step(note)).toBeNull()
  })
})
