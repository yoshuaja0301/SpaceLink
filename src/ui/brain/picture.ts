/**
 * SpaceLink — what a picture of the neurons can do, and what it is given: once
 * for each network, and for each frame. There are two: one the graphics card
 * draws, and a flat one.
 *
 * Lengths are those of the network, as in `Brain`, unless it says pixels. A
 * pixel is one of the page; the canvas has `dense` points for each.
 */
import { clamp, smooth } from '../../core/brain/numbers'
import type { Brain } from '../../core/brain/places'
import type { Way } from '../../core/brain/ways'
import type { Eye } from './view'

export type Colour = [number, number, number]

/** The colours of one look that belong to no folder and to nobody. */
export interface Paint {
  light: boolean
  /** What was found, what is chosen, and what an answer rests on. */
  accent: Colour
  /** What waits for the reader. */
  waits: Colour
}

/** Numbers of a cell in `Cells.state`. */
export const STATE = 8
/** Lit by the accent more than this, a cell is what somebody chose or looked for, and is drawn before all others. */
export const MEANT = 0.7

/**
 * All cells that are in the picture. First the notes, `[0, brain.paths.length)`,
 * then the bodies of the regions, and after them the notes and bodies that are
 * just going.
 *
 * Regions are counted in rows: first those of `brain`, and from
 * `brain.regions.length` on those of `before`. `Frame.tones` and `Frame.shifts`
 * have the same rows.
 */
export interface Cells {
  brain: Brain
  /** The network before this one. Its arms and bundles go while the new ones come. */
  before: Brain | null
  count: number
  /**
   * Four numbers a cell: x, y, z and size, as they are now: glided, grown,
   * pulled and bent. Only the floating is not in it. They change when
   * `Frame.moves` says so.
   */
  now: Float32Array
  /** Four numbers a cell: one of its own (0 to 1), the row of its region, how much it stands out by its links, and 1 for the body of the memory. */
  own: Float32Array
  /**
   * What light is on a cell: since when, how many seconds (less than 0 where
   * its arms were lit already when it came), how strong, how much
   * it stays bright when all else is dim (0 to 1), its colour in three numbers,
   * and how much it is lit by the accent for as long as that lasts (0 to 1).
   */
  state: Float32Array
}

/** What a way is drawn as. */
export const PULSE = 0
export const LIT = 1
export const LINK = 2

/** A way that is drawn. The same `id` is always the same way, so that who draws it may keep it. */
export interface Route extends Way {
  id: number
}

/** A piece of a way. */
export interface Run {
  route: Route
  /** `PULSE`: a light that runs, bright at its head. `LIT`: all of it shines. `LINK`: a thread of a neuron that is near. */
  kind: typeof PULSE | typeof LIT | typeof LINK
  /** How far along the way it reaches, and how long it is back from there. */
  head: number
  long: number
  /** Half of how thick it is: in pixels, but for a `LINK` a length. */
  thick: number
  /** 0 to 1. */
  seen: number
  /** The length of one of the square pieces it is made of. */
  each: number
  /** Its colour, and that at its other end where it is another one. */
  colour: Colour
  to?: Colour
}

/** What a spark is: soft light, a square, or only the four corners of one. */
export const HALO = 0
export const SQUARE = 1
export const CORNERS = 2

/** Something round a place on the screen. It is drawn there as it is, bent and floating already. Pixels. */
export interface Spark {
  x: number
  y: number
  /** From the middle to the edge. */
  size: number
  kind: typeof HALO | typeof SQUARE | typeof CORNERS
  /** How thick its line is. */
  thick: number
  colour: Colour
  seen: number
}

/** Which cells are in the picture, and which of them are near enough to have arms of their own. */
export interface Seen {
  /** First `cells` places in `Cells`. After them those with arms, by their kind. */
  list: Int32Array
  cells: number
  /** Where the arms of each kind begin in the list, and how many there are: the fine ones, `KINDS` of them, and then the coarse ones. */
  twigs: (readonly [from: number, count: number])[]
}

