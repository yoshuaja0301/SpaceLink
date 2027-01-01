/** SpaceLink — ways as rows of points: made soft, and with their points at equal distances. */
import { clamp, lengthOf, lerp } from './numbers'
import type { Point } from './places'

/** A point of a way, and one number more: how thick it is there, or to which end it belongs. */
export type Place = [x: number, y: number, z: number, more: number]

/** How far each point is from the first one, along the way. */
export function alongOf(points: readonly ArrayLike<number>[]): Float32Array {
  const gone = new Float32Array(points.length)
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!]
    gone[i] = gone[i - 1]! + lengthOf(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!)
  }
  return gone
}

/** `count` points at equal distances on a soft line through all of `points`, written into `out` from `o` on. Gives the length. */
export function evenly(points: readonly Place[], count: number, out: Float32Array, o = 0): number {
  const gone = alongOf(points)
  const last = points.length - 1
  const all = gone[last]!
  if (last === 0) {
    for (let k = 0; k < count; k++) out.set(points[0]!, o + k * 4)
    return 0
  }
  for (let k = 0, i = 0; k < count; k++) {
    const goal = (k / (count - 1)) * all
    while (i < last - 1 && gone[i + 1]! < goal) i++
    const t = clamp((goal - gone[i]!) / (gone[i + 1]! - gone[i]! || 1), 0, 1)
    const [a, b, c, d] = [points[Math.max(0, i - 1)]!, points[i]!, points[i + 1]!, points[Math.min(last, i + 2)]!]
    const [t2, t3] = [t * t, t * t * t]
    for (let j = 0; j < 3; j++) {
      const from = (c[j]! - a[j]!) / 2
      const to = (d[j]! - b[j]!) / 2
      out[o + k * 4 + j] = (2 * t3 - 3 * t2 + 1) * b[j]! + (t3 - 2 * t2 + t) * from + (3 * t2 - 2 * t3) * c[j]! + (t3 - t2) * to
    }
    out[o + k * 4 + 3] = lerp(b[3], c[3], t)
  }
  return all
}

/** `count` + 1 points of a curve that is pulled towards `points` without going through them, only from the first to the last. */
export function curve<P extends Point | Place>(points: readonly P[], count: number): P[] {
  const first = points[0]!
  const last = points.at(-1)!
  const p = [first, first, ...points, last, last]
  const parts = p.length - 3
  return Array.from({ length: count + 1 }, (_, i) => {
    const u = (i / count) * parts
    const k = Math.min(parts - 1, Math.floor(u))
    const t = u - k
    const s = 1 - t
    const a = (s * s * s) / 6
    const b = (3 * t * t * t - 6 * t * t + 4) / 6
    const c = (-3 * t * t * t + 3 * t * t + 3 * t + 1) / 6
    const d = (t * t * t) / 6
    return p[k]!.map((_, j) => a * p[k]![j]! + b * p[k + 1]![j]! + c * p[k + 2]![j]! + d * p[k + 3]![j]!) as P
  })
}
