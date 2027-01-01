/** The arms of the small neurons. */
import { expect, it } from 'vitest'

import { KINDS, kindOf } from './known'
import { twigsOf } from './twigs'

it('are of a few kinds that do not look alike, and always the same', () => {
  const kinds = Array.from({ length: KINDS }, (_, kind) => JSON.stringify(twigsOf(kind, true)))
  expect(new Set(kinds).size).toBe(KINDS)
  expect(JSON.stringify(twigsOf(3, true))).toBe(kinds[3])
  const used = new Set(Array.from({ length: 500 }, (_, i) => kindOf(i / 500)))
  expect([...used].sort()).toEqual([...Array.from({ length: KINDS }).keys()])
})

it('begin in the body and grow thin, and none is longer than it says', () => {
  for (let kind = 0; kind < KINDS; kind++) {
    for (const isFine of [true, false]) {
      const twigs = twigsOf(kind, isFine)
      expect(twigs.some(({ isThorn }) => isThorn)).toBe(isFine)
      for (const { points, isThorn } of twigs) {
        expect(points.flat().every(Number.isFinite)).toBe(true)
        const first = points[0]!
        const last = points.at(-1)!
        if (!isThorn) expect(last[3]).toBeLessThan(first[3])
        expect(first[4]).toBeGreaterThan(0)
        expect(last[4]).toBeLessThanOrEqual(1)
        expect(Math.hypot(last[0], last[1], last[2])).toBeLessThan(9)
      }
      expect(Math.min(...twigs.map(({ points: [first] }) => Math.hypot(first![0], first![1], first![2])))).toBeCloseTo(0.5, 5)
    }
  }
})

it('from farther away they are a good part less', () => {
  const count = (isFine: boolean): number => twigsOf(1, isFine).reduce((sum, { points }) => sum + points.length, 0)
  expect(count(false) * 5).toBeLessThan(count(true))
})
