/** From where the brain is looked at, and how it gets there. */
import { describe, expect, it, vi } from 'vitest'

import { Camera, FARTHEST, NEAREST, freest, project, rounded, rounder } from './view'

const quiet = { still: false, turns: false, slowly: false }
const camera = (wide = 1440, high = 900): Camera => {
  const one = new Camera()
  one.fit(wide, high)
  return one
}
const pass = (one: Camera, seconds: number, how = quiet) => {
  for (let t = 0; t < seconds; t += 1 / 60) one.advance(1 / 60, how)
}
const onScreen = (one: Camera, [x, y, z]: number[], wide = 1440, high = 900) => {
  const to = [0, 0, 0]
  project(one.look(high).matrix, x!, y!, z!, to)
  return { x: to[0]! * wide, y: to[1]! * high, deep: to[2]! }
}

describe('the eye', () => {
  it('sees the whole brain, on a wide screen and on a phone', () => {
    for (const [wide, high] of [[1440, 900], [390, 844], [844, 390], [500, 500]] as const) {
      const one = camera(wide, high)
      for (const yaw of [0, 1, 2, 3, 4, 5]) {
        one.yaw = yaw
        for (const at of [[0, 0, 0.98], [0, 0, -0.98], [0.75, 0, 0], [-0.75, 0, 0], [0, 0.72, 0]]) {
          const { x, y } = onScreen(one, at, wide, high)
          expect(x).toBeGreaterThan(0)
          expect(x).toBeLessThan(wide)
          expect(y).toBeGreaterThan(0)
          expect(y).toBeLessThan(high)
        }
      }
    }
  })

  it('turns by itself, slower after a long quiet, and not at all when it must be still', () => {
    const [one, tired, still] = [camera(), camera(), camera()]
    pass(one, 10, { ...quiet, turns: true })
    pass(tired, 10, { ...quiet, turns: true, slowly: true })
    pass(still, 10, { still: true, turns: true, slowly: false })
    expect(one.yaw - 1.02).toBeCloseTo(0.55, 1)
    expect(tired.yaw - 1.02).toBeGreaterThan(0.15)
    expect(tired.yaw - 1.02).toBeLessThan(0.25)
    expect(still.yaw).toBe(1.02)
  })

  it('from near turns so slowly that what one looks at does not run away', () => {
    /** How far a place in the middle goes in a second, in pixels. */
    const goes = (zoom: number): number => {
      const one = camera()
      one.zoom = zoom
      pass(one, 5, { ...quiet, turns: true })
      const at = [Math.sin(one.yaw) * 0.7, 0, Math.cos(one.yaw) * 0.7]
      const before = onScreen(one, at).x
      pass(one, 1, { ...quiet, turns: true })
      return Math.abs(onScreen(one, at).x - before)
    }
    const far = goes(1)
    expect(far).toBeGreaterThan(5)
    expect(goes(4)).toBeLessThan(far / 2)
    expect(goes(4)).toBeGreaterThan(0.5)
    // Farther away than whole it is as quick as ever.
    expect(goes(0.8)).toBeGreaterThan(far * 0.6)
  })

  it('goes with the finger, swings on when it is let go, and comes to rest', () => {
    const one = camera()
    one.held = true
    const before = onScreen(one, [0.3, 0.2, 0.6])
    for (let i = 0; i < 10; i++) one.turn(10, 0, 0.016)
    expect(onScreen(one, [0.3, 0.2, 0.6]).x).toBeGreaterThan(before.x + 30)
    const at = one.yaw
    one.letGo(0.01)
    expect(one.goes).toBe(true)
    pass(one, 0.5)
    expect(one.yaw).toBeLessThan(at)
    pass(one, 4)
    expect(one.goes).toBe(false)
  })

  it('stays where it was held still before it was let go', () => {
    const one = camera()
    one.held = true
    for (let i = 0; i < 10; i++) one.turn(10, 0, 0.016)
    const at = one.yaw
    one.letGo(0.4)
    pass(one, 1)
    expect(one.yaw).toBe(at)
  })

  it('never looks from so far above or below that it would turn over', () => {
    const one = camera()
    for (let i = 0; i < 200; i++) one.turn(0, 50, 0.016)
    expect(one.pitch).toBeLessThan(Math.PI / 2)
    for (let i = 0; i < 400; i++) one.turn(0, -50, 0.016)
    expect(one.pitch).toBeGreaterThan(-Math.PI / 2)
  })

  it('comes nearer to what is under the pointer, within its limits', () => {
    const one = camera()
    // Of the plane through the middle, which is what one points at.
    const { right, top } = one.look(900)
    const at = [0, 1, 2].map((j) => right[j]! * 0.3 + top[j]! * 0.2)
    const before = onScreen(one, at)
    one.nearer(1.6, before.x - 720, before.y - 450)
    const after = onScreen(one, at)
    expect(Math.abs(after.x - before.x)).toBeLessThan(6)
    expect(Math.abs(after.y - before.y)).toBeLessThan(25)
    one.many = 10_000
    for (let i = 0; i < 40; i++) one.nearer(1.25, 0, 0)
    expect(one.zoom).toBe(NEAREST)
    for (let i = 0; i < 80; i++) one.nearer(0.8, 300, 0)
    expect(one.zoom).toBe(FARTHEST)
    expect(one.x).toBe(0)
  })

  it('what lies on the front stays under the pointer to the pixel, and between two fingers that push it', () => {
    const one = camera()
    const { right, top, back } = one.look(900)
    const near = 0.7
    const at = [0, 1, 2].map((j) => right[j]! * 0.25 + top[j]! * 0.15 + back[j]! * near)
    const before = onScreen(one, at)
    for (let i = 0; i < 6; i++) one.nearer(1.2, before.x - 720, before.y - 450, near)
    const after = onScreen(one, at)
    expect(one.zoom).toBeGreaterThan(2.9)
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(1)
    one.push(40, -25, near)
    const pushed = onScreen(one, at)
    expect(pushed.x - after.x).toBeCloseTo(40, 1)
    expect(pushed.y - after.y).toBeCloseTo(-25, 1)
  })

  it('comes less near where there are only a few notes, and does not go back when there are fewer than before', () => {
    const nearest = (many: number, wide?: number, high?: number) => Object.assign(camera(wide, high), { many }).nearest
    const all = [5, 40, 300, 1000, 3000, 10_000].map((many) => nearest(many))
    expect(all).toEqual([...all].sort((a, b) => a - b))
    expect(all[0]).toBeGreaterThan(3)
    expect(all[2]).toBeGreaterThan(all[1]!)
    expect(all[2]).toBeLessThan(NEAREST)
    expect(all.at(-1)).toBe(NEAREST)
    const one = Object.assign(camera(), { many: 10_000 })
    for (let i = 0; i < 20; i++) one.nearer(1.25, 0, 0)
    one.many = 5
    one.nearer(1.25, 0, 0)
    expect(one.zoom).toBe(NEAREST)
  })

  it('is led a part of the way with each step nearer, never a long one, and not at all on the way back', () => {
    const one = Object.assign(camera(), { many: 300 })
    const goal = { x: 0.4, y: -0.3 }
    const lead = () => Object.assign(one, goal)
    const far = () => Math.hypot(one.x - goal.x, one.y - goal.y)
    let last = far()
    while (one.zoom < one.nearest) {
      const { x, y } = one
      one.nearer(1.1, 0, 0, 0, lead)
      expect(far()).toBeLessThanOrEqual(last)
      last = far()
      // In pixels of the plane through the middle.
      const each = onScreen(one, [0, 0.01, 0]).y - onScreen(one, [0, 0, 0]).y
      expect(Math.hypot(one.x - x, one.y - y) * Math.abs(each) * 100).toBeLessThan(900 * 0.06)
    }
    expect(last).toBeLessThan(0.001)
    const { x, y } = one
    const asked = vi.fn(lead)
    one.nearer(0.9, 0, 0, 0, asked)
    expect(asked).not.toHaveBeenCalled()
    expect(Math.hypot(one.x - x, one.y - y)).toBeLessThan(0.02)
  })

  it('is not pulled away at once either where it is as near as it can be already', () => {
    const one = Object.assign(camera(), { many: 300 })
    one.zoom = one.nearest
    const goal = { x: 0.6, y: -0.5 }
    const pixels = Math.abs(onScreen(one, [0, 0.01, 0]).y - onScreen(one, [0, 0, 0]).y) * 100
    let steps = 0
    for (; Math.hypot(one.x - goal.x, one.y - goal.y) > 0.001 && steps < 100; steps++) {
      const { x, y } = one
      one.nearer(1.1, 0, 0, 0, () => Object.assign(one, goal))
      expect(Math.hypot(one.x - x, one.y - y) * pixels).toBeLessThan(900 * 0.06)
    }
    expect(steps).toBeGreaterThan(5)
    expect(steps).toBeLessThan(100)
  })

  it('never goes into the brain', () => {
    const one = camera()
    one.nearer(100, 0, 0)
    expect(one.look(900).distance).toBeGreaterThan(1.3)
  })

  it('brings a note to the middle and to the front, softly and the short way', () => {
    const one = camera()
    one.yaw = 3.1
    const at = [-0.4, 0.45, -0.6]
    const long = Math.hypot(...at)
    one.face(at, at.map((x) => x / long), 2.1, false)
    const steps: number[] = []
    let last = one.yaw
    for (let i = 0; i < 120; i++) {
      one.advance(1 / 60, quiet)
      steps.push(Math.abs(one.yaw - last))
      last = one.yaw
    }
    // It begins and ends slowly.
    expect(steps[0]).toBeLessThan(0.002)
    expect(Math.max(...steps)).toBeLessThan(0.06)
    expect(Math.abs(one.yaw - 3.1)).toBeLessThan(Math.PI)
    expect(one.goes).toBe(false)
    const { x, y, deep } = onScreen(one, at)
    expect(Math.abs(x - 720)).toBeLessThan(40)
    expect(Math.abs(y - 450)).toBeLessThan(60)
    expect(deep).toBeLessThan(one.look(900).distance)
  })

  it('is there at once when nothing may move', () => {
    const one = camera()
    one.face([0, 0, 0.9], [0, 0, 1], 2, true)
    expect(one.goes).toBe(false)
    expect(one.zoom).toBe(2)
    one.whole(true)
    expect([one.zoom, one.x, one.y]).toEqual([1, 0, 0])
  })

  it('adds up keys that are pressed quickly', () => {
    const one = camera()
    for (let i = 0; i < 3; i++) one.turnBy(0.14, 0, false)
    pass(one, 1.5)
    expect(one.yaw).toBeCloseTo(1.02 + 0.42)
  })
})

