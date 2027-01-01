/** The places of a cell, and which note gets which. */
import { describe, expect, it } from 'vitest'

import { SLOTS, lobesOf, placeIn, slotAt, slotsFor } from './cell'

const names = (count: number, folder = 'A'): string[] => Array.from({ length: count }, (_, i) => `${folder}/Note ${i}.md`)

describe('the places of a cell', () => {
  it('fill it evenly, however many of the first are used', () => {
    for (const count of [16, 100, 1000]) {
      // In each eighth of the ball there are about as many.
      const parts = new Uint32Array(8)
      const at = [0, 0, 0, 0]
      for (let slot = 0; slot < count; slot++) {
        slotAt(slot, at)
        expect(Math.hypot(at[0]!, at[1]!, at[2]!)).toBeCloseTo(1, 6)
        expect(at[3]).toBeGreaterThanOrEqual(0.3)
        expect(at[3]).toBeLessThanOrEqual(1)
        parts[(at[0]! > 0 ? 1 : 0) + (at[1]! > 0 ? 2 : 0) + (at[2]! > 0 ? 4 : 0)]!++
      }
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(Math.max(3, count / 40))
    }
  })

  it('are nowhere before the body, and nowhere far outside', () => {
    for (const isMemory of [false, true]) {
      const lobes = lobesOf('Work')
      for (let slot = 0; slot < 2000; slot++) {
        const [x, y, z] = placeIn(slot, lobes, isMemory)
        expect(Math.hypot(x, y)).toBeGreaterThan(0.2)
        expect(Math.hypot(x, y, z)).toBeLessThan(1.1)
      }
    }
  })
})

describe('which note gets which', () => {
  it('is one for each', () => {
    for (const count of [1, 5, 300, 5000]) expect(new Set(slotsFor(names(count))).size).toBe(count)
  })

  it('does not change for those that are there when others come', () => {
    for (const [count, more] of [[3, 3], [10, 5], [30, 10]] as const) {
      const [before, after] = [slotsFor(names(count)), slotsFor([...names(count), ...names(more, 'A/New')])]
      expect([...before].filter((slot, i) => slot !== after[i]).length).toBeLessThanOrEqual(2)
    }
  })

  it('ends even where there are more notes than places', () => {
    const slots = slotsFor(names(SLOTS + 500))
    expect(new Set(slots).size).toBe(SLOTS)
    expect(slots.every((slot) => slot < SLOTS)).toBe(true)
  })
})
