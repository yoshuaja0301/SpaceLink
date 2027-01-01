/** SpaceLink — the way of a link: along the arm of one note to the body of its cell, through the bundle, and along the arm of the other. */
import { bundleWay } from './bundle'
import { WAY } from './known'
import { alongOf, curve, evenly } from './lines'
import type { Place } from './lines'
import { anyWay, clamp, dice, hash, lengthOf, lerp } from './numbers'
import type { Brain, Point } from './places'

export interface Way {
  /** The regions it begins and ends in. */
  f: number
  g: number
  /** `WAY` points, four numbers each: x, y, z, and to which cell it belongs there: 0 to the one of `f`, 1 to that of `g`, and between them in the bundle. */
  line: Float32Array
  long: number
  /** The bodies it goes through, by their regions, and how far along it they are. */
  bodies: { region: number; at: number }[]
}

/** What has to be known of a network to find a way in it. */
type Placed = Pick<Brain, 'paths' | 'regions' | 'region' | 'at' | 'trees' | 'node'>

/** From a note along its arm to the body. The fourth number of each point is its number in the tree. */
function armOf({ trees, node, region, regions }: Placed, note: number): Place[] {
  const { at, parent } = trees[region[note]!]!
  const middle = regions[region[note]!]!.at
  const points: Place[] = []
  for (let i = node[note]!; i >= 0; i = parent[i]!) points.push([at[i * 3]! + middle[0], at[i * 3 + 1]! + middle[1], at[i * 3 + 2]! + middle[2], i])
  return points
}

const belongs = (points: readonly Place[], to: number): Place[] => points.map(([x, y, z]) => [x, y, z, to])

/** A link leaves its note on its own, about so far, and then joins the arm. */
const FAN = 0.13
const fan = (far: number): number => (far / FAN) * Math.exp(1 - far / FAN)

/** Cuts off what is inside a note: a way begins at its skin. */
function fromSkin(points: Place[], [x, y, z]: Point, size: number): Place[] {
  const far = (p: Place): number => lengthOf(p[0] - x, p[1] - y, p[2] - z)
  let k = 1
  while (k < points.length - 2 && far(points[k]!) < size) k++
  const next = points[k]!
  const long = far(next) || 1
  const part = Math.min(size, long * 0.9) / long
  return [[lerp(x, next[0], part), lerp(y, next[1], part), lerp(z, next[2], part), next[3]], ...points.slice(k)]
}

/** A way that is lit begins beside its note: before it, it would hide what it is about. As one looks at a network from the front, that is hardly towards the eye. */
function fromSide(points: Place[], [x, y, z]: Point, size: number): Place[] {
  const k = points.findIndex((p, i) => i === points.length - 1 || lengthOf(p[0] - x, p[1] - y, p[2] - z) > size * 3)
  const next = points[k]!
  const [dx, dy, dz] = [next[0] - x, next[1] - y, (next[2] - z) * 0.3]
  const part = (size * 1.5) / (lengthOf(dx, dy, dz) || 1)
  return [[x + dx * part, y + dy * part, z + dz * part, next[3]], ...points.slice(k)]
}

/** So much of the straight line is in a way that is lit. */
const LOOSE = 0.75
/** Between two cells it is so many points of the bundle long at each end, and what is left goes with the others. */
const JOINS = 14

/**
 * Many ways of one note would all go down its arm and through one body, and make
 * a knot there. Straighter ones run apart from the beginning on, each to where it goes.
 */
function loosened(points: readonly Place[], near: number, far: number): Place[] {
  const gone = alongOf(points)
  return points.map((p, i): Place => {
    if (i > near && i < far) return p
    const [from, end] = i <= near ? [0, near] : [far, points.length - 1]
    const t = (gone[i]! - gone[from]!) / (gone[end]! - gone[from]! || 1)
    const on = (j: 0 | 1 | 2): number => lerp(p[j], lerp(points[from]![j], points[end]![j], t), LOOSE)
    return [on(0), on(1), on(2), p[3]]
  })
}

/** The way from the note `a` to the note `b`: that of a light, or of a link that stays `lit` among others. */
export function wayOf(brain: Placed, a: number, b: number, lit = false): Way {
  const { paths, regions, region, at } = brain
  const [f, g] = [region[a]!, region[b]!]
  const [one, two] = [armOf(brain, a), armOf(brain, b)]
  let points: Place[]
  let joins: [number, number]
  const through: number[] = []
  if (f === g) {
    // Only as far down as both have the same arm.
    while (one.length > 1 && two.length > 1 && one.at(-2)![3] === two.at(-2)![3]) {
      one.pop()
      two.pop()
    }
    if (one.at(-1)![3] === 0) through.push(f)
    two.pop()
    points = belongs([...one, ...two.reverse()], 0)
    joins = [points.length - 1, points.length]
  } else {
    // The same way for both directions.
    const main = bundleWay(regions, Math.min(f, g), Math.max(f, g))
    if (f > g) main.reverse()
    // Counted as the points of a strand are, so that a light stays in its bundle when one of the two cells is pulled.
    const along = alongOf(main)
    const bundle = main.map(([x, y, z], i): Place => [x, y, z, along[i]! / along.at(-1)!])
    through.push(f, g)
    points = [...belongs(one, 0), ...bundle.slice(1, -1), ...belongs(two.reverse(), 1)]
    joins = [one.length + JOINS, points.length - two.length - JOINS]
  }
  const place = (note: number): Point => [at[note * 4]!, at[note * 4 + 1]!, at[note * 4 + 2]!]
  const [begin, end] = [place(a), place(b)]
  const [sizeA, sizeB] = [at[a * 4 + 3]!, at[b * 4 + 3]!]
  const out = anyWay(dice(hash(`${paths[a]!}\n${paths[b]!}`)))
  const away = Math.max(sizeA * 2.2, 0.02) * (paths.length < 2000 ? 1 : 0.6) * (lit ? 0.25 : 1)
  if (lit) points = loosened(points, ...joins)
  const gone = alongOf(points)
  const all = gone.at(-1)!
  // Within a cell it goes a little straighter than the arms do.
  const straight = f === g && !lit ? 0.13 : 0
  const last = points.length - 1
  points = points.map((p, i): Place => {
    if (i === 0 || i === last) return p
    const side = away * (fan(gone[i]!) - 0.8 * fan(all - gone[i]!))
    const on = (j: 0 | 1 | 2): number => lerp(p[j], lerp(begin[j], end[j], i / last), straight) + out[j] * side
    return [on(0), on(1), on(2), p[3]]
  })
  const cut = lit ? fromSide : fromSkin
  points = cut(points, begin, sizeA * 0.85)
  points = cut(points.reverse(), end, sizeB * 0.85).reverse()
  const line = new Float32Array(WAY * 4)
  const long = evenly(points.length > 3 ? curve(points, clamp(points.length * 3, 12, 150)) : points, WAY, line)
  return { f, g, line, long, bodies: through.map((one) => ({ region: one, at: nearestIn(line, regions[one]!.at) * long })) }
}

/** How far along a way it is nearest to a place, 0 to 1. */
function nearestIn(line: Float32Array, [x, y, z]: Point): number {
  let best = 0
  let least = Infinity
  for (let i = 0; i < WAY; i++) {
    const far = lengthOf(line[i * 4]! - x, line[i * 4 + 1]! - y, line[i * 4 + 2]! - z)
    if (far < least) [least, best] = [far, i]
  }
  return best / (WAY - 1)
}
