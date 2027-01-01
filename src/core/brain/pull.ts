/**
 * SpaceLink — how the network bends. Where something is drawn is made of where
 * it is in three steps, and all that is drawn takes the same three: notes,
 * bodies, arms, bundles, lights and names. So nothing ever tears, and a press
 * finds what one sees.
 *
 * 1. `shifted`: its cell may be somewhere else just now, and larger or smaller.
 *    What is between two cells is between their two places.
 * 2. `bent`: a hand has a note, and what is near comes along like a soft web.
 * 3. `drifted`: all of it floats a little in slow water.
 *
 * The graphics card does the same sums in its own language.
 */
import { clamp, lengthOf, smooth } from './numbers'
import type { Point } from './places'

/** Numbers of a cell in a table of shifts: how far it is moved, x, y, z, and how many times as large it is. */
export const SHIFT = 4

/** A table in which every cell is where it belongs. */
export function noShifts(regions: number): Float32Array {
  const table = new Float32Array(regions * SHIFT)
  for (let r = 0; r < regions; r++) table[r * SHIFT + 3] = 1
  return table
}

/** Writes into the table that the cell around `from` stands at `to` now, and is `size` times as large. */
export function setShift(table: Float32Array, r: number, from: ArrayLike<number>, to: ArrayLike<number>, size: number): void {
  for (let j = 0; j < 3; j++) table[r * SHIFT + j] = to[j]! - from[j]! * size
  table[r * SHIFT + 3] = size
}

/** Where a place is that belongs to the cell `f`, and by `part` to the cell `g`. Changes `at`. */
export function shifted(at: number[], table: Float32Array, f: number, g = f, part = 0): void {
  const [a, b] = [f * SHIFT, g * SHIFT]
  for (let j = 0; j < 3; j++) {
    const one = at[j]! * table[a + 3]! + table[a + j]!
    at[j] = part === 0 ? one : one + (at[j]! * table[b + 3]! + table[b + j]! - one) * part
  }
}

/** Something that pulls at a place, and at what is around it. */
export interface Pull {
  /** Where it was taken. */
  at: Point
  /** Nothing farther away than this is moved. */
  reach: number
  /** What is so near moves as the place itself does: the body that is in the hand. */
  body: number
  /** How far the place itself is moved. */
  by: Point
  /** How much what is around it comes nearer to it, 0 to 1. */
  near: number
}

/** One in the hand, others that swing back, and what leans towards the pointer. */
export const MOST_PULLS = 5
/** Numbers of one of them in a table: `at`, `reach`, `by`, `near`, `body`, and three that are free. */
export const PULL = 12

/**
 * How much of a pull there is so far away, for its reach. All of it at the body
 * that is held, and from its skin on it falls at once, as in a web that is pulled at one
 * knot: what is close stretches towards it, and the rest only gives a little.
 */
export const fall = (part: number): number => (part >= 1 ? 0 : (1 - part) ** 3)
/** The same for what only leans: softer, or all that is close would run into one point. */
const leans = (part: number): number => (part >= 1 ? 0 : (1 - part * part) ** 2)

/** So far at least a hand moves what is around a note. The farther it is pulled the farther it reaches. */
const AROUND = 0.35
export const reachOf = (by: ArrayLike<number>): number => AROUND + 0.8 * lengthOf(by[0]!, by[1]!, by[2]!)

/** Writes the pulls into a table, and gives how many there are. */
export function putPulls(pulls: readonly Pull[], table: Float32Array): number {
  const count = Math.min(pulls.length, MOST_PULLS)
  for (let i = 0; i < count; i++) {
    const { at, reach, body, by, near } = pulls[i]!
    table.set(at, i * PULL)
    table[i * PULL + 3] = reach
    table.set(by, i * PULL + 4)
    table[i * PULL + 7] = near
    table[i * PULL + 8] = body
  }
  return count
}

/** Where a place is while something pulls. Changes `at`. */
export function bent(at: number[], table: Float32Array, count: number): void {
  if (count === 0) return
  const [x, y, z] = at as Point
  for (let i = 0; i < count * PULL; i += PULL) {
    const [dx, dy, dz] = [table[i]! - x, table[i + 1]! - y, table[i + 2]! - z]
    const [reach, body] = [table[i + 3]!, table[i + 8]!]
    const part = Math.max(0, lengthOf(dx, dy, dz) - body) / (reach - body)
    if (part >= 1) continue
    const [much, near] = [fall(part), leans(part) * table[i + 7]!]
    at[0]! += table[i + 4]! * much + dx * near
    at[1]! += table[i + 5]! * much + dy * near
    at[2]! += table[i + 6]! * much + dz * near
  }
}

/** How far everything floats. */
export const SWAY = 0.011

/** Where a place is in the slow water that all of it floats in. Changes `at`. */
export function drifted(at: number[], time: number, sway: number): void {
  if (sway === 0) return
  const [x, y, z] = at as Point
  at[0] = x + sway * (Math.sin(y * 1.7 + time * 0.43) + 0.5 * Math.sin(z * 2.3 - time * 0.31))
  at[1] = y + sway * (Math.sin(x * 1.5 + time * 0.37 + 1) + 0.5 * Math.sin(z * 1.9 + time * 0.29))
  at[2] = z + sway * Math.sin(x * 1.3 - time * 0.33 + 2)
}

/** So many seconds something swings that was let go. */
export const SWINGS = 0.9

/** How far away from its place something still is that was let go so long ago, 1 being all of the way: two or three soft swings. */
export function swing(seconds: number): number {
  const part = clamp(seconds / SWINGS, 0, 1)
  return Math.cos(part * 2 * Math.PI * 2.25) * Math.exp(-part * 4.2) * (1 - smooth(0.7, 1, part))
}
