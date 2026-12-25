/** SpaceLink — Tab in a table that is shown as text: from cell to cell, and a new row after the last one. */
import type { EditorView, KeyBinding } from '@codemirror/view'

import { placeOf } from '../../../core/markdown/table'
import { runTableAction, tableOfCursor } from './actions'

const goBy = (by: 1 | -1) => (view: EditorView): boolean => {
  const { state } = view
  const { main, ranges } = state.selection
  if (state.readOnly || ranges.length > 1 || !main.empty) return false
  const found = tableOfCursor(state)
  if (!found) return false
  const { from, table, at } = found
  const next = at.row * table.columns + at.column + by
  if (next < 0) return true
  const row = Math.floor(next / table.columns)
  if (row === table.rows.length) return runTableAction(view, 'row-below') && toStartOfRow(view)
  const start = from + placeOf(table, row, next % table.columns)
  const cell = table.rows[row]!.cells[next % table.columns]
  view.dispatch({ selection: { anchor: start, head: start + (cell ? cell.to - cell.from : 0) }, scrollIntoView: true, userEvent: 'select' })
  return true
}

function toStartOfRow(view: EditorView): boolean {
  const found = tableOfCursor(view.state)
  if (found) view.dispatch({ selection: { anchor: found.from + placeOf(found.table, found.at.row, 0) }, scrollIntoView: true, userEvent: 'select' })
  return true
}

export const sourceKeys: readonly KeyBinding[] = [{ key: 'Tab', run: goBy(1), shift: goBy(-1) }]
