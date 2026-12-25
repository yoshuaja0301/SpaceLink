import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { documentAt, openDocument, saveDocument, setDocumentText } from '../../state/documents'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { moveFolder } from '../files/folders'
import { bases } from '../packs/bases'
import { followMoves } from './followMoves'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const by = (name: string): string => `filters: author == link("${name}") # him\n`
const said = (): string[] => store().toasts.map((toast) => toast.message)

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** A vault as it is once `Frank.md` is called `Herbert.md`. */
async function vaultOf(files: Record<string, string>, more: Partial<VaultAdapter> = {}): Promise<VaultAdapter> {
  const vault = Object.assign(createMemoryVault(files), more)
  await store().openVault(vault)
  return vault
}
const MOVE = [{ from: 'Frank.md', to: 'Herbert.md', joined: false }]

it('changes every base and every block of a base that names it, and no other file', async () => {
  const vault = await vaultOf({
    'Herbert.md': 'x',
    'A.base': by('Frank'),
    'In/B.base': by('Nobody'),
    'Bad.base': 'filters: [link("Frank")\n',
    'Note.md': `link("Frank")\n\n\`\`\`base\n${by('Frank')}\`\`\`\n`,
  })
  const write = vi.spyOn(vault, 'write')
  await followMoves(MOVE, [])
  expect(await vault.read('A.base')).toBe(by('Herbert'))
  expect(await vault.read('Bad.base')).toBe('filters: [link("Frank")\n')
  expect(await vault.read('Note.md')).toBe(`link("Frank")\n\n\`\`\`base\n${by('Herbert')}\`\`\`\n`)
  expect(store().notes.get('Note.md')!.content).toContain('link("Herbert")')
  expect(write).toHaveBeenCalledTimes(2)
  expect(said()).toEqual([])
})

it('keeps what is not saved yet in a base that is open', async () => {
  const vault = await vaultOf({ 'Herbert.md': 'x', 'A.base': by('Frank') })
  const release = openDocument('A.base')
  await saveDocument('A.base')
  setDocumentText('A.base', `${by('Frank')}views: []\n`)
  await followMoves(MOVE, [])
  expect(await vault.read('A.base')).toBe(`${by('Herbert')}views: []\n`)
  expect(documentAt('A.base')!.dirty).toBe(false)
  release()
})

it('says which could not be changed, and how many may not be', async () => {
  const files = { 'Herbert.md': 'x', 'A.base': by('Frank'), 'Shut/B.base': by('Frank'), 'Shut/N.md': `\`\`\`base\n${by('Frank')}\`\`\`\n`, 'Shut/C.base': by('Nobody') }
  const vault = await vaultOf(files, { accessOf: (path) => (path.startsWith('Shut/') ? 'read' : 'write') })
  vi.spyOn(vault, 'write').mockRejectedValue(new Error('disk full'))
  await followMoves(MOVE, [])
  expect(said()).toContain('2 bases you are not allowed to change still show Frank.')
  expect(said()).toContain('Could not update the link in "A.base".')
  expect(await vault.read('Shut/B.base')).toBe(files['Shut/B.base'])
})

it('hears of a rename and of a folder that was moved, and is not fetched without a base', async () => {
  const vault = await vaultOf({
    'Books/Dune.md': 'x',
    'All.base': 'filters:\n  and:\n    - file.inFolder("Books")\n    - file.hasLink("Books/Dune")\n',
    'One.base': 'filters: file.inFolder("Alone")\n',
    'Alone/a.md': 'x',
  })
  render(createElement(bases.background!))
  await act(() => moveFolder('Books', 'Novels'))
  await vi.waitFor(async () => expect(await vault.read('All.base')).toBe('filters:\n  and:\n    - file.inFolder("Novels")\n    - file.hasLink("Novels/Dune")\n'), 5_000)
  // The only note of a folder went somewhere else: that is no new name for the folder.
  await act(() => store().renameNote('Alone/a.md', 'Novels/a.md'))
  await new Promise((resolve) => setTimeout(resolve, 600))
  expect(await vault.read('One.base')).toBe('filters: file.inFolder("Alone")\n')
})
