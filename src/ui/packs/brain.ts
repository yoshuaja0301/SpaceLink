/**
 * SpaceLink — *Neurons*: the notes as a network of nerve cells, and what is done
 * to them as it happens. This holds the names and the ways in; the picture is
 * fetched when it is first opened. Its kind of tab, its commands and its link are
 * called `brain`, as they were when it first came: tabs, keys and links that
 * somebody has go on working.
 */
import { lazy } from 'react'

import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import type { ContextMenuItem } from '../useContextMenu'
import type { Pack } from './types'

const store = () => useAppStore.getState()
const view = () => import('../brain/BrainView')

/** Opens the neurons at one note: where it is on the screen already, else in this pane. */
export function showInBrain(path: NotePath): void {
  const { panes, activePaneId, openView } = store()
  const shown = panes.filter(({ tabs, activeTabId }) => tabs.some(({ id, kind }) => id === activeTabId && kind === 'brain'))
  const there = shown.find(({ id }) => id === activePaneId) ?? shown[0]
  openView('brain', there && { paneId: there.id })
  // Where it cannot be fetched, its tab says so.
  void view().then(({ showNote }) => showNote(path), () => {})
}

const item = (path: NotePath | null): ContextMenuItem[] =>
  path !== null && store().notes.has(path) ? [{ id: 'show-in-brain', label: 'Show in Neurons', icon: 'brain', onSelect: () => showInBrain(path) }] : []

const open = (): void => store().openView('brain')

export const brain: Pack = {
  commands: ({ activePath }) => [
    // Whoever knows them by their first name, or by its Indonesian word, still finds them.
    { id: 'brain:open', title: 'Open neurons', also: ['Open living brain', 'otak'], section: 'View', enabled: () => store().adapter !== null, run: open },
    {
      id: 'brain:note',
      title: 'Show this note in Neurons',
      also: ['Show this note in the brain', 'otak'],
      section: 'View',
      enabled: () => activePath !== null && store().notes.has(activePath),
      run: () => showInBrain(activePath!),
    },
  ],
  fileMenu: ({ path }) => item(path),
  tabMenu: ({ kind, path }) => (kind === 'note' ? item(path) : []),
  useRibbon: () => [{ icon: 'brain', label: 'Neurons', run: open }],
  tabs: { brain: { title: () => 'Neurons', icon: 'brain', view: lazy(view) } },
}
