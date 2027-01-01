/**
 * SpaceLink — where every cell is just now. When another network comes, what
 * stays glides to its new place, what is new grows, and what is gone goes. And
 * what a hand holds is where the hand is.
 *
 * Folders glide as one, with their arms: the arms of the network before become
 * those of the new one on the way.
 */
import { drifted, noShifts, setShift, shifted, SHIFT, SWAY } from '../../core/brain/pull'
import type { Brain, Point } from '../../core/brain/places'
import { lengthOf } from '../../core/brain/numbers'
import type { NotePath } from '../../types'
import { Hand } from './hand'
import { STATE } from './picture'
import type { Cells } from './picture'
import { ease, mix } from './view'

/** How long a cell needs to grow, to go, and to glide elsewhere. */
export const GROWS = 1.3
export const GOES = 1.5
export const GLIDES = 1.5
/** And the arms at the beginning, until they are all out. */
export const WAKES = 1.7
const LONG_AGO = -1e6
const NEVER = 1e9

/** Where a row of `Frame.shifts` begins, and to where it goes: the place of the body and how large all of it is. */
interface Way {
  key: string
  at: ArrayLike<number>
  from: ArrayLike<number>
  to: ArrayLike<number>
  small: number
  large: number
}

export class Glide {
  time = 0
  still = false
  cells: Cells | null = null
  /** For each row where it stands: see `Frame.shifts`. */
  shifts = noShifts(0)
  /** Whether `cells.now` changed with the last `advance`. */
  moves = false
  readonly hand = new Hand()
  private at = new Float32Array(0)
  private from = new Float32Array(0)
  /** Two numbers a cell: when it began to grow, and when it began to go. */
  private life = new Float32Array(0)
  /** Until then something grows or goes. */
  private restless = 0
  private rows: Way[] = []
  private gliding = LONG_AGO
  private began = LONG_AGO
  private isNew = false

  /** 0 to 1: how far it is on the way from the network before. */
  get part(): number {
    return this.still ? 1 : ease(0, GLIDES, this.time - this.gliding)
  }
  /** 0 to 1: how far the arms have grown at the beginning. */
  get grown(): number {
    return this.still ? 1 : ease(0, WAKES, this.time - this.began)
  }
  /** How much is seen of the arms of now and of those before: at every moment one of the two is there in full. */
  get shown(): readonly [number, number] {
    const { part } = this
    return this.cells?.before && part < 1 ? [ease(0, 0.5, part), 1 - ease(0.5, 1, part)] : [1, 0]
  }
  /** Something moves by itself, but for the floating. */
  get goes(): boolean {
    return this.isNew || (!this.still && (this.time - this.gliding < GLIDES || this.time < this.restless || this.time - this.began < WAKES || this.hand.swings))
  }

