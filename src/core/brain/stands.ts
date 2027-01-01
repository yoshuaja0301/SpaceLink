/**
 * SpaceLink — where the cells of the folders stand: around the memory, each in
 * the direction that its name says, and none over another. One that was moved by
 * hand stands where it was put, and the others make room for it.
 */
import { clamp, hash, lengthOf } from './numbers'
import type { Point } from './places'

export interface Cell {
  /** A name that no other has. */
  key: string
  /** Its notes are no farther from its body than this. */
  reach: number
  /** The one that all others stand around. */
  isMiddle?: boolean
  /** Where it was put by hand, and the how manieth it was: where two would be the same place, the last one has it. */
  put?: { at: Point; turn: number }
}

/** The whole is so many times as wide as it is high, as screens are. */
const WIDE = 1.76
/** Between two cells. */
const GAP = 0.1
/** One that was put farther away than so many times the size of all would make everything else a dot. */
const FARTHEST = 2.2

const ROUNDS = 400
const LAST_ROUNDS = 200
/** So far out there is always a free place, but for one that is no place at all. */
const RINGS = 200_000

type Flat = [number, number]

/** The name of each says where it would like to stand. */
function homeOf({ key, isMiddle }: Cell, size: number): Flat {
  if (isMiddle) return [0, 0]
  const around = (hash(key, 11) / 2 ** 32) * 2 * Math.PI
  const far = Math.sqrt(0.25 + 0.75 * (hash(key, 12) / 2 ** 32)) * size * 1.2
  return [Math.cos(around) * far * Math.sqrt(WIDE), (Math.sin(around) * far) / Math.sqrt(WIDE)]
}

/**
 * They keep away from each other as if each was charged, the more the larger
 * the other is, and are held together and near to where they would like to be. So
 * one more folder moves those beside it a little, and the others hardly at all.
 */
function spread(cells: readonly Cell[], at: Flat[], homes: readonly Flat[], fixed: readonly boolean[]): void {
  const push = at.map((): Flat => [0, 0])
  for (let round = 0; round < ROUNDS; round++) {
    for (const one of push) one[0] = one[1] = 0
    for (let a = 0; a < at.length; a++) {
      for (let b = 0; b < a; b++) {
        const dx = at[a]![0] - at[b]![0]
        const dy = at[a]![1] - at[b]![1]
        const far = Math.sqrt(dx * dx + dy * dy) || 1e-3
        const [one, two] = [cells[a]!.reach, cells[b]!.reach]
        const force = Math.min(4, ((one + two + GAP) / far) ** 2) / far
        const part = (2 * two * two) / (one * one + two * two)
        push[a]![0] += dx * force * part
        push[a]![1] += dy * force * part
        push[b]![0] -= dx * force * (2 - part)
        push[b]![1] -= dy * force * (2 - part)
      }
    }
    at.forEach((p, i) => {
      if (fixed[i]) return
      p[0] += 0.05 * (push[i]![0] - (2 * p[0]) / WIDE ** 0.75 + 3 * (homes[i]![0] - p[0]))
      p[1] += 0.05 * (push[i]![1] - 2 * p[1] * WIDE ** 0.75 + 3 * (homes[i]![1] - p[1]))
    })
  }
}

/** Those that still touch make room, both alike, or the one that counts less when they do not count the same. */
function part(cells: readonly Cell[], at: Flat[], ranks: readonly number[]): void {
  for (let round = 0, touch = true; touch && round < LAST_ROUNDS; round++) {
    touch = false
    for (let a = 0; a < at.length; a++) {
      for (let b = 0; b < a; b++) {
        let dx = at[a]![0] - at[b]![0]
        let dy = at[a]![1] - at[b]![1]
        let far = Math.sqrt(dx * dx + dy * dy)
        const want = cells[a]!.reach + cells[b]!.reach + GAP
        if (far >= want - 1e-5) continue
        touch = true
        if (far < 1e-6) [dx, dy, far] = [1, 0.3, 1]
        const by = (want - far) / far
        const gives = ranks[a] === ranks[b] ? 0.5 : ranks[a]! < ranks[b]! ? 1 : 0
        at[a]![0] += dx * by * gives
        at[a]![1] += dy * by * gives
        at[b]![0] -= dx * by * (1 - gives)
        at[b]![1] -= dy * by * (1 - gives)
      }
    }
  }
}

const free = (cells: readonly Cell[], at: readonly Flat[], i: number, [x, y]: Flat, others: readonly number[]): boolean =>
  others.every((k) => lengthOf(at[k]![0] - x, at[k]![1] - y, 0) >= cells[i]!.reach + cells[k]!.reach + GAP * 0.5)

/** One that is caught between others that do not give way goes to the nearest place that is free. */
function settle(cells: readonly Cell[], at: Flat[], ranks: readonly number[]): void {
  const done: number[] = []
  for (const i of [...at.keys()].sort((a, b) => ranks[b]! - ranks[a]! || a - b)) {
    const [x, y] = at[i]!
    for (let ring = 0; ring < RINGS && !free(cells, at, i, at[i]!, done); ring++) {
      const around = (ring * 137.5 * Math.PI) / 180
      const far = 0.08 * Math.sqrt(ring)
      at[i] = [x + Math.cos(around) * far * WIDE, y + Math.sin(around) * far]
    }
    done.push(i)
  }
}

/** The place of each cell. */
export function standsOf(cells: readonly Cell[]): Point[] {
  const size = Math.sqrt(cells.reduce((sum, { reach }) => sum + reach * reach, 0))
  const homes = cells.map((cell) => homeOf(cell, size))
  const at = cells.map(({ put }, i): Flat => {
    if (!put) return [...homes[i]!]
    const far = Math.max(1, lengthOf(put.at[0] / WIDE, put.at[1], 0) / (size * FARTHEST))
    return [put.at[0] / far, put.at[1] / far]
  })
  const ranks = cells.map(({ put, isMiddle }) => (put ? 2 + put.turn : isMiddle ? 1 : 0))
  const fixed = ranks.map((rank) => rank > 0)
  spread(cells, at, homes, fixed)
  part(cells, at, ranks)
  settle(cells, at, ranks)
  return cells.map(({ key, put, isMiddle }, i) => [at[i]![0], at[i]![1], put ? clamp(put.at[2], -size, size) : isMiddle ? 0.1 : (hash(key, 13) / 2 ** 32 - 0.5) * 0.9])
}
