import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { useEmptyFolders } from './folders'
import MoveDialog from './MoveDialog'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const rows = (): string[] => screen.queryAllByRole('option').map((row) => row.textContent!)
const field = () => screen.getByRole('combobox')

const FILES = { 'Plan.md': 'x', 'Home.md': '[[Plan]] and [[Trip/A]]', 'Trip/A.md': 'a', 'Trip/Days/B.md': 'b', 'Shut/C.md': 'c' }

async function show(detail: { path: string; isFolder: boolean }, more: Partial<VaultAdapter> = {}) {
  const vault = Object.assign(createMemoryVault(FILES), more)
  await act(() => store().openVault(vault))
  const onClose = vi.fn()
  render(<MoveDialog detail={detail} onClose={onClose} />)
  return { vault, onClose }
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  useEmptyFolders.setState({ folders: [] })
})
afterEach(cleanup)

it('moves a note by keyboard, and the links to it follow', async () => {
  const { vault, onClose } = await show({ path: 'Trip/A.md', isFolder: false })
  expect(screen.getByRole('dialog', { name: 'Move "A" to' })).toBeTruthy()
  expect(document.activeElement).toBe(field())
  fireEvent.change(field(), { target: { value: 'days' } })
  fireEvent.keyDown(field(), { key: 'Enter' })
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(await vault.read('Trip/Days/A.md')).toBe('a')
  await waitFor(async () => expect(await vault.read('Home.md')).toBe('[[Plan]] and [[Trip/Days/A]]'))
  expect(store().toasts.at(-1)!.message).toBe('Moved "A" to "Trip/Days".')
})

it('shows where it is and where nothing may be made, and does nothing there', async () => {
  const { onClose, vault } = await show({ path: 'Plan.md', isFolder: false }, { accessOf: (path) => (path.startsWith('Shut/') ? 'read' : 'write') })
  expect(rows()).toEqual(['Top folderIt is here now.', 'ShutYou are not allowed to make notes in "Shut".', 'Trip', 'DaysTrip'])
  const [here, shut] = screen.getAllByRole('option')
  expect(here!.getAttribute('aria-disabled')).toBe('true')
  expect(shut!.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(shut!)
  fireEvent.change(field(), { target: { value: 'shut' } })
  fireEvent.keyDown(field(), { key: 'Enter' })
  await act(async () => {})
  expect(onClose).not.toHaveBeenCalled()
  expect(await vault.exists('Plan.md')).toBe(true)
  // The first that can be chosen is.
  fireEvent.change(field(), { target: { value: '' } })
  expect(screen.getByRole('option', { selected: true }).textContent).toBe('Trip')
})

it('makes a folder from what is typed', async () => {
  const { vault, onClose } = await show({ path: 'Plan.md', isFolder: false })
  fireEvent.change(field(), { target: { value: ' Trip / New: one ' } })
  fireEvent.click(screen.getByRole('option', { name: /New folder "Trip\/New one"/ }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(await vault.read('Trip/New one/Plan.md')).toBe('x')
})

it('offers no second folder of the same name', async () => {
  await show({ path: 'Plan.md', isFolder: false })
  fireEvent.change(field(), { target: { value: 'trip' } })
  expect(rows().some((row) => row.startsWith('New folder'))).toBe(false)
  fireEvent.change(field(), { target: { value: '..' } })
  expect(rows()).toEqual([])
})

it('moves a folder with all that is in it, and not into itself', async () => {
  const { vault, onClose } = await show({ path: 'Trip', isFolder: true })
  expect(rows()).toEqual(['Top folderIt is here now.', 'Shut'])
  fireEvent.click(screen.getByRole('option', { name: 'Shut' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(await vault.read('Shut/Trip/Days/B.md')).toBe('b')
  await waitFor(async () => expect(await vault.read('Home.md')).toBe('[[Plan]] and [[Shut/Trip/A]]'))
})

it('stays open and says what is in the way when a note of that name is there', async () => {
  const { vault, onClose } = await show({ path: 'Plan.md', isFolder: false })
  await act(() => store().createNote('Trip/Plan.md', 'other'))
  fireEvent.click(screen.getByRole('option', { name: 'Trip' }))
  await waitFor(() => expect(store().toasts.at(-1)?.message).toBe('A note named Plan.md already exists there'))
  expect(onClose).not.toHaveBeenCalled()
  expect(await vault.read('Trip/Plan.md')).toBe('other')
})

it('closes with Escape and moves nothing', async () => {
  const { vault, onClose } = await show({ path: 'Plan.md', isFolder: false })
  fireEvent.keyDown(field(), { key: 'Escape' })
  expect(onClose).toHaveBeenCalled()
  expect(await vault.exists('Plan.md')).toBe(true)
})

it('makes no second folder of a name in other letters', async () => {
  const { vault } = await show({ path: 'Plan.md', isFolder: false })
  const offered = (typed: string): string | undefined => {
    fireEvent.change(field(), { target: { value: typed } })
    return rows().find((row) => row.startsWith('New folder'))
  }
  expect(offered('trip/days')).toBeUndefined()
  expect(offered('trip/New')).toBe('New folder "Trip/New"')
  expect(offered('TRIP/days/one/two')).toBe('New folder "Trip/Days/one/two"')
  expect(offered('tripod/New')).toBe('New folder "tripod/New"')
  expect(offered('shut/In')).toBe('New folder "Shut/In"')
  fireEvent.click(screen.getByRole('option', { name: /New folder "Shut\/In"/ }))
  await waitFor(async () => expect(await vault.exists('Shut/In/Plan.md')).toBe(true))
})

it('offers a folder that is moved no place in itself, whatever the letters', async () => {
  await show({ path: 'Trip', isFolder: true })
  for (const typed of ['trip/New', 'TRIP', 'Trip/Days/x']) {
    fireEvent.change(field(), { target: { value: typed } })
    expect(rows().filter((row) => row.startsWith('New folder'))).toEqual([])
  }
})
