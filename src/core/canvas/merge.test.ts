import { describe, expect, it } from 'vitest'

import { writeCanvas } from './canvasFile'
import { mergeCanvas } from './merge'
import { addEdge, addNode, groupNodes, moveNodes, raise, removeEdge, removeNodes, updateEdge, updateNodes } from './ops'
import { arrow, below, bigCanvas, card, modelOf, pick, randomFrom, usualTime } from './testing'
import { MOST_NODES } from './types'
import type { CanvasModel } from './types'

const BASE: CanvasModel = {
  nodes: [card('a'), card('b', 300), card('c', 600)],
  edges: [arrow('ab', 'a', 'b', { label: 'first' }), arrow('bc', 'b', 'c', { label: 'second' })],
  view: 1,
}
const base = writeCanvas(BASE)

type Change = (model: CanvasModel) => CanvasModel
const same: Change = (model) => model
const nodeOf =
  (id: string, change: Record<string, unknown>): Change =>
  (model) =>
    updateNodes(model, [id], change)
const edgeOf =
  (id: string, change: Record<string, unknown>): Change =>
  (model) =>
    updateEdge(model, id, change)

/** The two changes to the same file, joined, both ways round. */
function joined(mine: Change, theirs: Change): CanvasModel | null {
  const text = mergeCanvas(base, writeCanvas(mine(BASE), base), writeCanvas(theirs(BASE), base))
  return text === null ? null : modelOf(text)
}

const node = (model: CanvasModel | null, id: string): unknown => model?.nodes.find((one) => one.id === id)
const edge = (model: CanvasModel | null, id: string): unknown => model?.edges.find((one) => one.id === id)
const ids = (model: CanvasModel | null): string => (model?.nodes ?? []).map((one) => one.id).join(' ')

describe('joining cards', () => {
  it('takes the side that did something', () => {
    const work = [
      nodeOf('a', { text: 'new' }),
      (m: CanvasModel) => addNode(m, card('n')),
      (m: CanvasModel) => removeNodes(m, ['c']),
    ]
    for (const change of work) {
      expect(joined(same, change)).toEqual(change(BASE))
      expect(joined(change, same)).toEqual(change(BASE))
    }
  })

  it('takes both when they changed other cards, or other keys of one', () => {
    const cards = joined(nodeOf('a', { text: 'mine' }), nodeOf('b', { text: 'theirs' }))
    expect([node(cards, 'a'), node(cards, 'b')]).toMatchObject([{ text: 'mine' }, { text: 'theirs' }])
    const keys = joined(nodeOf('a', { color: '1', x: 40 }), nodeOf('a', { text: 'theirs' }))
    expect(node(keys, 'a')).toEqual(card('a', 40, 0, { color: '1', text: 'theirs' }))
  })

  it('takes my place, as a whole', () => {
    const place = joined(nodeOf('a', { x: 40 }), nodeOf('a', { x: 80, y: 90, width: 500 }))
    expect(node(place, 'a')).toMatchObject({ x: 40, y: 0, width: 500, height: 100 })
  })

  it('does not choose between two texts', () => {
    expect(joined(nodeOf('a', { text: 'mine' }), nodeOf('a', { text: 'theirs' }))).toBeNull()
    expect(joined(nodeOf('a', { color: '1' }), nodeOf('a', { color: '2' }))).toBeNull()
    expect(joined(nodeOf('a', { text: undefined, type: 'file' }), nodeOf('a', { text: 'theirs' }))).toBeNull()
    expect(joined(nodeOf('a', { text: 'both' }), nodeOf('a', { text: 'both' }))).toEqual(
      nodeOf('a', { text: 'both' })(BASE),
    )
  })

  it('keeps a changed card that the other side took out', () => {
    const without: Change = (model) => removeNodes(model, ['b'])
    for (const [mine, theirs] of [
      [nodeOf('b', { text: 'x' }), without],
      [without, nodeOf('b', { text: 'x' })],
    ] as const) {
      const result = joined(mine, theirs)
      expect(node(result, 'b')).toMatchObject({ text: 'x' })
      expect(ids(result)).toBe('a b c')
      // Nobody touched its arrows, so they stay away.
      expect(result?.edges).toEqual([])
    }
  })

  it('takes new cards of both, theirs first', () => {
    expect(
      ids(
        joined(
          (m) => addNode(m, card('m')),
          (m) => addNode(m, card('t')),
        ),
      ),
    ).toBe('a b c t m')
    // Two new ones with one id are one card written twice, or none.
    expect(
      joined(
        (m) => addNode(m, card('n')),
        (m) => addNode(m, card('n', 9)),
      ),
    ).toMatchObject({ nodes: { length: 4 } })
    expect(
      joined(
        (m) => addNode(m, card('n')),
        (m) => addNode(m, card('n', 0, 0, { text: 'x' })),
      ),
    ).toBeNull()
  })

  it('keeps what lies in front', () => {
    const front: Change = (model) => raise(model, ['a'])
    expect(ids(joined(front, nodeOf('b', { text: 'x' })))).toBe('b c a')
    expect(ids(joined(nodeOf('b', { text: 'x' }), front))).toBe('b c a')
    // A new group stays behind its cards.
    expect(
      ids(
        joined(
          (m) => groupNodes(m, ['b', 'c'], 'g'),
          (m) => addNode(m, card('t')),
        ),
      ),
    ).toBe('a g b c t')
    expect(
      ids(
        joined(
          (m) => groupNodes(m, ['a'], 'g'),
          (m) => addNode(m, card('t')),
        ),
      ),
    ).toBe('g a b c t')
  })
})

