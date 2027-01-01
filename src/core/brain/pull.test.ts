/** How the network bends, and that nothing tears. */
import { describe, expect, it } from 'vitest'

import { MOST_PULLS, PULL, SWAY, SWINGS, bent, drifted, fall, noShifts, putPulls, reachOf, setShift, shifted, swing } from './pull'
import type { Pull } from './pull'

const table = new Float32Array(MOST_PULLS * PULL)
const under = (pulls: readonly Pull[], at: readonly number[]): number[] => {
  const to = [...at]
  bent(to, table, putPulls(pulls, table))
  return to
}
const pullBy = (...by: [number, number, number]): Pull => ({ at: [0, 0, 0], reach: reachOf(by), body: 0.02, by, near: 0 })

describe('a cell that is somewhere else', () => {
  it('takes all that belongs to it, and is larger around its own middle', () => {
    const shifts = noShifts(3)
    setShift(shifts, 1, [2, 1, 0], [3, 1, 0], 2)
    const at = [2.5, 1, 0]
    shifted(at, shifts, 1)
    expect(at).toEqual([4, 1, 0])
    const other = [2.5, 1, 0]
    shifted(other, shifts, 2)
    expect(other).toEqual([2.5, 1, 0])
  })

  it('takes what is between it and another one by as much as that belongs to it', () => {
    const shifts = noShifts(2)
    setShift(shifts, 1, [0, 0, 0], [0, 1, 0], 1)
    for (const part of [0, 0.25, 0.5, 1]) {
      const at = [7, 0, 0]
      shifted(at, shifts, 0, 1, part)
      expect(at[1]).toBeCloseTo(part, 6)
    }
  })
})

describe('a pull', () => {
  it('moves the place that was taken with the hand, what is near less, and what is far not at all', () => {
    const pull = pullBy(0.4, 0.2, 0)
    under([pull], [0, 0, 0]).forEach((one, j) => expect(one).toBeCloseTo(pull.by[j]!, 6))
    const moved = [0.1, 0.3, 0.6, 1].map((x) => Math.hypot(under([pull], [x, 0, 0])[0]! - x, under([pull], [x, 0, 0])[1]!))
    expect(moved.every((one, i) => i === 0 || one < moved[i - 1]!)).toBe(true)
    expect(moved[0]).toBeGreaterThan(0.25)
    expect(under([pull], [2, 0, 0])).toEqual([2, 0, 0])
    expect([fall(0), fall(1), fall(3)]).toEqual([1, 0, 0])
  })

  it('stretches what is close towards the hand as a web, and leaves the rest nearly where it was, however far it goes', () => {
    for (const by of [0.4, 1.4, 5]) {
      const pull = pullBy(0, by, 0)
      const moved = (x: number): number => under([pull], [x * pull.reach, 0, 0])[1]! / by
      expect(moved(0.02)).toBeGreaterThan(0.9)
      expect(moved(0.2)).toBeLessThan(0.6)
      expect(moved(0.5)).toBeLessThan(0.15)
      // Without a step anywhere, or an arm would tear.
      for (let x = 0; x < 1.1; x += 0.01) expect(Math.abs(moved(x) - moved(x + 0.01))).toBeLessThan(0.031)
    }
  })

  it('moves the body that is held as one, or the ends of its links would come off it', () => {
    const pull = { ...pullBy(0, 0.8, 0), body: 0.09 }
    for (const at of [[0, 0, 0], [0.09, 0, 0], [0, -0.076, 0], [0.05, 0.05, 0.05]]) expect(under([pull], at)[1]! - at[1]!).toBeCloseTo(0.8, 6)
    expect(under([pull], [0.12, 0, 0])[1]).toBeLessThan(0.8)
  })

  it('may only draw nearer what is around it', () => {
    const lean: Pull = { at: [0, 0, 0], reach: 1, body: 0, by: [0, 0, 0], near: 0.3 }
    expect(under([lean], [0, 0, 0])).toEqual([0, 0, 0])
    const at = under([lean], [0.4, 0, 0])[0]!
    expect(at).toBeLessThan(0.4)
    expect(at).toBeGreaterThan(0.25)
  })

  it('is one of a few, and each counts', () => {
    const away = (x: number): Pull => ({ ...pullBy(0, 0.1, 0), at: [x, 0, 0] })
    expect(putPulls(Array.from({ length: 9 }, (_, i) => away(i)), table)).toBe(MOST_PULLS)
    const both = under([away(0), away(5)], [5, 0, 0])
    expect(both[1]).toBeCloseTo(0.1, 6)
    expect(under([], [1, 2, 3])).toEqual([1, 2, 3])
  })
})

it('what was let go swings back softly and is where it was', () => {
  expect(swing(0)).toBe(1)
  expect([swing(SWINGS), swing(5)].map(Math.abs)).toEqual([0, 0])
  let turns = 0
  let last = 1
  for (let t = 0; t <= SWINGS; t += 0.002) {
    const now = swing(t)
    expect(Math.abs(now)).toBeLessThanOrEqual(1)
    // No jumps: at 60 frames in a second it is never far from one to the next.
    expect(Math.abs(now - last)).toBeLessThan(0.05)
    if (Math.sign(now) !== Math.sign(last) && Math.abs(now) > 0) turns++
    last = now
  }
  expect(turns).toBeGreaterThanOrEqual(3)
  expect(turns).toBeLessThanOrEqual(6)
})

it('all of it floats, but never far, and not at all when nothing is to move', () => {
  for (let time = 0; time < 60; time += 0.7) {
    const at = [1, 0.4, -0.3]
    drifted(at, time, SWAY)
    expect(Math.hypot(at[0]! - 1, at[1]! - 0.4, at[2]! + 0.3)).toBeLessThan(SWAY * 2.5)
  }
  const still = [1, 0.4, -0.3]
  drifted(still, 12, 0)
  expect(still).toEqual([1, 0.4, -0.3])
})
