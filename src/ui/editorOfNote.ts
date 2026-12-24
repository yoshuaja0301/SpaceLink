import type { EditorView } from '@codemirror/view'

import { useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { editorOf } from './editor/activeEditor'

/** The editor the note at `path` is open in, of the pane in use first; null when it is in none. */
export function editorOfNote(path: NotePath): EditorView | null {
  const { panes, activePaneId } = useAppStore.getState()
  const shown = panes.filter((pane) => pane.tabs.find((tab) => tab.id === pane.activeTabId)?.path === path)
  for (const { id } of shown.sort((a, b) => Number(b.id === activePaneId) - Number(a.id === activePaneId))) {
    const view = editorOf(id)
    // A pane that just went to another note may have the editor of the one before.
    if (view?.dom.closest<HTMLElement>('.editor-host')?.dataset.path === path) return view
  }
  return null
}