  /**
   * Another network. `renamed` says what a note was called before. Gives the
   * place of each cell that stays, by the place it had.
   */
  setBrain(brain: Brain, renamed: ReadonlyMap<NotePath, NotePath>): Map<number, number> {
    // It can come before the next frame, and it goes on from where a hand has everything by now.
    this.put()
    const old = this.cells
    const notes = brain.paths.length
    const regions = brain.regions.length
    const came = new Map<number, number>()
    if (old) {
      const { brain: before } = old
      const places = new Map(before.paths.map((path, i) => [path, i]))
      const bodies = new Map(before.regions.map(({ key }, r) => [key, before.paths.length + r]))
      brain.paths.forEach((path, i) => {
        const was = places.get(path) ?? places.get(renamed.get(path) ?? '')
        if (was !== undefined) came.set(was, i)
      })
      brain.regions.forEach(({ key }, r) => bodies.has(key) && came.set(bodies.get(key)!, notes + r))
    }
    const going: number[] = []
    if (old && !this.still) for (let i = 0; i < old.brain.paths.length + old.brain.regions.length; i++) if (!came.has(i)) going.push(i)
    const lasting = notes + regions
    const count = lasting + going.length
    const at = new Float32Array(count * 4)
    at.set(brain.at)
    const from = at.slice()
    const own = new Float32Array(count * 4)
    own.set(brain.own)
    const life = new Float32Array(count * 2)
    const state = new Float32Array(count * STATE)
    const now = new Float32Array(count * 4)
    const place = [0, 0, 0]
    /** All that is known of a cell goes with it to its new place in the lists. */
    const bring = (i: number, was: number): void => {
      this.unbent(was, place)
      from.set(place, i * 4)
      from[i * 4 + 3] = this.sizeOf(was)
      life.set(this.life.subarray(was * 2, was * 2 + 2), i * 2)
      state.set(old!.state.subarray(was * STATE, (was + 1) * STATE), i * STATE)
    }
    for (let i = 0; i < lasting; i++) {
      life[i * 2] = this.still ? LONG_AGO : old ? this.time + 0.3 : this.time + wakesAfter(brain, i)
      life[i * 2 + 1] = NEVER
      state[i * STATE] = LONG_AGO
      state[i * STATE + 1] = 1
    }
    for (const [was, i] of came) bring(i, was)
    going.forEach((was, k) => {
      const i = lasting + k
      at.set(old!.brain.at.subarray(was * 4, was * 4 + 4), i * 4)
      own.set(old!.brain.own.subarray(was * 4, was * 4 + 4), i * 4)
      own[i * 4 + 1]! += regions
      bring(i, was)
      at.set(from.subarray(i * 4, i * 4 + 3), i * 4)
      life[i * 2 + 1] = Math.min(this.time, life[i * 2 + 1]!)
    })
    this.rows = this.waysOf(brain, old?.brain ?? null)
    this.shifts = noShifts(this.rows.length)
    this.hand.arrive(came)
    this.cells = { brain, before: old && !this.still ? old.brain : null, count, now, own, state }
    this.at = at
    this.from = from
    this.life = life
    this.gliding = old && !this.still ? this.time : LONG_AGO
    if (!old && !this.still) this.began = this.time
    this.restless = this.time + (old ? 0.3 : 1.7) + Math.max(GROWS, GOES)
    this.isNew = true
    this.put()
    return came
  }

  /** From where to where each region goes: those of now, and after them those before. */
  private waysOf({ regions }: Brain, before: Brain | null): Way[] {
    const rows: Way[] = []
    const was = new Map((before?.regions ?? []).map((one, r) => [one.key, { one, r }]))
    const stood = (at: Point, r: number): Point => {
      const to: Point = [...at]
      shifted(to, this.shifts, r)
      return to
    }
    for (const { key, at, reach } of regions) {
      const old = was.get(key)
      const size = old ? (old.one.reach * this.shifts[old.r * SHIFT + 3]!) / reach : 0.4
      rows.push({ key, at, from: old ? stood(old.one.at, old.r) : at, to: at, small: size, large: 1 })
    }
    const is = new Map(regions.map((one) => [one.key, one]))
    before?.regions.forEach(({ key, at, reach }, r) => {
      const from = stood(at, r)
      const next = is.get(key)
      const size = this.shifts[r * SHIFT + 3]!
      rows.push({ key, at, from, to: next?.at ?? from, small: size, large: next ? next.reach / reach : size * 0.4 })
    })
    return rows
  }

  /** A note grows once more, for it was just made. */
  grow(i: number): void {
    if (this.still) return
    this.life[i * 2] = this.time
    this.restless = Math.max(this.restless, this.time + GROWS)
    this.isNew = true
  }
  /** A note goes, though the network still has it. */
  go(i: number): void {
    this.life[i * 2 + 1] = this.still ? LONG_AGO : this.time
    this.restless = Math.max(this.restless, this.time + GOES)
    this.isNew = true
  }

  setStill(still: boolean): void {
    this.still = still
    if (still) this.hand.lean(null)
    this.isNew = true
  }

  /** The network before is not needed any more. True once, when that is so. */
  settle(): boolean {
    if (!this.cells?.before || this.part < 1) return false
    this.cells.before = null
    return true
  }

  /** So many seconds go by. */
  advance(seconds: number): void {
    this.time += seconds
  }
  /** Works out where everything is now, once a frame. */
  update(): void {
    const went = this.hand.advance(this.time - this.updated, this.time, this.still)
    this.updated = this.time
    const goes = went || this.goes
    this.moves = goes || this.moved
    this.moved = goes
    if (this.moves) this.put()
    this.isNew = false
  }
  private updated = 0
  /** Something moved in the frame before: so what came to rest since then is put exactly where it rests. */
  private moved = false
  /** Something was moved by hand. */
  touch(): void {
    this.isNew = true
  }

