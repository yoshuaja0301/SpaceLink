import { describe, expect, it } from 'vitest'

import {
  boundsOf,
  boxOf,
  distanceToEdge,
  edgeAt,
  edgeEnds,
  edgeShape,
  fit,
  LEAST_ZOOM,
  MOST_ZOOM,
  nearestSide,
  nodeAt,
  nodesById,
  nodesSelectedBy,
  nodesTouching,
  resizeBox,
  seenBy,
  snapMove,
  snapResize,
  toCanvas,
  toScreen,
  zoomAt,
} from './geometry'
import type { Box, Handle } from './geometry'
import { moveNodes } from './ops'
import { arrow, below, bigCanvas, card, group, pick, randomFrom, usualTime } from './testing'
import { SIDES } from './types'
import type { CanvasNode } from './types'

const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height })
const nodes: CanvasNode[] = [group('g', -50, -50, 800, 300), card('a'), card('b', 400), card('over', 100, 50)]
const known = nodesById(nodes)

describe('boxes', () => {
  it('are found around cards', () => {
    expect(boundsOf([card('a'), card('b', 400, -30)])).toEqual(box(0, -30, 600, 130))
    expect(boundsOf([])).toBeNull()
  })

  it('stay in places a screen can show', () => {
    const wild = card('w', 1e308, -1e308, { width: -5, height: 1e308 })
    for (const value of Object.values(boxOf(wild))) expect(Math.abs(value)).toBeLessThanOrEqual(10_000_000)
    expect(boxOf(wild).width).toBe(0)
  })
})

describe('arrows', () => {
  it('go from the middle of a side to the middle of a side', () => {
    const given = edgeEnds(arrow('e', 'a', 'b', { fromSide: 'top', toSide: 'bottom' }), known)
    expect(given).toEqual({ from: { x: 100, y: 0, side: 'top' }, to: { x: 500, y: 100, side: 'bottom' } })
    // Without sides: the pair that is nearest. With one: the nearest to it.
    expect(edgeEnds(arrow('e', 'a', 'b'), known)).toMatchObject({ from: { side: 'right' }, to: { side: 'left' } })
    expect(edgeEnds(arrow('e', 'b', 'a', { fromSide: 'right' }), known)).toMatchObject({ from: { side: 'right' } })
    expect(edgeEnds(arrow('e', 'a', 'ghost'), known)).toBeNull()
  })

  it('leave straight and have heads that point at the card', () => {
    const shape = edgeShape(arrow('e', 'a', 'b'), known)!
    expect(shape.path).toBe('M200,50C300,50 300,50 400,50')
    expect(shape.middle).toEqual({ x: 300, y: 50 })
    expect(shape.heads.from).toBeNull()
    expect(shape.heads.to?.map(({ x, y }) => [x, y])).toEqual([
      [400, 50],
      [388, 44],
      [388, 56],
    ])
    expect(edgeShape(arrow('e', 'a', 'b', { fromEnd: 'arrow', toEnd: 'none' }), known)!.heads).toMatchObject({
      to: null,
    })
  })

  it('are drawn from numbers only, whatever the file says', () => {
    const wild = nodesById([card('a', -1e308, 1e308), card('b', 1e308, -1e308, { width: 1e308 })])
    for (const [from, to] of [
      ['a', 'b'],
      ['a', 'a'],
    ] as const) {
      const shape = edgeShape(arrow('e', from, to), wild)!
      expect(shape.path).toMatch(/^M-?[\d.]+,-?[\d.]+C(-?[\d.]+,-?[\d.]+ ?){3}$/)
      expect(Number.isFinite(shape.middle.x + shape.middle.y)).toBe(true)
    }
  })

  it('are hit on the line and not beside it', () => {
    const shape = edgeShape(arrow('e', 'a', 'b', { fromSide: 'bottom', toSide: 'top' }), known)!
    expect(distanceToEdge(shape, shape.middle, 5)).toBeLessThan(2)
    expect(distanceToEdge(shape, { x: shape.middle.x, y: shape.middle.y + 80 }, 5)).toBe(Infinity)
    expect(distanceToEdge(shape, { x: 5000, y: 5000 }, 5)).toBe(Infinity)
    const edges = [arrow('one', 'a', 'b'), arrow('two', 'a', 'b')]
    expect(edgeAt(edges, nodes, { x: 300, y: 52 }, 6)?.id).toBe('two')
    expect(edgeAt(edges, nodes, { x: 300, y: 70 }, 6)).toBeNull()
  })

  it('are found the quick way just as by looking at every curve', () => {
    const random = randomFrom(6)
    const some = Array.from({ length: 12 }, (_, at) => card(`n${at}`, below(random, 1500), below(random, 1500)))
    const all = nodesById(some)
    const edges = some.map((node, at) =>
      arrow(`e${at}`, node.id, pick(random, some).id, { fromSide: pick(random, SIDES) }),
    )
    let found = 0
    for (let turn = 0; turn < 3000; turn += 1) {
      const point = { x: below(random, 2200) - 300, y: below(random, 2200) - 300 }
      const away = Math.min(...edges.map((edge) => distanceToEdge(edgeShape(edge, all)!, point, 30)))
      const hit = edgeAt(edges, some, point, 30)
      expect(hit !== null).toBe(away <= 30)
      if (!hit) continue
      found += 1
      expect(distanceToEdge(edgeShape(hit, all)!, point, 30)).toBe(away)
    }
    expect(found).toBeGreaterThan(200)
  })

  it('end at the side the pointer is nearest to', () => {
    expect(nearestSide(box(0, 0, 200, 100), { x: 190, y: 50 })).toBe('right')
    expect(nearestSide(box(0, 0, 200, 100), { x: 100, y: 5 })).toBe('top')
  })
})

