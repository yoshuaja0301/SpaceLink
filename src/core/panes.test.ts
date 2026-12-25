import { describe, expect, it } from 'vitest'

import type { PaneSide, Placed } from './panes'
import { columnsOf, dropSide, mended, paneBeside, paneToGoTo, whyNotSplit, withNewPane, withTabSplitOff, withoutPane } from './panes'

/** `ab c` is a column of a above b, and beside it one of c. */
const panes = (shape: string): Placed[] =>
  shape.split(' ').flatMap((column) => [...column].map((id, row) => ({ id, ...(row > 0 && { under: true }) })))
const shape = (list: readonly Placed[]): string => columnsOf(list).map((column) => column.map(({ id }) => id).join('')).join(' ')

describe('the columns', () => {
  it('are read from the flat list', () => {
    expect(columnsOf(panes('ab c de')).map((column) => column.map(({ id }) => id))).toEqual([['a', 'b'], ['c'], ['d', 'e']])
    expect(columnsOf([])).toEqual([])
  })

  it('never begin with a pane that stands below another, and hold two', () => {
    expect(mended([{ id: 'a', under: true }, { id: 'b', under: true }])).toEqual([{ id: 'a' }, { id: 'b', under: true }])
    const third = [{ id: 'a' }, { id: 'b', under: true }, { id: 'c', under: true }, { id: 'd', under: true }]
    expect(mended(third)).toEqual([{ id: 'a' }, { id: 'b', under: true }, { id: 'c' }, { id: 'd', under: true }])
  })

  it('leave panes that are right already as they are', () => {
    const list = panes('ab c')
    expect(mended(list).every((pane, at) => pane === list[at])).toBe(true)
  })

  it('are right after closing every pane in every order', () => {
    const all = panes('ab cd ef')
    let orders = 0
    const close = (left: readonly Placed[], expected: string): void => {
      expect(shape(left)).toBe(expected)
      expect(left[0]?.under).toBeUndefined()
      if (left.length === 0) return void (orders += 1)
      for (const { id } of left) {
        // Nothing changes its column: what is left of each stands where it stood.
        close(withoutPane(left, id), expected.split(' ').map((column) => column.replace(id, '')).filter(Boolean).join(' '))
      }
    }
    close(all, 'ab cd ef')
    expect(orders).toBe(720)
  })
})

describe('a new pane', () => {
  const add = (from: string, at: string, side: PaneSide): string | null => {
    const made = withNewPane(panes(from), at, side, { id: 'x' })
    return made && shape(made)
  }

  it('goes to the right of the whole column, or below the one it comes from', () => {
    expect(add('a', 'a', 'right')).toBe('a x')
    expect(add('ab c', 'a', 'right')).toBe('ab x c')
    expect(add('ab c', 'b', 'right')).toBe('ab x c')
    expect(add('a c', 'a', 'under')).toBe('ax c')
    expect(add('a c', 'c', 'under')).toBe('a cx')
  })

  it('has room in three columns of two, and there is a reason where it has none', () => {
    expect(add('a b c', 'a', 'right')).toBeNull()
    expect(add('ab c', 'a', 'under')).toBeNull()
    expect(add('ab c', 'b', 'under')).toBeNull()
    expect(add('ab cd e', 'e', 'under')).toBe('ab cd ex')
    expect(whyNotSplit(panes('a b c'), 'a', 'right')).toBe('There is room for three panes beside each other.')
    expect(whyNotSplit(panes('ab c'), 'b', 'under')).toBe('There is room for two panes below each other.')
    expect(whyNotSplit(panes('ab c'), 'c', 'under')).toBeNull()
  })
})

describe('a tab that gets a pane of its own', () => {
  const move = (from: string, source: string, isOnly: boolean, at: string, side: PaneSide): string | null => {
    const made = withTabSplitOff(panes(from), source, isOnly, at, side, { id: 'x' })
    return made && shape(made)
  }

  it('leaves its pane, which goes when it was the only one there', () => {
    expect(move('a b', 'a', false, 'b', 'under')).toBe('a bx')
    expect(move('a b', 'a', true, 'b', 'under')).toBe('bx')
    expect(move('ab c', 'a', true, 'b', 'under')).toBe('bx c')
    expect(move('ab c', 'a', true, 'c', 'right')).toBe('b c x')
  })

  it('may take the room its own pane had', () => {
    expect(move('a b c', 'a', true, 'c', 'right')).toBe('b c x')
    expect(move('a b c', 'a', false, 'c', 'right')).toBeNull()
  })

  it('goes nowhere when it is alone in the pane it is dropped on', () => {
    expect(move('a b', 'a', true, 'a', 'under')).toBeNull()
  })
})

describe('the pane beside another', () => {
  const at = (from: string, id: string, side: 'left' | 'right' | 'above' | 'below'): string | undefined => paneBeside(panes(from), id, side)?.id

  it('is the one in the same row, or the last of a shorter column', () => {
    expect(at('ab cd', 'b', 'right')).toBe('d')
    expect(at('ab c', 'b', 'right')).toBe('c')
    expect(at('ab c', 'c', 'left')).toBe('a')
    expect(at('ab c', 'a', 'below')).toBe('b')
    expect(at('ab c', 'b', 'above')).toBe('a')
  })

  it('is none at the edge', () => {
    for (const side of ['left', 'right', 'above', 'below'] as const) expect(at('a', 'a', side)).toBeUndefined()
    expect(at('a b', 'z', 'right')).toBeUndefined()
  })

  it('is the one to go to when a pane closes: the other of its column, else the one before', () => {
    expect(paneToGoTo(panes('ab c'), 'b')?.id).toBe('a')
    expect(paneToGoTo(panes('ab c'), 'a')?.id).toBe('b')
    expect(paneToGoTo(panes('ab c'), 'c')?.id).toBe('b')
    expect(paneToGoTo(panes('a b'), 'a')?.id).toBe('b')
    expect(paneToGoTo(panes('a'), 'a')).toBeUndefined()
  })
})

describe('where a tab is dropped', () => {
  const box = { left: 100, top: 50, width: 400, height: 200 }

  it('is the right or the lower quarter, or the pane itself', () => {
    expect(dropSide(300, 100, box)).toBeNull()
    expect(dropSide(450, 100, box)).toBe('right')
    expect(dropSide(300, 230, box)).toBe('under')
    // In the corner the nearer edge wins.
    expect(dropSide(495, 215, box)).toBe('right')
    expect(dropSide(420, 249, box)).toBe('under')
    expect(dropSide(110, 60, { ...box, width: 0, height: 0 })).toBeNull()
  })
})
