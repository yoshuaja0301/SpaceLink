import { describe, expect, it } from 'vitest'

import { readTable, type Table } from '../../../core/markdown/table'
import { cellAfter } from './sameCell'

const table = (...rows: string[]): Table => readTable(['| Who | State | Prio |', '| --- | --- | --- |', ...rows].join('\n'))!
const [ADA, BO, CY] = ['| Ada | todo | high |', '| Bo | todo | high |', '| Cy | done | low |']

/** The row that `from` is in `after`: its first cell, or null. `column` is the cell somebody writes in. */
function rowAfter(before: readonly string[], after: readonly string[], column = 0, from = 1, isStrict = false): string | null {
  const now = table(...after)
  const found = cellAfter(table(...before), now, { row: from, column }, null, isStrict)
  return found && now.rows[found.row]!.cells[0]!.raw
}

describe('a row that was changed itself', () => {
  it.each<[string, string[], string[], string | null]>([
    ['one of its cells', [ADA, BO, CY], ['| Ada | done | high |', BO, CY], 'Ada'],
    ['two of its cells, with the name kept in one', [ADA, BO, CY], ['| Ada Lovelace | todo | low |', BO, CY], 'Ada Lovelace'],
    ['its name', [ADA, BO, CY], ['| Eve | todo | high |', BO, CY], 'Eve'],
    ['a letter in its name, and one in that of the next row', [ADA, BO, CY], ['| Adam | todo | high |', '| Bob | todo | high |', CY], 'Adam'],
    ['the same cell in several rows', [ADA, BO, CY], ['| Ada | done | high |', '| Bo | done | high |', CY], 'Ada'],
    ['a new row above it at the same time', [ADA, BO, CY], ['| Eve | todo | high |', '| Adam | todo | high |', BO, CY], 'Adam'],
    ['a state, while one with the same cells comes above it', [ADA, BO, CY], ['| Eve | todo | high |', '| Ada | done | low |', BO, CY], null],
  ])('%s', (_what, before, after, wanted) => expect(rowAfter(before, after)).toBe(wanted))

  it('stays the one it is while two rows change places in one column', () => {
    const before = ['| Ada | todo | high |', '| Bo | done | high |']
    const after = ['| Ada | done | high |', '| Bo | todo | high |']
    expect(rowAfter(before, after)).toBe('Ada')
  })
})

describe('an empty cell, or one of a row that went elsewhere, is known by the rest of its row', () => {
  const [PAINT, SAND, OIL] = ['| Paint | 3 May |  |', '| Sand | 9 May |  |', '| Oil | 9 May | x |']
  const EMPTY = '|  |  |  |'
  it.each<[string, string[], string[], number, string | null]>([
    ['a date in its row', [PAINT, SAND], ['| Paint | 5 May |  |', SAND], 1, 'Paint'],
    ['an amount in its row', ['| Paint | 100 EUR |  |', SAND], ['| Paint | 120 EUR |  |', SAND], 1, 'Paint'],
    ['a state in its row', ['| Paint | todo |  |', SAND], ['| Paint | done |  |', SAND], 1, 'Paint'],
    ['a date in its row, and the row above it went', [SAND, PAINT], ['| Paint | 5 May |  |'], 2, 'Paint'],
    ['the dates of two rows', [PAINT, SAND], ['| Paint | 5 May |  |', '| Sand | 8 May |  |'], 1, 'Paint'],
    ['another row with the same date is at its place', [PAINT, SAND], ['| Wax | 3 May |  |', SAND], 1, null],
    ['only the number of the row is the same', ['| 1 | Paint |  |', SAND], ['| 1 | Wax |  |', SAND], 1, null],
    ['only a word is the same that other rows have too', ['| todo | Paint |  |', '| todo | Sand |  |'], ['| todo | Wax |  |', '| todo | Sand |  |'], 1, null],
    ['somebody filled another cell of the empty row', [OIL, EMPTY], [OIL, '| Wax |  |  |'], 2, 'Wax'],
    ['somebody filled two cells of the empty row', [OIL, EMPTY, SAND], [OIL, '| Wax | 1 May |  |', SAND], 2, 'Wax'],
    ['somebody filled another cell of the empty row and changed a row elsewhere', [PAINT, OIL, EMPTY], ['| Paint | 5 May |  |', OIL, '| Wax |  |  |'], 3, 'Wax'],
    ['a date in its row, and somebody filled an empty row elsewhere', [PAINT, OIL, EMPTY], ['| Paint | 5 May |  |', OIL, '| Wax |  |  |'], 1, 'Paint'],
    ['somebody filled that very cell of the empty row', [OIL, EMPTY], [OIL, '|  |  | y |'], 2, null],
    ['the empty row went, and the next one was changed', [EMPTY, SAND], ['| Sand | 8 May |  |'], 1, null],
  ])('%s', (_what, before, after, from, wanted) => expect(rowAfter(before, after, 2, from)).toBe(wanted))

  const DONE = '| Ada | done | high |'
  it.each<[string, string[], string[], string | null]>([
    ['it was changed and is at the end now', [ADA, BO, CY], [BO, CY, DONE], 'Ada'],
    ['the same with a new row at its old place', [ADA, BO, CY], ['| Eve |  | low |', BO, CY, DONE], 'Ada'],
    ['too little of it is left', [ADA, BO, CY], [BO, CY, '| Ada | done | low |'], null],
    ['the cell itself is another one', [ADA, BO, CY], [BO, CY, '| Ada | todo | low |'], null],
    ['there are two of that name', [ADA, BO, CY], [BO, CY, DONE, '| Ada | todo | low |'], null],
    ['one of another name has more of its cells', [ADA, BO, CY], [BO, CY, DONE, '| Eve | todo | high |'], null],
  ])('%s', (_what, before, after, wanted) => expect(rowAfter(before, after, 2)).toBe(wanted))
})

