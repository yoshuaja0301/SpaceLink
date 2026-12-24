import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { mergeCanvas } from '../../core/canvas/merge'
import { modelOf } from '../../core/canvas/testing'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { documentAt, openDocument, saveDocument, setDocumentText } from '../../state/documents'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { mergeNotes, planMerge } from '../composeNotes'
import { canvas } from '../packs/canvas'
import { followMoves } from './followMoves'
import { isLocked, setLocked } from './lock'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const of = (...files: string[]): string =>
  JSON.stringify({ nodes: files.map((file, at) => ({ id: `n${at}`, type: 'file', file, x: at * 300, y: 0, width: 200, height: 100 })), edges: [] })
/** A canvas with a card for each text. */
const texts = (...all: string[]): string =>
  JSON.stringify({ nodes: all.map((text, at) => ({ id: `t${at}`, type: 'text', text, x: at * 300, y: 0, width: 200, height: 100 })), edges: [] })
const textsIn = (text: string): unknown[] => modelOf(text).nodes.map((node) => node.text)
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

/** Let the pack hear of what is moved, as in the app. */
async function moved(run: () => Promise<unknown>, canvasPath: string, vault: VaultAdapter, expected: unknown[]): Promise<void> {
  render(createElement(canvas.background!))
  await act(async () => void (await run()))
  await vi.waitFor(async () => expect(textsIn(await vault.read(canvasPath))).toEqual(expected), 4000)
}

it('changes the links in the texts of the cards as those of a note', async () => {
  const vault = await vaultOf({
    'Plan.md': '# Plan', 'In/Other.md': 'x', 'pic.png': 'x',
    'One.canvas': texts('See [[Plan#Goals|the plan]] and ![[Plan]], not `[[Plan]]`', '[[Other]]'),
  })
  await moved(() => store().renameNote('Plan.md', 'In/Launch.md'), 'One.canvas', vault, [
    'See [[Launch#Goals|the plan]] and ![[Launch]], not `[[Plan]]`', '[[Other]]',
  ])
  expect(store().toasts).toEqual([])
})

it('changes them in one round for a folder of 200 files', async () => {
  const files = Object.fromEntries(Array.from({ length: 200 }, (_, at) => [`Old/${at}.md`, 'x']))
  const vault = await vaultOf({ ...files, 'Plan.canvas': texts(...Array.from({ length: 200 }, (_, at) => `[[Old/${at}]]`)) })
  const write = vi.spyOn(vault, 'write')
  await moved(
    async () => {
      for (const path of Object.keys(files)) await store().renameNote(path, path.replace('Old/', 'New/'))
    },
    'Plan.canvas', vault, Array.from({ length: 200 }, (_, at) => `[[New/${at}]]`),
  )
  expect(write.mock.calls.filter(([path]) => path === 'Plan.canvas')).toHaveLength(1)
})

it('changes them in a canvas that is open with unsaved cards', async () => {
  const vault = await vaultOf({ 'Plan.md': 'x', 'One.canvas': texts('[[Plan]]') })
  const release = openDocument('One.canvas', mergeCanvas)
  await saveDocument('One.canvas')
  setDocumentText('One.canvas', texts('[[Plan]]', 'New [[Plan]]'))
  await moved(() => store().renameNote('Plan.md', 'Launch.md'), 'One.canvas', vault, ['[[Launch]]', 'New [[Launch]]'])
  release()
})

it('leaves them in a canvas nobody here may change, and says so', async () => {
  const text = texts('[[Plan]]')
  const vault = await vaultOf({ 'Plan.md': 'x', 'Work/One.canvas': text, 'Two.canvas': text }, { accessOf: (path) => (path.startsWith('Work/') ? 'read' : 'write') })
  await moved(() => store().renameNote('Plan.md', 'Launch.md'), 'Two.canvas', vault, ['[[Launch]]'])
  expect(await vault.read('Work/One.canvas')).toBe(text)
  expect(store().toasts.map((toast) => toast.message)).toContain('1 canvas you are not allowed to change still shows Plan.')
})

it('leads to the note that another was joined to', async () => {
  const vault = await vaultOf({ 'Plan.md': 'x', 'Launch.md': 'y', 'One.canvas': texts('[[Plan]] [[Launch]]') })
  const merge = { from: 'Plan.md', target: { path: 'Launch.md' }, where: 'end' as const }
  await moved(() => mergeNotes(merge, planMerge(merge)!, {}), 'One.canvas', vault, ['[[Launch]] [[Launch]]'])
})

it('writes out what would lead elsewhere once the canvas itself is moved', async () => {
  const vault = await vaultOf({ 'Plan.md': 'x', 'In/Plan.md': 'y', 'In/One.canvas': texts('[[Plan]]') })
  await moved(() => store().renameFile('In/One.canvas', 'One.canvas'), 'One.canvas', vault, ['[[In/Plan]]'])
})
