/** Where the cells are on the screen, and which one is under a finger. */
import { beforeEach, describe, expect, it } from 'vitest'

import { DEMO_NOTES } from '../../core/vault/demoVault'
import { KINDS, kindOf } from '../../core/brain/known'
import { SWAY, drifted } from '../../core/brain/pull'
import { Glide } from './glide'
import { STATE } from './picture'
import type { Cells } from './picture'
import { Sight } from './sight'
import type { Glass } from './sight'
import { brainWith, manyNotes } from './testing'
import { Camera, project } from './view'

let camera: Camera
let sight: Sight
let glide: Glide

const cells = (): Cells => glide.cells!
const glass = (more: Partial<Glass> = {}): Glass => ({ width: 800, height: 600, dense: 2, eye: camera.look(1200), time: 0, sway: 0, ...more })
const start = (brain = manyNotes(120)) => {
  glide = new Glide()
  glide.setStill(true)
  glide.setBrain(brain, new Map())
  glide.update()
  sight = new Sight()
  camera = new Camera()
  camera.fit(800, 600)
  camera.show(brain.box, true)
  camera.makeRoom([], true)
}
const spot = (i: number) => {
  const [x, y, deep, half] = sight.spots.subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number]
  return { x, y, deep, half }
}
/** Puts a cell where it is seen at this place of the picture, so many pixels large, and so much nearer to the eye than the middle. */
const put = (i: number, x: number, y: number, half: number, near = 0) => {
  const { eye, width, height, dense } = glass()
  const deep = eye.distance - near
  const each = (deep * dense) / eye.scale
  const [a, b] = [(x - width / 2) * each, (height / 2 - y) * each]
  const at = [0, 1, 2].map((j) => eye.at[j]! + eye.right[j]! * a + eye.top[j]! * b - eye.back[j]! * deep)
  cells().now.set([...at, half * each], i * 4)
}
/** Out of the picture with all but these. */
const only = (...which: number[]) => {
  for (let i = 0; i < cells().count; i++) if (!which.includes(i)) cells().now[i * 4 + 3] = 0
  sight.look(cells(), glass())
}

beforeEach(() => start())

describe('where a cell is seen', () => {
  it('all have room with their arms, large notes of a small vault too, and what is before', () => {
    const paths = Object.keys(DEMO_NOTES)
    const linked = paths.flatMap((path) => paths.filter((other) => DEMO_NOTES[path]!.includes(`[[${other.replace(/^.*\/|\.md$/g, '')}`)).map((other): [string, string] => [path, other]))
    for (const brain of [brainWith(paths, linked), manyNotes(600)]) {
      for (const [width, height] of [[1390, 850], [836, 836], [368, 800]] as const) {
        start(brain)
        camera.fit(width, height)
        camera.makeRoom([], true)
        const { matrix, scale } = camera.look(height)
        const to = [0, 0, 0]
        for (let o = 0; o < brain.paths.length * 4; o += 4) {
          const [x, y, z, size] = cells().now.subarray(o, o + 4) as unknown as [number, number, number, number]
          project(matrix, x, y, z, to)
          // Most arms go so far, and only the thin ends of some go farther.
          const far = (size * 4.5 * scale) / to[2]!
          const [left, top] = [to[0]! * width, to[1]! * height]
          expect(Math.min(left, width - left, top, height - top) - far, `${o / 4} in ${width} x ${height}`).toBeGreaterThan(0)
        }
      }
    }
  })

  it('is said in pixels, however dense the screen is, with how deep and how large it is', () => {
    put(3, 200, 150, 12, 0.4)
    for (const dense of [1, 2]) {
      sight.look(cells(), glass({ dense, eye: camera.look(600 * dense) }))
      const { x, y, deep, half } = spot(3)
      expect([x, y, half].map((one) => Math.round(one * 10) / 10)).toEqual([200, 150, 12])
      expect(deep).toBeCloseTo(glass().eye.distance - 0.4, 4)
    }
  })

  it('has the floating in it, as the picture itself has', () => {
    const { eye } = glass()
    sight.look(cells(), glass({ time: 7, sway: SWAY }))
    const at = [...cells().now.subarray(20, 23)]
    drifted(at, 7, SWAY)
    const to = [0, 0, 0]
    project(eye.matrix, at[0]!, at[1]!, at[2]!, to)
    expect(spot(5).x).toBeCloseTo(to[0]! * 800, 2)
    expect(spot(5).y).toBeCloseTo(to[1]! * 600, 2)
  })

  it('all are in the list but those that are nowhere in the picture, behind the eye, or not grown yet', () => {
    sight.look(cells(), glass())
    expect(sight.seen.cells).toBe(cells().count)
    put(4, 5000, 100, 5)
    put(5, 100, 100, 5, glass().eye.distance * 2)
    cells().now[6 * 4 + 3] = 0
    sight.look(cells(), glass())
    const list = [...sight.seen.list.subarray(0, sight.seen.cells)]
    expect(list).toHaveLength(cells().count - 3)
    expect(list.some((i) => [4, 5, 6].includes(i))).toBe(false)
  })
})

