/** What is drawn from near: the skin without its corners, and neurons with arms and links. */
import { beforeEach, describe, expect, it } from 'vitest'

import { ROUND, WAY } from '../../core/brain/known'
import { CURVE } from './glPicture'
import { Lit } from './lit'
import { armsOf } from './arms'
import { CURVE_V, cutOf, Fine, linesOf, Near } from './near'
import type { Card } from './near'
import type { Frame } from './picture'
import { brainWith, manyNotes, testShape } from './testing'
import { Camera, project, rounded, rounder } from './view'

describe('a triangle that is cut', () => {
  it('has as many small ones as it should, all turned the same way, and together they are as large as it was', () => {
    for (const n of [2, 3, 6]) {
      const { parts, corners } = cutOf(n)
      expect(corners.length).toBe(n * n * 3)
      let whole = 0
      for (let k = 0; k < corners.length; k += 3) {
        const [a, b, c] = [...corners.slice(k, k + 3)].map((i) => [parts[i * 2]!, parts[i * 2 + 1]!] as const)
        const size = (b![0] - a![0]) * (c![1] - a![1]) - (b![1] - a![1]) * (c![0] - a![0])
        expect(size).toBeCloseTo(1 / n / n, 5)
        whole += size
      }
      expect(whole).toBeCloseTo(1, 5)
    }
  })
})

it('of the fine skin all that one sees is drawn, and hardly more', () => {
  const shape = testShape()
  const faces = shape.levels.at(-1)!
  const { round, part } = shape
  const sent: number[] = []
  const gl = new Proxy(quiet(), {
    get: (of, key, me) => (key === 'bufferData' ? (...told: unknown[]) => void sent.push(told[4] as number) : (Reflect.get(of, key, me) as unknown)),
  })
  const fine = new Fine({ gl, program: () => ({ program: {}, at: {} }), array: () => ({}), buffer: () => ({}) } as unknown as Card, shape, faces)
  const camera = new Camera()
  const to = [0, 0, 0]
  const at = [0, 0, 0]
  const most: Record<number, number> = {}
  for (const zoom of [1, 2.2, 7]) {
    for (let k = 0; k < 24; k++) {
      camera.fit(836, 844)
      Object.assign(camera, { yaw: k * 0.7, pitch: Math.sin(k) * 1.1, zoom, x: zoom > 1 ? 0.3 * Math.cos(k) : 0, y: zoom > 1 ? 0.3 * Math.sin(k * 2) : 0 })
      const eye = camera.look(844)
      // In some of them the folds are still coming, and in some the little brain is not where it was made.
      const folded = k % 5 === 4 ? 0.4 : 1
      const [grow, little] = [1 + (k % 3) * 0.05, (k % 2) * 0.05]
      const many = fine.gather({ eye, grow, folded, little: [0, little, 0], width: 836, height: 844 } as unknown as Frame)
      expect(sent.pop()).toBe(many * 3)
      if (folded === 1) most[zoom] = Math.max(most[zoom] ?? 0, many / (faces.length / 3))
      // In the order they had, so one goes along beside them.
      for (let f = 0, next = 0; f < faces.length; f += 3) {
        if (next < many * 3 && faces[f] === fine.seen[next] && faces[f + 1] === fine.seen[next + 1] && faces[f + 2] === fine.seen[next + 2]) {
          next += 3
          continue
        }
        for (let c = 0; c < 3; c++) {
          const o = faces[f + c]! * ROUND
          for (let j = 0; j < 3; j++) at[j] = (round[o + j]! - round[o + 4 + j]! * round[o + 3]! + (j === 1 && part[faces[f]!] === 2 ? little : 0)) * grow
          project(eye.matrix, at[0]!, at[1]!, at[2]!, to)
          const front = at.reduce((sum, one, j) => sum + (eye.at[j]! - one) * round[o + 8 + j]!, 0)
          if (front > 0 && Math.abs(to[0]! - 0.5) < 0.5 && Math.abs(to[1]! - 0.5) < 0.5) throw new Error(`${zoom} times as near, side ${k}: triangle ${f / 3} is seen and not drawn`)
        }
      }
    }
  }
  expect(most[1]).toBeLessThan(0.7)
  expect(most[2.2]).toBeLessThan(0.5)
  expect(most[7]).toBeLessThan(0.2)
})

