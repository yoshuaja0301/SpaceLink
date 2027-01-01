/** What a hand does to the neurons. */
import { beforeEach, describe, expect, it } from 'vitest'

import { MOST_PULLS, SWINGS } from '../../core/brain/pull'
import { Hand } from './hand'

let hand: Hand
let time = 0
/** Where a place is now that is `x`, `y` when nothing pulls at it. */
const at = (x: number, y: number): number[] => {
  const to = [x, y, 0]
  hand.bend(to)
  return to
}
const pass = (seconds: number, still = false) => {
  for (let t = 0; t < seconds - 1e-9; t += 0.02) hand.advance(0.02, (time += 0.02), still)
}
beforeEach(() => {
  hand = new Hand()
  time = 100
})

describe('a neuron in the hand', () => {
  it('goes where the hand goes, stays there while it is held, and what is near comes a part of the way', () => {
    hand.takeNote(3, [1, 1, 0], 0.02, time)
    expect([hand.holds, hand.cell]).toEqual(['note', 3])
    hand.pull([0.3, 0, 0], time)
    hand.pull([0.2, -0.1, 0], time)
    const held = at(1, 1)
    expect([held[0]! - 1.5, held[1]! - 0.9].every((one) => Math.abs(one) < 1e-6)).toBe(true)
    pass(3)
    expect(at(1, 1)).toEqual(held)
    const near = at(1.1, 1)[0]! - 1.1
    expect(near).toBeGreaterThan(0.1)
    expect(near).toBeLessThan(0.45)
    expect(at(4, 1)).toEqual([4, 1, 0])
  })

  it('swings back when it is let go: over its place and back again, softer each time, and after 0.9 seconds it rests', () => {
    hand.takeNote(3, [0, 0, 0], 0.02, time)
    hand.pull([0.5, 0, 0], time)
    expect(hand.letGo(time, false)).toBe(null)
    expect([hand.holds, hand.cell, hand.swings]).toEqual([null, -1, true])
    const ways: number[] = []
    for (let t = 0; t < SWINGS + 0.1; t += 0.02) {
      hand.advance(0.02, (time += 0.02), false)
      ways.push(at(0, 0)[0]!)
    }
    expect(Math.abs(ways[0]!)).toBeGreaterThan(0.35)
    // How often it goes through its place.
    const turns = ways.filter((one, i) => i > 0 && one * ways[i - 1]! < 0).length
    expect(turns).toBeGreaterThanOrEqual(2)
    expect(turns).toBeLessThanOrEqual(5)
    expect(Math.max(...ways.slice(Math.round(ways.length / 2)).map(Math.abs))).toBeLessThan(0.1)
    expect([at(0, 0), hand.count, hand.swings]).toEqual([[0, 0, 0], 0, false])
    expect(hand.advance(0.02, time, false)).toBe(false)
  })

  it('is back at once where nothing is to swing', () => {
    hand.takeNote(3, [0, 0, 0], 0.02, time)
    hand.pull([0.5, 0, 0], time)
    hand.letGo(time, true)
    expect(at(0, 0)).toEqual([0, 0, 0])
    expect(hand.swings).toBe(false)
  })

  it('is caught where it is when it still swings', () => {
    hand.takeNote(3, [0, 0, 0], 0.02, time)
    hand.pull([0.5, 0, 0], time)
    hand.letGo(time, false)
    pass(0.06)
    const [before] = at(0, 0)
    hand.takeNote(3, [0, 0, 0], 0.02, time)
    expect(at(0, 0)[0]).toBeCloseTo(before!, 5)
    pass(2)
    expect(at(0, 0)[0]).toBeCloseTo(before!, 5)
    expect(hand.count).toBe(1)
  })

  it('and three others may still swing, and something may lean: that is all the pictures have room for', () => {
    for (let i = 0; i < 8; i++) {
      hand.takeNote(i, [i * 9, 0, 0], 0.02, time)
      hand.pull([0, 0.4, 0], time)
      hand.letGo(time, false)
    }
    hand.lean([0, 50, 0], 0.2)
    hand.takeNote(8, [72, 0, 0], 0.02, time)
    hand.pull([0, 0.4, 0], time)
    pass(0.02)
    expect(hand.count).toBe(MOST_PULLS)
    expect(at(72, 0)[1]).toBeCloseTo(0.4, 5)
    // The one that was let go last has not lost its swing, the first one has.
    expect(at(63, 0)[1]).toBeGreaterThan(0.2)
    expect(at(0, 0)[1]).toBe(0)
  })

  it('keeps its cell when another network came, wherever that is in its list', () => {
    hand.takeNote(3, [0, 0, 0], 0.02, time)
    hand.pull([0.5, 0, 0], time)
    hand.letGo(time, false)
    hand.arrive(new Map([[3, 7]]))
    pass(0.06)
    hand.takeNote(7, [0, 0, 0], 0.02, time)
    expect(hand.count).toBe(1)
  })
})

