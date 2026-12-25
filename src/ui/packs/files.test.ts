import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderMarkdown } from '../../core/markdown/render'
import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import type { Tab, VaultAdapter } from '../../types'
import { CONVERT_EVENT, MOVE_EVENT } from '../ask'
import type { ContextMenuItem } from '../useContextMenu'
import { files } from './files'

vi.mock('../../core/vault/remoteVault', async (original) => ({
  ...(await original<typeof import('../../core/vault/remoteVault')>()),
  connectionOf: (adapter: { at?: string } | null) => (adapter?.at === undefined ? null : { url: adapter.at, token: 't' }),
}))

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const open = (more: object = {}): Promise<unknown> =>
  store().openVault(Object.assign(createMemoryVault({ 'In/Plan.md': 'x', 'Shut/A.md': 'x', 'Shut/p.png': 'x' }), more) as VaultAdapter)
const fileMenu = (path: string): ContextMenuItem[] => files.fileMenu!({ path } as never)
const folderMenu = (path: string): ContextMenuItem[] => files.folderMenu!({ path } as never)
const command = (id: string) => files.commands!({} as never).find((one) => one.id === id)!
const barred = (items: ContextMenuItem[]): Record<string, string | undefined> =>
  Object.fromEntries(items.filter((item) => item.disabled).map((item) => [item.id, item.title]))

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  delete (window as { isTauri?: boolean }).isTauri
  vi.restoreAllMocks()
})

describe('the menus', () => {
  it('has the same for a file in its tab and in the list', async () => {
    await open()
    expect(fileMenu('In/Plan.md').map((item) => item.label)).toEqual(['Make a copy', 'Move to…'])
    expect(files.tabMenu!({ kind: 'note', path: 'In/Plan.md' } as Tab).map((item) => item.id)).toEqual(fileMenu('In/Plan.md').map((item) => item.id))
    expect(files.tabMenu!({ kind: 'graph', path: null } as Tab)).toEqual([])
    expect(files.tabMenu!({ kind: 'table', path: 'In' } as Tab)).toEqual([])
    expect(folderMenu('In').map((item) => item.label)).toEqual(['Search in this folder', 'Move to…', 'Convert formatting…'])
  })

  it('bars what the rules do not allow, and says why', async () => {
    await open({ accessOf: (path: string) => (path.startsWith('Shut') ? 'read' : 'write') })
    expect(barred(fileMenu('Shut/A.md'))).toEqual({ 'copy-file': 'You are not allowed to make notes in "Shut".', 'move-to': 'You can read this note but not change it.' })
    expect(barred(fileMenu('Shut/p.png'))).toEqual({ 'copy-file': 'You are not allowed to make files in "Shut".', 'move-to': 'You can read this file but not change it.' })
    expect(barred(folderMenu('Shut'))).toMatchObject({ 'move-to': 'You can read this folder but not change it.' })
    expect(barred(fileMenu('In/Plan.md'))).toEqual({})
  })

  it('bars all writing in a vault that is read-only', async () => {
    await open({ writable: false })
    expect(barred(fileMenu('In/Plan.md'))).toEqual({ 'copy-file': 'This vault is read-only.', 'move-to': 'This vault is read-only.' })
    expect(Object.keys(barred(folderMenu('In')))).toEqual(['move-to', 'convert'])
  })

  it('asks for the dialogs', async () => {
    await open()
    const heard: unknown[] = []
    const hear = (event: Event): void => void heard.push([event.type, (event as CustomEvent).detail])
    for (const name of [MOVE_EVENT, CONVERT_EVENT]) window.addEventListener(name, hear, { once: true })
    folderMenu('In').find((item) => item.id === 'move-to')!.onSelect!()
    command('files:convert').run()
    expect(heard).toEqual([[MOVE_EVENT, { path: 'In', isFolder: true }], [CONVERT_EVENT, { folder: '' }]])
  })
})

it('searches in a folder, whatever is in its name', async () => {
  await open()
  folderMenu('My "old" things/In').find((item) => item.id === 'search-in')!.onSelect!()
  expect(store().sidebarPanel).toBe('search')
  expect(store().searchQuery).toBe('path:"My " path:"old" path:" things/In/" ')
  folderMenu('In').find((item) => item.id === 'search-in')!.onSelect!()
  expect(store().searchQuery).toBe('folder:"In" ')
})

describe('the file manager', () => {
  const shows = (): boolean => fileMenu('In/Plan.md').some((item) => item.id === 'reveal')

  it('is offered for the own notes of this computer in the desktop app, and nowhere else', async () => {
    await open({ at: window.location.origin })
    expect(shows()).toBe(false)
    ;(window as { isTauri?: boolean }).isTauri = true
    expect(shows()).toBe(true)
    expect(folderMenu('In').some((item) => item.id === 'reveal')).toBe(true)
    // The notes of another PC, and a folder opened in this window.
    await open({ at: 'http://192.168.1.4:4777' })
    expect(shows()).toBe(false)
    expect(command('files:reveal').enabled!()).toBe(false)
    await open()
    expect(shows()).toBe(false)
  })

  it('is asked for with an address the app catches', async () => {
    ;(window as { isTauri?: boolean }).isTauri = true
    await open({ at: window.location.origin })
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    fileMenu('In/50% #1 é.md').find((item) => item.id === 'reveal')!.onSelect!()
    expect(opened).toHaveBeenCalledWith('spacelink-reveal:In%2F50%25%20%231%20%C3%A9.md', '_blank', 'noopener')
  })

  it.each(['[x](spacelink-reveal:Plan.md)', '<a href="spacelink-reveal:Plan.md" target="_blank">x</a>', '[x]\n\n[x]: spacelink-reveal:Plan.md'])(
    'cannot be asked for by a note: %s',
    (source) => {
      const page = document.createElement('div')
      page.innerHTML = renderMarkdown(source, { currentPath: 'In/Plan.md', resolveLink: () => null })
      expect(page.textContent).toContain('x')
      expect(page.querySelector('[href^="spacelink-reveal"]')).toBeNull()
    },
  )
})