it('a fibre goes the same round way as a band that is laid over it', () => {
  const way = Float32Array.from({ length: 6 * 3 }, (_, i) => Math.sin(i * 1.7) * 0.4)
  const there = new Float32Array(rounded(6, CURVE) * 3)
  rounder(way, 0, 6, CURVE, there)
  // What the card works out for a place holds for each of its three numbers.
  const [, card] = CURVE_V.match(/line\((at \+ .*)\);/)!
  const curve = new Function('at', 'next', 'a', 'd', 't', `return ${card}`) as (...of: number[]) => number
  for (let i = 0; i < 5; i++) {
    for (let k = 0; k <= CURVE; k++) {
      for (let j = 0; j < 3; j++) {
        const at = (n: number): number => way[Math.max(0, Math.min(5, n)) * 3 + j]!
        expect(curve(at(i), at(i + 1), at(i - 1), at(i + 2), k / CURVE)).toBeCloseTo(there[(i * CURVE + k) * 3 + j]!, 5)
      }
    }
  }
})

describe('the arms of a neuron', () => {
  it('part twice, become thinner, and are none like the other', () => {
    const [one, other] = [armsOf(1), armsOf(2)]
    expect(one).not.toEqual(other)
    expect(armsOf(1)).toEqual(one)
    const points = Array.from({ length: one.length / 8 }, (_, i) => one.slice(i * 8, i * 8 + 8))
    expect(points.flat().every(Number.isFinite)).toBe(true)
    // Each piece begins and ends with nothing: seven arms, of which each has two branches, and each of these two twigs.
    const ends = points.filter(([, , , thick]) => thick === 0).length
    expect(ends).toBe(7 * (2 + 2 * 2 + 4 * 2))
    // They begin in the body and reach several times as far as it.
    const far = points.map(([x, y]) => Math.hypot(x!, y!))
    expect(Math.min(...far)).toBeLessThan(0.6)
    expect(Math.max(...far)).toBeGreaterThan(4)
    expect(Math.max(...far)).toBeLessThan(9)
    const thick = (from: number, to: number) => Math.max(...points.filter((_, i) => far[i]! >= from && far[i]! < to).map((point) => point[3]!))
    expect(thick(0, 1)).toBeGreaterThan(thick(2.5, 3.5) * 1.8)
    expect(thick(2.5, 3.5)).toBeGreaterThan(thick(4.5, 9))
  })
})

it('each note knows the lines that begin or end in it', () => {
  const { first, lines } = linesOf(Uint32Array.from([0, 2, 2, 1, 3, 2]), 5)
  const of = (note: number) => [...lines.subarray(first[note], first[note + 1])]
  expect([0, 1, 2, 3, 4].map(of)).toEqual([[0], [3], [1, 2, 5], [4], []])
})

/** A card that takes everything and does nothing. */
const quiet = () => new Proxy({}, { get: (_, key) => (typeof key === 'string' && /^[A-Z]/.test(key) ? 0 : () => ({})) }) as WebGL2RenderingContext

