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
import { dialogComes, fetched } from '../lazy'
import { openRightSidebarTab } from '../RightSidebar'
import { UNDO_EVENT, askToUndo, historyHere, useHistoryChecks, useHistoryState } from '../useHistory'
import type { UndoRequest } from '../useHistory'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack, PackStatus } from './types'

const store = () => useAppStore.getState()

const HistoryPanel = lazy(() => import('../HistoryPanel'))
const UndoDialog = fetched(null, () => import('../UndoDialog'), dialogComes)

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
    store().pushToast('The undo could not be loaded. Check the connection and try again, or reload the app.', 'error')
  }
}

function commands(): CommandSpec[] {
  const here = (): boolean => historyHere() !== null
  return [
    { id: 'changes:open', title: 'Open changes', section: 'View', enabled: here, run: () => store().openChanges() },
    {
      id: 'changes:review',
      title: 'Review waiting changes',
      section: 'View',
      enabled: () => historyHere()?.proposals !== undefined,
      run: () => store().openChanges({ waiting: true }),
    },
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

/** How long until the code that follows the suggestions is asked for once more. */
const AGAIN_MS = 30_000

/** Follow what AIs suggest, on a server that keeps it: how much waits, and that something new does. */
function useSuggestions(): void {
  const history = useAppStore((state) => state.adapter?.history)
  useEffect(() => {
    if (!history?.proposals) return undefined
    let over = false
    let stop = (): void => {}
    let timer: ReturnType<typeof setTimeout> | undefined
    const start = (): void =>
      void import('../waiting').then(
        ({ followWaiting }) => {
          if (!over) stop = followWaiting(history)
        },
        () => {
          if (!over) timer = setTimeout(start, AGAIN_MS)
        },
      )
    start()
    return () => {
      over = true
      clearTimeout(timer)
      stop()
    }
  }, [history])
}

/** Follows the history, and shows the undo dialog when it is asked for. */
function Background(): ReactElement | null {
  useHistoryChecks()
  useSuggestions()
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
      children: createElement(UndoDialog, { request, onClose: () => setRequest(null) }),
    },
  )
}

export const changes: Pack = {
  commands,
  fileMenu: (node) => historyItem(node.path),
  tabMenu: (tab) => historyItem(tab.kind === 'table' ? null : tab.path),
  useRibbon() {
    const here = useHistoryState() !== null
    const badge = useAppStore((state) => state.waitingCount)
    return here ? [{ icon: 'history', label: badge ? `Changes, ${badge} waiting` : 'Changes', badge, run: () => store().openChanges(badge ? { waiting: true } : undefined) }] : null
  },
  useStatus() {
    const state = useHistoryState()
    const waiting = useAppStore((now) => now.waitingCount)
    const items: PackStatus[] = []
    if (waiting) {
      items.push({
        text: `${waiting} waiting`,
        title: 'What AIs have suggested, for you to accept or reject',
        onPhones: true,
        run: () => store().openChanges({ waiting: true }),
      })
    }
    if (state && !state.working) {
      const title = state.problem ?? 'Changes are not written down at the moment, so they cannot be undone.'
      items.push({ text: 'History is off', title, run: () => store().openChanges() })
    }
    return items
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
