/** The bundles between the cells, and the ways of the links. */
import { describe, expect, it } from 'vitest'

import type { NotePath } from '../../types'
import { bundleWay, pairsOf } from './bundle'
import { BUNDLE, CORD_SAID, WAY } from './known'
import { brainOf } from './places'
import type { Brain } from './places'
import { inputOf, isWithin, vaultOf } from './testing'
import { wayOf } from './ways'
import type { Way } from './ways'

const brain = brainOf(vaultOf(600))
const cell = ({ at }: Brain, i: number): number[] => [...at.subarray(i * 4, i * 4 + 3)]
const point = ({ line }: Way, i: number): number[] => [...line.subarray(i * 4, i * 4 + 3)]
const apart = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
const linkOf = (one: Brain, within: boolean): [number, number] => {
  for (let i = 0; i < one.links.length; i += 2) if ((one.region[one.links[i]!] === one.region[one.links[i + 1]!]) === within) return [one.links[i]!, one.links[i + 1]!]
  throw new Error('none')
}

describe('the way of a link', () => {
  it('begins at the skin of one note and ends at that of the other', () => {
    for (let i = 0; i < brain.links.length; i += 14) {
      const [a, b] = [brain.links[i]!, brain.links[i + 1]!]
      const way = wayOf(brain, a, b)
      expect(way.line).toHaveLength(WAY * 4)
      expect(way.line.every(Number.isFinite)).toBe(true)
      for (const [note, end] of [[a, 0], [b, WAY - 1]] as const) {
        const far = apart(point(way, end), cell(brain, note))
        expect(far).toBeGreaterThan(brain.at[note * 4 + 3]! * 0.3)
        expect(far).toBeLessThan(brain.at[note * 4 + 3]! + 1e-4)
      }
    }
  })

  it('has its points at equal distances, and says how long it is', () => {
    for (let i = 0; i < brain.links.length; i += 26) {
      const way = wayOf(brain, brain.links[i]!, brain.links[i + 1]!)
      const steps = Array.from({ length: WAY - 1 }, (_, k) => apart(point(way, k), point(way, k + 1)))
      expect(Math.max(...steps)).toBeLessThan((way.long / (WAY - 1)) * 1.8)
      const sum = steps.reduce((all, one) => all + one, 0)
      expect(sum / way.long).toBeGreaterThan(0.95)
      expect(sum / way.long).toBeLessThan(1.05)
    }
  })

  it('goes through both bodies from one cell to another, and belongs to the one and then to the other', () => {
    const [a, b] = linkOf(brain, false)
    const way = wayOf(brain, a, b)
    expect([way.f, way.g]).toEqual([brain.region[a], brain.region[b]])
    expect(way.bodies.map(({ region }) => region)).toEqual([way.f, way.g])
    expect(way.bodies[0]!.at).toBeLessThan(way.bodies[1]!.at)
    for (const { region, at } of way.bodies) expect(apart(point(way, Math.round((at / way.long) * (WAY - 1))), brain.regions[region]!.at)).toBeLessThan(0.08)
    const belongs = Array.from({ length: WAY }, (_, i) => way.line[i * 4 + 3]!)
    expect([belongs[0], belongs.at(-1)]).toEqual([0, 1])
    expect(belongs.every((one, i) => i === 0 || one >= belongs[i - 1]! - 1e-6)).toBe(true)
  })

  it('stays within a cell when both are in it, and turns where their arms part', () => {
    const [a, b] = linkOf(brain, true)
    const way = wayOf(brain, a, b)
    const { at, reach } = brain.regions[way.f]!
    expect(way.f).toBe(way.g)
    for (let i = 0; i < WAY; i++) {
      expect(way.line[i * 4 + 3]).toBe(0)
      expect(apart(point(way, i), at)).toBeLessThan(reach * 1.2)
    }
  })

  it('is about the same back again', () => {
    const [a, b] = linkOf(brain, false)
    const [there, back] = [wayOf(brain, a, b), wayOf(brain, b, a)]
    expect(back.long / there.long).toBeCloseTo(1, 1)
    for (let i = 10; i < WAY - 10; i += 5) expect(Math.min(...Array.from({ length: WAY }, (_, k) => apart(point(there, i), point(back, k))))).toBeLessThan(0.1)
  })

  describe('that is lit among many of one note', () => {
    const many = new Uint32Array(brain.paths.length)
    for (const i of brain.links) many[i]!++
    // The one with the most links that has some within its cell and some out of it.
    const note = many.indexOf(Math.max(...many))
    const others = Array.from({ length: brain.links.length / 2 }, (_, i) => [brain.links[i * 2]!, brain.links[i * 2 + 1]!] as const).flatMap(([a, b]) => (a === note ? [b] : b === note ? [a] : []))
    const ways = others.map((other) => wayOf(brain, note, other, true))
    const size = brain.at[note * 4 + 3]!
    const far = (way: Way, i: number): number => Math.hypot(way.line[i * 4]! - brain.at[note * 4]!, way.line[i * 4 + 1]! - brain.at[note * 4 + 1]!)

    it('runs apart from the others at once, and not with all of them through one body', () => {
      expect(ways.length).toBeGreaterThan(20)
      const { at, body } = brain.regions[brain.region[note]!]!
      const through = ways.filter((way) => Array.from({ length: WAY }, (_, i) => apart(point(way, i), at)).some((one) => one < body * 0.5))
      expect(through.length).toBeLessThan(ways.length / 4)
      // One that goes to a note in its cell hardly makes a detour.
      const within = ways.filter(({ f, g }) => f === g)
      expect(within.length).toBeGreaterThan(5)
      for (const way of within) expect(way.long).toBeLessThan(apart(point(way, 0), point(way, WAY - 1)) * 1.35)
    })

    it('begins beside its note and never comes back to it, so that this is seen', () => {
      for (const way of ways) for (let i = 0; i < WAY; i++) expect(far(way, i)).toBeGreaterThan(size)
    })

    it('still goes with its bundle to another cell, and ends at its note', () => {
      for (const [k, way] of ways.entries()) {
        expect(way.line.every(Number.isFinite)).toBe(true)
        expect(apart(point(way, WAY - 1), cell(brain, others[k]!))).toBeLessThan(brain.at[others[k]! * 4 + 3]! * 1.5)
        if (way.f === way.g) continue
        const main = bundleWay(brain.regions, Math.min(way.f, way.g), Math.max(way.f, way.g))
        expect(Math.min(...Array.from({ length: WAY }, (_, i) => apart(point(way, i), main[main.length >> 1]!)))).toBeLessThan(0.08)
      }
    })
  })

  it('is there for neighbours, for a note beside its body, and for any two notes', () => {
    const paths: NotePath[] = ['A/1.md', 'A/2.md', 'B.md']
    const few = brainOf(inputOf(paths, [[paths[0]!, paths[1]!]]))
    for (const [a, b] of [[0, 1], [1, 0], [0, 2], [2, 1]] as const) expect(wayOf(few, a, b).line.every(Number.isFinite)).toBe(true)
  })

  it('is found for 2,000 links of 10,000 notes in less than a fifth of a second', () => {
    const large = brainOf(vaultOf(10_000))
    expect(
      isWithin(200, () => {
        for (let i = 0; i < 4000; i += 2) wayOf(large, large.links[i]!, large.links[i + 1]!)
      }),
    ).toBe(true)
  })
})

