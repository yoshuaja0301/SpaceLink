/**
 * SpaceLink — the arms of one cell. They grow as those of a real neuron do:
 * each end, the nearest first, is reached from that point of the arms from
 * which the new piece and the whole way to the body are short together.
 */
import { ARM_SAID, PIECE } from './known'
import { anyWay, dice, lengthOf, lerp } from './numbers'
import { evenly } from './lines'
import type { Place } from './lines'
import type { Point } from './places'

/** What an arm grows to: a note, or nothing yet. Places are away from the body. */
export interface End {
  at: Point
  seed: number
  /** Without a note: such arms are thin, and grow last. */
  isFree: boolean
}

/** The points of all arms of a cell. The first is the body. */
export interface Tree {
  count: number
  /** Three numbers a point, away from the body. */
  at: Float32Array
  /** The point before it on the way to the body, -1 for the body. */
  parent: Int32Array
  /** How far it is from the body, along the arm. */
  long: Float32Array
  /** How many ends are reached through it. */
  ends: Float32Array
  /** The point of each end. */
  node: Int32Array
}

export interface Growth {
  /** How much more a short way to the body counts than a short new piece. */
  direct: number
  /** From one point to the next, about. */
  step: number
}

/** How far a piece is bowed, for its length. */
const BOW = 0.11

interface Box {
  middle: Point
  points: number[]
  /** The shortest way to the body from one of them. */
  least: number
}

/** Finds the points near to a place without looking at all of them. */
class Boxes {
  private boxes = new Map<number, Box>()
  constructor(readonly wide: number) {}
  private of(x: number, y: number, z: number): number {
    return ((x + 1024) * 2048 + y + 1024) * 2048 + z + 1024
  }
  add(point: number, long: number, x: number, y: number, z: number): void {
    const { wide } = this
    const [a, b, c] = [Math.floor(x / wide), Math.floor(y / wide), Math.floor(z / wide)]
    const box = this.of(a, b, c)
    const own = this.boxes.get(box)
    if (own) {
      own.points.push(point)
      own.least = Math.min(own.least, long)
    } else this.boxes.set(box, { middle: [(a + 0.5) * wide, (b + 0.5) * wide, (c + 0.5) * wide], points: [point], least: long })
  }
  /** All that are `ring` boxes away, and none nearer. */
  *ring([x, y, z]: Point, ring: number): Generator<Box> {
    const [a, b, c] = [Math.floor(x / this.wide), Math.floor(y / this.wide), Math.floor(z / this.wide)]
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        const isSide = Math.abs(i) === ring || Math.abs(j) === ring
        for (let k = -ring; k <= ring; k += isSide || ring === 0 ? 1 : 2 * ring) {
          const own = this.boxes.get(this.of(a + i, b + j, c + k))
          if (own) yield own
        }
      }
    }
  }
}

export function grow(ends: readonly End[], { direct, step }: Growth): Tree {
  const far = ends.map(({ at }) => lengthOf(at[0], at[1], at[2]))
  const room = far.reduce((sum, one) => sum + 3 + Math.ceil((one * 1.3) / step), 1)
  const at = new Float32Array(room * 3)
  const parent = new Int32Array(room).fill(-1)
  const long = new Float32Array(room)
  const reached = new Float32Array(room)
  const isEnd = new Uint8Array(room)
  const node = new Int32Array(ends.length)
  const wide = step * 2.5
  const boxes = new Boxes(wide)
  boxes.add(0, 0, 0, 0, 0)
  isEnd[0] = 1
  let count = 1
  const order = [...ends.keys()].sort((a, b) => Number(ends[a]!.isFree) - Number(ends[b]!.isFree) || far[a]! - far[b]!)
  for (const e of order) {
    const { at: goal, seed, isFree } = ends[e]!
    const [x, y, z] = goal
    // From the body it is always possible, so nothing worse is looked for.
    let best = 0
    let least = far[e]!
    // The way to the body is no shorter than the straight one: what is farther away than this cannot be better.
    for (let ring = 0; (ring - 1) * wide * (1 - direct) + far[e]! * direct * 0.9 < least; ring++) {
      for (const { middle, points, least: shortest } of boxes.ring(goal, ring)) {
        if (lengthOf(middle[0] - x, middle[1] - y, middle[2] - z) - wide * 0.87 + direct * shortest > least) continue
        for (const j of points) {
          const cost = lengthOf(at[j * 3]! - x, at[j * 3 + 1]! - y, at[j * 3 + 2]! - z) + direct * long[j]!
          if (cost < least || (cost === least && j < best)) [least, best] = [cost, j]
        }
      }
    }
    const [bx, by, bz] = [at[best * 3]!, at[best * 3 + 1]!, at[best * 3 + 2]!]
    const all = lengthOf(x - bx, y - by, z - bz)
    const pieces = Math.max(1, Math.min(room - count, Math.round(all / step)))
    const bow = anyWay(dice(seed))
    const begun = long[best]!
    let last = best
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces
      const out = Math.sin(t * Math.PI) * all * BOW
      const here: Point = [lerp(bx, x, t) + bow[0] * out, lerp(by, y, t) + bow[1] * out, lerp(bz, z, t) + bow[2] * out]
      at.set(here, count * 3)
      parent[count] = last
      long[count] = begun + all * t
      boxes.add(count, long[count]!, ...here)
      last = count++
    }
    // A free end that others grow on from may be made soft.
    if (!isFree) isEnd[last] = 1
    node[e] = last
    for (let j = last; j >= 0; j = parent[j]!) reached[j]! += isFree ? 0.25 : 1
  }
  calm(at, parent, isEnd, count)
  for (let i = 1; i < count; i++) {
    const p = parent[i]!
    long[i] = long[p]! + lengthOf(at[i * 3]! - at[p * 3]!, at[i * 3 + 1]! - at[p * 3 + 1]!, at[i * 3 + 2]! - at[p * 3 + 2]!)
  }
  return { count, at: at.slice(0, count * 3), parent: parent.slice(0, count), long: long.slice(0, count), ends: reached.slice(0, count), node }
}

