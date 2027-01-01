/**
 * The neurons without a graphics card. There is no canvas here, and nothing can
 * be done beside the page: a list of numbers has what would be seen, and the
 * drawing is done at once, or only when a test says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BUNDLE, KINDS, PIECE, WAY } from '../../core/brain/known'
import { YOU } from '../../core/brain/lights'
import type { Brain, Point as Place } from '../../core/brain/places'
import { PULL, bent, noShifts, putPulls, setShift } from '../../core/brain/pull'
import { drawer } from './flatDraw'
import type { Drawn, Order } from './flatDraw'
import { FlatPicture } from './flatPicture'
import { startLoop } from './loop'
import { CORNERS, HALO, LINK, LIT, PULSE, SQUARE, STATE } from './picture'
import type { Cells, Colour, Frame, Route, Run, Spark } from './picture'
import { startScene } from './scene'
import type { Scene } from './scene'
import { TestClock, TestPicture, brainWith, manyNotes } from './testing'

vi.setConfig({ testTimeout: 60_000 })

const RED: Colour = [1, 0, 0]
const BLUE: Colour = [0, 0, 1]
const GREY: Colour = [0.5, 0.5, 0.5]
const GREEN: Colour = [0, 1, 0]

/** Draws beside the page. What it is told is copied, as it would be. */
class TestWorker {
  static all: TestWorker[] = []
  /** Whether each picture is ready at once. */
  static isQuick = true
  /** How a computer is where none can be started. */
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
let picture: FlatPicture
let cores: number

const begin = (many = 1): FlatPicture => {
  picture?.stop()
  cores = many * 2
  TestWorker.all = []
  stage = document.createElement('div')
  return (picture = new FlatPicture(stage.appendChild(document.createElement('canvas'))))
}

const { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout } = window
beforeEach(() => {
  TestWorker.isQuick = true
  TestWorker.fails = false
  TestWorker.takes = null
  puts = 0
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
    putImageData: ({ data }: ImageData, _: number, y: number) => {
      puts++
      shown.data.set(data, y * shown.width * 4)
    },
    measureText: () => ({ width: 20 }),
  } as never)
  begin()
})
afterEach(() => {
  picture.stop()
  vi.useRealTimers()
  Object.assign(window, { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout })
  Object.assign(globalThis, { clearTimeout })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/* ---- a small network, made by hand ---- */

const W = 600
const H = 400
/** How far away that is which one looks at, and how many points a length of 1 has there. */
const AWAY = 8
const LARGE = 100
/** Looks straight ahead: `[0, 0, 0]` is in the middle of the picture, and what has a larger z is nearer. */
const eyeAt = (width = W, height = H, large = LARGE): Frame['eye'] => {
  const scale = large * AWAY
  return {
    matrix: Float32Array.from([(2 * scale) / width, 0, 0, 0, 0, (2 * scale) / height, 0, 0, 0, 0, 0, -1, 0, 0, 0, AWAY]),
    ...{ at: [0, 0, AWAY], right: [1, 0, 0], top: [0, 1, 0], back: [0, 0, 1], distance: AWAY, scale },
  }
}
/** Where a place of the network is in the picture. */
const placeOf = ([x, y, z]: Place): [number, number] => [W / 2 + (x * LARGE * AWAY) / (AWAY - z), H / 2 - (y * LARGE * AWAY) / (AWAY - z)]

const straight = (points: number, from: Place, to: Place, last: (part: number) => number): number[] =>
  Array.from({ length: points }, (_, i) => i / (points - 1)).flatMap((part) => [...from.map((one, j) => one + (to[j]! - one) * part), last(part)])
interface Arm {
  from: Place
  to: Place
  thick?: number
  row?: number
  /** Where it begins and ends on the way out of its body, 0 to 1. */
  out?: [number, number]
}
const armsOf = (arms: Arm[]): Brain['arms'] => ({
  count: arms.length,
  line: Float32Array.from(arms.flatMap(({ from, to, thick = 0.1 }) => straight(PIECE, from, to, () => thick))),
  said: Float32Array.from(arms.flatMap(({ row = 0, out = [0, 1] }) => [row, ...out, 0.5])),
})
const cordOf = (from: Place, to: Place, thick: number, long: number): Brain['cords'] => ({
  count: 1,
  line: Float32Array.from(straight(BUNDLE, from, to, () => thick)),
  said: Float32Array.from([0, 1, 1, long, 0.3]),
})
/** A way from the first row to the second one, as straight as an arrow. */
const wayOf = (id: number, from: Place, to: Place): Route => ({ id, f: 0, g: 1, long: Math.hypot(...from.map((one, j) => one - to[j]!)), line: Float32Array.from(straight(WAY, from, to, (part) => part)) }) as Route

/** Lines, and `count` cells of which no one is in the picture yet. */
const cellsOf = ({ arms = [], cords, count = 0 }: { arms?: Arm[]; cords?: Brain['cords']; count?: number } = {}): Cells => ({
  brain: { regions: [{}, {}], arms: armsOf(arms), cords: cords ?? { count: 0, line: new Float32Array(0), said: new Float32Array(0) } } as unknown as Brain,
  before: null,
  count,
  now: new Float32Array(count * 4),
  own: Float32Array.from({ length: count * 4 }, (_, o) => (o % 4 === 0 ? 0.13 : 0)),
  state: Float32Array.from({ length: count * STATE }, (_, o) => (o % STATE === 0 ? -1000 : o % STATE === 1 ? 1 : 0)),
})
/** A body in the picture: where it is, half of how wide, and how deep. */
interface Body {
  x: number
  y: number
  half: number
  deep?: number
  /** Which of the kinds of arms it has. */
  arms?: number
}
const withBodies = (bodies: Body[]): Pick<Frame, 'spots' | 'seen'> => {
  const kinds = Array.from({ length: KINDS * 2 }, (_, kind) => bodies.flatMap(({ arms }, i) => (arms === kind ? [i] : [])))
  let from = bodies.length
  return {
    spots: Float32Array.from(bodies.flatMap(({ x, y, half, deep = AWAY }) => [x, y, deep, half])),
    seen: {
      list: Int32Array.from([...bodies.map((_, i) => i), ...kinds.flat()]),
      cells: bodies.length,
      twigs: kinds.map(({ length }) => [(from += length) - length, length] as const),
    },
  }
}

const frameOf = (more: Partial<Frame> = {}): Frame => ({
  ...{ width: W, height: H, dense: 1, eye: eyeAt() },
  paint: { light: false, accent: GREEN, waits: GREY },
  ...{ time: 100, still: true, sway: 0, moves: false },
  tones: Float32Array.from([...RED, ...BLUE, ...GREY, ...GREY]),
  shifts: noShifts(4),
  ...{ pulls: new Float32Array(PULL * 5), pulled: 0, shown: [1, 0], grown: 1, dim: 1, strong: false },
  ...withBodies([]),
  ...{ under: [], links: [], runs: [], sparks: [] },
  ...more,
})
const BY_DAY: Pick<Frame, 'paint'> = { paint: { light: true, accent: GREEN, waits: GREY } }

/** What is seen at a place of the whole picture: red, green and blue as they are on black, and how solid it is. */
type Point = [number, number, number, number]
type Seen = (x: number, y: number) => Point
/** Puts the cells where in the network they are that are seen there. */
const stand = ({ now }: Cells, { spots }: Pick<Frame, 'spots'>): void => {
  for (let o = 0; o < spots.length; o += 4) {
    const [x, y, deep, half] = spots.subarray(o) as unknown as [number, number, number, number]
    now.set([x - W / 2, H / 2 - y, 0, half].map((one) => (one * deep) / LARGE / AWAY), o)
    now[o + 2] = AWAY - deep
  }
}
const draw = (cells: Cells, more: Partial<Frame> = {}): Seen => {
  const frame = frameOf(more)
  stand(cells, frame)
  picture.setCells(cells)
  picture.draw(frame)
  return look()
}
/** What is on the canvas now, and stays when something else is drawn. */
const copy = (): typeof shown => ({ ...shown, data: shown.data.slice() })
const look = (): Seen => {
  const { data, width, height } = copy()
  return (x, y) => {
    const [i, j] = [Math.floor(x), Math.floor(y)]
    if (i < 0 || j < 0 || i >= width || j >= height) return [0, 0, 0, 0]
    const o = (j * width + i) * 4
    const a = data[o + 3]!
    return [(data[o]! * a) / 255, (data[o + 1]! * a) / 255, (data[o + 2]! * a) / 255, a]
  }
}
/** How bright that is. */
const bright = ([r, g, b]: Point): number => Math.max(r, g, b)
/** Points in a row from one place to another, both of them with it. */
const row = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i)
/** Whether nothing at all is seen. */
const isEmpty = (): boolean => shown.data.every((one) => one === 0)
/** All the light that there is. */
const sum = (): number => shown.data.reduce((all, one, o) => (o % 4 === 3 ? all + one : all), 0)
/** The first place where two pictures, as they are seen on black, differ by more than this. */
const firstOff = (a: Uint8ClampedArray, b: Uint8ClampedArray, most: number): number =>
  a.findIndex((one, o) => Math.abs(o % 4 === 3 ? one - b[o]! : (one * a[o | 3]! - b[o]! * b[o | 3]!) / 255) > most)

/** An arm from the left to the right, 20 points wide. */
const across: Arm = { from: [-1.5, 0, 0], to: [1.5, 0, 0] }

describe('the arms of a folder', () => {
  it('have its colour, are as wide as they are, and round: the light comes from above', () => {
    const at = draw(cellsOf({ arms: [{ ...across, thick: 0.105 }, { from: [0, -1.5, 0], to: [1, -1.5, 0], row: 1 }] }))
    const [r, g, b, a] = at(300, 200)
    expect([g, b]).toEqual([0, 0])
    expect(a).toBeGreaterThan(235)
    expect(r).toBeGreaterThan(100)
    expect(at(350, 350)[0]).toBe(0)
    expect(at(350, 350)[2]).toBeGreaterThan(100)
    const wide = row(150, 250).filter((y) => at(300, y)[3] > 127)
    expect(wide.length).toBeGreaterThanOrEqual(20)
    expect(wide.length).toBeLessThanOrEqual(22)
    // It is brighter above than below, and has soft edges.
    expect(at(300, 194)[0]).toBeGreaterThan(at(300, 206)[0] * 1.3)
    expect(row(185, 195).some((y) => at(300, y)[3] > 20 && at(300, y)[3] < 235)).toBe(true)
    // By day they are ink, a little pale.
    const day = draw(cellsOf({ arms: [across] }), BY_DAY)(300, 200)
    expect(day[0]).toBeGreaterThan(day[1] + 100)
    expect(day[3]).toBeGreaterThan(235)
  })

  it('are one line, however many pieces they are drawn in', () => {
    const bend = armsOf([across])
    // Its middle hangs down.
    for (let i = 0; i < PIECE; i++) bend.line[i * 4 + 1] = Math.cos((i / (PIECE - 1) - 0.5) * 3) * -0.8
    const cells = cellsOf()
    for (const [thick, name] of [[0.1, 'thick'], [0.012, 'thin']] as const) {
      for (let i = 0; i < PIECE; i++) bend.line[i * 4 + 3] = thick
      const at = draw({ ...cells, brain: { ...cells.brain, arms: bend } })
      const solid = row(170, 430).map((x) => Math.max(...row(150, 330).map((y) => at(x, y)[3])))
      expect(Math.max(...solid) - Math.min(...solid), name).toBeLessThan(name === 'thick' ? 2 : 40)
    }
  })

  it('begin round, so that they come out of the one they leave without a corner', () => {
    const at = draw(cellsOf({ arms: [across] }))
    // It begins at 150.
    expect(at(152, 200)[3]).toBeGreaterThan(235)
    expect(at(152, 192)[3]).toBe(0)
    expect(at(161, 192)[3]).toBeGreaterThan(235)
  })

  it('grow out of the body at the beginning, those farther out later', () => {
    const cells = cellsOf({ arms: [{ ...across, out: [0, 0.5] }, { from: [-1.5, 1, 0], to: [1.5, 1, 0], out: [0.5, 1] }] })
    const far = (grown: number, y: number): number => {
      const at = draw(cells, { grown })
      return row(0, W - 1).filter((x) => at(x, y)[3] > 60).length
    }
    expect(far(0, 200)).toBe(0)
    expect(far(0.2, 200)).toBeGreaterThan(60)
    expect(far(0.2, 200)).toBeLessThan(200)
    expect(far(0.2, 100)).toBe(0)
    expect(far(0.6, 200)).toBeGreaterThan(290)
    expect(far(0.6, 100)).toBeGreaterThan(20)
    expect(far(1, 100)).toBeGreaterThan(290)
  })

  it('a slow glow goes along them, but not where nothing may move by itself', () => {
    const glowing = (still: boolean): number => {
      const cells = cellsOf({ arms: [across] })
      const all = row(0, 40).map((time) => bright(draw(cells, { still, time })(300, 196)))
      return Math.max(...all) - Math.min(...all)
    }
    expect(glowing(false)).toBeGreaterThan(40)
    expect(glowing(true)).toBe(0)
  })

  it('are soft and faint far behind, and only soft before', () => {
    /** The most of an arm that is so much nearer, and over how many points its edge goes. */
    const edgeAt = (z: number): [number, number] => {
      const at = draw(cellsOf({ arms: [{ from: [-1.5, 0, z], to: [1.5, 0, z], thick: 0.3 }] }))
      const most = at(300, 200)[3]
      return [most, row(100, 200).filter((y) => at(300, y)[3] > most * 0.1 && at(300, y)[3] < most * 0.9).length]
    }
    const [here, sharp] = edgeAt(0)
    const [behind, soft] = edgeAt(-6)
    const [before, softer] = edgeAt(2)
    expect(here).toBeGreaterThan(235)
    expect(before).toBeGreaterThan(190)
    expect(behind).toBeLessThan(120)
    expect(behind).toBeGreaterThan(10)
    expect(sharp).toBeLessThan(3)
    expect(soft).toBeGreaterThan(5)
    expect(softer).toBeGreaterThan(5)
    // With more contrast it stays easy to see.
    const strong = draw(cellsOf({ arms: [{ from: [-1.5, 0, -6], to: [1.5, 0, -6], thick: 0.3 }] }), { strong: true })
    expect(strong(300, 200)[3]).toBeGreaterThan(behind * 1.4)
  })

  it.each([['behind', -1], ['before', 1]] as const)('nothing jumps while they go out of focus, %s it', (_, way) => {
    let last: { data: Uint8ClampedArray; all: number } | null = null
    for (let blur = 0; blur < 11.6; blur += 0.1) {
      const z = way > 0 ? (AWAY * blur) / (15 + blur) : (-AWAY * blur) / (15 - blur)
      // As wide on the screen wherever it is: only how soft it is changes, and how faint.
      const large = (AWAY - z) / AWAY
      draw(cellsOf({ arms: [{ from: [-4 * large, 0, z], to: [4 * large, 0.9 * large, z], thick: 0.04 * large }] }), { strong: true })
      const now = { data: copy().data, all: sum() / Math.max(0.45, Math.exp(Math.min(0, z) / 2.2)) }
      if (last) {
        expect(firstOff(now.data, last.data, 26), `${blur}`).toBe(-1)
        expect(Math.abs(now.all / last.all - 1), `${blur}`).toBeLessThan(0.06)
      }
      last = now
    }
  })

  it('are nowhere when they are beside the picture, or behind the eye', () => {
    draw(cellsOf({ arms: [{ from: [5, 0, 0], to: [8, 0, 0] }, { from: [0, 9, 0], to: [0, 5, 0] }, { from: [-1, 0, 9], to: [1, 0, 12] }] }))
    expect(isEmpty()).toBe(true)
  })

  it('go with their folder, become fainter while it goes, and the ones of before are there until then', () => {
    const cells = cellsOf({ arms: [across] })
    const shifts = noShifts(4)
    setShift(shifts, 0, [0, 0, 0], [0.5, 1, 0], 1)
    setShift(shifts, 2, [0, 0, 0], [0, -1, 0], 0.5)
    const at = draw({ ...cells, before: cells.brain }, { shifts, shown: [1, 0.5] })
    expect(at(300, 200)[3]).toBe(0)
    expect(at(420, 100)[3]).toBeGreaterThan(235)
    // The first row of the network before comes after both rows of this one. It is half as large there.
    expect(at(300, 300)[3]).toBeGreaterThan(100)
    expect(at(300, 300)[3]).toBeLessThan(155)
    expect(at(420, 300)[3]).toBe(0)
    expect(row(280, 320).filter((y) => at(300, y)[3] > 60).length).toBeLessThan(13)
    picture.settled()
    picture.draw(frameOf({ shifts, shown: [1, 0] }))
    expect(look()(300, 300)[3]).toBe(0)
    expect(look()(420, 100)[3]).toBeGreaterThan(235)
  })

  it('bend where something is pulled, and do not tear', () => {
    const pulls = new Float32Array(PULL * 5)
    const pulled = putPulls([{ at: [0, 0, 0], reach: 1.2, body: 0.1, by: [0, 0.8, 0], near: 0 }], pulls)
    const at = draw(cellsOf({ arms: [across] }), { pulls, pulled })
    const place = (x: number): [number, number] => {
      const to = [x, 0, 0]
      bent(to, pulls, pulled)
      return placeOf(to as Place)
    }
    expect(at(300, 200)[3]).toBe(0)
    for (const x of [-1.4, -0.8, -0.55, 0, 0.3, 0.8, 1.4]) expect(at(...place(x))[3], `${x}`).toBeGreaterThan(150)
    for (const x of row(160, 440)) expect(Math.max(...row(80, 230).map((y) => at(x, y)[3])), `${x}`).toBeGreaterThan(230)
  })

  it('one that is pulled into the picture from beside it is seen', () => {
    const pulls = new Float32Array(PULL * 5)
    const pulled = putPulls([{ at: [0, 3, 0], reach: 1.5, body: 0.1, by: [0, -3, 0], near: 0 }], pulls)
    const cells = cellsOf({ arms: [{ from: [-0.5, 3, 0], to: [0.5, 3, 0] }] })
    draw(cells)
    expect(isEmpty()).toBe(true)
    expect(draw(cells, { pulls, pulled })(300, 200)[3]).toBeGreaterThan(200)
  })

  it('are dim when something else is meant, and thin ones are wider where more contrast is wished for', () => {
    const thin = cellsOf({ arms: [{ from: [-1.5, -0.005, 0], to: [1.5, -0.005, 0], thick: 0.003 }] })
    const most = draw(cellsOf({ arms: [across] }))(300, 200)[3]
    expect(draw(cellsOf({ arms: [across] }), { dim: 0.3 })(300, 200)[3] / most).toBeCloseTo(0.3, 1)
    expect(draw(thin)(300, 201)[3]).toBeLessThan(5)
    expect(draw(thin, { strong: true })(300, 201)[3]).toBeGreaterThan(8)
  })

  it('soft ones go on to the edge of the picture', () => {
    for (const z of [-3, -8, -30]) {
      // So far to the left that is there.
      const edge = (W / 2 / LARGE / AWAY) * (AWAY - z)
      const far = edge / 3
      const at = draw(cellsOf({ arms: [1, -1].map((side) => ({ from: [side * (edge - far), 0, z], to: [side * (edge + far), 0, z], thick: 0.8 })) }), { strong: true })
      const most = at(20, 200)[3]
      expect(most, `${z}`).toBeGreaterThan(20)
      for (const x of [0, 1, W - 1]) expect(Math.abs(at(x, 200)[3] - most), `${z} ${x}`).toBeLessThan(most * 0.05)
    }
  })

  it('float where the scene says so', () => {
    const cells = cellsOf({ arms: [{ ...across, thick: 0.02 }] })
    const highest = (time: number): number => {
      const at = draw(cells, { sway: 0.1, still: false, time })
      return row(150, 250).findIndex((y) => at(300, y)[3] > 100)
    }
    const all = row(0, 12).map(highest)
    expect(Math.max(...all) - Math.min(...all)).toBeGreaterThan(8)
  })
})

describe('what goes from folder to folder', () => {
  const cords = cordOf([-2, 0, 0], [2, 0, 0], 0.05, 4)
  /** How solid it is along its middle. */
  const along = (at: Seen, from = 110, to = 490): number[] => row(from, to).map((x) => at(x, 200)[3])
  /** How often it goes from more to less. */
  const pieces = (all: number[]): number => {
    const half = (Math.max(...all) + Math.min(...all)) / 2
    return all.filter((one, i) => i > 0 && one <= half && all[i - 1]! > half).length
  }

  it('is made of short pieces with gaps, from the colour of the one to that of the other', () => {
    const at = draw(cellsOf({ cords }))
    const all = along(at)
    // One for each 0.078, on a way of 380 points.
    expect(pieces(all)).toBeGreaterThan(44)
    expect(pieces(all)).toBeLessThan(53)
    // The thread within them goes through the gaps.
    expect(Math.min(...all)).toBeGreaterThan(40)
    expect(Math.min(...all)).toBeLessThan(Math.max(...all) * 0.75)
    const [left, right] = [at(110, 200), at(490, 200)]
    expect(left[0]).toBeGreaterThan(left[2] * 3)
    expect(right[2]).toBeGreaterThan(right[0] * 3)
  })

  it('is one soft line where it is out of focus', () => {
    const { line, said } = cords
    const behind = { count: 1, said, line: line.map((one, o) => (o % 4 === 2 ? -9 : one * 2)) }
    const all = along(draw(cellsOf({ cords: behind })), 200, 400)
    expect(Math.min(...all)).toBeGreaterThan(5)
    expect(Math.max(...all) - Math.min(...all)).toBeLessThan(8)
  })

  it('comes after the arms have grown, and is dim when something else is meant', () => {
    draw(cellsOf({ cords }), { grown: 0.6 })
    expect(isEmpty()).toBe(true)
    const most = Math.max(...along(draw(cellsOf({ cords }))))
    expect(Math.max(...along(draw(cellsOf({ cords }), { dim: 0.3 })))).toBeLessThan(most * 0.4)
  })
})

describe('a neuron', () => {
  const [x, y] = [300, 200]
  /** One note. */
  const one = (more: Partial<Body> = {}): Pick<Frame, 'spots' | 'seen'> => withBodies([{ x, y, half: 60, ...more }])
  /** A light on it. */
  const lit = (cells: Cells, since: number, { takes = 3, strong = 1, keeps = 0, colour = BLUE, stays = 0 } = {}): Cells => {
    cells.state.set([since, takes, strong, keeps, ...colour, stays])
    return cells
  }

  it('has a body that is not quite round, and in it a chip: a square with pins on its four sides', () => {
    const at = draw(cellsOf({ count: 1 }), one())
    const far = row(0, 35).map((k) => row(40, 80).findIndex((r) => at(x + r * Math.cos(k / 5.7), y + r * Math.sin(k / 5.7))[3] < 127) + 40)
    expect(Math.min(...far)).toBeGreaterThan(50)
    expect(Math.max(...far)).toBeLessThan(70)
    expect(Math.max(...far) - Math.min(...far)).toBeGreaterThan(3)
    // The chip is nearly white, what lies around it dark, and the skin has the colour of the folder.
    const [chip, moat, skin] = [at(x, y), at(x + 18, y - 18), at(x, y - 50)]
    expect(Math.min(...chip)).toBeGreaterThan(160)
    expect(bright(moat)).toBeLessThan(110)
    expect(skin[0]).toBeGreaterThan(skin[1] * 3)
    // Three pins on each side.
    const square = 60 * 0.27
    for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
      const pins = row(-14, 14).map((k) => bright(at(x + dx * square * 1.36 + dy * k, y + dy * square * 1.36 + dx * k)))
      expect(pins.filter((one, k) => k > 0 && one > 120 && pins[k - 1]! <= 120), `${dx} ${dy}`).toHaveLength(3)
    }
    // It catches the light from above.
    expect(bright(at(x, y - 40))).toBeGreaterThan(bright(at(x, y + 40)))
  })

  it('is on paper a cell with a dark chip in it', () => {
    const at = draw(cellsOf({ count: 1 }), { ...one(), ...BY_DAY })
    expect(Math.min(...at(x + 18, y - 18).slice(0, 3))).toBeGreaterThan(130)
    expect(bright(at(x, y))).toBeLessThan(190)
    expect(at(x, y)[1]).toBeLessThan(40)
  })

  it('is a small light with a brighter square in it when it is small', () => {
    const at = draw(cellsOf({ count: 1 }), one({ half: 3 }))
    expect(at(x, y)[1]).toBeGreaterThan(at(x - 3, y)[1] + 20)
    expect(row(290, 310).filter((x) => at(x, y)[3] > 100).length).toBeLessThan(8)
    // It is never nothing, only fainter.
    const tiny = draw(cellsOf({ count: 1 }), one({ half: 0.4 }))(x, y)
    expect(tiny[3]).toBeGreaterThan(30)
    expect(tiny[3]).toBeLessThan(200)
  })

  it('does not change its look at once while one comes nearer', () => {
    let last: Uint8ClampedArray | null = null
    for (let half = 2.6; half < 40; half += 0.1) {
      draw(cellsOf({ count: 1 }), one({ half }))
      const { data } = copy()
      if (last) expect(firstOff(data, last, 60), `${half}`).toBe(-1)
      last = data
    }
  })

  it('hides what is behind it, also where it is so far away that it is faint itself', () => {
    const arms = [{ from: [-1.5, 0, -7], to: [1.5, 0, -7], thick: 1, row: 1 } as Arm]
    const behind = draw(cellsOf({ arms }), { strong: true })(x, y - 40)[2]
    expect(behind).toBeGreaterThan(40)
    expect(draw(cellsOf({ arms, count: 1 }), { ...one({ deep: 14 }), strong: true })(x, y - 40)[2]).toBeLessThan(behind * 0.2)
    // A small one as well.
    const middle = draw(cellsOf({ arms }), { dim: 0.3, strong: true })(x, y)[2]
    expect(draw(cellsOf({ arms, count: 1 }), { ...one({ deep: 10, half: 10 }), dim: 0.3, strong: true })(x, y - 6)[2]).toBeLessThan(middle * 0.25)
  })

  it('is before all lines, also before those that are nearer', () => {
    for (const z of [-5, 0, 3]) {
      const large = (AWAY - z) / AWAY
      const at = draw(cellsOf({ arms: [{ from: [-1.5 * large, -0.4 * large, z], to: [1.5 * large, -0.4 * large, z], thick: 0.05 * large, row: 1 }], count: 1 }), { ...one(), strong: true })
      expect(at(x - 100, y + 40)[2], `${z}`).toBeGreaterThan(10)
      expect(at(x, y + 40)[2], `${z}`).toBe(0)
    }
  })

  it('the nearer one of two is before the other', () => {
    const cells = cellsOf({ count: 2 })
    cells.own[4 + 1] = 1
    const two = (deep: [number, number]): Point => draw(cells, withBodies([{ x: 270, y, half: 40, deep: deep[0] }, { x: 330, y, half: 40, deep: deep[1] }]))(300, y)
    expect(two([8, 8.2])[0]).toBeGreaterThan(two([8, 8.2])[2])
    expect(two([8.2, 8])[2]).toBeGreaterThan(two([8.2, 8])[0])
  })

  it('one that is chosen is before those that are nearer, and one that is only linked to it is not', () => {
    const cells = cellsOf({ count: 2 })
    cells.own[4 + 1] = 1
    const bodies = withBodies([{ x: 270, y, half: 40, deep: 8.2 }, { x: 330, y, half: 40, deep: 8 }])
    const held = (much: number): Point => {
      cells.state[7] = much
      return draw(cells, bodies)(300, y)
    }
    const [linked, chosen] = [held(0.6), held(0.9)]
    expect(linked[2]).toBeGreaterThan(linked[1])
    // It is in the accent then.
    expect(chosen[1]).toBeGreaterThan(chosen[2])
  })

  it('is soft out of focus, but the chip in it is seen for longer', () => {
    const edge = (deep: number): number => {
      const at = draw(cellsOf({ count: 1 }), one({ deep }))
      const most = at(x, y - 40)[3]
      return row(100, 170).filter((y) => at(x, y)[3] > most * 0.1 && at(x, y)[3] < most * 0.9).length
    }
    expect(edge(8)).toBeLessThan(4)
    expect(edge(5)).toBeGreaterThan(8)
    const at = draw(cellsOf({ count: 1 }), one({ deep: 5 }))
    expect(bright(at(x, y))).toBeGreaterThan(bright(at(x + 18, y - 18)) + 40)
  })

  it('goes out of the way when it is very near to the eye', () => {
    draw(cellsOf({ count: 1 }), one({ deep: 1.3 }))
    expect(isEmpty()).toBe(true)
  })

  it('has arms from near, which move softly, and thorns on them', () => {
    const cells = cellsOf({ count: 1 })
    const around = (at: Seen): number => row(0, 719).filter((k) => at(x + 150 * Math.cos(k / 114.6), y + 150 * Math.sin(k / 114.6))[3] > 40).length
    expect(around(draw(cells, one()))).toBe(0)
    for (const arms of [0, 3, KINDS + 2]) expect(around(draw(cells, one({ arms }))), `${arms}`).toBeGreaterThan(8)
    const pictures = [[false, 1], [false, 3], [true, 1], [true, 3]].map(([still, time]) => {
      draw(cells, { ...one({ arms: 2 }), still: still as boolean, time: time as number })
      return copy().data
    })
    expect(firstOff(pictures[0]!, pictures[1]!, 60)).toBeGreaterThan(-1)
    expect(firstOff(pictures[2]!, pictures[3]!, 0)).toBe(-1)
    // Without the thorns there is less of it.
    draw(cells, one({ arms: 2 }))
    const withThorns = sum()
    const { twigs, ...order } = TestWorker.all[0]!.orders.at(-1)!
    let data!: Uint8Array
    drawer(({ room }) => (data = new Uint8Array(room)))({ ...order, room: undefined, twigs: twigs!.map((all) => all.filter(({ isThorn }) => !isThorn)) })
    expect(withThorns).toBeGreaterThan(data.reduce((all, one, o) => (o % 4 === 3 ? all + one : all), 0) * 1.01)
    // From far nobody could see the arms.
    draw(cells, one({ arms: 2 }))
    const all = sum()
    draw(cells, one())
    const alone = sum()
    expect(all).toBeGreaterThan(alone * 1.2)
  })

  it('lights up in the colour of whoever is there, the arms after the body, and grows faint again', () => {
    const at = (time: number, still = false): Seen => draw(lit(cellsOf({ count: 1 }), 100), { ...one({ arms: 2, half: 30 }), time, still })
    const skin = (seen: Seen): Point => seen(x, y - 24)
    expect(skin(at(99.9))[2]).toBeLessThan(40)
    expect(skin(at(100.3))[2]).toBeGreaterThan(skin(at(100.3))[0] + 60)
    expect(skin(at(106))[2]).toBeLessThan(60)
    expect(skin(at(109))[2]).toBeLessThan(40)
    // The light goes out along the arms.
    const outer = (seen: Seen): number => Math.max(...row(0, 719).map((k) => seen(x + 105 * Math.cos(k / 114.6), y + 105 * Math.sin(k / 114.6))[2]))
    expect(outer(at(100.15))).toBeLessThan(60)
    expect(outer(at(100.8))).toBeGreaterThan(120)
    // One that comes while the last is still there finds them lit.
    const again = lit(cellsOf({ count: 1 }), 100)
    again.state[1]! *= -1
    expect(outer(draw(again, { ...one({ arms: 2, half: 30 }), time: 100.15, still: false }))).toBeGreaterThan(90)
    // Where nothing may move it stands, and goes later.
    expect(skin(at(105.5, true))[2]).toBeGreaterThan(150)
    expect(skin(at(107, true))[2]).toBeLessThan(40)
  })

  it('stays lit by the accent for as long as an answer rests on it, and stays bright when all else is dim', () => {
    const cells = cellsOf({ count: 2 })
    cells.state.set([-1000, 1, 0, 1, 0, 0, 0, 1])
    const at = draw(cells, { ...withBodies([{ x: 200, y, half: 30 }, { x: 400, y, half: 30 }]), dim: 0.3 })
    expect(at(200, y - 24)[1]).toBeGreaterThan(110)
    expect(at(200, y - 24)[3]).toBe(255)
    expect(at(400, y - 24)[3]).toBeLessThan(90)
  })

  it('the memory has a second skin', () => {
    const cells = cellsOf({ count: 1 })
    const ring = (at: Seen): number => row(0, 71).filter((k) => row(74, 100).some((r) => at(x + r * Math.cos(k / 11.46), y + r * Math.sin(k / 11.46))[3] > 60)).length
    expect(ring(draw(cells, one()))).toBe(0)
    cells.own[3] = 1
    expect(ring(draw(cells, one()))).toBe(72)
  })
})

