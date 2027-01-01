/** What the graphics card is told. There is none here: something that keeps all it is given takes its place, and says what would be wrong. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { KINDS, PIECE, WAY } from '../../core/brain/known'
import { YOU } from '../../core/brain/lights'
import type { Brain } from '../../core/brain/places'
import { GlPicture } from './glPicture'
import { LINK, LIT, PULSE, STATE } from './picture'
import type { Cells, Frame, Route, Run } from './picture'
import { startScene } from './scene'
import type { Scene } from './scene'
import { ARM_F, ARM_V, BODY_F, CORD_F, RUN_F, SPARK_F, TABLES, TWIG_F, WAY_ROWS } from './shaders'
import { TestClock, TestPicture, brainWith, manyNotes } from './testing'

vi.setConfig({ testTimeout: 60_000 })

const NAMES = new Map([[ARM_F, 'arm'], [CORD_F, 'cord'], [TWIG_F, 'twig'], [BODY_F, 'body'], [RUN_F, 'run'], [SPARK_F, 'spark']])
const BLOCK = /layout\(std140\) uniform Frame \{([^}]*)\};/

interface FakeProgram {
  texts: string[]
  /** Its uniforms, and those in the block that all have in common. */
  uniforms: string[]
  common: string[]
  told: Record<string, number>
}
interface FakeTable {
  wide: number
  data: Float32Array
}
interface Drawn {
  name: string
  count: number
  times: number
  told: FakeProgram['told']
  /** Which cells, where it draws cells. */
  cells: number[]
  /** What the ways and lights are made of, a list for each. */
  parts: number[][]
  /** How what is new is put on what was there. */
  how: string
}

/** A card that draws nothing. */
class FakeCard {
  made = 0
  living = new Set<object>()
  wrong: string[] = []
  drawn: Drawn[] = []
  /** Numbers that went into tables. */
  sent = 0
  /** What all programs know of the frame. */
  frame = new Float32Array(0)
  lost = false
  broken = false
  name = 'A card'
  private program: FakeProgram | null = null
  readonly gl: WebGL2RenderingContext

