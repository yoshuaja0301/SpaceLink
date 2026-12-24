/** SpaceLink — "Insert a footnote", in the editor. */
import type { EditorView } from '@codemirror/view'

import { footnoteStep } from '../../core/footnotes'
import { useAppStore } from '../../state/store'

/** From the text to a new footnote, and from there back to its mark. One step to undo. */
export function insertFootnote(view: EditorView): void {
  view.focus()
  const { state } = view
  // The cursor is an offset in the text with one character for each line end, and so is what comes back.
  const step = footnoteStep(state.doc.toString(), state.selection.main.to)
  if (!step) {
    useAppStore.getState().pushToast('A footnote cannot be put in properties, code or a formula.', 'info')
    return
  }
  if (step.changes.length > 0 && state.readOnly) return
  view.dispatch({ changes: step.changes, selection: { anchor: step.cursor }, scrollIntoView: true, userEvent: 'input' })
}
