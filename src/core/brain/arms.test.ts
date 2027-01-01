/** The arms of a cell. */
import { describe, expect, it } from 'vitest'

import { armsOf, drawnArms, grow } from './arms'
import type { End, Tree } from './arms'
import { ARM_SAID, PIECE } from './known'
import { anyWay, dice } from './numbers'
import type { Point } from './places'

const endsOf = (count: number, free = 0): End[] => {
  const random = dice(count)
  return Array.from({ length: count + free }, (_, i) => {
    const far = 0.3 + 0.7 * random()
    return { at: anyWay(random).map((one) => one * far) as Point, seed: i, isFree: i >= count }
  })
}
const place = ({ at }: Tree, i: number): number[] => [...at.subarray(i * 3, i * 3 + 3)]
const apart = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
const growth = { direct: 0.5, step: 0.085 }

describe('arms', () => {
  it('reach every end, and all of them come from the body', () => {
    const ends = endsOf(200)
    const tree = grow(ends, growth)
    expect(place(tree, 0)).toEqual([0, 0, 0])
    ends.forEach(({ at }, e) => expect(apart(place(tree, tree.node[e]!), at)).toBeLessThan(1e-5))
    for (let i = 1; i < tree.count; i++) expect(tree.parent[i]).toBeLessThan(i)
    expect(tree.parent[0]).toBe(-1)
    expect(tree.ends[0]).toBe(200)
  })

  it('have no gaps, and are not much longer than they have to be', () => {
    const ends = endsOf(300)
    const tree = grow(ends, growth)
    let all = 0
    for (let i = 1; i < tree.count; i++) {
      const step = apart(place(tree, i), place(tree, tree.parent[i]!))
      expect(step).toBeLessThan(0.2)
      expect(tree.long[i]! - tree.long[tree.parent[i]!]!).toBeCloseTo(step, 5)
      all += step
    }
    // Each on its own way to the body would be far longer.
    expect(all).toBeLessThan(ends.reduce((sum, { at }) => sum + Math.hypot(...at), 0) * 0.5)
    // And for each note the way is not a long detour.
    const detours = ends.map(({ at }, e) => tree.long[tree.node[e]!]! / Math.hypot(...at)).sort((a, b) => a - b)
    expect(detours[Math.floor(detours.length * 0.9)]).toBeLessThan(1.7)
  })

  it('grow from the best point there is, though not all are looked at', () => {
    const ends = endsOf(60)
    // The same by looking at every point. With another choice there would be another number of them.
    const all = [...ends.keys()].sort((a, b) => Math.hypot(...ends[a]!.at) - Math.hypot(...ends[b]!.at))
    const points: { at: number[]; long: number }[] = [{ at: [0, 0, 0], long: 0 }]
    for (const e of all) {
      const { at, seed } = ends[e]!
      const from = points.reduce((a, b) => (apart(b.at, at) + 0.5 * b.long < apart(a.at, at) + 0.5 * a.long ? b : a))
      const far = apart(from.at, at)
      const pieces = Math.max(1, Math.round(far / growth.step))
      const bow = anyWay(dice(seed))
      for (let k = 1; k <= pieces; k++) {
        const t = k / pieces
        points.push({ at: at.map((one, j) => from.at[j]! + (one - from.at[j]!) * t + bow[j]! * Math.sin(t * Math.PI) * far * 0.11), long: from.long + far * t })
      }
    }
    const tree = grow(ends, growth)
    expect(tree.count).toBe(points.length)
    ends.forEach((_, e) => expect(tree.parent[tree.node[e]!]).toBeGreaterThanOrEqual(0))
  })

  it('are drawn as rows of as many points, the thickest first, from the body to the last note', () => {
    const tree = grow(endsOf(80, 6), growth)
    const middle: Point = [3, 1, -1]
    const { count, line, said } = drawnArms(armsOf(tree, 4, middle, { thin: 0.003, body: 0.08, reach: 1 }, dice(1)))
    expect(line).toHaveLength(count * PIECE * 4)
    expect(said).toHaveLength(count * ARM_SAID)
    expect(line.every(Number.isFinite)).toBe(true)
    const point = (arm: number, i: number): number[] => [...line.subarray((arm * PIECE + i) * 4, (arm * PIECE + i) * 4 + 3)]
    expect(apart(point(0, 0), middle)).toBeLessThan(1e-5)
    let ends = 0
    for (let arm = 0; arm < count; arm++) {
      expect(said[arm * ARM_SAID]).toBe(4)
      expect(said[arm * ARM_SAID + 2]).toBeGreaterThan(said[arm * ARM_SAID + 1]!)
      expect(said[arm * ARM_SAID + 3]).toBeGreaterThanOrEqual(0)
      expect(said[arm * ARM_SAID + 3]).toBeLessThan(1)
      if (tree.node.some((node) => apart(place(tree, node).map((one, j) => one + middle[j]!), point(arm, PIECE - 1)) < 1e-4)) ends++
    }
    // Every arm ends at a note or at a free end.
    expect(ends).toBe(count)
  })

  it('bend softly where one without a note goes on from another', () => {
    for (let seed = 1; seed <= 4; seed++) {
      const random = dice(seed)
      const free = Array.from({ length: 20 }, (_, i): End => {
        const far = 0.5 + 0.3 * random()
        return { at: anyWay(random).map((one) => one * far) as Point, seed: i, isFree: true }
      })
      for (const { points } of armsOf(grow(free, growth), 0, [0, 0, 0], { thin: 0.003, body: 0.08, reach: 1 }, dice(1))) {
        for (let i = 1; i < points.length - 1; i++) {
          const [a, b, c] = [points[i - 1]!, points[i]!, points[i + 1]!].map(([x, y, z]) => [x, y, z]) as [Point, Point, Point]
          const straight = [0, 1, 2].reduce((sum, j) => sum + (b[j]! - a[j]!) * (c[j]! - b[j]!), 0) / apart(a, b) / apart(b, c)
          expect(straight).toBeGreaterThan(0.45)
        }
      }
    }
  })

  it('are no thicker where they begin than the one that they leave', () => {
    const arms = armsOf(grow(endsOf(3, 40), growth), 0, [0, 0, 0], { thin: 0.003, body: 0.08, reach: 1 }, dice(1))
    let leave = 0
    for (const arm of arms) {
      const [x, y, z, thick] = arm.points[0]!
      if (apart([x, y, z], [0, 0, 0]) < 1e-6) continue
      leave++
      const from = arms.filter((one) => one !== arm).flatMap(({ points }) => points.filter((one) => apart(one, [x, y, z]) < 1e-6).map((one) => one[3]))
      expect(thick).toBeLessThan(Math.max(...from) * 1.001)
    }
    expect(leave).toBeGreaterThan(10)
  })
})
