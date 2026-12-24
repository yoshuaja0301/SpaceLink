/** SpaceLink — copying from a base. */
import { copiedText } from '../../core/bases/exportView'
import type { BaseRow, PropertyId } from '../../core/bases/types'

/** Cells as a spreadsheet takes them: a tab between two, and each row in one line. */
export const asCells = (rows: readonly BaseRow[], properties: readonly PropertyId[]): string =>
  rows.map((row) => properties.map((id) => copiedText(row, id).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')
