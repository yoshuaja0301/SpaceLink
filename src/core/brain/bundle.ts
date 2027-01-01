/**
 * SpaceLink — the bundles between the cells: what is linked between two folders
 * goes together, as the long fibres of nerves do.
 */
import { BUNDLE, CORD_SAID, MOST_REGIONS } from './known'
import { curve, evenly } from './lines'
import type { Place } from './lines'
import { anyWay, clamp, dice, hash, lengthOf, lerp } from './numbers'
import type { Point, Region } from './places'

/** Two regions that are linked, the lower number first. */
export interface Pair {
  f: number
  g: number
  /** How many links there are between them. */
  many: number
}

/** A number for two regions, whichever is first. */
export const pairOf = (f: number, g: number): number => Math.min(f, g) * MOST_REGIONS + Math.max(f, g)

/** The pairs there are, those with the most links first. */
export function pairsOf(region: ArrayLike<number>, links: Uint32Array): Pair[] {
  const many = new Map<number, number>()
  for (let i = 0; i < links.length; i += 2) {
    const [f, g] = [region[links[i]!]!, region[links[i + 1]!]!]
    if (f !== g) many.set(pairOf(f, g), (many.get(pairOf(f, g)) ?? 0) + 1)
  }
  return [...many].map(([pair, count]) => ({ f: Math.floor(pair / MOST_REGIONS), g: pair % MOST_REGIONS, many: count })).sort((a, b) => b.many - a.many || a.f - b.f || a.g - b.g)
}

/** The way from the body of one region to that of another: out, in a bow around what is in between, and in. */
export function bundleWay(regions: readonly Region[], f: number, g: number): Point[] {
  const [one, two] = [regions[f]!, regions[g]!]
  const a = one.at
  const d: Point = [two.at[0] - a[0], two.at[1] - a[1], two.at[2] - a[2]]
  const long = lengthOf(...d) || 1e-6
  const flat = d[0] * d[0] + d[1] * d[1] || 1e-6
  // Away from the middle of all, or to the side that the names say where it begins there.
  const byName = one.kind === 'memory' || two.kind === 'memory'
  const outside = -d[1] * (a[0] + d[0] / 2) + d[0] * (a[1] + d[1] / 2)
  const side = byName ? (hash(one.key + two.key) % 2 ? 1 : -1) : Math.sign(outside) || 1
  const [nx, ny] = [(-d[1] / long) * side, (d[0] / long) * side]
  // Farther around where the body of a third one is in the way.
  let bow = 0.13 * long
  regions.forEach(({ at, body }, k) => {
    if (k === f || k === g) return
    const t = ((at[0] - a[0]) * d[0] + (at[1] - a[1]) * d[1]) / flat
    const away = lengthOf(a[0] + d[0] * t - at[0], a[1] + d[1] * t - at[1], 0)
    if (t > 0.1 && t < 0.9) bow = Math.max(bow, (body * 3.2 + 0.1 - away) * 1.5)
  })
  const p = (t: number, out: number, front: number): Point => [a[0] + d[0] * t + nx * bow * out, a[1] + d[1] * t + ny * bow * out, a[2] + d[2] * t + front]
  return curve([a, p(0.16, 0.55, 0.04), p(0.4, 1.25, 0.16), p(0.62, 1.2, 0.16), p(0.85, 0.5, 0.04), two.at], 40)
}

/** Bundles, ready to be drawn. */
export interface Cords {
  count: number
  /** `BUNDLE` points a strand, four numbers a point: x, y, z and half of how thick it is. */
  line: Float32Array
  /** `CORD_SAID` numbers a strand: the regions it begins and ends in, how much of it is seen, how long it is, and a number of its own, 0 to 1. */
  said: Float32Array
}

/** So many pairs have several strands and are seen well. */
const STRONG = 16
/** Half of how thick a strand is, and how far those of one pair are apart. */
const THICK = 0.0042
const APART = 0.03

/** The strands of all bundles: the more links, the more of them, and the thicker. */
export function cordsOf(regions: readonly Region[], pairs: readonly Pair[]): Cords {
  const most = pairs[0]?.many ?? 1
  const strands: { pair: Pair; seen: number; phase: number; points: Place[] }[] = []
  pairs.forEach((pair, k) => {
    const weight = Math.sqrt(pair.many / most)
    const seen = k < STRONG ? lerp(0.5, 1, weight) : 0.34
    const main = bundleWay(regions, pair.f, pair.g)
    const many = k < STRONG ? 1 + Math.round(2.4 * weight) : 1
    const thick = THICK * lerp(0.62, 1.1, weight)
    const name = `${regions[pair.f]!.key}\n${regions[pair.g]!.key}`
    const random = dice(hash(name))
    for (let s = 0; s < many; s++) {
      const out = anyWay(random)
      const turn = random() * 2 * Math.PI
      const points = main.map((p, i): Place => {
        const t = i / (main.length - 1)
        const apart = s === 0 ? 0 : Math.max(0, Math.sin(t * Math.PI)) ** 0.7 * APART
        // Thicker where it leaves a body.
        const wide = thick * (1 + 1.6 * Math.exp(-t * 26) + 0.5 * Math.exp((t - 1) * 26))
        return [p[0] + apart * (out[0] + 0.5 * Math.sin(t * 7 + turn)), p[1] + apart * (out[1] + 0.5 * Math.cos(t * 7 + turn)), p[2] + apart * out[2], wide]
      })
      strands.push({ pair, seen, phase: hash(name, s + 1) / 2 ** 32, points })
    }
  })
  const line = new Float32Array(strands.length * BUNDLE * 4)
  const said = new Float32Array(strands.length * CORD_SAID)
  strands.forEach(({ pair: { f, g }, seen, phase, points }, k) => {
    const long = evenly(points, BUNDLE, line, k * BUNDLE * 4)
    said.set([f, g, clamp(seen, 0, 1), long, phase], k * CORD_SAID)
  })
  return { count: strands.length, line, said }
}