describe('arms of their own', () => {
  /** The notes with fine arms, and those with coarse ones, by what the list says. */
  const twigs = () => {
    const { list, twigs } = sight.seen
    const of = (from: number, to: number) => twigs.slice(from, to).flatMap(([at, count]) => [...list.subarray(at, at + count)])
    return { fine: of(0, KINDS), coarse: of(KINDS, KINDS * 2) }
  }

  it('have the notes that are near enough, each once and among its own kind: all of them where it is large, and few where it is small', () => {
    put(1, 100, 100, 12)
    put(2, 200, 200, 2.5)
    put(3, 300, 300, 0.6)
    only(1, 2, 3)
    expect(twigs()).toEqual({ fine: [1], coarse: [2] })
    start(manyNotes(400))
    camera.zoom = 4
    sight.look(cells(), glass())
    const { fine, coarse } = twigs()
    expect(new Set([...fine, ...coarse]).size).toBe(fine.length + coarse.length)
    expect(fine.length).toBeGreaterThan(5)
    sight.seen.twigs.forEach(([from, count], k) => {
      for (const i of sight.seen.list.subarray(from, from + count)) expect(kindOf(cells().own[i * 4]!)).toBe(k % KINDS)
    })
  })

  it('has no body of a folder: its arms lead to the notes', () => {
    const body = cells().brain.paths.length
    put(body, 100, 100, 40)
    only(body)
    expect(twigs()).toEqual({ fine: [], coarse: [] })
  })

  it('of very many notes from afar none has any, or there would be a fog', () => {
    start(manyNotes(6000))
    sight.look(cells(), glass())
    expect(sight.seen.cells).toBeGreaterThan(5000)
    expect(twigs().fine.length + twigs().coarse.length).toBeLessThan(sight.seen.cells * 0.02)
  })

  it('and those that are nearest say so, first the one that is looked at', () => {
    put(1, 700, 550, 14)
    put(2, 410, 310, 12)
    put(3, 420, 290, 3)
    only(1, 2, 3)
    expect(sight.close).toEqual([2, 1])
  })
})

describe('under a finger', () => {
  it('is what is drawn there, and of two the one before the other', () => {
    put(1, 300, 300, 20)
    put(2, 305, 300, 20, 0.5)
    only(1, 2)
    expect(sight.under(302, 300, 15)).toBe(2)
    expect(sight.under(283, 300, 15)).toBe(1)
    // A small neuron before a large body can be reached, too.
    const body = cells().brain.paths.length
    put(body, 500, 300, 60)
    put(3, 510, 300, 4, 0.3)
    sight.look(cells(), glass())
    expect([sight.under(511, 301, 15), sight.under(470, 300, 15)]).toEqual([3, body])
  })

  it('is the one that is chosen, before those that are nearer: it is drawn before them', () => {
    put(1, 300, 300, 20)
    put(2, 305, 300, 20, 0.5)
    cells().state[STATE + 7] = 0.9
    only(1, 2)
    expect([sight.under(302, 300, 15), sight.under(322, 300, 15)]).toEqual([1, 2])
  })

  it('or what is nearest beside it, but not from far away', () => {
    put(1, 300, 300, 3)
    put(2, 320, 300, 3)
    only(1, 2)
    expect(sight.under(307, 300, 15)).toBe(1)
    expect(sight.under(313, 300, 15)).toBe(2)
    expect(sight.under(300, 340, 15)).toBe(-1)
    expect(sight.under(300, 340, 45)).toBe(1)
  })

  it('and to be pulled only what is drawn as large as one can mean it', () => {
    put(1, 300, 300, 5)
    put(2, 400, 300, 9)
    only(1, 2)
    expect(sight.handle(300, 300, 6)).toBe(-1)
    expect(sight.handle(400, 300, 6)).toBe(2)
    // A little beside it is on it, and more than that is on the ground.
    expect(sight.handle(412, 300, 6)).toBe(2)
    expect(sight.handle(414, 300, 6)).toBe(-1)
    // With a finger it has to be larger.
    expect(sight.handle(400, 300, 14)).toBe(-1)
  })

  it('and pulled is the one that is lit there, not one before it whose edge is near', () => {
    put(1, 300, 300, 9)
    put(2, 317, 300, 9, 0.5)
    only(1, 2)
    expect([sight.under(306, 300), sight.handle(306, 300, 6)]).toEqual([1, 1])
    // One that is too small to be meant gives way to what is behind it.
    const body = cells().brain.paths.length
    put(body, 500, 300, 60)
    put(3, 510, 300, 4, 0.3)
    sight.look(cells(), glass())
    expect([sight.under(511, 301), sight.handle(511, 301, 6)]).toEqual([3, body])
  })

  it('is nothing that is just going', () => {
    start(brainWith(['Work/A.md', 'Work/B.md']))
    glide = new Glide()
    glide.setBrain(brainWith(['Work/A.md', 'Work/B.md']), new Map())
    glide.advance(6)
    glide.update()
    glide.setBrain(brainWith(['Work/A.md']), new Map())
    glide.update()
    const gone = cells().count - 1
    expect(gone).toBe(2)
    put(gone, 200, 200, 30)
    only(gone)
    expect([sight.seen.cells, sight.under(200, 200, 15), sight.handle(200, 200, 6)]).toEqual([1, -1, -1])
  })
})
