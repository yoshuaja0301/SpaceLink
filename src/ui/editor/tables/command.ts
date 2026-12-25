/** SpaceLink — a command of `packs/tables.ts` in an editor: in the cell in use, or in the lines of a table that is shown as text. */
import type { EditorView } from '@codemirror/view'

import { useAppStore } from '../../../state/store'
import { runTableAction, tableOfCursor, whyBarred } from './actions'
import type { TableActionId } from './labels'
import { tableInUse } from './TableView'

export function runTableCommand(view: EditorView, id: TableActionId): void {
  const found = tableOfCursor(view.state)
  const isFromRight = tableInUse(view)?.isFromRight ?? false
  const why = found ? whyBarred(id, found, isFromRight) : 'The cursor is in no table.'
  if (why !== false) useAppStore.getState().pushToast(why, 'info')
  view.focus()
  runTableAction(view, id, { isFromRight })
}