describe('what runs along the ways', () => {
  const way = wayOf(1, [-2, 0, 0], [2, 0, 0])
  const run = (more: Partial<Run> = {}): Run => ({ route: way, kind: PULSE, head: 3, long: 1.5, thick: 3, seen: 1, each: 0.08, colour: BLUE, ...more })
  /** The brightest across the way at a place of it. */
  const at = (seen: Seen, x: number): number => Math.max(...row(-3, 3).map((k) => Math.max(...seen(x + k, 200))))

  it('is a light in short pieces, bright at its head and faint at its end', () => {
    const seen = draw(cellsOf(), { runs: [run()] })
    // The way begins at 100, and one of it is 100 points.
    expect(at(seen, 396)).toBeGreaterThan(220)
    expect(Math.min(...seen(396, 200).slice(0, 3))).toBeGreaterThan(110)
    expect(at(seen, 340)).toBeLessThan(at(seen, 380))
    expect(at(seen, 280)).toBeLessThan(at(seen, 340))
    expect(at(seen, 230)).toBeLessThan(10)
    expect(at(seen, 420)).toBeLessThan(30)
    const all = row(330, 398).map((x) => bright(seen(x, 202)))
    expect(all.filter((one, k) => k > 0 && one < 0.6 * all[k - 1]!).length).toBeGreaterThan(4)
    // It glows softly around it.
    expect(bright(seen(390, 208))).toBeGreaterThan(15)
    // On paper it is ink.
    const day = draw(cellsOf(), { runs: [run()], ...BY_DAY })
    const [solid, x] = row(385, 398).map((x) => [day(x, 200)[3], x] as const).sort(([a], [b]) => b - a)[0]!
    expect(solid).toBeGreaterThan(200)
    expect(day(x, 200)[2]).toBeGreaterThan(day(x, 200)[0] + 100)
  })

  it('a way that stays lit is as bright everywhere, and two on each other are not brighter', () => {
    const lit = run({ kind: LIT, head: 4, long: 4 })
    const one = draw(cellsOf(), { runs: [lit] })
    const all = row(120, 480).map((x) => at(one, x))
    expect(Math.min(...all)).toBeGreaterThan(Math.max(...all) * 0.6)
    const single = copy().data
    draw(cellsOf(), { runs: [lit, lit] })
    expect(firstOff(shown.data, single, 1)).toBe(-1)
    // Its pieces go along it, but not where nothing may move by itself.
    draw(cellsOf(), { runs: [lit], time: 100.02 })
    expect(firstOff(shown.data, single, 0)).toBe(-1)
    draw(cellsOf(), { runs: [lit], time: 100.02, still: false })
    expect(firstOff(shown.data, single, 20)).toBeGreaterThan(-1)
  })

  it('follows its way where that bends', () => {
    const way = wayOf(1, [-2, 0, 0], [2, 0, 0])
    const height = (part: number): number => Math.sin(part * Math.PI)
    for (let i = 0; i < WAY; i++) way.line[i * 4 + 1] = height(i / (WAY - 1))
    const seen = draw(cellsOf(), { runs: [run({ route: way, kind: LIT, head: 4, long: 4 })] })
    for (const part of [0.1, 0.25, 0.4, 0.5, 0.7, 0.9]) {
      const [x, y] = placeOf([part * 4 - 2, height(part), 0])
      expect(Math.max(...row(-6, 6).map((k) => seen(x + k, y)[3])), `${part}`).toBeGreaterThan(100)
    }
  })

  it('goes with its folders, and over the bodies', () => {
    const shifts = noShifts(4)
    setShift(shifts, 1, [0, 0, 0], [0, 1, 0], 1)
    const seen = draw(cellsOf({ count: 1 }), { runs: [run({ kind: LIT, head: 4, long: 4 })], shifts, ...withBodies([{ x: 300, y: 150, half: 40 }]) })
    // In the middle it is half of the way up.
    expect(bright(seen(300, 200))).toBeLessThan(100)
    const [on, beside] = [150, 170].map((y) => Math.max(...row(-6, 6).map((k) => seen(300 + k, y)[2])))
    expect(on).toBeGreaterThan(beside! + 80)
  })

  it('from near each link is a thread in pieces, from one colour to the other, below the bodies', () => {
    const link = run({ kind: LINK, head: 4, long: 4, thick: 0.03, each: 0.2, colour: RED, to: BLUE })
    const seen = draw(cellsOf({ count: 1 }), { links: [link], ...withBodies([{ x: 300, y: 200, half: 40 }]) })
    const all = row(110, 250).map((x) => seen(x, 200)[3])
    expect(all.filter((one, k) => k > 0 && one < 200 && all[k - 1]! >= 200).length).toBeGreaterThan(5)
    expect(seen(116, 200)[0]).toBeGreaterThan(seen(116, 200)[2])
    expect(seen(484, 200)[2]).toBeGreaterThan(seen(484, 200)[0])
    expect(seen(300, 170)[2]).toBe(0)
  })

  it('is nothing when nobody knows its way any more', () => {
    draw(cellsOf(), { runs: [run()] })
    const { ways, ...order } = TestWorker.all[0]!.orders[0]!
    expect(ways).toHaveLength(1)
    let room!: ArrayBuffer
    const isNothing = () => new Uint8Array(room).every((one) => one === 0)
    const tell = drawer((drawn) => (room = drawn.room))
    tell({ ...order, room: undefined })
    expect(isNothing()).toBe(true)
    tell({ ...order, ways: ways!, room: undefined })
    expect(isNothing()).toBe(false)
    tell({ ...order, forgets: true, room: undefined })
    expect(isNothing()).toBe(true)
  })
})