  private put(): void {
    if (!this.cells) return
    const { now, own, count } = this.cells
    const { part, at, from, life, time, still, hand } = this
    const offsets = this.rows.map(({ key }) => hand.folders.get(key) ?? null)
    this.rows.forEach((row, r) => {
      const place = [0, 1, 2].map((j) => mix(row.from[j]!, row.to[j]!, part) + (offsets[r]?.[j] ?? 0))
      setShift(this.shifts, r, row.at, place, mix(row.small, row.large, part))
    })
    const grows = time < this.restless || still
    const to = [0, 0, 0]
    for (let i = 0, o = 0; i < count; i++, o += 4) {
      const by = offsets[own[o + 1]!]
      for (let j = 0; j < 3; j++) to[j] = from[o + j]! + (at[o + j]! - from[o + j]!) * part + (by ? by[j]! : 0)
      hand.bend(to)
      now[o] = to[0]!
      now[o + 1] = to[1]!
      now[o + 2] = to[2]!
      const size = from[o + 3]! + (at[o + 3]! - from[o + 3]!) * part
      const [born, gone] = [life[i * 2]!, life[i * 2 + 1]!]
      now[o + 3] = !grows && gone > time ? size : size * (still ? (gone <= time ? 0 : 1) : ease(0, GROWS, time - born) * (1 - ease(0, GOES, time - gone)))
    }
  }

  /** Takes hold of a cell: a note, or the body of a folder and all of it. */
  take(i: number): void {
    const { hand, rows, from, part } = this
    const { brain, own, count } = this.cells!
    const row = rows[i - brain.paths.length]
    if (!row) return hand.takeNote(i, this.unbent(i, [0, 0, 0]), this.sizeOf(i), this.time)
    // It has come to its own place at once, and is only away from there by the rest of its way: so nothing takes it out of the hand.
    const { key } = row
    const way = [0, 1, 2].map((j) => row.to[j]! - row.from[j]!)
    hand.takeFolder(key, way.map((one) => one * (part - 1)) as Point)
    for (const one of rows) if (one.key === key) one.from = one.to
    for (let o = 0; o < count * 4; o++) if (o % 4 < 3 && rows[own[o - (o % 4) + 1]!]!.key === key) from[o]! += way[o % 4]!
  }
  /** Where that is now which is in the hand. A note is pulled from where it would be by now. */
  held(i: number): Point {
    const at: Point = this.unbent(i, [0, 0, 0])
    this.hand.from([...at], this.time)
    this.hand.bend(at)
    drifted(at, this.time, this.sway)
    return at
  }

  /** Where a cell would be if nothing pulled at it. Written into `to`. */
  unbent<To extends number[]>(i: number, to: To): To {
    const { at, from, part, cells } = this
    const by = this.hand.folders.get(this.rows[cells!.own[i * 4 + 1]!]!.key)
    for (let j = 0; j < 3; j++) to[j] = mix(from[i * 4 + j]!, at[i * 4 + j]!, part) + (by?.[j] ?? 0)
    return to
  }
  /** How large it is once it has grown. */
  sizeOf(i: number): number {
    return mix(this.from[i * 4 + 3]!, this.at[i * 4 + 3]!, this.part)
  }
  /** How far everything floats now. */
  get sway(): number {
    return this.still ? 0 : SWAY
  }
  /** Where a cell is on the screen's side of all sums: glided, bent and floating. Written into `to`. */
  where(i: number, to: number[]): void {
    const { now } = this.cells!
    for (let j = 0; j < 3; j++) to[j] = now[i * 4 + j]!
    drifted(to, this.time, this.sway)
  }
  /** The same for a place that belongs to the region `f`, and by `part` to `g`. Changes `at`. */
  place(at: number[], f: number, g: number, part: number): void {
    shifted(at, this.shifts, f, g, part)
    this.hand.bend(at)
    drifted(at, this.time, this.sway)
  }
}

/** At the beginning the bodies come first, and then each note once an arm has come to it. */
function wakesAfter({ at, own, paths, regions }: Brain, i: number): number {
  if (i >= paths.length) return 0
  const { at: middle, reach } = regions[own[i * 4 + 1]!]!
  const far = lengthOf(at[i * 4]! - middle[0], at[i * 4 + 1]! - middle[1], at[i * 4 + 2]! - middle[2]) / reach
  return 0.2 + WAKES * 0.6 * Math.min(1, far)
}