  constructor() {
    const texts = new Map<object, string>()
    const numbers = new Map<string, number>()
    const numberOf = (key: string): number => numbers.get(key) ?? (numbers.set(key, numbers.size * 100 + 1), numbers.get(key)!)
    const nameOf = (number: number): string => [...numbers].find(([, one]) => one === number)?.[0] ?? '?'
    /** The table at each place, and the buffer of each kind. */
    const tables: (FakeTable | undefined)[] = []
    const buffers: Record<string, { data?: Int32Array | Float32Array }> = {}
    let unit = 0
    let listed: { data?: Int32Array | Float32Array; from: number } = { from: 0 }
    let laid: { data?: Int32Array | Float32Array; from: number; size: number } = { from: 0, size: 1 }
    let how = ''
    let adds = 'FUNC_ADD'
    let mask = true

    const draws = (count: number, times: number): void => {
      const { program } = this
      const name = NAMES.get(program!.texts[1]!)!
      for (const uniform of program!.uniforms) {
        if (uniform in TABLES ? !this.living.has(tables[TABLES[uniform as keyof typeof TABLES]] ?? {}) : !(uniform in program!.told)) this.wrong.push(`${name} does not have its ${uniform}`)
      }
      this.drawn.push({
        name,
        count,
        times,
        told: { ...program!.told },
        cells: name === 'body' || name === 'twig' ? [...(listed.data?.subarray(listed.from, listed.from + times) ?? [])] : [],
        parts: name === 'run' || name === 'spark' ? Array.from({ length: times }, (_, i) => [...laid.data!.subarray(laid.from + i * laid.size, laid.from + (i + 1) * laid.size)]) : [],
        how: mask ? `${adds} ${how}` : 'only how deep',
      })
    }
    const own: Record<string, (...args: never[]) => unknown> = {
      shaderSource: (shader: object, text: string) => void texts.set(shader, text),
      attachShader: (program: FakeProgram, shader: object) => void program.texts.push(texts.get(shader)!),
      linkProgram: (program: FakeProgram) => {
        for (const text of program.texts) {
          for (const [, name] of text.match(BLOCK)![1]!.matchAll(/(\w+)(?:\[\d+\])?[,;]/g)) program.common.push(name!)
          for (const [, names] of text.replace(BLOCK, '').matchAll(/uniform \w+ ([^;]+);/g)) program.uniforms.push(...names!.split(',').map((name) => name.trim()))
        }
        program.uniforms = [...new Set(program.uniforms)]
        program.common = [...new Set(program.common)]
      },
      getShaderInfoLog: () => (this.broken ? 'a word it does not know' : ''),
      getProgramParameter: (program: FakeProgram, what: number) => (what === numberOf('ACTIVE_UNIFORMS') ? program.uniforms.length + program.common.length : !this.broken),
      getActiveUniform: (program: FakeProgram, i: number) => ({ name: [...program.common, ...program.uniforms][i]! }),
      // What is in a block has no place of its own.
      getUniformLocation: (program: FakeProgram, name: string) => (program.uniforms.includes(name) ? { program, name } : null),
      getUniformBlockIndex: () => 0,
      useProgram: (program: FakeProgram) => void (this.program = program),
      getParameter: () => this.name,
      getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: () => void (this.lost = true) } : null),
      drawArraysInstanced: (_mode: number, _first: number, count: number, times: number) => draws(count, times),
      drawElementsInstanced: (_mode: number, count: number, _type: number, _offset: number, times: number) => draws(count, times),
      blendFunc: (from: number, to: number) => void (how = `${nameOf(from)} ${nameOf(to)}`),
      blendEquation: (what: number) => void (adds = nameOf(what)),
      colorMask: (red: boolean) => void (mask = red),

      activeTexture: (place: number) => void (unit = place - numberOf('TEXTURE0')),
      bindTexture: (_: number, table: FakeTable) => void (tables[unit] = table),
      texStorage2D: (_kind: number, _levels: number, _format: number, wide: number, high: number) => void Object.assign(tables[unit]!, { wide, data: new Float32Array(wide * high * 4) }),
      texSubImage2D: (_kind: number, _level: number, x: number, y: number, w: number, h: number, _format: number, _type: number, data: Float32Array, from: number) => {
        const { wide, data: all } = tables[unit]!
        if (x + w > wide || (y + h) * wide * 4 > all.length || from + w * h * 4 > data.length) this.wrong.push('writes beside its table')
        for (let row = 0; row < h; row++) all.set(data.subarray(from + row * w * 4, from + (row + 1) * w * 4), ((y + row) * wide + x) * 4)
        this.sent += w * h * 4
      },

