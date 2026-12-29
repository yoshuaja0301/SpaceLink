/**
 * One part of the app that cannot be drawn or fetched leaves the rest there.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { lazy } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from '../App'
import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { Tab } from '../types'
import { Overlays } from './Overlays'
import { Ribbon } from './Ribbon'
import { StatusBar } from './StatusBar'
import { tabTitle } from './TabBar'
import { Workspace } from './Workspace'
import { buildCommands } from './commands'
import { fetched } from './lazy'
import { bases } from './packs/bases'
import { tasks } from './packs/tasks'
import type { Pack } from './packs/types'

const PRISTINE = useAppStore.getState()
const broken = (): never => {
  throw new Error('It broke.')
}
const give = (parts: Pack): Pack => Object.assign(tasks, parts)

beforeEach(async () => {
  // React reports every error it hands to a boundary.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  await useAppStore.getState().openVault(createMemoryVault({ 'Home.md': '# Home', 'Books.base': 'views: []\n' }))
})
afterEach(() => {
  cleanup()
  for (const pack of [tasks, bases]) for (const key of Object.keys(pack)) delete (pack as Record<string, unknown>)[key]
  vi.restoreAllMocks()
})

describe('a view that throws', () => {
  it('leaves the tabs, and is drawn once it can be', async () => {
    let works = false
    const view = lazy(async () => ({ default: () => (works ? <p>The base</p> : broken()) }))
    give({ tabs: { base: { title: () => 'Books', icon: 'base', view } } })
    useAppStore.getState().openFile('Books.base')
    render(<Workspace />)
    expect((await screen.findByRole('alert')).textContent).toContain('It broke.')
    expect(screen.queryByRole('button', { name: 'Reload the app' })).toBeNull()
    expect(screen.getAllByRole('tab').length).toBeGreaterThan(0)
    works = true
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('The base')).toBeTruthy()
  })

  it('is gone with its tab', async () => {
    give({ tabs: { base: { title: () => 'Books', icon: 'base', view: lazy(async () => ({ default: broken })) } } })
    useAppStore.getState().openFile('Books.base')
    render(<Workspace />)
    await screen.findByRole('alert')
    act(() => useAppStore.getState().openView('graph'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('leaves the question before a reload in place', async () => {
    give({
      background: broken,
      sidebar: [{ id: 'extra', label: 'Extra', useShown: broken, view: broken }],
      tabs: { base: { title: broken, icon: 'base', view: lazy(async () => ({ default: broken })) } },
    })
    useAppStore.setState({ rightSidebarOpen: true })
    render(<App />)
    // App opens its demo; the text is typed in that.
    await screen.findAllByRole('tab')
    await vi.waitFor(() => expect(useAppStore.getState().adapter?.name).toBe('Demo vault'))
    const path = [...useAppStore.getState().notes.keys()][0]!
    act(() => useAppStore.getState().setNoteContent(path, 'typed'))
    act(() => useAppStore.getState().openFile('Nowhere.base'))
    await screen.findByRole('alert')
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })
})

describe('a pack that throws', () => {
  it('leaves the buttons, status and commands of the others', () => {
    give({ useRibbon: broken, useStatus: broken, commands: broken })
    Object.assign(bases, {
      useRibbon: () => [{ icon: 'base', label: 'Bases', run() {} }],
      useStatus: () => [{ text: '2 bases', run() {} }],
      commands: () => [{ id: 'bases:go', title: 'Go', section: 'File', run() {} }],
    } satisfies Pack)
    render(
      <>
        <Ribbon onOpenSettings={() => {}} />
        <StatusBar />
      </>,
    )
    expect(screen.getByRole('button', { name: 'Bases' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Files' })).toBeTruthy()
    expect(screen.getByText('2 bases')).toBeTruthy()
    expect(buildCommands({ activePath: null, isStarred: false }).map(({ id }) => id)).toContain('bases:go')
  })

  it('does not take away the name of a tab', () => {
    give({ tabs: { base: { title: broken, icon: 'base', view: lazy(async () => ({ default: broken })) } } })
    const tab = { id: 't', kind: 'base', path: 'Trip/Books.base', mode: 'preview', pinned: false } as Tab
    expect(tabTitle(tab, new Map())).toBe('Books')
  })
})

describe('a part of the app that cannot be fetched', () => {
  it('is fetched again when asked', async () => {
    let away = true
    const View = fetched('file', async () => {
      if (away) throw new TypeError('Failed to fetch dynamically imported module: http://x/assets/a.js')
      return { default: ({ name }: { name: string }) => <p>Hello {name}</p> }
    })
    const { Guard } = await import('./Guard')
    render(
      <Guard>
        <View name="there" />
      </Guard>,
    )
    expect((await screen.findByRole('alert')).textContent).toContain('could not be loaded')
    expect(screen.getByRole('button', { name: 'Reload the app' })).toBeTruthy()
    away = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Hello there')).toBeTruthy()
  })

  it('says so when it is a dialog, which can be asked for again', async () => {
    let works = false
    const overlays = [{ event: 'spacelink:test', view: lazy(async () => ({ default: () => (works ? <p>Open</p> : broken()) })) }]
    render(<Overlays overlays={overlays} />)
    const ask = (): boolean => window.dispatchEvent(new CustomEvent('spacelink:test'))
    act(() => void ask())
    await vi.waitFor(() => expect(useAppStore.getState().toasts.map(({ message }) => message)).toContain('Could not open that. It broke.'))
    works = true
    act(() => void ask())
    expect(await screen.findByText('Open')).toBeTruthy()
  })
})
