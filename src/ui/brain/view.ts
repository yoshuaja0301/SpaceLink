/**
 * SpaceLink — from where the brain is looked at: turning, coming nearer, and
 * the way to a note. Sums only, no screen in here.
 */

import type { Box } from './names'

export const clamp = (value: number, least: number, most: number): number => (value < least ? least : value > most ? most : value)
export const mix = (from: number, to: number, part: number): number => from + (to - from) * part
/** 0 before `from`, 1 after `to`, and a soft way between them. */
export function ease(from: number, to: number, value: number): number {
  const part = clamp((value - from) / (to - from), 0, 1)
  return part * part * (3 - 2 * part)
}

/**
 * How many pixels wide the body of a neuron is drawn that would be `size` wide.
 * From far even a large one is a dot, from near it becomes a cell. The program
 * of the card works it out in the same way.
 */
export const bodyOf = (size: number): number => size / (1 + Math.max(0, size - 7) / mix(17, 95, ease(12, 30, size)))

/** So many points a way has that was made rounder `times` times. */
export const rounded = (count: number, times: number): number => (count - 1) * times + 1

/** The same way with more points on it, so that no corners are seen from near. It still goes through each of its own. */
export function rounder(way: ArrayLike<number>, o: number, count: number, times: number, to: Float32Array): void {
  let n = 0
  for (let i = 0; i < count - 1; i++) {
    const a = o + Math.max(0, i - 1) * 3
    const b = o + i * 3
    const c = o + (i + 1) * 3
    const d = o + Math.min(count - 1, i + 2) * 3
    for (let k = 0; k < times; k++) {
      const t = k / times
      for (let j = 0; j < 3; j++) {
        const [pa, pb, pc, pd] = [way[a + j]!, way[b + j]!, way[c + j]!, way[d + j]!]
        to[n++] = pb + 0.5 * t * (pc - pa + t * (2 * pa - 5 * pb + 4 * pc - pd + t * (3 * (pb - pc) + pd - pa)))
      }
    }
  }
  for (let j = 0; j < 3; j++) to[n++] = way[o + (count - 1) * 3 + j]!
}

/** How near one can come where there are many notes, and where there are only a few, and how far away one can go. */
export const NEAREST = 7
const NEAREST_OF_FEW = 3.6
export const FARTHEST = 0.6
/** From here on the way in leads to what there is to see from near. */
const LEADS = 1.2
/** So much of the picture it moves at most while one comes 2.7 times as near, or it would feel like a pull. */
const LEADS_BY = 0.45
/** The brain as it stands at the beginning, a little from the front and from above. */
const WHOLE = { yaw: 1.02, pitch: 0.2, zoom: 1 }
const LOWEST = -1.2
const HIGHEST = 1.35
/** Half the angle of the lens, as its tangent. Small, so that the brain is not bent. */
const LENS = 0.21
/** Nearer than this the lens becomes longer instead: the eye never goes into the brain. */
const NEVER_NEARER = 2.9
/** Half the width and the height of what is seen of the brain from the side, and how far its middle is above that of the picture. */
const BODY = { wide: 1.06, high: 0.75, up: 0.1 }
/** Pixels around the brain for the names of the folders, and for the buttons below. */
const ROOM = { beside: 24, above: 56, below: 90 }
/** Nearer than this one looks at a part of it, and that is in the middle. */
const NEAR = 2
/** Once around in 114 seconds. */
const TURNS = 0.055
/** One degree in a second, once nothing happened for a while. */
const TURNS_SLOWLY = Math.PI / 180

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

/** Where the brain is seen from in one frame, and all that is needed to say where something is on the screen. */
export interface Eye {
  matrix: Matrix
  at: [number, number, number]
  /** To the right, up and towards the eye, as directions in the brain. */
  right: [number, number, number]
  top: [number, number, number]
  back: [number, number, number]
  /** Where the light comes from: over the left shoulder, wherever one stands. */
  lamp: [number, number, number]
  distance: number
  /** Points of the screen for a length of 1 at the depth of 1. */
  scale: number
}

