import { describe, expect, it } from 'vitest'

import { renderMarkdown } from '../markdown/render'
import { toCsv, toMarkdown } from './exportView'
import type { BaseResult, BaseRow, FileFacts, Value } from './types'

const result = (rows: Record<string, Value>[]): BaseResult => ({
  groups: rows.map((values) => ({
    key: null,
    label: '',
    value: null,
    rows: [{ path: 'A.md', facts: {} as FileFacts, values } satisfies BaseRow],
    summaries: {},
  })),
  total: rows.length,
  shown: rows.length,
  summaries: {},
  problems: [],
})
const label = (id: string): string => id.replace('note.', '')

describe('a Markdown table', () => {
  it('has the shown columns, and the rows of every group', () => {
    expect(toMarkdown(result([{ 'note.a': 'x', 'note.b': 3, 'note.c': 'not shown' }, {}]), ['note.a', 'note.b'], label)).toBe(
      '| a | b |\n| --- | --- |\n| x | 3 |\n|  |  |\n',
    )
  })

  it('calls a note by its name, as the view does', () => {
    expect(toMarkdown(result([{ 'file.name': 'A.md' }]), ['file.name'], () => 'Name')).toContain('| A |')
  })

  it('keeps every cell a cell', () => {
    const cell = (text: string): string => toMarkdown(result([{ 'note.a': text }]), ['note.a'], label).split('\n')[2]!
    expect(cell('a|b')).toBe('| a\\|b |')
    expect(cell('a\\|b')).toBe('| a\\\\\\|b |')
    expect(cell('one\r\n  two')).toBe('| one two |')
    expect(cell('C:\\')).toBe('| C:\\ |')
  })

  it('makes no picture in the note out of what a formula gives', () => {
    const table = (id: string, value: Value): string => toMarkdown(result([{ [id]: value }]), [id], label)
    const drawn = (text: string): string => renderMarkdown(text, { currentPath: 'A.md', resolveLink: () => null, resolveAsset: (target) => target })
    expect(drawn(table('note.a', '![[http://h.test/?12.png]]'))).toContain('<img')
    // In the note nobody would be asked first, and the address can hold what is in another note.
    for (const text of ['<img src="http://h.test/?12">', '![x](http://h.test/?12)', '\\![x](http://h.test/?12)', '\\<img src="http://h.test/?12">', '![x', '!![[http://h.test/?12.png]]']) {
      for (const value of [text, { t: 'html', html: text }, { t: 'list', items: [text] }] satisfies Value[]) expect(drawn(table('formula.a', value)), text).not.toContain('<img')
    }
    expect(drawn(toMarkdown(result([]), ['formula.a'], () => '<img src="http://h.test/">'))).not.toContain('<img')
    expect(table('formula.a', '[[Dune]] < 3')).toContain('| [[Dune]] < 3 |')
    expect(table('note.a', '![[dune.png]]')).toContain('| ![[dune.png]] |')
  })
})

describe('a CSV file', () => {
  const field = (value: Value): string => toCsv(result([{ 'note.a': value }]), ['note.a'], label).slice('\uFEFFa\r\n'.length, -2)

  it('begins with the mark of UTF-8 and ends its lines as RFC 4180 has it', () => {
    expect(toCsv(result([{ 'note.a': 'x', 'note.b': 3 }]), ['note.a', 'note.b'], label)).toBe('\uFEFFa,b\r\nx,3\r\n')
  })

  it('puts in quotes what would end a field', () => {
    expect(field('a,b')).toBe('"a,b"')
    expect(field('say "hi"')).toBe('"say ""hi"""')
    expect(field('one\ntwo')).toBe('"one\ntwo"')
  })

  it('lets no text run as a formula, and leaves numbers numbers', () => {
    expect(field('=HYPERLINK("http://a.example")')).toBe(`"'=HYPERLINK(""http://a.example"")"`)
    for (const text of ['+1', '-1', '@a', '\tx']) expect(field(text)).toBe(`'${text}`)
    expect(field(-3)).toBe('-3')
    expect(field({ t: 'list', items: ['=1+1', 'b'] })).toMatch(/^"'=1\+1/)
    expect(toCsv(result([]), ['note.=a'], label)).toBe("\uFEFF'=a\r\n")
  })
})
