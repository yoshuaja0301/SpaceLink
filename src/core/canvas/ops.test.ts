import { describe, expect, it } from 'vitest'

import { readCanvas, writeCanvas } from './canvasFile'
import {
  addEdge,
  addNode,
  addPart,
  align,
  distribute,
  duplicateNodes,
  groupNodes,
  hasRoom,
  lower,
  moveNodes,
  NO_STEPS,
  partOf,
  raise,
  recorded,
  redo,
  removeEdge,
  removeNodes,
  replaceFile,
  resizeNode,
  undo,
  ungroup,
  updateEdge,
  updateNodes,
  withMembers,
} from './ops'
import type { Steps } from './ops'
import { arrow, below, card, group, modelOf, pick, randomFrom } from './testing'
import { MOST_NODES } from './types'
import type { CanvasModel } from './types'

/** `g` holds a and b; c is outside. a → b → c. */
const MODEL: CanvasModel = {
  nodes: [group('g', -20, -40, 700, 200), card('a'), card('b', 300), card('c', 900)],
  edges: [arrow('ab', 'a', 'b'), arrow('bc', 'b', 'c', { label: 'then' })],
  view: 1,
}

const ids = (model: CanvasModel): string => model.nodes.map((node) => node.id).join(' ')
const arrows = (model: CanvasModel): string => model.edges.map((edge) => edge.id).join(' ')
const places = (model: CanvasModel): Record<string, [number, number]> =>
  Object.fromEntries(model.nodes.map((node) => [node.id, [node.x, node.y]]))

describe('adding and changing', () => {
  it('puts a card in front and a group behind the cards', () => {
    expect(ids(addNode(MODEL, card('d')))).toBe('g a b c d')
    expect(ids(addNode(MODEL, group('h', 0, 0, 9, 9)))).toBe('g h a b c')
    expect(ids(addNode({ nodes: [group('g', 0, 0, 9, 9)], edges: [] }, group('h', 0, 0, 9, 9)))).toBe('g h')
    expect(addNode(MODEL, card('d', 1.5, -0.2)).nodes.at(-1)).toMatchObject({ x: 2, y: 0 })
    expect(Object.is(addNode(MODEL, card('d', 0, -0.2)).nodes.at(-1)!.y, 0)).toBe(true)
  })

  it('refuses what would leave a file that cannot be read', () => {
    expect(addNode(MODEL, card('a'))).toBe(MODEL)
    expect(addNode(MODEL, card('d', Number.NaN))).toBe(MODEL)
    const full: CanvasModel = { nodes: Array.from({ length: MOST_NODES }, (_, at) => card(`n${at}`)), edges: [] }
    expect(hasRoom(full)).toBe(false)
    expect(addNode(full, card('d'))).toBe(full)
    expect(duplicateNodes(full, ['n1'])).toEqual({ model: full, ids: [] })
    expect(groupNodes(full, ['n1'])).toBe(full)
    expect(resizeNode(MODEL, 'a', { x: 0, y: 0, width: Infinity, height: 100 })).toBe(MODEL)
  })

  it('changes only the cards it is told to, and only what differs', () => {
    const next = updateNodes(MODEL, ['a', 'c'], (node) => ({ color: node.id === 'a' ? '1' : undefined, id: 'x' }))
    expect(next.nodes[1]).toEqual({ ...card('a'), color: '1' })
    expect([next.nodes[0], next.nodes[3], next.edges, next['view']]).toEqual([
      MODEL.nodes[0],
      MODEL.nodes[3],
      MODEL.edges,
      1,
    ])
    expect(next.nodes[3]).toBe(MODEL.nodes[3])
    expect(updateNodes(MODEL, ['a'], { text: 'card a', color: undefined })).toBe(MODEL)
    expect(updateNodes(next, ['a'], { color: undefined }).nodes[1]).toEqual(card('a'))
    expect(updateNodes(MODEL, ['nobody'], { color: '1' })).toBe(MODEL)
  })

  it('resizes to whole pixels', () => {
    expect(resizeNode(MODEL, 'a', { x: 1.4, y: 0, width: 99.6, height: 100 }).nodes[1]).toMatchObject({
      x: 1,
      width: 100,
    })
  })
})

