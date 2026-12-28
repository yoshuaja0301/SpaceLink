/**
 * SpaceLink — the shape of the brain. No vault is in it: everybody has the
 * same, and only the notes that stand in it differ.
 *
 * Two halves with folds, the little brain and the stem. A ball of triangles is
 * wrapped onto each, and then the skin is sunk along the valleys of a pattern
 * that grows on it by itself: what is a little higher than around it rises,
 * what is lower sinks. Winding ridges of one width are left, as a brain has.
 */
import { ballOf, calmed, normalsOf, pointsOf, softened } from './ball'
import type { Ball, Beside } from './ball'
import { PART, ROUND } from './known'
import { clamp, dice, lengthOf, lerp, smooth } from './numbers'
import { fromHalf, fromLittle, STEM, stemAt } from './skull'

/**
 * The skin as triangles. The points stand one part after the other: the left
 * half, the right half, the little brain, the stem.
 *
 * Lengths are such that a half is about 1 long. y goes up and z to the
 * forehead, so x is above 0 in the left half.
 */
export interface Shape {
  /** All points. */
  count: number
  /** The points of one half. The little brain has as many, and the stem has the rest. */
  half: number
  /** x, y, z of each point on the outside, as if there were no folds. */
  at: Float32Array
  /** The way out from there, x, y, z, of length 1. */
  up: Float32Array
  /** The way out of the folded skin, which is what light falls on. */
  nor: Float32Array
  /** One number a point: 1 on the crown of a fold, -1 at the bottom of a valley. */
  fold: Float32Array
  /**
   * One number a point: how far the skin is sunk in. The folded skin is at
   * `at - up * deep`, so with a part of `deep` its folds are shallower.
   */
  deep: Float32Array
  /** One number a point, of `PART`. */
  part: Uint8Array
  /** The corners of the triangles, three numbers each: first the coarse skin, then the whole one. */
  levels: Uint32Array[]
  /**
   * The same skin for whoever draws it from near, a little rounder: between its
   * points nobody sees corners. `ROUND` numbers a point: x, y, z and `deep`,
   * the way out and the part, the way out of the folded skin and `fold`.
   */
  round: Float32Array
}

type Distance = (x: number, y: number, z: number) => number

/** Where the lines from a point inside leave a body. Looked for from outside, `reach` away. */
function wrapped(ball: Ball, [cx, cy, cz]: readonly [number, number, number], from: Distance, reach: number): Float32Array {
  const out = new Float32Array(ball.count * 3)
  for (let i = 0; i < out.length; i += 3) {
    const x = ball.at[i]!
    const y = ball.at[i + 1]!
    const z = ball.at[i + 2]!
    let t = reach
    for (let k = 0; k < 48; k++) {
      const d = from(cx + x * t, cy + y * t, cz + z * t)
      t -= d * 0.85
      if (d < 0.0012 && d > -0.0012) break
    }
    out[i] = cx + x * t
    out[i + 1] = cy + y * t
    out[i + 2] = cz + z * t
  }
  return out
}

/** Spreads the points a little more evenly over the body. */
function spread({ first, beside, count }: Ball, points: Float32Array, from: Distance, rounds: number): Float32Array {
  const e = 0.004
  let at = points
  for (let round = 0; round < rounds; round++) {
    const next = new Float32Array(at.length)
    for (let i = 0; i < count; i++) {
      let [x, y, z, w] = [0, 0, 0, 0]
      for (let k = first[i]!; k < first[i + 1]!; k++) {
        const j = beside[k]! * 3
        const dx = at[j]! - at[i * 3]!
        const dy = at[j + 1]! - at[i * 3 + 1]!
        const dz = at[j + 2]! - at[i * 3 + 2]!
        const l = lengthOf(dx, dy, dz)
        x += dx * l
        y += dy * l
        z += dz * l
        w += l
      }
      next[i * 3] = at[i * 3]! + (x / w) * 0.5
      next[i * 3 + 1] = at[i * 3 + 1]! + (y / w) * 0.5
      next[i * 3 + 2] = at[i * 3 + 2]! + (z / w) * 0.5
    }
    at = next
    if (round % 3 !== 2 && round !== rounds - 1) continue
    // Moved along, they have left the skin: put back.
    for (let i = 0; i < at.length; i += 3) {
      const [x, y, z] = [at[i]!, at[i + 1]!, at[i + 2]!]
      const d = from(x, y, z)
      const gx = from(x + e, y, z) - d
      const gy = from(x, y + e, z) - d
      const gz = from(x, y, z + e) - d
      const l = d / (lengthOf(gx, gy, gz) || 1)
      at[i] = x - gx * l
      at[i + 1] = y - gy * l
      at[i + 2] = z - gz * l
    }
  }
  return at
}

