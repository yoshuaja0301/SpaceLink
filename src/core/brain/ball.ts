/**
 * SpaceLink — a ball made of triangles, and what can be done to anything that
 * is wrapped onto one: spread it evenly, and make it smoother.
 */
import { lengthOf } from './numbers'

/** Who stands beside whom: those of point `i` are `beside` from `first[i]` up to `first[i + 1]`. */
export interface Beside {
  first: Uint32Array
  beside: Uint32Array
}

export interface Ball extends Beside {
  count: number
  /** x, y, z of each point, all 1 from the middle. */
  at: Float32Array
  /** The triangles of every level, the coarsest first. */
  levels: Uint32Array[]
}

/** Points of a ball of this level. Each level keeps those of the one before and puts one between any two of them. */
export const pointsOf = (level: number): number => 10 * 4 ** level + 2

const GOLD = (1 + Math.sqrt(5)) / 2
// prettier-ignore
const CORNERS = [
  [-1, GOLD, 0], [1, GOLD, 0], [-1, -GOLD, 0], [1, -GOLD, 0], [0, -1, GOLD], [0, 1, GOLD],
  [0, -1, -GOLD], [0, 1, -GOLD], [GOLD, 0, -1], [GOLD, 0, 1], [-GOLD, 0, -1], [-GOLD, 0, 1],
] as const
// prettier-ignore
const FACES = [
  0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
  3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
]

export function ballOf(level: number): Ball {
  const count = pointsOf(level)
  const at = new Float32Array(count * 3)
  let made = 0
  const put = (x: number, y: number, z: number): number => {
    const l = 1 / lengthOf(x, y, z)
    at[made * 3] = x * l
    at[made * 3 + 1] = y * l
    at[made * 3 + 2] = z * l
    return made++
  }
  for (const [x, y, z] of CORNERS) put(x, y, z)
  let faces = Uint32Array.from(FACES)
  const levels = [faces]
  for (let k = 0; k < level; k++) {
    const between = new Map<number, number>()
    const middle = (a: number, b: number): number => {
      const key = a < b ? a * count + b : b * count + a
      let m = between.get(key)
      if (m === undefined) {
        m = put(at[a * 3]! + at[b * 3]!, at[a * 3 + 1]! + at[b * 3 + 1]!, at[a * 3 + 2]! + at[b * 3 + 2]!)
        between.set(key, m)
      }
      return m
    }
    const next = new Uint32Array(faces.length * 4)
    for (let i = 0; i < faces.length; i += 3) {
      const [a, b, c] = [faces[i]!, faces[i + 1]!, faces[i + 2]!]
      const [ab, bc, ca] = [middle(a, b), middle(b, c), middle(c, a)]
      next.set([a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca], i * 4)
    }
    levels.push((faces = next))
  }
  return { count, at, levels, ...besideOf(count, faces) }
}

/** Each point once for each triangle it has with the other, so on a closed skin every pair counts once a side. */
export function besideOf(count: number, faces: Uint32Array): Beside {
  const first = new Uint32Array(count + 1)
  for (const point of faces) first[point + 1]!++
  for (let i = 0; i < count; i++) first[i + 1]! += first[i]!
  const beside = new Uint32Array(faces.length)
  const next = first.slice(0, count)
  for (let i = 0; i < faces.length; i += 3)
    for (let j = 0; j < 3; j++) beside[next[faces[i + j]!]!++] = faces[i + ((j + 1) % 3)]!
  return { first, beside }
}

/** The way out of the skin at every point. */
export function normalsOf(at: Float32Array, faces: Uint32Array): Float32Array {
  const out = new Float32Array(at.length)
  for (let i = 0; i < faces.length; i += 3) {
    const [a, b, c] = [faces[i]! * 3, faces[i + 1]! * 3, faces[i + 2]! * 3]
    const [ux, uy, uz] = [at[b]! - at[a]!, at[b + 1]! - at[a + 1]!, at[b + 2]! - at[a + 2]!]
    const [vx, vy, vz] = [at[c]! - at[a]!, at[c + 1]! - at[a + 1]!, at[c + 2]! - at[a + 2]!]
    const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    for (const corner of [a, b, c]) {
      out[corner]! += x
      out[corner + 1]! += y
      out[corner + 2]! += z
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = 1 / (lengthOf(out[i]!, out[i + 1]!, out[i + 2]!) || 1)
    out[i]! *= l
    out[i + 1]! *= l
    out[i + 2]! *= l
  }
  return out
}

/** Every direction becomes a little more like those beside it. */
export function softened({ first, beside }: Beside, directions: Float32Array, rounds: number): Float32Array {
  let now = directions
  for (let round = 0; round < rounds; round++) {
    const next = new Float32Array(now.length)
    for (let i = 0; i < first.length - 1; i++) {
      let x = now[i * 3]! * 3
      let y = now[i * 3 + 1]! * 3
      let z = now[i * 3 + 2]! * 3
      for (let k = first[i]!; k < first[i + 1]!; k++) {
        const j = beside[k]! * 3
        x += now[j]!
        y += now[j + 1]!
        z += now[j + 2]!
      }
      const l = 1 / (lengthOf(x, y, z) || 1)
      next[i * 3] = x * l
      next[i * 3 + 1] = y * l
      next[i * 3 + 2] = z * l
    }
    now = next
  }
  return now
}

/** The same for one number a point. */
export function calmed({ first, beside }: Beside, values: Float32Array, rounds: number): Float32Array {
  let now = values
  for (let round = 0; round < rounds; round++) {
    const next = new Float32Array(now.length)
    for (let i = 0; i < now.length; i++) {
      let sum = now[i]! * 3
      for (let k = first[i]!; k < first[i + 1]!; k++) sum += now[beside[k]!]!
      next[i] = sum / (3 + first[i + 1]! - first[i]!)
    }
    now = next
  }
  return now
}
