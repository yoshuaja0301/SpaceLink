/** From where the neurons are looked at, and how one gets there. */
import { describe, expect, it, vi } from 'vitest'

import { KINDS, kindOf } from '../../core/brain/known'
import { twigsOf } from '../../core/brain/twigs'
import { brainWith } from './testing'
import { Camera, FARTHEST, NEAREST, freest, project } from './view'

const quiet = { still: false, turns: false, slowly: false }
/** As wide and high as a network with eight folders. */
const BOX = [-2.85, 1.9, -1.55, 1.95] as const
const CORNERS = [BOX[0], BOX[1]].flatMap((x) => [BOX[2], BOX[3]].map((y) => [x, y, 0]))
const MIDDLE = [(BOX[0] + BOX[1]) / 2, (BOX[2] + BOX[3]) / 2, 0]
const camera = (wide = 1440, high = 900): Camera => {
  const one = new Camera()
  one.fit(wide, high)
  one.show(BOX, true)
  return one
}
const pass = (one: Camera, seconds: number, how = quiet) => {
  for (let t = 0; t < seconds; t += 1 / 60) one.advance(1 / 60, how)
}
const onScreen = (one: Camera, [x, y, z]: readonly number[], wide = 1440, high = 900) => {
  const to = [0, 0, 0]
  project(one.look(high).matrix, x!, y!, z!, to)
  return { x: to[0]! * wide, y: to[1]! * high, deep: to[2]! }
}
/** A place that is seen `x`, `y` lengths from the middle, and so much before it. */
const placeAt = (one: Camera, x: number, y: number, near = 0, high = 900): number[] => {
  const { right, top, back } = one.look(high)
  return [0, 1, 2].map((j) => MIDDLE[j]! + right[j]! * x + top[j]! * y + back[j]! * near)
}
const far = (one: Camera, goal: { x: number; y: number; z?: number }) => Math.hypot(one.x - goal.x, one.y - goal.y, one.z - (goal.z ?? 0))