      bindBuffer: (kind: number, buffer: object) => void (buffers[nameOf(kind)] = buffer),
      bufferData: (kind: number, data: Float32Array | number, _how: number, from = 0, length = 0) => void (typeof data === 'object' && (buffers[nameOf(kind)]!.data = length ? data.slice(from, from + length) : data)),
      bufferSubData: (_kind: number, _at: number, data: Float32Array) => void (this.frame = data.slice()),
      vertexAttribIPointer: (_at: number, _size: number, _type: number, _each: number, from: number) => void (listed = { data: buffers.ARRAY_BUFFER!.data!, from: from / 4 }),
      vertexAttribPointer: (at: number, _size: number, _type: number, _norm: boolean, each: number, from: number) => void (at === 0 && (laid = { data: buffers.ARRAY_BUFFER!.data!, from: from / 4, size: each / 4 })),
    }
    this.gl = new Proxy(own, {
      get: (_, key: string) => {
        if (own[key]) return own[key]
        if (/^[A-Z]/.test(key)) return numberOf(key)
        if (key.startsWith('create')) {
          return () => {
            const one = key === 'createProgram' ? { texts: [], uniforms: [], common: [], told: {} } : {}
            this.made++
            this.living.add(one)
            return one
          }
        }
        if (key.startsWith('delete')) return (one: object | null) => void (one && !this.living.delete(one) && this.wrong.push(`${key} twice`))
        if (/^uniform\d/.test(key)) {
          return (at: { program: FakeProgram; name: string } | undefined, value: unknown) => {
            if (!at) return void this.wrong.push(`${key} for a name the program does not have`)
            if (at.program !== this.program) this.wrong.push(`${at.name} for another program`)
            if (typeof value !== 'number' || Number.isNaN(value)) this.wrong.push(`${at.name} is no number`)
            if (!(at.name in TABLES)) at.program.told[at.name] = value as number
            else if (value !== TABLES[at.name as keyof typeof TABLES]) this.wrong.push(`${at.name} is in another place`)
          }
        }
        return () => {}
      },
    }) as unknown as WebGL2RenderingContext
    /** The table that lies there now. */
    this.table = (name) => tables[TABLES[name]]!.data
  }
  readonly table: (name: keyof typeof TABLES) => Float32Array

  get canvas(): HTMLCanvasElement {
    return { getContext: () => this.gl } as unknown as HTMLCanvasElement
  }
  /** What one program was asked to draw. */
  of(name: string): Drawn[] {
    return this.drawn.filter((one) => one.name === name)
  }
}

const { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout } = window
let clock: TestClock
let card: FakeCard
/** What the last frame of a scene was, after all this was done in it. */
function takenFrom(brain: Brain, does: (scene: Scene) => void = () => {}, milliseconds = 500): { frame: Frame; cells: Cells } {
  const root = document.createElement('div')
  const taken = new TestPicture()
  const scene = startScene(root, { now: clock.now, picture: () => taken })!
  scene.setBrain(brain)
  clock.pass(4000)
  does(scene)
  clock.pass(milliseconds)
  scene.stop()
  return { frame: taken.frames.at(-1)!, cells: taken.brains.at(-1)! }
}
/** All that there is to see at once: a light that runs, a chosen note, one that is held. */
const busy = (scene: Scene): void => {
  const { paths } = small
  scene.sources([{ path: paths[1]!, number: 1 }, { path: paths[2]!, number: 2 }, { path: paths[0]!, number: 3 }])
  scene.turnTo(paths[0]!)
  clock.pass(3000)
  scene.happen({ word: 'changed', note: paths[0]!, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
  const { x, y } = scene.where(paths[0]!)!
  scene.take(x, y)
  scene.pull(40, 30)
}
/** Its hub is linked to all others, near and far. */
const small = brainWith(
  Array.from({ length: 24 }, (_, i) => `${['Work', 'Home', 'Books'][i % 3]!}/Note ${i}.md`),
  Array.from({ length: 23 }, (_, i): [string, string] => ['Work/Note 0.md', `${['Work', 'Home', 'Books'][(i + 1) % 3]!}/Note ${i + 1}.md`]),
)
let full: ReturnType<typeof takenFrom>

beforeEach(() => {
  clock = new TestClock()
  card = new FakeCard()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1200, height: 800 } as DOMRect)
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  full ??= takenFrom(small, busy)
})
afterEach(() => {
  Object.assign(window, { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout })
  Object.assign(globalThis, { clearTimeout })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const start = (cells: Cells): GlPicture => {
  const picture = new GlPicture(card.canvas)
  picture.setCells(cells)
  return picture
}
const corners = (): number => card.drawn.reduce((sum, { count, times }) => sum + count * times, 0)
/** Another network, with the one before it still on its way out. */
const after = (cells: Cells, brain: Brain): Cells => ({ ...cells, brain, before: cells.brain })

describe('the picture of the card', () => {
  it('gives every program all it asks for, and nothing it does not know', () => {
    const { frame, cells } = full
    expect([frame.links.length > 0, frame.pulled > 0, frame.runs.some(({ kind }) => kind === LIT), frame.runs.some(({ kind }) => kind === PULSE), frame.under.length > 0, frame.sparks.length > 0]).toEqual(Array(6).fill(true))
    const picture = start(cells)
    picture.draw(frame)
    picture.draw({ ...frame, paint: { ...frame.paint, light: true }, still: true })
    expect(card.wrong).toEqual([])
    expect(new Set(card.drawn.map(({ name }) => name)).size).toBe(6)
  })

  it('tells all of them the same of the frame, and each number lies where they look for it', () => {
    const { frame, cells } = full
    start(cells).draw({ ...frame, still: true, dim: 0.35, grown: 0.75, shown: [0.5, 0], strong: true })
    // A matrix, and lists of four numbers. What is smaller is put together until there are four of them.
    let at = 0
    const got: Record<string, number[]> = {}
    for (const [, kind, names] of ARM_V.match(BLOCK)![1]!.matchAll(/(\w+) ([^;]+);/g)) {
      for (const name of names!.split(',').map((one) => one.trim())) {
        const size = { float: 1, vec2: 2, vec3: 3, vec4: 4, mat4: 16 }[kind!]! * Number(/\[(\d+)\]/.exec(name)?.[1] ?? 1)
        // In that language something with two numbers begins at an even place, and with three or more at each fourth.
        const step = size === 1 ? 1 : size === 2 ? 2 : 4
        expect(at % step, name).toBe(0)
        got[name.replace(/\[.*/, '')] = [...card.frame.subarray(at, at + size)]
        at += size
      }
    }
    expect(at).toBe(card.frame.length)
    const { eye, width, height, dense, time, sway, pulls, pulled, tones, shifts, paint } = frame
    const floats = (all: ArrayLike<number>): number[] => [...Float32Array.from(all)]
    expect(got).toMatchObject({
      ...{ view: floats(eye.matrix), eye: floats(eye.at), scale: floats([eye.scale]), focus: floats([eye.distance]) },
      ...{ size: [width, height], dense: [dense], time: floats([time]), sway: floats([sway]), still: [1], light: [0], dim: floats([0.35]), strong: [1], grown: [0.75] },
      ...{ accent: floats(paint.accent), pulled: [pulled] },
    })
    expect(pulled).toBeGreaterThan(0)
    expect(got.pulls!.slice(0, pulled * 12)).toEqual(floats(pulls.subarray(0, pulled * 12)))
    expect(got.shifts!.slice(0, shifts.length)).toEqual(floats(shifts))
    for (let i = 0; i < tones.length / 3; i++) expect(got.tones!.slice(i * 4, i * 4 + 3)).toEqual(floats(tones.subarray(i * 3, i * 3 + 3)))
  })

  it('lets what is behind fade slowly from far away, and from near at once, on every screen', () => {
    const fades = () => card.frame[25]!
    for (const size of [{ width: 1200, height: 800 }, { width: 400, height: 840 }]) {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, ...size } as DOMRect)
      const brain = manyNotes(300)
      const whole = takenFrom(brain)
      const picture = start(whole.cells)
      picture.draw(whole.frame)
      expect(fades()).toBeGreaterThan(2)
      const near = takenFrom(brain, (scene) => scene.turnTo(brain.paths[40]!), 4000)
      picture.draw(near.frame)
      expect(fades()).toBeLessThan(1.7)
    }
  })

  it('draws from what is behind to what is before, and what happened over everything else', () => {
    const { frame, cells } = full
    start(cells).draw(frame)
    const order = card.drawn.map(({ name }) => name).filter((name, i, all) => name !== all[i - 1])
    expect(order).toEqual(['body', 'spark', 'cord', 'arm', 'twig', 'run', 'body', 'run', 'spark'])
    // First only how deep the bodies are. Then they take away what lies there, so that nothing is seen through one that is faint.
    expect(card.of('body').map(({ how, told }) => [how, told.bare])).toEqual([['only how deep', 2], ['FUNC_ADD ZERO ONE_MINUS_SRC_ALPHA', 1], ['FUNC_ADD ONE ONE_MINUS_SRC_ALPHA', 0]])
    // Ways that lie on each other do not become brighter for it in the dark. On paper that would be white.
    const lit = () => card.of('run').find(({ parts }) => parts[0]![5] === LIT)!.how
    expect(lit()).toBe('MAX ONE ONE_MINUS_SRC_ALPHA')
    expect(card.drawn.at(-1)!.how).toBe('FUNC_ADD ONE ONE_MINUS_SRC_ALPHA')
    card.drawn = []
    start(cells).draw({ ...frame, paint: { ...frame.paint, light: true } })
    expect(lit()).toBe('FUNC_ADD ONE ONE_MINUS_SRC_ALPHA')
  })

  it('draws every cell that is seen, from the farthest to the nearest, and the small arms of each kind', () => {
    const { frame, cells } = takenFrom(manyNotes(700))
    start(cells).draw(frame)
    const { list, cells: count, twigs } = frame.seen
    const deep = (i: number): number => frame.spots[i * 4 + 2]!
    for (const { cells } of card.of('body')) {
      expect([...cells].sort((a, b) => a - b)).toEqual([...list.subarray(0, count)].sort((a, b) => a - b))
      const all = [...cells].map(deep)
      const [near, far] = [Math.min(...all), Math.max(...all)]
      // In layers: two that are nearly as far away may be either way round.
      all.forEach((one, i) => i > 0 && expect(all[i - 1]! - one).toBeGreaterThan((near - far) / 256))
    }
    const kinds = twigs.flatMap(([from, count], kind) => (count > 0 ? [{ kind, cells: [...list.subarray(from, from + count)] }] : []))
    expect(kinds.length).toBeGreaterThan(4)
    expect(card.of('twig').map(({ cells, told }) => ({ kind: told.row, cells }))).toEqual(kinds)
  })

  it('puts the network on the card as it is, though the tables there have rows', () => {
    const { frame, cells } = takenFrom(manyNotes(1500))
    start(cells).draw(frame)
    for (const name of ['now', 'own', 'state'] as const) expect(card.table(name).slice(0, cells[name].length)).toEqual(cells[name])
    // The arms were the last of the lines.
    const { arms } = cells.brain
    expect(card.table('line').slice(0, arms.count * PIECE * 4)).toEqual(arms.line)
    expect(card.wrong).toEqual([])
  })

  it('sends only the numbers of its neuron for a light, and where the cells are only when they are somewhere else', () => {
    const { frame, cells } = takenFrom(manyNotes(1500))
    const quiet = { ...frame, moves: false, runs: [], links: [] }
    const own = { ...cells, state: cells.state.slice(), now: cells.now.slice() }
    const picture = start(own)
    picture.draw(quiet)
    card.sent = 0
    picture.draw(quiet)
    expect(card.sent).toBe(0)
    own.state.set([1, 2, 1, 0.5, 0.1, 0.2, 0.3, 1], 1023 * STATE)
    own.state.set([2, 2, 1, 0.5, 0.4, 0.5, 0.6, 1], 1024 * STATE)
    picture.touch(1023, 1025)
    expect(card.sent).toBe(2 * STATE)
    picture.draw(quiet)
    expect(card.table('state').slice(0, own.state.length)).toEqual(own.state)
    // Many at once, from the middle of a row to the middle of another.
    own.state.fill(3, 100 * STATE, 1400 * STATE)
    picture.touch(100, 1400)
    picture.draw(quiet)
    expect(card.table('state').slice(0, own.state.length)).toEqual(own.state)
    own.now[7] = 5
    card.sent = 0
    picture.draw({ ...quiet, moves: true })
    expect(card.sent).toBe(own.now.length)
    expect(card.table('now').slice(0, own.now.length)).toEqual(own.now)
    expect(card.wrong).toEqual([])
  })

  it('draws less when it takes too long, but every neuron and every bundle', () => {
    const brain = manyNotes(3500)
    // From a little nearer some have fine arms, and others coarse ones.
    const { frame, cells } = takenFrom(brain, (scene) => scene.turnTo(brain.paths[40]!), 3000)
    const picture = start(cells)
    const at = (step: number) => {
      card.drawn = []
      picture.ease(step)
      picture.draw(frame)
      return { all: corners(), arms: card.of('arm')[0]!.times, cells: card.of('body')[0]!.times, cords: card.of('cord')[0]!.times, rows: card.of('twig').map(({ told }) => told.row!), kinds: card.of('twig').map(({ cells }) => cells.length) }
    }
    const [whole, less, least] = [at(0), at(1), at(2)]
    expect(whole.rows.some((row) => row < KINDS)).toBe(true)
    // Arms with fewer branches.
    expect(less.rows.every((row) => row >= KINDS)).toBe(true)
    expect(less.kinds).toEqual(whole.kinds)
    expect(less.all).toBeLessThan(whole.all * 0.8)
    expect(whole.arms).toBeGreaterThan(1500)
    expect(least.arms).toBe(1500)
    for (const { cells, cords } of [less, least]) expect([cells, cords]).toEqual([whole.cells, whole.cords])
    expect(at(0)).toEqual(whole)
  })

  it('draws the lines of both while one network turns into another, each as much as it is there', () => {
    const { frame, cells } = full
    const picture = start(cells)
    const next = manyNotes(80)
    picture.setCells(after(cells, next))
    const shows = (shown: Frame['shown']) => {
      card.drawn = []
      picture.draw({ ...frame, shown })
      return card.of('arm').map(({ times, told }) => [times, told.first, told.shown])
    }
    const both = [[next.arms.count, 0, 0.25], [cells.brain.arms.count, next.regions.length, 0.75]]
    expect(shows([0.25, 0.75])).toEqual(both)
    expect(shows([1, 0])).toEqual([[next.arms.count, 0, 1]])
    // Another picture that goes on in the middle of it has both, too.
    card = new FakeCard()
    const other = start(after(cells, next))
    other.draw({ ...frame, shown: [0.25, 0.75] })
    expect(card.of('arm').map(({ times, told }) => [times, told.first, told.shown])).toEqual(both)
    expect(card.wrong).toEqual([])
  })

  it('keeps nothing of the network before once the new one is in its place', () => {
    const { frame, cells } = full
    const picture = start(cells)
    const once = card.living.size
    let last = cells
    for (let i = 0; i < 10; i++) {
      picture.setCells((last = after(last, manyNotes(80 + i))))
      picture.settled()
      picture.setCells((last = { ...last, before: null }))
      expect(card.living.size).toBe(once)
    }
    // Another one on the way: both are there for a while, and never three.
    picture.setCells((last = after(last, manyNotes(70))))
    const two = card.living.size
    expect(two).toBeGreaterThan(once)
    picture.setCells((last = after(last, manyNotes(71))))
    expect(card.living.size).toBe(two)
    picture.draw({ ...frame, shown: [0.5, 0.5] })
    expect(card.wrong).toEqual([])
  })

  it('makes the arms of a network only once, though it is told of it again', () => {
    const { cells } = full
    const picture = start(cells)
    const next = after(cells, manyNotes(80))
    card.sent = 0
    picture.setCells(next)
    const { arms, cords } = next.brain
    const own = [next.now, next.own, next.state].reduce((sum, { length }) => sum + length, 0)
    expect(card.sent).toBe(own + arms.line.length + cords.line.length)
    card.sent = 0
    picture.setCells({ ...next, before: null })
    expect(card.sent).toBe(own)
  })

  describe('ways', () => {
    const { regions } = small
    const route = (id: number): Route => ({ id, f: 0, g: regions.length - 1, long: 1 + id, line: new Float32Array(WAY * 4).fill(id), bodies: [] })
    const run = (id: number, kind: Run['kind'] = PULSE): Run => ({ route: route(id), kind, head: 0.5, long: 0.2, thick: 1.5, seen: 1, each: 0.02, colour: [1, 0, 0] })
    /** The row of each way that was drawn, and which way lies there. */
    const lies = () => card.of('run').flatMap(({ parts }) => parts.map(([row, , , long]) => [long! - 1, card.table('ways')[row! * WAY * 4]]))
    const empty = (more: Partial<Frame>): Frame => ({ ...full.frame, moves: false, links: [], runs: [], ...more })

    it('stay on the card for as long as they are drawn, also when others come', () => {
      const picture = start(full.cells)
      picture.draw(empty({ runs: [run(1, LIT), run(2)], links: [run(3, LINK)] }))
      expect(lies()).toEqual([[3, 3], [1, 1], [2, 2]])
      card.sent = 0
      picture.draw(empty({ runs: [run(1, LIT), run(2), run(2)] }))
      expect(card.sent).toBe(0)
      card.drawn = []
      picture.draw(empty({ runs: [run(4), run(2)] }))
      expect(card.sent).toBe(WAY * 4)
      expect(lies()).toEqual([[4, 4], [2, 2]])
    })

    it('never take the place of one that is drawn just now, however many there are', () => {
      const picture = start(full.cells)
      for (let first = 0; first < 5; first++) {
        card.drawn = []
        // Some are there all the time, and the others are always new.
        const all = Array.from({ length: WAY_ROWS - 100 }, (_, i) => run(i < 100 ? i : first * 1000 + i))
        picture.draw(empty({ runs: all }))
        const got = lies()
        expect(got).toHaveLength(all.length)
        for (const [id, there] of got) expect(there).toBe(id)
      }
      // There is room for so many. The others are left out.
      card.drawn = []
      picture.draw(empty({ runs: Array.from({ length: WAY_ROWS + 50 }, (_, i) => run(5000 + i)) }))
      expect(lies()).toHaveLength(WAY_ROWS)
      for (const [id, there] of lies()) expect(there).toBe(id)
    })

    it('of the network before are forgotten: the same number is another way now', () => {
      const picture = start(full.cells)
      picture.draw(empty({ runs: [run(1)] }))
      picture.setCells(full.cells)
      card.sent = 0
      picture.draw(empty({ runs: [run(1)] }))
      expect(card.sent).toBeGreaterThanOrEqual(WAY * 4)
    })
  })

  it('gives all of it back at the end, and the card too', () => {
    const { frame, cells } = full
    const picture = start(cells)
    picture.setCells(after(cells, manyNotes(90)))
    picture.draw({ ...frame, shown: [0.5, 0.5] })
    expect(card.living.size).toBeGreaterThan(20)
    picture.stop()
    expect(card.living.size).toBe(0)
    expect(card.wrong).toEqual([])
    expect(card.lost).toBe(true)
  })

  it('says when the processor does the work of a card', () => {
    const picture = new GlPicture(card.canvas)
    expect(picture.madeUp).toBe(false)
    card.name = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'
    expect(picture.madeUp).toBe(true)
  })

  it('does not start where there is no card', () => {
    expect(() => new GlPicture({ getContext: () => null } as unknown as HTMLCanvasElement)).toThrow('no WebGL2')
  })

  it('gives the card back when it does not take a program', () => {
    card.broken = true
    expect(() => new GlPicture(card.canvas)).toThrow('a word it does not know')
    expect(card.lost).toBe(true)
  })
})
