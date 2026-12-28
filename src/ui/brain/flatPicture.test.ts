/**
 * The brain without a graphics card. There is no canvas here, and nothing can
 * be done beside the page: a list of numbers has what would be seen, and the
 * drawing is done at once, or only when a test says so.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { ballOf } from '../../core/brain/ball'
import { PART, ROUND, WAY } from '../../core/brain/known'
import { YOU } from '../../core/brain/lights'
import { brainShape } from '../../core/brain/shape'
import type { Shape } from '../../core/brain/shape'
import { noFibres } from '../../core/brain/ways'
import { drawer } from './flatDraw'
import type { Drawn, Order } from './flatDraw'
import { FlatPicture } from './flatPicture'
import { Lit } from './lit'
import { startLoop } from './loop'
import type { Loop } from './loop'
import { ARC, RING, Strokes } from './picture'
import type { Colour, Frame, Neurons } from './picture'
import { skinOf } from './skin'
import { brainWith, manyNotes, testShape } from './testing'
import { bodyOf, Camera, NEAREST, project } from './view'

const paths = Array.from({ length: 30 }, (_, i) => `${i % 2 ? 'Work' : 'Home'}/Note ${i}.md`)
const links = Array.from({ length: 29 }, (_, i) => [paths[i]!, paths[i + 1]!] as [string, string])
const RED: Colour = [1, 0, 0]
const BLUE: Colour = [0, 0, 1]
const GREY: Colour = [0.5, 0.5, 0.5]

/** Draws beside the page. What it is told is copied, as it would be. */
class TestWorker {
  static all: TestWorker[] = []
  /** Whether each picture is ready at once. */
  static isQuick = true
  /** How a computer is where none can be started, or none ever comes. */
  static fails = false
  /** How long each part takes, where a test has to know. */
  static takes: ((drawn: Drawn) => number) | null = null
  orders: Order[] = []
  waits: Order[] = []
  ended = false
  onmessage: ((event: { data: Drawn }) => void) | null = null
  onerror: ((event: { preventDefault(): void }) => void) | null = null
  private readonly draws = drawer((data) => this.onmessage?.({ data: { ...data, took: TestWorker.takes?.(data) ?? data.took } }))

  constructor() {
    if (TestWorker.fails) throw new Error('no worker')
    TestWorker.all.push(this)
  }
  postMessage(order: Order, moved: Transferable[]): void {
    const copy = structuredClone(order, { transfer: moved })
    this.orders.push(copy)
    this.waits.push(copy)
    if (TestWorker.isQuick) this.work()
  }
  /** Draws what was ordered. */
  work(): void {
    for (const order of this.waits.splice(0)) this.draws(order)
  }
  terminate(): void {
    this.ended = true
  }
}

/** What is on the canvas, and how often something was put there. */
let shown: { data: Uint8ClampedArray; width: number; height: number }
let puts: number
let stage: HTMLElement
let canvas: HTMLCanvasElement
let lit: Lit
let picture: FlatPicture
let cores: number

const begin = (shape: Shape = testShape()): FlatPicture => {
  stage = document.createElement('div')
  canvas = stage.appendChild(document.createElement('canvas'))
  return (picture = new FlatPicture(canvas, shape))
}