describe('groups', () => {
  it('takes for its cards those whose middle is in it', () => {
    expect([...withMembers(MODEL, ['g'])].sort()).toEqual(['a', 'b', 'g'])
    const edge = { nodes: [group('g', 0, 0, 100, 100), card('in', 0, 0), card('out', 1, 0)], edges: [] }
    expect([...withMembers(edge, ['g'])]).toEqual(['g', 'in'])
  })

  it('moves what is in it, also in a group in it, and every card once', () => {
    const nested: CanvasModel = {
      nodes: [
        group('big', 0, 0, 1000, 1000),
        group('small', 850, 100, 250, 300),
        card('far', 950, 150),
        card('else', 2000),
      ],
      edges: [],
    }
    const moved = moveNodes(nested, ['big', 'far'], 10, 5)
    expect(places(moved)).toEqual({ big: [10, 5], small: [860, 105], far: [960, 155], else: [2000, 0] })
    expect(places(moveNodes(nested, ['small'], 10, 0))['big']).toEqual([0, 0])
  })

  it('does not carry off the group around it when their middles meet', () => {
    const model = { nodes: [group('out', 0, 0, 400, 400), group('in', 100, 100, 200, 200)], edges: [] }
    expect(places(moveNodes(model, ['in'], 10, 0))).toEqual({ out: [0, 0], in: [110, 100] })
    expect(places(moveNodes(model, ['out'], 10, 0))).toEqual({ out: [10, 0], in: [110, 100] })
  })

  it('makes one around cards, behind them, and takes it away again', () => {
    const made = groupNodes(MODEL, ['b', 'c'], 'h')
    expect(ids(made)).toBe('g a h b c')
    expect(made.nodes[2]).toEqual(group('h', 280, -40, 840, 160))
    expect([...withMembers(made, ['h'])].sort()).toEqual(['b', 'c', 'h'])
    expect(ids(ungroup(made, ['h', 'b']))).toBe('g a b c')
    expect(groupNodes(MODEL, [])).toBe(MODEL)
  })
})

describe('taking out, copying and the order', () => {
  it('takes the arrows of a card with it, and leaves arrows to nothing', () => {
    const model = { ...MODEL, edges: [...MODEL.edges, arrow('x', 'a', 'ghost')] }
    expect(arrows(removeNodes(model, ['c', 'ghost']))).toBe('ab x')
    expect(ids(removeNodes(model, ['g']))).toBe('a b c')
    expect(removeNodes(model, ['ghost'])).toBe(model)
  })

  it('copies cards with the arrows between them', () => {
    const { model, ids: fresh } = duplicateNodes(MODEL, ['b', 'c'])
    expect(model.nodes).toHaveLength(6)
    expect(model.nodes.slice(4)).toEqual([
      card(fresh[0]!, 320, 20, { text: 'card b' }),
      card(fresh[1]!, 920, 20, { text: 'card c' }),
    ])
    expect(model.edges).toHaveLength(3)
    expect(model.edges[2]).toMatchObject({ fromNode: fresh[0], toNode: fresh[1], label: 'then' })
    expect(model.edges[2]!.id).not.toBe('bc')
    expect(readCanvas(writeCanvas(model)).ok).toBe(true)
  })

  it('takes a group with its cards to another canvas', () => {
    const part = partOf(MODEL, ['g'])
    expect([ids(part), arrows(part)]).toEqual(['g a b', 'ab'])
    const { model } = addPart({ nodes: [card('a')], edges: [] }, part, 5)
    expect([model.nodes.length, model.edges.length]).toEqual([4, 1])
  })

  it('changes what lies in front', () => {
    expect(ids(raise(MODEL, ['b', 'a']))).toBe('g c a b')
    expect(ids(lower(MODEL, new Set(['c', 'b'])))).toBe('b c g a')
    expect(raise(MODEL, ['c'])).toBe(MODEL)
  })
})

