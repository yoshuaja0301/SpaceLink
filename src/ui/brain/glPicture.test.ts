/** What the graphics card is told. There is none here: a list takes its place, and says what would be wrong. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { YOU } from '../../core/brain/lights'
import type { Look } from '../../core/brain/colours'
import { WAY } from '../../core/brain/known'
import { GlPicture, nervesOf, ownOf, toneAt } from './glPicture'
import { Lit } from './lit'
import { Strokes } from './picture'
import type { Frame } from './picture'
import { TONES } from './shaders'
import { manyNotes, testShape } from './testing'
import { Camera } from './view'

interface FakeProgram {
  texts: string[]
  uniforms: string[]
  set: Set<string>
  /** What it was told last, by name. */
  told: Record<string, unknown>
}

/** A card that draws nothing and counts everything. */
class FakeCard {
  made = 0
  living = new Set<object>()
  wrong: string[] = []
  /** `times` is how often the same corners are drawn, in other places. */
  drawn: { mode: number; count: number; times: number; program: FakeProgram; told: FakeProgram['told'] }[] = []
  lost = false
  broken = false
  name = 'A card'
  private program: FakeProgram | null = null
  readonly gl: WebGL2RenderingContext

  constructor() {
    const texts = new Map<object, string>()
    const numbers = new Map<string, number>()
    const own: Record<string, (...args: never[]) => unknown> = {
      shaderSource: (shader: object, text: string) => void texts.set(shader, text),
      attachShader: (program: FakeProgram, shader: object) => void program.texts.push(texts.get(shader)!),
      linkProgram: (program: FakeProgram) => {
        for (const text of program.texts) {
          for (const [, names] of text.matchAll(/uniform (?:highp )?\w+ ([^;]+);/g)) for (const name of names!.split(',')) program.uniforms.push(name.trim().replace(/\[.*/, '[0]'))
        }
        program.uniforms = [...new Set(program.uniforms)]
      },
      getShaderParameter: () => !this.broken,
      getShaderInfoLog: () => 'a word it does not know',
      getProgramParameter: (program: FakeProgram, what: number) => (what === numbers.get('ACTIVE_UNIFORMS') ? program.uniforms.length : true),
      getActiveUniform: (program: FakeProgram, i: number) => ({ name: program.uniforms[i]! }),
      getUniformLocation: (program: FakeProgram, name: string) => ({ program, name }),
      useProgram: (program: FakeProgram) => void (this.program = program),
      getParameter: (what: number) => (what === numbers.get('ALIASED_POINT_SIZE_RANGE') ? new Float32Array([1, 512]) : this.name),
      getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: () => void (this.lost = true) } : null),
      drawArrays: (mode: number, _first: number, count: number) => draws(mode, count, 1),
      drawElements: (mode: number, count: number) => draws(mode, count, 1),
      drawArraysInstanced: (mode: number, _first: number, count: number, times: number) => draws(mode, count, times),
      drawElementsInstanced: (mode: number, count: number, _type: number, _offset: number, times: number) => draws(mode, count, times),
    }
    const draws = (mode: number, count: number, times: number) => void this.drawn.push({ mode, count, times, program: this.program!, told: { ...this.program!.told } })
    this.gl = new Proxy(own, {
      get: (_, key: string) => {
        if (own[key]) return own[key]
        if (/^[A-Z]/.test(key)) {
          if (!numbers.has(key)) numbers.set(key, numbers.size + 1)
          return numbers.get(key)
        }
        if (key.startsWith('create')) {
          return () => {
            const one = key === 'createProgram' ? { texts: [], uniforms: [], set: new Set(), told: {} } : {}
            this.made++
            this.living.add(one)
            return one
          }
        }
        if (key.startsWith('delete')) return (one: object | null) => void (one && !this.living.delete(one) && this.wrong.push(`${key} twice`))
        if (key.startsWith('uniform')) {
          return (at: { program: FakeProgram; name: string } | undefined, ...values: unknown[]) => {
            if (!at) return void this.wrong.push(`${key} for a name the program does not have`)
            if (at.program !== this.program) this.wrong.push(`${at.name} for another program`)
            for (const value of values.flatMap((one) => (typeof one === 'object' ? [...(one as Float32Array)] : one))) if (Number.isNaN(value) || value === undefined) this.wrong.push(`${at.name} is no number`)
            at.program.set.add(at.name)
            at.program.told[at.name] = values[0]
          }
        }
        return () => {}
      },
    }) as unknown as WebGL2RenderingContext
  }

  get canvas(): HTMLCanvasElement {
    return { getContext: () => this.gl } as unknown as HTMLCanvasElement
  }
}

