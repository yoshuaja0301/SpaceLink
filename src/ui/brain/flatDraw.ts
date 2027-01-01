/**
 * SpaceLink — the neurons without a graphics card: every point of the picture
 * is worked out here, one by one, with the same sums that the card does. This
 * runs beside the page, in up to three workers that each draw a part of the
 * rows.
 *
 * What is far from where one looks is soft, and what is soft needs few points:
 * so it is drawn on coarser sheets, each half as fine as the next, which are
 * laid smoothly below the sharp one. That is as good to look at, and many times
 * less work.
 */
import { ARM_SAID, BUNDLE, CORD_SAID, PIECE, WAY } from '../../core/brain/known'
import { clamp, lengthOf, lerp, smooth } from '../../core/brain/numbers'
import type { Brain } from '../../core/brain/places'
import { PULL, SHIFT, bent } from '../../core/brain/pull'
import type { Twig } from '../../core/brain/twigs'
import { BLUR, CORNERS, HALO, LINK, LIT, MEANT, STATE, strengthOf } from './picture'
import type { Colour, Frame, Route, Run, Spark } from './picture'

/** What is drawn of a network. */
export type Lines = Pick<Brain, 'arms' | 'cords'>

/** A run, but its way is only named: that is told once. */
export type Going = Omit<Run, 'route'> & { id: number }

/** What is new in one picture. */
export interface Sight extends Pick<Frame, 'width' | 'height' | 'dense' | 'time' | 'still' | 'sway' | 'tones' | 'shifts' | 'pulls' | 'pulled' | 'shown' | 'grown' | 'dim' | 'strong' | 'spots' | 'under' | 'sparks'> {
  matrix: Float32Array
  /** Where one looks from. */
  at: Frame['eye']['at']
  scale: number
  /** How deep it is where it is sharp, and how fast what is behind that grows faint. */
  focus: number
  fades: number
  light: boolean
  accent: Colour
  /** `Seen`, and only what is used of its list. */
  list: Int32Array
  cells: number
  twigs: Frame['seen']['twigs']
  links: Going[]
  runs: Going[]
  /** Another picture follows at once: small bends may be left out. */
  isRough: boolean
}

/** What one that draws is told. All but the last three only when it is new. */
export interface Order {
  lines?: Lines
  /** The network before, and the row in which its regions begin. Null: it is gone. */
  before?: { lines: Lines; row: number } | null
  own?: Float32Array
  now?: Float32Array
  /** The arms of all kinds of neurons. */
  twigs?: readonly (readonly Twig[])[]
  state?: Float32Array
  touched?: { from: number; state: Float32Array }
  ways?: Route[]
  /** Those that were told before are not needed any more. */
  forgets?: boolean
  sight: Sight
  /** Room for the picture, from the one before. */
  room?: ArrayBuffer
  /** Which part of the picture this is, and where it begins and ends: 0 at the top, 1 below. */
  part: [k: number, begins: number, ends: number]
}

export interface Drawn {
  room: ArrayBuffer
  part: number
  width: number
  /** The first of its rows, and how many. */
  top: number
  rows: number
  /** Milliseconds it took. */
  took: number
}

/** From so many points of softness on, every second one of them is enough, then every fourth, and every eighth. */
const SOFT = [2.2, 5.5, 11]
/** And from so many on for a round light, that far out. */
const HALOS_SOFT = [30, 70, 150, 300]
/** Points between two corners of a line, about: nobody sees more of them. */
const CORNER = 6
const CORNER_ROUGH = 9

const RED_BLUE = 0xff00ff
const HALF = 0x800080

/** A sine from a list: many are needed, and none of them exactly. */
const TURN = 8192
const SINE = Float32Array.from({ length: TURN }, (_, i) => Math.sin((i / TURN) * 2 * Math.PI))
const sine = (x: number): number => SINE[(x * (TURN / 2 / Math.PI)) & (TURN - 1)]!
const cosine = (x: number): number => sine(x + Math.PI / 2)

/** Soft light by the square of how far out it is, 0 to 1. */
const HALOS = 1024
const HALO_AT = Float32Array.from({ length: HALOS + 2 }, (_, i) => {
  const far = Math.min(1, i / HALOS)
  return (Math.exp(-5 * far) * 0.8 + Math.exp(-40 * far) * 0.5) * (1 - Math.sqrt(far))
})
/** And that around a light that runs, by how far it is for its width. */
const SHINE = Float32Array.from({ length: 258 }, (_, i) => Math.exp(-((i / 64) ** 2) * 0.9))

const byte = (one: number): number => (one <= 0 ? 0 : one >= 1 ? 255 : (one * 255 + 0.5) | 0)
/** Red and blue in one number: so two are done with one sum. Green goes with how solid it is. */
const redBlue = (r: number, b: number): number => (byte(b) << 16) | byte(r)

/**
 * Lays a colour on what is there. `a` of 256 is how solid it is, `c` is that times how bright it is here, and `less` how
 * much is seen of what was there. No sum can become more than 255: what is laid down is never brighter than it is solid.
 */
const shaded = (below: number, rb: number, green: number, a: number, c: number, less = 256 - a): number =>
  (((Math.imul(below & RED_BLUE, less) + Math.imul(rb, c) + HALF) >>> 8) & RED_BLUE) |
  ((Math.imul((below >>> 8) & RED_BLUE, less) + Math.imul(green, c) + Math.imul(0xff0000, a) + HALF) & ~RED_BLUE)

/** Two numbers of 0 to 510 beside each other: what is more than 255 becomes 255. */
const full = (two: number): number => {
  const over = two & 0x1000100
  return (two | (over - (over >>> 8))) & RED_BLUE
}
/** The same where light is added: that may be brighter than it is solid. `rb` and `ga` are what comes on it already. */
const shone = (below: number, rb: number, ga: number, less: number): number =>
  full((((Math.imul(below & RED_BLUE, less) + HALF) >>> 8) & RED_BLUE) + rb) | (full((((Math.imul((below >>> 8) & RED_BLUE, less) + HALF) >>> 8) & RED_BLUE) + ga) << 8)

/** `smooth` from 0 to 1. */
const ramp = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))

/** Something to draw on. A sheet that is not the sharp one has one point for `each` times as many, and a little more than the picture around it. */
interface Sheet {
  each: number
  all: Int32Array
  w: number
  h: number
  /** Where its first point is, in points of its own size. */
  left: number
  top: number
  /** From where to where there is something in each row. */
  from: Int32Array
  till: Int32Array
}
/** The sharp sheet. Before it are the coarser ones for what is behind, the coarsest first, and after it those for what is near. */
const SHARP = 4
const SHEETS = 8
/** More cells than there will ever be. */
const MANY = 2 ** 20
const newSheets = (): Sheet[] =>
  Array.from({ length: SHEETS }, (_, k) => ({ each: 1 << Math.abs(k - SHARP), all: new Int32Array(0), w: 0, h: 0, left: 0, top: 0, from: new Int32Array(0), till: new Int32Array(0) }))
/** On which sheet something belongs that is so soft where it is sharpest. */
const sheetFor = (soft: number, isNear: boolean, from = SOFT): number => {
  let k = 0
  while (soft >= from[k]!) k++
  return isNear ? SHARP + Math.min(k, SHEETS - 1 - SHARP) : SHARP - k
}

/** How far the ends of the arms of a neuron move by themselves, for a body of size 1. */
const WAVE = 0.66

/** Around each arm: the middle of it, and how far it goes from there. */
function balls({ arms: { count, line } }: Lines): Float32Array {
  const all = new Float32Array(count * 4)
  for (let k = 0; k < count; k++) {
    const o = k * PIECE * 4
    for (let j = 0; j < 3; j++) all[k * 4 + j] = (line[o + j]! + line[o + (PIECE - 1) * 4 + j]!) / 2
    for (let i = o; i < o + PIECE * 4; i += 4) all[k * 4 + 3] = Math.max(all[k * 4 + 3]!, lengthOf(line[i]! - all[k * 4]!, line[i + 1]! - all[k * 4 + 1]!, line[i + 2]! - all[k * 4 + 2]!) + line[i + 3]!)
  }
  return all
}

