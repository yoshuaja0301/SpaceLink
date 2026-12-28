/**
 * SpaceLink — where a note can stand at all. It belongs to the shape and not to
 * a vault, so it is found once for a shape and kept with it.
 */
import { besideOf } from './ball'
import type { Beside } from './ball'
import { PART } from './known'
import { ballIn } from './shape'
import type { Shape } from './shape'
import { fromHalf, fromLittle } from './skull'

export interface Ground {
  /** Which points of a half, or of the little brain, stand beside each other: the same in all three. */
  beside: Beside
  /**
   * Two numbers a spot: the points of the skin it is between. They are the same
   * where it is one of the points itself.
   */
  spots: Uint32Array
  /** One number for each point of a half: 1 where notes can be seen, 0 where the halves lie on each other or on the little brain. */
  open: Uint8Array
  /** One number a spot. Those with low ones are spread most evenly, however few of them are taken. */
  rank: Uint16Array
  /** How many of the spots are on the halves, and how many on the little brain. */
  onHalves: number
  onLittle: number
}

const known = new WeakMap<Shape, Ground>()

export function groundOf(shape: Shape): Ground {
  let ground = known.get(shape)
  if (!ground) known.set(shape, (ground = findGround(shape)))
  return ground
}

/** Where a spot is, and the way out from there. */
export function spotAt({ at, up }: Shape, { spots }: Ground, spot: number): { x: number; y: number; z: number; out: [number, number, number] } {
  const a = spots[spot * 2]! * 3
  const b = spots[spot * 2 + 1]! * 3
  const between = (of: Float32Array, j: number): number => (of[a + j]! + of[b + j]!) / 2
  return { x: between(at, 0), y: between(at, 1), z: between(at, 2), out: [between(up, 0), between(up, 1), between(up, 2)] }
}

function findGround(shape: Shape): Ground {
  const { half: n, at, fold } = shape
  const faces = ballIn(shape)
  const spots: number[] = []
  const rank: number[] = []
  let onHalves = 0
  /** Not where the halves face each other, nor where they and the little brain lie on each other. */
  const isOpen = (isLittle: boolean, x: number, y: number, z: number): boolean => (isLittle ? fromHalf(x, y, z) : fromLittle(x, y, z)) > 0.03 && (isLittle || x >= 0.09)
  const look = (a: number, b: number): void => {
    const isLittle = shape.part[a] === PART.little
    const x = Math.abs(at[a * 3]! + at[b * 3]!) / 2
    const y = (at[a * 3 + 1]! + at[b * 3 + 1]!) / 2
    const z = (at[a * 3 + 2]! + at[b * 3 + 2]!) / 2
    // On the crowns.
    if ((fold[a]! + fold[b]!) / 2 < 0.15 || !isOpen(isLittle, x, y, z)) return
    spots.push(a, b)
    // The points of a ball come level after level, so the first ones are the most evenly spread.
    rank.push(a === b ? Math.max(12, a % n) : n)
    if (!isLittle) onHalves++
  }
  for (let point = 0; point < 3 * n; point++) look(point, point)
  // Each edge stands in two triangles, once from each side.
  for (let i = 0; i < faces.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = faces[i + j]!
      const b = faces[i + ((j + 1) % 3)]!
      if (a < b) for (let part = 0; part < 3; part++) look(a + part * n, b + part * n)
    }
  }
  return {
    beside: besideOf(n, faces),
    spots: Uint32Array.from(spots),
    open: Uint8Array.from({ length: n }, (_, i) => Number(isOpen(false, Math.abs(at[i * 3]!), at[i * 3 + 1]!, at[i * 3 + 2]!))),
    rank: Uint16Array.from(rank),
    onHalves,
    onLittle: rank.length - onHalves,
  }
}

