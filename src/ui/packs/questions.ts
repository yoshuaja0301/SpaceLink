/**
 * SpaceLink — Ask your notes: a question answered from one's own notes. This
 * holds the ways in; the tab, and what finds and asks, are fetched when they
 * are first wanted.
 */
import { lazy } from 'react'

import { useAppStore } from '../../state/store'
import { askAnywhere, newConversation } from '../useAsk'
import type { Pack } from './types'

const store = () => useAppStore.getState()
const view = () => import('../AskView')

/** Goes to the one tab there is, where it is on the screen already, else in this pane. */
function open(): void {
  const { panes, activePaneId, openView } = store()
  const has = panes.filter(({ tabs }) => tabs.some(({ kind }) => kind === 'ask'))
  openView('ask', { paneId: (has.find(({ id }) => id === activePaneId) ?? has[0])?.id })
  // Where it cannot be fetched, its tab says so.
  void view().then(({ focusField }) => focusField(), () => {})
}

export const questions: Pack = {
  commands: () => [{ id: 'ask:open', title: 'Ask your notes', section: 'View', shortcut: 'Mod+J', enabled: () => store().adapter !== null, run: open }],
  folderMenu: ({ path }) => [
    {
      id: 'ask-folder',
      label: 'Ask about this folder…',
      icon: 'ask',
      onSelect: () => {
        newConversation(path)
        open()
      },
    },
  ],
  searchActions: (query) => [
    {
      id: 'ask-this',
      label: 'Ask this',
      icon: 'ask',
      onSelect: () => {
        open()
        void askAnywhere(query)
      },
    },
  ],
  useRibbon: () => [{ icon: 'ask', label: 'Ask your notes', run: open }],
  tabs: { ask: { title: () => 'Ask', icon: 'ask', view: lazy(view) } },
}
