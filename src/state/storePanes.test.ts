/** Panes and tabs in the store: beside and below each other, and after a reload of the page. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { columnsOf } from '../core/panes'
import { createMemoryVault } from '../core/vault/memoryVault'
import type { Pane, Tab } from '../types'
import { DEFAULT_SETTINGS, LAST_VAULT_KEY, OPEN_PANES_KEY, keepPanes, useAppStore } from './store'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const vault = (name = 'V') => createMemoryVault({ 'A.md': 'a', 'B.md': 'b', 'C.md': 'c', 'pic.png': 'x' }, { name })

const tab = (id: string, path: string | null = 'A.md'): Tab => ({ id, kind: 'note', path, mode: 'edit', pinned: false })
/** `a1,a2` is a pane "a" with two tabs, `/` stands between two in a column, a space between columns. */
function arrange(shape: string, active: string): void {
  const panes = shape.split(' ').flatMap((column) =>
    column.split('/').map((ids, row): Pane => {
      const tabs = ids.split(',').map((id) => tab(id))
      return { id: ids[0]!, tabs, activeTabId: tabs[0]!.id, ...(row > 0 && { under: true }) }
    }),
  )
  useAppStore.setState({ panes, activePaneId: active })
}
const shape = (): string =>
  columnsOf(store().panes).map((column) => column.map((pane) => pane.tabs.map(({ id }) => id).join()).join('/')).join(' ')

beforeEach(async () => {
  sessionStorage.clear()
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
  await store().openVault(vault())
})
afterEach(() => vi.restoreAllMocks())

describe('splitting', () => {
  it('to the right goes beside the column, and down below the pane, with a copy of the tab', () => {
    arrange('a1/b1 c1', 'a')
    store().splitPane()
    expect(store().panes.map(({ id, under }) => [id.slice(0, 4), under])).toEqual([['a', undefined], ['b', true], ['pane', undefined], ['c', undefined]])
    expect(store().activeTab()?.path).toBe('A.md')

    arrange('a1 b1', 'a')
    store().splitPane('under')
    const [, below] = store().panes
    expect(below).toMatchObject({ under: true, tabs: [{ path: 'A.md' }] })
    expect(store().activePaneId).toBe(below!.id)
  })

  it('does nothing where there is no room', () => {
    arrange('a1/b1 c1 d1', 'b')
    store().splitPane()
    store().splitPane('under')
    expect(shape()).toBe('a1/b1 c1 d1')
  })
})

describe('moving a tab into a pane of its own', () => {
  it('puts it on that side, in front', () => {
    arrange('a1,a2 b1', 'a')
    store().splitTab('a', 'a2', 'b', 'under')
    expect(shape()).toBe('a1 b1/a2')
    expect(store().activeTab()?.id).toBe('a2')

    arrange('a1,a2 b1', 'a')
    store().splitTab('a', 'a1', 'a', 'right')
    expect(shape()).toBe('a2 a1 b1')
    expect(store().panes[0]!.activeTabId).toBe('a2')
  })

  it('takes away the pane it was alone in, and does nothing where there is no room', () => {
    arrange('a1/b1 c1', 'a')
    store().splitTab('a', 'a1', 'c', 'under')
    expect(shape()).toBe('b1 c1/a1')

    arrange('a1,a2/b1 c1 d1', 'a')
    store().splitTab('a', 'a1', 'a', 'right')
    store().splitTab('a', 'gone', 'c', 'under')
    store().splitTab('a', 'a1', 'gone', 'under')
    store().splitTab('b', 'b1', 'b', 'under')
    expect(shape()).toBe('a1,a2/b1 c1 d1')
  })
})

describe('a pane that goes', () => {
  it('leaves the one below it at the top, and the work goes on there', () => {
    arrange('c1 a1/b1', 'a')
    store().closePane('a')
    expect(shape()).toBe('c1 b1')
    expect(store().activePaneId).toBe('b')
  })

  it('goes with its last tab, closed or moved', () => {
    arrange('c1 a1/b1', 'a')
    store().closeTab('a', 'a1')
    expect(shape()).toBe('c1 b1')
    expect(store().activePaneId).toBe('b')

    arrange('c1 a1/b1', 'a')
    store().moveTab('a', 'a1', 'c', 0)
    expect(shape()).toBe('a1,c1 b1')
  })

  it('is not lost to a pane that is not there', () => {
    arrange('a1 b1', 'a')
    store().moveTab('a', 'a1', 'gone', 0)
    expect(shape()).toBe('a1 b1')
  })
})

