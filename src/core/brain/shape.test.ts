/** The skin of the brain, which is computed and the same everywhere. */
import { describe, expect, it, vi } from 'vitest'

import { PART, ROUND } from './known'
import { brainShape, coarseOf } from './shape'
import type { Shape } from './shape'
import { fromHalf } from './skull'
import { differenceOf, isWithin } from './testing'

// Whole brains are made here, and other tests run beside these.
vi.setConfig({ testTimeout: 30_000 })

const fine = brainShape(5)

/** Where a point is once its fold is taken into account. */
const folded = ({ at, up, deep }: Shape, i: number): [number, number, number] => [0, 1, 2].map((j) => at[i * 3 + j]! - up[i * 3 + j]! * deep[i]!) as [number, number, number]
const pointsOfPart = ({ part, count }: Shape, one: number): number[] => Array.from({ length: count }, (_, i) => i).filter((i) => part[i] === one)
const most = (values: Iterable<number>): number => {
  let max = -Infinity
  for (const one of values) max = Math.max(max, one)
  return max
}

describe('the shape', () => {
  it('is the same bytes every time', () => {
    expect(differenceOf(brainShape(5), fine)).toBe('')
  })

  // Whoever moves one of these moves every note of everybody.
  it.each([
    [0, 0.0311, 0.52916, -0.00003, 0.85842, 0.00436],
    [5000, 0.20321, 0.32621, 0.87266, -0.40662, 0.05186],
    [9000, 0.022, -0.048, 0.26124, 0.31164, 0.02255],
    [12345, -0.74402, -0.02682, 0.16283, 0.85592, 0.00444],
    [17000, -0.66983, -0.21361, 0.54536, -0.92909, 0.08564],
    [25000, -0.45731, -0.25066, -0.63029, -0.45778, 0.01054],
    [31000, 0.16708, -0.4825, -0.19269, 0.75153, 0],
  ])('stays the same from one version to the next, at point %i', (i, ...known) => {
    const now = [...fine.at.subarray(i * 3, i * 3 + 3), fine.fold[i]!, fine.deep[i]!]
    known.forEach((one, k) => expect(now[k]).toBeCloseTo(one, 4))
  })

  it('is made in less than two seconds', () => {
    expect(isWithin(2000, () => brainShape(5))).toBe(true)
  })

  it('is about as long, high and wide as a brain is', () => {
    const wide = (axis: number): number => {
      const of = pointsOfPart(fine, PART.left).concat(pointsOfPart(fine, PART.right)).map((i) => fine.at[i * 3 + axis]!)
      return most(of) + most(of.map((one) => -one))
    }
    const [x, y, z] = [wide(0), wide(1), wide(2)]
    expect(z).toBeGreaterThan(x)
    expect(x).toBeGreaterThan(y * 0.9)
    expect(z).toBeGreaterThan(1.7)
    expect(z).toBeLessThan(2.1)
  })

  it.each([5, 4] as const)('has no triangle turned inside out, at level %i', (level) => {
    const { at, up, part, levels } = level === 5 ? fine : brainShape(level)
    const looks = (corners: Uint32Array, i: number): boolean => {
      const [a, b, c] = [corners[i]! * 3, corners[i + 1]! * 3, corners[i + 2]! * 3]
      const u = [0, 1, 2].map((j) => at[b + j]! - at[a + j]!)
      const v = [0, 1, 2].map((j) => at[c + j]! - at[a + j]!)
      const out = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!]
      return out.reduce((sum, one, j) => sum + one * (up[a + j]! + up[b + j]! + up[c + j]!), 0) > 0
    }
    for (const corners of levels) {
      const wrong = [0, 0, 0, 0]
      // All of the stem look inwards, all others outwards.
      for (let i = 0; i < corners.length; i += 3) if (looks(corners, i) === (part[corners[i]!] === PART.stem)) wrong[part[corners[i]!]!]!++
      expect(wrong).toEqual([0, 0, 0, 0])
    }
  })

  it('has two halves that do not touch', () => {
    const left = pointsOfPart(fine, PART.left).map((i) => fine.at[i * 3]!)
    const right = pointsOfPart(fine, PART.right).map((i) => fine.at[i * 3]!)
    expect(most(left.map((x) => -x))).toBeLessThan(0)
    expect(most(right)).toBeLessThan(0)
  })

  it('has folds, deep ones on the halves and fine ones on the little brain', () => {
    const deepest = (part: number): number => most(pointsOfPart(fine, part).map((i) => fine.deep[i]!))
    expect(deepest(PART.left)).toBeLessThanOrEqual(0.098)
    expect(deepest(PART.left)).toBeGreaterThan(0.08)
    expect(deepest(PART.little)).toBeLessThanOrEqual(0.022)
    expect(deepest(PART.little)).toBeGreaterThan(0.015)
    expect(deepest(PART.stem)).toBe(0)
  })

  it('has every point of its halves on the outside of what it was wrapped on, and its valleys inside', () => {
    for (const i of pointsOfPart(fine, PART.left)) {
      const [x, y, z] = [fine.at[i * 3]!, fine.at[i * 3 + 1]!, fine.at[i * 3 + 2]!]
      expect(Math.abs(fromHalf(x, y, z))).toBeLessThan(0.03)
      if (fine.deep[i]! > 0.05) expect(fromHalf(...folded(fine, i))).toBeLessThan(0)
    }
  })

  it('has a coarse skin inside the fine one', () => {
    const coarse = brainShape(4)
    expect(coarse.count).toBeLessThan(fine.count / 3)
    expect(coarse.half).toBe(coarseOf(fine.half))
  })

  it('has beside it a rounder one, of the same points and hardly moved', () => {
    const { at, up, deep, fold, nor, part, round, count } = fine
    expect(round.length).toBe(count * ROUND)
    let far = 0
    for (let i = 0; i < count; i++) {
      const o = i * ROUND
      expect(round[o + 7]).toBe(part[i])
      const [x, y, z] = [0, 1, 2].map((j) => round[o + j]! - round[o + 4 + j]! * round[o + 3]!) as [number, number, number]
      const [a, b, c] = folded(fine, i)
      far = Math.max(far, Math.hypot(x - a, y - b, z - c))
      expect(Math.hypot(...round.subarray(o + 8, o + 11))).toBeCloseTo(1, 4)
    }
    // A neuron stands 0.006 above the skin: it does not lose it, nor sink into it.
    expect(far).toBeLessThan(0.016)
    expect([at, up, deep, fold, nor].map((one) => one.length)).toEqual([count * 3, count * 3, count, count, count * 3])
  })

  it('turns less from one triangle to the next where it is round', () => {
    const { levels, round, half } = fine
    const corners = levels[1]!.subarray(0, (half - 2) * 6)
    const rounded = (i: number): [number, number, number] => [0, 1, 2].map((j) => round[i * ROUND + j]! - round[i * ROUND + 4 + j]! * round[i * ROUND + 3]!) as [number, number, number]
    /** The sharpest corners between two triangles that have a side in common, in degrees: that of one in a hundred. */
    const sharp = (place: (i: number) => [number, number, number]): number => {
      const beside = new Map<number, [number, number, number]>()
      const turns: number[] = []
      for (let k = 0; k < corners.length; k += 3) {
        const [a, b, c] = [0, 1, 2].map((j) => place(corners[k + j]!)) as [number, number, number][]
        const u = [0, 1, 2].map((j) => b![j]! - a![j]!)
        const v = [0, 1, 2].map((j) => c![j]! - a![j]!)
        const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!]
        const out = n.map((one) => one / Math.hypot(...n)) as [number, number, number]
        for (let j = 0; j < 3; j++) {
          const [p, q] = [corners[k + j]!, corners[k + ((j + 1) % 3)]!]
          const key = Math.min(p, q) * half + Math.max(p, q)
          const other = beside.get(key)
          if (other) turns.push((Math.acos(Math.min(1, out[0] * other[0] + out[1] * other[1] + out[2] * other[2])) * 180) / Math.PI)
          else beside.set(key, out)
        }
      }
      return turns.sort((x, y) => y - x)[Math.floor(turns.length / 100)]!
    }
    expect(sharp(rounded)).toBeLessThan(sharp((i) => folded(fine, i)) * 0.85)
  })

  it('is numbers and nothing else, so that a worker can hand it over', () => {
    for (const one of [fine.at, fine.up, fine.nor, fine.fold, fine.deep, fine.round]) expect(one.every(Number.isFinite)).toBe(true)
    expect(Object.values(fine).every((one) => typeof one === 'number' || ArrayBuffer.isView(one) || (Array.isArray(one) && one.every(ArrayBuffer.isView)))).toBe(true)
  })
})
