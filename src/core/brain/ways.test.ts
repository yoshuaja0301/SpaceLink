/** The ways of the links through the brain. */
import { describe, expect, it, vi } from 'vitest'

import type { NotePath } from '../../types'
import { WAY } from './known'
import { brainOf } from './places'
import type { Brain } from './places'
import { fromBrain } from './skull'
import { differenceOf, inputOf, testShape, isWithin, vaultOf } from './testing'
import { MOST_DRAWN, arcsOf, drawnFirst, fibresOf, wayOf } from './ways'
import type { Fibres } from './ways'

// Whole brains are made here, and other tests run beside these.
vi.setConfig({ testTimeout: 30_000 })

const shape = testShape()
const place = ({ at }: Brain, note: number): number[] => [...at.subarray(note * 4, note * 4 + 3)]
const point = (ways: Float32Array, line: number, i: number): number[] => [...ways.subarray((line * WAY + i) * 3, (line * WAY + i) * 3 + 3)]
const apart = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
/** How far the farthest of some points is outside the brain. */
const outside = (points: Float32Array, step: number): number => {
  let most = -Infinity
  for (let i = 0; i < points.length; i += step) most = Math.max(most, fromBrain(points[i]!, points[i + 1]!, points[i + 2]!))
  return most
}
const linked = (count: number, links: number): Brain => {
  const input = vaultOf(count, (links / count) * 1.4)
  return brainOf(shape, input)
}

/** The strips have to name every point of every strand once, the first strand of all lines before the second. */
function isDrawable({ ends, data, strips, points, strands, first, ways }: Fibres): void {
  const lines = ends.length / 2
  expect(data.length).toBe(lines * strands * points * 4)
  expect(ways.length).toBe(lines * WAY * 3)
  expect(first).toBe(lines * (points + 1))
  const named = strips.filter((one) => one !== 0xffffffff).sort()
  expect(named.length).toBe(data.length / 4)
  expect(named.every((one, i) => one === i)).toBe(true)
  expect(strips.length - named.length).toBe(lines * strands)
  for (let line = 0; line < lines; line += 13) {
    const at = strips.subarray(line * (points + 1), (line + 1) * (points + 1))
    expect(at[0]).toBe(line * strands * points)
    expect(at[points]).toBe(0xffffffff)
  }
}

describe('a way', () => {
  const brain = linked(600, 900)

  it('begins at one note and ends at the other, as each of its strands does', () => {
    const { fibres, links } = brain
    isDrawable(fibres)
    expect(differenceOf(fibres.ends, links)).toBe('')
    let farthest = 0
    for (let line = 0; line < links.length / 2; line++) {
      const [a, b] = [place(brain, links[line * 2]!), place(brain, links[line * 2 + 1]!)]
      farthest = Math.max(farthest, apart(point(fibres.ways, line, 0), a), apart(point(fibres.ways, line, WAY - 1), b))
      for (let strand = 0; strand < fibres.strands; strand++) {
        const from = (line * fibres.strands + strand) * fibres.points * 4
        const to = from + (fibres.points - 1) * 4
        farthest = Math.max(farthest, apart([...fibres.data.subarray(from, from + 3)], a), apart([...fibres.data.subarray(to, to + 3)], b))
        farthest = Math.max(farthest, fibres.data[from + 3]!, 1 - fibres.data[to + 3]!)
      }
    }
    expect(farthest).toBeLessThan(1e-5)
  })

  it.each([[30, 40], [600, 900], [3000, 5000], [10_000, 16_000]])('never leaves the brain, with %i notes', (notes, links) => {
    const { fibres, at } = linked(notes, links)
    // Where it begins and ends it is as far out as its note is.
    const most = Math.max(0.02, outside(at, 4)) + 1e-6
    expect(most).toBeLessThan(0.022)
    expect(outside(fibres.data, 4)).toBeLessThanOrEqual(most)
    expect(outside(fibres.ways, 3)).toBeLessThanOrEqual(most)
  })

  it('has no jumps, and hardly one turns back on itself', () => {
    const { ways, ends } = brain.fibres
    let back = 0
    for (let line = 0; line < ends.length / 2; line++) {
      const at = Array.from({ length: WAY }, (_, i) => point(ways, line, i))
      expect(Math.max(...at.slice(1).map((one, i) => apart(at[i]!, one)))).toBeLessThan(0.35)
      const turnsBack = at.slice(2).some((next, i) => [0, 1, 2].reduce((sum, j) => sum + (at[i + 1]![j]! - at[i]![j]!) * (next[j]! - at[i + 1]![j]!), 0) < 0)
      if (turnsBack) back++
    }
    expect(back / (ends.length / 2)).toBeLessThan(0.03)
  })

  it('is the same whatever else is there, but for the arc it goes in', () => {
    const paths = ['Work/A.md', 'Work/B.md', 'Home/C.md']
    const more: [NotePath, NotePath][] = [['Work/A.md', 'Work/B.md']]
    const [one, two] = [brainOf(shape, inputOf(paths, more)), brainOf(shape, inputOf(paths, [...more, ['Home/C.md', 'Work/A.md']]))]
    expect([...two.fibres.ways.subarray(0, WAY * 3)]).toEqual([...one.fibres.ways])
  })

  it('has more strands where there are few', () => {
    expect(linked(100, 150).fibres.strands).toBe(4)
    expect(linked(10_000, 16_000).fibres.strands).toBe(1)
  })

  it('can be asked for', () => {
    const some = brain.fibres.ways.subarray(5 * WAY * 3, 6 * WAY * 3)
    expect([...wayOf(brain, 5)]).toEqual([...some])
  })
})

