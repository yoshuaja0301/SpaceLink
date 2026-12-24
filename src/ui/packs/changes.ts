/**
 * SpaceLink — who changed what, and undoing it. This holds the names and the
 * ways in; the views and the undo itself are fetched when they are first used.
 */
import { Suspense, createElement, lazy, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { isDenied } from '../../core/vault/access'
import { useAppStore } from '../../state/store'
import type { NotePath, VaultHistory } from '../../types'
import type { CommandSpec } from '../commands'
import { Guard } from '../Guard'
import { openRightSidebarTab } from '../RightSidebar'
import { UNDO_EVENT, askToUndo, historyHere, useHistoryChecks, useHistoryState } from '../useHistory'
import type { UndoRequest } from '../useHistory'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack } from './types'

const store = () => useAppStore.getState()

const HistoryPanel = lazy(() => import('../HistoryPanel'))
const UndoDialog = lazy(() => import('../UndoDialog'))

/** The note or other file on the screen. */
function activeFile(): NotePath | null {
  const tab = store().activeTab()
  return tab && tab.kind !== 'table' ? tab.path : null
}

/** Beside the note for a note that is open; anything else has no sidebar, and gets the Changes tab. */
export function showHistoryOf(path: NotePath): void {
  if (store().activeNote()?.path === path) openRightSidebarTab('history')
  else store().openChanges({ path })
}

const historyItem = (path: NotePath | null): ContextMenuItem[] =>
  path === null || !historyHere()
    ? []
    : [{ id: 'show-history', label: 'Show history', icon: 'history', onSelect: () => showHistoryOf(path) }]

/** `run` with the history, and with the undo's own code. Not there: said, and nothing is done. */
async function withUndo(run: (undo: typeof import('../undo'), history: VaultHistory) => Promise<void>): Promise<void> {
  const history = historyHere()
  if (!history) return
  try {
    await run(await import('../undo'), history)
  } catch {
    store().pushToast('The undo could not be loaded. Check the connection and try again.', 'error')
  }
}

function commands(): CommandSpec[] {
  const here = (): boolean => historyHere() !== null
  return [
    { id: 'changes:open', title: 'Open changes', section: 'View', enabled: here, run: () => store().openChanges() },
    {
      id: 'changes:note-history',
      title: "Show this note's history",
      section: 'View',
      enabled: () => here() && activeFile() !== null,
      run: () => showHistoryOf(activeFile()!),
    },
    {
      id: 'changes:undo-last-ai',
      title: 'Undo the last AI change to this note',
      section: 'File',
      enabled: () => {
        const path = activeFile()
        return here() && path !== null && !isDenied(store().adapter, path)
      },
      run: () => {
        const path = activeFile()
        if (path !== null) return withUndo((undo, history) => undo.undoLastByAi(history, path))
      },
    },
    { id: 'changes:undo-all-ai', title: 'Undo everything an AI did…', section: 'File', enabled: here, run: () => askToUndo() },
    {
      id: 'changes:deleted',
      title: 'Show deleted notes',
      section: 'View',
      enabled: here,
      run: () => store().openChanges({ filter: 'deleted' }),
    },
  ]
}

/** Follows the history, and shows the undo dialog when it is asked for. */
function Background(): ReactElement | null {
  useHistoryChecks()
  const [request, setRequest] = useState<UndoRequest | null>(null)
  const epoch = useAppStore((state) => state.vaultEpoch)
  useEffect(() => {
    const open = (event: Event): void => setRequest((event as CustomEvent<UndoRequest>).detail)
    window.addEventListener(UNDO_EVENT, open)
    return () => window.removeEventListener(UNDO_EVENT, open)
  }, [])
  // It is about the vault that was open.
  useEffect(() => setRequest(null), [epoch])
  if (!request) return null
  return createElement(
    Guard,
    {
      quiet: true,
      onError: (reason: string) => {
        store().pushToast(`Could not show the undo. ${reason}`, 'error')
        setRequest(null)
      },
      children: createElement(Suspense, { fallback: null }, createElement(UndoDialog, { request, onClose: () => setRequest(null) })),
    },
  )
}

export const changes: Pack = {
  commands,
  fileMenu: (node) => historyItem(node.path),
  tabMenu: (tab) => historyItem(tab.kind === 'table' ? null : tab.path),
  useRibbon: () =>
    useHistoryState() === null ? null : [{ icon: 'history', label: 'Changes', run: () => store().openChanges() }],
  useStatus() {
    const state = useHistoryState()
    if (!state || state.working) return null
    const title = state.problem ?? 'Changes are not written down at the moment, so they cannot be undone.'
    return [{ text: 'History is off', title, run: () => store().openChanges() }]
  },
  tabs: { changes: { title: () => 'Changes', icon: 'history', view: lazy(() => import('../ChangesView')) } },
  sidebar: [
    {
      id: 'history',
      label: 'History',
      useShown: () => useHistoryState() !== null,
      view: () =>
        createElement(
          Suspense,
          { fallback: createElement('div', { className: 'empty-state' }, 'Loading the history…') },
          createElement(HistoryPanel),
        ),
    },
  ],
  background: Background,
}
