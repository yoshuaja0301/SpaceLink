import { describe, expect, it } from 'vitest'

import { blocksOf, renderMarkdown } from './render'
import type { Table } from './table'
import {
  addColumn,
  addRow,
  alignColumn,
  cellAt,
  changeCell,
  copyColumn,
  copyRow,
  deleteColumn,
  deleteRow,
  lineUp,
  moveColumn,
  moveRow,
  placeOf,
  readTable,
  shownOffset,
  shownText,
  sortRows,
  writtenText,
} from './table'

const SMALL = '| a | b | c |\n| --- | :-: | --: |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |'

const table = (source: string): Table => readTable(source)!
const grid = (source: string): string[][] => table(source).rows.map(({ cells }) => cells.map(({ raw }) => raw))
/** The note after one cell was written, and how many letters that touched. */
function write(source: string, row: number, column: number, raw: string): { text: string; touched: number } {
  const change = changeCell(table(source), row, column, raw)
  if (!change) return { text: source, touched: 0 }
  return {
    text: source.slice(0, change.from) + change.insert + source.slice(change.to),
    touched: change.to - change.from + change.insert.length,
  }
}
/** What the reading view shows, cell by cell. */
function read(source: string): string[][] {
  const page = document.createElement('div')
  page.innerHTML = renderMarkdown(source, { currentPath: 'A.md', resolveLink: () => null })
  return [...page.querySelector('table')!.rows].map((row) => [...row.cells].map((cell) => cell.textContent!.trim()))
}

describe('reading a table', () => {
  it.each([
    ['plain', SMALL, [['a', 'b', 'c'], ['1', '2', '3'], ['4', '5', '6']]],
    ['one column', '| a |\n|---|\n| 1 |', [['a'], ['1']]],
    ['one column, rows without a sign', '| a |\n|---|\nword', [['a'], ['word']]],
    ['without outer signs', 'a | b\n--|--\n1 | 2', [['a', 'b'], ['1', '2']]],
    ['`\\|` is no end of a cell', '| a \\| b | c |\n|-|-|\n| `x\\|y` | [[N\\|w]] |', [['a \\| b', 'c'], ['`x\\|y`', '[[N\\|w]]']]],
    ['a `|` in code ends one, as in reading', '| a | b |\n|-|-|\n| `x|y` |', [['a', 'b'], ['`x', 'y`']]],
    ['empty cells', '|  |a|\n|-|-|\n||  |', [['', 'a'], ['', '']]],
    ['right to left', '| الاسم | ב |\n|-|-|\n| أحمد | 1 |', [['الاسم', 'ב'], ['أحمد', '1']]],
    ['a short row', '| a | b |\n|-|-|\n| 1 |', [['a', 'b'], ['1']]],
    ['indented', '  | a |\n  | - |\n | 1 |', [['a'], ['1']]],
    ['an id below it is no row', '| a |\n|-|\n| 1 |\n^id-1', [['a'], ['1']]],
    ['a comment in a cell', '| a |\n|-|\n| 1 %%no \\| yes%% |', [['a'], ['1 %%no \\| yes%%']]],
    ['a `%%` that begins none', '| a | b |\n|-|-|\n| 1%% | 2 |', [['a', 'b'], ['1%%', '2']]],
  ])('%s', (_name, source, cells) => expect(grid(source)).toEqual(cells))

  it.each([
    ['more cells than columns: they are not shown', '| a |\n|-|\n| 1 | 2 |'],
    ['no divider', '| a |\n| b |'],
    ['another number of names', '| a | b |\n|-|'],
    ['a comment over several cells', '| a | b |\n|-|-|\n| %%1 | 2%% |'],
    ['words', 'a'],
  ])('in doubt it is none: %s', (_name, source) => expect(readTable(source)).toBeNull())

  it('knows how each column is aligned', () => expect(table(SMALL).ways).toEqual(['', 'center', 'right']))

  it('finds the cell at each letter, and each cell from its place', () => {
    const one = table(SMALL)
    one.rows.forEach(({ cells }, row) => cells.forEach((cell, column) => {
      expect(cellAt(one, cell.from)).toEqual({ row, column })
      expect(cellAt(one, cell.to)).toEqual({ row, column })
      expect(cellAt(one, placeOf(one, row, column))).toEqual({ row, column })
    }))
    expect(cellAt(one, 0)).toEqual({ row: 0, column: 0 })
    expect(cellAt(one, SMALL.length)).toEqual({ row: 2, column: 2 })
    // The divider belongs to the names above it.
    expect(cellAt(one, SMALL.indexOf(':-:'))).toEqual({ row: 0, column: 1 })
    const short = table('| a | b |\n|-|-|\n| 1 |')
    expect(cellAt(short, placeOf(short, 1, 1))).toEqual({ row: 1, column: 0 })
    expect(cellAt(short, placeOf(short, 1, 1), 1)).toEqual({ row: 1, column: 1 })
  })
})

