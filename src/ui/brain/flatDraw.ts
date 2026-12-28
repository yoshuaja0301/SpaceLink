/**
 * SpaceLink — draws the brain without a graphics card: point by point into a
 * list of numbers. A canvas needs far longer for the same, most of all for
 * thousands of thin lines, and this can be done beside the page.
 */
import type { Shape } from '../../core/brain/shape'
import { PART, ROUND, WAY } from '../../core/brain/known'
import { armsOf, KINDS } from './arms'
import { ARC, BAND_SIZE, RING, SPARK_SIZE } from './picture'
import type { Colour, Frame, Neurons } from './picture'
import { bodyOf, clamp, ease, mix, rounded, rounder } from './view'

/** Every so many of the points of a way. */
const EVERY = 4
/** A fibre is never seen to leave its curve by more than this many points, for each `care`. */
const LEAVES = [1, 0.5, 0.25]
/** And for that no part of it is cut into more than this many. */
const BENDS = 8
/** A unit of the brain is so many points wide where all of them are drawn: with fewer, corners would be seen. */
const FROM_NEAR = 700
/** So many times more points for the arcs, or one would see corners where they turn. */
const FINER = 3
const FINE = rounded(WAY, FINER)
/** Up to so many pixels a length of the brain's own measure a triangle of the skin is not cut, and it is never cut into more a side. */
const PLAIN = 460
const FINEST = 6
/** With more notes than this each has a smaller light around it. And of more fibres than this one sees no corner from far. */
const CROWD = 1500
/** One fold is before another where the skin is this much farther away from one point to the next. */
const JUMP = 0.025
/** Something is behind the skin when it is this much deeper. */
const BEHIND = 0.05
/** So many pixels wide a neuron begins to be a cell with arms, and with more than so many of them later. */
const CELL = 12
const MOST_CELLS = 40
/** So many fibres are looked at for the slow glow that goes along a few of them. */
const MOST_GLOWS = 600
/** On a finer screen than this one point of the skin is enough for two of the picture, across and down: it is soft everywhere. */
const FINE_SCREEN = 1.4
/** And on any other while the brain turns, as long as the picture has not lost more of its points than this. */
const ROUGH = 0.55
/** Nothing of the brain is farther from its middle, with all that is around it. */
const REACH = 1.25
/** So many pixels around its own part each one knows of the skin: a neuron at the edge is hidden in both parts or in none. */
const BESIDE = 72

/** What there is to know for one picture. */
export type Sight = Omit<Frame, 'strokes'> & {
  bands: Float32Array
  sparks: Float32Array
  /** The widths of the bands are for a picture this many times as large. */
  fine: number
  /** The brain turns, and the next picture comes soon. */
  isRough: boolean
  /** 2: nothing has a corner. 1: it is turned by hand, and hardly anybody would see one. 0: so it is on a slow computer. */
  care: 0 | 1 | 2
  /** Two numbers each: a note that is lit just now, and how much. */
  glows: Float32Array
  /** The bodies of the neurons: those of the regions in their order, the accent, and what belongs to no region. */
  inks: Colour[]
}

/** Only what is drawn of the notes: a large vault has many more fibres. */
export type Dots = Omit<Neurons, 'brain'> & Record<'fibres' | 'bundles', { ends: Uint32Array; ways: Float32Array }> & { many: Uint32Array }

/** What a picture is made of. Whatever is left out is as it was the last time. */
export interface Order {
  shape?: Shape
  tints?: Uint8Array
  dots?: Dots
  /** Notes that are lit differently now, from this one on. */
  touched?: { from: number } & Pick<Neurons, 'life' | 'lit' | 'state'>
  sight: Sight
  /** Memory of a picture before, to be used again. */
  room?: ArrayBuffer
  /** Which part of the picture, from the top, and from where to where it goes: 0 is where the brain begins, and 1 where it ends. */
  part: readonly [number, number, number]
}

/** The part of the picture in which there is something. */
export interface Drawn {
  room: ArrayBuffer
  part: number
  left: number
  top: number
  width: number
  /** Those of its rows that are ready, from the first to before the last. */
  rows: [number, number]
  /** Of the whole picture. */
  whole: [number, number]
  /** Milliseconds it took. */
  took: number
}

/** Which parts of an arc: those the skin hides, and those that lie on it. */
const UNDER = 0
const OVER = 1

/** Colours are one number, as in the picture: from the highest 8 bits on how solid, blue, green, red. */
const RED_BLUE = 0xff00ff
const SOLID = 255 << 24
const WHITE = -1

const pack = (tone: readonly number[]): number => tone.reduce((all, one, k) => all | ((clamp(one, 0, 1) * 255 + 0.5) << (k * 8)), SOLID)

/** One colour over another, so much of 256 of it, as a whole number. Red and blue are worked out at once, and so are green and what is solid. */
function laid(below: number, one: number, a: number): number {
  const less = 256 - a
  return (((Math.imul(below & RED_BLUE, less) + Math.imul(one & RED_BLUE, a) + 0x800080) >>> 8) & RED_BLUE) | ((Math.imul((below >>> 8) & RED_BLUE, less) + Math.imul((one >>> 8) & RED_BLUE, a) + 0x800080) & ~RED_BLUE)
}
const blend = (below: number, one: number, much: number): number => laid(below, one, (much + 0.5) | 0)

type Puts = (on: Int32Array, o: number, one: number, much: number) => void
const over: Puts = (on, o, one, much) => {
  if (much >= 0.5) on[o] = blend(on[o]!, one, much)
}
/** Adds light: it never becomes brighter than white. */
const add: Puts = (on, o, one, much) => {
  const was = on[o]!
  let sum = 0
  for (let k = 0; k < 32; k += 8) {
    const old = (was >>> k) & 255
    sum |= (old + (((one >>> k) & 255) * much * (1 - old / 255)) / 256 + 0.5) << k
  }
  on[o] = sum
}

/** For each solidity, and in it for each colour that is as weak as that: how bright it is without the transparency. */
const WHOLE = Uint8Array.from({ length: 65536 }, (_, i) => Math.min(255, ((i & 255) * 255) / Math.max(1, i >> 8) + 0.5))

/** The colour between two. */
const mean = (one: number, two: number): number => (one & two) + (((one ^ two) >>> 1) & 0x7f7f7f7f)

/** What stands across both of these ways, of length 1. */
function across([a, b, c]: number[], [x, y, z]: number[]): number[] {
  const all = [b! * z! - c! * y!, c! * x! - a! * z!, a! * y! - b! * x!]
  const long = Math.hypot(...all)
  return all.map((one) => one / long)
}

/** The colours in a list whose other numbers may be of another kind. */
const coloursOf = ({ buffer, byteOffset, byteLength }: Float32Array | Uint8Array) => new Int32Array(buffer, byteOffset, byteLength / 4)

/** 256 numbers for 0 to 1. */
const table = (from: (part: number) => number): Float32Array => Float32Array.from({ length: 256 }, (_, i) => from(i / 255))
/** The light around a neuron, by the square of how far away it is: so there is no root for each of its points. */
const GLEAM = table((square) => Math.exp(square * -2.5) * (1 - Math.sqrt(square) * 0.6))
/** The light of what happens: how much, and how white. */
const SHINE = table((r) => (1 - r) * mix(0.31, 1, ease(0.3, 0.12, r)))
const PALE = table((r) => 90 * ease(0.25, 0.12, r))

/** The side of the small pictures of the arms of a neuron, as they are from far. From near each arm is drawn by itself. */
const STAR = 80
/** The arms from near, as what draws with a card has them. */
const LIMBS = Array.from({ length: KINDS }, (_, kind) => armsOf(kind + 1))
/** Points of the skin that one of its triangles gets when it is cut. */
const CUTS = ((FINEST + 1) * (FINEST + 2)) / 2