/** The furrows every brain has, by height and length: the one from the top down in the middle, and the one along the temple. */
const FURROWS = [
  { wide: 1, line: [[-0.24, 0.62], [-0.19, 0.4], [-0.12, 0.16], [-0.03, -0.12], [0.08, -0.36], [0.17, -0.47]] },
  { wide: 1.25, line: [[0.7, -0.16], [0.52, -0.1], [0.34, 0], [0.18, 0.03], [0.03, 0.12]] },
] as const

/** The most a fold may be at a point: below -1 in a furrow, 1 away from all of them. */
function furrow(x: number, y: number, z: number): number {
  if (x < 0.24) return 1
  let nearest = 9
  for (const { line, wide } of FURROWS) {
    for (let i = 1; i < line.length; i++) {
      const [ay, az] = line[i - 1]!
      const dy = line[i]![0] - ay
      const dz = line[i]![1] - az
      const t = clamp(((y - ay) * dy + (z - az) * dz) / (dy * dy + dz * dz), 0, 1)
      nearest = Math.min(nearest, lengthOf(y - ay - dy * t, z - az - dz * t, 0) * wide)
    }
  }
  return lerp(-1.25, 1, clamp(nearest / 0.085, 0, 1))
}

/** How wide a fold is, from one valley to the next. */
const WIDTH = 0.158
const ROUNDS = 22

/** One number a point: 1 on a crown, -1 at the bottom of a valley. */
function foldsOf(ball: Ball, at: Float32Array, seed: number): Float32Array {
  const n = ball.count
  const most = new Float32Array(n)
  let height = new Float32Array(n)
  const random = dice(seed)
  const waves: number[][] = []
  for (let i = 0; i < 30; i++) {
    const z = random() * 2 - 1
    const a = random() * 6.2832
    const r = Math.sqrt(1 - z * z)
    const k = (2 * Math.PI) / WIDTH
    waves.push([r * Math.cos(a) * k, r * Math.sin(a) * k, z * k, random() * 6.2832])
  }
  for (let i = 0; i < n; i++) {
    const [x, y, z] = [at[i * 3]!, at[i * 3 + 1]!, at[i * 3 + 2]!]
    let sum = 0
    for (const [a, b, c, p] of waves) sum += Math.sin(x * a! + y * b! + z * c! + p!)
    height[i] = sum / 5
    most[i] = furrow(Math.abs(x), y, z)
  }
  const { first, who, pull } = pullsOf(ball, at)
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 0; i < n; i++) if (most[i]! < height[i]!) height[i] = most[i]!
    const next = new Float32Array(n)
    let sum = 0
    for (let i = 0; i < n; i++) {
      let v = 0
      for (let k = first[i]!, end = first[i + 1]!; k < end; k++) v += pull[k]! * height[who[k]!]!
      next[i] = v
      sum += v * v
    }
    const gain = 1.35 / Math.sqrt(sum / n)
    for (let i = 0; i < n; i++) next[i] = Math.tanh(next[i]! * gain)
    height = next
  }
  for (let i = 0; i < n; i++) height[i] = Math.min(height[i]!, most[i]!)
  return calmed(ball, height, 1)
}

/** How much every point counts for every other: those close by speak for it, those a little farther off against it. */
function pullsOf(ball: Ball, at: Float32Array): { first: Uint32Array; who: Uint32Array; pull: Float32Array } {
  const n = ball.count
  const near = WIDTH * 0.13
  const far = WIDTH * 0.27
  const reach = far * 2.3
  const area = new Float32Array(n)
  const faces = ball.levels.at(-1)!
  for (let i = 0; i < faces.length; i += 3) {
    const [a, b, c] = [faces[i]! * 3, faces[i + 1]! * 3, faces[i + 2]! * 3]
    const [ux, uy, uz] = [at[b]! - at[a]!, at[b + 1]! - at[a + 1]!, at[b + 2]! - at[a + 2]!]
    const [vx, vy, vz] = [at[c]! - at[a]!, at[c + 1]! - at[a + 1]!, at[c + 2]! - at[a + 2]!]
    const w = lengthOf(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    for (let j = 0; j < 3; j++) area[faces[i + j]!]! += w
  }
  const boxes = new Map<number, number[]>()
  const boxOf = (x: number, y: number, z: number): number =>
    (Math.floor(x / reach) + 40) * 10000 + (Math.floor(y / reach) + 40) * 100 + Math.floor(z / reach) + 40
  for (let i = 0; i < n; i++) {
    const box = boxOf(at[i * 3]!, at[i * 3 + 1]!, at[i * 3 + 2]!)
    const list = boxes.get(box)
    if (list) list.push(i)
    else boxes.set(box, [i])
  }
  const first = new Uint32Array(n + 1)
  let who = new Uint32Array(n * 160)
  let pull = new Float32Array(who.length)
  // Of one point at a time, with all their digits.
  const speaks = new Float32Array(n)
  const against = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const [x, y, z] = [at[i * 3]!, at[i * 3 + 1]!, at[i * 3 + 2]!]
    const begin = first[i]!
    let end = begin
    let allFor = 0
    let allAgainst = 0
    if (end + n > who.length) {
      // Room for as many as there can be. Hardly ever needed: a point has about 100.
      const [more, room] = [new Uint32Array(who.length * 2 + n), new Float32Array(who.length * 2 + n)]
      more.set(who)
      room.set(pull)
      who = more
      pull = room
    }
    for (let a = -1; a < 2; a++) {
      for (let b = -1; b < 2; b++) {
        for (let c = -1; c < 2; c++) {
          for (const j of boxes.get(boxOf(x + a * reach, y + b * reach, z + c * reach)) ?? []) {
            const d = (at[j * 3]! - x) ** 2 + (at[j * 3 + 1]! - y) ** 2 + (at[j * 3 + 2]! - z) ** 2
            if (d > reach * reach) continue
            allFor += speaks[end - begin] = Math.exp(-d / (2 * near * near)) * area[j]!
            allAgainst += against[end - begin] = Math.exp(-d / (2 * far * far)) * area[j]!
            who[end++] = j
          }
        }
      }
    }
    for (let k = begin; k < end; k++) pull[k] = speaks[k - begin]! / allFor - against[k - begin]! / allAgainst
    first[i + 1] = end
  }
  return { first, who, pull }
}

