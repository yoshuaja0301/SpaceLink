import { describe, expect, it } from 'vitest'

import { compile, STEPS } from './evaluate'
import { FILTER_OPERATORS, readFilterRow, writeFilterRow, type FilterKind, type FilterRow } from './filterForm'
import type { FileFacts, Value } from './types'

const row = (property: string, kind: FilterKind, operator: string, value = ''): FilterRow => ({
  property,
  kind,
  operator,
  value,
})

/** Expressions as they are written, and the rows they are. `kindOf` is asked where the text cannot say. */
const BOTH: [string, FilterRow][] = [
  ['x == "a"', row('note.x', 'text', 'is', 'a')],
  ['x != "a"', row('note.x', 'text', 'is not', 'a')],
  ['x.contains("a")', row('note.x', 'text', 'contains', 'a')],
  ['!x.contains("a")', row('note.x', 'text', 'does not contain', 'a')],
  ['x.startsWith("a")', row('note.x', 'text', 'starts with', 'a')],
  ['x.endsWith("a")', row('note.x', 'text', 'ends with', 'a')],
  ['x.isEmpty()', row('note.x', 'text', 'is empty')],
  ['!x.isEmpty()', row('note.x', 'text', 'is not empty')],
  ['n == 3', row('note.n', 'number', '=', '3')],
  ['n != -3', row('note.n', 'number', '≠', '-3')],
  ['n > 2.5', row('note.n', 'number', '>', '2.5')],
  ['n < 3', row('note.n', 'number', '<', '3')],
  ['n >= 3', row('note.n', 'number', '≥', '3')],
  ['n <= 3', row('note.n', 'number', '≤', '3')],
  ['n.isEmpty()', row('note.n', 'number', 'is empty')],
  ['due == date("2026-01-02")', row('note.due', 'date', 'on', '2026-01-02')],
  ['due != date("2026-01-02")', row('note.due', 'date', 'not on', '2026-01-02')],
  ['due < date("2026-01-02")', row('note.due', 'date', 'before', '2026-01-02')],
  ['due > date("2026-01-02T09:45")', row('note.due', 'date', 'after', '2026-01-02T09:45')],
  ['due <= today()', row('note.due', 'date', 'on or before', 'today()')],
  ['due >= today() - "7d"', row('note.due', 'date', 'on or after', 'today() - "7d"')],
  ['!due.isEmpty()', row('note.due', 'date', 'is not empty')],
  ['done == true', row('note.done', 'checkbox', 'is checked')],
  ['done != true', row('note.done', 'checkbox', 'is not checked')],
  ['authors.contains("Ann")', row('note.authors', 'list', 'contains', 'Ann')],
  ['!authors.contains("Ann")', row('note.authors', 'list', 'does not contain', 'Ann')],
  ['authors.isEmpty()', row('note.authors', 'list', 'is empty')],
  ['file.hasTag("a/b")', row('file.file', 'file', 'has tag', 'a/b')],
  ['!file.hasTag("a")', row('file.file', 'file', 'has no tag', 'a')],
  ['file.inFolder("A/B")', row('file.file', 'file', 'is in folder', 'A/B')],
  ['!file.inFolder("A")', row('file.file', 'file', 'is not in folder', 'A')],
  ['file.hasLink("Ann")', row('file.file', 'file', 'links to', 'Ann')],
  ['file.hasProperty("due")', row('file.file', 'file', 'has property', 'due')],
  ['file.ext == "md"', row('file.ext', 'text', 'is', 'md')],
  ['file.name.contains("a")', row('file.name', 'text', 'contains', 'a')],
  ['note["Due date"] == "soon"', row('note.Due date', 'text', 'is', 'soon')],
  ['note.value == 3', row('note.value', 'number', '=', '3')],
  ['formula.ppu > 3', row('formula.ppu', 'number', '>', '3')],
  ['formula["a b"] > 3', row('formula.a b', 'number', '>', '3')],
  ['größe == "groß"', row('note.größe', 'text', 'is', 'groß')],
  ['x == "a \\"b\\" \\\\ c\\nd\\u0007"', row('note.x', 'text', 'is', 'a "b" \\ c\nd\u0007')],
]
const KINDS: Record<string, FilterKind> = { 'note.n': 'number', 'note.due': 'date', 'note.authors': 'list' }
const kindOf = (id: string): FilterKind | undefined => KINDS[id]