describe('more links than can be drawn', () => {
  const brain = linked(6000, 26_000)

  it('has only as many as can be, those of the most linked notes first', () => {
    const { links, fibres } = brain
    expect(links.length / 2).toBeGreaterThan(MOST_DRAWN)
    expect(differenceOf(fibres.ends, links.subarray(0, MOST_DRAWN * 2))).toBe('')
    const degrees = new Uint32Array(6000)
    for (const note of links) degrees[note]!++
    const weights = Array.from({ length: links.length / 2 }, (_, i) => degrees[links[i * 2]!]! + degrees[links[i * 2 + 1]!]!)
    expect(weights.every((one, i) => i === 0 || one <= weights[i - 1]!)).toBe(true)
  })

  it('finds the way of the others when it is asked', () => {
    const link = brain.links.length / 2 - 1
    const way = wayOf(brain, link)
    expect(way).toHaveLength(WAY * 3)
    expect(apart(point(way, 0, 0), place(brain, brain.links[link * 2]!))).toBeLessThan(1e-5)
    expect(apart(point(way, 0, WAY - 1), place(brain, brain.links[link * 2 + 1]!))).toBeLessThan(1e-5)
    expect(outside(way, 3)).toBeLessThan(0.022)
  })

  it('keeps the order they were given in when all can be drawn', () => {
    const links = Uint32Array.from([0, 1, 2, 3, 2, 4])
    expect(drawnFirst(links, Uint32Array.from([1, 1, 2, 1, 1]))).toBe(links)
  })
})

it('makes 20,000 ways in less than a second', () => {
  const brain = brainOf(shape, vaultOf(10_000, 2.6))
  expect(brain.fibres.ends.length / 2).toBe(MOST_DRAWN)
  expect(isWithin(1000, () => fibresOf(brain, arcsOf(brain)))).toBe(true)
})

describe('the arcs between folders', () => {
  const brain = linked(600, 900)
  const { regions, region, links, bundles, many } = brain
  const between = (a: number, b: number): number => {
    let count = 0
    for (let i = 0; i < links.length; i += 2) {
      const [x, y] = [region[links[i]!]!, region[links[i + 1]!]!]
      if ((x === a && y === b) || (x === b && y === a)) count++
    }
    return count
  }
  const pairs = new Map<string, number[]>()
  many.forEach((_, line) => {
    const key = [bundles.ends[line * 2]!, bundles.ends[line * 2 + 1]!].sort((a, b) => a - b).join()
    pairs.set(key, [...(pairs.get(key) ?? []), line])
  })

  it('stand for every link between two regions, one to three a pair and at most 24 pairs', () => {
    isDrawable(bundles)
    expect(pairs.size).toBe(24)
    for (const [key, lines] of pairs) {
      const [a, b] = key.split(',').map(Number) as [number, number]
      expect(a).not.toBe(b)
      expect(lines.length).toBeLessThanOrEqual(3)
      expect(lines.reduce((sum, line) => sum + many[line]!, 0)).toBe(between(a, b))
    }
  })

  it('are of the pairs with the most links', () => {
    const least = Math.min(...[...pairs.keys()].map((key) => between(...(key.split(',').map(Number) as [number, number]))))
    for (let a = 0; a < regions.length; a++) for (let b = a + 1; b < regions.length; b++) if (!pairs.has(`${a},${b}`)) expect(between(a, b)).toBeLessThanOrEqual(least)
  })

  it('lie over the skin and not far above it', () => {
    for (const some of [bundles, linked(30, 40).bundles, linked(10_000, 16_000).bundles])
      for (let line = 0; line < some.ends.length / 2; line++)
        for (let i = 2; i < WAY - 2; i++) {
          const far = fromBrain(...(point(some.ways, line, i) as [number, number, number]))
          expect(far).toBeGreaterThan(0)
          expect(far).toBeLessThan(0.055)
        }
  })

  it('go from note to note where there is one link', () => {
    const { at, bundles: one } = brainOf(shape, inputOf(['Work/A.md', 'Home/B.md', ...Array.from({ length: 40 }, (_, i) => `Work/${i}.md`)], [['Work/A.md', 'Home/B.md']]))
    const ends = [point(one.ways, 0, 0), point(one.ways, 0, WAY - 1)]
    for (const note of [0, 1]) expect(Math.min(...ends.map((end) => apart(end, [...at.subarray(note * 4, note * 4 + 3)])))).toBeLessThan(0.04)
  })

  it('are not there without links between folders', () => {
    const { bundles: none, many: nothing, fibres } = brainOf(shape, inputOf(['A/B.md', 'A/C.md', 'D/E.md'], [['A/B.md', 'A/C.md']]))
    expect([none.ends.length, none.ways.length, nothing.length]).toEqual([0, 0, 0])
    expect(fibres.ends).toHaveLength(2)
  })

  it('have the ways of their links near them', () => {
    // Half way along, a link between two regions that have an arc is within reach of one.
    const { fibres } = brain
    for (let line = 0; line < fibres.ends.length / 2; line++) {
      const [a, b] = [region[fibres.ends[line * 2]!]!, region[fibres.ends[line * 2 + 1]!]!]
      const own = pairs.get([a, b].sort((x, y) => x - y).join())
      if (a === b || !own) continue
      const half = point(fibres.ways, line, (WAY - 1) / 2)
      expect(Math.min(...own.flatMap((arc) => Array.from({ length: WAY }, (_, i) => apart(half, point(bundles.ways, arc, i)))))).toBeLessThan(0.2)
    }
  })
})