describe('the neurons that are near', () => {
  let lit: Lit
  let near: Near
  let put: { wide: number; high: number; data: Float32Array }[]
  let drawn: number[]
  const camera = new Camera()
  const frame = (zoom: number, note = 0): Frame => {
    const { at, up } = lit.brain!
    camera.fit(836, 844)
    camera.face(at.subarray(note * 4, note * 4 + 3), up.subarray(note * 4, note * 4 + 3), zoom, true)
    return { width: 836, height: 844, dense: 1, grow: 1, glide: 1, eye: camera.look(844), strokes: null, grown: 1 } as unknown as Frame
  }
  const start = (brain = manyNotes(300)) => {
    lit = new Lit()
    lit.setBrain(brain)
    lit.advance(5)
    put = []
    drawn = []
    const gl = new Proxy(quiet(), {
      get: (of, key, me) =>
        key === 'texSubImage2D'
          ? (...told: unknown[]) => void put.push({ wide: told[4] as number, high: told[5] as number, data: (told[8] as Float32Array).slice() })
          : key === 'drawArraysInstanced'
            ? (_mode: number, _first: number, _count: number, times: number) => void drawn.push(times)
            : (Reflect.get(of, key, me) as unknown),
    })
    near = new Near({ gl, program: () => ({ program: {}, at: {} }), selves: () => {}, table: () => ({}) } as unknown as Card)
  }
  beforeEach(() => start())
  /** The notes that were put into the table in the last frame, by where they are. */
  const had = (): number[] => {
    const table = put.filter(({ wide }) => wide === 6).at(-1)!
    return Array.from({ length: table.high }, (_, k) => {
      const at = lit.neurons!.at
      for (let i = 0; i < at.length; i += 4) if ([0, 1, 2, 3].every((j) => at[i + j] === table.data[k * 24 + j])) return i / 4
      return -1
    })
  }

  it('are none from far, and from near the one that is looked at', () => {
    near.gather(lit.neurons!, { ...frame(1), dense: 3 })
    expect(near.count).toBe(0)
    near.draw(frame(1), false)
    expect(drawn).toEqual([])
    for (const note of [0, 7, 100, 299]) {
      near.gather(lit.neurons!, frame(5, note))
      expect(had()).toContain(note)
      expect(near.count).toBeLessThan(150)
    }
  })

  it('bring their links along, and tell the card again only when they are other ones', () => {
    const paths = ['Work/Hub.md', ...Array.from({ length: 20 }, (_, i) => `Work/${i}.md`)]
    start(brainWith(paths, paths.slice(1).map((path) => ['Work/Hub.md', path])))
    const there = frame(4)
    near.gather(lit.neurons!, there)
    const ways = put.filter(({ wide }) => wide === WAY)
    expect(ways).toHaveLength(1)
    // Of twenty links nine: more would be a brush and not a neuron.
    const links = put.filter(({ wide }) => wide === 1).at(-1)!
    const hub = had().indexOf(0)
    const own = Array.from({ length: links.high }, (_, k) => links.data[k * 4]!).filter((one) => one === hub).length
    expect(own).toBeGreaterThan(5)
    expect(own).toBeLessThan(11)
    near.gather(lit.neurons!, there)
    expect(put.filter(({ wide }) => wide === WAY)).toHaveLength(1)
    expect(put.filter(({ wide }) => wide === 6)).toHaveLength(2)
    near.draw(there, false)
    expect(drawn).toEqual([links.high, near.count])
  })

  it('are never more than there is room for: then all of them get their arms later', () => {
    start(manyNotes(3000))
    const close = { ...frame(3), dense: 0.05 }
    for (let k = 0; k < 200; k++) near.gather(lit.neurons!, close)
    expect(near.count).toBeLessThanOrEqual(384)
    expect(near.least).toBeGreaterThan(14)
    // None is left out beside another of its size.
    const { at } = lit.neurons!
    const sizes = had().map((i) => at[i * 4 + 3]!)
    expect(sizes.length).toBe(near.count)
    near.gather(lit.neurons!, frame(7))
    for (let k = 0; k < 400; k++) near.gather(lit.neurons!, frame(7))
    expect(near.least).toBe(14)
    // A slow device draws fewer.
    near.gather(lit.neurons!, frame(3), true)
    expect(near.count).toBeLessThan(100)
  }, 20_000)

  it('and when nothing moves the first picture is already right: there may be no other', () => {
    start(manyNotes(3000))
    const close = { ...frame(3), dense: 0.05, still: true }
    near.gather(lit.neurons!, close)
    expect(near.count).toBeGreaterThan(380)
    expect(near.count).toBeLessThanOrEqual(384)
    // All that are larger than one size, and none that is smaller.
    const { at, up, count } = lit.neurons!
    const { eye, dense } = close
    const larger = Array.from({ length: count }, (_, i) => i).filter((i) => {
      const to = [0, 0, 0]
      const [x, y, z] = at.subarray(i * 4, i * 4 + 3)
      project(eye.matrix, x!, y!, z!, to)
      const front = [x!, y!, z!].reduce((sum, one, j) => sum + up[i * 4 + j]! * (eye.at[j]! - one), 0)
      return front > 0 && to[0]! > 0 && to[0]! < 1 && to[1]! > 0 && to[1]! < 1 && (at[i * 4 + 3]! * eye.scale) / to[2]! / dense > near.least * 1.0001
    })
    expect(larger.length).toBeGreaterThan(200)
    const has = new Set(had())
    expect(larger.filter((i) => !has.has(i))).toEqual([])
  })
})
