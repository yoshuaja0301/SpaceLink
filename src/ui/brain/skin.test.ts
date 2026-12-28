/** The colours of the skin. */
import { expect, it } from 'vitest'

import { NO_REGION, PART } from '../../core/brain/known'
import type { Colour } from './picture'
import { skinOf } from './skin'
import { testShape } from './testing'

const RED: Colour = [1, 0, 0]
const BLUE: Colour = [0, 0, 1]
const BASE: Colour = [0.5, 0.5, 0.5]

it('each region has its colour, what belongs to none has the base, and where two meet they run into each other', () => {
  const shape = testShape()
  const side = (i: number) => shape.at[i * 3 + 2]!
  const skin = Uint8Array.from({ length: shape.count }, (_, i) => (shape.part[i] === PART.stem ? NO_REGION : side(i) > 0 ? 0 : 1))
  const out = skinOf(shape, skin, [RED, BLUE], BASE)
  const kinds = { red: 0, blue: 0, between: 0 }
  for (let i = 0; i < shape.count; i++) {
    const [r, g, b, a] = out.subarray(i * 4, i * 4 + 4) as unknown as [number, number, number, number]
    expect(a).toBe(255)
    if (shape.part[i] === PART.stem) continue
    if (Math.abs(side(i)) > 0.3) expect(side(i) > 0 ? r > b : b > r).toBe(true)
    if (r > 250) kinds.red++
    else if (b > 250) kinds.blue++
    else if (r > 25 && b > 25 && g < 40) kinds.between++
  }
  expect(kinds.red).toBeGreaterThan(200)
  expect(kinds.blue).toBeGreaterThan(200)
  expect(kinds.between).toBeGreaterThan(20)
})

it('a region without a colour gets the base, and nothing is left without one', () => {
  const shape = testShape()
  const out = skinOf(shape, new Uint8Array(shape.count).fill(3), [RED], BASE)
  expect(new Set(out)).toEqual(new Set([128, 255]))
})
