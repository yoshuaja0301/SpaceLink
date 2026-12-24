import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'

import { emptyIndex } from '../core/graph/index'
import { loadVaultList, saveVaultList } from '../core/vaultLists'
import { workspacesIn } from '../core/workspaces'
import { makeNote, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { WorkspacesDialog } from './WorkspacesDialog'

const PRISTINE = useAppStore.getState()
const NAMES = ['memory:test']

const show = (...paths: NotePath[]): void =>
  useAppStore.setState({
    panes: [{ id: 'p', tabs: paths.map((path) => ({ id: path, kind: 'note', path, mode: 'edit', pinned: false })), activeTabId: paths[0]! }],
    activePaneId: 'p',
  })
const shown = (): (string | null)[] => useAppStore.getState().panes.flatMap((pane) => pane.tabs.map((tab) => tab.path))
const saved = (): string[] => workspacesIn(loadVaultList('workspaces', NAMES)).map(({ name }) => name)
const status = (): string => document.querySelector('.workspaces-said')?.textContent ?? ''

const onClose = vi.fn()
const start = () => render(<WorkspacesDialog detail={undefined} onClose={onClose} />)
const press = (name: string): Promise<void> => act(async () => void fireEvent.click(screen.getByRole('button', { name })))

async function save(name: string): Promise<void> {
  fireEvent.change(screen.getByLabelText('Name of the workspace'), { target: { value: name } })
  await act(async () => void fireEvent.submit(document.querySelector('.workspaces-new')!))
}

beforeEach(() => {
  localStorage.clear()
  onClose.mockReset()
  const notes = new Map(['A.md', 'B.md', 'C.md'].map((path) => [path, makeNote(path, 'x', 1)]))
  useAppStore.setState({ ...PRISTINE, notes, index: emptyIndex(), adapter: null, listsOf: NAMES, toasts: [] }, true)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the workspaces', () => {
  it('saves what is open, and opens it again', async () => {
    show('A.md', 'B.md')
    start()
    await save(' Writing ')
    expect(saved()).toEqual(['Writing'])
    expect(status()).toBe('"Writing" is saved.')
    expect(within(screen.getByRole('list')).getByText('2 tabs')).toBeTruthy()

    show('C.md')
    await press('Open Writing')
    expect(shown()).toEqual(['A.md', 'B.md'])
    expect(onClose).toHaveBeenCalledOnce()
    expect(useAppStore.getState().toasts).toEqual([])
  })

  it('says how many of its notes are gone', async () => {
    show('A.md', 'B.md', 'C.md')
    start()
    await save('All')
    useAppStore.setState({ notes: new Map([['C.md', makeNote('C.md', 'x', 1)]]) })
    await press('Open All')
    expect(useAppStore.getState().toasts.map(({ message }) => message)).toEqual(['2 notes in this workspace are no longer in the vault.'])
  })

  it('replaces one, by its button or its name, and deletes one once that is certain', async () => {
    show('A.md')
    start()
    await save('Reading')
    show('A.md', 'B.md')
    await press('Replace Reading with the current one')
    expect(screen.getByText('2 tabs')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Name of the workspace'), { target: { value: 'reading' } })
    expect(status()).toBe('There is a workspace with this name. It is replaced.')
    await save('reading')
    expect(saved()).toEqual(['reading'])

    await press('Delete reading')
    await act(async () => useAppStore.getState().resolveDialog(false))
    expect(saved()).toEqual(['reading'])
    await press('Delete reading')
    await act(async () => useAppStore.getState().resolveDialog(true))
    expect(saved()).toEqual([])
    expect(screen.getByText('None saved yet.')).toBeTruthy()
  })

  it('says that there are some it cannot read, and keeps them', async () => {
    const later = (name: string): string => JSON.stringify({
      name,
      layout: {
        panes: [{ tabs: [{ kind: 'of a later version', path: null, mode: 'edit', pinned: false }], active: 0 }],
        activePane: 0, widths: [], sidebar: { panel: 'files', width: 1 }, rightSidebar: { open: true, width: 1, tab: 'outline' },
      },
    })
    saveVaultList('workspaces', NAMES, [later('Work')])
    show('A.md')
    start()
    expect(screen.queryByText('None saved yet.')).toBeNull()
    expect(screen.getByText('1 workspace cannot be read here. A newer version of SpaceLink may have saved it: reload the page to get that version.')).toBeTruthy()
    await save('Home')
    expect(saved()).toEqual(['Home'])
    expect(loadVaultList('workspaces', NAMES)).toHaveLength(2)
    cleanup()
    saveVaultList('workspaces', NAMES, [later('Work'), later('Home')])
    start()
    expect(screen.getByText('2 workspaces cannot be read here. A newer version of SpaceLink may have saved them: reload the page to get that version.')).toBeTruthy()
  })

  it('says when there is no room for another', async () => {
    show('A.md')
    start()
    await save('One')
    const [one] = loadVaultList('workspaces', NAMES)
    cleanup()
    saveVaultList('workspaces', NAMES, Array.from({ length: 50 }, (_, at) => one!.replace('"One"', `"No ${at}"`)))
    start()
    expect(status()).toBe('There is room for 50 workspaces. Delete one first.')
    fireEvent.change(screen.getByLabelText('Name of the workspace'), { target: { value: 'New' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Name of the workspace'), { target: { value: 'No 7' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Replace' }).disabled).toBe(false)
  })

  it('says when the browser keeps nothing', async () => {
    show('A.md')
    start()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    await save('One')
    expect(status()).toBe('This browser has no room to keep it.')
    expect(screen.getByLabelText<HTMLInputElement>('Name of the workspace').value).toBe('One')
  })
})
