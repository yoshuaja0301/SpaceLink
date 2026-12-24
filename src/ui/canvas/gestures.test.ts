import { describe, expect, it } from 'vitest'

import { arrow, card, group } from '../../core/canvas/testing'
import type { CanvasModel, CanvasNode } from '../../core/canvas/types'
import { begin, beginPinch, follow, followPinch, wheeled } from './gestures'
import type { Board, Gesture, Hit, Press } from './gestures'

const model: CanvasModel = {
  nodes: [group('g', -40, -40, 300, 500), card('a', 0, 0), card('b', 0, 200), card('far', 1000, 1000)],
  edges: [arrow('e', 'a', 'b')],
}
const board = (more: Partial<Board> = {}): Board => ({ model, view: { x: 0, y: 0, zoom: 1 }, chosen: new Set(), locked: false, ...more })
const at = (x: number, y: number, more: Partial<Press> = {}): Press => ({
  x, y, button: 0, pointer: 'mouse', shift: false, alt: false, mod: false, space: false, ...more,
})
const onCard: Hit = { on: 'card', id: 'a' }
const node = (now: CanvasModel, id: string): CanvasNode => now.nodes.find((one) => one.id === id)!

/** The canvas after a drag from `from` to `to`. */
function dragged(hit: Hit, from: Press, to: Press, on = board()): CanvasModel {
  const gesture = begin(hit, from, on)!
  return follow(gesture, to, on).change!(on.model)
}

describe('what a press begins', () => {
  const does = (hit: Hit, press: Press, on?: Partial<Board>): Gesture['does'] | null => begin(hit, press, board(on))?.does ?? null

  it.each([
    ['the mouse on nothing', { on: 'nothing' }, at(0, 0), {}, 'choose'],
    ['a finger on nothing', { on: 'nothing' }, at(0, 0, { pointer: 'touch' }), {}, 'view'],
    ['the mouse on a card', onCard, at(5, 5), {}, 'move'],
    ['a finger on a card that is not chosen', onCard, at(5, 5, { pointer: 'touch' }), {}, 'view'],
    ['a finger on one that is', onCard, at(5, 5, { pointer: 'touch' }), { chosen: new Set(['a']) }, 'move'],
    ['the middle button on a card', onCard, at(5, 5, { button: 1 }), {}, 'view'],
    ['the space bar on a card', onCard, at(5, 5, { space: true }), {}, 'view'],
    ['the right button', onCard, at(5, 5, { button: 2 }), {}, null],
    ['the inside of a group', { on: 'group', id: 'g' }, at(5, 150), {}, 'choose'],
    ['the inside of one that is chosen', { on: 'group', id: 'g' }, at(5, 150), { chosen: new Set(['g']) }, 'move'],
    ['a card of a locked canvas', onCard, at(5, 5), { locked: true }, 'view'],
    ['a dot', { on: 'dot', id: 'a', side: 'right' }, at(200, 50), {}, 'arrow'],
    ['a corner', { on: 'handle', id: 'a', handle: 'se' }, at(200, 100), {}, 'size'],
  ] as const)('%s', (_, hit, press, on, what) => {
    expect(does(hit, press, on)).toBe(what)
  })
})

