/**
 * SpaceLink — templates, unique notes, and joining and splitting notes. This
 * holds the names and the ways in; the dialogs and what they do are fetched
 * when they are first used.
 */
import { Suspense, createElement, lazy } from 'react'

import { isMarkdown } from '../../core/vault/paths'
import { isDenied } from '../../core/vault/access'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { askForTemplate, askToCompose } from '../ask'
import type { CommandSpec } from '../commands'
import { editorOf } from '../editor/activeEditor'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack } from './types'

const store = () => useAppStore.getState()

const WritingSettings = lazy(() => import('../settings/WritingSettings'))

const writable = (): boolean => store().adapter?.writable === true
const canChange = (path: NotePath): boolean => writable() && !isDenied(store().adapter, path)

/** The note in front, when this device may change it. */
function noteHere(): NotePath | null {
  const tab = store().activeTab()
  return tab?.kind === 'note' && tab.path && canChange(tab.path) ? tab.path : null
}

/** Its editor. */
function editorHere() {
  const view = noteHere() === null ? null : editorOf(store().activePaneId)
  return view && !view.state.readOnly ? view : null
}

const canInsert = (): boolean => editorHere() !== null

/** What is loaded for it may be out of reach. */
async function withInsertions(run: (module: typeof import('../editor/insertions')) => void): Promise<void> {
  try {
    run(await import('../editor/insertions'))
  } catch {
    store().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
  }
}

const insertMoment = (what: 'date' | 'time'): Promise<void> =>
  withInsertions((module) => {
    const view = editorHere()
    if (view) module.insertMoment(view, what)
  })

const commands = (): CommandSpec[] => [
  {
    id: 'writing:unique-note',
    title: 'New unique note',
    section: 'File',
    enabled: writable,
    run: () => withInsertions((module) => void module.newUniqueNote()),
  },
  {
    id: 'writing:merge',
    title: 'Merge this note with another',
    section: 'File',
    enabled: () => noteHere() !== null,
    run: () => askToCompose({ mode: 'merge', path: noteHere()! }),
  },
  {
    id: 'writing:extract',
    title: 'Extract the selection',
    section: 'Editor',
    enabled: () => editorHere()?.state.selection.main.empty === false,
    run: () => askToCompose({ mode: 'extract', path: noteHere()! }),
  },
  {
    id: 'writing:template',
    title: 'Insert template',
    section: 'Editor',
    enabled: canInsert,
    run: () => askForTemplate({ paneId: store().activePaneId }),
  },
  { id: 'writing:date', title: 'Insert the date', section: 'Editor', enabled: canInsert, run: () => insertMoment('date') },
  { id: 'writing:time', title: 'Insert the time', section: 'Editor', enabled: canInsert, run: () => insertMoment('time') },
]

const mergeItem = (path: NotePath | null | undefined): ContextMenuItem[] =>
  path && isMarkdown(path) && canChange(path)
    ? [{ id: 'merge', label: 'Merge with another note…', icon: 'link', onSelect: () => askToCompose({ mode: 'merge', path }) }]
    : []

export const writing: Pack = {
  commands,
  fileMenu: (node) => mergeItem(node.path),
  tabMenu: (tab) => mergeItem(tab.path),
  settings: [
    {
      title: 'Templates and new notes',
      view: () => createElement(Suspense, { fallback: null }, createElement(WritingSettings)),
    },
  ],
}