const frameOf = (lit: Lit, look: Look = 'dark', more: Partial<Frame> = {}, zoom = 1): Frame => {
  const camera = new Camera()
  camera.fit(1440, 900)
  camera.zoom = zoom
  const frame: Frame = {
    width: 1440,
    height: 900,
    dense: 1,
    eye: camera.look(900),
    paint: { light: look === 'light', base: [0.5, 0.5, 0.5], rim: [0.7, 0.7, 1], accent: [0.6, 0.5, 1], regions: lit.brain!.regions.map(() => [0.3, 0.5, 0.7]) },
    time: lit.time,
    still: false,
    breath: 0,
    grow: 1,
    folded: 1,
    little: [0, 0, 0],
    glide: lit.glide,
    dim: 1,
    grown: 1,
    strong: false,
    strokes: new Strokes(),
    ...more,
  }
  lit.fill(frame, frame.paint.accent, frame.paint.regions)
  return frame
}

let card: FakeCard
let lit: Lit
beforeEach(() => {
  card = new FakeCard()
  lit = new Lit()
  lit.setBrain(manyNotes(80))
  lit.advance(4)
})

/** Draws once, and is back when what is only for near was fetched. */
const readyFor = async (picture: GlPicture) => {
  const before = card.made
  picture.draw(frameOf(lit))
  await vi.waitFor(() => expect(card.made).toBeGreaterThan(before + 10))
  card.drawn = []
}
const all = () => card.drawn.reduce((sum, { count, times }) => sum + count * times, 0)

describe('the picture of the card', () => {
  it('gives every program all it asks for, and nothing it does not know', () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setSkin(new Uint8Array(testShape().count * 4))
    picture.setNeurons(lit.neurons!)
    lit.happen({ word: 'changed', note: lit.brain!.paths[0]!, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
    lit.advance(0.5)
    picture.draw(frameOf(lit))
    expect(card.wrong).toEqual([])
    const programs = new Set(card.drawn.map(({ program }) => program))
    expect(programs.size).toBe(6)
    for (const program of programs) expect([...program.set].sort()).toEqual([...program.uniforms].sort())
  })

  it('and so it is from near, where the skin has no corners and the neurons have arms', async () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setSkin(new Uint8Array(testShape().count * 4))
    picture.setNeurons(lit.neurons!)
    await readyFor(picture)
    lit.happen({ word: 'changed', note: lit.brain!.paths[0]!, at: 0, who: { key: YOU, kind: 'person', name: 'You' } })
    lit.advance(0.5)
    picture.draw(frameOf(lit, 'dark', {}, 5))
    picture.draw(frameOf(lit, 'light', {}, 5))
    expect(card.wrong).toEqual([])
    const programs = new Set(card.drawn.map(({ program }) => program))
    // Skin and fibres and neurons as they are from near, the arms, and as before: the far side of the skin, nerves, sparks and bands.
    expect(programs.size).toBe(8)
    for (const program of programs) expect([...program.set].sort()).toEqual([...program.uniforms].sort())
    // Each piece of a fibre is a curve of its own, of four lines.
    expect(card.drawn.filter(({ count, times }) => count === 5 && times === lit.brain!.fibres.data.length / 4 - 1)).toHaveLength(2)
  })

  it('from far not a corner more is drawn, though all is there for it', async () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setNeurons(lit.neurons!)
    // So small that no neuron has arms.
    const far = frameOf(lit, 'dark', { dense: 3 })
    picture.draw(far)
    const before = card.drawn.map(({ mode, count, times }) => [mode, count, times])
    await readyFor(picture)
    picture.draw(far)
    expect(card.drawn.map(({ mode, count, times }) => [mode, count, times])).toEqual(before)
  })

  it('the outline of the whole brain has no corners either, unless it is small or the card is slow', async () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setNeurons(lit.neurons!)
    await readyFor(picture)
    /** Whether each triangle that one sees is drawn as four. */
    const isRound = (dense = 1): boolean => {
      card.drawn = []
      picture.draw(frameOf(lit, 'dark', { dense }))
      return card.drawn.some(({ count, times }) => count === 4 * 3 && times > 1000)
    }
    expect(isRound()).toBe(true)
    expect(isRound(3)).toBe(false)
    picture.ease(1)
    expect(isRound()).toBe(false)
  })

  it('the other side of the skin is seen through this one from far, and not with its corners from near', async () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setNeurons(lit.neurons!)
    await readyFor(picture)
    const strong = (zoom: number) => {
      card.drawn = []
      picture.draw(frameOf(lit, 'dark', {}, zoom))
      const skins = card.drawn.filter(({ told }) => told.strength !== undefined)
      return [1, 0].map((far) => skins.find(({ told }) => told.far === far)!.told.strength)
    }
    expect(strong(1)).toEqual([1, 1])
    expect(strong(6)).toEqual([0, 1])
  })

  it('does not fetch what is only for near while the brain grows, and says when it is there', async () => {
    const more = vi.fn()
    const picture = new GlPicture(card.canvas, testShape(), more)
    picture.setNeurons(lit.neurons!)
    const before = card.made
    picture.draw({ ...frameOf(lit), grown: 0.5 })
    await import('./near')
    await Promise.resolve()
    expect(card.made).toBe(before)
    picture.draw(frameOf(lit))
    await vi.waitFor(() => expect(more).toHaveBeenCalledTimes(1))
    expect(card.made).toBeGreaterThan(before)
  })

  it('is still there when the card does not take what is only for near', async () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setNeurons(lit.neurons!)
    card.broken = true
    const before = card.made
    picture.draw(frameOf(lit))
    await vi.waitFor(() => expect(card.made).toBeGreaterThan(before))
    await Promise.resolve()
    card.drawn = []
    picture.draw(frameOf(lit, 'dark', {}, 5))
    expect(card.lost).toBe(false)
    expect(card.wrong).toEqual([])
    expect(card.drawn.some(({ count }) => count === 80)).toBe(true)
    picture.stop()
    expect(card.living.size).toBe(0)
  })

  it('draws every neuron, and less than that of the rest when it takes too long', () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setNeurons(lit.neurons!)
    picture.draw(frameOf(lit))
    const before = all()
    expect(card.drawn.some(({ count }) => count === 80)).toBe(true)
    card.drawn = []
    picture.ease(2)
    picture.draw(frameOf(lit))
    expect(card.drawn.some(({ count }) => count === 80)).toBe(true)
    expect(all()).toBeLessThan(before * 0.8)
  })

  it('has no corners from near on a slow card either: that costs hardly anything there', async () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setNeurons(lit.neurons!)
    await readyFor(picture)
    const { data, ends, points } = lit.brain!.fibres
    const near = frameOf(lit, 'dark', {}, 5)
    for (const [step, pieces] of [[1, data.length / 4 - 1], [2, (ends.length / 2) * points - 1]] as const) {
      card.drawn = []
      picture.ease(step)
      picture.draw(near)
      // Each piece of a fibre as four lines, and of the skin only what is in the picture, each triangle cut into many.
      expect(card.drawn.filter(({ count, times }) => count === 5 && times === pieces)).toHaveLength(1)
      expect(card.drawn.some(({ count }) => count === testShape().levels.at(-1)!.length)).toBe(false)
    }
  })

  it('keeps nothing of the brain before once the new one is in its place', () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setNeurons(lit.neurons!)
    const once = card.living.size
    for (let i = 0; i < 10; i++) {
      picture.setNeurons(lit.setBrain(manyNotes(80 + i)))
      lit.advance(5)
      picture.settled()
    }
    expect(card.living.size).toBe(once)
    // Another one on the way: both are there for a moment, and never three.
    picture.setNeurons(lit.setBrain(manyNotes(70)))
    const two = card.living.size
    picture.setNeurons(lit.setBrain(manyNotes(71)))
    expect(card.living.size).toBe(two)
  })

  it('gives all of it back at the end, and the card too', async () => {
    const picture = new GlPicture(card.canvas, testShape())
    picture.setNeurons(lit.neurons!)
    picture.setNeurons(lit.setBrain(manyNotes(90)))
    await readyFor(picture)
    expect(card.living.size).toBeGreaterThan(20)
    picture.stop()
    expect(card.living.size).toBe(0)
    expect(card.wrong).toEqual([])
    expect(card.lost).toBe(true)
  })

  it('says when the processor does the work of a card', () => {
    const picture = new GlPicture(card.canvas, testShape())
    expect(picture.madeUp).toBe(false)
    card.name = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'
    expect(picture.madeUp).toBe(true)
  })

  it('does not start where there is no card', () => {
    expect(() => new GlPicture({ getContext: () => null } as unknown as HTMLCanvasElement, testShape())).toThrow('no WebGL2')
  })

  it('gives the card back when it does not take a program', () => {
    card.broken = true
    expect(() => new GlPicture(card.canvas, testShape())).toThrow('a word it does not know')
    expect(card.lost).toBe(true)
  })
})

