import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import type { WorkspaceLayout } from '../types'
import { currentLayout, openLayout } from './layout'
import { Workspace, loadPaneSizes, setPaneSizes } from './Workspace'

vi.mock('./GraphView', () => ({ GraphView: () => null, default: () => null }))

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const open = (): (string | null)[][] => store().panes.map((pane) => pane.tabs.map((tab) => tab.path))

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
  await store().openVault(createMemoryVault({ 'A.md': 'a', 'B.md': 'b', 'C.md': 'c', 'Books.base': 'views: []\n' }))
  useAppStore.setState({ panes: [{ id: 'p', tabs: [], activeTabId: null }], activePaneId: 'p' })
})
afterEach(cleanup)

/** Two panes: A and the base in the first, B in the second, which is used. */
function arrange(): WorkspaceLayout {
  store().openPath('A.md', { mode: 'preview' })
  store().openFile('Books.base', { newTab: true, subpath: 'Shelf' })
  store().splitPane()
  store().openPath('B.md', { mode: 'edit' })
  setPaneSizes([500, 300])
  useAppStore.setState({ sidebarPanel: 'tags', sidebarWidth: 250, rightSidebarOpen: true })
  // As it is kept: JSON.
  return JSON.parse(JSON.stringify(currentLayout())) as WorkspaceLayout
}

describe('a layout', () => {
  it('comes back as it was', async () => {
    const layout = arrange()
    store().closePane(store().activePaneId)
    store().openPath('C.md')
    useAppStore.setState({ sidebarPanel: 'files', sidebarWidth: 400, rightSidebarOpen: false })
    setPaneSizes([])

    expect(await openLayout(layout)).toBe(0)
    expect(currentLayout()).toEqual(layout)
    expect(open()).toEqual([['A.md', 'Books.base'], ['B.md']])
    const ids = store().panes.flatMap((pane) => [pane.id, ...pane.tabs.map((tab) => tab.id)])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('comes back with the panes below each other, and their heights', async () => {
    arrange()
    store().splitPane('under')
    setPaneSizes([500, 300, 300], [0, 200, 400])
    const layout = JSON.parse(JSON.stringify(currentLayout())) as WorkspaceLayout
    expect(layout.panes.map(({ under }) => under)).toEqual([undefined, undefined, true])
    expect(layout.heights).toEqual([0, 200, 400])
    store().closePane(store().activePaneId)
    store().closePane(store().activePaneId)
    setPaneSizes([])
    await openLayout(layout)
    expect(currentLayout()).toEqual(layout)
  })

  it('opens no more than three columns of two', async () => {
    const layout = arrange()
    const [pane] = layout.panes
    await openLayout({ ...layout, panes: Array.from({ length: 8 }, (_, at) => ({ ...pane!, ...(at % 2 === 1 && { under: true }) })) })
    expect(store().panes.map(({ under }) => under === true)).toEqual([false, true, false, true, false, true])
  })

  it('leaves out what is gone, and says how many', async () => {
    const layout = arrange()
    await store().deleteNote('B.md')
    await store().deleteFile('Books.base')
    expect(await openLayout(layout)).toBe(2)
    // The pane stays, with an empty tab in it.
    expect(open()).toEqual([['A.md'], [null]])
    expect(store().panes.every((pane) => pane.tabs.some((tab) => tab.id === pane.activeTabId))).toBe(true)
  })

  it('saves first, and keeps the tab of a text that could not be saved', async () => {
    const layout = arrange()
    const vault = store().adapter!
    const write = vault.write.bind(vault)
    vault.write = async (path, text) => {
      if (path === 'C.md') throw new Error('No.')
      return write(path, text)
    }
    store().openPath('C.md')
    store().setNoteContent('C.md', 'only here')
    store().setNoteContent('A.md', 'typed')
    await openLayout(layout)
    expect(await vault.read('A.md')).toBe('typed')
    expect(open()).toEqual([['A.md', 'Books.base', 'C.md'], ['B.md']])
    expect(store().notes.get('C.md')?.content).toBe('only here')
  })

  it('gives the panes on the screen their widths', async () => {
    arrange()
    const { container } = render(<Workspace />)
    const widths = (): string[] =>
      [...container.querySelectorAll<HTMLElement>('.pane-column')].map((pane) => pane.getAttribute('style') ?? '')
    const before = widths()
    act(() => setPaneSizes([300, 500]))
    expect(widths()).not.toEqual(before)
    expect(loadPaneSizes(2)).toEqual([300, 500])
  })
})
