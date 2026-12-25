/**
 * What a pack gives is drawn by the shell, each thing in its own place. The
 * test puts it in one of the packs, which is what a feature does.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { lazy } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import type { Tab } from '../../types'
import { FileExplorer } from '../FileExplorer'
import { Ribbon } from '../Ribbon'
import { RightSidebar } from '../RightSidebar'
import { SearchPanel } from '../SearchPanel'
import { SettingsModal } from '../SettingsModal'
import { StatusBar } from '../StatusBar'
import { TabBar, tabTitle } from '../TabBar'
import { Workspace } from '../Workspace'
import { buildCommands } from '../commands'
import { packs } from '.'
import { tasks } from './tasks'
import type { Pack } from './types'

const PRISTINE = useAppStore.getState()

function give(parts: Pack): void {
  Object.assign(tasks, parts)
}

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  await useAppStore.getState().openVault(
    createMemoryVault({ 'Home.md': '# Home', 'Trip/A.md': '# A', 'Books.base': 'views: []\n' }),
  )
})
afterEach(() => {
  cleanup()
  for (const key of Object.keys(tasks)) delete (tasks as Record<string, unknown>)[key]
})

describe('packs', () => {
  it('has every feature once', () => {
    expect(new Set(packs).size).toBe(packs.length)
    expect(packs).toHaveLength(19)
  })

  it('draws a button beside the search, about what is searched for', () => {
    const run = vi.fn()
    give({ searchActions: (query) => [{ id: 'keep', label: 'Keep this search', icon: 'star', onSelect: () => run(query) }] })
    render(<SearchPanel />)
    expect(screen.queryByRole('button', { name: 'Keep this search' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: ' tag:trip ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Keep this search' }))
    expect(run).toHaveBeenCalledWith('tag:trip')
  })

  it('draws a button of the ribbon with its number', () => {
    const run = vi.fn()
    give({ useRibbon: () => [{ icon: 'tasks', label: 'Tasks, 120 need you', badge: 120, run }] })
    render(<Ribbon onOpenSettings={() => {}} />)
    const button = screen.getByRole('button', { name: 'Tasks, 120 need you' })
    expect(button.querySelector('.ribbon-badge')?.textContent).toBe('99+')
    fireEvent.click(button)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('shows no number where there is nothing', () => {
    give({ useRibbon: () => [{ icon: 'tasks', label: 'Tasks', badge: 0, run() {} }] })
    render(<Ribbon onOpenSettings={() => {}} />)
    expect(document.querySelector('.ribbon-badge')).toBeNull()
  })

  it('draws an item of the status bar, on a phone only when it asks for that', () => {
    give({
      useStatus: () => [
        { text: 'Offline', onPhones: true, run() {} },
        { text: '3 suggestions', run() {} },
      ],
    })
    render(<StatusBar />)
    expect(screen.getByText('Offline').closest('.statusbar-item')?.className).not.toContain('is-secondary')
    expect(screen.getByText('3 suggestions').closest('.statusbar-item')?.className).toContain('is-secondary')
  })

  it('draws a panel of the right sidebar for as long as it is there', () => {
    let shown = true
    give({ sidebar: [{ id: 'extra', label: 'Extra', useShown: () => shown, view: () => <p>The extra panel</p> }] })
    const { rerender } = render(<RightSidebar />)
    fireEvent.click(screen.getByRole('tab', { name: 'Extra' }))
    expect(screen.getByText('The extra panel')).toBeTruthy()

    // The panel that was chosen goes away: another one is there, and not an empty space.
    shown = false
    rerender(<RightSidebar key="again" />)
    expect(screen.queryByRole('tab', { name: 'Extra' })).toBeNull()
    expect(screen.getAllByRole('tab').filter((tab) => tab.getAttribute('aria-selected') === 'true')).toHaveLength(1)
  })

  it('draws a panel beside a canvas only when it has something to say of one', () => {
    act(() => useAppStore.getState().openFile('Plan.canvas'))
    give({
      sidebar: [
        { id: 'both', label: 'Both', onCanvas: true, useShown: () => true, view: () => <p>Of the canvas</p> },
        { id: 'notes', label: 'Notes', useShown: () => true, view: () => <p>Of a note</p> },
      ],
    })
    render(<RightSidebar />)
    fireEvent.click(screen.getByRole('tab', { name: 'Both' }))
    expect(screen.getByText('Of the canvas')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }))
    expect(screen.queryByText('Of a note')).toBeNull()
    expect(screen.getByText('No note open.')).toBeTruthy()
  })

  it('draws a section of the settings', () => {
    give({
      settings: [
        { title: 'Extra', view: () => <p>An extra setting</p> },
        { title: 'Hidden', useShown: () => false, view: () => <p>Never</p> },
      ],
    })
    render(<SettingsModal open onClose={() => {}} />)
    expect(screen.getByText('An extra setting')).toBeTruthy()
    expect(screen.queryByText('Never')).toBeNull()
  })

  it('adds to the menu of a tab, and for the active one also behind the button that every phone has', () => {
    const run = vi.fn()
    act(() => useAppStore.getState().openFile('Home.md'))
    give({ tabMenu: (tab) => [{ id: 'extra', label: `Extra ${tab.path}`, onSelect: () => run(tab.path) }] })
    render(<TabBar pane={useAppStore.getState().panes[0]!} />)
    fireEvent.contextMenu(screen.getByRole('tab', { name: /Home/ }))
    expect(screen.getByRole('menuitem', { name: 'Extra Home.md' })).toBeTruthy()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Extra Home.md' }))
    expect(run).toHaveBeenCalledWith('Home.md')
  })

  it('adds commands, and items to the menus of the explorer', () => {
    const run = vi.fn()
    give({
      commands: () => [{ id: 'extra:go', title: 'Go there', section: 'File', run }],
      fileMenu: (node) => [{ id: 'extra-file', label: `Look at ${node.path}`, onSelect: run }],
      folderMenu: (node) => [{ id: 'extra-folder', label: `Look in ${node.path}`, onSelect: run }],
    })
    expect(buildCommands({ activePath: null, isStarred: false }).some((command) => command.id === 'extra:go')).toBe(true)

    render(<FileExplorer />)
    fireEvent.contextMenu(document.querySelector('[data-path="Trip"]')!, { clientX: 1, clientY: 1 })
    expect(screen.getByRole('menuitem', { name: 'Look in Trip' })).toBeTruthy()
    fireEvent.contextMenu(document.querySelector('[data-path="Home.md"]')!, { clientX: 1, clientY: 1 })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Look at Home.md' }))
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('draws a base with the view of a pack, and as text when that is asked', async () => {
    give({
      tabs: {
        base: {
          title: (tab: Tab) => `Base ${tab.path}`,
          icon: 'base',
          view: lazy(async () => ({ default: ({ tab }: { tab: Tab }) => <p>The view of {tab.path}</p> })),
        },
      },
    })
    useAppStore.getState().openFile('Books.base')
    expect(tabTitle(useAppStore.getState().activeTab()!, new Map())).toBe('Base Books.base')
    render(<Workspace />)
    expect(await screen.findByText('The view of Books.base')).toBeTruthy()

    const asText = buildCommands({ activePath: null, isStarred: false }).find((command) => command.id === 'file:edit-as-text')!
    expect(asText.enabled?.()).toBe(true)
    await act(async () => void asText.run())
    expect(await screen.findByRole('textbox', { name: 'Text of Books' })).toBeTruthy()
    expect(asText.enabled?.()).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Show the base' }))
    expect(await screen.findByText('The view of Books.base')).toBeTruthy()
  })
})
