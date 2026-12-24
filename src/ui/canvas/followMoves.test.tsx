import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { mergeCanvas } from '../../core/canvas/merge'
import { modelOf } from '../../core/canvas/testing'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { documentAt, openDocument, saveDocument, setDocumentText } from '../../state/documents'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { canvas } from '../packs/canvas'
import { followMoves } from './followMoves'
import { isLocked, setLocked } from './lock'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const of = (...files: string[]): string =>
  JSON.stringify({ nodes: files.map((file, at) => ({ id: `n${at}`, type: 'file', file, x: at * 300, y: 0, width: 200, height: 100 })), edges: [] })
const filesIn = (text: string): unknown[] => modelOf(text).nodes.map((node) => node.file)

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function vaultOf(files: Record<string, string>, more: Partial<VaultAdapter> = {}): Promise<VaultAdapter> {
  const vault = Object.assign(createMemoryVault(files), more)
  await store().openVault(vault)
  return vault
}

it('changes the cards of every canvas that shows the file, in the order it was moved', async () => {
  const untouched = '{ "nodes": [] , "mine": 1 }'
  const vault = await vaultOf({ 'a.md': 'x', 'One.canvas': of('a.md', 'b.md'), 'In/Two.canvas': of('a.md'), 'Three.canvas': untouched, 'Bad.canvas': '{"nodes": [' })
  const write = vi.spyOn(vault, 'write')
  await followMoves([{ from: 'a.md', to: 'c.md' }, { from: 'c.md', to: 'In/d.md' }])
  expect(filesIn(await vault.read('One.canvas'))).toEqual(['In/d.md', 'b.md'])
  expect(filesIn(await vault.read('In/Two.canvas'))).toEqual(['In/d.md'])
  expect(await vault.read('Three.canvas')).toBe(untouched)
  expect(write).toHaveBeenCalledTimes(2)
  expect(store().toasts).toEqual([])
})

it('keeps what is not saved yet in a canvas that is open', async () => {
  const vault = await vaultOf({ 'a.md': 'x', 'One.canvas': of('a.md') })
  const release = openDocument('One.canvas', mergeCanvas)
  await saveDocument('One.canvas')
  setDocumentText('One.canvas', of('a.md', 'new.md'))
  await followMoves([{ from: 'a.md', to: 'c.md' }])
  expect(filesIn(await vault.read('One.canvas'))).toEqual(['c.md', 'new.md'])
  expect(documentAt('One.canvas')!.dirty).toBe(false)
  release()
})

it('says which canvas could not be changed', async () => {
  const vault = await vaultOf({ 'a.md': 'x', 'Plan.canvas': of('a.md') })
  vi.spyOn(vault, 'write').mockRejectedValue(new Error('disk full'))
  await followMoves([{ from: 'a.md', to: 'c.md' }])
  expect(store().toasts.map((toast) => toast.message)).toContain('Could not update the link in "Plan.canvas".')
})

it('says how many keep the old name because they may only be read, and not of those that do not show it', async () => {
  const files = { 'a.md': 'x', 'In/b.md': 'x', 'Work/One.canvas': of('a.md', 'In/b.md'), 'Work/Two.canvas': of('a.md'), 'Work/Three.canvas': of('z.md') }
  const vault = await vaultOf(files, { accessOf: (path) => (path.startsWith('Work/') ? 'read' : 'write') })
  await followMoves([{ from: 'a.md', to: 'c.md' }])
  await followMoves([{ from: 'In/b.md', to: 'Out/b.md' }])
  await followMoves([{ from: 'a.md', to: 'c.md' }, { from: 'In/b.md', to: 'Out/b.md' }])
  expect(store().toasts.map((toast) => toast.message).filter((said) => /canvas/.test(said))).toEqual([
    '2 canvases you are not allowed to change still show a.',
    '1 canvas you are not allowed to change still shows In/b.',
    '2 canvases you are not allowed to change still show the old names.',
  ])
  expect(await vault.read('Work/Two.canvas')).toBe(files['Work/Two.canvas'])
})

it('is done once for a folder of files, and the lock goes along', async () => {
  const files = Object.fromEntries(Array.from({ length: 30 }, (_, at) => [`Old/${at}.md`, 'x']))
  const vault = await vaultOf({ ...files, 'Old/Plan.canvas': of(...Object.keys(files)) })
  setLocked('Old/Plan.canvas', true)
  render(createElement(canvas.background!))
  const write = vi.spyOn(vault, 'write')
  await act(async () => {
    // As the file list does it, one after the other.
    for (const path of [...Object.keys(files), 'Old/Plan.canvas']) {
      const { renameFile, renameNote } = store()
      await (path.endsWith('.md') ? renameNote : renameFile)(path, path.replace('Old/', 'New/'))
    }
  })
  await vi.waitFor(async () => expect(filesIn(await vault.read('New/Plan.canvas'))[29]).toBe('New/29.md'), 4000)
  expect(filesIn(await vault.read('New/Plan.canvas')).every((file) => String(file).startsWith('New/'))).toBe(true)
  expect(write.mock.calls.filter(([path]) => path === 'New/Plan.canvas').length).toBeLessThanOrEqual(1)
  expect([isLocked('New/Plan.canvas'), isLocked('Old/Plan.canvas')]).toEqual([true, false])
})