describe('the eye', () => {
  it('sees all of it, and fills the picture with it, on a wide screen and on a phone', () => {
    for (const [wide, high] of [[1440, 900], [390, 844], [844, 390], [500, 500]] as const) {
      const one = camera(wide, high)
      const all = CORNERS.map((at) => onScreen(one, at, wide, high))
      const [xs, ys] = [all.map(({ x }) => x), all.map(({ y }) => y)]
      expect(Math.min(...xs)).toBeGreaterThan(0)
      expect(Math.max(...xs)).toBeLessThan(wide)
      expect(Math.min(...ys)).toBeGreaterThan(0)
      expect(Math.max(...ys)).toBeLessThan(high)
      const [w, h] = [(Math.max(...xs) - Math.min(...xs)) / wide, (Math.max(...ys) - Math.min(...ys)) / high]
      expect(Math.max(w, h)).toBeGreaterThan(0.85)
      // On a phone it lies on its side: so it is wide where the screen is high. A tenth above and below is for bars and buttons.
      if (wide === 390) expect([w > 0.9, h / 0.8 > 0.6]).toEqual([true, true])
    }
  })

  it('has it in the middle between two bars, and none of its arms is cut while it sways', () => {
    const { at, own, box } = brainWith(Array.from({ length: 600 }, (_, i) => `${['Work', 'Books', 'Travel', 'Family', 'Money', 'Research', 'Meetings'][Math.floor(Math.sqrt(i)) % 7]!}/${i}.md`))
    const go = Array.from({ length: KINDS }, (_, kind) => Math.max(...twigsOf(kind, true).flatMap(({ points }) => points.map(([x, y, z]) => Math.hypot(x, y, z)))))
    for (const [wide, high] of [[836, 842], [676, 662], [720, 710]] as const) {
      const one = new Camera()
      one.fit(wide, high)
      one.show(box, true)
      let [left, right]: number[] = [wide, wide]
      for (let t = 0; t < 70; t++) {
        const { matrix, scale } = one.look(high)
        const to = [0, 0, 0]
        for (let o = 0; o < at.length; o += 4) {
          project(matrix, at[o]!, at[o + 1]!, at[o + 2]!, to)
          // Hardly one has its longest arm in just this direction.
          const far = (at[o + 3]! * go[kindOf(own[o]!)]! * 0.8 * scale) / to[2]!
          left = Math.min(left, to[0]! * wide - far)
          right = Math.min(right, wide - to[0]! * wide - far)
        }
        one.advance(1, { still: false, turns: true, slowly: false })
      }
      expect(Math.min(left, right)).toBeGreaterThan(wide * 0.02)
      expect(Math.abs(left - right)).toBeLessThan(wide * 0.02)
    }
  })

  it('sways by itself, slower after a long quiet, and not at all when it must be still', () => {
    const goes = (how: Parameters<Camera['advance']>[1]): number => {
      const one = camera()
      let gone = 0
      let last = onScreen(one, [0, 0, 1]).x
      for (let i = 0; i < 10; i++) {
        pass(one, 1, how)
        const { x } = onScreen(one, [0, 0, 1])
        gone += Math.abs(x - last)
        last = x
      }
      return gone
    }
    const all = goes({ ...quiet, turns: true })
    expect(all).toBeGreaterThan(10)
    const slow = goes({ ...quiet, turns: true, slowly: true })
    expect(slow).toBeGreaterThan(1)
    expect(slow).toBeLessThan(all * 0.6)
    expect(goes({ still: true, turns: true, slowly: false })).toBe(0)
  })

  it('never sways so far that one sees it from another side', () => {
    const one = camera()
    for (let i = 0; i < 300; i++) {
      pass(one, 1, { ...quiet, turns: true })
      expect(one.look(900).back[2]).toBeGreaterThan(0.93)
    }
    expect([one.yaw, one.pitch]).toEqual([0, 0])
  })

  it('goes with the finger, swings on when it is let go, and comes to rest within a second or two', () => {
    const one = camera()
    one.held = true
    const before = onScreen(one, [0.3, 0.2, 0.9])
    for (let i = 0; i < 10; i++) one.turn(10, 0, 0.016)
    expect(onScreen(one, [0.3, 0.2, 0.9]).x).toBeGreaterThan(before.x + 30)
    const at = one.yaw
    one.letGo(0.01)
    expect(one.goes).toBe(true)
    pass(one, 0.5)
    expect(one.yaw).toBeLessThan(at)
    pass(one, 2)
    expect(one.goes).toBe(false)
  })

  it('can be turned all the way round', () => {
    const one = camera()
    one.held = true
    const before = onScreen(one, [1, 0.3, 0.2])
    let steps = 0
    for (; one.yaw > -2 * Math.PI && steps < 1000; steps++) one.turn(10, 0, 0.016)
    // Not more than three times over the whole screen.
    expect(steps * 10).toBeLessThan(1440 * 3)
    one.yaw = -2 * Math.PI
    const after = onScreen(one, [1, 0.3, 0.2])
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(0.01)
  })

  it('half a turn is about half a screen, however large the network is, and from near no more than that', () => {
    for (const large of [0.5, 1, 2.5]) {
      const one = camera()
      one.show([BOX[0] * large, BOX[1] * large, BOX[2] * large, BOX[3] * large], true)
      one.turn(-720, 0, 0)
      expect(one.yaw / Math.PI).toBeGreaterThan(0.8)
      expect(one.yaw / Math.PI).toBeLessThan(1.15)
      for (const zoom of [3, 12]) {
        Object.assign(one, { yaw: 0, zoom })
        one.turn(-720, 0, 0)
        expect(one.yaw / Math.PI).toBeGreaterThan(0.3)
        expect(one.yaw / Math.PI).toBeLessThan(0.7)
      }
    }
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
    expect((one.pitch * 180) / Math.PI).toBeCloseTo(80, 0)
    for (let i = 0; i < 400; i++) one.turn(0, -50, 0.016)
    expect((one.pitch * 180) / Math.PI).toBeCloseTo(-80, 0)
  })

  it('comes nearer to what is under the pointer, within its limits', () => {
    for (const [wide, high] of [[1440, 900], [390, 844]] as const) {
      const one = camera(wide, high)
      one.common = 0.004
      const at = placeAt(one, 0.5, 0.3, 0, high)
      const before = onScreen(one, at, wide, high)
      one.nearer(1.6, before.x - wide / 2, before.y - high / 2)
      const after = onScreen(one, at, wide, high)
      expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(0.1)
      for (let i = 0; i < 40; i++) one.nearer(1.25, 0, 0)
      expect(one.zoom).toBe(NEAREST)
      for (let i = 0; i < 80; i++) one.nearer(0.8, 300, 0)
      expect(one.zoom).toBe(FARTHEST)
    }
  })

  it('what lies before the middle stays under the pointer to the pixel, and between two fingers that push it', () => {
    const one = camera()
    const near = 0.7
    one.zoom = 3
    const at = placeAt(one, 0.25, 0.15, near)
    const before = onScreen(one, at)
    for (let i = 0; i < 4; i++) one.nearer(1.2, before.x - 720, before.y - 450, near * (3 / one.zoom))
    const after = onScreen(one, at)
    expect(one.zoom).toBeGreaterThan(6)
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(0.1)
    const deep = one.look(900).distance - after.deep
    one.push(40, -25, deep)
    const pushed = onScreen(one, at)
    expect(pushed.x - after.x).toBeCloseTo(40, 1)
    expect(pushed.y - after.y).toBeCloseTo(-25, 1)
  })

  it('comes less near where the notes are large, and does not go back when they are larger than before', () => {
    const nearest = (common: number) => Object.assign(camera(), { common }).nearest
    const all = [0.05, 0.03, 0.02, 0.015, 0.008, 0.002].map(nearest)
    expect(all).toEqual([...all].sort((a, b) => a - b))
    expect(all[0]).toBeGreaterThan(3)
    expect(all[2]).toBeGreaterThan(all[1]!)
    expect(all.at(-1)).toBe(NEAREST)
    const one = Object.assign(camera(), { common: 0.002 })
    for (let i = 0; i < 20; i++) one.nearer(1.25, 0, 0)
    one.common = 0.05
    one.nearer(1.25, 0, 0)
    expect(one.zoom).toBe(NEAREST)
  })

  it('is led a part of the way with each step nearer, never a long one, and not at all on the way back', () => {
    const one = Object.assign(camera(), { common: 0.03 })
    const goal = { x: 0.6, y: -0.35, z: 0 }
    const lead = () => Boolean(Object.assign(one, goal)) && false
    let last = far(one, goal)
    while (one.zoom < one.nearest) {
      const before = { ...one }
      one.nearer(1.1, 0, 0, 0, lead)
      expect(far(one, goal)).toBeLessThanOrEqual(last)
      last = far(one, goal)
      expect((Math.hypot(one.x - before.x, one.y - before.y) * one.look(900).scale) / one.look(900).distance).toBeLessThan(900 * 0.06)
    }
    expect(last).toBeLessThan(0.001)
    const { x, y } = one
    const asked = vi.fn(lead)
    one.nearer(0.9, 0, 0, 0, asked)
    expect(asked).not.toHaveBeenCalled()
    expect(Math.hypot(one.x - x, one.y - y)).toBeLessThan(0.03)
  })

  it('is not pulled away at once either where it is as near as it can be already', () => {
    const one = Object.assign(camera(), { common: 0.03 })
    one.zoom = one.nearest
    const goal = { x: 0.9, y: -0.6, z: 0 }
    let steps = 0
    for (; far(one, goal) > 0.001 && steps < 200; steps++) {
      const { x, y } = one
      one.nearer(1.1, 0, 0, 0, () => {
        Object.assign(one, goal)
        return false
      })
      expect((Math.hypot(one.x - x, one.y - y) * one.look(900).scale) / one.look(900).distance).toBeLessThan(900 * 0.06)
    }
    expect(steps).toBeGreaterThan(5)
    expect(steps).toBeLessThan(200)
  })

  it('comes to what was searched for with the last step, even from the edge of the picture', () => {
    for (const [wide, high] of [[1440, 900], [390, 844]] as const) {
      const one = Object.assign(camera(wide, high), { common: 0.02 })
      const goal = { x: 2, y: -1.2, z: 0.2 }
      while (one.zoom < one.nearest) {
        one.nearer(1.2, 0, 0, 0, () => {
          Object.assign(one, goal)
          return true
        })
      }
      expect(far(one, goal)).toBeLessThan(0.02)
    }
  })

  it('stays where it is when all of it has become larger by hand, until somebody asks for the whole', () => {
    const large = [BOX[0] - 1.5, BOX[1], BOX[2], BOX[3] + 0.7] as const
    const one = camera()
    // It swayed, and has to come to rest first.
    pass(one, 20)
    const before = one.look(900)
    one.showLater(large)
    pass(one, 3)
    one.look(900).matrix.forEach((value, k) => expect(value).toBeCloseTo(before.matrix[k]!, 6))
    one.whole(false)
    pass(one, 3)
    expect(onScreen(one, [large[0], large[3], 0]).x).toBeGreaterThan(0)
    expect(one.look(900).distance).toBeGreaterThan(before.distance * 1.05)
    // Another network is shown as always.
    one.showLater(BOX)
    one.show(large, true)
    const here = one.look(900)
    one.whole(true)
    expect(one.look(900)).toEqual(here)
  })

  it('one can come near to what a hand has put outside of it, and stay there', () => {
    const one = camera()
    const out = [BOX[0] - 1.2, BOX[3] + 0.6, 0]
    one.showLater([BOX[0] - 1.5, BOX[1], BOX[2], BOX[3] + 0.8])
    const { x, y } = onScreen(one, out)
    for (let i = 0; i < 12; i++) one.nearer(1.25, x - 720, y - 450)
    const is = onScreen(one, out)
    expect(Math.hypot(is.x - x, is.y - y)).toBeLessThan(30)
    one.face(out, 4, true)
    const there = one.aim
    one.nearer(1.1, 0, 0)
    expect(far(one, there)).toBeLessThan(0.1)
  })

  it('and then sees all of it in a window of another size, but for somebody who has turned it or come nearer', () => {
    const large = [BOX[0] - 1.5, BOX[1], BOX[2], BOX[3] + 0.7] as const
    const all = (does: (one: Camera) => void) => {
      const one = camera()
      one.showLater(large)
      does(one)
      pass(one, 3)
      one.fit(1000, 900)
      return onScreen(one, [large[0], large[3], 0]).x
    }
    expect(all(() => {})).toBeGreaterThan(0)
    expect(all((one) => one.nearer(1.5, 0, 0))).toBeLessThan(0)
    expect(all((one) => one.turnBy(0.5, 0, false))).toBeLessThan(0)
  })

  it('never goes so far aside that nothing is left to be seen', () => {
    const one = camera()
    for (let i = 0; i < 100; i++) one.push(500, 500)
    const seen = CORNERS.map((at) => onScreen(one, at))
    expect(seen.some(({ x, y }) => x < 1440 && y < 900)).toBe(true)
    expect(Math.min(...seen.map(({ x }) => x))).toBeLessThan(1100)
    expect(Math.min(...seen.map(({ y }) => y))).toBeLessThan(700)
  })

  it('brings a note to the middle, softly and the short way', () => {
    const one = camera()
    one.yaw = 6
    const at = [-1.4, 1.45, -0.3]
    one.face(at, 5, false)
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
    expect(Math.abs(one.yaw - 6)).toBeLessThan(Math.PI)
    expect(one.goes).toBe(false)
    const { x, y, deep } = onScreen(one, at)
    expect(Math.hypot(x - 720, y - 450)).toBeLessThan(1)
    expect(deep).toBeCloseTo(one.look(900).distance, 3)
  })

  it('is there at once when nothing may move', () => {
    const one = camera()
    one.face([1, 0, 0.2], 2, true)
    expect(one.goes).toBe(false)
    expect(one.zoom).toBe(2)
    one.whole(true)
    expect([one.zoom, one.x, one.y, one.z]).toEqual([1, 0, 0, 0])
  })

  it('adds up keys that are pressed quickly', () => {
    const one = camera()
    for (let i = 0; i < 3; i++) one.turnBy(0.14, 0, false)
    pass(one, 1.5)
    expect(one.yaw).toBeCloseTo(0.42)
  })

  it('glides to the size of another network, and is there at once where nothing may move', () => {
    const one = camera()
    const before = onScreen(one, [0, 0, 0])
    one.show([-4, 2, -2, 2], false)
    expect(onScreen(one, [0, 0, 0])).toEqual(before)
    let last = before.x
    for (let i = 0; i < 400 && one.goes; i++) {
      one.advance(1 / 60, quiet)
      const { x } = onScreen(one, [0, 0, 0])
      expect(Math.abs(x - last)).toBeLessThan(12)
      last = x
    }
    expect(one.goes).toBe(false)
    const other = camera()
    other.show([-4, 2, -2, 2], true)
    expect(onScreen(one, [0, 0, 0]).x).toBeCloseTo(onScreen(other, [0, 0, 0]).x, 0)
  })
})

