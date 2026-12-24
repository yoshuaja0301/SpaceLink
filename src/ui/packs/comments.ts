/**
 * SpaceLink — comments beside a paragraph or a card: the names and the ways in.
 * The panel, the question and what they do are fetched when they are first used.
 */
import { useAppStore } from '../../state/store'
import { COMMENT_EVENT, askToComment } from '../ask'
import { editorOf } from '../editor/activeEditor'
import { fetched } from '../lazy'
import { openRightSidebarTab } from '../RightSidebar'
import type { Pack } from './types'

const store = () => useAppStore.getState()

/** The panel and the question together: named in one place, the two cost the first download the least. */
export const loadComments = () => import('../CommentsPanel')

/** Whether the cursor is, or was last, in the text of a note this device may change. */
function canComment(): boolean {
  const { activePaneId, activeTab, adapter, notes } = store()
  const state = editorOf(activePaneId)?.state
  const note = notes.get(activeTab()?.path ?? '')
  // The editor of a note that is only to be read says so itself.
  return Boolean(note && state && !state.readOnly && adapter?.writable && state.selection.main.head >= note.parsed.bodyOffset)
}

const comment = (): void => askToComment({ path: store().activeTab()!.path!, paneId: store().activePaneId })

export const comments: Pack = {
  commands: () => [
    { id: 'comments:add', title: 'Comment on this', section: 'Editor', enabled: canComment, run: comment },
    { id: 'comments:open', title: 'Show comments', section: 'View', run: () => openRightSidebarTab('comments') },
    { id: 'comments:all', title: 'Show all comments', section: 'View', run: () => void window.dispatchEvent(new CustomEvent(COMMENT_EVENT)) },
  ],
  tabMenu: (tab) => (tab.id === store().activeTab()?.id && canComment() ? [{ id: 'comment', label: 'Comment on this', icon: 'edit', onSelect: comment }] : []),
  sidebar: [{ id: 'comments', label: 'Comments', onCanvas: true, useShown: () => true, view: fetched('comments', loadComments) }],
}