describe('joining arrows', () => {
  it('goes by the same rules', () => {
    const gone: Change = (model) => removeEdge(model, 'ab')
    expect(edge(joined(edgeOf('ab', { label: 'mine' }), edgeOf('ab', { color: '2' })), 'ab')).toMatchObject({
      label: 'mine',
      color: '2',
    })
    expect(joined(edgeOf('ab', { label: 'mine' }), edgeOf('ab', { label: 'theirs' }))).toBeNull()
    expect(edge(joined(gone, edgeOf('ab', { label: 'x' })), 'ab')).toMatchObject({ label: 'x' })
    expect(edge(joined(edgeOf('ab', { label: 'x' }), gone), 'ab')).toMatchObject({ label: 'x' })
    expect(edge(joined(gone, edgeOf('bc', { label: 'x' })), 'ab')).toBeUndefined()
    // An arrow has no place: an unknown key `x` is a value like any other.
    expect(joined(edgeOf('ab', { x: 1 }), edgeOf('ab', { x: 2 }))).toBeNull()
  })

  it('brings a card back for an arrow somebody drew or wrote on', () => {
    const without: Change = (model) => removeNodes(model, ['c'])
    for (const work of [
      (m: CanvasModel) => addEdge(m, arrow('ac', 'a', 'c', { label: 'new' })),
      edgeOf('bc', { label: 'x' }),
    ])
      for (const result of [joined(without, work), joined(work, without)]) {
        expect(node(result, 'c')).toEqual(card('c', 600))
        expect(result?.edges.some((one) => one.label === 'new' || one.label === 'x')).toBe(true)
      }
  })

  it('drops an arrow with its card, but not one that both files still have', () => {
    const work = nodeOf('a', { text: 'x' })
    const clean = joined((model) => removeNodes(model, ['c']), work)
    expect([ids(clean), clean?.edges.length]).toEqual(['a b', 1])
    // Another program took the card out and left the arrow, with what is written on it.
    const careless: Change = (model) => ({ ...model, nodes: model.nodes.filter((one) => one.id !== 'c') })
    for (const result of [joined(careless, work), joined(work, careless)]) {
      expect(ids(result)).toBe('a b')
      expect(edge(result, 'bc')).toEqual(BASE.edges[1])
    }
  })

  it('leaves an arrow alone that led to nothing before', () => {
    const odd = writeCanvas({ ...BASE, edges: [arrow('odd', 'a', 'ghost')] })
    const change = (id: string): string => writeCanvas(updateNodes(modelOf(odd), [id], { text: 'x' }), odd)
    expect(modelOf(mergeCanvas(odd, change('a'), change('b'))!).edges).toHaveLength(1)
  })
})