/** Every point goes towards the middle of those beside it, but not the ends. */
function calm(at: Float32Array, parent: Int32Array, isEnd: Uint8Array, count: number): void {
  const sum = new Float32Array(count * 4)
  for (let round = 0; round < 4; round++) {
    sum.fill(0)
    for (let i = 1; i < count; i++) {
      const p = parent[i]!
      for (let j = 0; j < 3; j++) {
        sum[p * 4 + j]! += at[i * 3 + j]!
        sum[i * 4 + j]! += at[p * 3 + j]!
      }
      sum[p * 4 + 3]!++
      sum[i * 4 + 3]!++
    }
    for (let i = 1; i < count; i++) {
      const beside = sum[i * 4 + 3]!
      if (!isEnd[i] && beside > 1) for (let j = 0; j < 3; j++) at[i * 3 + j] = lerp(at[i * 3 + j]!, sum[i * 4 + j]! / beside, 0.55)
    }
  }
}

/** One arm from where it leaves another one to its end. */
export interface Arm {
  region: number
  points: Place[]
  /** How far from the body it begins and ends, 1 being the farthest there is. */
  begun: number
  ends: number
  /** The slow glow goes along it at a time of its own, 0 to 1: the same for all that hang on one arm of the body. */
  phase: number
  /** How many notes it leads to. */
  many: number
}

export interface Thickness {
  /** Of an arm that leads to one note. */
  thin: number
  /** The size of the body. */
  body: number
  /** The reach of the cell. */
  reach: number
}

/** The arms of a tree one by one: where it parts, the thickest goes on and the others begin there. */
export function armsOf(tree: Tree, region: number, middle: Point, { thin, body, reach }: Thickness, random: () => number): Arm[] {
  const { at, parent, long, ends } = tree
  const next: number[][] = Array.from({ length: tree.count }, () => [])
  for (let i = 1; i < tree.count; i++) next[parent[i]!]!.push(i)
  // Never as thick as the body itself, however many notes it leads to.
  const most = body * 0.3
  const thick = (i: number): number => {
    const wide = thin * Math.sqrt(Math.max(0.55, ends[i]!))
    return wide / (1 + (wide / most) ** 4) ** 0.25
  }
  /** How thick each point is, once the arm through it is there. */
  const own = new Float32Array(tree.count).fill(Infinity)
  const arms: Arm[] = []
  const todo = next[0]!.map((i): [from: number, first: number, phase: number] => [0, i, random()])
  while (todo.length > 0) {
    const [from, first, phase] = todo.pop()!
    const points: Place[] = []
    const add = (i: number, wide: number): void => {
      // It leaves the body as if it was drawn out of it.
      const root = from === 0 ? body * 0.62 * Math.exp(-long[i]! / (body * 0.95)) : 0
      points.push([at[i * 3]! + middle[0], at[i * 3 + 1]! + middle[1], at[i * 3 + 2]! + middle[2], wide + root])
    }
    // No thicker than the arm that it leaves.
    add(from, Math.min(own[from]!, thick(first) * (from === 0 ? 1.2 : 1.35)))
    const through: number[] = [from]
    let i = first
    for (;;) {
      add(i, thick(i))
      through.push(i)
      const on = next[i]!
      if (on.length === 0) break
      on.sort((a, b) => ends[b]! - ends[a]! || long[b]! - long[a]!)
      for (let k = 1; k < on.length; k++) todo.push([i, on[k]!, phase])
      i = on[0]!
    }
    // One that leads to no note grows thin towards its end.
    if (ends[i]! < 0.9) points.forEach((p, k) => (p[3] *= 1 - 0.95 * (k / (points.length - 1)) ** 1.5))
    through.forEach((one, k) => (own[one] = Math.min(own[one]!, points[k]![3])))
    arms.push({ region, points, begun: long[from]! / (reach * 1.35), ends: long[i]! / (reach * 1.35), phase, many: ends[first]! })
  }
  return arms
}

/** Arms, ready to be drawn: numbers only, and no colours in them. */
export interface Arms {
  count: number
  /** `PIECE` points an arm, four numbers a point: x, y, z and half of how thick it is. */
  line: Float32Array
  /** `ARM_SAID` numbers an arm: its region, how far from the body it begins and ends (0 to 1), and when the slow glow goes along it. */
  said: Float32Array
}

/** The thickest come first, so that fewer of them can be drawn. */
export function drawnArms(arms: Arm[]): Arms {
  arms.sort((a, b) => b.many - a.many)
  const line = new Float32Array(arms.length * PIECE * 4)
  const said = new Float32Array(arms.length * ARM_SAID)
  arms.forEach(({ region, points, begun, ends, phase }, k) => {
    evenly(points, PIECE, line, k * PIECE * 4)
    said.set([region, begun, ends, phase], k * ARM_SAID)
  })
  return { count: arms.length, line, said }
}
