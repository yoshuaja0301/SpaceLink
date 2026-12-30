import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useMedia } from './useMedia'

afterEach(() => vi.unstubAllGlobals())

it('says whether it holds, now and when that changes, and stops listening', () => {
  const listeners = new Set<() => void>()
  const media = { matches: false, addEventListener: (_: string, tell: () => void) => listeners.add(tell), removeEventListener: (_: string, tell: () => void) => listeners.delete(tell) }
  vi.stubGlobal('matchMedia', () => media)
  const { result, unmount } = renderHook(() => useMedia('(pointer: coarse)'))
  expect(result.current).toBe(false)
  act(() => {
    media.matches = true
    for (const tell of listeners) tell()
  })
  expect(result.current).toBe(true)
  unmount()
  expect(listeners.size).toBe(0)
})