describe('the files', () => {
  it('joins keys of the canvas itself', () => {
    const top =
      (change: Record<string, unknown>): Change =>
      (model) => ({ ...model, ...change })
    expect(joined(top({ view: 2 }), top({ other: [1] }))).toMatchObject({ view: 2, other: [1] })
    expect(joined(top({ view: 2 }), top({ view: 3 }))).toBeNull()
  })

  it('keeps their layout, and everything unknown', () => {
    const wide = JSON.stringify(
      { ...BASE, big: 0, nodes: [{ ...BASE.nodes[0], own: { deep: [1] } }, BASE.nodes[1]], edges: [] },
      null,
      4,
    ).replace('"big": 0', '"big": 12345678901234567890')
    const mine = writeCanvas(moveNodes(modelOf(wide), ['a'], 20, 0), wide)
    const theirs = wide.replace('card b', 'theirs')
    expect(mergeCanvas(wide, mine, theirs)).toBe(theirs.replace('"x": 0', '"x": 20'))
    // Also when only they laid it out anew.
    const narrow = JSON.stringify(JSON.parse(wide))
    const moved = writeCanvas(moveNodes(modelOf(narrow), ['a'], 20, 0), narrow)
    expect(mergeCanvas(narrow, moved, theirs)).toBe(theirs.replace('"x": 0', '"x": 20'))
  })

  it('has no result for a side that cannot be read, or that would be too large to open', () => {
    const changed = writeCanvas(moveNodes(BASE, ['a'], 1, 0), base)
    for (const [b, m, t] of [
      ['{', changed, base],
      [base, '{', changed],
      [base, changed, '{'],
      [base, base, 'x'],
      [base, 'x', base],
    ] as const)
      expect(mergeCanvas(b, m, t)).toBeNull()
    const many = (sign: string): string =>
      writeCanvas({ nodes: Array.from({ length: MOST_NODES / 2 + 1 }, (_, at) => card(`${sign}${at}`)), edges: [] })
    expect(mergeCanvas('', many('m'), many('t'))).toBeNull()
  })

  it('starts from nothing when both made the file', () => {
    const one = writeCanvas({ nodes: [card('m')], edges: [] })
    const two = writeCanvas({ nodes: [card('t')], edges: [] })
    expect(ids(modelOf(mergeCanvas('', one, two)!))).toBe('t m')
  })

  it('gives back the one side that changed, byte for byte', () => {
    const changed = JSON.stringify(moveNodes(BASE, ['a'], 1, 0), null, 3)
    expect(mergeCanvas(base, changed, base)).toBe(changed)
    expect(mergeCanvas(base, base, changed)).toBe(changed)
    expect(mergeCanvas(base, changed, changed)).toBe(changed)
  })
})

describe('any two changes', () => {
  /** A few changes at random; every text they write is another one. */
  function worked(random: () => number, start: CanvasModel, name: string): { model: CanvasModel; texts: string[] } {
    let model = start
    const wrote = new Map<string, string>()
    for (let turn = 1 + below(random, 5); turn > 0; turn -= 1) {
      const text = `${name}${turn}`
      const one = pick(random, model.nodes)?.id ?? ''
      const line = pick(random, model.edges)?.id ?? ''
      const before = model
      const kind = below(random, 9)
      if (kind === 0) model = addNode(model, card(`new ${text}`, 0, 0, { text }))
      if (kind === 1) model = updateNodes(model, [one], { text })
      if (kind === 2) model = updateNodes(model, [one], { [pick(random, ['color', 'own', '__proto__'])]: text })
      if (kind === 3) model = moveNodes(model, [one], below(random, 50), 7)
      if (kind === 4) model = removeNodes(model, [one])
      if (kind === 5)
        model = addEdge(model, arrow(`new ${text}`, one, pick(random, model.nodes)?.id ?? '', { label: text }))
      if (kind === 6) model = updateEdge(model, line, { label: text })
      if (kind === 7) model = removeEdge(model, line)
      if (kind === 8) model = raise(model, [one])
      if (model !== before) wrote.set(text, text)
    }
    // Only what the side itself still had at the end.
    const text = JSON.stringify(model)
    return { model, texts: [...wrote.keys()].filter((word) => text.includes(`"${word}"`)) }
  }

  it('lose no text, or have no result', () => {
    const random = randomFrom(5)
    let results = 0
    for (let turn = 0; turn < 1200; turn += 1) {
      const [mine, theirs] = [worked(random, BASE, 'mine'), worked(random, BASE, 'theirs')]
      const [left, right] = [writeCanvas(mine.model, base), writeCanvas(theirs.model, base)]
      expect(mergeCanvas(base, left, base)).toBe(left)
      expect(mergeCanvas(base, base, right)).toBe(right)
      const text = mergeCanvas(base, left, right)
      // Whoever asks, they agree on whether there is a result.
      expect(mergeCanvas(base, right, left) === null).toBe(text === null)
      if (text === null) continue
      results += 1
      for (const word of [...mine.texts, ...theirs.texts]) expect(text).toContain(`"${word}"`)
      const model = modelOf(text)
      const there = new Set(model.nodes.map((one) => one.id))
      for (const { fromNode, toNode } of model.edges) expect(there.has(fromNode) && there.has(toNode)).toBe(true)
      // Joined again with either side, nothing is left to do.
      expect(modelOf(mergeCanvas(left, left, text)!)).toEqual(model)
    }
    expect(results).toBeGreaterThan(600)
  }, 30_000)

  it('are joined within a moment with 2,000 cards', () => {
    const big = bigCanvas(2000)
    const text = writeCanvas(big)
    const mine = writeCanvas(moveNodes(big, ['c500'], 20, 0), text)
    const theirs = writeCanvas(updateNodes(big, ['c900'], { text: 'theirs' }), text)
    const time = usualTime(() => mergeCanvas(text, mine, theirs), 7)
    console.info(`2,000 cards, joined in ${time.toFixed(1)} ms`)
    expect(time).toBeLessThan(3000)
  }, 30_000)
})