/** Numbers for each corner of the skin: where it is, how deep, and its colour, as weak as it is transparent. */
const SPOT = 7
/** Others: its place in the brain, the way out from there, and how much that goes to the eye. */
const FORM = 7

/** The triangles that were one before they were cut stand side by side in the list. They are a patch, and there are at least so many of these. */
const PATCHES = 3000
/** Then none is so large that a fold of it stands out farther from its three corners. */
const STANDS = 0.07

/** By day: the colour of the light, and of the valleys. */
const LAMP = [0.99, 0.96, 1.13]
const VALLEY = [0.72, 0.68, 0.84]
/** In the dark: how much of each colour comes back. */
const GLOW = [0.9, 0.93, 1.26]

/** What draws one brain, a part of it or all: each picture as it is ordered. */
export function flatDrawing(shape: Shape): (order: Order) => Drawn {
  let tints: Uint8Array = new Uint8Array(shape.count * 4)
  let dots: Dots | null = null
  const { round } = shape
  const faces = shape.levels.at(-1)!
  /** Triangles in a patch. */
  let patch = 1
  while (faces.length / 12 / patch > PATCHES) patch *= 4
  /** What is known of each point of the skin in this picture: nothing, where it is, or its colour too. */
  const known = new Uint8Array(shape.count)
  let rim: number[]
  /** The skin, and how deep it is there. */
  let flesh = new Int32Array(0)
  let deep = new Float32Array(0)
  /** Its points that cover only a part, each with what it becomes. */
  let soft = new Int32Array(0)
  const spot = new Float32Array((shape.count + CUTS) * SPOT)
  const form = new Float32Array(shape.count * FORM)
  /** The places by which a triangle is bent: its corners, a third of the way from each of them to each of the others, and its middle. */
  const bend = new Float64Array(30)
  /** How much of each of these is in each point of a triangle that is cut, and how much of its corners alone. */
  const parts = new Float64Array(CUTS * 13)
  const to = new Float32Array(6)
  /** How deep a triangle is, and its colour: where it begins, and how much more to the right and down. */
  const slopes = new Float64Array(15)
  /** Takes a place of the brain into this part of the picture: how far right it is, how far down, and how deep. */
  const lens = new Float64Array(12)
  /** The line that is drawn just now. Four numbers a point: x, y, how strong, and which part of an arc it is or how wide a branch. */
  const line1 = new Float32Array(2000)
  let way: Float32Array = line1
  const edges = new Float64Array(12)
  /** The first and the last row of the skin whose colour is seen, or is mixed into one that is. */
  const shows = new Int32Array(2)
  const stars = new Map<number, Uint8Array>()
  const fine = new Float32Array(FINE * 3)
  const seenWay = new Float32Array(WAY * 4)
  /** The arcs as they are in this picture: they are drawn in two goes. */
  const seenArcs: Float32Array[] = []
  /** What is asked for just now. The functions stay from one picture to the next: were they made anew for each, the browser would forget now and then how to do it quickly. */
  let sight: Sight
  let eye: Sight['eye']
  let light: boolean
  let dense: number
  let grow: number
  /** How much is seen of all that joins the notes. */
  let joins: number
  /** From near the neurons are what one came for, and the rest stands back. */
  let calm: number
  /** So many pixels of a screen that is not fine is a length of the brain's own measure. */
  let large: number
  /** Into how many a side each triangle of the skin is cut: 1 from far. */
  let cut: number
  let regions: number[]
  let base: number
  /** Each colour is already as weak as it is transparent, so that nothing has to be divided when more is put over it. */
  let picture: Int32Array
  let left: number
  let top: number
  let w: number
  /** The first and the last of its rows that are drawn. Beside them there is only skin, for it says what is hidden. */
  let low: number
  let high: number
  /** Each point of the skin is so many of the picture from the next. */
  let apart: number
  let row: number
  let lines: number

  /** Says to `lens` where this part of the picture begins. */
  function aim(): void {
    const { matrix } = eye
    for (let k = 0; k < 4; k++) {
      const far = (lens[8 + k] = matrix[k * 4 + 3]!)
      lens[k] = (matrix[k * 4]! * sight.width) / 2 + (sight.width / 2 - left - 0.5) * far
      lens[4 + k] = (matrix[k * 4 + 1]! * sight.height) / -2 + (sight.height / 2 - top - 0.5) * far
    }
  }

  /** Where a place of the brain is in this part of the picture, and how deep. */
  const place = (x: number, y: number, z: number, out = to, o = 0): void => {
    const far = lens[8]! * x + lens[9]! * y + lens[10]! * z + lens[11]!
    out[o] = (lens[0]! * x + lens[1]! * y + lens[2]! * z + lens[3]!) / far
    out[o + 1] = (lens[4]! * x + lens[5]! * y + lens[6]! * z + lens[7]!) / far
    out[o + 2] = far
  }

  /** How much this way goes to the eye from that place. It is longer than 1, by how far the eye is. */
  const toEye = (all: ArrayLike<number>, o: number, x: number, y: number, z: number): number => all[o]! * (eye.at[0] - x) + all[o + 1]! * (eye.at[1] - y) + all[o + 2]! * (eye.at[2] - z)

  /** One edge of what is filled. It is inside where this is not less than 0: so much more for each point to the right and down, and what it is at a place. */
  const edge = (k: number, right: number, down: number, x: number, y: number, there: number): void => {
    const side = right || 1e-9
    edges[k] = side
    edges[k + 1] = -down / side
    edges[k + 2] = x + (down * y - there) / side
  }

  /* ---- the skin ---- */

  /** Where a point of the skin is. */
  function put(i: number): void {
    const { breath, folded, little } = sight
    const j = i * ROUND
    const o = i * SPOT
    const f = i * FORM
    const sunk = breath * 0.006 - round[j + 3]! * folded
    for (let k = 0; k < 3; k++) form[f + k] = (round[j + k]! + round[j + 4 + k]! * sunk + (round[j + 7] === PART.little ? little[k]! : 0)) * grow
    place(form[f]!, form[f + 1]!, form[f + 2]!, spot, o)
    spot[o]! /= apart
    spot[o + 1]! /= apart
    known[i] = 1
  }

  /** What colour the light gives it. */
  function lights(i: number): void {
    const { folded, dim } = sight
    const [ex, ey, ez] = eye.at
    const [lx, ly, lz] = eye.lamp
    const [bx, by, bz] = eye.back
    const j = i * ROUND
    const o = i * SPOT
    const f = i * FORM
    known[i] = 2
    const x = form[f]!
    const y = form[f + 1]!
    const z = form[f + 2]!
    // The light falls as on the card.
    for (let k = 3; k < 6; k++) form[f + k] = mix(round[j + 1 + k]!, round[j + 5 + k]!, folded)
    const long = far(form, f + 3) || 1
    const nx = (form[f + 3]! /= long)
    const ny = (form[f + 4]! /= long)
    const nz = (form[f + 5]! /= long)
    const vx = ex - x
    const vy = ey - y
    const vz = ez - z
    const front = (form[f + 6] = (nx * vx + ny * vy + nz * vz) / Math.sqrt(vx * vx + vy * vy + vz * vz))
    const nv = 1 - clamp(front, 0, 1)
    const height1 = mix(0.6, round[j + 11]!, folded)
    const edge = nv * nv * Math.sqrt(nv)
    const crown = ease(-0.75, 0.55, height1)
    const day = 0.5 + 0.5 * (nx * lx + ny * ly + nz * lz)
    const depth = ease(-0.85, 0.75, x * bx + y * by + z * bz)
    const end = round[j + 7] === PART.stem ? ease(-1.05, -0.6, y / grow) * ease(-0.22, -0.5, y / grow) * (light ? 0.55 : 0.42) : 1
    let a: number
    if (light) {
      a = Math.min(1, mix(0.8, 0.56, crown) + edge * 0.4) * end * mix(0.8, 1, dim)
      for (let k = 0; k < 3; k++) {
        const own = tints[i * 4 + k]! * LAMP[k]!
        let one = mix(255, own, 0.74) * (0.72 + 0.38 * day)
        one = mix(one * mix(VALLEY[k]!, own / 255, 0.45), one, crown)
        one = mix(one, mix(rim[k]!, own * 0.55, 0.35), edge * 0.52)
        spot[o + 3 + k] = Math.min(255, mix(mix(one, 240, 0.38), one, depth)) * a
      }
    } else {
      a = Math.min(1, mix(0.74, 0.36, crown) + edge * 0.3) * end
      const all = mix(0.58, 1.08, depth) * mix(0.62, 1, dim) * mix(1, 0.62, calm) * end
      const mine = (0.03 + 0.52 * day * day * crown + 0.12 * ease(0.15, 0.95, height1) * day + 0.28 * edge) * all
      const rims = (0.42 * edge + 0.035 * (1 - crown)) * all
      // On the card the light is added. Here a point can only be as bright as it is solid. If it were not
      // solid enough each of the three colours would end at its own time, and blue would become grey.
      for (let k = 0; k < 3; k++) a = Math.max(a, (spot[o + 3 + k] = tints[i * 4 + k]! * GLOW[k]! * mine + rim[k]! * rims) / 255)
      for (let k = 0; k < 3; k++) spot[o + 3 + k]! /= Math.max(1, a)
    }
    spot[o + 6] = Math.min(1, a) * 255
  }

  /** The colours of three corners, those that are not known yet. */
  function lightAll(a: number, b: number, c: number): void {
    if (known[a] === 1) lights(a)
    if (known[b] === 1) lights(b)
    if (known[c] === 1) lights(c)
  }

  /** Whether nothing of a patch can be seen: it is beside this part of the picture, or quite on the other side, where the brain is before it. */
  function unseen(f: number): boolean {
    const out = [0, 0, 0, 0, 0]
    for (let k = f; k < f + patch * 2.25; k += Math.ceil(patch * 0.75)) {
      const i = faces[k]!
      if (known[i] === 0) put(i)
      const x = spot[i * SPOT]!
      const y = spot[i * SPOT + 1]!
      const more = (STANDS * grow * eye.scale) / spot[i * SPOT + 2]! / apart + 9
      if (x < -more) out[0]!++
      if (x > row + more) out[1]!++
      if (y < -more) out[2]!++
      if (y > lines + more) out[3]!++
      if (toEye(round, i * ROUND + 4, form[i * FORM]!, form[i * FORM + 1]!, form[i * FORM + 2]!) < -0.5 * eye.distance) out[4]!++
    }
    return out.includes(3)
  }

  /** Always all of its triangles: with fewer the fine folds of the little brain would be crumpled paper. */
  function skin(): void {
    known.fill(0)
    rim = sight.paint.rim.map((one) => one * 255)
    if (cut > 1) cutting()
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f]!
      if (f % (patch * 3) === 0 && round[a * ROUND + 7] !== PART.stem && unseen(f)) {
        f += patch * 3 - 3
        continue
      }
      if (known[a] === 0) put(a)
      const b = faces[f + 1]!
      const c = faces[f + 2]!
      if (known[b] === 0) put(b)
      if (known[c] === 0) put(c)
      if (cut === 1) triangle(a * SPOT, b * SPOT, c * SPOT, a, b, c)
      else bent(a, b, c)
    }
  }

  /** The same for each triangle: how it is cut. */
  function cutting(): void {
    for (let r = 0, o = 0; r <= cut; r++) {
      for (let q = 0; q <= r; q++, o += 13) {
        const w = [1 - r / cut, (r - q) / cut, q / cut]
        parts[o + 9] = 6 * w[0]! * w[1]! * w[2]!
        for (let k = 0; k < 3; k++) {
          const own = w[k]!
          parts[o + 10 + k] = own
          parts[o + k] = own * own * own
          for (let n = 0; n < 2; n++) parts[o + 3 + k * 2 + n] = 3 * own * own * w[(k + 1 + n) % 3]!
        }
      }
    }
  }

  /** How much a side of a triangle is bent whose ends turn that much to the eye. What is cut begins as flat as it was. */
  const bends = (one: number, two: number): number => ease(0.5, 0.25, Math.min(one, two)) * ease(PLAIN, PLAIN * 1.3, large)

  /** A triangle as many small ones, which are bent so that they go on without a corner where the next one begins. */
  function bent(a: number, b: number, c: number): void {
    const [ax, bx, cx] = [spot[a * SPOT]!, spot[b * SPOT]!, spot[c * SPOT]!]
    const [ay, by, cy] = [spot[a * SPOT + 1]!, spot[b * SPOT + 1]!, spot[c * SPOT + 1]!]
    // It is hardly larger than it was.
    if (Math.max(ax, bx, cx) < -9 || Math.min(ax, bx, cx) > row + 9 || Math.max(ay, by, cy) < -9 || Math.min(ay, by, cy) > lines + 9) return
    lightAll(a, b, c)
    const [af, bf, cf] = [form[a * FORM + 6]!, form[b * FORM + 6]!, form[c * FORM + 6]!]
    // One that looks away may still come forward a little where it is bent.
    if (af <= 0 && bf <= 0 && cf <= 0) return
    // Only where the skin turns away does one see that it is bent. Both that a side belongs to say the same of it, or there would be a gap between them.
    const [ab, bc, ca] = [bends(af, bf), bends(bf, cf), bends(cf, af)]
    if (ab + bc + ca === 0) return triangle(a * SPOT, b * SPOT, c * SPOT)
    for (let j = 27; j < 30; j++) bend[j] = 0
    for (let k = 0, o = 9; k < 3; k++) {
      const one = (k === 0 ? a : k === 1 ? b : c) * FORM
      for (let n = 0; n < 2; n++, o += 3) {
        const next = (k + 1 + n) % 3
        const two = (next === 0 ? a : next === 1 ? b : c) * FORM
        const side = k + next === 1 ? ab : k + next === 3 ? bc : ca
        let out = 0
        for (let j = 0; j < 3; j++) out += (form[two + j]! - form[one + j]!) * form[one + 3 + j]! * side
        for (let j = 0; j < 3; j++) {
          const own = (bend[k * 3 + j] = form[one + j]!)
          const third = (bend[o + j] = own + (form[two + j]! - own - out * form[one + 3 + j]!) / 3)
          bend[27 + j] = bend[27 + j]! + third / 4 - own / 12
        }
      }
    }
    const first = shape.count * SPOT
    const all = ((cut + 1) * (cut + 2)) / 2
    for (let i = first, o = 0; o < all * 13; i += SPOT, o += 13) {
      let x = 0
      let y = 0
      let z = 0
      for (let k = 0; k < 10; k++) {
        const own = parts[o + k]!
        x += own * bend[k * 3]!
        y += own * bend[k * 3 + 1]!
        z += own * bend[k * 3 + 2]!
      }
      place(x, y, z, spot, i)
      spot[i] = spot[i]! / apart
      spot[i + 1] = spot[i + 1]! / apart
      for (let k = 3; k < SPOT; k++) spot[i + k] = parts[o + 10]! * spot[a * SPOT + k]! + parts[o + 11]! * spot[b * SPOT + k]! + parts[o + 12]! * spot[c * SPOT + k]!
    }
    for (let r = 0, i = first; r < cut; r++) {
      const down = (r + 1) * SPOT
      for (let q = 0; q <= r; q++, i += SPOT) {
        triangle(i, i + down, i + down + SPOT)
        if (q < r) triangle(i, i + down + SPOT, i + SPOT)
      }
    }
  }

  /** Its corners in `spot`, and which points of the skin they are when their colour is not known yet. */
  function triangle(a: number, b: number, c: number, i = -1, j = -1, k = -1): void {
    const ax = spot[a]!
    const ay = spot[a + 1]!
    const bx = spot[b]! - ax
    const by = spot[b + 1]! - ay
    const cx = spot[c]! - ax
    const cy = spot[c + 1]! - ay
    const area = bx * cy - cx * by
    // Seen from behind.
    if (area >= 0) return
    // From the highest of its corners to the lowest.
    let t = a
    let m = b
    let l = c
    if (by < 0) [t, m] = [b, a]
    if (spot[l + 1]! < spot[m + 1]!) [m, l] = [l, m]
    if (spot[m + 1]! < spot[t + 1]!) [t, m] = [m, t]
    const ty = spot[t + 1]!
    const my = spot[m + 1]!
    const ly = spot[l + 1]!
    const first = Math.max(0, Math.ceil(ty))
    const last = Math.min(lines, Math.ceil(ly))
    if (first >= last) return
    // Beside its own rows this part only asks how deep the skin is.
    if (i >= 0 && first <= shows[1]! && last > shows[0]!) lightAll(i, j, k)
    const tx = spot[t]!
    const mx = spot[m]!
    const long = (spot[l]! - tx) / (ly - ty)
    const upper = (mx - tx) / (my - ty)
    const lower = (spot[l]! - mx) / (ly - my)
    // How much more of the second corner and of the third is in a point for each to the right and down.
    const br = cy / area
    const bd = -cx / area
    const cr = -by / area
    const cd = bx / area
    const x0 = Math.floor(tx)
    const p = x0 - ax
    const q = first - ay
    const bp = br * p + bd * q
    const cp = cr * p + cd * q
    for (let k = 0; k < 5; k++) {
      const own = spot[a + 2 + k]!
      const second = spot[b + 2 + k]! - own
      const third = spot[c + 2 + k]! - own
      slopes[k] = own + second * bp + third * cp
      slopes[5 + k] = second * br + third * cr
      slopes[10 + k] = second * bd + third * cd
    }
    // Two colours in one number, each with 8 bits behind the point.
    const two = (k: number, half = 0): number => (((slopes[k + 2]! * 256 + half) << 16) + ((slopes[k]! * 256 + half) | 0)) | 0
    let one = two(1, 128)
    let other = two(2, 128)
    let z = slopes[0]!
    const oneRight = two(6)
    const otherRight = two(7)
    const zRight = slopes[5]!
    const oneDown = two(11)
    const otherDown = two(12)
    const zDown = slopes[10]!
    const depths = deep
    const colours = flesh
    for (let y = first; y < last; y++, z += zDown, one = (one + oneDown) | 0, other = (other + otherDown) | 0) {
      const far = tx + (y - ty) * long
      const near = y < my ? tx + (y - ty) * upper : mx + (y - my) * lower
      const from = Math.max(0, Math.ceil(Math.min(far, near)))
      const right = from - x0
      let deepness = z + zRight * right
      let red = (one + Math.imul(oneRight, right)) | 0
      let green = (other + Math.imul(otherRight, right)) | 0
      for (let o = y * row + from, end = y * row + Math.min(row, Math.ceil(Math.max(far, near))); o < end; o++) {
        if (deepness < depths[o]!) {
          depths[o] = deepness
          colours[o] = ((red >>> 8) & RED_BLUE) | (green & ~RED_BLUE)
        }
        deepness += zRight
        red = (red + oneRight) | 0
        green = (green + otherRight) | 0
      }
    }
  }

  /**
   * An edge that is all or nothing would be stairs. Where something ends, at
   * the outside or before another fold, its last points cover only a part, and
   * what is behind it is seen beside them.
   */
  function soften(): void {
    const two = row * 2
    let n = 0
    for (let at = Math.max(2, shows[0]! + 2) * row, end = Math.min(lines - 2, shows[1]! - 1) * row; at < end; at += row) {
      // Not across the end of a row: from near the skin goes on to both sides of the picture.
      for (let i = at + 2; i < at + row - 2; i++) {
        const most = deep[i]! + JUMP
        if (most === Infinity || !(deep[i - 2]! > most || deep[i + 2]! > most || deep[i - two]! > most || deep[i + two]! > most)) continue
        let here = 0
        // Red and blue, and green and what is solid, of all that is behind it.
        let one = 0
        let other = 0
        for (let line = i - two; line <= i + two; line += row) {
          for (let k = line - 2; k <= line + 2; k++) {
            if (deep[k]! <= most) here++
            else {
              one += flesh[k]! & RED_BLUE
              other += (flesh[k]! >>> 8) & RED_BLUE
            }
          }
        }
        const many = 25 - here
        const behind = (((one >>> 16) / many) << 16) | ((one & 0xffff) / many) | (((other >>> 16) / many) << 24) | (((other & 0xffff) / many) << 8)
        soft[n++] = i
        // Two points inside a straight edge it is whole, and at the edge hardly there.
        soft[n++] = blend(behind, flesh[i]!, clamp(here / 12 - 1.02, 0, 1) * 256)
      }
    }
    for (; n > 0; n -= 2) flesh[soft[n - 2]!] = soft[n - 1]!
  }

  /** Lays the skin over what is in the brain. Between two of its points it is as the mean of both. */
  function cover(): void {
    const skin = flesh
    const all = picture
    const lie = (o: number, one: number): void => {
      // It is already as weak as it is transparent, and what is below it becomes so here.
      const below = all[o]!
      all[o] = below === 0 ? one : one + laid(below, 0, (one >>> 24) + 1)
    }
    for (let y = low; y <= high; y++) {
      const above = Math.floor(y / apart) * row
      const below = Math.ceil(y / apart) * row
      let next = mean(skin[above]!, skin[below]!)
      for (let i = 1, o = y * w; i < row; i++, o += apart) {
        const one = next
        next = mean(skin[above + i]!, skin[below + i]!)
        if ((one | next) === 0) continue
        if (one) lie(o, one)
        if (apart > 1) lie(o + 1, mean(one, next))
      }
    }
  }

  /** Whether the skin lies before this place. */
  function hidden(x: number, y: number, far: number): boolean {
    const i = Math.round(x / apart)
    const j = Math.round(y / apart)
    return i >= 0 && i < row && deep[j * row + i]! < far - BEHIND
  }

  /* ---- lines ---- */

  /** One point of a line. */
  function lay(n: number, at: ArrayLike<number>, o: number, more: number, strong: number): void {
    place(at[o]! * more, at[o + 1]! * more, at[o + 2]! * more)
    way[n * 4] = to[0]!
    way[n * 4 + 1] = to[1]!
    way[n * 4 + 2] = strong
  }

  /** The line in `way`, thin and faint, as one of thousands. Along the longer of its sides each of its parts begins where the one before ended. */
  function thread(count: number, wide: number, tone: number): void {
    const on = picture
    const weak = Math.min(1.7, wide) * 65536
    for (let o = 4; o < count * 4; o += 4) {
      // It goes along the rows, or is steep and goes along the columns: `u` along, and `v` across.
      const s = Math.abs(way[o]! - way[o - 4]!) < Math.abs(way[o + 1]! - way[o - 3]!) ? 1 : 0
      const p = way[o + s]! < way[o - 4 + s]! ? o : o - 4
      const q = o * 2 - 4 - p
      const u0 = way[p + s]!
      const u1 = way[q + s]!
      const v0 = way[p + 1 - s]!
      const v1 = way[q + 1 - s]!
      const rise = (v1 - v0) / (u1 - u0)
      // One row more on both sides: that belongs to the next part of the picture, and half of what is between them to this one.
      const least = s === 1 ? 0 : Math.max(0, low - 1)
      const most = s === 1 ? w - 1.01 : Math.min(on.length / w - 1.01, high + 1)
      const one = u0 + (least - v0) / rise
      const two = u0 + (most - v0) / rise
      const from = Math.ceil(Math.max(s === 1 ? low : 0, u0, Math.min(one, two)))
      const to = Math.min(s === 1 ? high : w - 1, Math.ceil(u1) - 1, Math.floor(Math.max(one, two)))
      if (!(from <= to)) continue
      // A steep line has more of its points in each row.
      const each = Math.sqrt(1 + rise * rise) * weak
      const a0 = way[p + 2]! * each
      const more = (way[q + 2]! * each - a0) / (u1 - u0)
      const su = s === 1 ? w : 1
      const sv = s === 1 ? 1 : w
      // In whole numbers it is much faster.
      const rises = (rise * 65536) | 0
      const mores = more | 0
      let v = ((v0 + (from - u0) * rise) * 65536) | 0
      let a = (a0 + (from - u0) * more + 128) | 0
      // Two points beside each other, and each has the more of it the nearer it is.
      for (let at = from * su, end = to * su; at <= end; at += su, v += rises, a += mores) {
        const second = Math.imul((v >>> 8) & 255, a) >>> 16
        const first = (a >>> 8) - second
        const o = at + Math.imul(v >> 16, sv)
        on[o] = laid(on[o]!, tone, first)
        on[o + sv] = laid(on[o + sv]!, tone, second)
      }
    }
  }

  /**
   * The line in `way`, with another one in its middle. Its parts meet in the middle of each bend and none of them
   * goes farther, so that where they meet there is neither a gap nor a dot. `only`: those parts of an arc, or all.
   * With `dark` it is a round branch instead, with light on its middle, and the last number of a point is how wide
   * it is to one side.
   */
  function line(count: number, wide: number, soft: number, narrow: number, thin: number, tone: number, only: number, puts = over, dark = 0): void {
    const on = picture
    const all = way
    const core = Math.max(1, narrow) / 2 + 0.5
    const strong = thin * Math.min(1, narrow)
    for (let o = 4; o < count * 4; o += 4) {
      const s0 = all[o - 2]!
      const s1 = all[o + 2]!
      const r0 = all[o - 1]!
      const r1 = all[o + 3]!
      if ((only >= 0 && r1 !== only) || s0 + s1 < 0.01) continue
      const reach = dark ? Math.max(r0, r1) + 0.5 : Math.max(1, wide) / 2 + 0.5
      const x0 = all[o - 4]!
      const y0 = all[o - 3]!
      const x1 = all[o]!
      const y1 = all[o + 1]!
      const first = Math.max(low, Math.ceil(Math.min(y0, y1) - reach))
      const last = Math.min(high, Math.max(y0, y1) + reach)
      const long = Math.hypot(x1 - x0, y1 - y0)
      if (first > last || long === 0) continue
      const dx = (x1 - x0) / long
      const dy = (y1 - y0) / long
      // The two sides, and where it meets the part before and the one after.
      edge(0, -dy, dx, x0, y0, reach)
      edge(3, dy, -dx, x0, y0, reach)
      const before = Math.max(0, o - 8)
      const after = Math.min(count * 4 - 4, o + 4)
      edge(6, x1 - all[before]!, y1 - all[before + 1]!, x0, y0, 0)
      edge(9, x0 - all[after]!, y0 - all[after + 1]!, x1, y1, 0)
      for (let y = first; y <= last; y++) {
        let from = 0
        let to = w - 1
        for (let k = 0; k < 12; k += 3) {
          const x = edges[k + 1]! * y + edges[k + 2]!
          if (edges[k]! > 0) from = Math.max(from, x)
          else to = Math.min(to, x)
        }
        for (let x = Math.ceil(from); x <= to; x++) {
          const away = Math.abs((y - y0) * dx - (x - x0) * dy)
          const part = clamp(((x - x0) * dx + (y - y0) * dy) / long, 0, 1)
          const seen = mix(s0, s1, part) * 256
          if (dark) {
            const half = mix(r0, r1, part)
            over(on, y * w + x, blend(dark, tone, 256 * Math.sqrt(Math.max(0, 1 - (away * away) / half / half))), seen * clamp(half + 0.5 - away, 0, 1))
          } else {
            const a = soft * clamp(reach - away, 0, 1)
            const c = strong * clamp(core - away, 0, 1)
            puts(on, y * w + x, tone, (a + c - a * c) * seen)
          }
        }
      }
    }
  }

  /**
   * The fibre in `way` once more, without corners: along the same curve as on
   * the card (`rounder`), with more points only where that is seen to leave the
   * straight way. Says how many there are now: none of one that is not in the picture.
   */
  function curve(count: number): number {
    const all = count * 4
    let above = Infinity
    let below = -Infinity
    for (let o = 0; o < all; o += 4) {
      const y = (seenWay[o + 1] = way[o + 1]!)
      if (y < above) above = y
      if (y > below) below = y
      seenWay[o] = way[o]!
      seenWay[o + 2] = way[o + 2]!
    }
    // In a bend it goes a little farther than its points.
    const more = 1 + (below - above) / 8
    if (below < low - more || above > high + more) return 0
    const least = 16 * LEAVES[sight.care]!
    let to = 4
    for (let c = 4; c < all; c += 4) {
      const b = c - 4
      const a = b > 0 ? b - 4 : b
      const d = c + 4 < all ? c + 4 : c
      const bx = seenWay[b]!
      const by = seenWay[b + 1]!
      const cx = seenWay[c]!
      const cy = seenWay[c + 1]!
      const ax = seenWay[a]!
      const ay = seenWay[a + 1]!
      const dx = seenWay[d]!
      const dy = seenWay[d + 1]!
      // A sixteenth of this is how far its middle is beside the straight way, and so it goes no farther than that out of the picture.
      const beside = Math.max(Math.abs(bx + cx - ax - dx), Math.abs(by + cy - ay - dy))
      if (beside > least && Math.max(by, cy) + beside > low && Math.min(by, cy) - beside < high && Math.max(bx, cx) + beside > 0 && Math.min(bx, cx) - beside < w) {
        const parts = Math.min(BENDS, Math.ceil(Math.sqrt(beside / least)))
        const more = seenWay[c + 2]! - seenWay[b + 2]!
        for (let part = 1; part < parts; part++, to += 4) {
          const t = part / parts
          way[to] = bx + 0.5 * t * (cx - ax + t * (2 * ax - 5 * bx + 4 * cx - dx + t * (3 * (bx - cx) + dx - ax)))
          way[to + 1] = by + 0.5 * t * (cy - ay + t * (2 * ay - 5 * by + 4 * cy - dy + t * (3 * (by - cy) + dy - ay)))
          way[to + 2] = seenWay[b + 2]! + more * t
        }
      }
      way[to] = cx
      way[to + 1] = cy
      way[to + 2] = seenWay[c + 2]!
      to += 4
    }
    return to / 4
  }

  function fibres({ fibres: { ends, ways }, region }: Dots): void {
    const lines = ends.length / 2
    const toneOf = (line: number): number => regions[region[ends[line * 2]!]!] ?? base
    const weak = clamp((1000 / Math.max(1, lines)) ** 0.6, 0.12, 1) * (light ? 0.3 : 0.34) * (sight.strong ? 0.5 : 1) * joins * (1 - 0.5 * calm)
    const wide = Math.max(0.8, 0.8 * dense)
    const each = large > FROM_NEAR ? 1 : EVERY
    for (let line = 0; line < lines; line++) {
      let n = 0
      for (let i = 0; i < WAY; i += each) lay(n++, ways, (line * WAY + i) * 3, grow, weak)
      thread(each > 1 && lines > CROWD ? n : curve(n), wide, toneOf(line))
    }
    if (sight.still) return
    // The slow glow goes along the same fibres as on the card.
    for (let line = 0; line < lines; line += Math.ceil(lines / MOST_GLOWS)) {
      const seed = (Math.imul(line * 7 + 1, 0x9e3779b1) >>> 16) / 65536
      const far = ((sight.time / (90 + 50 * ((seed * 7.31) % 1)) + seed * 13.7) % 1) * 14 - 0.2
      if (far > 1.2) continue
      const at = (seed * 57.3) % 1 < 0.5 ? far : 1 - far
      for (let i = 0; i < WAY; i++) lay(i, ways, (line * WAY + i) * 3, grow, 0.3 * Math.exp(-(((i / (WAY - 1) - at) / 0.1) ** 2)) * joins)
      thread(curve(WAY), 1.2 * dense, blend(toneOf(line), WHITE, 50))
    }
  }

  /** What goes from one folder to another, each a soft band and a thin line in it: only the parts that the skin hides, or those that lie on it. */
  function arcs({ bundles: { ends, ways }, many }: Dots, which: number): void {
    const part = joins * mix(0.3, 1, ease(0.55, 1, (eye.distance * sight.height) / eye.scale / 2))
    many.forEach((notes, k) => {
      way = seenArcs[k] ??= new Float32Array(FINE * 4)
      if (which === UNDER) {
        rounder(ways, k * WAY * 3, WAY, FINER, fine)
        let before = OVER
        for (let i = 0; i < FINE; i++) {
          // It begins and ends softly, and not as a band that is cut off.
          lay(i, fine, i * 3, grow, part * Math.min(1, i / FINER, (FINE - 1 - i) / FINER))
          const here = hidden(to[0]!, to[1]!, to[2]!) ? UNDER : OVER
          way[i * 4 + 3] = Math.min(here, before)
          before = here
        }
      }
      const wide = Math.min(26 * dense, (clamp(0.0052 * Math.sqrt(notes), 0.007, 0.05) * eye.scale * grow) / eye.distance)
      line(FINE, Math.max(2 * dense, wide * 1.6), 0.13, Math.max(dense, wide * 0.3), 0.42, regions[ends[k * 2]!] ?? base, which)
    })
    way = line1
  }

  /* ---- the neurons ---- */

  /** Does something for each point that is not farther than this from a place: how far away it is, to the right and down. */
  function around(cx: number, cy: number, far: number, what: (o: number, away: number, right: number, down: number) => void): void {
    for (let j = Math.max(low, Math.ceil(cy - far)); j <= Math.min(high, cy + far); j++) {
      const half = Math.sqrt(far * far - (j - cy) * (j - cy))
      for (let i = Math.max(0, Math.ceil(cx - half)), end = Math.min(w - 1, cx + half); i <= end; i++) what(j * w + i, Math.sqrt((i - cx) * (i - cx) + (j - cy) * (j - cy)), i - cx, j - cy)
    }
  }

  /** The light of what happens. In the dark it is added to what is there. */
  function shine(x: number, y: number, far: number, tone: number, strong: number, puts = light ? over : add): void {
    around(x, y, far, (o, away) => {
      const at = ((away / far) * 255) | 0
      puts(picture, o, light ? tone : blend(tone, WHITE, PALE[at]!), strong * SHINE[at]! * 256)
    })
  }

  /** From which size on, in pixels, a neuron begins to be a cell. Where there would be too many all of them do so later. */
  function cellsFrom({ at, up, count }: Dots): number {
    let many = 0
    for (let o = 0; o < count * 4; o += 4) {
      const [x, y, z] = [at[o]! * grow, at[o + 1]! * grow, at[o + 2]! * grow]
      if (toEye(up, o, x, y, z) < 0) continue
      // In the whole picture, for each of its parts has to say the same.
      place(x, y, z)
      if (Math.abs((to[0]! + left) / sight.width - 0.5) < 0.5 && Math.abs((to[1]! + top) / sight.height - 0.5) < 0.5 && bodyOf((at[o + 3]! * eye.scale) / to[2]! / dense) > CELL) many++
    }
    return CELL * Math.max(1, Math.sqrt(many / MOST_CELLS))
  }

  const far = (all: Float32Array, o: number): number => Math.hypot(all[o]!, all[o + 1]!, all[o + 2]!)

  function neurons(dots: Dots): void {
    const { at, from, up, life, lit, state, region, count } = dots
    const isCrowd = count > CROWD
    const many = regions.length
    const tones = [...regions, pack(sight.paint.accent), base]
    const inks = sight.inks.map(pack)
    const whose = coloursOf(lit)
    const bright = new Float32Array(count)
    const { glows, time, glide, dim } = sight
    const crowd = mix(0.6, 1, clamp(Math.sqrt(900 / count), 0.22, 1))
    const least = cellsFrom(dots)
    for (let k = 0; k < glows.length; k += 2) bright[glows[k]!] = glows[k + 1]!
    for (let i = 0; i < count; i++) {
      const o = i * 4
      const born = ease(life[i * 2]!, life[i * 2]! + 1.3, time)
      const there = born * (1 - ease(life[i * 2 + 1]!, life[i * 2 + 1]! + 1.5, time))
      if (there < 0.01) continue
      // On its way from one place to another it goes around the brain, not through it.
      let x = mix(from[o]!, at[o]!, glide)
      let y = mix(from[o + 1]!, at[o + 1]!, glide)
      let z = mix(from[o + 2]!, at[o + 2]!, glide)
      const more = glide < 1 ? grow * mix(1, mix(far(from, o), far(at, o), glide) / (Math.hypot(x, y, z) || 1), 0.85) : grow
      x *= more
      y *= more
      z *= more
      place(x, y, z)
      const [px, py, deep] = [to[0]!, to[1]!, to[2]!]
      const plain = bodyOf((mix(from[o + 3]!, at[o + 3]!, glide) * eye.scale) / deep / dense)
      // It is never larger than this, with its light and its arms.
      const most = Math.max(plain * 16, 9) * dense
      if (py < low - most || py > high + most || px < -most || px > w + most) continue
      const isBehind = hidden(px, py, deep)
      const glow = Math.min(1, bright[i]!)
      const marked = state[o + 2]!
      const isPlain = isCrowd && glow === 0 && marked === 0
      // One of thousands on the far side adds nothing one could see.
      if (isBehind && isPlain) continue
      const front = toEye(up, o, x, y, z) / deep
      const facing = ease(-0.35, 0.35, front) * (isBehind ? 0.15 : 1)
      // How much of a cell it is. One that is as large as that need not grow much to be seen.
      const near = ease(least, least * 2, plain) * there
      const size = plain * dense * (1 + mix(1.1, 0.25, near) * glow + 0.4 * marked) * mix(0.75, 1, facing) * there * (1 + 0.5 * Math.sin(Math.PI * born))
      const seen = 256 * clamp(there * mix(0.3, 1, facing) * mix(dim, 1, Math.max(glow, marked)), 0, 1)
      const own = marked > 0.5 && state[o + 3] === 1 ? many : Math.min(region[i]!, many + 1)
      const who = whose[i]! | SOLID
      const wide = Math.max(size * 3, 8 * dense) * 1.05
      const shines = glow * mix(0.45, 1, facing)
      // Light alone is lost on skin that is bright itself. Below it lies the colour of who is there.
      if (glow > 0 && !light) shine(px, py, wide, who, shines * 0.55, over)
      const ink = blend(inks[own]!, who, glow * 256)
      const seed = up[o + 3]!
      const star = size > 5.7 * dense && near < 1 ? starOf(1 + (Math.floor(seed * 97) % 5)) : null
      const reach = size * 4
      if (near > 0 && !isBehind && px > -reach && px < w + reach && py > low - reach && py < high + reach) {
        // Its own right, up and out: around the way out it is turned by its own number.
        const out = [up[o]!, up[o + 1]!, up[o + 2]!]
        const first = across(out, Math.abs(out[1]!) < 0.9 ? [0, 1, 0] : [1, 0, 0])
        const second = across(out, first)
        const [c, s] = [Math.cos(seed * 6.2832), Math.sin(seed * 6.2832)]
        const body = (size * deep) / eye.scale / 2
        const ways = [first.map((one, k) => (one * c + second[k]! * s) * body), first.map((one, k) => (second[k]! * c - one * s) * body), out.map((one) => one * body)]
        limbs(LIMBS[Math.floor(((seed * 91.7) % 1) * KINDS)]!, [x, y, z], ways, crowd, size / 2, ink, (seen / 256) * near)
      }
      neuron(px, py, size, tones[own]!, ink, glow, seen, star, isPlain && !star, near, seed)
      if (glow > 0) shine(px, py, wide, who, shines)
    }
  }

  /** The arms of one neuron as they are from near. `ways` are its right, its up and its out, as long as its body is wide to one side. */
  function limbs(points: number[], middle: number[], ways: number[][], crowd: number, body: number, ink: number, strong: number): void {
    const dark = blend(SOLID, ink, light ? 184 : 108)
    const pale = light ? ink : blend(ink, WHITE, 80)
    const at = [0, 0, 0]
    let n = 0
    for (let i = 0; i < points.length; i += 8) {
      const [a, b, c, thick] = [points[i]!, points[i + 1]!, points[i + 2]!, points[i + 3]!]
      const square = a * a + b * b
      const more = mix(crowd, 1, Math.exp(-Math.sqrt(square)))
      for (let j = 0; j < 3; j++) at[j] = middle[j]! + (ways[0]![j]! * a + ways[1]![j]! * b + ways[2]![j]! * (c - 0.035 * square)) * more
      const wide = thick * body
      lay(n, at, 0, 1, 0)
      // Thinner than a point it becomes fainter instead. What goes down behind a fold is not seen.
      way[n * 4 + 2] = hidden(to[0]!, to[1]!, to[2]!) ? 0 : strong * Math.min(1, wide / 0.55 / dense)
      way[n * 4 + 3] = Math.max(wide, 0.55 * dense)
      // Each piece begins and ends with no thickness.
      if (++n === 1 || thick > 0) continue
      line(n, 0, 0, 0, 0, pale, -1, over, dark)
      n = 0
    }
  }

  /** What one sees in a cell: its skin catches the light at the edge, and in it is a heart, and something in that. The place is in parts of the body, `far` from the middle. */
  function cell(x: number, y: number, far: number, ink: number): number {
    const z = Math.sqrt(Math.max(0, 1 - far * far))
    const day = Math.max(0, 0.72 * z - 0.42 * x - 0.55 * y)
    const heart = ease(0.52, 0.4, Math.hypot(x - 0.1, y - 0.06))
    const seed = ease(0.24, 0.12, Math.hypot(x - 0.02, y + 0.02))
    if (light) return blend(blend(ink, WHITE, 256 * (0.26 + 0.3 * day)), blend(SOLID, ink, 180), 256 * Math.max((1 - z) ** 1.6, heart / 2, seed))
    const pale = blend(ink, WHITE, 82)
    const skin = blend(blend(SOLID, ink, 256 * Math.min(1, 0.52 + 0.5 * day)), pale, 140 * (1 - z) * (1 - z))
    return blend(blend(skin, blend(SOLID, pale, 256 * Math.min(1, 0.8 + 0.3 * day)), 256 * heart), WHITE, 190 * seed)
  }

  /** One neuron: light around it, arms, and a round body that becomes a cell the nearer it is. In the light of somebody it has their colour. */
  function neuron(cx: number, cy: number, size: number, tone: number, ink: number, glow: number, seen: number, arms: Uint8Array | null, isSmall: boolean, near: number, seed: number): void {
    const on = picture
    const body = Math.max(0.7, size * 0.51) + 0.5
    const far = Math.max(body, size * (isSmall ? 1.5 : 1.8))
    const part = 255 / far / far
    const gleam = (light ? 0.2 : 0.26) * (isSmall ? 0.6 : 1) * seen
    // The arms are of the same stuff as the body. Their picture is as wide as six of it.
    const limb = blend(ink, WHITE, light ? 0 : 38)
    const strong = ((light ? 0.6 : 0.5) * seen * (1 - near)) / 255
    if (arms) {
      const line = Math.sqrt(arms.length / 2)
      const mid = (line - 1) / 2
      const each = mid / 3 / size
      const most = size * 2.9
      const end = Math.min(w - 1, cx + most)
      for (let j = Math.max(low, Math.ceil(cy - most)); j <= Math.min(high, cy + most); j++) {
        const v = (j - cy) * each + mid
        const first = (v | 0) * line
        const down = v - (v | 0)
        for (let i = Math.max(0, Math.ceil(cx - most)); i <= end; i++) {
          const u = (i - cx) * each + mid
          const at = first + (u | 0)
          const right = u - (u | 0)
          const none = arms[line * line + at]!
          if (none) i += Math.ceil((none - right) / each) - 1
          else over(on, j * w + i, limb, strong * mix(mix(arms[at]!, arms[at + 1]!, right), mix(arms[at + line]!, arms[at + line + 1]!, right), down))
        }
      }
    }
    for (let j = Math.max(low, Math.ceil(cy - far)); j <= Math.min(high, cy + far); j++) {
      const down = (j - cy) * (j - cy)
      const half = Math.sqrt(far * far - down)
      for (let i = Math.max(0, Math.ceil(cx - half)), end = Math.min(w - 1, cx + half); i <= end; i++) {
        const o = j * w + i
        const square = (i - cx) * (i - cx) + down
        over(on, o, tone, gleam * GLEAM[(square * part) | 0]!)
        if (square >= body * body * (1 + 0.3 * near)) continue
        let away = Math.sqrt(square)
        let own = light ? ink : blend(ink, WHITE, 256 * mix(0.15 * (1 - glow), 1, 0.75 * Math.max(0, 1 - away / size / 0.42)))
        if (near > 0) {
          // None is quite round.
          const turn = Math.atan2(j - cy, i - cx)
          away *= 1 + near * (0.07 * Math.sin(turn * 3 + seed * 40) + 0.05 * Math.sin(turn * 5 + seed * 90))
          if (away >= body) continue
          own = blend(own, cell((i - cx) / body, (j - cy) / body, away / body, ink), 256 * near)
        }
        over(on, o, own, Math.min(1, body - away) * seen)
      }
    }
  }

  /** The picture of the arms, made once. */
  function starOf(kind: number): Uint8Array {
    const old = stars.get(kind)
    if (old) return old
    const line = STAR + 1
    const all = new Uint8Array(line * line * 2)
    stars.set(kind, all)
    const mid = STAR / 2
    const random = (k: number) => {
      const x = Math.sin(k * 12.99 + kind * 78.2) * 43758.5
      return x - Math.floor(x)
    }
    const arm = (x: number, y: number, way: number, long: number, thin: number, forks: number): void => {
      const bend = way + (random(way * 3 + forks) - 0.5) * 0.7
      const [ex, ey] = [x + Math.cos(bend) * long, y + Math.sin(bend) * long]
      for (let t = 0; t <= 1; t += 0.5 / long) {
        const px = mix(mix(x, x + Math.cos(way) * long * 0.5, t), mix(x + Math.cos(way) * long * 0.5, ex, t), t)
        const py = mix(mix(y, y + Math.sin(way) * long * 0.5, t), mix(y + Math.sin(way) * long * 0.5, ey, t), t)
        for (let j = Math.floor(py - thin); j <= py + thin + 1; j++) {
          for (let i = Math.floor(px - thin); i <= px + thin + 1; i++) all[j * line + i] = Math.max(all[j * line + i]!, clamp(thin / 2 + 0.5 - Math.hypot(i - px, j - py), 0, 1) * 255)
        }
      }
      if (forks === 0) return
      arm(ex, ey, bend - 0.42, long * 0.72, thin * 0.62, forks - 1)
      arm(ex, ey, bend + 0.38, long * 0.66, thin * 0.62, forks - 1)
    }
    for (let k = 0; k < 7; k++) arm(mid, mid, ((k + random(k) * 0.6) / 7) * Math.PI * 2, mid * (0.22 + 0.15 * random(k + 9)), STAR * 0.02, 2)
    // Most of it is empty: how many of its points one after another add nothing.
    for (let i = line * STAR - 2; i >= 0; i--) all[line * line + i] = all[i]! | all[i + 1]! | all[i + line]! | all[i + line + 1]! ? 0 : Math.min(255, all[line * line + i + 1]! + 1)
    return all
  }

  /* ---- what is made anew in every frame ---- */

  /** A ring, or the part of one from `turn` on: a thin line, and a soft one below it. */
  function ring(x: number, y: number, size: number, tone: number, strong: number, turn: number): void {
    const soft = Math.max(4 * dense, size * 0.3125) / 2 + 0.5
    const thin = ((sight.strong ? 3 : 1.7) * dense) / 2 + 0.5
    around(x, y, size + soft, (o, far, right, down) => {
      let away = Math.abs(far - size)
      if (away > soft) return
      const past = (Math.atan2(down, right) - turn) / Math.PI / 2 + 2
      // Beside the arc: how far it is to the nearer of its ends.
      if (turn >= 0 && past % 1 > 0.775) away = Math.min(...[turn, turn + Math.PI * 1.55].map((at) => Math.hypot(Math.cos(at) * size - right, Math.sin(at) * size - down)))
      const below = 0.22 * strong * clamp(soft - away, 0, 1)
      over(picture, o, tone, 256 * (below + strong * clamp(thin - away, 0, 1) * (1 - below)))
    })
  }

  function strokes(): void {
    const { bands, sparks } = sight
    const tones = coloursOf(bands)
    // Two corners a point. Where a band ends, the next one begins with a corner that is not seen.
    let n = 0
    for (let o = 0; o < bands.length; o += BAND_SIZE) {
      if (bands[o + 3] !== -1) continue
      // The first corner of each band stands there twice, and the last one is on the other side.
      if (bands[o + BAND_SIZE + 3] !== -1) lay(n++, bands, o, 1, (tones[o + 8]! >>> 24) / 255)
      if (bands[o + BAND_SIZE * 2 + 3] !== -1 && n > 0) {
        const wide = bands[o + 7]! * 1.3 * sight.fine
        line(n, wide, 0, wide, 1, tones[o + 8]! | SOLID, -1, light ? over : add)
        n = 0
      }
    }
    const colours = coloursOf(sparks)
    for (let o = 0; o < sparks.length; o += SPARK_SIZE) {
      place(sparks[o]!, sparks[o + 1]!, sparks[o + 2]!)
      const [x, y] = [to[0]!, to[1]!]
      const r = Math.max(1, (sparks[o + 3]! * eye.scale) / to[2]! / 2)
      const tone = colours[o + 4]! | SOLID
      const strong = (colours[o + 4]! >>> 24) / 255
      const kind = sparks[o + 5]!
      if (kind < RING) shine(x, y, r, tone, strong * 0.9)
      else ring(x, y, r * 0.8, tone, strong, kind < ARC ? -1 : (kind - ARC) * Math.PI * 2)
    }
  }

  /** A canvas wants each colour as bright as it is, and how transparent it is beside it. */
  function finish(): void {
    const all = picture
    for (let i = low * w, end = (high + 1) * w; i < end; i++) {
      const one = all[i]!
      // Nothing, or all of it.
      if (one === 0 || one >>> 24 === 255) continue
      const solid = (one >>> 16) & 0xff00
      all[i] = (one & SOLID) | (WHOLE[solid | ((one >>> 16) & 255)]! << 16) | (WHOLE[solid | ((one >>> 8) & 255)]! << 8) | WHOLE[solid | (one & 255)]!
    }
  }

  return (order) => {
    const begun = performance.now()
    const { touched, room, part: [part, begins, ends] } = order
    if (order.tints) tints = order.tints
    if (order.dots) dots = order.dots
    if (dots && touched) {
      dots.life.set(touched.life, touched.from * 2)
      dots.lit.set(touched.lit, touched.from * 4)
      dots.state.set(touched.state, touched.from * 4)
    }
    sight = order.sight
    const { width, height, paint, dim } = sight
    eye = sight.eye
    light = paint.light
    dense = sight.dense
    grow = sight.grow
    joins = sight.grown * mix(0.25, 1, dim) * sight.glide
    calm = 1 - ease(0.2, 0.55, (eye.distance * height) / eye.scale / 2)
    // As on the card: so that a corner stands out by less than half a pixel.
    large = eye.scale / eye.distance / dense
    cut = large < PLAIN ? 1 : Math.min([1, 2, FINEST][sight.care]!, Math.ceil(Math.sqrt(large / 300)))
    regions = paint.regions.map(pack)
    base = pack(paint.base)

    // What is empty around the brain is left out: with it, bringing the picture onto the screen would take far longer.
    left = top = -0.5
    aim()
    place(0, 0, 0)
    const by = (REACH * grow * eye.scale) / Math.sqrt(to[2]! ** 2 - (REACH * grow) ** 2)
    const seen = (middle: number, most: number) => [Math.floor(clamp(middle - by, 0, most - 2)), Math.ceil(clamp(middle + by, 2, most))] as const
    const [from, right] = seen(to[0]!, width)
    const [above, below] = seen(to[1]!, height)
    const rows = below - above
    const first = Math.round(rows * begins)
    const last = Math.max(first + 1, Math.round(rows * ends))
    const more = Math.round(BESIDE * dense)
    // The points of the skin are at the same places in each part.
    const before = Math.max(0, first - more) & -2
    const h = Math.min(rows, last + more) - before
    left = from
    top = above + before
    aim()
    w = (right - left + 1) & -2
    low = first - before
    high = last - before - 1
    const size = w * h
    picture = new Int32Array(room && room.byteLength >= size * 4 ? room : new ArrayBuffer(size * 4), 0, size).fill(0)
    apart = dense > (sight.isRough ? ROUGH : FINE_SCREEN) ? 2 : 1
    row = Math.ceil(w / apart) + 1
    lines = Math.ceil(h / apart) + 1
    if (deep.length < row * lines) {
      deep = new Float32Array(row * lines)
      flesh = new Int32Array(row * lines)
      soft = new Int32Array(row * lines * 2)
    }
    shows[0] = Math.floor(low / apart) - 2
    shows[1] = Math.ceil(high / apart) + 2
    deep.fill(Infinity)
    flesh.fill(0)

    // First the skin, for it says what is hidden. But it is laid over what is in the brain.
    skin()
    soften()
    if (dots) {
      fibres(dots)
      arcs(dots, UNDER)
    }
    cover()
    if (dots) {
      arcs(dots, OVER)
      neurons(dots)
    }
    strokes()
    finish()
    return { room: picture.buffer as ArrayBuffer, part, left, top, width: w, rows: [low, high + 1], whole: [width, height], took: performance.now() - begun }
  }
}

/** Hears what is to be drawn. The first order brings the shape, and it stays here. */
export function drawer(tell: (drawn: Drawn, hand: ArrayBuffer[]) => void): (order: Order) => void {
  let draw: ReturnType<typeof flatDrawing> | null = null
  return (order) => {
    if (order.shape) draw = flatDrawing(order.shape)
    const drawn = draw!(order)
    tell(drawn, [drawn.room])
  }
}

const scope = globalThis as unknown as { document?: unknown; onmessage: ((event: MessageEvent<Order>) => void) | null; postMessage(message: Drawn, hand: ArrayBuffer[]): void }
if (scope.document === undefined) {
  const hear = drawer(scope.postMessage)
  scope.onmessage = ({ data }) => hear(data)
}
