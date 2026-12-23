/**
 * SpaceLink — bases: views over notes, kept in a `.base` file. This holds the
 * names and the ways in; the screen, the language and the YAML it is written in
 * are fetched when a base is first opened or made.
 */
import { lazy } from 'react'

import { joinPath, plainName, useAppStore } from '../../state/store'
import { askBase } from '../bases/baseEvents'
import type { CommandSpec } from '../commands'
import type { Pack } from './types'

const store = () => useAppStore.getState()

/** A new base in `folder`: over the notes there, or over all of them. */
async function newBaseIn(folder: string, onlyThose: boolean): Promise<void> {
  try {
    const { newBase } = await import('../../core/bases/baseFile')
    const path = await store().createTextFile(joinPath(folder, 'Untitled.base'), newBase((onlyThose && folder) || undefined))
    if (path !== null) store().openFile(path)
  } catch {
    store().pushToast('The base could not be made. Check the connection and try again.', 'error')
  }
}

/** A base on the screen, and not its text. */
const baseHere = (): boolean => {
  const tab = store().activeTab()
  return tab?.kind === 'base' && tab.mode !== 'edit'
}

const commands = (): CommandSpec[] => [
  {
    id: 'bases:new',
    title: 'New base',
    section: 'File',
    enabled: () => store().adapter?.writable === true,
    run: () => newBaseIn(store().settings.newNoteFolder, false),
  },
  { id: 'bases:add-view', title: 'Add a view to this base', section: 'File', enabled: baseHere, run: () => askBase('add-view') },
  { id: 'bases:copy', title: 'Copy this view as a table', section: 'File', enabled: baseHere, run: () => askBase('copy') },
]

export const bases: Pack = {
  commands,
  folderMenu: (node) =>
    store().adapter?.writable === true
      ? [{ id: 'new-base', label: 'New base here', icon: 'base', onSelect: () => void newBaseIn(node.path ?? '', true) }]
      : [],
  tabs: {
    base: {
      title: (tab) => plainName(tab.path ?? ''),
      icon: 'base',
      view: lazy(() => import('../bases/BaseView').then((m) => ({ default: m.BaseTab }))),
    },
  },
}