describe('what is written in a cell and what is shown while writing', () => {
  it.each([
    ['a | b', 'a \\| b'],
    ['[[Note|words]]', '[[Note\\|words]]'],
    ['one\ntwo', 'one<br>two'],
    ['\\', '\\'],
    ['a\\|b', 'a\\\\|b'],
    ['', ''],
  ])('%j', (shown, raw) => {
    expect(writtenText(shown)).toBe(raw)
    expect(shownText(raw)).toBe(shown)
  })

  it('counts places alike in both', () => {
    const raw = 'a \\| b<br>c'
    for (let at = 0; at <= shownText(raw).length; at += 1) {
      expect(shownOffset(raw, writtenText(shownText(raw).slice(0, at)).length)).toBe(at)
    }
  })
})

describe('changing one cell', () => {
  it('changes only its letters', () => {
    expect(write(SMALL, 1, 1, '27')).toEqual({ text: SMALL.replace('| 2 |', '| 27 |'), touched: 1 })
    expect(write(SMALL, 0, 0, 'name')).toEqual({ text: SMALL.replace('| a |', '| name |'), touched: 5 })
    expect(write(SMALL, 2, 2, '6')).toEqual({ text: SMALL, touched: 0 })
    expect(write('| a   | b |\n|-----|---|', 0, 0, 'ax').text).toBe('| ax   | b |\n|-----|---|')
  })

  it.each([
    ['into an empty one', '| a |  |\n|-|-|', 1, 'x', '| a | x |\n|-|-|'],
    ['into one without a blank', '|a||\n|-|-|', 1, 'x', '|a| x |\n|-|-|'],
    ['into one with a single blank', '|a| |\n|-|-|', 1, 'x', '|a| x |\n|-|-|'],
    ['empties one', '| a | b |\n|-|-|', 0, '', '|  | b |\n|-|-|'],
    ['a `\\` at the end does not take the sign with it', '|a|b|\n|-|-|', 0, 'a\\', '|a\\ |b|\n|-|-|'],
    ['the first without a sign before it', 'a | b\n-|-', 0, '', '|  | b\n-|-'],
    ['the first that would begin a list', 'a | b\n-|-', 0, '- a', '| - a | b\n-|-'],
    ['the first, only words', 'a | b\n-|-', 0, 'ab', 'ab | b\n-|-'],
    ['the last without a sign behind it', 'a | b\n-|-', 1, '', 'a |  |\n-|-'],
  ])('%s', (_name, source, column, raw, text) => {
    expect(write(source, 0, column, raw).text).toBe(text)
    expect(grid(text)[0]![column]).toBe(raw)
  })

  it('fills up a row that is too short, up to that cell', () => {
    const short = '| a | b | c |\n|-|-|-|\n| 1 |\n| 2'
    expect(write(short, 1, 2, 'x').text).toBe('| a | b | c |\n|-|-|-|\n| 1 |  | x |\n| 2')
    expect(write(short, 2, 1, 'x').text).toBe('| a | b | c |\n|-|-|-|\n| 1 |\n| 2 | x |')
    expect(write(short, 1, 2, '').text).toBe(short)
  })
})

