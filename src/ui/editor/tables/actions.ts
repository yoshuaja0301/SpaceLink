/**
 * SpaceLink — what can be done with the rows and columns of a table. One list
 * for the keys, the menu, the grips, the bar on a phone and the command palette.
 *
 * Each makes the whole table anew as text and writes only the letters that
 * differ from what the note holds at that moment, as one step for undo.
 */
import { isolateHistory } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

import type { Alignment, CellPlace, Table } from '../../../core/markdown/table'
import {
  addColumn,
  addRow,
  alignColumn,
  cellAt,
  copyColumn,
  copyRow,
  deleteColumn,
  deleteRow,
  lineUp,
  moveColumn,
  moveRow,
  placeOf,
  readTable,
  sortRows,
} from '../../../core/markdown/table'
import { blocksOf } from '../../../core/markdown/render'
import { blocks, rereadBlocks } from '../blocks/drawnBlocks'
import { textChanges } from '../textChanges'
import type { TableActionId } from './labels'

/** The table after it, and the cell to be in then. */
interface Result {
  source: string
  at: CellPlace
}

interface TableAction {
  /** Why it cannot be done here, in words for the menu. */
  barred?: (table: Table, at: CellPlace) => string | false
  run: (table: Table, at: CellPlace) => Result
}

const HEAD = 'The first row holds the names of the columns and stays where it is.'
const inHead = (_table: Table, { row }: CellPlace): string | false => row === 0 && HEAD

const to = (source: string, row: number, column: number): Result => ({ source, at: { row, column } })

const align = (way: Alignment): TableAction => ({ run: (table, { row, column }) => to(alignColumn(table, column, way), row, column) })
const sort = (isDown: boolean): TableAction => ({
  barred: ({ rows }) => rows.length < 3 && 'There is only one row to sort.',
  run: (table, { row, column }) => {
    const source = sortRows(table, column, isDown)
    const { from, to: end } = table.rows[row]!
    // Along with its row, wherever that went.
    const line = source.split('\n').indexOf(table.source.slice(from, end), row === 0 ? 0 : 2)
    return to(source, Math.max(0, line - 1), column)
  },
})

const ACTIONS: Record<Exclude<TableActionId, 'delete-table'>, TableAction> = {
  'row-above': {
    barred: (_table, { row }) => row === 0 && 'Nothing stands above the names of the columns.',
    run: (table, { row, column }) => to(addRow(table, row), row, column),
  },
  'row-below': { run: (table, { row, column }) => to(addRow(table, row + 1), row + 1, column) },
  'column-left': { run: (table, { row, column }) => to(addColumn(table, column), row, column) },
  'column-right': { run: (table, { row, column }) => to(addColumn(table, column + 1), row, column + 1) },
  'move-up': {
    barred: (table, at) => inHead(table, at) || (at.row === 1 && 'It is the first row already.'),
    run: (table, { row, column }) => to(moveRow(table, row, row - 1), row - 1, column),
  },
  'move-down': {
    barred: (table, at) => inHead(table, at) || (at.row === table.rows.length - 1 && 'It is the last row already.'),
    run: (table, { row, column }) => to(moveRow(table, row, row + 1), row + 1, column),
  },
  'move-left': {
    barred: (_table, { column }) => column === 0 && 'It is at the edge already.',
    run: (table, { row, column }) => to(moveColumn(table, column, column - 1), row, column - 1),
  },
  'move-right': {
    barred: ({ columns }, { column }) => column === columns - 1 && 'It is at the edge already.',
    run: (table, { row, column }) => to(moveColumn(table, column, column + 1), row, column + 1),
  },
  'copy-row': { barred: inHead, run: (table, { row, column }) => to(copyRow(table, row), row + 1, column) },
  'copy-column': { run: (table, { row, column }) => to(copyColumn(table, column), row, column + 1) },
  'align-none': align(''),
  'align-left': align('left'),
  'align-center': align('center'),
  'align-right': align('right'),
  'sort-up': sort(false),
  'sort-down': sort(true),
  'line-up': { run: (table, { row, column }) => to(lineUp(table), row, column) },
  'delete-row': {
    barred: inHead,
    run: (table, { row, column }) => to(deleteRow(table, row), Math.min(row, table.rows.length - 2), column),
  },
  'delete-column': {
    barred: ({ columns }) => columns === 1 && 'It is the only column. Delete the table instead.',
    run: (table, { row, column }) => to(deleteColumn(table, column), row, Math.min(column, table.columns - 2)),
  },
}

