/**
 * SpaceLink — tables in the editor. All that the editor knows of them is here:
 * `setup.ts` puts `tableKeys` and `tableSupport` into it, and the frame of
 * `blocks/` draws with `tableBlocks`.
 */
import type { Extension } from '@codemirror/state'
import type { KeyBinding } from '@codemirror/view'

import { readTable } from '../../../core/markdown/table'
import '../../../styles/tables.css'
import { htmlKind } from '../blocks/kinds'
import type { BlockKind } from '../blocks/types'
import { sourceKeys } from './sourceKeys'
import { support } from './support'
import { TableView } from './TableView'

/** Written in as it is drawn. */
const table: BlockKind = {
  name: 'table',
  matches: ({ type, depth }, source) => type === 'table' && depth === 0 && readTable(source) !== null,
  draw: (place) => new TableView(place),
  whenTouched: 'drawing',
}

/** In a list or a quote, or with more cells in a row than there are columns: as in reading, and written in as text. */
const tableToRead = htmlKind({
  name: 'table-to-read',
  matches: ({ type }, source) => type === 'table' && !/^\s*(?:[-*+]|\d+[.)])\s/.test(source),
  label: (dom) => `Table, ${dom.querySelector('tr')?.cells.length ?? 0} columns, ${dom.querySelectorAll('tr').length} rows`,
})

/** The kinds of table that are drawn, the first that matches first. */
export const tableBlocks: readonly BlockKind[] = [table, tableToRead]

/** Keys for the lines of a table that is shown as text. They come before those of the editor. */
export const tableKeys: readonly KeyBinding[] = sourceKeys

/** What else the tables need in an editor: a field of its state, a listener. */
export const tableSupport: Extension = support
