/**
 * SpaceLink — where the cells are on the screen, which of them are near enough
 * to have arms, and which one is under a finger. Worked out once a frame, for
 * whoever draws, writes names, or is pressed.
 */
import { KINDS, kindOf } from '../../core/brain/known'
import { drifted } from '../../core/brain/pull'
import { MEANT, STATE } from './picture'
import type { Cells, Seen } from './picture'
import type { Eye } from './view'

/** Pixels, as half of how wide a body is: from here on a small neuron has all of its arms. */
const FINE = 4.2
/** And from here on its links are seen one by one. */
export const CLOSE = 8
/** Smaller ones are a dot without arms: there are so many of them that arms would be a fog. */
const leastFor = (notes: number): number => (notes > 5000 ? 2.6 : notes > 1500 ? 1.7 : 1.1)

export interface Glass {
  /** Pixels. */
  width: number
  height: number
  /** Points of the canvas for one pixel. */
  dense: number
  eye: Eye
  time: number
  sway: number
}

export class Sight {
  /** Four numbers a cell: x and y in pixels, how deep, and half of how wide its body is in pixels. */
  spots = new Float32Array(0)
  readonly seen: Seen = { list: new Int32Array(64), cells: 0, twigs: [] }
  /** The notes that are so near that their links are seen, the first those that one looks at most. */
  close: number[] = []
  private kinds = new Uint8Array(0)
  private notes = 0
  private state: Float32Array = new Float32Array(0)
  /** From here on in the list of cells they are those that are just going. */
  private lasting = 0

  look({ now, own, state, count, brain }: Cells, { width, height, dense, eye, time, sway }: Glass): void {
    if (this.spots.length !== count * 4) this.spots = new Float32Array(count * 4)
    if (this.kinds.length < count) this.kinds = new Uint8Array(count)
    const { spots, kinds } = this
    this.state = state
    const m = eye.matrix
    const scale = eye.scale / dense
    const least = leastFor(brain.paths.length)
    this.notes = brain.paths.length
    const lasting = (this.lasting = this.notes + brain.regions.length)
    const many = new Uint32Array(KINDS * 2)
    const at = [0, 0, 0]
    const close: number[] = []
    let cells = 0
    const list = this.seen.list.length < count * 2 ? (this.seen.list = new Int32Array(count * 2)) : this.seen.list
    for (let i = 0, o = 0; i < count; i++, o += 4) {
      at[0] = now[o]!
      at[1] = now[o + 1]!
      at[2] = now[o + 2]!
      drifted(at, time, sway)
      const [x, y, z] = at as [number, number, number]
      const deep = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!
      const size = (now[o + 3]! * scale) / deep
      const px = (((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / deep) * 0.5 + 0.5) * width
      const py = (0.5 - ((m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / deep) * 0.5) * height
      spots[o] = px
      spots[o + 1] = py
      spots[o + 2] = deep
      spots[o + 3] = deep > 0 ? size : 0
      kinds[i] = 255
      // What is right before the eye is out of the way.
      if (deep < eye.distance * 0.12 || size <= 0) continue
      const edge = size * 9 + 20
      if (px < -edge || py < -edge || px > width + edge || py > height + edge) continue
      list[cells++] = i
      if (i >= this.notes && i < lasting) continue
      if (size > least) {
        const kind = kindOf(own[o]!) + (size > FINE ? 0 : KINDS)
        kinds[i] = kind
        many[kind]!++
      }
      if (size > CLOSE && i < this.notes) close.push(i)
    }
    const twigs: Seen['twigs'] = []
    const next = new Uint32Array(KINDS * 2)
    let from = cells
    many.forEach((count, kind) => {
      twigs.push([from, count])
      next[kind] = from
      from += count
    })
    for (let k = 0; k < cells; k++) {
      const kind = kinds[list[k]!]!
      if (kind < 255) list[next[kind]!++] = list[k]!
    }
    this.seen.cells = cells
    this.seen.twigs = twigs
    const looked = (i: number): number => spots[i * 4 + 3]! / (1 + Math.hypot(spots[i * 4]! - width / 2, spots[i * 4 + 1]! - height / 2) / height)
    this.close = close.sort((a, b) => looked(b) - looked(a))
  }

  /**
   * The cell at this place, or -1: the one that is drawn there, before others
   * the nearest to the eye, and else the nearest around it that is not farther
   * away than `reach` pixels. Never one that is just going.
   */
  under(x: number, y: number, reach = 15): number {
    const { spots, seen } = this
    let best = -1
    let least = Infinity
    for (let k = 0; k < seen.cells; k++) {
      const i = seen.list[k]!
      if (i >= this.lasting) continue
      const size = spots[i * 4 + 3]!
      const far = Math.hypot(spots[i * 4]! - x, spots[i * 4 + 1]! - y)
      if (far > Math.max(size, reach)) continue
      // What is drawn there comes first. A body gives way to a small neuron before it.
      const worse = far <= size ? spots[i * 4 + 2]! * (this.state[i * STATE + 7]! > MEANT ? 1e-6 : 1e-3) : 1 + (far - size) / reach
      if (worse < least) [least, best] = [worse, i]
    }
    return best
  }

  /** What a hand can take hold of there: only what is drawn large enough to be meant. */
  handle(x: number, y: number, size: number, more = 4): number {
    const { spots, seen } = this
    const fits = (i: number): boolean => spots[i * 4 + 3]! >= size && Math.hypot(spots[i * 4]! - x, spots[i * 4 + 1]! - y) <= spots[i * 4 + 3]! + more
    // The one that is lit there, when it can be: nobody pulls another one than he sees lit.
    const lit = this.under(x, y)
    if (lit >= 0 && fits(lit)) return lit
    let best = -1
    let least = Infinity
    for (let k = 0; k < seen.cells; k++) {
      const i = seen.list[k]!
      if (i >= this.lasting) continue
      const deep = spots[i * 4 + 2]!
      if (deep >= least || !fits(i)) continue
      least = deep
      best = i
    }
    return best
  }
}
