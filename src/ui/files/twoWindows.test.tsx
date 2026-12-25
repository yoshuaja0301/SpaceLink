/** A folder that is on its way in one window, with the same vault open in another: each has modules of its own. */
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import { files } from '../packs/files'

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The locks of the browser: what is held stays so for as long as its window is open. */
const held: string[] = []

beforeEach(() => {
  localStorage.clear()
  held.length = 0
  const locks = {
    request: (name: string) => (held.push(name), new Promise(() => {})),
    query: () => Promise.resolve({ held: held.map((name) => ({ name })) }),
  }
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { locks }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('is taken up by the other window once the first has gone to another vault, though that one stays open', async () => {
  const seed = { ...Object.fromEntries(Array.from({ length: 8 }, (_, nth) => [`Books/b${nth}.md`, 'b'])), 'Shelf/x.md': 'x', 'hub.md': '[[Books/b0]]' }
  const vault = createMemoryVault(seed, { name: 'Shared' })
  const rename = vault.rename.bind(vault)
  vault.rename = async (from, to) => (await pause(100), rename(from, to))

  vi.resetModules()
  const [first, { moveInto }] = [(await import('../../state/store')).useAppStore, await import('./folders')]
  expect(first).not.toBe(useAppStore)
  await first.getState().openVault(vault)
  const moving = moveInto('Books', 'Shelf', true)
  await pause(250)
  expect(held).toHaveLength(1)

  // While it is at it, nobody else is.
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000)
  await act(() => useAppStore.getState().openVault(createMemoryVault({ 'hub.md': '[[Books/b0]]', 'Shelf/Books/b0.md': 'b' }, { name: 'Shared' })))
  render(createElement(files.background!))
  await act(() => pause(300))
  expect(useAppStore.getState().notes.get('hub.md')?.content).toBe('[[Books/b0]]')

  await first.getState().openVault(createMemoryVault({ 'a.md': 'a' }, { name: 'Elsewhere' }))
  expect(await moving).toBe(false)
  cleanup()
  await act(() => useAppStore.getState().openVault(vault))
  render(createElement(files.background!))
  await vi.waitFor(async () => expect(await vault.read('hub.md')).toBe('[[Shelf/Books/b0]]'), { timeout: 3_000 })
})