describe('the view a note opens in', () => {
  it('is that of the tab before it, unless one is chosen for all', () => {
    useAppStore.setState({ panes: [{ id: 'p', tabs: [{ ...tab('t'), mode: 'split' }], activeTabId: 't' }], activePaneId: 'p' })
    store().openPath('B.md')
    expect(store().activeTab()?.mode).toBe('split')

    store().updateSettings({ defaultView: 'preview' })
    store().openPath('C.md')
    expect(store().activeTab()?.mode).toBe('preview')
    // Asked for by name, and a tab that is there already, keep theirs.
    store().openPath('A.md', { mode: 'edit', newTab: true })
    store().openPath('C.md')
    store().openPath('A.md')
    expect(store().activeTab()?.mode).toBe('edit')
  })
})

describe('the table of a folder in another vault', () => {
  it('stays open only where that folder is', async () => {
    const files = { 'A.md': 'a', 'Work/B.md': 'b', 'Works.md': 'c' }
    await store().openVault(createMemoryVault({ ...files, 'Private/D.md': 'd' }))
    for (const folder of ['', 'Work', 'Private']) store().openTable(folder)
    await store().openVault(createMemoryVault(files))
    expect(store().panes[0]!.tabs.map(({ kind, path }) => [kind, path]).slice(-3)).toEqual([['table', ''], ['table', 'Work'], ['note', null]])
    await store().openVault(createMemoryVault({ 'Works.md': 'c' }))
    expect(store().panes[0]!.tabs.map(({ path }) => path)).not.toContain('Work')
  })

  it('stays when the last note of it is deleted here, and goes when that is done elsewhere', async () => {
    for (const isHere of [true, false]) {
      const adapter = createMemoryVault({ 'A.md': 'a', 'Work/B.md': 'b' })
      await store().openVault(adapter)
      store().openTable('Work')
      if (isHere) await store().deleteNote('Work/B.md')
      await store().applyVaultChange({ type: 'remove', path: 'Work/B.md' })
      expect(store().activeTab()?.kind).toBe(isHere ? 'table' : 'note')
    }
  })
})

describe('two windows of one browser', () => {
  const SETTINGS = 'spacelink.settings'
  const elsewhere = (key: string, value: unknown): void => localStorage.setItem(key, JSON.stringify(value))
  const said = (key: string): void => void window.dispatchEvent(new StorageEvent('storage', { key }))

  it('do not undo each other\'s settings', () => {
    store().updateSettings({ fontSize: 17 })
    elsewhere(SETTINGS, { ...store().settings, hoverPreview: 'never' })
    store().updateSettings({ fontSize: 18 })
    expect(store().settings).toMatchObject({ hoverPreview: 'never', fontSize: 18 })
    expect(JSON.parse(localStorage.getItem(SETTINGS)!)).toMatchObject({ hoverPreview: 'never', fontSize: 18 })
  })

  it('show what the other one changed, and what it starred', () => {
    elsewhere(SETTINGS, { ...store().settings, theme: 'dark' })
    said(SETTINGS)
    expect(store().settings.theme).toBe('dark')

    const { listsOf } = store()
    store().toggleStar('A.md')
    elsewhere(`spacelink.starred@${listsOf[0]}`, ['A.md', 'B.md'])
    said(`spacelink.starred@${listsOf[0]}`)
    store().toggleStar('C.md')
    expect(store().starred).toEqual(['A.md', 'B.md', 'C.md'])
    // Whoever shows a list loads it again.
    expect(store().listsOf).not.toBe(listsOf)
    expect(store().listsOf).toEqual(listsOf)
  })

  it('keep what could not be stored for as long as the window is open', () => {
    store().updateSettings({ fontSize: 17 })
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    store().updateSettings({ theme: 'dark' })
    store().updateSettings({ fontSize: 19 })
    full.mockRestore()
    said(SETTINGS)
    expect(store().settings).toMatchObject({ theme: 'dark', fontSize: 19 })
    store().updateSettings({ spellcheck: true })
    expect(JSON.parse(localStorage.getItem(SETTINGS)!)).toMatchObject({ theme: 'dark', fontSize: 19, spellcheck: true })
  })
})

