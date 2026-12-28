/**
 * SpaceLink — the living brain: the notes as a brain that turns, and what is
 * done to them as it happens. This holds the names and the ways in; the brain
 * is fetched when it is first opened.
 */
import { lazy } from 'react'

import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack } from './types'

const store = () => useAppStore.getState()
const view = () => import('../brain/BrainView')

/** Opens the brain at one note: where it is on the screen already, else in this pane. */
export function showInBrain(path: NotePath): void {
  const { panes, activePaneId, openView } = store()
  const shown = panes.filter(({ tabs, activeTabId }) => tabs.some(({ id, kind }) => id === activeTabId && kind === 'brain'))
  const there = shown.find(({ id }) => id === activePaneId) ?? shown[0]
  openView('brain', there && { paneId: there.id })
  // Where it cannot be fetched, its tab says so.
  void view().then(({ showNote }) => showNote(path), () => {})
}

const item = (path: NotePath | null): ContextMenuItem[] =>
  path !== null && store().notes.has(path) ? [{ id: 'show-in-brain', label: 'Show in the brain', icon: 'brain', onSelect: () => showInBrain(path) }] : []

const open = (): void => store().openView('brain')

export const brain: Pack = {
  commands: ({ activePath }) => [
    { id: 'brain:open', title: 'Open living brain', section: 'View', enabled: () => store().adapter !== null, run: open },
    {
      id: 'brain:note',
      title: 'Show this note in the brain',
      section: 'View',
      enabled: () => activePath !== null && store().notes.has(activePath),
      run: () => showInBrain(activePath!),
    },
  ],
  fileMenu: ({ path }) => item(path),
  tabMenu: ({ kind, path }) => (kind === 'note' ? item(path) : []),
  useRibbon: () => [{ icon: 'brain', label: 'Living brain', run: open }],
  tabs: { brain: { title: () => 'Living brain', icon: 'brain', view: lazy(view) } },
}