describe('sparks', () => {
  const spark = (more: Partial<Spark> = {}): Spark => ({ x: 300, y: 200, size: 50, kind: SQUARE, thick: 2, colour: BLUE, seen: 1, ...more })
  const onSquare = (at: Seen): number => row(251, 349).filter((x) => row(-3, 3).some((k) => at(x, 152 + k)[3] > 120)).length

  it('are a square, only its corners, or soft light', () => {
    const square = draw(cellsOf(), { sparks: [spark()] })
    expect(onSquare(square)).toBeGreaterThan(96)
    expect(square(300, 200)[3]).toBe(0)
    const corners = draw(cellsOf(), { sparks: [spark({ kind: CORNERS })] })
    expect(onSquare(corners)).toBeGreaterThan(30)
    expect(onSquare(corners)).toBeLessThan(60)
    const halo = draw(cellsOf(), { sparks: [spark({ kind: HALO })] })
    expect(halo(300, 200)[2]).toBeGreaterThan(200)
    expect(halo(315, 200)[2]).toBeLessThan(halo(305, 200)[2])
    expect(halo(351, 200)[3]).toBe(0)
  })

  it('have thicker lines where more contrast is wished for', () => {
    draw(cellsOf(), { sparks: [spark()] })
    const all = sum()
    draw(cellsOf(), { sparks: [spark()], strong: true })
    expect(sum()).toBeGreaterThan(all * 1.4)
  })

  it('large light is as smooth and as bright as it would be point by point, below the neurons and above them', () => {
    for (const where of ['under', 'sparks'] as const) {
      const at = draw(cellsOf(), { [where]: [spark({ kind: HALO, size: 180 })] })
      const all = row(300, 480).map((x) => at(x, 200)[2])
      all.forEach((one, k) => k > 0 && expect(all[k - 1]! - one, `${where} ${k}`).toBeGreaterThanOrEqual(-2))
      // `(e^-5q + e^-40q / 2) (1 - far)`, with q the square of how far out it is.
      const far = 60 / 180
      expect(at(360, 200)[2]).toBeGreaterThan((Math.exp(-5 * far * far) * 0.8 + Math.exp(-40 * far * far) * 0.5) * (1 - far) * 255 - 8)
      expect(at(360, 200)[2]).toBeLessThan((Math.exp(-5 * far * far) * 0.8 + Math.exp(-40 * far * far) * 0.5) * (1 - far) * 255 + 8)
    }
    const body = withBodies([{ x: 300, y: 200, half: 40 }])
    expect(draw(cellsOf({ count: 1 }), { ...body, under: [spark({ kind: HALO, size: 180 })] })(300, 170)[2]).toBe(0)
    expect(draw(cellsOf({ count: 1 }), { ...body, sparks: [spark({ kind: HALO, size: 180 })] })(300, 170)[2]).toBeGreaterThan(80)
  })
})

