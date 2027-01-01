/** The folders that were put somewhere by hand: what is kept of them, and for how long. */
import { beforeEach, expect, it, vi } from 'vitest'

import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import { freeFolders, hearFolders, putFolder, putFolders } from './folders'

const NAMES = ['vault']
const all = () => true
beforeEach(() => localStorage.clear())

it('are kept for each vault, the last one that was moved last', () => {
  putFolder(NAMES, 'Work', [1, 0.123456, -2], all)
  putFolder(NAMES, 'Home', [0, 0, 0], all)
  putFolder(NAMES, 'Work', [0.5, 0, 0], all)
  expect(putFolders(NAMES)).toEqual([{ key: 'Home', at: [0, 0, 0] }, { key: 'Work', at: [0.5, 0, 0] }])
  expect(putFolders(['another'])).toEqual([])
  // As numbers, and none of them longer than it has to be.
  putFolder(NAMES, 'Work', [1, 0.123456, -2], all)
  expect(loadVaultList('brainFolders', NAMES)).toEqual(['["Home",0,0,0]', '["Work",1,0.1235,-2]'])
})

it('go back one by one, or all of them', () => {
  for (const key of ['A', 'B', 'C']) putFolder(NAMES, key, [1, 1, 1], all)
  expect(putFolder(NAMES, 'B', null, all).map(({ key }) => key)).toEqual(['A', 'C'])
  expect(freeFolders(NAMES)).toEqual([])
  expect(putFolders(NAMES)).toEqual([])
})

it('that are gone are forgotten as soon as something is kept again, and never more than forty are kept', () => {
  for (let i = 0; i < 50; i++) putFolder(NAMES, `Folder ${i}`, [i, 0, 0], all)
  expect(putFolders(NAMES).map(({ key }) => key)).toEqual(Array.from({ length: 40 }, (_, i) => `Folder ${i + 10}`))
  putFolder(NAMES, 'Folder 49', [9, 0, 0], (key) => key === 'Folder 48')
  expect(putFolders(NAMES).map(({ key }) => key)).toEqual(['Folder 48', 'Folder 49'])
})

it('and what somebody changed by hand into nonsense counts as nothing', () => {
  saveVaultList('brainFolders', NAMES, ['nonsense', '{}', '["A",1,2]', '["B",1,"2",3]', '[5,1,2,3]', '["C",1,2,null]', '["D",1,2,3]', 'null'])
  expect(putFolders(NAMES)).toEqual([{ key: 'D', at: [1, 2, 3] }])
})

it('are remembered as long as the page is open where nothing can be stored, and stored again when that is possible', () => {
  putFolder(NAMES, 'Work', [1, 0, 0], all)
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('QuotaExceededError')
  })
  try {
    putFolder(NAMES, 'Home', [2, 0, 0], all)
    expect(putFolder(NAMES, 'Ideas', [3, 0, 0], all).map(({ key }) => key)).toEqual(['Work', 'Home', 'Ideas'])
    // Also for the next tab of the view, and for no other vault.
    expect([putFolders(NAMES).length, putFolders(['another'])]).toEqual([3, []])
  } finally {
    full.mockRestore()
  }
  putFolder(NAMES, 'Home', null, all)
  expect(loadVaultList('brainFolders', NAMES)).toEqual(['["Work",1,0,0]', '["Ideas",3,0,0]'])
})

it('stay where they are when they are put nowhere', () => {
  putFolder(NAMES, 'Work', [1, 0, 0], all)
  for (const at of [[NaN, 0, 0], [0, Infinity, 0]] as [number, number, number][]) expect(putFolder(NAMES, 'Work', at, all)).toEqual([{ key: 'Work', at: [1, 0, 0] }])
})

it('are told to every picture that shows them, in this window and in others, for as long as it is there', () => {
  const [one, other] = [vi.fn(), vi.fn()]
  const [end, endOther] = [hearFolders(one), hearFolders(other)]
  putFolder(NAMES, 'Work', [1, 0, 0], all)
  freeFolders(NAMES)
  expect([one.mock.calls.length, other.mock.calls.length]).toEqual([2, 2])
  end()
  // What another window wrote. All of it is gone where the key is null.
  for (const key of ['spacelink.brainFolders@vault', null, 'spacelink.starred@vault']) window.dispatchEvent(new StorageEvent('storage', { key }))
  endOther()
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
  putFolder(NAMES, 'Work', [1, 0, 0], all)
  expect([one.mock.calls.length, other.mock.calls.length]).toEqual([2, 4])
})