describe('what lies over the picture', () => {
  const card = { x: 555, y: 14, w: 262, h: 235 }
  const [wide, high] = [833, 840]
  const covers = (one: Camera): number => {
    let count = 0
    for (let k = 0; k < 400; k++) {
      const at = [BOX[0] + ((k % 20) / 19) * (BOX[1] - BOX[0]), BOX[2] + (Math.floor(k / 20) / 19) * (BOX[3] - BOX[2]), 0]
      const { x, y } = onScreen(one, at, wide, high)
      if (x > card.x && x < card.x + card.w && y > card.y && y < card.y + card.h) count++
    }
    return count
  }

  it('lets all of it stand where less is covered, and not outside the picture', () => {
    const one = camera(wide, high)
    const before = covers(one)
    one.makeRoom([card], true)
    expect(before).toBeGreaterThan(5)
    expect(covers(one)).toBeLessThanOrEqual(before / 2)
    for (const at of CORNERS) {
      const { x, y } = onScreen(one, at, wide, high)
      expect(Math.min(x, wide - x, y, high - y)).toBeGreaterThan(0)
    }
    // What does not lie on it moves nothing.
    const room = { x: 20, y: 60, w: 700, h: 700 }
    expect(freest([], room, 1.4)).toEqual(room)
    expect(freest([{ x: 16, y: 5, w: 340, h: 38 }], room, 1.4)).toEqual(room)
  })

  it('moves it softly, and at once where nothing may move', () => {
    const one = camera(wide, high)
    const before = onScreen(one, MIDDLE, wide, high)
    one.makeRoom([card], false)
    expect(onScreen(one, MIDDLE, wide, high)).toEqual(before)
    let last = before
    for (let i = 0; i < 300 && one.goes; i++) {
      one.advance(1 / 60, quiet)
      const now = onScreen(one, MIDDLE, wide, high)
      expect(Math.hypot(now.x - last.x, now.y - last.y)).toBeLessThan(10)
      last = now
    }
    expect(one.goes).toBe(false)
    expect(Math.hypot(last.x - before.x, last.y - before.y)).toBeGreaterThan(50)
  })

  it('does not count from near', () => {
    const one = camera(wide, high)
    one.makeRoom([card], true)
    one.face([0.4, 0.2, 0], 2.1, true)
    const { x, y } = onScreen(one, [0.4, 0.2, 0], wide, high)
    expect(Math.hypot(x - wide / 2, y - high / 2)).toBeLessThan(1)
  })

  describe('and what is chosen', () => {
    // A low window: the card is as wide as the picture, and what was gone to is in the middle.
    const low = 385
    const note = [0.4, 0.2, 0]
    const wall = { x: 12, y: 172, w: 809, h: 145 }
    const near = (): Camera => {
      const one = camera(wide, low)
      one.face(note, 4, true)
      return one
    }

    it('comes out from under it the shortest way, with some room around, and goes back when it is not chosen any more', () => {
      const one = near()
      const before = onScreen(one, note, wide, low)
      expect(before.y).toBeCloseTo(low / 2)
      one.uncover(note, 0.06, [wall], true)
      const there = onScreen(one, note, wide, low)
      expect(there.x).toBeCloseTo(before.x)
      expect(there.y).toBeLessThan(wall.y - 10)
      expect(there.y).toBeGreaterThan(10)
      one.uncover(null, 0, [wall], true)
      expect(onScreen(one, note, wide, low)).toEqual(before)
    })

    it('comes as softly as everything else, and is there where the way ends', () => {
      const one = camera(wide, low)
      one.face(note, 4, false)
      one.uncover(note, 0.06, [wall], false)
      let last = onScreen(one, note, wide, low)
      for (let i = 0; i < 600 && one.goes; i++) {
        one.advance(1 / 60, quiet)
        const now = onScreen(one, note, wide, low)
        expect(Math.hypot(now.x - last.x, now.y - last.y)).toBeLessThan(40)
        last = now
      }
      expect(one.goes).toBe(false)
      expect(last.y).toBeLessThan(wall.y - 10)
    })

    it('stays where it is when nothing lies on it, and takes what room there is where there is little', () => {
      const one = near()
      const before = onScreen(one, note, wide, low)
      one.uncover(note, 0.02, [{ x: 12, y: 300, w: 809, h: 60 }], true)
      expect(onScreen(one, note, wide, low)).toEqual(before)
      // Free is only a strip of 40 pixels above.
      one.uncover(note, 0.2, [{ x: 0, y: 40, w: wide, h: low }], true)
      const { y } = onScreen(one, note, wide, low)
      expect(y).toBeGreaterThan(10)
      expect(y).toBeLessThan(30)
    })
  })
})