describe('without a vault', () => {
  it('no note is made', async () => {
    useAppStore.setState({ adapter: null, notes: new Map(), toasts: [] })
    expect(await store().createNoteFromTitle('Mine')).toBeNull()
    await store().openDailyNote()
    expect(store().notes.size).toBe(0)
    expect(store().toasts.map(({ message }) => message)).toEqual(['No vault is open, so there is nowhere to keep a note.'])
  })
})

describe('after a reload of the page', () => {
  const navigated = (type: string): void => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type }] as unknown as PerformanceEntryList)
  }
  /** As a page that starts anew: nothing is open. */
  const start = (): void => useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)

  beforeEach(() => {
    arrange('a1,a2/b1 c1', 'b')
    store().openPath('B.md', { mode: 'preview' })
    keepPanes()
  })

  it('the same panes are there', async () => {
    navigated('reload')
    start()
    await store().openVault(vault())
    expect(columnsOf(store().panes).map((column) => column.map((pane) => pane.tabs.map(({ path }) => path)))).toEqual([
      [['A.md', 'A.md'], ['B.md']],
      [['A.md']],
    ])
    expect(store().activeTab()).toMatchObject({ path: 'B.md', mode: 'preview' })
  })

  it('a tab of what is gone is empty', async () => {
    navigated('reload')
    start()
    await store().openVault(createMemoryVault({ 'A.md': 'a' }, { name: 'V' }))
    expect(store().panes.flatMap(({ tabs }) => tabs.map(({ path }) => path))).toEqual(['A.md', 'A.md', 'A.md', 'A.md'])
  })

  it('without a tab that nothing here can show', async () => {
    navigated('reload')
    start()
    const tab = (kind: string, path: string | null) => ({ kind, path, mode: 'preview', pinned: false })
    const panes = [{ tabs: [tab('note', 'A.md'), tab('past', null), tab('note', 'C.md')], active: 1 }, { tabs: [tab('past', null)], active: 0 }]
    const kept = JSON.parse(sessionStorage.getItem(OPEN_PANES_KEY)!) as object
    sessionStorage.setItem(OPEN_PANES_KEY, JSON.stringify({ ...kept, panes, activePane: 0 }))
    await store().openVault(vault())
    expect(store().panes.map((pane) => pane.tabs.map(({ kind, path }) => [kind, path]))).toEqual([[['note', 'A.md'], ['note', 'C.md']], [['note', null]]])
    expect(store().activeTab()?.path).toBe('C.md')
  })

  it.each([
    ['another window', 'navigate', 'V', undefined],
    ['another vault', 'reload', 'W', undefined],
    ['something that cannot be read', 'reload', 'V', '{"of":"demo:V","panes":[{}]}'],
  ])('not in %s', async (_what, type, name, stored) => {
    if (stored) sessionStorage.setItem(OPEN_PANES_KEY, stored)
    navigated(type)
    start()
    await store().openVault(vault(name))
    expect(store().panes).toHaveLength(1)
    expect(store().activeTab()?.path).toBe('A.md')
  })

  it('the same panes are there once the server is back, though another vault stood in for it', async () => {
    navigated('reload')
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'remote' }))
    start()
    await store().openVault(vault('Demo'), { remember: false })
    store().openPath('C.md')
    keepPanes()
    start()
    await store().openVault(vault())
    expect(shape().split(' ')).toHaveLength(2)
    expect(store().activeTab()).toMatchObject({ path: 'B.md', mode: 'preview' })
  })

  it('what was open is kept of one that was open before it as well', async () => {
    navigated('reload')
    localStorage.setItem(LAST_VAULT_KEY, JSON.stringify({ kind: 'remote' }))
    sessionStorage.clear()
    for (const _time of [1, 2]) {
      start()
      await store().openVault(vault('Demo'), { remember: false })
      store().openPath('C.md')
      keepPanes()
    }
    start()
    await store().openVault(vault('Demo'), { remember: false })
    expect(store().activeTab()?.path).toBe('C.md')
  })

  it('nothing is kept before a vault is open', () => {
    const before = sessionStorage.getItem(OPEN_PANES_KEY)
    start()
    keepPanes()
    expect(sessionStorage.getItem(OPEN_PANES_KEY)).toBe(before)
  })
})
