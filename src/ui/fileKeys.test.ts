/** The key of a file, through every rename it can meet. */
import { beforeEach, expect, it } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { keyOf, nameOfKey } from './fileKeys'

let vault: VaultAdapter
beforeEach(async () => {
  vault = createMemoryVault({ 'A.md': 'a', 'Books.base': 'views: []\n' })
  await useAppStore.getState().openVault(vault)
})
/** As it is heard from another device. */
async function renamed(from: string, to: string): Promise<void> {
  await vault.rename(from, to)
  await useAppStore.getState().applyVaultChange({ type: 'rename', from, to })
}

it.each([['A.md', 'B.md', 'C.md'], ['Books.base', 'Read.base', 'Old.base']])('stays with %s, and another file of the old name gets one of its own', async (first, second, third) => {
  const key = keyOf(first)
  await renamed(first, second)
  expect(keyOf(second)).toBe(key)
  expect(keyOf(first)).not.toBe(key)
  expect(nameOfKey(keyOf(first))).toBe(first)
  await renamed(second, third)
  expect(keyOf(third)).toBe(key)
  expect(nameOfKey(key)).toBe(third)
  // And back to where it began.
  await renamed(third, first)
  expect(keyOf(first)).toBe(key)
  expect(new Set([first, second, third].map(keyOf)).size).toBe(3)
})