/** Where a place is in the picture, 0 to 1 from the left and from the top, and how deep. Written into `to`. */
export function project(m: Matrix, x: number, y: number, z: number, to: Float32Array | number[], o = 0): void {
  const deep = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!
  to[o] = ((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / deep) * 0.5 + 0.5
  to[o + 1] = 0.5 - ((m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / deep) * 0.5
  to[o + 2] = deep
}

/** How far away from the middle the brain is covered least, in pixels. It goes no farther than it has to. */
export function freest(walls: readonly Box[], wide: number, high: number, pixel: number): [number, number] {
  const step = 16
  const [rx, ry] = [BODY.wide / pixel, BODY.high / pixel]
  const [x, y] = [wide / 2, high / 2 - BODY.up / pixel]
  const most = (room: number): number => Math.max(0, Math.floor(room / step))
  const [left, right] = [most(x - rx - ROOM.beside), most(wide - x - rx - ROOM.beside)]
  const [up, down] = [most(y - ry - ROOM.above), most(high - y - ry - ROOM.below)]
  const each = 12
  let best: [number, number] = [0, 0]
  let least = Infinity
  for (let i = -left; i <= right; i++) {
    for (let j = -up; j <= down; j++) {
      const [cx, cy] = [x + i * step, y + j * step]
      let covered = 0
      for (const wall of walls) {
        if (wall.x > cx + rx || wall.y > cy + ry || wall.x + wall.w < cx - rx || wall.y + wall.h < cy - ry) continue
        let points = 0
        for (let k = 0; k < each * each; k++) {
          const a = (wall.x + (((k % each) + 0.5) / each) * wall.w - cx) / rx
          const b = (wall.y + ((Math.floor(k / each) + 0.5) / each) * wall.h - cy) / ry
          if (a * a + b * b < 1) points++
        }
        covered += (points / (each * each)) * wall.w * wall.h
      }
      const worse = covered / (Math.PI * rx * ry) + (Math.hypot(i, j) * step * 0.1) / high
      if (worse < least) {
        least = worse
        best = [i * step, j * step]
      }
    }
  }
  return best
}

/** From where one looks. */
export interface Aim {
  yaw: number
  pitch: number
  zoom: number
  x: number
  y: number
}

export interface Advance {
  /** Nothing moves by itself. */
  still: boolean
  /** Whether it may turn just now. */
  turns: boolean
  /** It was quiet for long: it turns more slowly. */
  slowly: boolean
}

export class Camera {
  yaw = WHOLE.yaw
  pitch = WHOLE.pitch
  zoom = WHOLE.zoom
  /** The middle of the picture, away from the middle of the brain. Only when one is near. */
  x = 0
  y = 0
  held = false
  /** So many neurons there are. */
  many = 0
  private spin = 1
  private swing = [0, 0]
  private way: { from: Aim; to: Aim; begun: number; takes: number; dips: number } | null = null
  private clock = 0
  private wide = 1
  private high = 1
  /** How far the brain stands away from the middle of the picture, in pixels, and how far it is to stand. */
  private aside: readonly [number, number] = [0, 0]
  beside: readonly [number, number] = [0, 0]

  get goes(): boolean {
    return this.way !== null || Math.abs(this.swing[0]!) + Math.abs(this.swing[1]!) > 0.02 || this.steps
  }
  /** It is on its way to where it is covered least. */
  private get steps(): boolean {
    return Math.hypot(this.beside[0] - this.aside[0], this.beside[1] - this.aside[1]) > 0.5
  }

  get aim(): Aim {
    const { yaw, pitch, zoom, x, y } = this.way?.to ?? this
    return { yaw, pitch, zoom, x, y }
  }

  /** The brain goes where these cover it least, `atOnce` when nobody sees it yet. */
  makeRoom(walls: readonly Box[], atOnce: boolean): void {
    this.beside = freest(walls, this.wide, this.high, this.pixel(1))
    if (atOnce) this.aside = this.beside
  }

  /** How far the picture is moved now, in pixels: from near not at all. */
  private moved(): [number, number] {
    const part = 1 - ease(1.1, NEAR, this.zoom)
    return [this.aside[0] * part, this.aside[1] * part]
  }

  /** How wide and high the picture is. */
  fit(wide: number, high: number): void {
    this.wide = Math.max(1, wide)
    this.high = Math.max(1, high)
  }

  /** Half the height of what is seen, in lengths of the brain. */
  private half(zoom = this.zoom): number {
    const shape = this.wide / this.high
    return Math.max(1.02 / 0.86, 1.13 / shape) / zoom
  }

  /** Lengths of the brain for one pixel. */
  private pixel(zoom = this.zoom): number {
    return (this.half(zoom) * 2) / this.high
  }

  /** How near one can come: so near that there is still a handful of neurons in a picture of this size. */
  get nearest(): number {
    return clamp(0.17 * this.half(1) * Math.sqrt((this.many * this.wide) / this.high), NEAREST_OF_FEW, NEAREST)
  }

  private get distance(): number {
    return Math.max(this.half() / LENS, NEVER_NEARER)
  }
  /** The stem hangs down, so the brain stands a little above the middle. */
  private get low(): number {
    return -0.1 / Math.max(1, this.zoom)
  }

  /** How far to the right and up in the brain that is which lies `x`, `y` pixels from the middle of the picture, and by `near` before the middle of the brain. */
  private placeAt(x: number, y: number, near: number): [number, number] {
    const [aside, below] = this.moved()
    const each = this.pixel() * (1 - near / this.distance)
    return [this.x + (x - aside) * each, this.y + this.low - (y - below) * each]
  }

  /** It is held and turned by so many pixels, and goes on a little when it is let go. */
  turn(right: number, down: number, seconds: number): void {
    // What is under the finger goes with it, a little faster from far, so that half a screen is half a turn.
    const each = this.pixel() * mix(1.9, 1.05, ease(1, 3, this.zoom))
    this.stand()
    this.yaw -= right * each
    this.pitch = clamp(this.pitch + down * each, LOWEST, HIGHEST)
    if (seconds <= 0) return
    // The mean of the last moments: one single movement of a finger says little.
    const part = 1 - Math.exp(-seconds * 30)
    this.swing = [mix(this.swing[0]!, (-right * each) / seconds, part), mix(this.swing[1]!, (down * each) / seconds, part)]
  }

  /** By an angle, for the keys. */
  turnBy(yaw: number, pitch: number, still: boolean): void {
    const from = this.way?.to ?? this
    this.go({ yaw: from.yaw + yaw, pitch: clamp(from.pitch + pitch, LOWEST, HIGHEST), zoom: from.zoom, x: from.x, y: from.y }, still, 0.35)
  }

  /** Ends whatever movement there was. */
  stand(): void {
    this.way = null
    this.swing = this.held ? this.swing : [0, 0]
  }

  letGo(sinceMoved: number): void {
    this.held = false
    this.spin = 0
    // Held still before it was let go: it is to stay there.
    if (sinceMoved > 0.08) this.swing = [0, 0]
    const fast = Math.hypot(this.swing[0]!, this.swing[1]!)
    if (fast > 4) this.swing = this.swing.map((one) => (one * 4) / fast)
  }

  /**
   * `factor` times as near, and what is `x`, `y` pixels from the middle stays under the finger: something that lies by
   * `near` before the middle of the brain. `lead` is asked on the way in. It moves this to where there is something to
   * see, when one is as near as one can be. A part of that is gone with each step, so that one arrives there with the last.
   */
  nearer(factor: number, x: number, y: number, near = 0, lead?: () => void): void {
    this.stand()
    const before = this.zoom
    const nearest = Math.max(before, this.nearest)
    this.zoomTo(clamp(before * factor, FARTHEST, nearest), x, y, near)
    if (!lead || factor <= 1 || this.zoom < LEADS) return
    const here = this.aim
    this.zoomTo(nearest, x, y, near)
    const { x: right, y: up } = this
    lead()
    const way = { x: this.x - right, y: this.y - up, yaw: this.yaw - here.yaw, pitch: this.pitch - here.pitch }
    Object.assign(this, here)
    const far = Math.hypot(way.x, way.y, way.yaw, way.pitch) / this.pixel()
    if (far < 1) return
    // As much of the way on the screen with each step, however near one is already, and at the end all that is left.
    const done = 1 - (1 / here.zoom - 1 / nearest) / (1 / before - 1 / nearest) || 1
    const part = Math.min(done, (LEADS_BY * Math.min(this.wide, this.high) * Math.log(factor)) / far)
    for (const key of ['x', 'y', 'yaw', 'pitch'] as const) this[key] += way[key] * part
    this.keep()
  }

  private zoomTo(zoom: number, x: number, y: number, near: number): void {
    const [right, up] = this.placeAt(x, y, near)
    this.zoom = zoom
    const [a, b] = this.placeAt(x, y, near)
    this.x += right - a
    this.y += up - b
    this.keep()
  }

  /** Two fingers push it along, and with it what lies by `near` before the middle of the brain. */
  push(right: number, down: number, near = 0): void {
    const each = this.pixel() * (1 - near / this.distance)
    this.x -= right * each
    this.y += down * each
    this.keep()
  }

  /** The whole brain is in the middle; the nearer one is, the farther one may go from there. */
  private keep(): void {
    const reach = Math.min(0.95, 1.35 * Math.max(0, 1 - 1 / this.zoom))
    const far = Math.hypot(this.x, this.y)
    if (far > reach) {
      this.x *= reach / far
      this.y *= reach / far
    }
  }

  whole(still: boolean): void {
    this.go({ ...WHOLE, x: 0, y: 0 }, still)
  }

  /** Brings a place with this way out to the front. */
  face(at: ArrayLike<number>, up: ArrayLike<number>, zoom: number, still: boolean): void {
    // What lies quite on top or below is seen as well from this side as from any other.
    const goal = Math.atan2(up[0]!, up[2]!) - this.yaw
    const yaw = this.yaw + (goal - Math.round(goal / (2 * Math.PI)) * 2 * Math.PI) * ease(0.15, 0.55, Math.hypot(up[0]!, up[2]!))
    const pitch = clamp(Math.asin(clamp(up[1]!, -1, 1)) * 0.6, -0.5, 0.9)
    // From near it stands in the middle of the picture, from far the brain does.
    const middle = ease(1.1, 2, zoom)
    const x = at[0]! * Math.cos(yaw) - at[2]! * Math.sin(yaw)
    const y = at[1]! * Math.cos(pitch) - (at[0]! * Math.sin(yaw) + at[2]! * Math.cos(yaw)) * Math.sin(pitch)
    this.go({ yaw, pitch, zoom, x: x * middle, y: (y + 0.1 / Math.max(1, zoom)) * middle }, still)
  }

  /** Turned at once, and no farther than it has to be for a place with this way out to be seen well. */
  show(up: ArrayLike<number>): void {
    const { yaw: from, pitch: level } = this
    let best = [from, level] as const
    let most = -1
    // First around it, and only when that is not enough from farther above or below too.
    for (const pitch of [level, clamp(Math.asin(clamp(up[1]!, -1, 1)) * 0.6, -0.5, 0.9)]) {
      for (let k = 0; k <= 32 && most < 0.6; k++) {
        for (const yaw of [from + k * 0.1, from - k * 0.1]) {
          const faces = (up[0]! * Math.sin(yaw) + up[2]! * Math.cos(yaw)) * Math.cos(pitch) + up[1]! * Math.sin(pitch)
          if (faces > most) [most, best] = [faces, [yaw, pitch]]
        }
      }
    }
    ;[this.yaw, this.pitch] = best
  }

  private go(to: Aim, still: boolean, takes?: number): void {
    this.swing = [0, 0]
    // The short way around.
    const yaw = to.yaw - Math.round((to.yaw - this.yaw) / (2 * Math.PI)) * 2 * Math.PI
    const goal = { ...to, yaw }
    if (still) {
      this.way = null
      Object.assign(this, goal)
      return
    }
    const far = Math.hypot(yaw - this.yaw, to.pitch - this.pitch) + Math.abs(Math.log(to.zoom / this.zoom)) * 0.6 + Math.hypot(to.x - this.x, to.y - this.y) * 0.4
    if (far < 0.001) return
    const from = { yaw: this.yaw, pitch: this.pitch, zoom: this.zoom, x: this.x, y: this.y }
    // A long way is flown a little farther off, or the folds would rush by.
    const dips = Math.min(this.zoom, to.zoom) > 1.3 ? Math.min(0.45, Math.abs(yaw - this.yaw) * 0.2) : 0
    this.way = { from, to: goal, begun: this.clock, takes: takes ?? clamp(0.65 + far * 0.32, 0.7, 1.6), dips }
  }

  advance(seconds: number, { still, turns, slowly }: Advance): void {
    this.clock += seconds
    if (this.steps) {
      const part = still ? 1 : 1 - Math.exp(-seconds * 3)
      this.aside = [mix(this.aside[0], this.beside[0], part), mix(this.aside[1], this.beside[1], part)]
    } else this.aside = this.beside
    if (this.way) {
      const { from, to, begun, takes, dips } = this.way
      const t = clamp((this.clock - begun) / takes, 0, 1)
      const part = t * t * t * (t * (t * 6 - 15) + 10)
      this.yaw = mix(from.yaw, to.yaw, part)
      this.pitch = mix(from.pitch, to.pitch, part)
      this.zoom = Math.exp(mix(Math.log(from.zoom), Math.log(to.zoom), part)) * (1 - dips * Math.sin(Math.PI * part) ** 2)
      this.x = mix(from.x, to.x, part)
      this.y = mix(from.y, to.y, part)
      if (t === 1 || still) {
        Object.assign(this, to)
        this.way = null
      }
      this.spin = 0
      return
    }
    if (this.held) {
      this.spin = 0
      return
    }
    if (still) {
      this.swing = [0, 0]
      return
    }
    this.yaw += this.swing[0]! * seconds
    this.pitch = clamp(this.pitch + this.swing[1]! * seconds, LOWEST, HIGHEST)
    const less = Math.exp(-seconds * 3)
    this.swing = [this.swing[0]! * less, this.swing[1]! * less]
    this.spin += ((turns ? (slowly ? TURNS_SLOWLY / TURNS : 1) : 0) - this.spin) * (1 - Math.exp(-seconds * 1.5))
    // What one looks at from near would run away: there it goes more slowly, on the screen too.
    this.yaw += (seconds * TURNS * this.spin) / Math.max(1, this.zoom) ** 2
  }

  /** `deep`: the height of the picture in points of the screen. */
  look(deep: number): Eye {
    const { distance, low } = this
    const lens = this.half() / distance
    const flat = Math.cos(this.pitch)
    const back: [number, number, number] = [flat * Math.sin(this.yaw), Math.sin(this.pitch), flat * Math.cos(this.yaw)]
    const right: [number, number, number] = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)]
    const top: [number, number, number] = [back[1] * right[2], back[2] * right[0] - back[0] * right[2], -back[1] * right[0]]
    const at = [0, 1, 2].map((j) => back[j]! * distance + right[j]! * this.x + top[j]! * (low + this.y)) as [number, number, number]
    const near = 0.1
    const far = 60
    const up = 1 / lens
    const [aside, below] = this.moved()
    const lensOf = new Float32Array([(up * this.high) / this.wide, 0, 0, 0, 0, up, 0, 0, (-2 * aside) / this.wide, (2 * below) / this.high, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0])
    const dot = (a: readonly number[]) => a[0]! * at[0] + a[1]! * at[1] + a[2]! * at[2]
    const stand = new Float32Array([right[0], top[0], back[0], 0, right[1], top[1], back[1], 0, right[2], top[2], back[2], 0, -dot(right), -dot(top), -dot(back), 1])
    const lamp = [0, 1, 2].map((j) => right[j]! * -0.42 + top[j]! * 0.7 + back[j]! * 0.58) as [number, number, number]
    return { matrix: times(lensOf, stand), at, right, top, back, lamp, distance, scale: deep / 2 / lens }
  }
}