describe('a filter and its row', () => {
  it.each(BOTH)('%s', (expression, asRow) => {
    expect(readFilterRow(expression, kindOf)).toEqual(asRow)
    expect(writeFilterRow(asRow)).toBe(expression)
  })

  it('has every operator of every kind in the test above', () => {
    const tried = new Set(BOTH.map(([, one]) => `${one.kind} ${one.operator}`))
    const left = Object.entries(FILTER_OPERATORS).flatMap(([kind, operators]) =>
      operators.map((one) => `${kind} ${one.name}`).filter((name) => !tried.has(name)),
    )
    expect(left).toEqual(['number is not empty', 'date is empty', 'list is not empty'])
  })

  it('reads other spellings of the same', () => {
    expect(readFilterRow(` note.status=='done' `)).toEqual(row('note.status', 'text', 'is', 'done'))
    expect(readFilterRow('! file.file.hasTag( "a" )')).toEqual(row('file.file', 'file', 'has no tag', 'a'))
    expect(readFilterRow("note['a'] > date('2026-01-02')")).toEqual(row('note.a', 'date', 'after', '2026-01-02'))
  })

  it.each([
    'x == "a" && y == "b"',
    'x == "a" || true',
    'x == y',
    'x',
    '',
    '!x == "a"',
    '(x == 1)',
    'x.lower() == "a"',
    'x == "a".lower()',
    'x > "a"',
    'x == false',
    'x == "\\q"',
    'x.contains("a", "b")',
    'x.contains(3)',
    'file.hasTag("a", "b")',
    'file.hasTag()',
    'file == "a"',
    '!file.hasLink("Ann")',
    'this.x == "a"',
    'value == 3',
    'list("a").contains("a")',
    'x["y"] == "a"',
    'x.isEmpty',
    'x.isEmpty("a")',
    'x == date("tomorrow")',
    'x == date("2026-02-30")',
    'due.date() == date("2026-01-02")',
    'x == 1 + 1',
    'x == "a" // "b"',
  ])('leaves %s as text', (expression) => {
    expect(readFilterRow(expression, kindOf)).toBeNull()
  })

  it('says nothing for a value that is not one yet', () => {
    expect(writeFilterRow(row('note.n', 'number', '=', '12-'))).toBeNull()
    expect(writeFilterRow(row('note.n', 'number', '=', ''))).toBeNull()
    expect(writeFilterRow(row('note.due', 'date', 'on', '2026-01'))).toBeNull()
    expect(writeFilterRow(row('note.due', 'date', 'on', '2026-02-29'))).toBeNull()
    expect(writeFilterRow(row('file.file', 'file', 'has tag', ' '))).toBeNull()
    expect(writeFilterRow(row('note.x', 'text', 'sounds like', 'a'))).toBeNull()
  })

  it('takes what people type for what they mean', () => {
    expect(writeFilterRow(row('note.n', 'number', '=', ' +.5 '))).toBe('n == 0.5')
    expect(writeFilterRow(row('note.due', 'date', 'before', 'Today - 7 days'))).toBe('due < today() - "7 days"')
    expect(writeFilterRow(row('file.file', 'file', 'has tag', '#book'))).toBe('file.hasTag("book")')
    expect(writeFilterRow(row('file.file', 'file', 'is in folder', 'A/B/'))).toBe('file.inFolder("A/B")')
    expect(writeFilterRow(row('file.file', 'file', 'links to', '[[Ann]]'))).toBe('file.hasLink("Ann")')
  })

  it('compares the time of a file by the day, when a day is asked for', () => {
    const on = 'file.mtime.date() == date("2026-01-02")'
    expect(writeFilterRow(row('file.mtime', 'date', 'on', '2026-01-02'))).toBe(on)
    expect(readFilterRow(on)).toEqual(row('file.mtime', 'date', 'on', '2026-01-02'))
    expect(writeFilterRow(row('file.mtime', 'date', 'after', 'today() - "1M"'))).toBe('file.mtime.date() > today() - "1M"')
    expect(writeFilterRow(row('file.mtime', 'date', 'after', 'today() - "1m"'))).toBe('file.mtime > today() - "1m"')
    expect(writeFilterRow(row('file.mtime', 'date', 'after', '2026-01-02T09:45'))).toBe('file.mtime > date("2026-01-02T09:45")')
    expect(writeFilterRow(row('file.mtime', 'date', 'before', '2026-01-02'))).toBe('file.mtime < date("2026-01-02")')
  })

  it('writes any text and any name so that the language reads the same back', () => {
    const facts = (properties: Record<string, unknown>): FileFacts => ({
      path: 'A.md', name: 'A.md', basename: 'A', folder: '', ext: 'md', size: 0, mtime: 0, ctime: null,
      tags: [], links: [], embeds: [], properties,
    })
    const run = (expression: string, properties: Record<string, unknown>): Value => {
      const answer = compile(expression)
      if (!answer.ok) throw new Error(`${expression}: ${answer.message}`)
      return answer.compiled.run({
        file: facts(properties), self: null, formulas: {}, facts: () => null, resolve: () => null,
        backlinks: () => [], now: new Date(), steps: { left: STEPS },
      })
    }
    for (const text of ['"', "'", '\\', '\\"', 'a\r\n\tb', '\u0000\u2028', '/x/', '[[Ann]]', '日本', '😀', '{{', '//']) {
      const is = row('note.x', 'text', 'is', text)
      expect(readFilterRow(writeFilterRow(is)!)).toEqual(is)
      expect(run(writeFilterRow(is)!, { x: text })).toBe(true)
      expect(run(writeFilterRow(is)!, { x: `${text}!` })).toBe(false)
    }
    for (const name of ['a b', 'null', 'this', 'values', 'today', 'if', 'a"b', "it's", 'a.b', '1st', 'naïve', '__proto__', 'constructor', 'नाम']) {
      const is = row(`note.${name}`, 'text', 'is', 'yes')
      expect(readFilterRow(writeFilterRow(is)!)).toEqual(is)
      expect(run(writeFilterRow(is)!, Object.fromEntries([[name, 'yes']]))).toBe(true)
      expect(run(writeFilterRow(is)!, {})).toBe(false)
    }
  })

  it('does not lose its way in a long text', () => {
    const start = performance.now()
    for (const text of [`x == "${'\\"'.repeat(50_000)}`, `note${' '.repeat(100_000)}`, `x${'.date()'.repeat(20_000)}`, `!${'a'.repeat(100_000)}`]) {
      expect(readFilterRow(text)).toBeNull()
    }
    expect(performance.now() - start).toBeLessThan(1000)
  })
})