describe('a row that is gone is not taken for another one', () => {
  const CALL = ['| Call the bank |  |  |', '| Rest | Bo | 1 |']
  it.each<[string, string[], string[]]>([
    ['the next one has a new name', [ADA, BO, CY], ['| Bob | todo | high |', CY]],
    ['the next one has a new name nobody would know', [ADA, BO, CY], ['| Eve | todo | high |', CY]],
    ['the next one has a new name, and one is added behind it', [ADA, BO, CY], ['| Bob | todo | high |', '| Eve | todo | high |', CY]],
    ['one like it is added at the end', [ADA, BO, CY], [BO, CY, '| Eve | todo | high |']],
    ['another one with a common word is at its place', CALL, ['| Buy the milk | Ada |  |', '| Rest | Bo | 1 |']],
    ['another one with a common word is at the end', CALL, ['| Rest | Bo | 1 |', '| Buy the milk | Ada |  |']],
    ['another day is at its place', ['| 2026-12-24 |  |  |', CY], ['| 2026-12-31 | swim |  |', CY]],
    ['another number is at its place', ['| Room 1 |  |  |', CY], ['| Room 2 | Bo |  |', CY]],
  ])('%s', (_what, before, after) => expect(rowAfter(before, after)).toBeNull())

  it('nor for one with the very cell that was written in, when that is the next row', () => {
    expect(rowAfter([ADA, BO, CY], ['| Bob | todo | high |', '| Eve | todo | high |', CY], 1)).toBeNull()
  })

  it('nor when it only looks alike without the column that told them apart', () => {
    const now = readTable('| State | Prio |\n| --- | --- |\n| todo | high |\n| done | low |')!
    expect(cellAfter(table(ADA, BO, CY), now, { row: 1, column: 1 })).toBeNull()
  })
})

describe('a row at its old place is not taken for it while its own one stands elsewhere', () => {
  const [PAINT, SAND] = ['| Paint | todo | high |', '| Sand | todo | low |']
  const [DOING, OIL] = ['| doing | Paint |  |', '| done | Oil | ok |']
  it.each<[string, string[], string[], number, number, string | null]>([
    ['it was changed and went up, and a new one has the very cell', [PAINT, SAND], ['| Sand | todo | high |', PAINT, '| Wax | todo | mid |'], 1, 2, 'Sand'],
    ['the same, and that cell was changed in it', [PAINT, SAND], ['| Sand | doing | low |', PAINT, '| Wax | todo | mid |'], 1, 2, null],
    ['its state changed, and a new one has the old state', [DOING, '| todo | Sand |  |', OIL], ['| doing | Wax |  |', '| todo | Sand |  |', OIL, '| done | Paint |  |'], 2, 1, null],
    ['somebody else has it now, and a new one is for the first', ['| Ada | Paint |  |', '| Bo | Sand |  |'], ['| Ada | Wax |  |', '| Bo | Sand |  |', '| Cy | Paint |  |'], 2, 1, null],
    ['a new one is as much like it', [ADA, BO, CY], ['| Eve | todo | high |', BO, CY, '| Ada | done | high |'], 2, 1, null],
    ['only its first cell is left, and not the one written in', ['| Ada | Paint |  |', CY], ['| Ada | Wax |  |', CY], 1, 1, null],
  ])('%s', (_what, before, after, column, from, wanted) => expect(rowAfter(before, after, column, from)).toBe(wanted))
})

describe('before something is deleted', () => {
  it.each<[string, string[], string[]]>([
    ['the row was changed', [ADA, BO, CY], ['| Ada | done | high |', BO, CY]],
    ['the next row was changed and it is gone', [ADA, BO, CY], ['| Bob | todo | high |', CY]],
    ['somebody filled the empty row', ['|  |  |  |', CY], ['| Oil | Cy |  |', CY]],
  ])('%s: it cannot be told', (_what, before, after) => expect(rowAfter(before, after, 0, 1, true)).toBeNull())

  it('a row that is as it was is found', () => {
    expect(rowAfter([ADA, BO, CY], [CY, '| Bob | todo | high |', ADA], 0, 1, true)).toBe('Ada')
  })
})

it('a long table that was rewritten is compared in no time', () => {
  const rows = (names: string): string[] => Array.from({ length: 1500 }, (_none, i) => `| ${names} ${i} | todo | high |`)
  const start = performance.now()
  expect(rowAfter(rows('Old'), rows('New'))).toBeNull()
  expect(performance.now() - start).toBeLessThan(2000)
})
