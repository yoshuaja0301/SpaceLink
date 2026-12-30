import { describe, expect, it } from 'vitest'

import { parseNote } from '../markdown/parse'
import { cutPassages, PASSAGE } from './passages'

const cut = (text: string): string[] =>
  cutPassages(text).map(({ from, to, headings, text: said }) => `${from}-${to} ${headings.join(' > ')}: ${said}`)

describe('a note cut into passages', () => {
  it('is cut at its headings, and each passage knows what it stands under', () => {
    expect(cut('Before.\n\n# Nusa\n\nA shop.\n\n## Prices\nRice 12.\nTea 5.\n\n# Other\nMore.')).toEqual([
      '1-1 : Before.',
      '5-5 Nusa: A shop.',
      '8-9 Nusa > Prices: Rice 12.\nTea 5.',
      '12-12 Other: More.',
    ])
  })

  it('leaves its properties out, and counts their lines', () => {
    expect(cut('---\ntype: x\ndate: 2026-01-02\n---\n# A\nText')).toEqual(['6-6 A: Text'])
    expect(cut('---\ntype: x\n---\n')).toEqual([])
  })

  it('takes a # in a code block for no heading', () => {
    expect(cut('# A\n```sh\n# not one\nls\n```\nEnd')).toEqual(['2-6 A: ```sh\n# not one\nls\n```\nEnd'])
    expect(cut('> ```\n> # no\n> ```\n# Yes\nText')).toEqual(['1-3 : > ```\n> # no\n> ```', '5-5 Yes: Text'])
  })

  it('gives a heading with nothing under it as a passage of its own', () => {
    expect(cut('# People\n## Ana Wijaya\n## Budi\nLawyer.')).toEqual(['2-2 People: ## Ana Wijaya', '4-4 People > Budi: Lawyer.'])
    expect(cut('# Only a title')).toEqual(['1-1 : # Only a title'])
  })

  it('knows a heading by the line under it too', () => {
    expect(cut('Prices\n======\nRice 12.\n\nSmall\n---\nTea.')).toEqual(['3-3 Prices: Rice 12.', '7-7 Prices > Small: Tea.'])
  })

  it('gives nothing for a note without text', () => {
    expect(cutPassages('')).toEqual([])
    expect(cutPassages('\n  \n\t\n')).toEqual([])
  })

  it('cuts a long section at its lines and drops nothing', () => {
    const lines = Array.from({ length: 100 }, (_, nth) => `Line ${nth} ${'word '.repeat(nth % 9)}`)
    const passages = cutPassages(`# Long\n${lines.join('\n')}`)
    expect(passages.length).toBeGreaterThan(2)
    expect(passages.flatMap(({ text }) => text.split('\n'))).toEqual(lines)
    for (const { from, to, text, headings } of passages) {
      expect(text.length).toBeLessThanOrEqual(PASSAGE)
      expect(to - from + 1).toBe(text.split('\n').length)
      expect(headings).toEqual(['Long'])
    }
  })

  it('makes a longer passage only of one longer line', () => {
    const long = 'x'.repeat(3 * PASSAGE)
    expect(cutPassages(`a\n${long}\nb`).map(({ text }) => text)).toEqual(['a', long, 'b'])
  })

  it('cuts the same with what was read of the note before', () => {
    const text = '---\ndate: 2026-01-01\n---\n# A `code` ^id\nText\n\n%% hidden\n# no\n%%\n## B ##\nMore'
    expect(cutPassages(text, parseNote(text, 'A.md'))).toEqual(cutPassages(text))
    expect(cutPassages(text).map(({ headings }) => headings)).toEqual([['A `code`'], ['A `code`', 'B']])
  })
})
