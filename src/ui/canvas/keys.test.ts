import { expect, it } from 'vitest'

import { keyAction } from './keys'

const key = (name: string, more: object = {}) => keyAction({ key: name, code: '', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...more })

it('moves by a step of the grid, and by a pixel with Shift', () => {
  expect(key('ArrowLeft')).toEqual({ do: 'move', dx: -20, dy: 0 })
  expect(key('ArrowDown', { shiftKey: true })).toEqual({ do: 'move', dx: 0, dy: 1 })
})

it('knows the digits by their place, as Shift and a digit is another sign on every keyboard', () => {
  expect(key('"', { code: 'Digit2', shiftKey: true })).toEqual({ do: 'show-chosen' })
  expect(key('@', { code: 'Digit2', shiftKey: true })).toEqual({ do: 'show-chosen' })
})

it('leaves every other key to whoever wants it', () => {
  for (const [name, more] of [['s', { ctrlKey: true }], ['p', { ctrlKey: true, shiftKey: true }], ['n', { ctrlKey: true }], ['c', { ctrlKey: true }], ['n', { altKey: true }], ['x', {}]] as const) {
    expect(key(name, more)).toBeNull()
  }
})

it('takes the key of a Mac for the one of the others', () => {
  expect(key('z', { metaKey: true })).toEqual({ do: 'undo' })
  expect(key('Z', { metaKey: true, shiftKey: true })).toEqual({ do: 'redo' })
})
