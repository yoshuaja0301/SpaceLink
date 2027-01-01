/**
 * SpaceLink — from where the neurons are looked at: turning, coming nearer, and
 * the way to a note. Sums only, no screen in here.
 */
import { ABOVE, LENS, NODS, SWAYS } from '../../core/brain/known'
import type { Box } from './names'

export const clamp = (value: number, least: number, most: number): number => (value < least ? least : value > most ? most : value)
export const mix = (from: number, to: number, part: number): number => from + (to - from) * part
/** 0 before `from`, 1 after `to`, and a soft way between them. */
export function ease(from: number, to: number, value: number): number {
  const part = clamp((value - from) / (to - from), 0, 1)
  return part * part * (3 - 2 * part)
}

type Place = [number, number, number]

/** How near one can come at most, and how far away one can go. */
export const NEAREST = 26
const NEAREST_OF_FEW = 4
export const FARTHEST = 0.6
/** Half of how wide the body of a common note is in pixels, once one is as near as one can be, and how much of the picture that is at most: its arms have to have room, too. */
const LARGEST = 64
const LARGEST_PART = 0.09
/** From here on the way in leads to what there is to see from near. */
const LEADS = 1.2
/** So much of the picture it moves at most while one comes 2.7 times as near, or it would feel like a pull. */
const LEADS_BY = 0.45
/** To what was searched for one is led all the way: from the edge of the picture, too, one arrives there with the last step. */
const LEADS_TO_FOUND = 0.6
/** Up and down it turns to here, or it would turn over. */
const STEEPEST = (80 / 180) * Math.PI
/** A picture that is so much higher than wide has all of it turned by a quarter: so it fills a phone, and each folder keeps its place among the others. */
const ROLLS = 0.8
/** What of the picture is left free for names and buttons: above, to the right, below, to the left. */
const EDGES = { rolled: [0.1, 0.03, 0.1, 0.02], small: [0.09, 0.02, 0.07, 0.02], wide: [0.055, 0.09, 0.03, 0.025] } as const
/** So near the edge, as a part of the picture, what is moved by keys takes the picture with it. */
const BORDER = 0.08
/** After a long quiet it does so more slowly. */
const SLOWLY = 0.35

/** 4 x 4, one column after the other, as WebGL reads it. */
export type Matrix = Float32Array

function times(a: Matrix, b: Matrix): Matrix {
  const all = new Float32Array(16)
  for (let column = 0; column < 16; column += 4) {
    for (let row = 0; row < 4; row++) {
      all[column + row] = a[row]! * b[column]! + a[4 + row]! * b[column + 1]! + a[8 + row]! * b[column + 2]! + a[12 + row]! * b[column + 3]!
    }
  }
  return all
}

/** From where it is seen in one frame, and all that is needed to say where something is on the screen. */
export interface Eye {
  matrix: Matrix
  at: Place
  /** To the right, up and towards the eye, as directions in the network. */
  right: Place
  top: Place
  back: Place
  /** How deep that is which one looks at. It is the sharpest. */
  distance: number
  /** Points of the canvas for a length of 1 at the depth of 1. */
  scale: number
}

