import { describe, expect, it } from 'vitest'

import { addColumn, canMove, columnsOf, moveColumn, orderChange, orderOf, placesOf } from './boardModel'
import { nearest } from './nearest'
import { groupOf, propertiesOf } from './testing'

const [a, b, c] = ['A', 'B', 'C'].map((name) => propertiesOf(name, {}))
const groups = [groupOf('todo', [a!, b!]), groupOf('done', [c!]), groupOf(null)]
const shown = (moved: [string, string][]): Record<string, string[]> =>
  Object.fromEntries(columnsOf(groups, new Map(moved)).map(({ label, rows }) => [label, rows.map(({ facts }) => facts.basename)]))

describe('the columns of a board', () => {
  it('are the groups, with a moved card on top of the one it went to', () => {
    expect(shown([])).toEqual({ todo: ['A', 'B'], done: ['C'], None: [] })
    expect(shown([['B.md', '=done']])).toEqual({ todo: ['A'], done: ['B', 'C'], None: [] })
    expect(shown([['B.md', 'none']])).toEqual({ todo: ['A'], done: ['C'], None: ['B'] })
  })
  it('never lose a card that goes to a column which is gone meanwhile', () => {
    expect(shown([['B.md', '=gone']])).toEqual({ todo: ['A', 'B'], done: ['C'], None: [] })
  })
  it('leave the groups of the query as they were', () => {
    shown([['B.md', '=done']])
    expect(groups[0]!.rows).toHaveLength(2)
    expect(placesOf(groups).get('B.md')).toBe('=todo')
  })
  it('tell a column named "none" from the files without a value', () => {
    expect(columnsOf([groupOf('none'), groupOf(null)], new Map()).map(({ id }) => id)).toEqual(['=none', 'none'])
  })
  it('take cards only for a property of the note, or the folder', () => {
    expect(['note.status', 'file.folder', 'formula.late', 'file.ext', 'file.name'].map(canMove)).toEqual([true, true, false, false, false])
  })
})

describe('the order in the file', () => {
  const order = orderOf(groups.map((group) => ({ group })))
  it('gets a new column before None when that is last, and no column twice', () => {
    expect(order).toEqual(['todo', 'done', null])
    expect(addColumn(order, 'later')).toEqual(['todo', 'done', 'later', null])
    expect(addColumn([null, 'todo'], 'later')).toEqual([null, 'todo', 'later'])
    expect(addColumn(order, 'done')).toBeNull()
  })
  it('moves one column by one, and not over the edge', () => {
    expect(moveColumn(order, 0, 1)).toEqual(['done', 'todo', null])
    expect(moveColumn(order, 2, -1)).toEqual(['todo', null, 'done'])
    expect(moveColumn(order, 0, -1)).toBeNull()
    expect(moveColumn(order, 2, 1)).toBeNull()
  })
  it('is one key of the view, and `undefined` takes it out', () => {
    expect(orderChange(2, ['a'])).toEqual({ kind: 'view', index: 2, key: 'groupOrder', value: ['a'] })
    expect(orderChange(2, undefined).kind === 'view' && 'value' in orderChange(2, undefined)).toBe(true)
  })
})

describe('the card an arrow goes to', () => {
  // Three in a line, then two that are a little lower in the next group.
  const boxes = [
    { left: 0, top: 0, width: 100 }, { left: 110, top: 0, width: 100 }, { left: 220, top: 0, width: 100 },
    { left: 0, top: 200, width: 100 }, { left: 110, top: 200, width: 100 },
  ]
  it('goes by the order to the sides, and by the place up and down', () => {
    expect(nearest(boxes, 2, 'ArrowRight')).toBe(3)
    expect(nearest(boxes, 3, 'ArrowLeft')).toBe(2)
    expect(nearest(boxes, 1, 'ArrowDown')).toBe(4)
    expect(nearest(boxes, 2, 'ArrowDown')).toBe(4)
    expect(nearest(boxes, 3, 'ArrowUp')).toBe(0)
  })
  it('stays at the ends', () => {
    expect([nearest(boxes, 0, 'ArrowLeft'), nearest(boxes, 1, 'ArrowUp'), nearest(boxes, 4, 'ArrowRight'), nearest(boxes, 4, 'ArrowDown')]).toEqual([-1, -1, -1, -1])
  })
})