describe('arrows', () => {
  it('are drawn between two cards that are there', () => {
    expect(arrows(addEdge(MODEL, arrow('ca', 'c', 'a')))).toBe('ab bc ca')
    for (const bad of [arrow('ab', 'c', 'a'), arrow('n', 'a', 'ghost'), arrow('n', 'a', 'a')])
      expect(addEdge(MODEL, bad)).toBe(MODEL)
  })

  it('are changed and removed', () => {
    const next = updateEdge(MODEL, 'bc', { label: undefined, toSide: 'top', x: 0.5 })
    expect(next.edges[1]).toEqual(arrow('bc', 'b', 'c', { toSide: 'top', x: 0.5 }))
    expect(updateEdge(MODEL, 'bc', { label: 'then' })).toBe(MODEL)
    expect(updateEdge(MODEL, 'none', { label: 'then' })).toBe(MODEL)
    expect(arrows(removeEdge(MODEL, 'ab'))).toBe('bc')
    expect(removeEdge(MODEL, 'none')).toBe(MODEL)
  })
})

describe('lining up', () => {
  const model: CanvasModel = {
    nodes: [card('a', 0, 0), card('b', 251, 30, { width: 100 }), card('c', 700, 90, { height: 41 })],
    edges: [],
  }
  const all = ['a', 'b', 'c']

  it('to each side and to the middles', () => {
    const at = (to: Parameters<typeof align>[2]): [number, number][] => Object.values(places(align(model, all, to)))
    expect(at('left')).toEqual([
      [0, 0],
      [0, 30],
      [0, 90],
    ])
    expect(at('right')).toEqual([
      [700, 0],
      [800, 30],
      [700, 90],
    ])
    expect(at('centre')).toEqual([
      [350, 0],
      [400, 30],
      [350, 90],
    ])
    expect(at('top')).toEqual([
      [0, 0],
      [251, 0],
      [700, 0],
    ])
    expect(at('bottom')).toEqual([
      [0, 31],
      [251, 31],
      [700, 90],
    ])
    expect(at('middle')).toEqual([
      [0, 16],
      [251, 16],
      [700, 45],
    ])
    expect(align(model, ['a'], 'right')).toBe(model)
  })

  it('takes a group and its cards as one', () => {
    const moved = align(MODEL, ['g', 'a', 'b', 'c'], 'top')
    expect(places(moved)).toEqual({ g: [-20, -40], a: [0, 0], b: [300, 0], c: [900, -40] })
    expect(places(align(MODEL, ['g', 'c'], 'right'))).toEqual({ g: [400, -40], a: [420, 0], b: [720, 0], c: [900, 0] })
  })

  it('puts the same space between them', () => {
    expect(places(distribute(model, all, 'across'))).toEqual({ a: [0, 0], b: [400, 30], c: [700, 90] })
    expect(places(distribute(model, all, 'down'))['b']).toEqual([251, 45])
    expect(distribute(model, ['a', 'b'], 'across')).toBe(model)
  })
})

describe('files that move', () => {
  it('follows them on cards and behind groups, and nowhere else', () => {
    const model: CanvasModel = {
      nodes: [
        { ...group('g', 0, 0, 9, 9), background: 'a.png' },
        card('f', 0, 0, { type: 'file', file: 'a.png', subpath: '#x' }),
        card('t', 0, 0, { text: 'a.png', file: 'a.png' }),
      ],
      edges: [],
    }
    const next = replaceFile(model, 'a.png', 'b/a.png')
    expect(next.nodes[0]!['background']).toBe('b/a.png')
    expect(next.nodes[1]).toMatchObject({ file: 'b/a.png', subpath: '#x' })
    expect(next.nodes[2]).toBe(model.nodes[2])
    expect(replaceFile(model, 'c.png', 'd.png')).toBe(model)
  })
})