describe('the bundles', () => {
  const { regions, region, links, cords } = brain
  const pairs = pairsOf(region, links)

  it('stand for every link between two cells', () => {
    let between = 0
    for (let i = 0; i < links.length; i += 2) if (region[links[i]!] !== region[links[i + 1]!]) between++
    expect(pairs.reduce((sum, { many }) => sum + many, 0)).toBe(between)
    expect(pairs.every(({ f, g }) => f < g)).toBe(true)
    expect(pairs.every(({ many }, i) => i === 0 || many <= pairs[i - 1]!.many)).toBe(true)
  })

  it('have strands from body to body, more of them where there are more links', () => {
    expect(cords.line).toHaveLength(cords.count * BUNDLE * 4)
    expect(cords.said).toHaveLength(cords.count * CORD_SAID)
    const strands = new Map<string, number>()
    for (let k = 0; k < cords.count; k++) {
      const [f, g, seen, long, phase] = cords.said.subarray(k * CORD_SAID, (k + 1) * CORD_SAID) as unknown as [number, number, number, number, number]
      const end = (i: number): number[] => [...cords.line.subarray((k * BUNDLE + i) * 4, (k * BUNDLE + i) * 4 + 3)]
      expect(apart(end(0), regions[f]!.at)).toBeLessThan(0.02)
      expect(apart(end(BUNDLE - 1), regions[g]!.at)).toBeLessThan(0.02)
      expect(seen).toBeGreaterThan(0)
      expect(seen).toBeLessThanOrEqual(1)
      expect(long).toBeGreaterThan(apart(regions[f]!.at, regions[g]!.at))
      expect(phase).toBeLessThan(1)
      strands.set(`${f} ${g}`, (strands.get(`${f} ${g}`) ?? 0) + 1)
    }
    expect(strands.size).toBe(pairs.length)
    const of = ({ f, g }: { f: number; g: number }): number => strands.get(`${f} ${g}`)!
    expect(of(pairs[0]!)).toBeGreaterThan(of(pairs.at(-1)!))
  })

  it('go around the body of a third cell that is in the way', () => {
    for (const { f, g } of pairs) {
      const way = bundleWay(regions, f, g)
      regions.forEach(({ at, body }, k) => {
        if (k === f || k === g) return
        for (const [x, y] of way) expect(Math.hypot(x - at[0], y - at[1])).toBeGreaterThan(body * 0.8)
      })
    }
  })

  it('are not there without links between folders', () => {
    const { cords: none } = brainOf(inputOf(['A/B.md', 'A/C.md', 'D/E.md'], [['A/B.md', 'A/C.md']]))
    expect([none.count, none.line.length]).toEqual([0, 0])
  })
})