/** Left is where the later columns are in a table that is read from the right. */
const MIRRORED: Partial<Record<TableActionId, TableActionId>> = {
  'column-left': 'column-right',
  'column-right': 'column-left',
  'move-left': 'move-right',
  'move-right': 'move-left',
}

export interface FoundTable {
  from: number
  to: number
  table: Table
  at: CellPlace
}

/** The table that starts at an offset, or the one around it, whether it is drawn or shown as text. */
export function tableAt(state: EditorState, offset: number, column = 0): FoundTable | null {
  const within = ({ from, to: end }: { from: number; to: number }): boolean => from <= offset && offset <= end
  const place = state.field(blocks, false)?.drawn.find((one) => one.kind.name === 'table' && within(one)) ?? textTable(state, offset)
  const table = place && readTable(state.sliceDoc(place.from, place.to))
  return place && table ? { from: place.from, to: place.to, table, at: cellAt(table, offset - place.from, column) } : null
}

function textTable(state: EditorState, offset: number): { from: number; to: number } | null {
  if (!state.doc.lineAt(offset).text.includes('|')) return null
  const found = blocksOf(state.doc.toString())
    .filter(({ type }) => type === 'table')
    .map((block) => ({ from: state.doc.line(block.from + 1).from, to: state.doc.line(block.to).to }))
  return found.find(({ from, to: end }) => from <= offset && offset <= end) ?? null
}

/** Where a table is that an action is for: the one with the cursor, or what a menu was opened on. */
export type Find = (state: EditorState) => FoundTable | null

export const tableOfCursor: Find = (state) => tableAt(state, state.selection.main.head)

function actionFor(id: TableActionId, isFromRight: boolean): TableAction | null {
  const own = (isFromRight && MIRRORED[id]) || id
  return own === 'delete-table' ? null : ACTIONS[own]
}

/** Why an action cannot be done in a cell; false when it can. */
export const whyBarred = (id: TableActionId, { table, at }: FoundTable, isFromRight = false): string | false =>
  actionFor(id, isFromRight)?.barred?.(table, at) ?? false

/** Write `source` in place of the table, with the cursor in the cell `at`. */
export function writeTable(view: EditorView, { from, table }: FoundTable, { source, at }: Result): boolean {
  if (view.state.readOnly) return false
  const changes = textChanges(table.source, source).map((one) => ({ from: from + one.from, to: from + one.to, insert: one.insert }))
  const next = readTable(source)
  view.dispatch({
    changes,
    ...(next && { selection: { anchor: from + placeOf(next, at.row, at.column) } }),
    // A row at the end would belong to the table only after the next pause.
    effects: rereadBlocks.of(null),
    // One of its own, however soon after the last key.
    annotations: isolateHistory.of('full'),
    userEvent: 'input.table',
  })
  return true
}

function deleteTable(view: EditorView, { from, to: end }: FoundTable): void {
  const { doc } = view.state
  view.dispatch({
    changes: { from, to: Math.min(end + 1, doc.length) },
    selection: { anchor: from },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.table',
    scrollIntoView: true,
  })
}

/** Do it in the table as the note has it now. False when there is none, or it is barred. */
export function runTableAction(view: EditorView, id: TableActionId, { find = tableOfCursor, isFromRight = false }: { find?: Find; isFromRight?: boolean } = {}): boolean {
  const found = find(view.state)
  if (!found || view.state.readOnly || whyBarred(id, found, isFromRight) !== false) return false
  const action = actionFor(id, isFromRight)
  if (action) writeTable(view, found, action.run(found.table, found.at))
  else deleteTable(view, found)
  return true
}