/** How a line is drawn: whole, in sheaths, or as light. */
const ROUND = 0
const SHEATHS = 1
const SHINES = 2
/** The length of one sheath of a bundle. */
const SHEATH = 0.078
/** From so many points of half its thickness on, a line is round. */
const ROUNDS = 2
/** The light comes from above, and a little from the left. */
const LAMP_X = -0.55
const LAMP_Y = 0.84

/** A network that is drawn, the row in which its regions begin, and on which sheet each of its lines is. */
interface Net {
  lines: Lines
  row: number
  balls: Float32Array
  arms: Uint8Array
  cords: Uint8Array
}
const netOf = (lines: Lines, row: number): Net => ({ lines, row, balls: balls(lines), arms: new Uint8Array(lines.arms.count), cords: new Uint8Array(lines.cords.count) })

/** Hears what is to be drawn. What it was told once stays here. */
export function drawer(tell: (drawn: Drawn, hand: ArrayBuffer[]) => void): (order: Order) => void {
  const sheets = newSheets()
  let twigs: NonNullable<Order['twigs']> = []
  /** The network of now, and the one before it. */
  const nets: [Net | null, Net | null] = [null, null]
  let own: Float32Array = new Float32Array(0)
  let state = own
  let places = own
  const ways = new Map<number, Route>()

  let sight: Sight
  let { all, from: starts, till: stops, w, h, each, left, top } = sheets[SHARP]!
  let [now, light, dense, dim, thin, faintest] = [0, false, 1, 1, 0.42, 0.1]

  /* ---- where something is ---- */

  /** What came out last: x and y in points, and how deep. */
  const to = new Float64Array(3)
  const at = [0, 0, 0]
  /** Puts a place on the picture, that is shifted and bent already: it floats, and is seen from where one looks. */
  function see(x: number, y: number, z: number): void {
    const { sway, matrix: m, width, height } = sight
    if (sway !== 0) {
      const a = x + sway * (sine(y * 1.7 + now * 0.43) + 0.5 * sine(z * 2.3 - now * 0.31))
      const b = y + sway * (sine(x * 1.5 + now * 0.37 + 1) + 0.5 * sine(z * 1.9 + now * 0.29))
      z += sway * sine(x * 1.3 - now * 0.33 + 2)
      x = a
      y = b
    }
    const deep = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!
    to[0] = (((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / deep) * 0.5 + 0.5) * width
    to[1] = (0.5 - ((m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / deep) * 0.5) * height
    to[2] = deep
  }
  /** The same for a place that belongs to the row `f`, and by `part` to `g`. `at` is where it is in the network. */
  function put(x: number, y: number, z: number, f: number, g: number, part: number, isBent: boolean): void {
    const { shifts, pulls, pulled } = sight
    const a = f * SHIFT
    const b = g * SHIFT
    const size = lerp(shifts[a + 3]!, shifts[b + 3]!, part)
    x = x * size + lerp(shifts[a]!, shifts[b]!, part)
    y = y * size + lerp(shifts[a + 1]!, shifts[b + 1]!, part)
    z = z * size + lerp(shifts[a + 2]!, shifts[b + 2]!, part)
    at[0] = x
    at[1] = y
    at[2] = z
    if (isBent) bent(at, pulls, pulled)
    see(at[0]!, at[1]!, at[2]!)
  }
  /**
   * The same for a place on a line, that has `many` points from the one with the number `first` on: `u` is how far along
   * it that is, 0 to 1. Gives the fourth number there, and that is also how much it belongs to `g` if nobody says so.
   */
  function putOn(line: Float32Array, first: number, many: number, u: number, f: number, g: number, isBent: boolean, part?: number): number {
    const i = Math.min(many - 2, Math.floor(u * (many - 1)))
    const t = u * (many - 1) - i
    const o = (first + i) * 4
    const fourth = lerp(line[o + 3]!, line[o + 7]!, t)
    put(lerp(line[o]!, line[o + 4]!, t), lerp(line[o + 1]!, line[o + 5]!, t), lerp(line[o + 2]!, line[o + 6]!, t), f, g, part ?? fourth, isBent)
    return fourth
  }

  /** What is far is fainter, and what is very near to the eye goes out of the way. */
  const seenAt = (deep: number): number => Math.max(deep > sight.focus ? Math.exp((sight.focus - deep) / sight.fades) : 1, faintest) * smooth(0.16, 0.55, deep / sight.focus)
  /** How soft it is, in points. */
  const blurAt = (deep: number): number => Math.min((Math.abs(deep - sight.focus) / deep) * BLUR, BLUR) * dense
  /** Something soft covers more, and each point of it less. */
  const thins = (r: number, blur: number): number => (r + 0.45) / (r + blur * 0.95 + 0.45)
  /** The same for one place of something. */
  const sheetOf = (blur: number, deep: number): number => sheetFor(blur / dense, deep < sight.focus)

  function useSheet(k: number): void {
    ;({ all, from: starts, till: stops, w, h, each, left, top } = sheets[k]!)
  }

  /** Something is drawn around here, so far out. Gives where that is on the sheet, and from where to where its columns and its rows go. */
  function box(x: number, y: number, reach: number): [x: number, y: number, x0: number, x1: number, y0: number, y1: number] {
    const cx = x / each - 0.5 - left
    const cy = y / each - 0.5 - top
    const r = reach / each
    const x0 = Math.max(0, Math.ceil(cx - r))
    const x1 = Math.min(w - 1, Math.floor(cx + r))
    const y0 = Math.max(0, Math.ceil(cy - r))
    const y1 = x0 > x1 ? -1 : Math.min(h - 1, Math.floor(cy + r))
    for (let y = y0; y <= y1; y++) {
      if (x0 < starts[y]!) starts[y] = x0
      if (x1 > stops[y]!) stops[y] = x1
    }
    return [cx, cy, x0, x1, y0, y1]
  }

  /* ---- lines ---- */

  /** The points of the line that is drawn now, in points of the sheet: where, how thick, how soft, how solid, and how far along it that is. */
  const row = (): Float64Array => new Float64Array(WAY)
  const X = row()
  const Y = row()
  const R = row()
  const S = row()
  const A = row()
  const L = row()
  /** How far each is from the first, in points of the sheet. */
  const D = row()
  /** From each to the next: the direction, how far, and the colour. */
  const U = row()
  const V = row()
  const N = row()
  const RB = row()
  const GA = row()
  /** How bright a colour may become before one of its parts is more than there is. */
  const CAP = row()
  /**
   * The colour from one corner to the next: from `a` to `b` by `part`, so bright, and with so much white. `i` and `j`: in
   * a list of many colours, where they are.
   */
  function dye(k: number, a: ArrayLike<number>, b: ArrayLike<number>, part: number, bright: number, white: number, i = 0, j = i): void {
    const red = lerp(a[i]!, b[j]!, part) * bright + white
    const green = lerp(a[i + 1]!, b[j + 1]!, part) * bright + white
    const blue = lerp(a[i + 2]!, b[j + 2]!, part) * bright + white
    RB[k] = redBlue(red, blue)
    GA[k] = byte(green)
    CAP[k] = 1 / Math.max(0.01, Math.min(1, Math.max(red, green, blue)))
  }
  /** The same for an arm or a bundle, from the row `f` to `g`: by day it is a little pale, in the dark so bright, and a glow of 0 to 1 goes along it. */
  function ink(k: number, f: number, g: number, part: number, glow: number, bright: number, more: number, pale: number): void {
    const white = light ? pale * (1 - glow) : 0
    dye(k, sight.tones, sight.tones, part, light ? 1 - white : bright + more * glow, white, f * 3, g * 3)
  }
  /** What goes along a line slowly, 0 to 1, so far away from its brightest place. */
  const glowOf = (away: number): number => (sight.still ? 0 : Math.exp(-away * away))
  /** Of a line in sheaths, in points of the sheet: the length of one, of half of one without the gap, and how much of them is seen. */
  let piece = 1
  let sheath = 0
  let sheathed = 1
  /** Which end of a line is round: none, the first (-1), or the corner with this number, its last. */
  let tip = 0
  /** Of a line that shines. */
  let isLit = false
  let glowing: Colour = [0, 0, 0]

  function corner(k: number, r: number, blur: number, solid: number): void {
    X[k] = to[0]! / each - 0.5 - left
    Y[k] = to[1]! / each - 0.5 - top
    R[k] = r / each
    S[k] = (0.62 + blur) / each
    A[k] = solid * thins(r, blur)
  }

  /**
   * Draws the line through the first `n` corners. Each piece ends where the next one begins, on the line that halves
   * the bend: so no point is drawn twice, and none is left out.
   */
  function stroke(n: number, how: number, more = 0): void {
    for (let k = 0; k < n - 1; k++) {
      const x = X[k + 1]! - X[k]!
      const y = Y[k + 1]! - Y[k]!
      const long = Math.sqrt(x * x + y * y)
      N[k] = long
      D[k + 1] = D[k]! + long
      U[k] = long > 1e-6 ? x / long : k ? U[k - 1]! : 1
      V[k] = long > 1e-6 ? y / long : k ? V[k - 1]! : 0
    }
    let tx = U[0]!
    let ty = V[0]!
    for (let k = 0; k < n - 1; k++) {
      let nx = U[k]!
      let ny = V[k]!
      let isFold = false
      if (k < n - 2) {
        nx += U[k + 1]!
        ny += V[k + 1]!
        // It goes back on itself: there each piece has an end of its own.
        isFold = nx * U[k]! + ny * V[k]! < 0.15
        if (isFold) {
          nx = U[k]!
          ny = V[k]!
        }
      }
      if (N[k]! > 1e-6) segment(k, tx, ty, nx, ny, how, more)
      tx = isFold ? U[k + 1]! : nx
      ty = isFold ? V[k + 1]! : ny
    }
  }

  /** From where to where each row of a piece goes. */
  let spans = new Int32Array(0)
  function segment(k: number, tx: number, ty: number, nx: number, ny: number, how: number, more: number): void {
    const ax = X[k]!
    const ay = Y[k]!
    const bx = X[k + 1]!
    const by = Y[k + 1]!
    const ux = U[k]!
    const uy = V[k]!
    const wide = Math.max(R[k]! + S[k]!, R[k + 1]! + S[k + 1]!) + more
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by) - wide))
    const y1 = Math.min(h - 1, Math.floor(Math.max(ay, by) + wide))
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx) - wide))
    const x1 = Math.min(w - 1, Math.floor(Math.max(ax, bx) + wide))
    if (y0 > y1 || x0 > x1) return
    if (spans.length < h * 2) spans = new Int32Array(h * 2)
    const span = spans
    // How far each of the four sides goes to the side in one row. One that lies flat leans so much that a row is on one side of it or on the other.
    const leans = (x: number, y: number): number => x / (y > -1e-5 && y < 1e-5 ? 1e-5 : y)
    const lean = leans(ux, uy)
    const half = Math.abs(leans(wide, uy))
    const slope = leans(ty, tx)
    const slopes = leans(ny, nx)
    for (let y = y0; y <= y1; y++) {
      const mid = ax + (y - ay) * lean
      const begins = ax - (y - ay) * slope
      const ends = bx - (y - by) * slopes
      // What lies on the border of two pieces belongs to one of them.
      const from = Math.max(x0, Math.ceil(mid - half), tx > -1e-5 ? Math.ceil(begins) : 0, nx > -1e-5 ? 0 : Math.floor(ends) + 1)
      const till = Math.min(x1, Math.floor(mid + half), tx > -1e-5 ? x1 : Math.floor(begins), nx > -1e-5 ? Math.ceil(ends) - 1 : x1)
      span[y * 2] = from
      span[y * 2 + 1] = till
      if (from > till) continue
      if (from < starts[y]!) starts[y] = from
      if (till > stops[y]!) stops[y] = till
    }
    if (how === SHINES) return shines(k, y0, y1)
    // The light goes smoothly from one piece to the next.
    const lamp = (x: number, y: number): number => -(y * LAMP_X + x * LAMP_Y) / Math.sqrt(x * x + y * y)
    solids(k, y0, y1, lamp(tx, ty), lamp(nx, ny), how === SHEATHS)
  }

  /** A line that is round where it is thick, with the light from above. In sheaths it has gaps, and a thread goes through them. */
  function solids(k: number, y0: number, y1: number, lamp: number, then: number, isSheathed: boolean): void {
    const ax = X[k]!
    const ay = Y[k]!
    const ux = U[k]!
    const uy = V[k]!
    const long = N[k]!
    const rb = RB[k]!
    const green = GA[k]!
    const cap = CAP[k]!
    const on = ux / long
    const r0 = R[k]!
    const rs = R[k + 1]! - r0
    const a0 = A[k]! * 256
    const as = A[k + 1]! * 256 - a0
    const p0 = L[k]!
    const ps = L[k + 1]! - p0
    const sharp = 1 / (S[k]! + S[k + 1]!)
    const thick = (r0 + rs / 2) * each
    const much = smooth(ROUNDS, 5, thick)
    const least = 1 + much * ((light ? 0.8 : 0.5) - 1)
    const front = much * (light ? 0.26 : 0.5)
    const side = much * (light ? 0.1 : 0.3) * lamp
    const sides = much * (light ? 0.1 : 0.3) * then - side
    const soft = each / 2 / sharp - 0.62
    const thread = (thins(thick * 0.34, soft) / thins(thick, soft)) * 0.55
    // How far this piece is from the end that is round.
    const [gone, goes] = tip < 0 ? [D[k]!, long] : [D[tip]! - D[k]!, -long]
    const isTip = tip !== 0 && Math.min(gone, gone + goes) < Math.max(r0, r0 + rs)
    const pic = all
    const span = spans
    for (let y = y0; y <= y1; y++) {
      const from = span[y * 2]!
      const many = span[y * 2 + 1]! - from
      if (many < 0) continue
      let beside = (y - ay) * ux - (from - ax) * uy
      let part = ((from - ax) * ux + (y - ay) * uy) / long
      let r = r0 + rs * part
      let solid = a0 + as * part
      // How far beside it is for how wide it is there. In one row of so short a piece that goes evenly.
      let x = beside / r
      const next = many > 0 ? ((beside - uy * many) / (r + rs * on * many) - x) / many : 0
      const up = side + sides * (part + (on * many) / 2)
      for (let o = y * w + from, last = o + many; o <= last; o++, beside -= uy, part += on, r += rs * on, solid += as * on, x += next) {
        let away = beside < 0 ? -beside : beside
        if (isTip) {
          const over = r - gone - goes * part
          if (over > 0) away = Math.sqrt(away * away + over * over)
        }
        const q = (away - r) * sharp + 0.5
        if (q >= 1) continue
        let cover = q <= 0 ? 1 : 1 - q * q * (3 - 2 * q)
        if (isSheathed) {
          const p = p0 + ps * part
          const gap = Math.abs(p - Math.floor(p) - 0.5) * piece + Math.max(0, away - r * 0.35) * 0.7
          cover = Math.max(cover * (1 - sheathed * ramp((gap - sheath) * sharp + 0.5)), thread * (1 - ramp((away - r * 0.34) * sharp + 0.5)))
        }
        cover *= solid
        const a = (cover + 0.5) | 0
        if (a <= 0) continue
        let shade = 1
        if (much > 0) shade = Math.min(cap, least + (x * x < 1 ? front * Math.sqrt(1 - x * x) + up * x : x < 0 ? -up : up))
        pic[o] = shaded(pic[o]!, rb, green, a, (cover * shade + 0.5) | 0)
      }
    }
  }

  /** A light in short square pieces, as a computer sends, and the glow around it. `L` says how far along it is in pieces, and `S` how far behind its head, 0 to 1. */
  function shines(k: number, y0: number, y1: number): void {
    const ax = X[k]!
    const ay = Y[k]!
    const ux = U[k]!
    const uy = V[k]!
    const long = N[k]!
    const on = ux / long
    const [red, green, blue] = glowing as [number, number, number]
    const a0 = A[k]!
    const s0 = S[k]!
    const p0 = L[k]!
    const as = A[k + 1]! - a0
    const ss = S[k + 1]! - s0
    const ps = L[k + 1]! - p0
    const r = (R[k]! + R[k + 1]!) / 2
    const soft = 1 / (r + (light ? 5 : 13) * dense)
    const glows = 64 / ((isLit ? 5 : 7.5) * dense)
    const box = piece * 0.34
    const pic = all
    const span = spans
    for (let y = y0; y <= y1; y++) {
      const from = span[y * 2]!
      let beside = (y - ay) * ux - (from - ax) * uy
      let part = ((from - ax) * ux + (y - ay) * uy) / long
      for (let o = y * w + from, last = y * w + span[y * 2 + 1]!; o <= last; o++, beside -= uy, part += on) {
        const away = beside < 0 ? -beside : beside
        const far = away * soft
        if (far >= 1) continue
        const p = p0 + ps * part
        const x = Math.abs((p - Math.floor(p) - 0.36) * piece)
        const inside = clamp(0.5 + (box - x) / 1.6, 0, 1) * clamp(0.5 + (r - away) / 1.4, 0, 1)
        const thread = clamp(0.5 + (r * 0.42 - away) / 1.4, 0, 1)
        const lies = isLit ? Math.max(thread * 0.72, inside * 0.9) : Math.max(inside, thread * 0.55)
        const halo = SHINE[Math.min(257, (away * glows) | 0)]! * (far < 0.7 ? 1 : 1 - ramp((far - 0.7) / 0.3))
        // How far behind the head: there it is white, and it grows faint towards the end.
        const gone = clamp(1 - (s0 + ss * part), 0, 1)
        const strong = isLit ? 0.85 : gone * Math.sqrt(gone)
        const white = isLit ? 0.12 : gone ** 9 * 0.85 + 0.06
        const seen = a0 + as * part
        if (light) {
          const a = Math.max(lies * lerp(strong, 1, 0.35 * gone), halo * 0.13 * strong) * seen
          const much = Math.min(256, (a * 256 + 0.5) | 0)
          const deep = 1 - 0.14 * white
          if (much > 0) pic[o] = shaded(pic[o]!, redBlue(red * deep, blue * deep), byte(green * deep), much, much)
          continue
        }
        const a = lies * strong * seen
        const glow = halo * strong * strong * (isLit ? 0.2 : 0.34) * seen
        if (a + glow < 0.002) continue
        const one = a * (1 - white) + glow
        const two = a * white
        const rb = redBlue(red * one + two, blue * one + two)
        const ga = (byte(a) << 16) | byte(green * one + two)
        pic[o] = isLit ? most(pic[o]!, rb, ga) : shone(pic[o]!, rb, ga, 256 - ((a * 256) | 0))
      }
    }
  }
  /** Of what is there and what comes on it, the brighter: ways that lie on each other do not become brighter for it. */
  const most = (below: number, rb: number, ga: number): number =>
    Math.max(below & 255, rb & 255) | (Math.max((below >>> 8) & 255, ga & 255) << 8) | (Math.max((below >>> 16) & 255, rb >>> 16) << 16) | (Math.max(below >>> 24, ga >>> 16) << 24)

  /* ---- arms, and what goes from folder to folder ---- */

  /** 255 where an arm is not in this part of the picture, and 128 more where something pulls at it. */
  function sortArms({ lines: { arms }, balls: ball, arms: into, row }: Net): void {
    const { shifts, pulls, pulled, width, scale, focus } = sight
    const here = sheets[SHARP]!
    for (let k = 0; k < arms.count; k++) {
      into[k] = 255
      const r = row + arms.said[k * ARM_SAID]!
      put(ball[k * 4]!, ball[k * 4 + 1]!, ball[k * 4 + 2]!, r, r, 0, false)
      let far = ball[k * 4 + 3]! * shifts[r * SHIFT + 3]! + sight.sway * 1.9
      let isBent = 0
      for (let i = 0; i < pulled * PULL; i += PULL) {
        if (lengthOf(pulls[i]! - at[0]!, pulls[i + 1]! - at[1]!, pulls[i + 2]! - at[2]!) - far >= pulls[i + 3]!) continue
        isBent = 128
        far += lengthOf(pulls[i + 4]!, pulls[i + 5]!, pulls[i + 6]!) + pulls[i + 7]! * pulls[i + 3]!
      }
      const [px, py, deep] = to as unknown as [number, number, number]
      if (deep + far < focus * 0.17) continue
      const nearest = Math.max(deep - far, focus * 0.1)
      if (deep - far > focus * 0.1) {
        const more = (far * scale) / nearest + blurAt(nearest) + blurAt(deep + far) + 2
        if (px + more < 0 || px - more > width || py + more < here.top || py - more > here.top + here.h) continue
      }
      into[k] = sheetOf(deep - far > focus ? blurAt(deep - far) : deep + far < focus ? blurAt(deep + far) : 0, deep) | isBent
    }
  }

  /** The arms of the folders that belong on this sheet. A slow glow goes along each, at a time of its own, towards the body. */
  function drawArms({ lines: { arms }, balls: ball, arms: on, row }: Net, sheet: number, shown: number): void {
    const { shifts, scale, grown, focus } = sight
    const { said, line } = arms
    const corners = (sight.isRough ? CORNER_ROUGH : CORNER) * each
    for (let k = 0; k < arms.count; k++) {
      if ((on[k]! & 127) !== sheet) continue
      const o = k * ARM_SAID
      const r = row + said[o]!
      const begins = said[o + 1]!
      const ends = said[o + 2]!
      const phase = said[o + 3]!
      // At the beginning they grow out of the body.
      const till = grown >= 1 ? 1 : Math.min(1, (grown * 1.15 - begins) / Math.max(1e-3, ends - begins))
      if (till <= 0) continue
      const size = shifts[r * SHIFT + 3]! * scale
      put(ball[k * 4]!, ball[k * 4 + 1]!, ball[k * 4 + 2]!, r, r, 0, false)
      const many = clamp(Math.ceil((ball[k * 4 + 3]! * 2 * size) / Math.max(to[2]!, focus * 0.1) / corners), 1, PIECE - 1)
      let isOut = false
      for (let i = 0; i <= many; i++) {
        const u = (i / many) * till
        const thick = putOn(line, k * PIECE, PIECE, u, r, r, on[k]! > 127)
        const depth = to[2]!
        if (depth < focus * 0.1) isOut = true
        const px = (thick * size * (grown < 1 ? Math.min(1, (till - u) * (PIECE - 1) * 0.4) : 1)) / depth
        corner(i, Math.max(px, thin), blurAt(depth), seenAt(depth) * Math.min(1, px / thin) * shown * dim * (light ? 1 : 0.95))
      }
      if (isOut) continue
      const turn = 10 + 4 * ((phase * 7.31) % 1)
      const crest = 1.45 - 2.4 * ((now / turn + phase) % 1)
      for (let i = 0; i < many; i++) ink(i, r, r, 0, glowOf((lerp(begins, ends, ((i + 0.5) / many) * till) - crest) / 0.16), 0.74, 0.5, 0.16)
      // It begins round, inside the one that it leaves.
      tip = -1
      stroke(many + 1, ROUND)
      tip = 0
    }
  }

  /** The bundles between folders: thin threads in sheaths, one short piece after the other, as the long fibres of nerves have. */
  function drawCords({ lines: { cords }, cords: on, row }: Net, sheet: number, shown: number): void {
    const { scale, grown, pulled, focus } = sight
    const { said, line } = cords
    const much = shown * dim * smooth(0.6, 1, grown) * (light ? 0.9 : 0.92)
    if (much <= 0) return
    for (let n = 0; n < cords.count; n++) {
      if (on[n] !== sheet) continue
      const o = n * CORD_SAID
      const f = row + said[o]!
      const g = row + said[o + 1]!
      const seen = said[o + 2]!
      const long = said[o + 3]!
      const phase = said[o + 4]!
      let nearest = Infinity
      let blur = Infinity
      for (let i = 0; i < BUNDLE; i++) {
        const part = i / (BUNDLE - 1)
        const thick = putOn(line, n * BUNDLE, BUNDLE, part, f, g, pulled > 0, part)
        const depth = to[2]!
        const px = (thick * scale) / depth
        const soft = blurAt(depth)
        blur = Math.min(blur, soft)
        nearest = Math.min(nearest, depth)
        corner(i, Math.max(px, thin), soft, seenAt(depth) * Math.min(1, px / thin) * seen * much)
        L[i] = (part * long) / SHEATH
      }
      if (nearest < focus * 0.1) continue
      const turn = 9 + 5 * ((phase * 5.7) % 1)
      const goes = -0.3 + 1.6 * ((now / turn + phase) % 1)
      const crest = phase > 0.5 ? 1 - goes : goes
      for (let i = 0; i < BUNDLE - 1; i++) {
        const part = (i + 0.5) / (BUNDLE - 1)
        ink(i, f, g, smooth(0.15, 0.85, part), glowOf((part - crest) / 0.09), 0.92, 0.55, 0.22)
      }
      const size = scale / focus
      piece = (SHEATH * size) / each
      sheath = piece / 2 - Math.max(dense, 0.0065 * size) / each
      // Where it is soft the sheaths are one line.
      sheathed = smooth(26, 6, (blur / dense) * 4)
      stroke(BUNDLE, SHEATHS)
    }
  }

  /* ---- cells ---- */

  /** The cells of this part of the picture, the farthest first, and on which sheet the arms of each are. */
  let cells = new Float64Array(0)
  let twigsOn = new Uint8Array(0)
  function sortCells(): void {
    const { list, cells: count, spots } = sight
    const here = sheets[SHARP]!
    twigsOn = new Uint8Array(spots.length / 4).fill(255)
    cells = new Float64Array(count)
    let n = 0
    for (let k = 0; k < count; k++) {
      const i = list[k]!
      const y = spots[i * 4 + 1]! * dense
      const deep = spots[i * 4 + 2]!
      const blur = blurAt(deep)
      const edge = spots[i * 4 + 3]! * dense * 9 + blur + 3
      if (y + edge < here.top || y - edge > here.top + here.h) continue
      twigsOn[i] = sheetOf(blur, deep)
      // Numbers alone are sorted many times faster than by asking which of two is before the other: so each has in it how deep it is, and whose that is.
      cells[n++] = Math.round(deep * (state[i * STATE + 7]! > MEANT ? 1e2 : 1e5)) * MANY + i
    }
    cells = cells.subarray(0, n).sort().reverse()
  }

  /** The colours of a cell, and what light is on it. */
  const tone: Colour = [0, 0, 0]
  const lit: Colour = [0, 0, 0]
  /** How bright the light on it is now, how far out in its arms, how much of it stays, and how much is seen of the cell. */
  let shining = 0
  let front = 0
  let stays = 0
  let bright = 1
  function look(i: number): void {
    const { tones, accent, still } = sight
    const o = i * STATE
    const row = own[i * 4 + 1]! * 3
    // First how old it is. One that shines already in its arms is not let out into them again.
    front = now - state[o]!
    shining = Math.min(1, state[o + 2]! * strengthOf(front, Math.abs(state[o + 1]!), still))
    front = state[o + 1]! < 0 ? 9 : front * 1.5
    stays = state[o + 7]!
    for (let j = 0; j < 3; j++) {
      tone[j] = tones[row + j]!
      lit[j] = stays > 0 ? lerp(accent[j]!, state[o + 4 + j]!, shining) : state[o + 4 + j]!
    }
    bright = Math.max(dim, state[o + 3]!, Math.min(1, shining * 1.4))
  }

  /** The arms of a small neuron. Each is turned in its own way, spread a little towards who looks, and moves softly. */
  function drawTwigs(i: number, all: readonly Twig[]): void {
    const { at: eye, scale, spots, still, focus, isRough, strong } = sight
    const deep = spots[i * 4 + 2]!
    const half = spots[i * 4 + 3]! * dense
    if (deep < focus * 0.16) return
    look(i)
    const me = i * 4
    const size = places[me + 3]!
    const u = own[i * 4]! * 2 * Math.PI
    const v = ((own[i * 4]! * 57.31) % 1) * 1.4 - 0.7
    const cu = Math.cos(u)
    const su = Math.sin(u)
    const cv = Math.cos(v)
    const sv = Math.sin(v)
    // Towards who looks.
    let ex = eye[0] - places[me]!
    let ey = eye[1] - places[me + 1]!
    let ez = eye[2] - places[me + 2]!
    const away = lengthOf(ex, ey, ez)
    ex /= away
    ey /= away
    ez /= away
    const waves = still ? 0 : WAVE
    const one = now * 0.55 + u * 3
    const two = now * 0.47 + u * 5
    const near = smooth(2.5, 11, half / dense)
    const least = strong ? 0.7 : 0.34
    // Thorns are a third as long as the body is wide: nobody sees them when that is a point, or when they are as soft.
    const hasThorns = !isRough && half > 8 * dense + 6 * blurAt(deep)
    const corners = (isRough ? CORNER_ROUGH : CORNER) * each
    const step = clamp(Math.ceil(corners / (half * 0.32)), 1, PIECE)
    for (const { points, isThorn } of all) {
      if (isThorn && !hasThorns) continue
      const last = points.length - 1
      let n = 0
      for (let j = 0; ; j = Math.min(j + (isThorn ? 1 : step), last)) {
        const point = points[j]!
        const x = point[0]
        const y = point[1]
        const z = point[2]
        const thick = point[3]
        const out = point[4]
        const q = cv * y - sv * z
        let a = cu * x - su * q
        let b = su * x + cu * q
        const c = sv * y + cv * z
        const wave = waves * out * out
        const right = a + wave * sine(one + b * 0.5)
        b += wave * cosine(two + a * 0.5)
        a = right
        const front = (a * ex + b * ey + c * ez) * 0.55
        see(places[me]! + (a - ex * front) * size, places[me + 1]! + (b - ey * front) * size, places[me + 2]! + (c - ez * front) * size)
        const depth = to[2]!
        if (depth < focus * 0.12) {
          n = 0
          break
        }
        const r = (thick * size * scale) / depth
        const seen = Math.max(lerp(least, 1, near * (1 - 0.55 * out * out)), glowAt(out))
        corner(n, Math.max(r, thin), blurAt(depth), seenAt(depth) * Math.min(1, r / thin) * smooth(0.45, 1.1, lengthOf(x, y, z)) * bright * seen)
        L[n++] = out
        if (j === last) break
      }
      if (n < 2) continue
      for (let k = 0; k < n - 1; k++) {
        const out = (L[k]! + L[k + 1]!) / 2
        dyeTwig(k, glowAt(out), near * (1 - 0.55 * out * out))
      }
      tip = n - 1
      stroke(n, ROUND)
      tip = 0
    }
  }
  /** The light goes from the body out to the ends of the arms: how much of it is so far out, 0 to 1. */
  function glowAt(out: number): number {
    if (shining <= 0) return stays * 0.85
    const crest = (out - front) / 0.1
    return Math.min(1, Math.max(shining * (0.75 * (1 - smooth(front - 0.3, front, out)) + 0.9 * Math.exp(-crest * crest)), stays * 0.85))
  }
  function dyeTwig(k: number, much: number, fine: number): void {
    if (light) return dye(k, tone, lit, much, 1, 0)
    // A little brighter near by, with the light on it, and where that is strongest nearly white.
    const own = (0.92 + 0.24 * fine) * (1 - much * 0.75)
    const on = much * (0.9 * (1 - much * 0.75) + 0.8625)
    dye(k, tone, lit, on / (own + on), own + on, 0.09 * much)
  }

  /** A body, and in it a small square of light: a neuron has a nucleus there, and this one belongs to a computer. */
  function drawBody(i: number): void {
    const { spots } = sight
    const deep = spots[i * 4 + 2]!
    const half = spots[i * 4 + 3]! * dense
    look(i)
    const size = half * (1 + 0.22 * shining)
    const P = Math.max(size, 0.9 * dense)
    const seen = seenAt(deep) * Math.min(1, size / (0.9 * dense))
    const solid = seen * bright
    if (solid < 0.004) return
    const big = Math.sqrt(own[i * 4 + 2]!)
    const core = own[i * 4 + 3]!
    const blur = blurAt(deep)
    const x = spots[i * 4]! * dense
    const y = spots[i * 4 + 1]! * dense
    const reach = P * (1.13 + 0.5 * core) + 0.62 + blur
    let [cx, cy, x0, x1, y0, y1] = box(x, y, reach)
    if (y0 > y1) return
    // A soft one is drawn on a coarse sheet of its own first: the ones for the lines are not needed any more. The square in it is a little sharper than its edge.
    const on = reach < 16 ? SHARP : sheetOf(blur * 0.6, Infinity)
    if (on < SHARP) {
      spread(x0, x1 + 1, top + y0, top + y1 + 1, on)
      begin(on, -1)
      ;[cx, cy, x0, x1, y0, y1] = box(x, y, reach)
    }
    // One that is large keeps its light in the middle, however soft its edge is. What is behind it is hidden, also where it is so far away that it is faint itself.
    const hides = Math.max(thins(P, blur), smooth(1, 3, (P + 0.45) / (blur * 0.95 + 0.45))) * 256
    const there = on < SHARP ? 1 : solid
    const most = Math.max(shining, stays)
    const [r, g, b] = tone
    const [r2, g2, b2] = lit
    const seed = own[i * 4]! * 2 * Math.PI
    // A small one is round, and nothing jumps when it comes nearer.
    const uneven = smooth(3.5 * dense, 6 * dense, P)
    const c1 = Math.cos(seed) * 0.075 * uneven
    const s1 = Math.sin(seed) * 0.075 * uneven
    const c3 = Math.cos(seed * 3) * 0.05 * uneven
    const s3 = Math.sin(seed * 3) * 0.05 * uneven
    const near = smooth(3.5 * dense, 13 * dense, P)
    // Near by one sees that it is a small processor: with pins on its four sides, and a square in it.
    const chip = smooth(11 * dense, 20 * dense, P * (1 + 0.35 * big * big))
    const square = P * lerp(0.4, lerp(0.27, 0.25, big * big), near)
    const soft = 1 / (1.4 + 2 * blur)
    const sharp = 1 / (1.24 + 2 * blur)
    const every = square * 0.62
    const widest = square * 1.56 + 1 / soft
    const inner = (own: number, on: number): number => (light ? lerp(lerp(own * 0.62, 1, 1 - near), on * 0.92, most * near) : lerp(lerp(own, 1, 0.62 + 0.3 * near) * lerp(0.8, 0.92, near), lerp(on, 1, 0.8), most))
    const r1 = inner(r, r2)
    const g1 = inner(g, g2)
    const b1 = inner(b, b2)
    // The memory has a second skin.
    const outer = Math.max(P * 0.032, 0.5 * dense)
    const outerSeen = thins(outer, blur) * core * there * (light ? 0.85 : 0.68) * 256
    const rb = redBlue(lerp(r, r2, most), lerp(b, b2, most))
    const green = byte(lerp(g, g2, most))
    const steps = near > 0 ? SKINS : 0
    dyeSkin(steps, big, near, most)
    const skin = skins
    const pic = all
    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) * each
      // Of a circle around it only the points within.
      const wide = Math.sqrt(Math.max(0, reach * reach - dy * dy)) / each
      const till = Math.min(x1, Math.floor(cx + wide))
      for (let x = Math.max(x0, Math.ceil(cx - wide)), o = y * w + x; x <= till; x++, o++) {
        const dx = (x - cx) * each
        const far = Math.sqrt(dx * dx + dy * dy) + 1e-9
        let R = P
        let lamp = 0
        if (uneven > 0) {
          const co = dx / far
          const si = -dy / far
          const cc = co * co
          const ss = si * si
          // Its outline is not quite round: a little farther out in three places, and in five.
          R *= 1 + si * ((3 - 4 * ss) * c1 + (16 * ss * ss - 20 * ss + 5) * c3) + co * ((4 * cc - 3) * s1 + (16 * cc * cc - 20 * cc + 5) * s3)
          lamp = co * LAMP_X + si * LAMP_Y
        }
        const q = (far - R) * sharp + 0.5
        if (q >= 1) {
          const a = core > 0 ? ((1 - ramp((Math.abs(far - R * 1.42) - outer) * sharp + 0.5)) * outerSeen) | 0 : 0
          if (a > 0) pic[o] = shaded(pic[o]!, rb, green, a, a)
          continue
        }
        const c = q <= 0 ? 1 : 1 - q * q * (3 - 2 * q)
        const part = Math.min(1, far / R)
        const k = ((part * steps + 0.5) | 0) * 4
        const mine = skin[k]! + skin[k + 1]! * part * lamp
        const on = skin[k + 2]!
        const white = skin[k + 3]!
        let red = r * mine + r2 * on + white
        let grn = g * mine + g2 * on + white
        let blue = b * mine + b2 * on + white
        const qx = dx < 0 ? -dx : dx
        const qy = dy < 0 ? -dy : dy
        const longer = qx > qy ? qx : qy
        if (longer < widest) {
          const other = qx > qy ? qy : qx
          const ex = longer - square * 0.78
          const ey = other - square * 0.78
          let inside = 1 - ramp(((ey > 0 ? Math.sqrt(ex * ex + ey * ey) : ex) - square * 0.22) * soft + 0.5)
          if (chip > 0) {
            const along = Math.abs(((other / every + 0.5) % 1) - 0.5) * every
            const pin = other > square * 0.93 ? 0 : (1 - ramp((Math.abs(longer - square * 1.36) - square * 0.2) * soft + 0.5)) * (1 - ramp((along - square * 0.11) * soft + 0.5)) * chip
            const cut = (1 - ramp((Math.abs(longer - square * 0.58) - square * 0.055) / each + 0.5)) * chip * 0.55
            inside = Math.max(inside * (1 - cut), pin * 0.85)
          }
          red += (r1 - red) * inside
          grn += (g1 - grn) * inside
          blue += (b1 - blue) * inside
        }
        const a = (c * hides * there + 0.5) | 0
        const less = 256 - Math.max(a, (c * hides) | 0)
        pic[o] = shaded(pic[o]!, redBlue(red, blue), byte(grn), a, a, less)
      }
    }
    if (on === SHARP) return
    for (let k = on + 1; k < SHARP; k++) begin(k, k - 1)
    lay(sheets[SHARP - 1]!, sheets[SHARP]!, Math.round(solid * 256))
    useSheet(SHARP)
  }

  /** Of a body, by how far out it is: how much of its own colour, how much more in the light from above, how much of the light on it, and white. */
  const SKINS = 256
  const skins = new Float64Array((SKINS + 1) * 4)
  function dyeSkin(steps: number, big: number, near: number, most: number): void {
    for (let k = 0; k <= steps; k++) {
      const part = k / SKINS
      const z = Math.sqrt(1 - part * part)
      const rim = (1 - z) ** 1.6
      const moat = (1 - smooth(0.4, 0.58, part)) * near
      let mine = 0
      let lamp = 0
      let others = 0
      let white = 0
      if (light) {
        const pale = moat * 0.82 * (1 - most * 0.5)
        const less = lerp(lerp(0.68, 1, big), 1, near)
        const shade = lerp(1, 0.86 + 0.2 * z, near)
        const rest = (1 - pale) * (1 - most)
        mine = less * shade * rest
        lamp = 0.1 * near * rest
        others = (1 - moat * 0.55) * most
        white = (1 - less) * shade * rest + pale * (1 - most) + moat * 0.55 * most
      } else {
        const dark = moat * 0.8
        const full = Math.max(shining * 0.8, stays * 0.85) * (1 - moat * 0.6)
        mine = (lerp(lerp(0.7, 1.05, big), 0.44 + 0.24 * z + 0.66 * rim, near) * (1 - dark) + 0.16 * dark) * (1 - full)
        lamp = 0.26 * near * (1 - dark) * (1 - full)
        others = shining * lerp(0.75, 0.55 + 0.5 * rim, near) * (1 - full) + lerp(1, 0.62 + 0.55 * rim, near) * full
      }
      skins[k * 4] = mine
      skins[k * 4 + 1] = lamp
      skins[k * 4 + 2] = others
      skins[k * 4 + 3] = white
    }
  }

  /* ---- what is made anew in every frame ---- */

  /** Puts the corners of a run, from its head back. Gives how deep the middle of it is, 0 where it cannot be seen. */
  function along({ head, long, thick, seen, each: one, kind }: Going, { line, f, g, long: all }: Route, steps: number): number {
    const { pulled, scale, focus } = sight
    let middle = 0
    for (let k = 0; k <= steps; k++) {
      const gone = Math.max(0, head - (long * k) / steps)
      putOn(line, 0, WAY, clamp(gone / all, 0, 1), f, g, pulled > 0)
      const depth = to[2]!
      if (depth < focus * 0.12) return 0
      if (kind === LINK) corner(k, Math.max((thick * scale) / depth, 0.55 * dense), blurAt(depth), seenAt(depth) * seen)
      else {
        corner(k, thick * dense * clamp(1.2 * Math.sqrt(focus / depth), 0.7, 1.6), 0, (0.5 + 0.5 * seenAt(depth)) * seen)
        S[k] = k / steps
      }
      L[k] = kind === LINK ? gone / one : (kind === LIT ? 0 : head / one) - gone / one
      if (k === steps >> 1) middle = depth
    }
    return middle
  }

  /** What goes along a way: a link that leaves a neuron, as a thread in its sheaths, or a light. */
  function drawRun(run: Going): void {
    const way = ways.get(run.id)
    if (!way) return
    const { head, long, kind, colour: a, to: b = a } = run
    const steps = clamp(Math.ceil((long / way.long) * (sight.isRough ? 32 : 48)), 2, 48)
    const deep = along(run, way, steps)
    if (deep === 0) return
    const size = sight.scale / deep
    piece = (run.each * size) / each
    if (kind === LINK) {
      for (let k = 0; k < steps; k++) dye(k, a, b, smooth(0.1, 0.9, (head - (long * (k + 0.5)) / steps) / way.long), light ? 1 : 0.92, 0)
      sheath = piece / 2 - Math.max(1.2 * dense, 0.0011 * size) / each
      sheathed = 1
      return stroke(steps + 1, SHEATHS)
    }
    isLit = kind === LIT
    glowing = a
    // The pieces of what stays lit go along it. Those of a light that runs go with its head.
    if (isLit && !sight.still) for (let k = 0; k <= steps; k++) L[k]! += now * 1.5
    stroke(steps + 1, SHINES, (light ? 5 : 13) * dense)
  }

  function drawSpark({ x, y, size, kind, thick, colour, seen }: Spark): void {
    const [cx, cy, x0, x1, y0, y1] = box(x * dense, y * dense, size * dense + each)
    const R = (size * dense) / each
    const rb = redBlue(colour[0], colour[2])
    const green = byte(colour[1])
    const wide = thick * dense * (sight.strong ? 1.6 : 1)
    const near = HALOS / (R * R)
    const [much, solid] = light ? [0.3, 0.3] : [1, 0.25]
    for (let y = y0; y <= y1; y++) {
      const dy = Math.abs(y - cy)
      for (let x = x0, o = y * w + x0; x <= x1; x++, o++) {
        const dx = Math.abs(x - cx)
        if (kind === HALO) {
          const far = (dx * dx + dy * dy) * near
          if (far >= HALOS) continue
          const i = far | 0
          const a = (HALO_AT[i]! + (HALO_AT[i + 1]! - HALO_AT[i]!) * (far - i)) * seen * 256
          const c = Math.min(256, (a * much + 0.5) | 0)
          const s = Math.min(255, (a * solid) | 0)
          all[o] = shone(all[o]!, ((Math.imul(rb, c) + HALF) >>> 8) & RED_BLUE, (s << 16) | ((green * c + 128) >>> 8), 256 - s)
        } else if (kind !== CORNERS || Math.min(dx, dy) > R * 0.52) {
          const a = (clamp(wide / 2 + 0.5 - Math.abs(Math.max(dx, dy) - R + wide), 0, 1) * seen * 256 + 0.5) | 0
          if (a > 0) all[o] = shaded(all[o]!, rb, green, a, a)
        }
      }
    }
  }

  /* ---- the sheets ---- */

  /** Two rows of the coarser sheet as one: red and blue, and after them green and how solid it is. */
  let lanes = new Int32Array(0)
  /** Puts a point on another, and only so much of it is seen. */
  const over = (below: number, rb: number, ga: number, solid: number): number =>
    below === 0 && solid === 256 ? rb | (ga << 8) : shone(below, (Math.imul(rb, solid) >>> 8) & RED_BLUE, (Math.imul(ga, solid) >>> 8) & RED_BLUE, 256 - (ga >>> 16))
  /** Lays a sheet smoothly over the next finer one. `solid` of 256 is how much is seen of it. */
  function lay(from: Sheet, on: Sheet, solid = 256): void {
    const { all: coarse, w: half, h: rows } = from
    const { all: fine, w: wide } = on
    if (lanes.length < half * 2) lanes = new Int32Array(half * 2)
    const line = lanes
    const shift = from.left * 2 - on.left
    const down = from.top * 2 - on.top
    for (let y = Math.max(0, down + 2); y < Math.min(on.h, down + rows * 2 - 2); y++) {
      // Of the two rows it lies between, the nearer one counts three times as much.
      const row = (y - down) >> 1
      const other = row + ((y - down) & 1 ? 1 : -1)
      // The points on both sides of the first and the last one get something of it too, and all of them are on the finer sheet.
      const begins = Math.max(1, Math.min(from.from[row]!, from.from[other]!) - 1, (1 - shift) >> 1)
      const ends = Math.min(half - 2, Math.max(from.till[row]!, from.till[other]!) + 1, (wide - 1 - shift) >> 1)
      if (begins > ends) continue
      for (let x = begins - 1, p = row * half + x, q = other * half + x; x <= ends + 1; x++, p++, q++) {
        const one = coarse[p]!
        const two = coarse[q]!
        line[x] = (one & RED_BLUE) * 3 + (two & RED_BLUE)
        line[half + x] = ((one >>> 8) & RED_BLUE) * 3 + ((two >>> 8) & RED_BLUE)
      }
      const start = begins * 2 + shift
      if (start < on.from[y]!) on.from[y] = start
      const stop = Math.min(wide - 1, ends * 2 + 1 + shift)
      if (stop > on.till[y]!) on.till[y] = stop
      const last = y * wide + stop
      let rb0 = line[begins - 1]!
      let ga0 = line[half + begins - 1]!
      let rb = line[begins]!
      let ga = line[half + begins]!
      for (let x = begins, o = y * wide + start; x <= ends; x++, o += 2) {
        const rb1 = line[x + 1]!
        const ga1 = line[half + x + 1]!
        if ((ga0 | ga | ga1) !== 0) {
          const two = rb * 3 + 0x80008
          const four = ga * 3 + 0x80008
          fine[o] = over(fine[o]!, ((two + rb0) >>> 4) & RED_BLUE, ((four + ga0) >>> 4) & RED_BLUE, solid)
          if (o < last) fine[o + 1] = over(fine[o + 1]!, ((two + rb1) >>> 4) & RED_BLUE, ((four + ga1) >>> 4) & RED_BLUE, solid)
        }
        rb0 = rb
        ga0 = ga
        rb = rb1
        ga = ga1
      }
    }
  }

  /** A canvas wants each colour as bright as it is, and how solid it is beside it. */
  function finish({ all: pic, from, till, w, h }: Sheet): void {
    for (let y = 0; y < h; y++) {
      for (let o = y * w + from[y]!, last = y * w + till[y]!; o <= last; o++) {
        const one = pic[o]!
        // Nothing, or all of it.
        if (one === 0 || one >>> 24 === 255) continue
        const r = one & 255
        const g = (one >>> 8) & 255
        const b = (one >>> 16) & 255
        // Light that was added is brighter than it is solid. A canvas cannot have that: so it becomes as solid.
        let solid = one >>> 24
        if (r > solid) solid = r
        if (g > solid) solid = g
        if (b > solid) solid = b
        const whole = 255 / solid
        pic[o] = (solid << 24) | ((b * whole + 0.5) << 16) | ((g * whole + 0.5) << 8) | (r * whole + 0.5)
      }
    }
  }

  /** Makes the coarse sheets, down to this one, as large as a part of the picture and a little more around it. */
  function spread(x0: number, x1: number, y0: number, y1: number, coarsest: number): void {
    for (let k = SHARP - 1; k >= coarsest; k--) {
      // An even number, so that `lay` begins with both points that one of the coarser sheet lies on.
      x0 = ((x0 >> 2) << 1) - 2
      x1 = (x1 >> 1) + 2
      y0 = (y0 >> 1) - 1
      y1 = (y1 >> 1) + 2
      Object.assign(sheets[k]!, { left: x0, top: y0, w: x1 - x0, h: y1 - y0 })
    }
  }

  /** An empty sheet, with what is on the next coarser one smoothly on it. */
  function begin(k: number, coarser: number): void {
    const sheet = sheets[k]!
    const points = sheet.w * sheet.h
    if (sheet.all.length < points) sheet.all = new Int32Array(points)
    else sheet.all.fill(0, 0, points)
    if (sheet.from.length < sheet.h) {
      sheet.from = new Int32Array(sheet.h)
      sheet.till = new Int32Array(sheet.h)
    }
    sheet.from.fill(sheet.w)
    sheet.till.fill(-1)
    if (sheets[coarser]) lay(sheets[coarser], sheet)
    useSheet(k)
  }

  /** By a few places of it, on which sheet a line belongs. */
  function sheetAlong(line: Float32Array, first: number, many: number, f: number, g: number, isWay: boolean): number {
    let blur = Infinity
    let deep = 0
    for (let u = 0; u <= 1; u += 1 / 8) {
      putOn(line, first, many, u, f, g, sight.pulled > 0, isWay ? undefined : u)
      const soft = blurAt(Math.max(to[2]!, sight.focus * 0.1))
      if (soft < blur) [blur, deep] = [soft, to[2]!]
    }
    // Between two of these places it may be a little sharper.
    return sheetOf(blur * 0.8, deep)
  }
  function sortCords({ lines: { cords }, cords: into, row }: Net): void {
    const { said, line } = cords
    for (let n = 0; n < cords.count; n++) into[n] = sheetAlong(line, n * BUNDLE, BUNDLE, row + said[n * CORD_SAID]!, row + said[n * CORD_SAID + 1]!, false)
  }
  /** The same for each of the links. */
  let linksOn: number[] = []

  /** All lines that lie on one sheet, from below to above. */
  function fill(k: number): void {
    const { list, twigs: seen, shown, links } = sight
    drawSparks(k, sight.under, false)
    nets.forEach((net, n) => net && drawCords(net, k, shown[n]!))
    nets.forEach((net, n) => net && shown[n]! > 0 && drawArms(net, k, shown[n]!))
    seen.forEach(([from, count], kind) => {
      for (let n = from; n < from + count; n++) if (twigsOn[list[n]!] === k) drawTwigs(list[n]!, twigs[kind]!)
    })
    links.forEach((run, n) => linksOn[n] === k && drawRun(run))
  }

  /** Large round lights go on coarse sheets too, those of what happens before all neurons. */
  const sheetUnder = ({ kind, size }: Spark, isNear: boolean): number => (kind === HALO ? sheetFor(size, isNear, HALOS_SOFT) : SHARP)
  const drawSparks = (k: number, sparks: Spark[], isNear: boolean): void => sparks.forEach((one) => sheetUnder(one, isNear) === k && drawSpark(one))

  return (order) => {
    const begun = performance.now()
    const { touched, room, part: [part, begins, ends] } = order
    if (order.lines) nets[0] = netOf(order.lines, 0)
    if (order.before !== undefined) nets[1] = order.before && netOf(order.before.lines, order.before.row)
    ;({ own = own, now: places = places, twigs = twigs, state = state } = order)
    if (touched) state.set(touched.state, touched.from * STATE)
    if (order.forgets) ways.clear()
    for (const one of order.ways ?? []) ways.set(one.id, one)
    sight = order.sight
    ;({ time: now, light, dense, dim } = sight)
    thin = (sight.strong ? 0.7 : 0.42) * dense
    faintest = sight.strong ? 0.45 : 0.1

    const { width, height } = sight
    const first = Math.round(height * begins)
    const rows = Math.max(1, Math.round(height * ends) - first)
    const sharp = sheets[SHARP]!
    const size = width * rows
    Object.assign(sharp, { w: width, h: rows, top: first, all: new Int32Array(room && room.byteLength >= size * 4 ? room : new ArrayBuffer(size * 4), 0, size) })
    spread(0, width, first, first + rows, 0)
    for (let k = SHARP + 1; k < SHEETS; k++) {
      const { left, top, w, h } = sheets[SHARP * 2 - k]!
      Object.assign(sheets[k]!, { left, top, w, h })
    }
    for (const net of nets) {
      if (!net) continue
      sortArms(net)
      sortCords(net)
    }
    sortCells()
    linksOn = sight.links.map(({ id }) => {
      const way = ways.get(id)
      return way ? sheetAlong(way.line, 0, WAY, way.f, way.g, true) : 255
    })

    // From the coarsest sheet to the sharp one, and then what is before that.
    for (const k of [0, 1, 2, 3, SHARP, 7, 6, 5]) {
      begin(k, k > SHARP ? k + 1 : k - 1)
      fill(k)
    }
    lay(sheets[SHARP + 1]!, sharp)
    // Nothing goes over the bodies but what happens.
    useSheet(SHARP)
    for (const one of cells) drawBody(one % MANY)
    sight.runs.forEach(drawRun)
    if (sight.sparks.some((one) => sheetUnder(one, true) > SHARP)) {
      for (const k of [7, 6, 5]) {
        begin(k, k + 1)
        drawSparks(k, sight.sparks, true)
      }
      lay(sheets[SHARP + 1]!, sharp)
      useSheet(SHARP)
    }
    drawSparks(SHARP, sight.sparks, true)
    finish(sharp)
    const done = sharp.all.buffer as ArrayBuffer
    tell({ room: done, part, width, top: first, rows, took: performance.now() - begun }, [done])
  }
}

const scope = globalThis as unknown as { document?: unknown; onmessage: ((event: MessageEvent<Order>) => void) | null; postMessage(message: Drawn, hand: ArrayBuffer[]): void }
if (scope.document === undefined) {
  const hear = drawer(scope.postMessage)
  scope.onmessage = ({ data }) => hear(data)
}
