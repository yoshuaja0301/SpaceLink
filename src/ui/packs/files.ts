/**
 * SpaceLink — files: a copy, another folder, the file manager, and
 * notes written for other apps. The dialogs are fetched when they are asked for.
 */
import { useEffect } from 'react'

import { whyNotMake } from '../../core/vault/access'
import { isMarkdown } from '../../core/vault/paths'
import { connectionOf } from '../../core/vault/remoteVault'
import { dirname, joinPath, useAppStore } from '../../state/store'
import type { NotePath, Tab } from '../../types'
import { searchFor } from '../appLinks'
import { askToConvert, askWhereTo } from '../ask'
import type { CommandSpec } from '../commands'
import { ANY_NOTE, whyFixed } from '../files/folders'
import { pickUpMoves } from '../files/unfinished'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack } from './types'

const store = () => useAppStore.getState()

/** An item that can do nothing in a vault that is read-only, or for the reason given. */
function writing(item: ContextMenuItem, why: string | null): ContextMenuItem {
  const reason = store().adapter?.writable ? why : 'This vault is read-only.'
  return reason === null ? item : { ...item, disabled: true, title: reason }
}

const whyNoCopy = (path: NotePath): string | null =>
  whyNotMake(store().adapter, joinPath(dirname(path), ANY_NOTE), isMarkdown(path) ? 'notes' : 'files')

async function copy(path: NotePath): Promise<void> {
  try {
    await (await import('../files/copyFile')).copyFile(path)
  } catch {
    store().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
  }
}

const moveItem = (path: string, isFolder: boolean): ContextMenuItem =>
  writing({ id: 'move-to', label: 'Move to…', icon: 'folder', onSelect: () => askWhereTo({ path, isFolder }) }, whyFixed(path, isFolder))

/** The notes this computer keeps, in its own app: only their files are here to be shown. */
const isOwnVault = (): boolean => 'isTauri' in window && connectionOf(store().adapter)?.url === window.location.origin

/** The page has no way into the app, and gets none: the app catches this address and checks it (`src-tauri/src/links.rs`). */
const reveal = (path: string): void => void window.open(`spacelink-reveal:${encodeURIComponent(path)}`, '_blank', 'noopener')

const revealItem = (path: string): ContextMenuItem[] =>
  isOwnVault() ? [{ id: 'reveal', label: 'Show in file manager', icon: 'folder-open', onSelect: () => reveal(path) }] : []

const itemsFor = (path: NotePath): ContextMenuItem[] => [
  writing({ id: 'copy-file', label: 'Make a copy', icon: 'copy', onSelect: () => void copy(path) }, whyNoCopy(path)),
  moveItem(path, false),
  ...revealItem(path),
]

/** A `"` cannot be written in a search, so a name with one is searched for in parts, wherever they stand. */
const inFolder = (folder: string): string =>
  !folder.includes('"') ? `folder:"${folder}" ` : `${folder}/`.split('"').filter((part) => part !== '').map((part) => `path:"${part}" `).join('')

const fileOf = (tab: Pick<Tab, 'kind' | 'path'> | null): NotePath | null => (tab && tab.kind !== 'table' ? tab.path : null)
const fileHere = (): NotePath | null => fileOf(store().activeTab())

const commands = (): CommandSpec[] => {
  const forFile = (id: string, title: string, can: (path: NotePath) => boolean, run: (path: NotePath) => unknown): CommandSpec => ({
    id,
    title,
    section: 'File',
    enabled: () => {
      const path = fileHere()
      return path !== null && can(path)
    },
    run: () => void run(fileHere()!),
  })
  const writable = (): boolean => store().adapter?.writable === true
  return [
    forFile('files:copy', 'Make a copy of this file', (path) => writable() && whyNoCopy(path) === null, copy),
    forFile('files:move', 'Move this file to another folder', (path) => writable() && whyFixed(path, false) === null, (path) => askWhereTo({ path, isFolder: false })),
    forFile('files:reveal', 'Show this file in the file manager', isOwnVault, reveal),
    { id: 'files:convert', title: 'Convert formatting from other apps', section: 'File', enabled: writable, run: () => askToConvert({ folder: '' }) },
  ]
}

/** Lets the links follow a folder whose page was closed while it was moved. */
function Background(): null {
  useEffect(pickUpMoves, [])
  return null
}

export const files: Pack = {
  commands,
  fileMenu: (node) => itemsFor(node.path),
  folderMenu: ({ path }) => [
    { id: 'search-in', label: 'Search in this folder', icon: 'search', onSelect: () => searchFor(inFolder(path)) },
    moveItem(path, true),
    ...revealItem(path),
    writing({ id: 'convert', label: 'Convert formatting…', icon: 'edit', onSelect: () => askToConvert({ folder: path }) }, null),
  ],
  tabMenu: (tab) => {
    const path = fileOf(tab)
    return path === null ? [] : itemsFor(path)
  },
  background: Background,
}
