/** What *Neurons* adds to the shell: a tab whose view comes later, a button and a command. */
import { cleanup, configure, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { KINDS } from '../../core/tabKinds'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import type { Tab, TabKind } from '../../types'
import { CommandPalette } from '../CommandPalette'
import { Ribbon } from '../Ribbon'
import { Workspace } from '../Workspace'
import { buildCommands } from '../commands'
import { packTab } from '.'
import { brain } from './brain'

// The tab is fetched when it is opened, which takes more than a second on a busy machine.
configure({ asyncUtilTimeout: 20_000 })
vi.setConfig({ testTimeout: 30_000 })

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()

beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  await store().openVault(createMemoryVault({ 'Home.md': '# Home' }))
})
afterEach(cleanup)

describe('neurons in the shell', () => {
  it('opens one tab with its name, from the button and from the palette', async () => {
    render(
      <>
        <Ribbon onOpenSettings={() => {}} />
        <Workspace />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Neurons' }))
    expect(await screen.findByRole('region', { name: 'Neurons' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Neurons' })).toBeTruthy()
    const command = buildCommands({ activePath: null, isStarred: false }).find(({ title }) => title === 'Open neurons')!
    expect(command.enabled!()).toBe(true)
    void command.run()
    expect(screen.getAllByRole('tab', { name: 'Neurons' })).toHaveLength(1)
  })

  it('is found in the palette by what it was called at first as well, which nobody sees there', () => {
    useAppStore.setState({ palette: 'commands' })
    render(<CommandPalette />)
    const titles = () => screen.queryAllByRole('option').map((row) => row.querySelector('.palette-item-title')!)
    const field = screen.getByRole('combobox')
    for (const word of ['brain', 'Brain', 'open brain', 'otak', 'living brain']) {
      fireEvent.change(field, { target: { value: word } })
      const row = titles().find(({ textContent }) => textContent === 'Open neurons')!
      expect(row.querySelector('mark')).toBeNull()
      expect(screen.getByRole('dialog').textContent).not.toMatch(/brain|otak/i)
    }
    fireEvent.change(field, { target: { value: 'neurons' } })
    expect(titles()[0]!.querySelector('mark')).not.toBeNull()
  })

  it('is not offered without a vault', () => {
    useAppStore.setState({ adapter: null })
    expect(buildCommands({ activePath: null, isStarred: false }).find(({ id }) => id === 'brain:open')!.enabled!()).toBe(false)
  })
})

describe('the ways from a note to its neuron', () => {
  const labels = (all: readonly { label: string }[]): string[] => all.map(({ label }) => label)

  it('are in the menu of a note and of its tab, and not of a folder, a file or another tab', () => {
    const ofFile = (path: string) => brain.fileMenu!({ path } as never)
    const ofTab = (kind: TabKind, path: string | null) => brain.tabMenu!({ kind, path } as Tab)
    expect(labels(ofFile('Home.md'))).toEqual(['Show in Neurons'])
    expect(labels(ofTab('note', 'Home.md'))).toEqual(['Show in Neurons'])
    expect([ofFile('Photo.png'), ofTab('note', null), ofTab('graph', null), ofTab('file', 'Photo.png')]).toEqual([[], [], [], []])
  })

  it('go to the neurons that are on the screen, and else to this pane', () => {
    const [left] = store().panes
    store().openView('brain')
    store().splitPane()
    store().openPath('Home.md')
    const command = buildCommands({ activePath: 'Home.md', isStarred: false }).find(({ title }) => title === 'Show this note in Neurons')!
    expect(command.enabled!()).toBe(true)
    void command.run()
    expect(store().activePaneId).toBe(left!.id)
    expect(store().panes.flatMap(({ tabs }) => tabs).filter(({ kind }) => kind === 'brain')).toHaveLength(1)
    expect(buildCommands({ activePath: null, isStarred: false }).find(({ id }) => id === 'brain:note')!.enabled!()).toBe(false)
  })
})

describe('the kinds of tabs', () => {
  it('are said to have a view only where the shell or a pack has one', () => {
    const ofShell: TabKind[] = ['note', 'graph', 'search', 'table', 'file']
    for (const kind of Object.keys(KINDS) as TabKind[]) {
      expect(KINDS[kind], kind).toBe(ofShell.includes(kind) || packTab(kind) !== undefined)
    }
  })
})