describe('moving cards', () => {
  it('goes to the grid, and with Ctrl exactly where the pointer is', () => {
    expect(node(dragged(onCard, at(10, 10), at(523, 611)), 'a')).toMatchObject({ x: 520, y: 600 })
    expect(node(dragged(onCard, at(10, 10), at(523, 611, { mod: true })), 'a')).toMatchObject({ x: 513, y: 601 })
  })

  it('keeps one direction with Shift', () => {
    expect(node(dragged(onCard, at(10, 10), at(523, 111, { shift: true })), 'a')).toMatchObject({ y: 0 })
  })

  it('counts pixels of the screen at any zoom', () => {
    const on = board({ view: { x: 0, y: 0, zoom: 0.5 } })
    expect(node(dragged(onCard, at(0, 0), at(300, 300, { mod: true }), on), 'a')).toMatchObject({ x: 600, y: 600 })
  })

  it('takes the cards of a group along, and all that are chosen', () => {
    const on = board({ chosen: new Set(['g', 'far']) })
    const now = dragged({ on: 'group', id: 'g' }, at(0, 0), at(100, 0, { mod: true }), on)
    expect(now.nodes.map(({ x }) => x)).toEqual([60, 100, 100, 1100])
  })

  it('makes copies with Alt, the same ones in every frame, and leaves the first where they are', () => {
    const on = board({ chosen: new Set(['a', 'b']) })
    const gesture = begin(onCard, at(0, 0), on)!
    const first = follow(gesture, at(300, 0, { alt: true, mod: true }), on)
    const second = follow(gesture, at(400, 0, { alt: true, mod: true }), on)
    expect([...second.chosen!]).toEqual([...first.chosen!])
    const now = second.change!(model)
    expect(now.nodes).toHaveLength(6)
    expect(node(now, 'a')).toBe(node(model, 'a'))
    expect(now.nodes.slice(4).map(({ x }) => x)).toEqual([400, 400])
    // The arrow between them is copied too, and joins the copies.
    expect(now.edges[1]).toMatchObject({ fromNode: now.nodes[4]!.id, toNode: now.nodes[5]!.id })
  })

  it('is made to the canvas as it is at the end, which somebody else may have changed', () => {
    const gesture = begin(onCard, at(0, 0), board())!
    const { change } = follow(gesture, at(500, 0, { mod: true }), board())
    const theirs = { ...model, nodes: model.nodes.map((one) => (one.id === 'b' ? { ...one, x: 77 } : one)) }
    const now = change!(theirs)
    expect([node(now, 'a').x, node(now, 'b').x]).toEqual([500, 77])
  })
})

describe('the size of a card', () => {
  const corner: Hit = { on: 'handle', id: 'a', handle: 'se' }
  it('is not less than can be used, and keeps its shape with Shift', () => {
    expect(node(dragged(corner, at(200, 100), at(-900, -900, { mod: true })), 'a')).toMatchObject({ x: 0, y: 0, width: 60, height: 40 })
    expect(node(dragged(corner, at(200, 100), at(400, 100, { shift: true })), 'a')).toMatchObject({ width: 400, height: 200 })
  })
})

describe('an arrow that is drawn', () => {
  const gesture = begin({ on: 'dot', id: 'a', side: 'bottom' }, at(100, 100), board())!
  it('goes to the card under the pointer, at its nearest side', () => {
    expect(follow(gesture, at(100, 210), board()).arrow).toMatchObject({ over: 'b', to: { side: 'top' } })
  })
  it('goes to a group only near its edge, as there is room for a card in it', () => {
    expect(follow(gesture, at(230, 150), board()).arrow!.over).toBeNull()
    expect(follow(gesture, at(255, 150), board()).arrow!.over).toBe('g')
  })
  it('never to the card it comes from', () => {
    expect(follow(gesture, at(100, 50), board()).arrow!.over).not.toBe('a')
  })
})

it('a rectangle chooses what is in it, and with Shift adds it', () => {
  const press = at(-20, -20, { shift: true })
  const on = board({ chosen: new Set(['far']) })
  expect([...follow(begin({ on: 'nothing' }, press, on)!, at(210, 110), on).chosen!]).toEqual(['far', 'a'])
  const alone = begin({ on: 'nothing' }, at(-20, -20), on)!
  expect([...follow(alone, at(210, 110), on).chosen!]).toEqual(['a'])
})

it('two fingers keep what is between them between them', () => {
  const pinch = beginPinch({ x: 0, y: 0, zoom: 1 }, at(100, 100), at(200, 100))
  const view = followPinch(pinch, at(100, 200), at(300, 200))
  expect(view.zoom).toBe(2)
  // 150, 100 of the canvas was in the middle; it is at 200, 200 of the screen now.
  expect([(150 - view.x) * view.zoom, (100 - view.y) * view.zoom]).toEqual([200, 200])
})

describe('the wheel', () => {
  const wheel = { x: 100, y: 100, dx: 0, dy: 100, unit: 0, shift: false, zoom: false }
  const view = { x: 0, y: 0, zoom: 0.5 }
  it('moves down, sideways with Shift, and zooms at the pointer with Ctrl', () => {
    expect(wheeled(view, wheel, 600)).toEqual({ x: 0, y: 200, zoom: 0.5 })
    expect(wheeled(view, { ...wheel, shift: true }, 600)).toEqual({ x: 200, y: 0, zoom: 0.5 })
    const near = wheeled(view, { ...wheel, dy: -100, zoom: true }, 600)
    expect(near.zoom).toBeGreaterThan(0.5)
    expect((200 - near.x) * near.zoom).toBeCloseTo(100)
  })
})