describe('rows and columns', () => {
  it('adds, copies and deletes them', () => {
    expect(addRow(table(SMALL), 2)).toBe('| a | b | c |\n| --- | :-: | --: |\n| 1 | 2 | 3 |\n|  |  |  |\n| 4 | 5 | 6 |')
    expect(addColumn(table(SMALL), 1)).toBe('| a |  | b | c |\n| --- | --- | :-: | --: |\n| 1 |  | 2 | 3 |\n| 4 |  | 5 | 6 |')
    expect(copyRow(table(SMALL), 1)).toBe(`${SMALL.slice(0, SMALL.indexOf('| 4'))}| 1 | 2 | 3 |\n| 4 | 5 | 6 |`)
    expect(copyColumn(table(SMALL), 1)).toBe('| a | b | b | c |\n| --- | :-: | :-: | --: |\n| 1 | 2 | 2 | 3 |\n| 4 | 5 | 5 | 6 |')
    expect(deleteRow(table(SMALL), 1)).toBe('| a | b | c |\n| --- | :-: | --: |\n| 4 | 5 | 6 |')
    expect(deleteColumn(table(SMALL), 1)).toBe('| a | c |\n| --- | --: |\n| 1 | 3 |\n| 4 | 6 |')
  })

  it('moves them', () => {
    expect(moveRow(table(SMALL), 1, 2)).toBe('| a | b | c |\n| --- | :-: | --: |\n| 4 | 5 | 6 |\n| 1 | 2 | 3 |')
    expect(moveColumn(table(SMALL), 0, 2)).toBe('| b | c | a |\n| :-: | --: | --- |\n| 2 | 3 | 1 |\n| 5 | 6 | 4 |')
  })

  it('there and back gives the first text, to the letter', () => {
    const odd = '| a|b   |c |\n|:-|---| :--: |\n|1 | 2|3|\n| `4\\|` | [[N\\|w]] |  |\n^id'
    for (const source of [SMALL, odd]) {
      const all = table(source)
      const again = (text: string): Table => table(text)
      for (let at = 0; at <= 3; at += 1) expect(deleteColumn(again(addColumn(all, at)), at)).toBe(source)
      for (let at = 1; at <= 3; at += 1) expect(deleteRow(again(addRow(all, at)), at)).toBe(source)
      for (const [from, to] of [[0, 1], [0, 2], [2, 0], [1, 2]] as const) expect(moveColumn(again(moveColumn(all, from, to)), to, from)).toBe(source)
      expect(moveRow(again(moveRow(all, 1, 2)), 2, 1)).toBe(source)
      expect(deleteColumn(again(copyColumn(all, 2)), 3)).toBe(source)
      expect(deleteRow(again(copyRow(all, 2)), 3)).toBe(source)
      expect(alignColumn(again(alignColumn(all, 0, 'right')), 0, all.ways[0]!)).toBe(source)
    }
  })

  it('aligns a column with the dashes it has', () => {
    expect(alignColumn(table(SMALL), 0, 'center').split('\n')[1]).toBe('| :---: | :-: | --: |')
    expect(alignColumn(table(SMALL), 2, '').split('\n')[1]).toBe('| --- | :-: | -- |')
  })

  it('works with short rows and rows without outer signs', () => {
    const loose = 'a | b | c\n--|--|--\n1 | 2 | 3\n4'
    expect(grid(addColumn(table(loose), 0))).toEqual([['', 'a', 'b', 'c'], ['', '1', '2', '3'], ['', '4']])
    expect(grid(moveColumn(table(loose), 0, 2))).toEqual([['b', 'c', 'a'], ['2', '3', '1'], ['', '', '4']])
    expect(grid(deleteColumn(table(loose), 0))).toEqual([['b', 'c'], ['2', '3'], ['']])
    expect(grid(addRow(table('| a |\n|-|'), 1))).toEqual([['a'], ['']])
  })

  it('keeps the id below the table where it is', () => {
    const named = '| a |\n|-|\n| 2 |\n| 1 |\n^id'
    expect(addRow(table(named), 3)).toBe('| a |\n|-|\n| 2 |\n| 1 |\n|  |\n^id')
    expect(sortRows(table(named), 0, false)).toBe('| a |\n|-|\n| 1 |\n| 2 |\n^id')
  })
})

describe('sorting by a column', () => {
  const sorted = (cells: string[], down = false): string[] =>
    grid(sortRows(table(`| a |\n|-|\n${cells.map((cell) => `| ${cell} |`).join('\n')}`), 0, down)).slice(1).map(([cell]) => cell!)

  it.each([
    ['numbers as numbers', ['10', '9', '-1', '2.5'], ['-1', '2.5', '9', '10']],
    ['thousands', ['1,200', '900', '10,000.5'], ['900', '1,200', '10,000.5']],
    ['a comma before the decimals', ['1.200,5', '900,25', '1.100'], ['900,25', '1.100', '1.200,5']],
    ['money and percent', ['€ 20', '€ 3', '€ 100'], ['€ 3', '€ 20', '€ 100']],
    ['numbers in bold', ['**10**', '9'], ['9', '**10**']],
    ['dates of this kind', ['2026-10-01', '2025-12-31', '2026-02-03 09:00'], ['2025-12-31', '2026-02-03 09:00', '2026-10-01']],
    ['dates with dots', ['1.10.2026', '31.12.2025', '3.2.2026'], ['31.12.2025', '3.2.2026', '1.10.2026']],
    ['the day first where it has to be', ['1/10/2026', '31/12/2025', '3/2/2026'], ['31/12/2025', '3/2/2026', '1/10/2026']],
    ['the month first where it has to be', ['10/1/2026', '12/31/2025', '2/3/2026'], ['12/31/2025', '2/3/2026', '10/1/2026']],
    ['months by their names', ['5 Mar 2026', 'January 7, 2026', '1 February 2026'], ['January 7, 2026', '1 February 2026', '5 Mar 2026']],
    ['words, whatever their case, and versions', ['b', 'A', 'v1.10', 'v1.9'], ['A', 'b', 'v1.9', 'v1.10']],
    ['lists in words by their number', ['10. x', '9. y'], ['9. y', '10. x']],
    ['links by what they show', ['[[z\\|Anna]]', '[[a\\|Zoe]]', 'Bert'], ['[[z\\|Anna]]', 'Bert', '[[a\\|Zoe]]']],
    ['nothing last', ['', '2', '-', '1'], ['1', '2', '', '-']],
  ])('%s', (_name, cells, wanted) => expect(sorted(cells)).toEqual(wanted))

  it('the other way round, and nothing still last', () => expect(sorted(['1', '', '10', '9'], true)).toEqual(['10', '9', '1', '']))

  it('keeps rows that are alike in their order, both ways', () => {
    const alike = table('| a | b |\n|-|-|\n| 1 | x |\n| 0 | y |\n| 1 | z |')
    expect(grid(sortRows(alike, 0, false)).map((row) => row[1])).toEqual(['b', 'y', 'x', 'z'])
    expect(grid(sortRows(alike, 0, true)).map((row) => row[1])).toEqual(['b', 'x', 'z', 'y'])
  })
})