beforeEach(() => {
  TestWorker.all = []
  TestWorker.isQuick = true
  TestWorker.fails = false
  TestWorker.takes = null
  puts = 0
  cores = 4
  shown = { data: new Uint8ClampedArray(0), width: 0, height: 0 }
  vi.stubGlobal('Worker', TestWorker)
  vi.stubGlobal('ImageData', class {
    constructor(readonly data: Uint8ClampedArray, readonly width: number) {}
  })
  vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockImplementation(() => cores)
  // A canvas is empty whenever its size is set, even to what it was.
  for (const side of ['width', 'height'] as const) {
    const { set } = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, side)!
    vi.spyOn(HTMLCanvasElement.prototype, side, 'set').mockImplementation(function (this: HTMLCanvasElement, value: number) {
      set!.call(this, value)
      shown = { data: new Uint8ClampedArray(this.width * this.height * 4), width: this.width, height: this.height }
    })
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: () => (shown = { ...shown, data: new Uint8ClampedArray(shown.data.length) }),
    putImageData: ({ data, width }: ImageData, x: number, y: number, left: number, top: number, wide: number, high: number) => {
      puts++
      for (let j = top; j < top + high; j++) shown.data.set(data.subarray((j * width + left) * 4, (j * width + left + wide) * 4), ((y + j) * shown.width + x + left) * 4)
    },
  } as never)
  lit = new Lit()
  lit.setBrain(brainWith(paths, links))
  lit.advance(4)
  begin()
  picture.setSkin(skinOf(testShape(), lit.brain!.skin, [RED, BLUE], GREY))
  picture.setNeurons(lit.neurons!)
})
afterEach(() => {
  picture.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const W = 600
const H = 400
const camera = new Camera()
camera.fit(W, H)
const draw = (more: Partial<Frame> = {}): Frame => {
  const frame: Frame = {
    width: W,
    height: H,
    dense: 1,
    eye: camera.look(H),
    paint: { light: false, base: GREY, rim: [0.7, 0.7, 1], accent: [0.6, 0.5, 1], regions: [RED, BLUE] },
    time: lit.time,
    still: false,
    breath: 0,
    grow: 1,
    folded: 1,
    little: [0, 0, 0],
    glide: 1,
    dim: 1,
    grown: 1,
    strong: false,
    strokes: new Strokes(),
    ...more,
  }
  lit.fill(frame, frame.paint.accent, frame.paint.regions)
  picture.draw(frame)
  return frame
}

/** What is seen at a place of the whole picture: red, green and blue as they are on black, and how solid it is. */
type Point = [number, number, number, number]
type Seen = (x: number, y: number) => Point
const look = (width = W, height = H): Seen => {
  const layer = stage.querySelectorAll('canvas')[1]!
  const part = (name: 'left' | 'top' | 'width' | 'height') => parseFloat(layer.style[name]) / 100
  const { data, width: wide, height: high } = shown
  const [left, top, right, low] = [part('left'), part('top'), part('width'), part('height')]
  return (x, y) => {
    const i = Math.floor(((x + 0.5) / width - left) / right * wide)
    const j = Math.floor(((y + 0.5) / height - top) / low * high)
    if (i < 0 || j < 0 || i >= wide || j >= high) return [0, 0, 0, 0]
    const o = (j * wide + i) * 4
    const a = data[o + 3]!
    return [(data[o]! * a) / 255, (data[o + 1]! * a) / 255, (data[o + 2]! * a) / 255, a]
  }
}
/** Only the skin. */
const skinAlone = (more: Partial<Frame> = {}): Seen => {
  picture.setNeurons(only())
  draw(more)
  return look(more.width, more.height)
}
/** No notes, and none of what joins them but what is said. */
const only = (more: Partial<Neurons['brain']> = {}): Neurons => ({ ...lit.neurons!, count: 0, brain: { ...lit.brain!, fibres: noFibres(), bundles: noFibres(), many: new Uint32Array(0), ...more } })
/** The first place where these colours, as they are seen on black, differ by more than this. */
const firstOff = (a: Uint8ClampedArray, b: Uint8ClampedArray, most: number): number =>
  a.findIndex((one, o) => Math.abs(o % 4 === 3 ? one - b[o]! : (one * a[o | 3]! - b[o]! * b[o | 3]!) / 255) > most)
const apart = (a: Point, b: Point): number => Math.max(...a.map((one, k) => Math.abs(one - b[k]!)))
/** The most that two pictures differ around a place. */
const differ = (a: Seen, b: Seen, x: number, y: number, far = 1): number => {
  let most = 0
  for (let j = -far; j <= far; j++) for (let i = -far; i <= far; i++) most = Math.max(most, apart(a(Math.floor(x) + i, Math.floor(y) + j), b(Math.floor(x) + i, Math.floor(y) + j)))
  return most
}
/** Where a point of the brain is in the picture. */
const placeOf = ({ eye }: Frame, [x, y, z]: ArrayLike<number> & Iterable<number>): [number, number] => {
  const to = [0, 0, 0]
  project(eye.matrix, x!, y!, z!, to)
  return [to[0]! * W, to[1]! * H]
}
const noteAt = (i: number) => lit.neurons!.at.subarray(i * 4, i * 4 + 3)
/** A way in a slight bend across the front of the brain. */
const bent = Float32Array.from({ length: 30 }, (_, i) => [Math.floor(i / 3) * 0.05 - 0.2, 0.004 * (Math.floor(i / 3) - 4.5) ** 2, 1.1][i % 3]!)

describe('the flat picture', () => {
  it('has a brain in the middle and nothing at the edges', () => {
    draw()
    const seen = look()
    expect(seen(W * 0.5, H * 0.45)[3]).toBeGreaterThan(60)
    for (const [x, y] of [[0.02, 0.02], [0.98, 0.5], [0.5, 0.02], [0.02, 0.98]] as const) expect(seen(W * x, H * y)[3]).toBe(0)
  })

  it('has the colours of the regions, brighter on the folds than between them', () => {
    skinAlone()
    const { data } = shown
    let red = 0
    let blue = 0
    const bright: number[] = []
    for (let o = 0; o < data.length; o += 4) {
      if (data[o + 3]! < 60) continue
      if (data[o]! > data[o + 2]! * 1.4) red++
      if (data[o + 2]! > data[o]! * 1.4) blue++
      bright.push((Math.max(data[o]!, data[o + 1]!, data[o + 2]!) * data[o + 3]!) / 255)
    }
    expect(red).toBeGreaterThan(500)
    expect(blue).toBeGreaterThan(500)
    bright.sort((a, b) => a - b)
    expect(bright[Math.floor(bright.length * 0.9)]).toBeGreaterThan(bright[Math.floor(bright.length * 0.1)]! * 2.5)
  })

  it('has a whole stem, and not only its sides', () => {
    const shape = testShape()
    const frame = draw({ grown: 0 })
    const seen = skinAlone()
    let rows = 0
    for (let at = -0.98; at < -0.85; at += 0.01) {
      // From one side of it to the other, as high as this.
      const across: number[] = []
      let y = 0
      for (let i = 0; i < shape.count; i++) {
        if (shape.part[i] !== PART.stem || Math.abs(shape.at[i * 3 + 1]! - at) > 0.02) continue
        const [px, py] = placeOf(frame, shape.at.subarray(i * 3, i * 3 + 3))
        across.push(px)
        y = py
      }
      if (across.length < 4) continue
      rows++
      const [from, to] = [Math.min(...across), Math.max(...across)]
      const solid = [0.2, 0.35, 0.5, 0.65, 0.8].map((part) => seen(Math.floor(from + (to - from) * part), Math.floor(y))[3])
      expect(Math.min(...solid), `${at}`).toBeGreaterThan(Math.max(...solid) * 0.4)
    }
    expect(rows).toBeGreaterThan(3)
  })

  it('a colour stays what it is where the light is strongest', () => {
    // One folder, and all of it in the light. The red and the green of a blue must not go on when the blue can become no brighter.
    const tone: Colour = [0.27, 0.45, 1]
    picture.setNeurons(only())
    picture.setSkin(new Uint8Array(testShape().count * 4).map((_, i) => [...tone, 1][i % 4]! * 255))
    const frame = draw()
    const paint = { ...frame.paint, rim: tone }
    draw({ paint })
    const { data } = shown
    let bright = 0
    for (let o = 0; o < data.length; o += 4) {
      if (data[o + 3]! < 60 || data[o + 2]! < 40) continue
      // At its brightest it is the same blue as beside it.
      if (data[o + 2]! > 250) {
        bright++
        expect(data[o + 1]! / data[o + 2]!).toBeLessThan(0.41)
      }
      // The light has a colour of its own, which is a little blue: there may be less of red and green, and never more.
      expect(data[o]! / data[o + 2]!).toBeLessThan(0.3)
      expect(data[o + 1]! / data[o + 2]!).toBeLessThan(0.48)
    }
    expect(bright).toBeGreaterThan(100)
  })

  it('draws a neuron for each note, and what is behind the brain fainter', () => {
    const { at, up, life } = lit.neurons!
    picture.setNeurons(only())
    draw({ grown: 0 })
    const none = look()
    life.fill(1e9)
    picture.setNeurons(lit.neurons!)
    const fronts: number[] = []
    const backs: number[] = []
    for (let i = 0; i < 30; i++) {
      const [x, y, z] = at.subarray(i * 4, i * 4 + 3) as unknown as [number, number, number]
      // Each alone, or one before it could be taken for it.
      life[i * 2] = 0
      picture.touch(i, i + 1)
      const frame = draw({ grown: 0 })
      life[i * 2] = 1e9
      picture.touch(i, i + 1)
      const more = differ(look(), none, ...placeOf(frame, [x, y, z]))
      expect(more).toBeGreaterThan(0)
      const front = up[i * 4]! * (frame.eye.at[0] - x) + up[i * 4 + 1]! * (frame.eye.at[1] - y) + up[i * 4 + 2]! * (frame.eye.at[2] - z)
      ;(front < -1 ? backs : front > 1 ? fronts : []).push(more)
    }
    expect(Math.max(...backs)).toBeLessThan(Math.max(...fronts) * 0.5)
  })

  it('a neuron that looks this way but has the brain before it does not shine through', () => {
    const { at: eye } = camera.look(H)
    const long = Math.hypot(...eye)
    const { at, from, up } = lit.neurons!
    const strong = ([[0, 1.3], [1, -1.3]] as const).map(([note, far]) => {
      picture.setNeurons(only())
      draw({ grown: 0 })
      const none = look()
      for (let j = 0; j < 3; j++) {
        at[note * 4 + j] = from[note * 4 + j] = (eye[j]! / long) * far
        up[note * 4 + j] = eye[j]! / long
      }
      // The others are not there yet.
      lit.neurons!.life.fill(1e9)
      lit.neurons!.life[note * 2] = 0
      picture.setNeurons(lit.neurons!)
      const frame = draw({ grown: 0 })
      return differ(look(), none, ...placeOf(frame, noteAt(note)))
    })
    expect(strong[0]).toBeGreaterThan(150)
    expect(strong[1]).toBeLessThan(strong[0]! * 0.5)
  })

  it('has thousands of neurons in it, and what lights up is seen among them', () => {
    picture.setNeurons(lit.setBrain(manyNotes(3000)))
    lit.advance(8)
    draw({ grown: 0 })
    const all = look()
    const { data } = shown
    const none = skinAlone({ grown: 0 })
    let more = 0
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (apart(all(x, y), none(x, y)) > 30) more++
    expect(data.length).toBeGreaterThan(0)
    expect(more).toBeGreaterThan(3000)
    picture.setNeurons(lit.neurons!)
    lit.happen({ word: 'changed', note: lit.brain!.paths[7]!, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
    lit.advance(0.5)
    const frame = draw({ grown: 0 })
    expect(differ(look(), all, ...placeOf(frame, noteAt(7)), 5)).toBeGreaterThan(60)
  })

  it('shows a spark and a ring for what happened, and none otherwise', () => {
    // Along the fibres goes a light of its own.
    const rest = { grown: 0 }
    draw(rest)
    const before = look()
    lit.advance(0.6)
    draw(rest)
    const quiet = look()
    lit.happen({ word: 'changed', note: paths[3]!, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
    lit.advance(0.6)
    const frame = draw(rest)
    const after = look()
    const [nx, ny] = placeOf(frame, noteAt(3))
    let changed = 0
    let light = 0
    let far = 0
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        expect(apart(before(x, y), quiet(x, y))).toBeLessThan(3)
        if (apart(after(x, y), quiet(x, y)) < 3) continue
        const away = Math.hypot(x - nx, y - ny)
        far = Math.max(far, away)
        changed++
        // In the dark light is added: nothing becomes darker.
        if (after(x, y)[3] >= quiet(x, y)[3]) light++
      }
    }
    expect(changed).toBeGreaterThan(100)
    expect(light).toBe(changed)
    // The ring is wider than the note and its light.
    expect(far).toBeGreaterThan(12)
  })

  it('the ring of somebody who is at work is open, and turns', () => {
    picture.setNeurons(only())
    const none = (draw(), look())
    /** Which parts of the way around are seen, of 40. */
    const seen = (turn: number, kind: number): boolean[] => {
      const strokes = new Strokes()
      const { eye } = draw()
      const at = eye.at.map((one) => (one / Math.hypot(...eye.at)) * 1.2)
      const size = 0.6
      strokes.addSpark(at[0]!, at[1]!, at[2]!, size, [1, 1, 1], 1, kind + turn)
      const frame = draw({ strokes })
      const [mx, my] = placeOf(frame, at)
      const far = ((size * eye.scale) / (Math.hypot(...eye.at) - 1.2) / 2) * 0.8
      const ring = look()
      return Array.from({ length: 40 }, (_, k) => {
        const way = ((k + 0.5) / 40) * Math.PI * 2
        return differ(ring, none, mx + Math.cos(way) * far, my + Math.sin(way) * far) > 60
      })
    }
    expect(seen(0, RING).every(Boolean)).toBe(true)
    const [one, other] = [seen(0, ARC), seen(0.5, ARC)]
    // Nearly a quarter of it is open, and in one place.
    expect(one.filter((is) => !is).length).toBeGreaterThan(5)
    expect(one.filter((is) => !is).length).toBeLessThan(12)
    expect(one.filter((is, k) => is && !one.at(k - 1))).toHaveLength(1)
    expect(other).toEqual([...one.slice(20), ...one.slice(0, 20)])
  })

  it('the light of somebody has the colour of theirs, and the note in it too', () => {
    const orange: Colour = [1, 0.45, 0.1]
    const { eye } = draw({ grown: 0 })
    // A large note of the blue folder, in front of all.
    const long = Math.hypot(...eye.at)
    const { at, from, up, lit: lights, state, region } = lit.neurons!
    const note = region.indexOf(1)
    const o = note * 4
    for (let j = 0; j < 3; j++) {
      at[o + j] = from[o + j] = (eye.at[j]! / long) * 1.3
      up[o + j] = eye.at[j]! / long
    }
    at[o + 3] = from[o + 3] = 0.05
    lights.set([...orange.map((one) => one * 255), 255], o)
    state.set([lit.time, 10], o)
    picture.setNeurons(lit.neurons!)
    const strength = vi.spyOn(Lit, 'strength').mockReturnValue(0)
    draw({ grown: 0 })
    const before = look()
    strength.mockReturnValue(1)
    const frame = draw({ grown: 0 })
    const seen = look()
    const [x, y] = placeOf(frame, noteAt(note))
    const wide = ((0.05 * eye.scale) / (long - 1.3)) * 3 * 2.1 * 1.05
    /** The mean colour around the note, at such a part of the light. */
    const around = (what: Seen, part: number): Colour => {
      const sum: Colour = [0, 0, 0]
      for (let k = 0; k < 24; k++) {
        const one = what(Math.floor(x + Math.cos((k / 24) * Math.PI * 2) * wide * part), Math.floor(y + Math.sin((k / 24) * Math.PI * 2) * wide * part))
        for (let j = 0; j < 3; j++) sum[j]! += one[j]! / 24
      }
      return sum
    }
    // What the light brings is orange, and not white.
    for (const part of [0.27, 0.35, 0.45]) {
      const [r, g, b] = around(seen, part).map((one, j) => one - around(before, part)[j]!) as Colour
      expect(r).toBeGreaterThan(20)
      expect(g / r).toBeLessThan(0.6)
      expect(b / r).toBeLessThan(0.3)
    }
    // And so is the body around its highlight.
    const [r, , b] = around(seen, 0.12)
    expect(b / r).toBeLessThan(0.55)
  })

  it('from near a neuron has arms, as dark as its body on light skin', () => {
    const { eye } = draw()
    const long = Math.hypot(...eye.at)
    const { at, from, up, life, region } = lit.neurons!
    const note = region.indexOf(1)
    for (let j = 0; j < 3; j++) {
      at[note * 4 + j] = from[note * 4 + j] = (eye.at[j]! / long) * 1.3
      up[note * 4 + j] = eye.at[j]! / long
    }
    life.fill(1e9)
    life[note * 2] = 0
    const paint = { light: true, base: GREY, rim: GREY, accent: GREY, regions: [RED, [0.5, 0.7, 1]] as Colour[] }
    picture.setSkin(new Uint8Array(testShape().count * 4).fill(255))
    picture.setNeurons(only())
    draw({ grown: 0, paint })
    const none = look()
    /** How much darker it is with the note, on a round way at so many times the size of its body. */
    const around = (size: number, times: number): number[] => {
      at[note * 4 + 3] = from[note * 4 + 3] = size
      picture.setNeurons({ ...lit.neurons!, brain: only().brain })
      const frame = draw({ grown: 0, paint })
      const seen = look()
      const [mx, my] = placeOf(frame, noteAt(note))
      const far = ((size * eye.scale) / (long - 1.3)) * times
      return Array.from({ length: 900 }, (_, k) => {
        const [x, y] = [Math.floor(mx + Math.cos((k / 900) * Math.PI * 2) * far), Math.floor(my + Math.sin((k / 900) * Math.PI * 2) * far)]
        return none(x, y)[0] - seen(x, y)[0]
      })
    }
    const body = Math.max(...around(0.05, 0))
    expect(body).toBeGreaterThan(40)
    /** How many arms there are so far away from the middle. */
    const count = (size: number, times: number): number => {
      const isArm = around(size, times).map((dark) => dark > body * 0.3)
      return isArm.filter((is, k) => is && !isArm.at(k - 1)).length
    }
    expect(Math.max(...around(0.05, 0.8))).toBeGreaterThan(body * 0.4)
    // All of them are there, whichever way they go, and farther out they have branches.
    expect(count(0.07, 0.6)).toBe(7)
    expect(count(0.12, 1.2)).toBeGreaterThan(12)
    // From far it is only a dot.
    expect(Math.max(...around(0.012, 1.1))).toBeLessThan(body * 0.2)
  })

  it('from near a neuron is a cell: its skin catches the light, and in it is a heart', () => {
    const { eye } = draw()
    const long = Math.hypot(...eye.at)
    const { at, from, up, life, region } = lit.neurons!
    const note = region.indexOf(1)
    for (let j = 0; j < 3; j++) {
      at[note * 4 + j] = from[note * 4 + j] = (eye.at[j]! / long) * 1.3
      up[note * 4 + j] = eye.at[j]! / long
    }
    life.fill(1e9)
    life[note * 2] = 0
    /** How bright it is at so many parts of the way from the middle to the edge, on the side that the light does not reach. */
    const bright = (size: number): ((part: number) => number) => {
      at[note * 4 + 3] = from[note * 4 + 3] = size
      picture.setNeurons({ ...lit.neurons!, brain: only().brain })
      const frame = draw({ grown: 0 })
      const seen = look()
      const [mx, my] = placeOf(frame, noteAt(note))
      const body = (bodyOf((size * eye.scale) / (long - 1.3)) / 2) * 1.02
      return (part) => Math.max(...seen(Math.floor(mx + 0.8 * part * body), Math.floor(my + 0.6 * part * body)).slice(0, 2))
    }
    const cell = bright(0.12)
    expect(cell(0.25)).toBeGreaterThan(cell(0.7) + 25)
    expect(cell(0.95)).toBeGreaterThan(cell(0.8) * 1.4)
    // From far it is a small round light: brightest in its middle.
    const dot = bright(0.02)
    expect(dot(0)).toBeGreaterThanOrEqual(dot(0.9))
  })

  it('draws a line of one strength as one line, so that it has no dots where its parts meet', () => {
    const along = (strength: (part: number) => number): number[] => {
      picture.setNeurons(only())
      const none = (draw({ grown: 0 }), look())
      vi.spyOn(lit, 'fill').mockImplementationOnce((frame) => frame.strokes.addBand(bent, 10, [1, 1, 1], 5, strength))
      const frame = draw({ grown: 0 })
      const seen = look()
      const out: number[] = []
      for (let k = 1; k < 8; k++) {
        const [ax, ay] = placeOf(frame, bent.subarray(k * 3, k * 3 + 3))
        const [bx, by] = placeOf(frame, bent.subarray(k * 3 + 3, k * 3 + 6))
        for (let t = 0; t < 1; t += 0.2) {
          const [x, y] = [Math.floor(ax + (bx - ax) * t), Math.floor(ay + (by - ay) * t)]
          // So much of what there was up to white is there now.
          const old = none(x, y)[0]
          out.push((seen(x, y)[0] - old) / (255 - old))
        }
      }
      return out
    }
    const even = along(() => 0.6)
    expect(Math.min(...even)).toBeGreaterThan(0.56)
    expect(Math.max(...even)).toBeLessThan(0.64)
    const rises = along((part) => part)
    rises.forEach((one, k) => k > 0 && expect(one).toBeGreaterThan(rises[k - 1]! - 0.02))
    expect(rises.at(-1)! - rises[0]!).toBeGreaterThan(0.5)
  })

  it('an arc that goes behind the brain does not end at its edge: it is seen through the skin', () => {
    const { bundles, many } = lit.brain!
    const arcs = many.length
    expect(arcs).toBeGreaterThan(0)
    const faint: number[] = []
    const clear: number[] = []
    for (let k = 0; k < 8; k++) {
      camera.yaw = (k / 8) * Math.PI * 2
      picture.setNeurons(only())
      draw()
      const none = look()
      picture.setNeurons(only({ bundles, many }))
      const frame = draw()
      const seen = look()
      const { eye } = frame
      const long = Math.hypot(...eye.at)
      for (let arc = 0; arc < arcs; arc++) {
        for (let i = 3; i < WAY - 3; i++) {
          const at = bundles.ways.subarray((arc * WAY + i) * 3, (arc * WAY + i) * 3 + 3)
          const more = differ(seen, none, ...placeOf(frame, at), 2)
          expect(more).toBeGreaterThan(2)
          const front = (at[0]! * eye.at[0] + at[1]! * eye.at[1] + at[2]! * eye.at[2]) / long
          if (front > 0.6) clear.push(more)
          if (front < -0.6) faint.push(more)
        }
      }
    }
    const mean = (all: number[]) => all.reduce((sum, one) => sum + one, 0) / all.length
    expect(faint.length).toBeGreaterThan(0)
    expect(clear.length).toBeGreaterThan(0)
    expect(mean(faint)).toBeLessThan(mean(clear))
    camera.yaw = new Camera().yaw
  })

  it('from near a fibre has no corners', () => {
    const near = new Camera()
    near.fit(W, H)
    near.zoom = 6
    const eye = near.look(H)
    const long = Math.hypot(...eye.at)
    // A round way before the brain: a line that leaves out points of it would go beside them.
    const side = [eye.at[2] / long, 0, -eye.at[0] / long]
    const ways = new Float32Array(WAY * 3)
    for (let i = 0; i < WAY; i++) {
      const turn = (i / (WAY - 1)) * Math.PI
      for (let j = 0; j < 3; j++) ways[i * 3 + j] = (eye.at[j]! / long) * 1.2 + (side[j]! * Math.cos(turn) + (j === 1 ? Math.sin(turn) : 0)) * 0.06
    }
    picture.setNeurons(only())
    draw({ eye })
    const none = look()
    picture.setNeurons(only({ fibres: { ...noFibres(), ends: Uint32Array.of(0, 1), ways } }))
    const frame = draw({ eye })
    const seen = look()
    for (let i = 1; i < WAY - 1; i++) expect(differ(seen, none, ...placeOf(frame, ways.subarray(i * 3, i * 3 + 3)))).toBeGreaterThan(8)
  })

  it.each([['at rest', false, 0], ['while the brain is turned', true, 0], ['on a slow computer', true, 1]])('from near a fibre is round between its points too, %s', (_, isTurned, step) => {
    if (isTurned) {
      const loop = startLoop(stage, { frame: () => 0, slow: () => {} })
      onTestFinished(() => loop.stop())
    }
    picture.ease(step)
    const near = new Camera()
    near.fit(W, H)
    near.zoom = 6
    const eye = near.look(H)
    const long = Math.hypot(...eye.at)
    const side = [eye.at[2] / long, 0, -eye.at[0] / long]
    /** A place on a quarter of a ring, or beyond it on the straight ways to it and from it. `part`: 0 to 1 is the ring. */
    const place = (part: number): number[] => {
      const turn = Math.min(1, Math.max(0, part)) * (Math.PI / 2)
      const past = (part - Math.min(1, Math.max(0, part))) * (Math.PI / 2)
      const [x, y] = [Math.cos(turn) - Math.sin(turn) * past, Math.sin(turn) + Math.cos(turn) * past]
      return [0, 1, 2].map((j) => (eye.at[j]! / long) * 1.2 + (side[j]! * x + (j === 1 ? y : 0)) * 0.09)
    }
    // Two points in it and one at each end: straight from one to the next it would miss its middle.
    const ways = Float32Array.from(Array.from({ length: WAY }, (_, i) => place((i - 11) / 3)).flat())
    picture.setNeurons(only())
    draw({ eye })
    const none = look()
    picture.setNeurons(only({ fibres: { ...noFibres(), ends: Uint32Array.of(0, 1), ways } }))
    const frame = draw({ eye })
    const seen = look()
    expect(differ(seen, none, ...placeOf(frame, place(0.5) as never))).toBeGreaterThan(10)
  })

  it('nor has one from far, where not all of its points are looked at', () => {
    const eye = camera.look(H)
    const long = Math.hypot(...eye.at)
    const side = [eye.at[2] / long, 0, -eye.at[0] / long]
    const ways = new Float32Array(WAY * 3)
    for (let i = 0; i < WAY; i++) {
      const turn = (i / (WAY - 1)) * Math.PI
      for (let j = 0; j < 3; j++) ways[i * 3 + j] = (eye.at[j]! / long) * 1.2 + (side[j]! * Math.cos(turn) + (j === 1 ? Math.sin(turn) : 0)) * 0.45
    }
    picture.setNeurons(only())
    draw({ eye })
    const none = look()
    picture.setNeurons(only({ fibres: { ...noFibres(), ends: Uint32Array.of(0, 1), ways } }))
    const frame = draw({ eye })
    const seen = look()
    // At its ends nobody knows how it would go on.
    for (let i = 4; i < WAY - 4; i++) expect(differ(seen, none, ...placeOf(frame, ways.subarray(i * 3, i * 3 + 3))), `${i}`).toBeGreaterThan(8)
  })

  it('has soft edges, and no stairs', () => {
    const seen = skinAlone()
    const row = Array.from({ length: W }, (_, x) => seen(x, H * 0.45)[3])
    const first = row.findIndex((one) => one > 0)
    expect(row[first]!).toBeLessThan(row[first + 4]! * 0.4)
  })
})

/** The points of a skin as whoever draws it has them: where, how deep, the way out, the part, the way the skin looks, and the fold. */
const roundOf = (at: ArrayLike<number>, ways: Float32Array): Float32Array =>
  Float32Array.from({ length: (ways.length / 3) * ROUND }, (_, o) => {
    const [i, k] = [Math.floor(o / ROUND) * 3, o % ROUND]
    return k < 3 ? at[i + k]! : k === 3 || k === 7 ? 0 : k === 11 ? 1 : ways[i + ((k - 4) % 4)]!
  })

/** Two walls, the first one before the second: their edge is not upright, so that it would be stairs. */
function walls(gap: number): Shape {
  const corners = (z: number, from: number, slant: number): number[][] => [[from - slant, -0.8, z], [0.8, -0.8, z], [0.8, 0.8, z], [from + slant, 0.8, z]]
  const all = [...corners(0.5, 0, 0.12), ...corners(0.5 - gap, -0.8, 0)]
  const faces = Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7])
  const ways = Float32Array.from(all.flatMap(() => [0, 0, 1]))
  return { count: 8, half: 0, at: Float32Array.from(all.flat()), up: ways, nor: ways, fold: new Float32Array(8).fill(1), deep: new Float32Array(8), part: new Uint8Array(8), levels: [faces, faces], round: roundOf(all.flat(), ways) }
}

describe('the folds', () => {
  const before = new Camera()
  before.fit(W, H)
  before.yaw = 0
  before.pitch = 0

  it.each([[1, 0.62], [2, 0.4]] as const)('no fold ends in stairs before the one behind it, on a screen of %i points to a pixel', (dense, step) => {
    // As far as two folds of the real skin are from each other.
    begin(walls(0.045)).setSkin(Uint8Array.from({ length: 32 }, (_, i) => (i % 4 === 3 ? 255 : i < 16 ? (i % 4 === 0 ? 255 : 0) : i % 4 === 2 ? 255 : 0)))
    draw({ width: W * dense, height: H * dense, dense, eye: before.look(H * dense), paint: { light: false, base: GREY, rim: [0, 0, 0], accent: GREY, regions: [] } })
    const { data, width, height } = shown
    let rows = 0
    let most = 0
    for (let y = Math.floor(height * 0.3); y < height * 0.7; y++) {
      const row = Array.from({ length: width }, (_, x) => {
        const o = (y * width + x) * 4
        return data[o]! + data[o + 2]! > 0 ? data[o]! / (data[o]! + data[o + 2]!) : 0
      })
      const at = row.findIndex((red) => red > 0.5)
      if (at < 3) continue
      rows++
      // From one to the other in several steps, and none of them much larger than the others.
      const steps = [-3, -2, -1, 0, 1, 2].map((k) => Math.abs(row[at + k + 1]! - row[at + k]!))
      most = Math.max(most, ...steps)
    }
    expect(rows).toBeGreaterThan(50)
    expect(most).toBeLessThan(step)
  })

  it('from near the skin has its own colour up to the edges of the picture', () => {
    // On the left the one behind, which is blue, and on the right the one before it, which is red.
    begin(walls(0.3)).setSkin(Uint8Array.from({ length: 32 }, (_, i) => (i % 4 === 3 || i % 4 === (i < 16 ? 0 : 2) ? 255 : 0)))
    const near = new Camera()
    near.fit(W, H)
    near.yaw = near.pitch = 0
    near.zoom = 4
    draw({ eye: near.look(H), paint: { light: false, base: GREY, rim: [0, 0, 0], accent: GREY, regions: [] } })
    const { data, width, height } = shown
    expect(width).toBe(W)
    for (let y = 10; y < height - 10; y++) {
      for (const [x, k] of [[0, 0], [1, 0], [width - 2, 2], [width - 1, 2]] as const) expect(data[(y * width + x) * 4 + k], `${x}, ${y}`).toBe(0)
    }
  })

  it('the arms of a neuron go down behind the fold beside it', () => {
    begin(walls(0.3)).setSkin(new Uint8Array(32).fill(255))
    const { at, from, up, life } = lit.neurons!
    life.fill(1e9)
    life[0] = 0
    // On the wall behind, close to the edge of the one before it.
    for (const all of [at, from]) all.set([-0.12, 0, 0.3, 0.12])
    up.set([0, 0, 1])
    const eye = before.look(H)
    picture.setNeurons(only())
    draw({ eye })
    const none = look()
    picture.setNeurons({ ...lit.neurons!, brain: only().brain })
    const frame = draw({ eye })
    const seen = look()
    /** The most that is seen of it on a straight way up and down, so far beside it. */
    const beside = (x: number): number => Math.max(...Array.from({ length: 80 }, (_, k) => differ(seen, none, ...placeOf(frame, [-0.12 + x, k / 200 - 0.2, 0.3]))))
    expect(beside(-0.2)).toBeGreaterThan(60)
    expect(beside(0.2)).toBeLessThan(20)
  })

  it('from near what is round has no corners', () => {
    // A ball of few triangles: each of its sides is seen from near.
    const ball = ballOf(1)
    const at = Float32Array.from(ball.at)
    const count = at.length / 3
    const shape: Shape = { count, half: 0, at, up: at, nor: at, fold: new Float32Array(count).fill(1), deep: new Float32Array(count), part: new Uint8Array(count), levels: ball.levels, round: roundOf(at, at) }
    begin(shape).setSkin(new Uint8Array(count * 4).fill(255))
    /** By how much the edge is nearer to the middle at one place than at another. */
    const off = (zoom: number): number => {
      const near = new Camera()
      near.fit(W, H)
      near.zoom = zoom
      const [width, height] = [W * 4, H * 4]
      const { eye } = draw({ width, height, eye: near.look(height) })
      const [mx, my] = placeOf({ eye } as Frame, [0, 0, 0]).map((one) => one * 4) as [number, number]
      const seen = look(width, height)
      const edges: number[] = []
      for (let k = 0; k < 360; k++) {
        const [x, y] = [Math.cos((k / 180) * Math.PI), Math.sin((k / 180) * Math.PI)]
        let far = 760
        while (far > 0 && seen(Math.floor(mx + x * far), Math.floor(my + y * far))[3] < 60) far--
        edges.push(far)
      }
      return 1 - Math.min(...edges) / Math.max(...edges)
    }
    expect(off(1)).toBeLessThan(0.035)
  })

  it('the little brain keeps its fine folds when less is drawn', () => {
    startLoops()
    const shape = testShape()
    const tints = new Uint8Array(shape.count * 4).fill(255)
    begin().setSkin(tints)
    loop.stop()
    loop = startLoop(stage, { frame: () => 0, slow: () => {} })
    const bright = (step: number): number[] => {
      picture.ease(step)
      const frame = draw({ width: W * 3, height: H * 3, eye: camera.look(H * 3), dense: 1.3 })
      const seen = look()
      // Where the little brain is, in points that are as large as those of the smallest picture.
      const out: number[] = []
      for (let i = shape.half * 2; i < shape.half * 3; i++) {
        const { up, at } = shape
        const front = [0, 1, 2].reduce((sum, j) => sum + up[i * 3 + j]! * (frame.eye.at[j]! - at[i * 3 + j]!), 0)
        if (front < 1.5) continue
        const [x, y] = placeOf(frame, at.subarray(i * 3, i * 3 + 3))
        out.push(seen(Math.floor(x), Math.floor(y))[1])
      }
      return out
    }
    const all = bright(0)
    const less = bright(1)
    expect(all.length).toBeGreaterThan(20)
    const off = all.map((one, i) => Math.abs(one - less[i]!)).sort((a, b) => a - b)
    expect(off[Math.floor(off.length * 0.9)]).toBeLessThan(8)
  })
})

let loop: Loop
const startLoops = (): void => {
  loop = startLoop(stage, { frame: () => Infinity, slow: () => {} })
}

describe('beside the page', () => {
  it.each([['a few notes', false], ['so many that they become cells later', true]])('is drawn in parts that fit together without a seam, with %s', (_, isMany) => {
    if (isMany) {
      lit.setBrain(manyNotes(2000))
      lit.advance(4)
    } else lit.happen({ word: 'changed', note: paths[3]!, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
    lit.advance(0.3)
    const drawnBy = (many: number) => {
      cores = many * 2
      picture.stop()
      TestWorker.all = []
      begin().setSkin(skinOf(testShape(), lit.brain!.skin, [RED, BLUE], GREY))
      picture.setNeurons(lit.neurons!)
      expect(TestWorker.all).toHaveLength(many)
      // From far, on a finer screen, from near with neurons in two of them, and from nearest, where one triangle may be in all of the parts.
      return [[1, 1, 1], [2, 2, 1], [2, 1, 5], [1, 1, NEAREST]].map(([times, dense, zoom]) => {
        camera.zoom = zoom!
        draw({ width: W * times!, height: H * times!, dense, eye: camera.look(H * times!) })
        return shown
      })
    }
    const three = drawnBy(3)
    drawnBy(1).forEach((one, k) => {
      expect([three[k]!.width, three[k]!.height]).toEqual([one.width, one.height])
      // The sums may end a hair apart.
      expect(firstOff(three[k]!.data, one.data, 3)).toBe(-1)
    })
  })

  it.each([
    ['coarse', 4],
    ['as it is drawn, with many triangles left out at once', 5],
  ] as const)('leaves out what is beside the picture, but nothing that reaches into it, where the skin is %s', (_, level) => {
    const [w, h] = level === 4 ? [W, H] : [180, 120]
    if (level === 5) {
      picture.stop()
      const shape = brainShape(level)
      begin(shape).setSkin(new Uint8Array(shape.count * 4).fill(128))
    }
    picture.setNeurons(only())
    const near = new Camera()
    near.fit(w, h)
    // Turned so that there are folds at each of its sides.
    for (const yaw of [0, 1, 2, 4]) {
      near.zoom = level === 4 ? 5 : 7
      near.yaw = yaw
      near.pitch = level === 4 ? 0.2 : yaw / 5
      const eye = near.look(h)
      // By day the skin is as bright however much of it is seen.
      const paint = { light: true, base: GREY, rim: GREY, accent: GREY, regions: [RED, BLUE] }
      draw({ eye, paint, width: w, height: h })
      const small = shown
      // The same in the middle of a picture that is three times as large.
      draw({ paint, width: w * 3, height: h * 3, eye: { ...eye, matrix: eye.matrix.map((one, k) => (k % 4 < 2 ? one / 3 : one)) } })
      const large = new Uint8ClampedArray(small.data.length)
      for (let y = 0; y < h; y++) large.set(shown.data.subarray(((y + h) * shown.width + w) * 4, ((y + h) * shown.width + w * 2) * 4), y * w * 4)
      expect([small.width, small.height, shown.width, shown.height]).toEqual([w, h, w * 3, h * 3])
      // Its last points know nothing of those beside them, and are not soft.
      const inside = (data: Uint8ClampedArray) => data.map((one, o) => (Math.min((o >> 2) % w, w - 1 - ((o >> 2) % w), Math.floor(o / 4 / w), h - 1 - Math.floor(o / 4 / w)) < 4 ? 0 : one))
      expect(firstOff(inside(small.data), inside(large), 3), `${yaw}`).toBe(-1)
    }
  })

  it('works out the colour only of that skin which is seen', () => {
    picture.setNeurons(only())
    /** How much of the skin was asked for its colour. */
    const asked = (zoom: number, part: Order['part']): number => {
      const near = new Camera()
      near.fit(W, H)
      near.zoom = zoom
      draw({ eye: near.look(H) })
      const points = new Set<number>()
      const { tints } = TestWorker.all.at(-1)!.orders[0]!
      const order = { ...TestWorker.all.at(-1)!.orders.at(-1)!, shape: testShape(), dots: undefined, part }
      drawer(() => {})({ ...order, tints: new Proxy(tints!, { get: (all, k) => (points.add(+String(k) >> 2), Reflect.get(all, k)) }) })
      return points.size / testShape().count
    }
    // Half of it is on the other side.
    expect(asked(1, [0, 0, 1])).toBeLessThan(0.6)
    expect(asked(1, [0, 0, 0.4])).toBeLessThan(0.25)
    // And from near most of it is beside the picture.
    expect(asked(5, [0, 0, 1])).toBeLessThan(0.2)
  })

  it('fits together wherever a part ends, also where a fibre goes farther than its points', () => {
    // Up and down again. Its two highest points are as high as each other, and between them it is higher.
    const way = Array.from({ length: WAY }, (_, i) => [(i - 12.5) * 0.004, Math.min(i, WAY - i) * 0.03 - 0.36, 1.1]).flat()
    picture.setNeurons(only({ fibres: { ...noFibres(), ends: new Uint32Array(2), ways: Float32Array.from(way) } }))
    const near = new Camera()
    near.fit(W, H)
    near.yaw = near.pitch = 0
    near.zoom = 5
    const top = placeOf(draw({ eye: near.look(H), still: true }), [0, 0, 1.1])[1]
    const [order] = TestWorker.all.at(-1)!.orders
    const partOf = (part: Order['part']): Drawn => {
      let out!: Drawn
      drawer((drawn) => (out = drawn))({ ...structuredClone(order!), part })
      return out
    }
    const all = partOf([0, 0, 1])
    const whole = new Uint8ClampedArray(all.room)
    for (let row = Math.floor(top) - 6; row < top + 6; row++) {
      const at = (row - all.top) / all.rows[1]
      for (const { room, top, rows, width } of [partOf([0, 0, at]), partOf([1, at, 1])]) {
        const from = (top - all.top) * width * 4
        const [first, last] = rows.map((row) => row * width * 4) as [number, number]
        expect(firstOff(new Uint8ClampedArray(room).subarray(first, last), whole.subarray(from + first, from + last), 2), `${row}`).toBe(-1)
      }
    }
  })

  it('gives less of the next picture to whoever needed longer for this one, and a still one always has the same parts', () => {
    const parts = () => TestWorker.all.slice(-2).map(({ orders }) => orders.at(-1)!.part)
    const halves = [[0, 0, 0.5], [1, 0.5, 1]]
    loop = startLoop(stage, { frame: () => 0, slow: () => {} })
    onTestFinished(() => loop.stop())
    draw()
    expect(parts()).toEqual(halves)
    // Each row at the top is three times as much work.
    TestWorker.takes = ({ part, rows: [from, to] }) => (to - from) * (part === 0 ? 3 : 1)
    for (let i = 0; i < 60; i++) draw()
    const [[, begins, ends], [, next, end]] = parts() as [Order['part'], Order['part']]
    expect([begins, end]).toEqual([0, 1])
    expect(next).toBe(ends)
    expect(ends).toBeGreaterThan(0.22)
    expect(ends).toBeLessThan(0.28)
    // However long it took, something is left for each.
    TestWorker.takes = ({ part }) => (part === 0 ? 1000 : 0)
    for (let i = 0; i < 60; i++) draw()
    expect(parts()[0]![2]).toBeGreaterThan(0.05)
    // Or it would not be the same to the last point each time.
    loop.stop()
    for (let i = 0; i < 3; i++) {
      draw()
      expect(parts()).toEqual(halves)
    }
  })

  it('makes one picture at a time, and of those that were asked for meanwhile only the last', () => {
    TestWorker.isQuick = false
    const orders = () => TestWorker.all.at(-1)!.orders
    for (const time of [1, 2, 3]) draw({ time })
    expect(orders().map(({ sight }) => sight.time)).toEqual([1])
    expect(puts).toBe(0)
    const [first, second] = TestWorker.all.slice(-2)
    first!.work()
    // A part alone would tear it.
    expect(puts).toBe(0)
    second!.work()
    expect(puts).toBe(2)
    expect(orders().map(({ sight }) => sight.time)).toEqual([1, 3])
  })

  it('says only what is new', () => {
    draw()
    draw()
    const [first, second] = TestWorker.all.at(-1)!.orders
    expect([first!.shape, first!.tints, first!.dots].every(Boolean)).toBe(true)
    expect([second!.shape, second!.tints, second!.dots]).toEqual([undefined, undefined, undefined])
    // The same memory goes back and forth.
    expect(second!.room?.byteLength).toBeGreaterThan(0)
    picture.touch(4, 6)
    picture.touch(8, 9)
    draw()
    const { touched, dots } = TestWorker.all.at(-1)!.orders[2]!
    expect(dots).toBeUndefined()
    expect(touched!.from).toBe(4)
    expect(touched!.lit).toHaveLength(5 * 4)
  })

  it('has fewer points than the screen while something moves, and all of them as soon as it stands', () => {
    vi.useFakeTimers()
    let wait = 0
    const loop = startLoop(stage, { frame: () => wait, slow: () => {} })
    vi.advanceTimersByTime(40)
    const large = { width: 3000, height: 2000, dense: 2, eye: camera.look(2000) }
    const points = () => {
      const { width, height } = TestWorker.all.at(-1)!.orders.at(-1)!.sight
      return width * height
    }
    const isRough = () => TestWorker.all.at(-1)!.orders.at(-1)!.sight.isRough
    const care = () => TestWorker.all.at(-1)!.orders.at(-1)!.sight.care
    draw(large)
    expect(points()).toBeLessThan(1_060_000)
    expect(isRough()).toBe(true)
    expect(care()).toBe(1)
    const first = points()
    // A device that is behind has fewer again.
    picture.ease(1)
    draw(large)
    expect(points()).toBeLessThan(first * 0.7)
    expect(care()).toBe(0)
    // While it only turns by itself it is sharper, and nothing has a corner.
    wait = 40
    vi.advanceTimersByTime(40)
    draw(large)
    expect(points()).toBeGreaterThan(1_150_000)
    expect(points()).toBeLessThan(1_250_000)
    expect(care()).toBe(2)
    // One that is far behind has fewer of them, or it would go in steps.
    picture.ease(2)
    draw(large)
    expect(points()).toBeLessThan(450_000)
    expect(care()).toBe(2)
    // The last of them was made while it moved, and nobody asks for another one.
    wait = Infinity
    loop.wake()
    vi.advanceTimersByTime(40)
    const times = puts
    vi.advanceTimersByTime(1000)
    expect(puts).toBe(times)
    draw(large)
    expect(points()).toBe(6_000_000)
    expect(isRough()).toBe(false)
    loop.stop()
  })

  it('a picture that was made while it moved is made again with all of its points, when no other follows', () => {
    vi.useFakeTimers()
    TestWorker.isQuick = false
    let wait = 0
    const loop = startLoop(stage, { frame: () => wait, slow: () => {} })
    vi.advanceTimersByTime(40)
    draw({ width: 3000, height: 2000, dense: 2, eye: camera.look(2000) })
    // It stands while the picture is still being made.
    wait = Infinity
    vi.advanceTimersByTime(1500)
    const mine = TestWorker.all.slice(-2)
    for (const one of mine) one.work()
    vi.advanceTimersByTime(1000)
    expect(mine[0]!.orders.map(({ sight }) => sight.width)).toEqual([expect.any(Number), 3000])
    expect(mine[0]!.orders[0]!.sight.width).toBeLessThan(1300)
    // And the lines are as wide as before.
    expect(mine[0]!.orders[0]!.sight.fine).toBeCloseTo(mine[0]!.orders[0]!.sight.width / 3000, 2)
    loop.stop()
  })

  it.each(['none can be started', 'none ever comes'])('is drawn in the page where %s', async (how) => {
    picture.stop()
    puts = 0
    TestWorker.fails = how === 'none can be started'
    TestWorker.isQuick = false
    begin().setSkin(skinOf(testShape(), lit.brain!.skin, [RED, BLUE], GREY))
    picture.setNeurons(lit.neurons!)
    draw()
    const mine = TestWorker.fails ? [] : TestWorker.all.slice(-2)
    const said = vi.fn()
    for (const one of mine) one.onerror!({ preventDefault: said })
    await vi.waitFor(() => expect(puts).toBe(1))
    expect(look()(W * 0.5, H * 0.45)[3]).toBeGreaterThan(60)
    expect(mine.every(({ ended }) => ended)).toBe(true)
    expect(said).toHaveBeenCalledTimes(mine.length)
    // And the next one too.
    draw()
    await vi.waitFor(() => expect(puts).toBe(2))
  })

  it('is for the eye only, and leaves nothing behind', () => {
    TestWorker.isQuick = false
    draw()
    const mine = TestWorker.all.slice(-2)
    for (const one of mine) one.work()
    expect(stage.querySelectorAll('canvas')).toHaveLength(2)
    expect(stage.lastElementChild!.getAttribute('aria-hidden')).toBe('true')
    draw()
    picture.stop()
    expect(stage.querySelectorAll('canvas')).toHaveLength(1)
    expect(mine.every(({ ended }) => ended)).toBe(true)
    // What was on its way comes too late.
    const times = puts
    for (const one of mine) one.work()
    expect(puts).toBe(times)
    expect(stage.querySelectorAll('canvas')).toHaveLength(1)
  })

  it('does not start where there is no canvas', () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null)
    expect(() => new FlatPicture(document.createElement('canvas'), testShape())).toThrow('no canvas')
  })
})