/** The stem is a bent tube: rings from its top to its end, and points on each. */
const RINGS = 32
const AROUND = 24
const STEM_POINTS = (RINGS + 1) * (AROUND + 1)

interface Part {
  at: Float32Array
  fold: Float32Array
  /** How far it is sunk where a fold is this high. */
  deep(fold: number): number
}

function halfOf(ball: Ball, left: Float32Array, side: 1 | -1): Part {
  const at = left.slice()
  // Not quite the same on both sides, as with everybody.
  if (side < 0) {
    for (let i = 0; i < at.length; i += 3) {
      at[i]! *= -1
      at[i + 2]! *= 1.012
    }
  }
  return { at, fold: foldsOf(ball, at, side > 0 ? 11 : 23), deep: (fold) => 0.098 * (1 - clamp((1 + fold) / 2, 0, 1) ** 0.62) }
}

/** Fine folds, all lying down. */
function littleOf(ball: Ball): Part {
  const at = spread(ball, wrapped(ball, [0, -0.47, -0.62], fromLittle, 1.2), fromLittle, 6)
  const fold = new Float32Array(ball.count)
  for (let i = 0; i < ball.count; i++) {
    const x = at[i * 3]!
    const y = at[i * 3 + 1]! + 0.47
    const z = at[i * 3 + 2]! + 0.62
    const wave = Math.sin((y + 0.1 * Math.cos(x * 4.2) - z * 0.16 + 0.012 * Math.sin(x * 21 + z * 13)) * 118)
    fold[i] = Math.min(wave, lerp(-1, 1, clamp(Math.abs(x) / 0.05, 0, 1)))
  }
  return { at, fold, deep: (high) => 0.022 * (1 - Math.sqrt(clamp((1 + high) / 2, 0, 1))) }
}

/** 5 is what is drawn: 10,242 points for a half. 4 has 2,562, for tests. */
export function brainShape(level: 5 | 4): Shape {
  const ball = ballOf(level)
  const n = ball.count
  const count = n * 3 + STEM_POINTS
  const shape: Shape = {
    count,
    half: n,
    at: new Float32Array(count * 3),
    up: new Float32Array(count * 3),
    nor: new Float32Array(count * 3),
    fold: new Float32Array(count),
    deep: new Float32Array(count),
    part: new Uint8Array(count),
    levels: [],
    round: new Float32Array(count * ROUND),
  }
  const left = spread(ball, wrapped(ball, [0.36, 0, 0], fromHalf, 1.7), fromHalf, 12)
  const faces = ball.levels.at(-1)!
  const mirrored = turnedOver(faces)
  const parts = [halfOf(ball, left, 1), halfOf(ball, left, -1), littleOf(ball)]
  parts.forEach(({ at, fold, deep }, part) => {
    const own = part === PART.right ? mirrored : faces
    const from = part * n
    const up = softened(ball, normalsOf(at, own), 4)
    const low = new Float32Array(at.length)
    for (let i = 0; i < n; i++) {
      const sunk = (shape.deep[from + i] = deep(fold[i]!))
      for (let j = i * 3; j < i * 3 + 3; j++) low[j] = at[j]! - up[j]! * sunk
    }
    shape.at.set(at, from * 3)
    shape.up.set(up, from * 3)
    shape.nor.set(softened(ball, normalsOf(low, own), part === PART.little ? 0 : 1), from * 3)
    shape.fold.set(fold, from)
    shape.part.fill(part, from, from + n)
    const round = rounder(ball, { at, up, fold, deep: shape.deep.subarray(from, from + n) }, own)
    for (let i = 0; i < n; i++) shape.round.set([...round.at.subarray(i * 3, i * 3 + 3), round.deep[i]!, ...round.up.subarray(i * 3, i * 3 + 3), part, ...round.nor.subarray(i * 3, i * 3 + 3), round.fold[i]!], (from + i) * ROUND)
  })
  const stem = putStem(shape, n * 3)
  shape.levels = ball.levels.slice(-2).map((skin) => allOf(skin, n, stem))
  return shape
}