export interface Frame {
  /** Points of the canvas, and how many of them for one pixel. */
  width: number
  height: number
  dense: number
  eye: Eye
  paint: Paint
  time: number
  /** Nothing moves by itself. */
  still: boolean
  /** How far everything floats, for `drifted`. */
  sway: number
  /** Whether `Cells.now` is another one than in the frame before. */
  moves: boolean
  /** The colours of the rows, three numbers each, ready to be drawn. */
  tones: Float32Array
  /** Where the rows stand, for `shifted`. For arms, bundles and ways: cells have it in `now`. */
  shifts: Float32Array
  /** What pulls, for `bent`, and how many there are. For the same. */
  pulls: Float32Array
  pulled: number
  /** 0 to 1: how much is seen of the arms and bundles of `brain`, and of those of `before`. */
  shown: readonly [now: number, before: number]
  /** 0 to 1: how far the arms have grown out of the bodies. */
  grown: number
  /** How much is seen of what is not meant just now, 0 to 1. */
  dim: number
  /** More contrast is wished for. */
  strong: boolean
  /** Four numbers a cell, in pixels: x, y, how deep (a length), and half of how wide its body is. Bent and floating. */
  spots: Float32Array
  seen: Seen
  /** Soft light below everything else. */
  under: Spark[]
  /** Threads of the neurons that are near: above the arms and below the bodies. */
  links: Run[]
  /** Above the bodies: first all that is `LIT`, then what runs. */
  runs: Run[]
  sparks: Spark[]
}

export interface Picture {
  readonly kind: 'card' | 'flat'
  /** All is new: another network, or another picture that is to go on with this one. */
  setCells(cells: Cells): void
  /** `state` of these changed: from the first up to before the last. */
  touch(from: number, to: number): void
  /** The network before is not needed any more: `Cells.before` is null from now on, and `shown` is `[1, 0]`. */
  settled(): void
  draw(frame: Frame): void
  /** Less work: 0 is all of it. */
  ease(step: number): void
  stop(): void
}

/** A light comes in this time and not at once. */
export const COMES = 0.12

/** How bright a light is that began `age` seconds ago, 0 to 1. The card does the same sum. */
export function strengthOf(age: number, takes: number, still: boolean): number {
  if (age < 0) return 0
  const comes = smooth(0, COMES, age)
  // Without movement it stands, and goes after twice the time.
  if (still) return comes * (1 - smooth(takes * 2, takes * 2 + 0.4, age))
  return comes * Math.exp((-age / takes) * 1.6) * (1 - smooth(takes * 1.6, takes * 2.6, age))
}
/** How old a light of this strength has to be to shine as much as that already, while it still comes. */
export function agedTo(much: number, strength: number, takes: number, still: boolean): number {
  let [least, most] = [0, COMES]
  for (let k = 0; k < 12; k++) {
    const middle = (least + most) / 2
    if (strength * strengthOf(middle, takes, still) < much) least = middle
    else most = middle
  }
  return least
}
/** Seconds until nothing is left of it. */
export const burnsFor = (takes: number, still: boolean): number => (still ? takes * 2 + 0.4 : takes * 2.6)

/** The light on a cell now, 0 to 1. */
export const lightOn = ({ state }: Cells, i: number, time: number, still: boolean): number => {
  const o = i * STATE
  return state[o + 2]! * strengthOf(time - state[o]!, Math.abs(state[o + 1]!), still)
}
/** How far out in the arms of a cell its light has come, 1 being their ends. */
export const frontOf = (state: Float32Array, i: number, time: number): number => (state[i * STATE + 1]! < 0 ? 9 : (time - state[i * STATE]!) * 1.5)

/** How far away from the eye things lose their sharpness, and how fast they grow faint. */
export const BLUR = 15
export const fadesBy = (zoom: number): number => 2.2 - 1.2 * smooth(1, 5, zoom)

/** Colours of the page as numbers from 0 to 1. */
export const rgb = (hex: string): Colour => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Colour

/**
 * The colour of a folder as it is drawn. On paper it is ink: deeper. In the dark
 * it is a little fuller, for thin lines lose colour.
 */
export function inkOf(tone: Colour, light: boolean): Colour {
  const grey = (tone[0] + tone[1] + tone[2]) / 3
  return tone.map((one) => clamp(light ? (grey + (one - grey) * 1.75) * 0.7 : (grey + (one - grey) * 1.12) * 1.04, 0, 1)) as Colour
}