/* ---- the real network ---- */

/** What the last frame of a scene was, after all this was done in it. */
function takenFrom(brain: Brain, does: (scene: Scene, clock: TestClock) => void = () => {}): { frame: Frame; cells: Cells } {
  const clock = new TestClock()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 900, height: 600 } as DOMRect)
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  const taken = new TestPicture()
  const scene = startScene(document.createElement('div'), { now: clock.now, picture: () => taken })!
  scene.setBrain(brain)
  clock.pass(4000)
  does(scene, clock)
  clock.pass(500)
  scene.stop()
  return { frame: taken.frames.at(-1)!, cells: taken.brains.at(-1)! }
}
/** All that there is to see at once: lights that run, a chosen note, one that is held. */
const busy = (brain: Brain): ReturnType<typeof takenFrom> =>
  takenFrom(brain, (scene, clock) => {
    const { paths } = brain
    scene.sources([{ path: paths[1]!, number: 1 }, { path: paths[2]!, number: 2 }, { path: paths[0]!, number: 3 }])
    scene.turnTo(paths[0]!)
    clock.pass(3000)
    scene.happen({ word: 'changed', note: paths[0]!, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
    const { x, y } = scene.where(paths[0]!)!
    scene.take(x, y)
    scene.pull(40, 30)
  })
/** Its first note is linked to all others, near and far. */
const small = brainWith(
  Array.from({ length: 24 }, (_, i) => `${['Work', 'Home', 'Books'][i % 3]!}/Note ${i}.md`),
  Array.from({ length: 23 }, (_, i): [string, string] => ['Work/Note 0.md', `${['Work', 'Home', 'Books'][(i + 1) % 3]!}/Note ${i + 1}.md`]),
)

describe('beside the page', () => {
  it('is drawn in parts that fit together without a seam', () => {
    const held = busy(small)
    expect([held.frame.links.length > 0, held.frame.pulled > 0, held.frame.runs.length > 0, held.frame.sparks.length > 0]).toEqual(Array(4).fill(true))
    for (const { frame, cells } of [held, takenFrom(small), takenFrom(manyNotes(1500)), { ...held, frame: { ...held.frame, dense: 2, width: 1800, height: 1200, eye: { ...held.frame.eye, scale: held.frame.eye.scale * 2 } } }]) {
      const [one, three] = [1, 3].map((many) => {
        begin(many).setCells(cells)
        picture.draw(frame)
        expect(TestWorker.all).toHaveLength(many)
        return copy()
      }) as [typeof shown, typeof shown]
      expect([three.width, three.height, one.width, one.height]).toEqual([frame.width, frame.height, frame.width, frame.height])
      expect(one.data.some((one) => one > 200)).toBe(true)
      // The sums may end a hair apart.
      expect(firstOff(three.data, one.data, 3)).toBe(-1)
    }
  })

  it('fits together wherever a part ends', () => {
    const { frame, cells } = busy(small)
    begin().setCells(cells)
    picture.draw(frame)
    const whole = copy().data
    const [order] = TestWorker.all[0]!.orders
    for (const row of [101, 202, 233, 300, 351, 404, 487]) {
      for (const part of [[0, 0, row / 600], [1, row / 600, 1]] as Order['part'][]) {
        let out!: Drawn
        drawer((drawn) => (out = drawn))({ ...structuredClone({ ...order!, room: undefined }), part })
        const { room, top, rows, width } = out
        expect([top, rows]).toEqual(part[0] ? [row, 600 - row] : [0, row])
        expect(firstOff(new Uint8ClampedArray(room, 0, rows * width * 4), whole.subarray(top * width * 4, (top + rows) * width * 4), 3), `${row}`).toBe(-1)
      }
    }
  })

  it('leaves out what is beside the picture, but nothing that reaches into it', () => {
    const { frame, cells } = busy(manyNotes(400))
    // The same, cut out of a picture that is larger on all sides.
    const [w, h] = [516, 312]
    const [left, top] = [(900 - w) / 2, (600 - h) / 2]
    begin().setCells(cells)
    picture.draw(frame)
    const large = look()
    const matrix = frame.eye.matrix.map((one, k) => one * [900 / w, 600 / h, 1, 1][k % 4]!)
    const spots = frame.spots.map((one, o) => one - [left, top, 0, 0][o % 4]!)
    const moved = (all: Spark[]): Spark[] => all.map((one) => ({ ...one, x: one.x - left, y: one.y - top }))
    picture.draw({ ...frame, width: w, height: h, eye: { ...frame.eye, matrix }, spots, under: moved(frame.under), sparks: moved(frame.sparks) })
    const cut = look()
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const [a, b] = [cut(x, y), large(x + left, y + top)]
        // How the light falls on an arm is worked out for as much of each row as there is.
        if (a.some((one, k) => Math.abs(one - b[k]!) > 12)) throw new Error(`${x} ${y}: ${a} and ${b}`)
      }
    }
  })

  it('gives less of the next picture to whoever needed longer for this one, and a still one always has the same parts', () => {
    begin(2).setCells(cellsOf({ arms: [across] }))
    const parts = () => TestWorker.all.map(({ orders }) => orders.at(-1)!.part)
    const halves = [[0, 0, 0.5], [1, 0.5, 1]]
    const again = () => picture.draw(frameOf())
    const loop = startLoop(stage, { frame: () => 0, slow: () => {} })
    again()
    expect(parts()).toEqual(halves)
    // Each row at the top is three times as much work.
    TestWorker.takes = ({ part, rows }) => rows * (part === 0 ? 3 : 1)
    for (let i = 0; i < 60; i++) again()
    const [[, begins, ends], [, next, end]] = parts() as [Order['part'], Order['part']]
    expect([begins, end]).toEqual([0, 1])
    expect(next).toBe(ends)
    expect(ends).toBeGreaterThan(0.22)
    expect(ends).toBeLessThan(0.28)
    // A still one between them changes nothing about that.
    loop.stop()
    again()
    expect(parts()).toEqual(halves)
    const goesOn = startLoop(stage, { frame: () => 0, slow: () => {} })
    again()
    expect(parts()[0]![2]).toBeCloseTo(ends, 5)
    // However long it took, something is left for each.
    TestWorker.takes = ({ part }) => (part === 0 ? 1000 : 0)
    for (let i = 0; i < 60; i++) again()
    expect(parts()[0]![2]).toBeGreaterThan(0.05)
    // Or it would not be the same to the last point each time.
    goesOn.stop()
    for (let i = 0; i < 3; i++) {
      again()
      expect(parts()).toEqual(halves)
    }
  })

  it('makes one picture at a time, and of those that were asked for meanwhile only the last', () => {
    TestWorker.isQuick = false
    begin(2).setCells(cellsOf({ arms: [across] }))
    const [first, second] = TestWorker.all
    const times = () => second!.orders.map(({ sight }) => sight.time)
    for (const time of [1, 2, 3]) picture.draw(frameOf({ time }))
    expect(times()).toEqual([1])
    first!.work()
    // A part alone would tear it.
    expect(puts).toBe(0)
    second!.work()
    expect(puts).toBe(2)
    expect(times()).toEqual([1, 3])
  })

  it('a picture that waits is not changed by what the scene writes into its lists meanwhile', () => {
    TestWorker.isQuick = false
    begin().setCells(cellsOf({ count: 2 }))
    const frame = frameOf({ ...withBodies([{ x: 100, y: 100, half: 20 }, { x: 300, y: 100, half: 20 }]), pulled: 1 })
    // There is more room in the list than is used.
    frame.seen.list = Int32Array.from([...frame.seen.list, 7, 7, 7])
    picture.draw(frame)
    picture.draw(frame)
    const lists = (of: Pick<Frame, 'tones' | 'shifts' | 'pulls' | 'spots'>) => [of.tones, of.shifts, of.pulls, of.spots].map((one) => [...one])
    const was = lists(frame)
    for (const one of [frame.tones, frame.shifts, frame.pulls, frame.spots, frame.seen.list]) one.fill(5)
    const [worker] = TestWorker.all
    worker!.work()
    expect(worker!.orders).toHaveLength(2)
    expect(lists(worker!.orders[1]!.sight)).toEqual(was)
    expect([...worker!.orders[1]!.sight.list]).toEqual([0, 1])
  })

  it('says only what is new', () => {
    const cells = cellsOf({ arms: [across], count: 12 })
    const orders = () => TestWorker.all[0]!.orders
    draw({ ...cells, before: cells.brain })
    picture.draw(frameOf())
    expect([orders()[0]!.lines, orders()[0]!.before, orders()[0]!.own, orders()[0]!.state].every(Boolean)).toBe(true)
    const { lines, before, own, state, touched } = orders()[1]!
    expect([lines, before, own, state, touched]).toEqual(Array(5).fill(undefined))
    // The same memory goes back and forth.
    expect(orders()[1]!.room?.byteLength).toBe(W * H * 4)
    picture.touch(4, 6)
    picture.touch(8, 9)
    picture.settled()
    picture.draw(frameOf())
    expect(orders()[2]).toMatchObject({ touched: { from: 4 }, before: null })
    expect(orders()[2]!.touched!.state).toHaveLength(5 * STATE)
    expect(orders()[2]!.state).toBeUndefined()
  })

  it('a neuron that moves takes its arms along, and where all of them are is only told when they move', () => {
    const cells = cellsOf({ count: 1 })
    const at = (x: number) => withBodies([{ x, y: 200, half: 15, arms: 2 }])
    const orders = () => TestWorker.all[0]!.orders
    draw(cells, at(150))
    picture.draw(frameOf(at(150)))
    expect(orders().map(({ now }) => !!now)).toEqual([true, false])
    const before = copy().data
    stand(cells, at(400))
    picture.draw(frameOf({ ...at(400), moves: true }))
    expect(orders()[2]!.now).toBeTruthy()
    // It looks as before, but 250 points farther to the right. Only the arms turn a little to who looks.
    const all = (data: Uint8ClampedArray, from: number): number => data.reduce((all, one, o) => (o % 4 === 3 && Math.abs(((o >> 2) % W) - from) < 110 ? all + one : all), 0)
    const body = Math.PI * 15 * 15 * 255
    expect(all(before, 150)).toBeGreaterThan(body * 1.2)
    expect((all(shown.data, 400) - body) / (all(before, 150) - body)).toBeCloseTo(1, 0)
    expect(all(shown.data, 150)).toBe(0)
  })

  it('a light that comes later is seen, though only its numbers are told', () => {
    const cells = cellsOf({ count: 3 })
    const three = withBodies([100, 300, 500].map((x) => ({ x, y: 200, half: 30 })))
    draw(cells, three)
    cells.state.set([99.7, 3, 1, 0, ...BLUE, 0], STATE)
    picture.touch(1, 2)
    picture.draw(frameOf(three))
    const at = look()
    expect([100, 300, 500].map((x) => at(x, 176)[2] > 100)).toEqual([false, true, false])
  })

  it('tells each way once, and lets go of the old ones when there are many', () => {
    const runs = (from: number, count: number): Run[] => row(from, from + count - 1).map((id) => ({ route: wayOf(id, [-2, 0, 0], [2, 0, 0]), kind: PULSE, head: 3, long: 1, thick: 3, seen: 1, each: 0.08, colour: BLUE }))
    draw(cellsOf(), { runs: runs(0, 3), links: runs(2, 2) })
    const last = () => TestWorker.all[0]!.orders.at(-1)!
    const ids = () => last().ways?.map(({ id }) => id)
    expect(ids()!.sort()).toEqual([0, 1, 2, 3])
    picture.draw(frameOf({ runs: runs(1, 4) }))
    expect(ids()).toEqual([4])
    for (let from = 5; from < 400; from += 50) picture.draw(frameOf({ runs: runs(from, 50) }))
    picture.draw(frameOf({ runs: runs(1, 1) }))
    expect(last().forgets).toBe(true)
    expect(ids()).toEqual([1])
    expect(isEmpty()).toBe(false)
    // Another network has other ways.
    draw(cellsOf(), { runs: runs(1, 1) })
    expect([last().forgets, ids()]).toEqual([true, [1]])
  })

  it('has fewer points than the screen while something moves, and all of them as soon as it stands', () => {
    vi.useFakeTimers()
    let wait = 0
    const loop = startLoop(stage, { frame: () => wait, slow: () => {} })
    vi.advanceTimersByTime(40)
    picture.setCells(cellsOf({ arms: [across] }))
    const large = () => picture.draw(frameOf({ width: 3000, height: 2000, dense: 2, eye: eyeAt(3000, 2000, 500) }))
    const sight = () => TestWorker.all[0]!.orders.at(-1)!.sight
    const points = () => sight().width * sight().height
    large()
    expect(points()).toBeLessThan(1_310_000)
    expect(points()).toBeGreaterThan(1_290_000)
    expect(sight().isRough).toBe(false)
    // The lines are as wide as before for what there is of it.
    expect([sight().dense / 2, sight().scale / (500 * AWAY)]).toEqual([expect.closeTo(sight().width / 3000, 3), expect.closeTo(sight().width / 3000, 3)])
    // A device that is behind has fewer again, and simpler ones.
    const first = points()
    picture.ease(1)
    large()
    expect(points()).toBeLessThan(first * 0.7)
    expect(sight().isRough).toBe(true)
    // While it only sways by itself it is sharper, and nothing has a corner.
    wait = 40
    vi.advanceTimersByTime(40)
    large()
    expect(points()).toBeGreaterThan(2_050_000)
    expect(points()).toBeLessThan(2_150_000)
    expect(sight().isRough).toBe(false)
    // One that is far behind has fewer of them, or it would go in steps.
    picture.ease(2)
    large()
    expect(points()).toBeLessThan(800_000)
    expect(sight().isRough).toBe(false)
    // The last of them was made while it moved, and nobody asks for another one.
    wait = Infinity
    loop.wake()
    vi.advanceTimersByTime(40)
    const times = puts
    vi.advanceTimersByTime(1000)
    expect(puts).toBe(times)
    large()
    expect(points()).toBe(6_000_000)
    expect(sight().isRough).toBe(false)
    loop.stop()
  })

  it('a picture that was made while it moved is made again with all of its points, when no other follows', () => {
    vi.useFakeTimers()
    TestWorker.isQuick = false
    begin()
    let wait = 0
    const loop = startLoop(stage, { frame: () => wait, slow: () => {} })
    vi.advanceTimersByTime(40)
    picture.ease(1)
    draw(cellsOf({ arms: [across] }), { width: 3000, height: 2000, dense: 2, eye: eyeAt(3000, 2000) })
    // It stands while the picture is still being made.
    wait = Infinity
    vi.advanceTimersByTime(1500)
    const [mine] = TestWorker.all
    mine!.work()
    vi.advanceTimersByTime(1000)
    expect(mine!.orders.map(({ sight }) => [sight.width < 1300, sight.isRough])).toEqual([[true, true], [false, false]])
    expect(mine!.orders[1]!.sight.width).toBe(3000)
    loop.stop()
  })

  it.each(['none can be started', 'none ever comes'])('is drawn in the page where %s', async (how) => {
    TestWorker.fails = how === 'none can be started'
    TestWorker.isQuick = false
    begin(2)
    const cells = cellsOf({ arms: [across] })
    picture.setCells(cells)
    picture.draw(frameOf())
    const mine = [...TestWorker.all]
    expect(mine).toHaveLength(TestWorker.fails ? 0 : 2)
    const said = vi.fn()
    for (const one of mine) one.onerror!({ preventDefault: said })
    await vi.waitFor(() => expect(puts).toBe(1))
    expect(look()(300, 200)[3]).toBeGreaterThan(235)
    expect(mine.every(({ ended }) => ended)).toBe(true)
    expect(said).toHaveBeenCalledTimes(mine.length)
    // And the next one too.
    picture.draw(frameOf())
    await vi.waitFor(() => expect(puts).toBe(2))
  })

  it('is for the eye only, and leaves nothing behind', () => {
    TestWorker.isQuick = false
    begin(2).setCells(cellsOf({ arms: [across] }))
    picture.draw(frameOf())
    const mine = TestWorker.all
    for (const one of mine) one.work()
    expect(stage.querySelectorAll('canvas')).toHaveLength(2)
    expect(stage.lastElementChild!.getAttribute('aria-hidden')).toBe('true')
    picture.draw(frameOf())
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
    expect(() => new FlatPicture(document.createElement('canvas'))).toThrow('no canvas')
  })
})