describe('undo', () => {
  it('goes back and forth', () => {
    const one = moveNodes(MODEL, ['a'], 1, 0)
    const two = moveNodes(one, ['a'], 1, 0)
    const steps = recorded(recorded(NO_STEPS, MODEL, one), one, two)
    const back = undo(steps, two)!
    expect(back.model).toBe(one)
    const first = undo(back.steps, one)!
    expect(first.model).toBe(MODEL)
    expect(undo(first.steps, MODEL)).toBeNull()
    expect(redo(redo(first.steps, MODEL)!.steps, one)!.model).toBe(two)
    // A new change after going back ends the way forward.
    expect(redo(recorded(first.steps, MODEL, two), two)).toBeNull()
    expect(recorded(steps, two, two)).toBe(steps)
  })

  it('takes typing in one card as one step, and keeps 100', () => {
    let steps: Steps = NO_STEPS
    let model = MODEL
    const type = (text: string, tag?: string): void => {
      const next = updateNodes(model, ['a'], { text })
      steps = recorded(steps, model, next, tag)
      model = next
    }
    for (const text of ['x', 'xy', 'xyz']) type(text, 'text a')
    type('else', 'text b')
    expect(steps.past).toHaveLength(2)
    expect(undo(undo(steps, model)!.steps, model)!.model).toBe(MODEL)
    // After an undo, typing is a step of its own again.
    steps = undo(steps, model)!.steps
    type('more', 'text a')
    expect(steps.past).toHaveLength(2)
    for (let turn = 0; turn < 150; turn += 1) type(`t${turn}`)
    expect(steps.past).toHaveLength(100)
  })
})

describe('anything in a row', () => {
  it('leaves a sound file and never changes the model it was given', () => {
    const random = randomFrom(3)
    const some = (model: CanvasModel): string[] => model.nodes.filter(() => random() < 0.4).map((node) => node.id)
    const step = (): number => below(random, 400) - 200 + random()
    for (let round = 0; round < 40; round += 1) {
      let model = MODEL
      let text = writeCanvas(model)
      for (let turn = 0; turn < 25; turn += 1) {
        const before = JSON.stringify(model)
        const one = (): string => pick(random, model.nodes)?.id ?? ''
        const next = pick<() => CanvasModel>(random, [
          () => addNode(model, card(`n${round}-${turn}`, step(), step())),
          () => moveNodes(model, some(model), step(), step()),
          () => resizeNode(model, one(), { x: step(), y: step(), width: 60, height: 40 }),
          () => removeNodes(model, [one()]),
          () => duplicateNodes(model, some(model).slice(0, 3)).model,
          () => raise(model, some(model)),
          () => lower(model, some(model)),
          () => groupNodes(model, some(model)),
          () => ungroup(model, some(model)),
          () => addEdge(model, arrow(`e${round}-${turn}`, one(), one())),
          () => align(model, some(model), pick(random, ['left', 'centre', 'middle', 'bottom'])),
          () => distribute(model, some(model), pick(random, ['across', 'down'])),
        ])()
        expect(JSON.stringify(model)).toBe(before)
        text = writeCanvas(next, text)
        expect(modelOf(text)).toEqual(next)
        model = next
      }
      for (const edge of model.edges) expect(withMembers(model, [edge.fromNode, edge.toNode]).size).toBeGreaterThan(1)
    }
  }, 30_000)

  it('stays quick with thousands of groups in each other', () => {
    const nodes = Array.from({ length: MOST_NODES }, (_, at) =>
      group(`g${at}`, at, at, 20_000 - 2 * at, 20_000 - 2 * at),
    )
    const model = { nodes, edges: [] }
    const all = nodes.map((node) => node.id)
    const half = all.filter((_, at) => at % 2 === 0)
    const start = performance.now()
    moveNodes(model, ['g0'], 1, 1)
    moveNodes(model, half, 1, 1)
    align(model, all, 'left')
    distribute(model, half, 'across')
    expect(performance.now() - start).toBeLessThan(10_000)
  }, 30_000)
})