describe('a folder in the hand', () => {
  it('goes where the hand goes and stays there, until another network has it there', () => {
    hand.takeFolder('Work')
    expect([hand.holds, hand.cell]).toEqual(['folder', -1])
    hand.pull([0.3, 0, 0], time)
    hand.pull([0.3, 0.5, 0], time)
    expect(hand.folders.get('Work')).toEqual([0.6, 0.5, 0])
    // It bends nothing.
    expect(at(0, 0)).toEqual([0, 0, 0])
    expect(hand.letGo(time, false)).toBe('Work')
    pass(2)
    expect(hand.folders.get('Work')).toEqual([0.6, 0.5, 0])
    hand.arrive(new Map())
    expect(hand.folders.size).toBe(0)
  })

  it('was not moved when it was only taken', () => {
    hand.takeFolder('Work')
    expect(hand.letGo(time, false)).toBe(null)
    expect(hand.holds).toBe(null)
  })

  it('was not moved either when it was taken once more and stayed where it was put', () => {
    hand.takeFolder('Work')
    hand.pull([0.6, 0, 0], time)
    hand.letGo(time, false)
    hand.takeFolder('Work')
    expect(hand.letGo(time, false)).toBe(null)
    expect(hand.folders.get('Work')).toEqual([0.6, 0, 0])
  })

  it('goes back to where it was taken when it was not meant, softly, or at once where nothing is to move', () => {
    hand.takeFolder('Work')
    hand.pull([0.6, 0, 0], time)
    expect(hand.letGo(time, false, false)).toBe(null)
    pass(0.1)
    const [way] = hand.folders.get('Work')!
    expect(way).toBeGreaterThan(0.1)
    expect(way).toBeLessThan(0.6)
    pass(1)
    expect([hand.folders.size, hand.swings]).toEqual([0, false])
    // Where it had been put before.
    hand.takeFolder('Work')
    hand.pull([0.2, 0, 0], time)
    hand.letGo(time, false)
    hand.takeFolder('Work')
    hand.pull([0.5, 0, 0], time)
    hand.letGo(time, true, false)
    pass(0.02, true)
    expect(hand.folders.get('Work')).toEqual([0.2, 0, 0])
  })
})

describe('what is near the pointer', () => {
  it('leans towards it, softly, and goes back when it has gone', () => {
    hand.lean([0, 0, 0], 1)
    pass(0.02)
    const first = 0.2 - at(0.2, 0)[0]!
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(0.02)
    pass(1.5)
    const all = 0.2 - at(0.2, 0)[0]!
    expect(all).toBeGreaterThan(0.05)
    // Never over the pointer, and what is not near does not.
    expect(all).toBeLessThan(0.1)
    expect(at(1.2, 0)[0]).toBe(1.2)
    expect(hand.swings).toBe(false)
    hand.lean(null)
    expect(hand.swings).toBe(true)
    pass(2)
    expect([at(0.2, 0), hand.count, hand.swings]).toEqual([[0.2, 0, 0], 0, false])
  })

  it('goes on with it once it has leaned all the way, and rests as long as it does', () => {
    hand.lean([0, 0, 0], 1)
    pass(2)
    expect(at(0.2, 0)[0]).toBeLessThan(0.2)
    // The same place, but for the little by which all of it floats.
    hand.lean([0.001, 0, 0.002], 1)
    expect(hand.advance(0.02, (time += 0.02), false)).toBe(false)
    hand.lean([0.4, 0, 0], 1)
    expect(hand.advance(0.02, (time += 0.02), false)).toBe(true)
    expect(at(0.2, 0)[0]).toBeGreaterThan(0.2)
    expect(hand.advance(0.02, (time += 0.02), false)).toBe(false)
  })
})