describe('lining up, which only happens when it is asked for', () => {
  it('gives each column one width', () => {
    expect(lineUp(table('|a|bcd|c|\n|-|:-:|-:|\n|word|2|日本|\n|4'))).toBe(
      ['| a    | bcd |    c |', '| ---- | :-: | ---: |', '| word |  2  | 日本 |', '| 4    |     |      |'].join('\n'),
    )
  })
  it('changes nothing the second time', () => {
    const once = lineUp(table(SMALL))
    expect(lineUp(table(once))).toBe(once)
    expect(read(once)).toEqual(read(SMALL))
  })
})

describe('beside the reading view', () => {
  const PIECES = ['a', 'zwei', '', ' ', '\\|', '\\\\|', '`x\\|y`', '[[N\\|w]]', '**b**', 'א', 'x<br>y', '1', '- x', '#', '\\', '|']
  let seed = 7
  const pick = (most: number): number => (seed = (seed * 48271) % 2147483647) % most
  const line = (): string => ['|', '', ' |'][pick(3)]! + Array.from({ length: 1 + pick(4) }, () => PIECES[pick(PIECES.length)]).join([' | ', '|'][pick(2)]!) + ['|', '', ' | '][pick(3)]!

  it('reads the same cells, and writes what is shown there, 3,000 times', () => {
    let tables = 0
    for (let i = 0; i < 3000; i += 1) {
      const source = [line(), ['|-|', '|-|-|', '-|:-:', '|-|-|-|', '|--'][pick(5)], ...Array.from({ length: pick(4) }, line)].join('\n')
      const [block, ...rest] = blocksOf(source)
      if (block?.type !== 'table') continue
      const own = source.split('\n').slice(block.from, block.to).join('\n')
      const one = readTable(own)
      if (!one) continue
      tables += 1
      const shown = read(own)
      expect([shown.length, shown[0]!.length], own).toEqual([one.rows.length, one.columns])
      const [row, column] = [pick(one.rows.length), pick(one.columns)]
      const raw = ['x', '', 'x \\| y', '- x', '1. x', '> x', 'x\\', '#', '```'][pick(9)]!
      const { text } = write(own, row, column, raw)
      const after = blocksOf(text)
      expect(after.map(({ type, from, to }) => [type, from, to]), text).toEqual([['table', 0, block.to - block.from]])
      expect(table(text).rows[row]!.cells[column]?.raw ?? '', text).toBe(raw)
      const now = read(text)
      now.forEach((cells, r) => cells.forEach((cell, c) => {
        if (r !== row || c !== column) expect(cell, `${own}\n->\n${text}`).toBe(shown[r]![c])
      }))
      void rest
    }
    expect(tables).toBeGreaterThan(300)
  })
})

describe('a place in what is shown of a cell', () => {
  it('in the middle of a sign that is written as several is before it, and never behind the end', () => {
    const raw = 'a<br>\\|b'
    expect(shownText(raw)).toBe('a\n|b')
    expect(Array.from({ length: raw.length + 1 }, (_, at) => shownOffset(raw, at))).toEqual([0, 1, 1, 1, 1, 2, 2, 3, 4])
  })
})
