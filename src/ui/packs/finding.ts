/**
 * SpaceLink — bookmarks and a random note: the names and the ways in. What they
 * do is fetched when it is first asked for.
 */
import { useEffect } from 'react'

import { isMarkdown } from '../../core/vault/paths'
import { whyNot, whyNotMake } from '../../core/vault/access'
import { useAppStore, whenMoved } from '../../state/store'
import type { NotePath, Tab } from '../../types'
import { dialogComing } from '../ask'
import type { CommandSpec } from '../commands'
import { editorOf } from '../editor/activeEditor'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack } from './types'

const store = () => useAppStore.getState()

/** The note the bookmarks are in. */
export function bookmarksPath(): NotePath {
  const named = store()
    .settings.bookmarksNote.split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('/')
  if (named === '') return 'Bookmarks.md'
  return isMarkdown(named) ? named : `${named}.md`
}

/** What keeps this device from changing the bookmarks, in words; null when nothing does. */
export function whyNoBookmarks(): string | null {
  const { adapter, notes } = store()
  if (adapter?.writable !== true) return 'This vault is read-only.'
  const path = bookmarksPath()
  return notes.has(path) ? whyNot(adapter, path) : whyNotMake(adapter, path)
}

const may = (): boolean => whyNoBookmarks() === null

/** What is loaded for it may be out of reach. */
async function parts(run: (parts: typeof import('../findingParts')) => unknown): Promise<void> {
  let module
  try {
    module = await import('../findingParts')
  } catch {
    store().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
    return
  }
  await run(module)
}

const bookmarking = (run: (module: typeof import('../bookmarking')) => unknown): Promise<void> => parts((module) => run(module.bookmarking))

/** Whether there is something in the tab that a bookmark can lead to. */
const canKeep = (tab: Tab | null): tab is Tab =>
  tab !== null && (tab.kind === 'graph' || (tab.path !== null && tab.path !== undefined && !['tasks', 'changes', 'review', 'search'].includes(tab.kind)))

export const bookmarkTab = (tab: Tab): Promise<void> => bookmarking((module) => module.bookmarkTab(tab))

/** Whether `Add` has something to add, and may. */
export const canBookmark = (tab: Tab | null): tab is Tab => canKeep(tab) && may()

const inEditor = (): boolean => {
  const tab = store().activeTab()
  return tab?.kind === 'note' && Boolean(tab.path) && editorOf(store().activePaneId) !== null && may()
}

const commands = (): CommandSpec[] => [
  {
    id: 'finding:bookmark',
    title: store().activeTab()?.kind === 'note' ? 'Bookmark this note' : 'Bookmark this tab',
    section: 'File',
    enabled: () => canBookmark(store().activeTab()),
    run: () => {
      const tab = store().activeTab()
      if (tab) void bookmarkTab(tab)
    },
  },
  {
    id: 'finding:bookmark-heading',
    title: 'Bookmark this heading',
    section: 'Editor',
    enabled: inEditor,
    run: () => bookmarking((module) => module.bookmarkHeading()),
  },
  {
    id: 'finding:bookmark-block',
    title: 'Bookmark this block',
    section: 'Editor',
    enabled: inEditor,
    run: () => bookmarking((module) => module.bookmarkBlock()),
  },
  { id: 'finding:random', title: 'Open a random note', section: 'Navigation', run: () => bookmarking((module) => module.openRandomNote()) },
  {
    id: 'finding:rename-tag',
    title: 'Rename a tag everywhere…',
    section: 'File',
    enabled: () => store().adapter?.writable === true,
    run: () => {
      dialogComing(import('../findingParts'))
      return parts((module) => module.askForTagToRename())
    },
  },
]

const item = (run: () => unknown, label = 'Bookmark'): ContextMenuItem[] =>
  may() ? [{ id: 'bookmark', label, icon: 'bookmark', onSelect: () => void run() }] : []

/** What this device renames keeps its bookmark. Links to notes follow by themselves, as in any note. */
function Following(): null {
  useEffect(
    () =>
      whenMoved((from, to) => {
        if (from === bookmarksPath() && !store().notes.has(from)) store().updateSettings({ bookmarksNote: to })
        // Most vaults have no such bookmark: then nothing is fetched for it.
        if (store().notes.get(bookmarksPath())?.content.includes('spacelink:folder') && may()) {
          // Out of reach, the bookmark says that its folder is not in the vault.
          import('../findingParts').then(({ bookmarking: module }) => module.moved(from, to), () => undefined)
        }
      }),
    [],
  )
  return null
}

export const finding: Pack = {
  commands,
  fileMenu: (node) => item(() => bookmarking((module) => module.bookmarkFile(node.path))),
  folderMenu: (node) => item(() => bookmarking((module) => module.bookmarkFolder(node.path))),
  tabMenu: (tab) => (canKeep(tab) ? item(() => bookmarkTab(tab)) : []),
  searchActions: (query) => item(() => bookmarking((module) => module.bookmarkSearch(query)), 'Bookmark this search'),
  background: Following,
}
