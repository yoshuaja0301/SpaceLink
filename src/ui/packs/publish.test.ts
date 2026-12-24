/** The ways to a website: the menu of a folder, and a command for the folder in front. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import { WEBSITE_EVENT } from '../ask'
import { publish } from './publish'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const asked = vi.fn((event: Event) => (event as CustomEvent).detail as unknown)

beforeEach(() => {
  useAppStore.setState(PRISTINE, true)
  asked.mockClear()
  window.addEventListener(WEBSITE_EVENT, asked)
})
afterEach(() => window.removeEventListener(WEBSITE_EVENT, asked))

it('takes the folder of what is in front', async () => {
  const [command] = publish.commands!({} as never)
  expect(command!.enabled!()).toBe(false)
  await store().openVault(createMemoryVault({ 'Top.md': '', 'Garden/Sub/A.md': '' }, { writable: false }))
  // Nothing in the vault is changed by it, so one that is read-only will do.
  expect(command!.enabled!()).toBe(true)
  for (const [go, folder] of [
    [() => store().openPath('Garden/Sub/A.md'), 'Garden/Sub'],
    [() => store().openTable('Garden'), 'Garden'],
    [() => store().openPath('Top.md'), ''],
  ] as const) {
    go()
    void command!.run()
    expect(asked).toHaveLastReturnedWith({ folder })
  }
})

it('is in the menu of a folder', () => {
  const [item] = publish.folderMenu!({ path: 'Garden' } as never)
  expect(item!.label).toBe('Make a website of this folder…')
  item!.onSelect!()
  expect(asked).toHaveLastReturnedWith({ folder: 'Garden' })
})
