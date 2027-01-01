/**
 * SpaceLink — the arms of the small neurons, for whoever looks from near. There
 * are a few kinds, each made once, and every neuron has one of them, turned in
 * its own way.
 */
import { anyWay, dice, lengthOf } from './numbers'
import type { Point } from './places'

/** A point: x, y, z, half of how thick it is there, all for a body of size 1, and how far out it is, 0 to 1. */
export type TwigPoint = [x: number, y: number, z: number, thick: number, out: number]

export interface Twig {
  points: TwigPoint[]
  /** A short one at the side of another, only to be seen from very near. */
  isThorn: boolean
}

/** So far out the longest go, for a body of size 1. */
const REACH = 7.2

const unit = (way: Point): Point => {
  const long = lengthOf(...way) || 1
  return [way[0] / long, way[1] / long, way[2] / long]
}
const along = (from: ArrayLike<number>, way: Point, far: number): Point => [from[0]! + way[0] * far, from[1]! + way[1] * far, from[2]! + way[2] * far]

/** The arms of one kind. The fine ones part twice and have thorns. */
export function twigsOf(kind: number, isFine: boolean): Twig[] {
  const random = dice(kind * 7919 + 17)
  const [deep, steps] = isFine ? [2, 7] : [1, 3]
  const twigs: Twig[] = []
  const piece = (from: Point, way: Point, thick: number, gone: number, level: number): void => {
    const long = [2.3, 2, 1.7][level]! * (0.62 + 0.76 * random())
    const count = Math.max(2, steps - level)
    const points: TwigPoint[] = []
    let [at, d] = [from, way]
    for (let i = 0; i <= count; i++) {
      const t = i / count
      const ends = level === deep && i === count ? 0.35 : 1
      points.push([...at, thick * (1 - 0.4 * t) * ends + (level === 0 ? 0.4 * Math.exp(-t * 5.2) : 0), Math.min(1, (gone + long * t) / REACH)])
      if (i === count) break
      d = unit(along(d, anyWay(random), 0.26))
      at = along(at, d, long / count)
    }
    twigs.push({ points, isThorn: false })
    if (isFine && level > 0) {
      for (let k = 0; k < 4; k++) {
        const [x, y, z, wide, out] = points[1 + Math.floor(random() * (points.length - 1))]!
        const side = anyWay(random)
        const far = 0.2 + 0.14 * random()
        twigs.push({ points: [[x, y, z, wide * 0.5, out], [...along([x, y, z], side, far * 0.6), 0.018, out], [...along([x, y, z], side, far), 0.042, out]], isThorn: true })
      }
    }
    if (level === deep) return
    // It parts in two, that lean away from each other.
    const any = anyWay(random)
    const side = unit(along(any, d, -(any[0] * d[0] + any[1] * d[1] + any[2] * d[2])))
    const open = 0.4 + 0.35 * random()
    for (const k of [-0.7, 1]) piece(at, unit(along(d, side, k * open)), thick * 0.6, gone + long, level + 1)
  }
  const arms = 5 + (kind % 3)
  for (let a = 0; a < arms; a++) {
    const around = ((a + 0.55 * random()) / arms) * 2 * Math.PI
    const up = (random() - 0.5) * 1.1
    const flat = Math.sqrt(1 - up * up)
    const way: Point = [Math.cos(around) * flat, Math.sin(around) * flat, up]
    piece(along([0, 0, 0], way, 0.5), way, 0.155, 0.5, 0)
  }
  return twigs
}