describe('what is under the pointer', () => {
  it('is the front card, and a group only beside its cards', () => {
    expect(nodeAt(nodes, { x: 150, y: 75 })?.id).toBe('over')
    expect(nodeAt(nodes, { x: 10, y: 10 })?.id).toBe('a')
    expect(nodeAt(nodes, { x: 350, y: 10 })?.id).toBe('g')
    expect(nodeAt([...nodes, group('late', 0, 0, 50, 50)], { x: 10, y: 10 })?.id).toBe('a')
    expect(nodeAt(nodes, { x: 5000, y: 10 })).toBeNull()
  })

  it('selects a group only as a whole', () => {
    const found = (area: Box): string =>
      nodesSelectedBy(nodes, area)
        .map((node) => node.id)
        .join(' ')
    expect(found(box(-10, -10, 150, 100))).toBe('a over')
    expect(found(box(-60, -60, 900, 900))).toBe('g a b over')
    expect(nodesTouching(nodes, box(-10, -10, 50, 50)).map((node) => node.id)).toEqual(['g', 'a'])
  })
})

describe('the view', () => {
  const size = { width: 1000, height: 600 }

  it('turns places of the screen into places of the canvas and back', () => {
    const view = { x: -30, y: 12, zoom: 0.4 }
    const point = toCanvas(view, toScreen(view, { x: 77, y: -8 }))
    expect([point.x, point.y]).toEqual([expect.closeTo(77), expect.closeTo(-8)])
    expect(seenBy(view, size)).toEqual(box(-30, 12, 2500, 1500))
  })

  it('zooms around the pointer, within limits', () => {
    const at = { x: 300, y: 200 }
    const view = { x: 10, y: 20, zoom: 1 }
    const near = zoomAt(view, at, 2)
    expect(toCanvas(near, at)).toEqual(toCanvas(view, at))
    expect(zoomAt(view, at, 1e9).zoom).toBe(MOST_ZOOM)
    expect(zoomAt(view, at, 0).zoom).toBe(LEAST_ZOOM)
    expect(zoomAt(view, at, Number.NaN)).toEqual(view)
  })

  it('shows all of a box in the middle, and never larger than it is', () => {
    const view = fit(box(0, 0, 4000, 1000), size)
    expect(view.zoom).toBeCloseTo(0.23)
    expect(toScreen(view, { x: 2000, y: 500 })).toEqual({ x: expect.closeTo(500), y: expect.closeTo(300) })
    expect(fit(box(0, 0, 10, 10), size).zoom).toBe(1)
    for (const [bounds, screen] of [
      [null, size],
      [box(0, 0, 0, 0), size],
      [box(0, 0, 4e7, 4e7), size],
      [box(0, 0, 9, 9), { width: 0, height: 0 }],
    ] as const)
      for (const value of Object.values(fit(bounds, screen))) expect(Number.isFinite(value)).toBe(true)
  })
})

