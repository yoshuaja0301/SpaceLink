/**
 * SpaceLink — where the notes of a folder are within its cell: at the ends of
 * its arms, in a ball around its body.
 *
 * The place of a note is made of its path alone. So it is the same on every
 * device and stays when other notes come and go, and when the cell grows all
 * of them move outward together.
 */
import type { NotePath } from '../../types'
import { anyWay, clamp, dice, hash, mix, smooth } from './numbers'
import type { Point } from './places'

/** How large notes are: smaller where there are many of them, and large where there are only a few. */
export const crowdOf = (notes: number): number => clamp((600 / notes) ** 0.3, 0.4, 1.75)

/** Places there are in one ball. They are spread evenly, however many are used from the first on. */
export const SLOTS = 65_536
/** Nearer to the body than this part of the reach there is no note. */
const INNER = 0.3
/** The three numbers of a sequence that fills a cube evenly. */
const EACH = [1 / 1.2207440846057596, 1 / 1.2207440846057596 ** 2, 1 / 1.2207440846057596 ** 3] as const

/** The way out to a place, three numbers, and how far out it is, 0 to 1. */
export function slotAt(slot: number, to: number[]): void {
  const part = (one: number): number => (0.5 + (slot + 1) * one) % 1
  const y = part(EACH[1]) * 2 - 1
  const around = part(EACH[2]) * 2 * Math.PI
  const flat = Math.sqrt(1 - y * y)
  to[0] = flat * Math.cos(around)
  to[1] = y
  to[2] = flat * Math.sin(around)
  to[3] = Math.cbrt(INNER ** 3 + (1 - INNER ** 3) * part(EACH[0]))
}

/** A number that has no other use: `mix` of a note's number and this times 0, 1, 2 … gives the places it would like. */
const NEXT = 0x9e3779b1
/** With fewer notes than this the choice is the same, so that nothing moves in a small folder. */
const FEW = 40
/** Places for each note, about. */
const ROOM = 1.4
/** How much more a note likes what lies where the others of its subfolder are. */
const TOGETHER = 20

/** The folder within the folder at the top that a note is in, or `''`. */
function innerOf(path: NotePath, from: number): string {
  const begins = path.indexOf('/', from) + 1
  return path.slice(begins, Math.max(begins, path.indexOf('/', begins)))
}

/**
 * One of the places for each of these notes. Of a few that it would like it
 * gets the free one that comes first in the sequence. When two want the same,
 * the one with the lower number has it, so it does not matter which was first.
 * `from` is where the name of the folder ends in each path: 0 for none.
 */
export function slotsFor(paths: readonly NotePath[], from = 0): Uint32Array {
  const count = paths.length
  const numbers = Uint32Array.from(paths, (path) => hash(path))
  const order = Array.from(paths.keys()).sort((a, b) => numbers[a]! - numbers[b]! || (paths[a]! < paths[b]! ? -1 : 1))
  const taken = new Uint8Array(SLOTS)
  const own = new Uint32Array(count)
  const about = Math.log2(SLOTS / (Math.max(count, FEW) * ROOM))
  const groups = new Map<string, Point>()
  const place = [0, 0, 0, 0]
  let left = SLOTS
  for (const note of order) {
    const number = numbers[note]!
    // Where there are more notes each has fewer to choose from. Not all of them at the same moment, or half of them would move at once.
    const choices = Math.max(2, 2 ** Math.floor(about + mix(number ^ 0x5bd1e995) / 2 ** 32))
    const inner = innerOf(paths[note]!, from)
    if (inner !== '' && !groups.has(inner)) groups.set(inner, anyWay(dice(hash(inner, 31))))
    const group = groups.get(inner)
    let best = -1
    let least = Infinity
    for (let k = 0; left > 0 && (k < choices || (best < 0 && k < choices + 200)); k++) {
      const slot = mix(number + Math.imul(k, NEXT)) % SLOTS
      if (slot >= least || taken[slot]) continue
      let worse = slot
      if (group) {
        slotAt(slot, place)
        worse = (slot + 8) * (1 + TOGETHER * (1 - place[0]! * group[0] - place[1]! * group[1] - place[2]! * group[2]))
      }
      if (worse < least) {
        least = worse
        best = slot
      }
    }
    // So many that hardly one is free: the next one there is, and when there is none two share one.
    if (best < 0) best = number % SLOTS
    while (left > 0 && taken[best]) best = (best + 1) % SLOTS
    if (!taken[best]) left--
    taken[best] = 1
    own[note] = best
  }
  return own
}

/** The directions into which a cell reaches farther than into others. */
export function lobesOf(key: string): Point[] {
  const random = dice(hash(key, 21))
  return Array.from({ length: 6 }, () => anyWay(random))
}

/** Where a place is, away from the body, when the reach of the cell is 1. The cell of the memory is denser and rounder. */
export function placeIn(slot: number, lobes: readonly Point[], isMemory: boolean): Point {
  const at = [0, 0, 0, 0]
  slotAt(slot, at)
  const [x, y, z, share] = at as [number, number, number, number]
  let lobe = 0
  for (const one of lobes) lobe = Math.max(lobe, smooth(0.35, 0.95, x * one[0] + y * one[1] + z * one[2]))
  const far = share * (isMemory ? 0.95 : 0.7 + 0.38 * lobe)
  // None before the body or behind it: seen from the front both would be lost.
  const beside = Math.sqrt(x * x + y * y) * far || 1e-6
  const out = Math.sqrt(Math.sqrt(beside ** 4 + (isMemory ? 0.27 : 0.21) ** 4)) / beside
  return [x * far * out, y * far * out, z * far * 0.72]
}
