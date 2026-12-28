/** What the small programs of the card make of light, worked out with their own numbers. */
import { describe, expect, it } from 'vitest'

import { NERVE_F, neuronV, SELF } from './shaders'
import { bodyOf, ease, mix } from './view'

/** The two factors of the glow in a line of a program: what is there without it, and what it adds. */
const factors = (line: string): [number, number][] => [...line.matchAll(/\((\d*\.\d*) \+ (\d*\.\d*) \* glow\)/g)].map(([, own, more]) => [Number(own), Number(more)])

describe('the light', () => {
  it('that goes slowly along the links between folders is only a breath, and no spark', () => {
    const [seen, colour] = factors(NERVE_F) as [[number, number], [number, number]]
    // A spark is much brighter than what it runs along. This never becomes brighter than a fibre is without it.
    for (const [own, more] of [seen, colour]) {
      expect(own + more).toBeLessThan(1.1)
      expect(more / own).toBeLessThan(0.5)
    }
  })

  it('of something that happened is seen through the brain, and what is dark behind it stays quiet', () => {
    // It is a line that means the same here as it does there.
    const line = neuronV().split('\n').find((one) => one.includes('behind > .5'))!
    const behind = (glow: number) => new Function('behind', 'glow', 'seen', 'mix', `${line}; return { seen, glow }`)(1, glow, 1, mix) as { seen: number; glow: number }
    expect(behind(1).seen).toBeGreaterThan(0.7)
    expect(behind(1).glow).toBeGreaterThan(0.7)
    // Not as much as on this side.
    expect(behind(1).glow).toBeLessThan(0.9)
    expect(behind(0).seen).toBeLessThan(0.35)
  })
})

it('a neuron is as large for what is drawn over it as it is for the card', () => {
  const line = SELF.split('\n').find((one) => one.includes('s *= dense /'))!
  const size = new Function('s', 'dense', 'max', 'mix', 'smoothstep', `${line}; return s`) as (...of: unknown[]) => number
  let before = 0
  for (const dense of [1, 2]) {
    before = 0
    for (let s = 1; s < 400; s *= 1.2) {
      expect(size(s, dense, Math.max, mix, ease)).toBeCloseTo(bodyOf(s) * dense, 5)
      // The nearer, the larger, and never so large that it fills the picture.
      expect(bodyOf(s)).toBeGreaterThan(before)
      before = bodyOf(s)
    }
    expect(before).toBeLessThan(100)
  }
})