describe('snapping', () => {
  it('goes to the edges and middles of near cards, else to the grid', () => {
    const other = box(403, 300, 200, 100)
    // Left on left; nothing near it in height.
    const left = snapMove(box(399, 87, 90, 50), [other])
    expect(left.box).toEqual(box(403, 80, 90, 50))
    expect(left.guides).toEqual([{ axis: 'x', at: 403, from: 87, to: 400 }])
    expect(snapMove(box(455, 87, 100, 50), [other]).box.x).toBe(453)
    expect(snapMove(box(399, 87, 90, 50), [box(403, 3000, 200, 100)]).box).toEqual(box(400, 80, 90, 50))
    expect(snapMove(box(399, 87, 90, 50), [other], { reach: 1 }).guides).toEqual([])
    expect(snapMove(box(-9, 11, 90, 50), []).box).toMatchObject({ x: expect.closeTo(0), y: 20 })
  })

  it('resizes by each handle, and the other side stays', () => {
    const start = box(100, 100, 200, 100)
    const by = { x: 30, y: -20 }
    const expected: Record<Handle, Box> = {
      n: box(100, 80, 200, 120),
      ne: box(100, 80, 230, 120),
      e: box(100, 100, 230, 100),
      se: box(100, 100, 230, 80),
      s: box(100, 100, 200, 80),
      sw: box(130, 100, 170, 80),
      w: box(130, 100, 170, 100),
      nw: box(130, 80, 170, 120),
    }
    for (const [handle, result] of Object.entries(expected))
      expect(resizeBox(start, handle as Handle, by)).toEqual(result)
    expect(resizeBox(start, 'nw', { x: 900, y: 900 })).toEqual(box(240, 160, 60, 40))
    expect(resizeBox(start, 'se', { x: 100, y: 0 }, true)).toEqual(box(100, 100, 300, 150))
    expect(resizeBox(start, 'se', { x: -900, y: -900 }, true)).toEqual(box(100, 100, 80, 40))
  })

  it('snaps only the side that is dragged', () => {
    const { box: result, guides } = snapResize(box(7, 7, 190, 100), 'e', [box(200, 150, 100, 100)])
    expect(result).toEqual(box(7, 7, 193, 100))
    expect(guides).toEqual([{ axis: 'x', at: 200, from: 7, to: 250 }])
    expect(snapResize(box(7, 7, 190, 100), 'nw', []).box).toEqual(box(0, 0, 197, 107))
  })

  it('gives finite numbers for anything', () => {
    const random = randomFrom(4)
    const any = (): number => pick(random, [0, -1, 1e308, -1e308, 0.1, below(random, 1000)])
    for (let turn = 0; turn < 2000; turn += 1) {
      const other = card('o', any(), any(), { width: any(), height: any() })
      const mine = boxOf(card('m', any(), any(), { width: any(), height: any() }))
      const handle = pick<Handle>(random, ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'])
      const results = [
        snapMove(mine, [other]).box,
        snapResize(mine, handle, [other]).box,
        resizeBox(mine, handle, { x: 5, y: 5 }, true),
        fit(boundsOf([other, mine]), { width: 800, height: 600 }),
      ]
      for (const value of results.flatMap((result) => Object.values(result))) expect(Number.isFinite(value)).toBe(true)
    }
  })
})

describe('2,000 cards', () => {
  /** Twice a frame, since the tests share the machine with other work; it takes 4 to 5 ms of processor time. */
  const MOST = 2 * (1000 / 60)
  const model = bigCanvas(2000)
  const screen = { width: 1600, height: 900 }

  it('are dragged at 60 frames a second', () => {
    const some = model.nodes.filter((_, at) => at % 10 === 0).map((node) => node.id)
    const chosen = new Set(some)
    const start = boundsOf(model.nodes.filter((node) => chosen.has(node.id)))!
    const others = model.nodes.filter((node) => !chosen.has(node.id))
    const time = usualTime((turn) => {
      const wanted = { ...start, x: start.x + turn * 3, y: start.y + turn }
      const { box: to } = snapMove(wanted, others)
      const moved = moveNodes(model, some, to.x - start.x, to.y - start.y)
      const all = nodesById(moved.nodes)
      // All arrows, though a screen shows but some of them.
      for (const edge of moved.edges) edgeShape(edge, all)
      nodesTouching(moved.nodes, seenBy({ x: 0, y: 0, zoom: 0.2 }, screen))
    })
    console.info(`2,000 cards, one frame of a drag: ${time.toFixed(1)} ms`)
    expect(time).toBeLessThan(MOST)
  })

  it('are looked through under the pointer at 60 frames a second', () => {
    const time = usualTime((turn) => {
      const point = { x: turn * 40, y: turn * 30 }
      nodeAt(model.nodes, point)
      edgeAt(model.edges, model.nodes, point, 6)
    })
    console.info(`2,000 cards, one move of the pointer: ${time.toFixed(1)} ms`)
    expect(time).toBeLessThan(MOST)
  })
})