/** Where a place is in the picture, 0 to 1 from the left and from the top, and how deep. Written into `to`. */
export function project(m: Matrix, x: number, y: number, z: number, to: Float32Array | number[], o = 0): void {
  const deep = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!
  to[o] = ((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / deep) * 0.5 + 0.5
  to[o + 1] = 0.5 - ((m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / deep) * 0.5
  to[o + 2] = deep
}

/** In which part of `room` something that is `shape` times as wide as high is seen best: large, and little of it covered by `walls`. */
export function freest(walls: readonly Box[], room: Box, shape: number): Box {
  const [left, top, right, below] = [room.x, room.y, room.x + room.w, room.y + room.h]
  const among = (all: number[], least: number, most: number): number[] => [...new Set(all.filter((one) => one > least && one < most))]
  // From a wall on, or as large as it can be and at the edge.
  const [wide, high] = walls.length > 0 ? [(below - top) * shape, (right - left) / shape] : [Infinity, Infinity]
  const lefts = [left, ...among([right - wide, ...walls.map(({ x, w }) => x + w)], left, right)]
  const rights = [right, ...among([left + wide, ...walls.map(({ x }) => x)], left, right)]
  const tops = [top, ...among([below - high, ...walls.map(({ y, h }) => y + h)], top, below)]
  const lows = [below, ...among([top + high, ...walls.map(({ y }) => y)], top, below)]
  const each = 12
  let best = room
  let most = 0
  for (const x of lefts) {
    for (const end of rights) {
      for (const y of tops) {
        for (const low of lows) {
          const [w, h] = [end - x, low - y]
          const high = Math.min(h, w / shape)
          if (high * 1.001 < most) continue
          const [rx, ry] = [(high * shape) / 2, high / 2]
          let covered = 0
          let all = 0
          for (let k = 0; k < each * each; k++) {
            const a = (((k % each) + 0.5) / each) * 2 - 1
            const b = ((Math.floor(k / each) + 0.5) / each) * 2 - 1
            if (a * a + b * b > 1) continue
            all++
            const [px, py] = [x + w / 2 + a * rx, y + h / 2 + b * ry]
            if (walls.some((wall) => px > wall.x && px < wall.x + wall.w && py > wall.y && py < wall.y + wall.h)) covered++
          }
          const good = high * (1 - (2 * covered) / all)
          if (good > most * 1.001) [most, best] = [good, { x, y, w, h }]
        }
      }
    }
  }
  return best
}

/** From where one looks: the place one looks at, away from the middle of all. */
export interface Aim {
  yaw: number
  pitch: number
  zoom: number
  x: number
  y: number
  z: number
}

export interface Advance {
  /** Nothing moves by itself. */
  still: boolean
  /** Whether it may sway just now. */
  turns: boolean
  /** It was quiet for long. */
  slowly: boolean
}

const WHOLE: Aim = { yaw: 0, pitch: 0, zoom: 1, x: 0, y: 0, z: 0 }

export class Camera implements Aim {
  yaw = WHOLE.yaw
  pitch = WHOLE.pitch
  zoom = WHOLE.zoom
  x = 0
  y = 0
  z = 0
  held = false
  /** The size of a common note: it says how near one can come. */
  common = 0.015
  /** What all of it takes, from the left to the right and from below to above. It glides there. */
  private box: readonly [number, number, number, number] = [-1, 1, -0.6, 0.6]
  private boxTo = this.box
  private boxLater: typeof this.box | null = null
  private wide = 1
  private high = 1
  /** Where in the picture all of it is to be, in pixels, and where it is on its way there. */
  private roomTo: Box = { x: 0, y: 0, w: 1, h: 1 }
  private room = this.roomTo
  /** So many pixels all of it stands aside, for what is chosen not to be covered, and will. */
  private aside = [0, 0]
  private asideTo = this.aside
  private swing = [0, 0]
  private way: { from: Aim; to: Aim; begun: number; takes: number } | null = null
  private clock = 0
  /** The time of the swaying: it stands while one looks at something. */
  private sway = 0
  private sways = 1

  get goes(): boolean {
    return this.way !== null || Math.abs(this.swing[0]!) + Math.abs(this.swing[1]!) > 0.02 || this.moves
  }
  /** It is on its way to another room, or to another size. */
  private get moves(): boolean {
    const { room, roomTo, box, boxTo, aside, asideTo } = this
    return Math.abs(aside[0]! - asideTo[0]!) + Math.abs(aside[1]! - asideTo[1]!) + Math.abs(room.x - roomTo.x) + Math.abs(room.y - roomTo.y) + Math.abs(room.w - roomTo.w) + Math.abs(room.h - roomTo.h) > 0.5 || box.some((one, k) => Math.abs(one - boxTo[k]!) > 0.001)
  }

  get aim(): Aim {
    const { yaw, pitch, zoom, x, y, z } = this.way?.to ?? this
    return { yaw, pitch, zoom, x, y, z }
  }

  private get rolls(): boolean {
    return this.wide / this.high < ROLLS
  }
  /** How wide and how high all of it is as one sees it. */
  private get size(): [number, number] {
    const [left, right, low, top] = this.box
    return this.rolls ? [top - low, right - left] : [right - left, top - low]
  }
  /** The picture without its edges. */
  private get free(): Box {
    const [top, right, low, left] = this.rolls ? EDGES.rolled : this.wide < 1000 ? EDGES.small : EDGES.wide
    return { x: left * this.wide, y: top * this.high, w: (1 - left - right) * this.wide, h: (1 - top - low) * this.high }
  }

  /** How wide and high the picture is. */
  fit(wide: number, high: number): void {
    if (this.wide === Math.max(1, wide) && this.high === Math.max(1, high)) return
    this.wide = Math.max(1, wide)
    this.high = Math.max(1, high)
    this.room = this.roomTo = this.free
    // Whoever saw all of it sees all of it in another window as well, with what a hand put somewhere.
    const { yaw, pitch, zoom, x, y, z } = this.aim
    if (this.boxLater && Math.hypot(Math.sin(yaw / 2), pitch, zoom - 1, x, y, z) < 0.01) this.show(this.boxLater, true)
  }
  /** What there is to be seen: `Brain.box`. */
  show(box: readonly [number, number, number, number], atOnce: boolean): void {
    this.boxTo = box
    this.boxLater = null
    if (atOnce) this.box = box
  }
  /** The same, but nothing moves on the screen before somebody asks for the whole, or the window is another one: a hand has just put something there. */
  showLater(box: readonly [number, number, number, number]): void {
    this.boxLater = box
  }
  /** All of it goes where these cover it least, `atOnce` when nobody sees it yet. */
  makeRoom(walls: readonly Box[], atOnce: boolean): void {
    const [w, h] = this.size
    this.roomTo = freest(walls, this.free, w / h)
    if (atOnce) this.room = this.roomTo
  }
  /**
   * What is at this place comes out from under these, the shortest way, so that so much around it is free, or as much
   * as can be. That is where it will be once the way there is gone. Without a place nothing stands aside any more.
   */
  uncover(at: ArrayLike<number> | null, around: number, walls: readonly Box[], atOnce: boolean): void {
    this.asideTo = [0, 0]
    if (at) {
      const { wide, high } = this
      const { scale, spot } = this.there
      const [x, y, deep] = spot(at)
      for (let far = (around * scale) / deep; far > 1; far *= 0.8) {
        const isFree = (a: number, b: number): boolean => walls.every((wall) => a <= wall.x - far || a >= wall.x + wall.w + far || b <= wall.y - far || b >= wall.y + wall.h + far)
        if (isFree(x, y)) break
        const [across, down] = [walls.flatMap((wall) => [wall.x - far, wall.x + wall.w + far]), walls.flatMap((wall) => [wall.y - far, wall.y + wall.h + far])]
        const best = [x, ...across]
          .flatMap((a) => [y, ...down].map((b) => [a, b] as const))
          .filter(([a, b]) => Math.min(a, wide - a, b, high - b) >= far && isFree(a, b))
          .sort((one, other) => Math.hypot(one[0] - x, one[1] - y) - Math.hypot(other[0] - x, other[1] - y))[0]
        if (!best) continue
        this.asideTo = [best[0] - x, best[1] - y]
        break
      }
    }
    if (atOnce) this.aside = this.asideTo
  }

  /** From where one looks once the way there is gone, and where in the picture a place is then: in pixels, and how deep. */
  private get there(): Eye & { spot(at: ArrayLike<number>, o?: number): Place } {
    const now = { ...this }
    Object.assign(this, this.aim, { room: this.roomTo, box: this.boxTo, aside: this.asideTo })
    const eye = this.look(this.high)
    Object.assign(this, now)
    return {
      ...eye,
      spot: (at, o = 0) => {
        const to: Place = [0, 0, 0]
        project(eye.matrix, at[o]!, at[o + 1]!, at[o + 2]!, to)
        return [to[0] * this.wide, to[1] * this.high, to[2]]
      },
    }
  }
  /** Whether one of these will be in the picture then: places of four numbers each. */
  sees(all: ArrayLike<number>): boolean {
    const { spot } = this.there
    for (let o = 0; o < all.length; o += 4) {
      const [x, y, deep] = spot(all, o)
      if (deep > 0 && x > 0 && x < this.wide && y > 0 && y < this.high) return true
    }
    return false
  }
  /** What is at this place stays in the picture. Where it goes on by steps one goes with it from the edge on. Else one comes to it, but not where one sees all of it anyway. */
  follow(at: ArrayLike<number>, steps: boolean, still: boolean): void {
    const { spot, right, top, scale } = this.there
    const [x, y, deep] = spot(at)
    const border = steps ? BORDER : this.aim.zoom > LEADS ? BORDER * 3 : 0
    const over = (is: number, size: number): number => is - clamp(is, size * border, size * (1 - border))
    const [across, down] = [over(x, this.wide), over(y, this.high)]
    if (deep > 0 && across === 0 && down === 0) return
    if (!steps) return this.go({ ...this.aim, ...this.away(at) }, still)
    const to = this.way?.to ?? this
    for (const [j, key] of (['x', 'y', 'z'] as const).entries()) to[key] += ((right[j]! * across - top[j]! * down) * deep) / scale
  }

  /** Half the height of what is seen, as a length. */
  private half(zoom = this.zoom): number {
    const [w, h] = this.size
    return (Math.max(h / Math.max(1, this.room.h), w / Math.max(1, this.room.w)) * this.high) / 2 / zoom
  }
  /** The length of one pixel, there where one looks at. */
  private pixel(zoom = this.zoom): number {
    return (this.half(zoom) * 2) / this.high
  }
  private distance(zoom = this.zoom): number {
    return this.half(zoom) / LENS
  }
  /** How far what one looks at is from the middle of the picture, in pixels: from near only for what is chosen. */
  get beside(): readonly [number, number] {
    const part = 1 - ease(1, 2, this.zoom)
    return [(this.room.x + this.room.w / 2 - this.wide / 2) * part + this.aside[0]!, (this.room.y + this.room.h / 2 - this.high / 2) * part + this.aside[1]!]
  }

  /** How near one can come: so near that a common note is a cell with arms. */
  get nearest(): number {
    return clamp((Math.min(LARGEST, LARGEST_PART * Math.min(this.wide, this.high)) * this.pixel(1)) / this.common, NEAREST_OF_FEW, NEAREST)
  }

  /** To the right, up and towards the eye, as directions in the network: with the swaying. */
  private get seen(): [right: Place, top: Place, back: Place] {
    // What one looks at from near would run away: there it sways less.
    const less = 1 / Math.sqrt(Math.max(1, this.zoom))
    const yaw = this.yaw + SWAYS * Math.sin(this.sway * 0.098 + 0.35) * less
    const pitch = this.pitch + (NODS * Math.sin(this.sway * 0.071 + 1) + ABOVE) * less
    const flat = Math.cos(pitch)
    const back: Place = [flat * Math.sin(yaw), Math.sin(pitch), flat * Math.cos(yaw)]
    const right: Place = [Math.cos(yaw), 0, -Math.sin(yaw)]
    const top: Place = [back[1] * right[2], back[2] * right[0] - back[0] * right[2], -back[1] * right[0]]
    if (!this.rolls) return [right, top, back]
    const turned = ([x, y, z]: Place): Place => [-y, x, z]
    return [turned(right), turned(top), turned(back)]
  }

  /** It is held and turned by so many pixels, and goes on a little when it is let go. */
  turn(right: number, down: number, seconds: number): void {
    // From near what is under the finger goes with it, as far before the middle as it is wide there. From far it is
    // faster, so that half a screen is half a turn, however many folders lie side by side.
    const [w, h] = this.size
    const each = (this.pixel(1) / (Math.max(w, h) / 2)) * mix(2.4, 1.2, ease(1, 3, this.zoom))
    this.stand()
    this.yaw -= right * each
    this.pitch = clamp(this.pitch + down * each, -STEEPEST, STEEPEST)
    if (seconds <= 0) return
    // The mean of the last moments: one single movement of a finger says little.
    const part = 1 - Math.exp(-seconds * 30)
    this.swing = [mix(this.swing[0]!, (-right * each) / seconds, part), mix(this.swing[1]!, (down * each) / seconds, part)]
  }

  /** By an angle, for the keys. */
  turnBy(yaw: number, pitch: number, still: boolean): void {
    const from = this.aim
    this.go({ ...from, yaw: from.yaw + yaw, pitch: clamp(from.pitch + pitch, -STEEPEST, STEEPEST) }, still, 0.35)
  }

  /** Ends whatever movement there was. */
  stand(): void {
    this.way = null
    this.swing = this.held ? this.swing : [0, 0]
  }

  letGo(sinceMoved: number): void {
    this.held = false
    // Held still before it was let go: it is to stay there.
    if (sinceMoved > 0.08) this.swing = [0, 0]
    const fast = Math.hypot(this.swing[0]!, this.swing[1]!)
    if (fast > 4) this.swing = this.swing.map((one) => (one * 4) / fast)
  }

  /**
   * `factor` times as near, and what is `x`, `y` pixels from the middle of the picture stays under the finger:
   * something that lies by `near` before the place one looks at. One comes to that, too, and then turns around it.
   * `lead` is asked on the way in. It moves this to where there is something to see, when one is as near as one can
   * be, and says whether that was searched for. A part of the way is gone with each step, so that one arrives there
   * with the last.
   */
  nearer(factor: number, x: number, y: number, near = 0, lead?: () => boolean): void {
    this.stand()
    const before = this.zoom
    const nearest = Math.max(before, this.nearest)
    this.zoomTo(clamp(before * factor, FARTHEST, nearest), x, y, near)
    if (!lead || factor <= 1 || this.zoom < LEADS) return
    const here = this.aim
    this.zoomTo(nearest, x, y, near * (before / here.zoom))
    const { x: a, y: b, z: c } = this
    const most = lead() ? LEADS_TO_FOUND * Math.max(this.wide, this.high) : LEADS_BY * Math.min(this.wide, this.high)
    const way = { x: this.x - a, y: this.y - b, z: this.z - c, yaw: this.yaw - here.yaw, pitch: this.pitch - here.pitch }
    Object.assign(this, here)
    const far = Math.hypot(way.x, way.y, way.z, way.yaw, way.pitch) / this.pixel()
    if (far < 1) return
    // As much of the way on the screen with each step, however near one is already, and at the end all that is left.
    const done = 1 - (1 / here.zoom - 1 / nearest) / (1 / before - 1 / nearest) || 1
    const part = Math.min(done, (most * Math.log(factor)) / far)
    for (const key of ['x', 'y', 'z', 'yaw', 'pitch'] as const) this[key] += way[key] * part
    this.keep()
  }

  private zoomTo(zoom: number, x: number, y: number, near: number): void {
    const left = zoom > this.zoom ? near * (this.zoom / zoom) : near
    // The place under the finger, away from the one that is looked at: before and after.
    const was = this.awayAt(x, y, near)
    this.zoom = zoom
    const is = this.awayAt(x, y, left)
    this.move([was[0] - is[0], was[1] - is[1], was[2] - is[2]])
  }
  /** What is seen `x`, `y` pixels from the middle of the picture, and lies by `near` before the place one looks at: how far it is from that, as a length in each direction. */
  private awayAt(x: number, y: number, near: number): Place {
    const [right, top, back] = this.seen
    const [aside, below] = this.beside
    const each = this.pixel() * (1 - near / this.distance())
    const [a, b] = [(x - aside) * each, (below - y) * each]
    return [0, 1, 2].map((j) => right[j]! * a + top[j]! * b + back[j]! * near) as Place
  }
  private move([x, y, z]: Place): void {
    this.x += x
    this.y += y
    this.z += z
    this.keep()
  }

  /** It is shifted by so many pixels, and with it what lies by `near` before the place one looks at, to which one comes by `to`. */
  push(right: number, down: number, near = 0, to = 0): void {
    const [a, b, c] = this.seen
    const each = this.pixel() * (1 - near / this.distance())
    this.move([0, 1, 2].map((j) => (b[j]! * down - a[j]! * right) * each + c[j]! * to) as Place)
  }

  /** One never goes so far that nothing is left to be seen. What a hand has just put somewhere is to be seen, too. */
  private keep(): void {
    const { box, boxLater } = this
    const far = mix(0.35, 0.5, ease(1, 2, this.zoom))
    const within = (value: number, k: 0 | 2): number => {
      const ends = [box, boxLater ?? box].flatMap((one) => {
        const middle = (one[k] + one[k + 1]! - box[k] - box[k + 1]!) / 2
        const wide = (one[k + 1]! - one[k]) * far
        return [middle - wide, middle + wide]
      })
      return clamp(value, Math.min(...ends), Math.max(...ends))
    }
    this.x = within(this.x, 0)
    this.y = within(this.y, 2)
    const deep = (box[3] - box[2]) * 0.4
    this.z = clamp(this.z, -deep, deep)
  }

  whole(still: boolean): void {
    if (this.boxLater) this.show(this.boxLater, still)
    this.go({ ...WHOLE }, still)
  }

  /** Comes to a place, as one sees it from the front. */
  face(at: ArrayLike<number>, zoom: number, still: boolean): void {
    this.go({ yaw: 0.1, pitch: ABOVE, zoom, ...this.away(at) }, still)
  }
  /** A place away from the middle of all, as an aim has it. */
  private away(at: ArrayLike<number>): Pick<Aim, 'x' | 'y' | 'z'> {
    const [left, right, low, top] = this.boxTo
    return { x: at[0]! - (left + right) / 2, y: at[1]! - (low + top) / 2, z: at[2]! }
  }

  private go(to: Aim, still: boolean, takes?: number): void {
    this.swing = [0, 0]
    // The short way around.
    const goal = { ...to, yaw: to.yaw - Math.round((to.yaw - this.yaw) / (2 * Math.PI)) * 2 * Math.PI }
    if (still) {
      this.way = null
      Object.assign(this, goal)
      return
    }
    const from = { yaw: this.yaw, pitch: this.pitch, zoom: this.zoom, x: this.x, y: this.y, z: this.z }
    const far = Math.hypot(goal.yaw - from.yaw, goal.pitch - from.pitch) + Math.abs(Math.log(goal.zoom / from.zoom)) * 0.6 + Math.hypot(goal.x - from.x, goal.y - from.y, goal.z - from.z)
    if (far < 0.001) return
    this.way = { from, to: goal, begun: this.clock, takes: takes ?? clamp(0.7 + far * 0.35, 0.8, 1.6) }
  }

  advance(seconds: number, { still, turns, slowly }: Advance): void {
    this.clock += seconds
    if (this.moves) {
      const part = still ? 1 : 1 - Math.exp(-seconds * 3)
      const { room: a, roomTo: b } = this
      this.room = { x: mix(a.x, b.x, part), y: mix(a.y, b.y, part), w: mix(a.w, b.w, part), h: mix(a.h, b.h, part) }
      this.box = this.box.map((one, k) => mix(one, this.boxTo[k]!, part)) as unknown as typeof this.box
      this.aside = this.aside.map((one, k) => mix(one, this.asideTo[k]!, part))
    } else [this.room, this.box, this.aside] = [this.roomTo, this.boxTo, this.asideTo]
    this.sways += ((turns && !this.held ? (slowly ? SLOWLY : 1) : 0) - this.sways) * (1 - Math.exp(-seconds * 1.6))
    if (!still) this.sway += seconds * this.sways
    if (this.way) {
      const { from, to, begun, takes } = this.way
      const t = clamp((this.clock - begun) / takes, 0, 1)
      const part = t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2
      this.yaw = mix(from.yaw, to.yaw, part)
      this.pitch = mix(from.pitch, to.pitch, part)
      this.zoom = Math.exp(mix(Math.log(from.zoom), Math.log(to.zoom), part))
      // It goes on aiming while it comes nearer, so that the place does not run across the picture.
      const gone = Math.abs(from.zoom - to.zoom) < 0.05 ? part : clamp((1 / from.zoom - 1 / this.zoom) / (1 / from.zoom - 1 / to.zoom), 0, 1)
      for (const key of ['x', 'y', 'z'] as const) this[key] = mix(from[key], to[key], gone)
      if (t === 1 || still) {
        Object.assign(this, to)
        this.way = null
      }
      return
    }
    if (this.held) return
    if (still) {
      this.swing = [0, 0]
      return
    }
    this.yaw += this.swing[0]! * seconds
    this.pitch = clamp(this.pitch + this.swing[1]! * seconds, -STEEPEST, STEEPEST)
    const less = Math.exp(-seconds * 3)
    this.swing = [this.swing[0]! * less, this.swing[1]! * less]
  }

  /** `deep`: the height of the picture in points of the canvas. */
  look(deep: number): Eye {
    const [right, top, back] = this.seen
    const distance = this.distance()
    const pixel = this.pixel()
    const [aside, below] = this.beside
    const [left, end, low, high] = this.box
    const middle = [(left + end) / 2 + this.x, (low + high) / 2 + this.y, this.z]
    const at = [0, 1, 2].map((j) => middle[j]! + back[j]! * distance - right[j]! * aside * pixel + top[j]! * below * pixel) as Place
    const near = distance * 0.02
    const far = distance + 9
    const up = 1 / LENS
    const lens = new Float32Array([(up * this.high) / this.wide, 0, 0, 0, 0, up, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0])
    const dot = (a: readonly number[]) => a[0]! * at[0] + a[1]! * at[1] + a[2]! * at[2]
    const stand = new Float32Array([right[0], top[0], back[0], 0, right[1], top[1], back[1], 0, right[2], top[2], back[2], 0, -dot(right), -dot(top), -dot(back), 1])
    return { matrix: times(lens, stand), at, right, top, back, distance, scale: deep / 2 / LENS }
  }
}