describe('what lies over the picture', () => {
  const card = { x: 555, y: 14, w: 262, h: 235 }
  const [wide, high] = [833, 840]

  it('lets the brain stand where less of it is covered, and not outside the picture', () => {
    const one = camera(wide, high)
    const before = onScreen(one, [0, 0, 0], wide, high)
    one.makeRoom([card], true)
    const after = onScreen(one, [0, 0, 0], wide, high)
    expect(after.y).toBeGreaterThan(before.y + 50)
    expect(after.x).toBeLessThanOrEqual(before.x)
    for (const yaw of [0, 1, 2, 3, 4, 5]) {
      one.yaw = yaw
      for (const at of [[0, 0, 0.98], [0, 0, -0.98], [0.75, 0, 0], [-0.75, 0, 0], [0, 0.72, 0], [0, -0.7, -0.6]]) {
        const { x, y } = onScreen(one, at, wide, high)
        expect(Math.min(x, wide - x, y, high - y)).toBeGreaterThan(0)
      }
    }
    // What does not lie on it moves nothing.
    expect(freest([], wide, high, 1 / 354).map(Math.abs)).toEqual([0, 0])
    expect(freest([{ x: 16, y: 14, w: 340, h: 38 }], wide, high, 1 / 354).map(Math.abs)).toEqual([0, 0])
  })

  it('moves it softly, and at once where nothing may move', () => {
    const one = camera(wide, high)
    const before = onScreen(one, [0, 0, 0], wide, high)
    one.makeRoom([card], false)
    expect(onScreen(one, [0, 0, 0], wide, high)).toEqual(before)
    let last = before.y
    for (let i = 0; i < 300 && one.goes; i++) {
      one.advance(1 / 60, quiet)
      const { y } = onScreen(one, [0, 0, 0], wide, high)
      expect(Math.abs(y - last)).toBeLessThan(8)
      last = y
    }
    expect(one.goes).toBe(false)
    expect(last).toBeGreaterThan(before.y + 50)
  })

  it('does not count from near, and what is under the pointer stays there on the way', () => {
    const one = camera(wide, high)
    one.makeRoom([card], true)
    const { right, top } = one.look(high)
    const at = [0, 1, 2].map((j) => right[j]! * 0.15 + top[j]! * 0.1)
    const before = onScreen(one, at, wide, high)
    for (let i = 0; i < 6; i++) one.nearer(1.1, before.x - wide / 2, before.y - high / 2)
    const after = onScreen(one, at, wide, high)
    expect(Math.abs(after.x - before.x)).toBeLessThan(12)
    expect(Math.abs(after.y - before.y)).toBeLessThan(30)
    one.face([0, 0, 0.9], [0, 0, 1], 2.1, true)
    expect(Math.abs(onScreen(one, [0, 0, 0.9], wide, high).y - high / 2)).toBeLessThan(60)
  })
})

describe('a way with more points', () => {
  it('goes through all of its own', () => {
    const way = Float32Array.from([9, 9, 9, 0, 0, 0, 1, 0, 0, 1, 1, 0, 2, 1, 1])
    const to = new Float32Array(rounded(4, 5) * 3)
    rounder(way, 3, 4, 5, to)
    for (let i = 0; i < 4; i++) expect([...to.subarray(i * 15, i * 15 + 3)]).toEqual([...way.subarray(3 + i * 3, 6 + i * 3)])
    expect(to[3]).toBeGreaterThan(0)
    expect(to[3]).toBeLessThan(1)
  })
})
