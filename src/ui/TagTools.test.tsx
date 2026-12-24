import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { putTagRenameAway } from './renameTag'
import { TagPanel } from './TagPanel'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

beforeEach(() => {
  localStorage.clear()
  putTagRenameAway()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS, sidebarPanel: 'tags' }, true)
})
afterEach(cleanup)

async function show(patch: Partial<VaultAdapter> = {}): Promise<HTMLElement> {
  await store().openVault(Object.assign(createMemoryVault({ 'a.md': '#work/plan', 'b.md': '#work' }), patch))
  render(<TagPanel />)
  return (await screen.findAllByRole('treeitem'))[0]!
}

const choice = () => screen.findByRole('menuitem', { name: 'Rename "work" everywhere…' })

it.each<[string, (row: HTMLElement) => void]>([
  ['the button', () => fireEvent.click(screen.getByRole('button', { name: 'More for #work' }))],
  ['a right click', (row) => fireEvent.contextMenu(row)],
  ['Shift+F10', (row) => fireEvent.keyDown(row, { key: 'F10', shiftKey: true })],
])('opens the menu of a tag with %s, and not the search', async (_, ask) => {
  const row = await show()
  ask(row)
  await choice()
  expect(store().searchQuery).toBe('')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
})

it('leaves the keys of the buttons in a row to them', async () => {
  await show()
  fireEvent.keyDown(screen.getByRole('button', { name: 'More for #work' }), { key: 'Enter' })
  expect(store().searchQuery).toBe('')
})

it('renames, says what came of it, and takes it back', async () => {
  const row = await show()
  fireEvent.contextMenu(row)
  fireEvent.click(await choice())
  await vi.waitFor(() => expect(store().dialog?.title).toBe('Rename "#work" everywhere'))
  expect(document.activeElement).toBe(row)
  act(() => store().resolveDialog('job'))
  await vi.waitFor(() => expect(store().dialog?.title).toBe('Rename "#work" to "#job" in 2 notes?'))
  act(() => store().resolveDialog(true))
  expect(await screen.findByText('Renamed in 2 notes.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Show them' })).toBeNull()
  expect(screen.getAllByRole('treeitem')[0]!.textContent).toContain('job')
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(await screen.findByText('2 are back.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByText('2 are back.')).toBeNull()
})

it('finds the notes that keep the old name', async () => {
  const row = await show({ accessOf: (path) => (path === 'b.md' ? 'read' : 'write') })
  fireEvent.contextMenu(row)
  fireEvent.click(await choice())
  await vi.waitFor(() => expect(store().dialog?.kind).toBe('prompt'))
  act(() => store().resolveDialog('job'))
  await vi.waitFor(() => expect(store().dialog?.kind).toBe('confirm'))
  act(() => store().resolveDialog(true))
  expect(await screen.findByText('Renamed in 1 note. 1 was left as it is.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Show them' }))
  expect(store().searchQuery).toBe('tag:work')
})

it('says why nothing can be renamed in a vault that is only read', async () => {
  fireEvent.contextMenu(await show({ writable: false }))
  expect((await choice()).getAttribute('aria-disabled')).toBe('true')
})