/**
 * Every point goes to where it would end if each triangle was made of four, and
 * each of these of four again, by the rule of Loop: there the skin has no
 * corner any more. That is half way to the middle of those beside it.
 */
function rounder({ first, beside }: Beside, { at, up, fold, deep }: Pick<Shape, 'at' | 'up' | 'fold' | 'deep'>, faces: Uint32Array): Pick<Shape, 'at' | 'up' | 'fold' | 'deep' | 'nor'> {
  const round = (values: Float32Array, size: number): Float32Array =>
    values.map((own, k) => {
      const i = Math.floor(k / size)
      let sum = 0
      for (let j = first[i]!; j < first[i + 1]!; j++) sum += values[beside[j]! * size + (k % size)]!
      return (own + sum / (first[i + 1]! - first[i]!)) / 2
    })
  const [place, out, sunk] = [round(at, 3), round(up, 3), round(deep, 1)]
  return { at: place, up: out, fold: round(fold, 1), deep: sunk, nor: normalsOf(place.map((one, k) => one - out[k]! * sunk[Math.floor(k / 3)]!), faces) }
}

/** The same triangles as seen from the other side, for what was mirrored. */
function turnedOver(faces: Uint32Array): Uint32Array {
  const over = faces.slice()
  for (let i = 0; i < faces.length; i += 3) {
    over[i + 1] = faces[i + 2]!
    over[i + 2] = faces[i + 1]!
  }
  return over
}

/** The triangles of both halves, the little brain and the stem, from those of one ball. */
function allOf(skin: Uint32Array, n: number, stem: readonly number[]): Uint32Array {
  const all = new Uint32Array(skin.length * 3 + stem.length)
  all.set(skin)
  all.set(turnedOver(skin).map((point) => point + n), skin.length)
  all.set(skin.map((point) => point + 2 * n), skin.length * 2)
  all.set(stem, skin.length * 3)
  return all
}

/** Puts the points of the stem into `shape` from `from` on, and gives its triangles. */
function putStem(shape: Shape, from: number): number[] {
  const faces: number[] = []
  const bulge = (t: number, middle: number, wide: number): number => Math.exp(-(((t - middle) / wide) ** 2))
  for (let ring = 0; ring <= RINGS; ring++) {
    const t = ring / RINGS
    const thick = lerp(0.135, 0.062, smooth(0, 1, t)) + 0.05 * bulge(t, 0.24, 0.13) + 0.014 * bulge(t, 0.62, 0.1)
    for (let k = 0; k <= AROUND; k++) {
      const i = from + ring * (AROUND + 1) + k
      const turn = (k / AROUND) * 6.2832
      const x = Math.cos(turn)
      const z = Math.sin(turn)
      shape.at.set([x * thick * 1.08, lerp(STEM.top, STEM.end, t), stemAt(t) + z * thick], i * 3)
      shape.up.set([x, 0, z], i * 3)
      shape.nor.set([x, 0, z], i * 3)
      shape.fold[i] = 0.55 + 0.25 * Math.sin(turn * 5 + t * 3)
      shape.part[i] = PART.stem
      shape.round.set([...shape.at.subarray(i * 3, i * 3 + 3), 0, x, 0, z, PART.stem, x, 0, z, shape.fold[i]!], i * ROUND)
      // They look inwards: one then sees its far wall, which gives it a body. Its near one would be a pale film.
      if (ring < RINGS && k < AROUND) faces.push(i, i + AROUND + 1, i + 1, i + 1, i + AROUND + 1, i + AROUND + 2)
    }
  }
  return faces
}

/** The triangles of one ball: those of the left half. What stands beside what is the same in all three. */
export function ballIn({ half, levels }: Pick<Shape, 'half' | 'levels'>): Uint32Array {
  return levels.at(-1)!.subarray(0, (half - 2) * 6)
}

/** Points of the coarse skin of a half: they come first, and are spread evenly. */
export const coarseOf = (half: number): number => (half === pointsOf(5) ? pointsOf(4) : pointsOf(3))
