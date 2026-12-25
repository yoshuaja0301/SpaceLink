/** SpaceLink — the names of what can be done with a table. Labels only: the command palette has them in the first download. */
export const TABLE_ACTIONS = [
  ['row-above', 'Add a row above'],
  ['row-below', 'Add a row below'],
  ['column-left', 'Add a column on the left'],
  ['column-right', 'Add a column on the right'],
  ['move-up', 'Move the row up'],
  ['move-down', 'Move the row down'],
  ['move-left', 'Move the column left'],
  ['move-right', 'Move the column right'],
  ['copy-row', 'Copy the row below itself'],
  ['copy-column', 'Copy the column beside itself'],
  ['sort-up', 'Sort by this column, A to Z'],
  ['sort-down', 'Sort by this column, Z to A'],
  ['align-none', 'Align the column as usual'],
  ['align-left', 'Align the column left'],
  ['align-center', 'Align the column in the middle'],
  ['align-right', 'Align the column right'],
  ['line-up', 'Line up the text of the table'],
  ['delete-row', 'Delete the row'],
  ['delete-column', 'Delete the column'],
  ['delete-table', 'Delete the table'],
] as const

export type TableActionId = (typeof TABLE_ACTIONS)[number][0]