describe('the lists for the card', () => {
  it('there is a colour for every region and for none', () => {
    const tones = Array.from({ length: 256 }, (_, region) => toneAt(region))
    expect(Math.max(...tones)).toBeLessThan(TONES)
    expect(toneAt(255)).not.toBe(toneAt(0))
  })

  it('each point of a fibre knows the regions of both ends', () => {
    const { fibres, region } = lit.brain!
    const own = ownOf(fibres, (end) => toneAt(region[end]!))
    expect(own.length / 4).toBe(fibres.data.length / 4)
    const [a, b] = fibres.ends
    expect([own[0], own[1]]).toEqual([toneAt(region[a!]!), toneAt(region[b!]!)])
  })

  it('a bundle becomes a band that runs from its one end to the other', () => {
    const { bundles, many } = lit.brain!
    const { corners, count } = nervesOf(bundles, many)
    expect(count).toBeGreaterThan(0)
    expect(corners.byteLength).toBe(count * 40)
    const long = new Float32Array(corners.buffer ?? corners)
    for (let j = 0; j < 3; j++) {
      expect(long[j]).toBeCloseTo(bundles.ways[j]!, 5)
      const lines = bundles.ends.length / 2
      expect(long[(count - 1) * 10 + j]).toBeCloseTo(bundles.ways[(lines * WAY - 1) * 3 + j]!, 5)
    }
    expect([...long.subarray(0, 8)].some(Number.isNaN)).toBe(false)
  })
})
