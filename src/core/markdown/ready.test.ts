import { describe, expect, it, vi } from 'vitest'

import { onPartReady, partReady, partsReady } from './ready'

describe('what a page waits for', () => {
  it('is told to everyone who listens, and counted for who came late', () => {
    const [first, second] = [vi.fn(), vi.fn()]
    const before = partsReady()
    const end = onPartReady(first)
    onPartReady(second)
    partReady()
    end()
    partReady()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
    expect(partsReady()).toBe(before + 2)
  })

  it('lets one end itself while the others are told', () => {
    const end = onPartReady(() => end())
    const next = vi.fn()
    onPartReady(next)
    partReady()
    expect(next).toHaveBeenCalledTimes(1)
  })
})
