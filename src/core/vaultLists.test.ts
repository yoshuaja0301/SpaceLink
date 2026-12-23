import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { adoptRenamedStorage } from './renamedStorage'
import { adoptSharedLists, firstTime, loadVaultList, namesOf, saveVaultList } from './vaultLists'
import { createMemoryVault } from './vault/memoryVault'
import { createRemoteVault } from './vault/remoteVault'

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

/** A vault on a sync server; `id` as the server gives it, which it cannot on every disk. */
async function remote(url: string, email?: string, id?: string): ReturnType<typeof createRemoteVault> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (asked: string) =>
      Response.json(asked.endsWith('/api/health') ? { service: 'spacelink' } : { name: 'Notes', ...(id ? { id } : {}) }),
    ),
  )
  return createRemoteVault({ url, token: 'secret-token', ...(email ? { email } : {}) })
}

describe('whose lists they are', () => {
  it('two people on one server each have their own, on one folder as well', async () => {
    const names = [
      namesOf(await remote('http://pc:4899', 'anna@example.com', 'folder-1')),
      namesOf(await remote('http://pc:4899', 'ben@example.com', 'folder-1')),
      namesOf(await remote('http://pc:4899', 'cleo@example.com')),
      namesOf(await remote('http://pc:4899', undefined, 'folder-1')),
    ].flat()
    expect(new Set(names).size).toBe(names.length)
    expect(names.join()).not.toContain('secret-token')
  })

  it('an account keeps its lists at another address, and when its folder is replaced', async () => {
    const atHome = await remote('http://192.168.1.20:4899', 'Anna@Example.com', 'folder-1')
    saveVaultList('starred', namesOf(atHome), ['Home.md'])
    const away = await remote('https://pc.example.ts.net', 'anna@example.com', 'folder-1')
    expect(loadVaultList('starred', namesOf(away))).toEqual(['Home.md'])
    const restored = await remote('http://192.168.1.20:4899', 'anna@example.com', 'folder-2')
    expect(loadVaultList('starred', namesOf(restored))).toEqual(['Home.md'])
  })

  it('goes by the address where the server gives no id, and by kind and name on this device', async () => {
    const one = namesOf(await remote('http://one:4899'))
    expect(one).not.toEqual(namesOf(await remote('http://two:4899')))
    expect(one).toEqual(namesOf(await remote('http://one:4899')))
    expect(namesOf(createMemoryVault({}, { name: 'A' }))).not.toEqual(namesOf(createMemoryVault({}, { name: 'B' })))
  })
})

describe('the lists every vault used to share', () => {
  it('go to one vault, once, and do not come back from the settings of the old name', () => {
    localStorage.setItem('spacefore.starred', '["Home.md"]')
    localStorage.setItem('spacefore.recentSearches', '["zettel"]')
    adoptRenamedStorage()
    saveVaultList('starred', ['anna'], ['Own.md'])

    adoptSharedLists(['anna'])
    expect(loadVaultList('starred', ['anna'])).toEqual(['Own.md', 'Home.md'])
    expect(loadVaultList('recentSearches', ['anna'])).toEqual(['zettel'])

    // The next start copies what is missing under the new name.
    adoptRenamedStorage()
    adoptSharedLists(['ben'])
    expect(loadVaultList('starred', ['ben'])).toEqual([])
    expect(loadVaultList('recentSearches', ['ben'])).toEqual([])
  })

  it('stay where they are when the browser will not store them anew', () => {
    localStorage.setItem('spacelink.starred', '["Home.md"]')
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    adoptSharedLists(['anna'])
    full.mockRestore()
    expect(localStorage.getItem('spacelink.starred')).toBe('["Home.md"]')
  })
})

it('a list emptied under one name is not looked for under another', () => {
  saveVaultList('starred', ['by-address'], ['Old.md'])
  saveVaultList('starred', ['by-id'], ['New.md'])
  saveVaultList('starred', ['by-id'], [])
  expect(loadVaultList('starred', ['by-id', 'by-address'])).toEqual([])
  // And a vault that never had one leaves nothing in storage.
  saveVaultList('recentSearches', ['by-id'], [])
  expect(localStorage.getItem('spacelink.recentSearches@by-id')).toBeNull()
})

it('the review, the reminders and the weekly note have a list of their own, never shared', () => {
  localStorage.setItem('spacelink.reviewSeen', '["old"]')
  saveVaultList('tasksReminded', ['anna'], ['Plan.md#1'])
  saveVaultList('weekWritten', ['anna'], ['2026-W52'])
  adoptSharedLists(['anna'])
  expect(loadVaultList('reviewSeen', ['anna'])).toEqual([])
  expect(loadVaultList('tasksReminded', ['anna'])).toEqual(['Plan.md#1'])
  expect(loadVaultList('weekWritten', ['ben'])).toEqual([])
})

describe('what is done once on a device', () => {
  it('is new the first time only, for each vault by itself', () => {
    expect(firstTime('tasksReminded', ['anna'], ['A', 'B', 'A'], 500)).toEqual(['A', 'B'])
    expect(firstTime('tasksReminded', ['anna'], ['B', 'C'], 500)).toEqual(['C'])
    expect(firstTime('tasksReminded', ['anna'], ['A', 'B', 'C'], 500)).toEqual([])
    expect(firstTime('tasksReminded', ['ben'], ['A'], 500)).toEqual(['A'])
  })

  it('counts what another tab has done meanwhile', () => {
    firstTime('tasksReminded', ['anna'], ['A'], 500)
    localStorage.setItem('spacelink.tasksReminded@anna', '["A","B"]')
    expect(firstTime('tasksReminded', ['anna'], ['B', 'C'], 500)).toEqual(['C'])
    expect(loadVaultList('tasksReminded', ['anna'])).toEqual(['A', 'B', 'C'])
  })

  it('keeps the newest, and one still asked for is not old', () => {
    firstTime('tasksReminded', ['anna'], ['A', 'B', 'C'], 3)
    expect(firstTime('tasksReminded', ['anna'], ['A', 'D'], 3)).toEqual(['D'])
    expect(loadVaultList('tasksReminded', ['anna'])).toEqual(['C', 'A', 'D'])
  })

  it('lasts as long as the page when the browser stores nothing', () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(firstTime('tasksReminded', ['private'], ['A'], 500)).toEqual(['A'])
    expect(firstTime('tasksReminded', ['private'], ['A', 'B'], 500)).toEqual(['B'])
    full.mockRestore()
    expect(firstTime('tasksReminded', ['private'], ['A', 'B', 'C'], 500)).toEqual(['C'])
    expect(loadVaultList('tasksReminded', ['private'])).toEqual(['A', 'B', 'C'])
  })
})
