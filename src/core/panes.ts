/**
 * SpaceLink — panes in columns and rows.
 *
 * The list of panes is flat. One with `under` stands below the pane before it,
 * the others begin a column. So whatever only wants the next pane need not know
 * of rows, and a version that does not know `under` shows them side by side.
 */
export const MAX_COLUMNS = 3
export const MAX_ROWS = 2

export type PaneSide = 'right' | 'under'

/** What of a pane says where it stands. */
export interface Placed {
  id: string
  under?: boolean
}

function toTop<P extends { under?: boolean }>(pane: P): P {
  const { under: _, ...rest } = pane
  return rest as P
}

/** The list with every column begun by a pane that is not `under`, and none of more than `MAX_ROWS`. */
export function mended<P extends { under?: boolean }>(panes: readonly P[]): P[] {
  let rows = 0
  return panes.map((pane) => {
    rows = pane.under === true && rows > 0 && rows < MAX_ROWS ? rows + 1 : 1
    return rows === 1 && pane.under !== undefined ? toTop(pane) : pane
  })
}

/** From left to right, each from the top. */
export function columnsOf<P extends { under?: boolean }>(panes: readonly P[]): P[][] {
  const columns: P[][] = []
  for (const pane of mended(panes)) {
    if (pane.under) columns.at(-1)!.push(pane)
    else columns.push([pane])
  }
  return columns
}

/** The list without a pane. The one below it takes its place at the top of the column. */
export function withoutPane<P extends Placed>(panes: readonly P[], id: string): P[] {
  return columnsOf(panes).flatMap((column) => mended(column.filter((pane) => pane.id !== id)))
}

/** Why there is no room for a pane on this side of `id`, or null. */
export function whyNotSplit(panes: readonly Placed[], id: string, side: PaneSide): string | null {
  const columns = columnsOf(panes)
  if (side === 'right') return columns.length < MAX_COLUMNS ? null : 'There is room for three panes beside each other.'
  const column = columns.find((one) => one.some((pane) => pane.id === id))
  return (column?.length ?? 0) < MAX_ROWS ? null : 'There is room for two panes below each other.'
}

/** The list with `pane` on this side of `id`, or null where there is no room. */
export function withNewPane<P extends Placed>(panes: readonly P[], id: string, side: PaneSide, pane: P): P[] | null {
  if (!panes.some((one) => one.id === id) || whyNotSplit(panes, id, side) !== null) return null
  return columnsOf(panes).flatMap((column) => {
    if (!column.some((one) => one.id === id)) return column
    return [...column, side === 'under' ? { ...pane, under: true } : toTop(pane)]
  })
}

/**
 * The list once a tab of `from` has moved into `pane`, on this side of `at`;
 * null where there is no room, or nothing would change. `isOnly`: it was the
 * only tab of its pane, which then goes and leaves its room.
 */
export function withTabSplitOff<P extends Placed>(
  panes: readonly P[],
  from: string,
  isOnly: boolean,
  at: string,
  side: PaneSide,
  pane: P,
): P[] | null {
  if (isOnly && from === at) return null
  return withNewPane(isOnly ? withoutPane(panes, from) : panes, at, side, pane)
}

/** The pane on that side of `id`: in the same row, or the last of a shorter column. */
export function paneBeside<P extends Placed>(
  panes: readonly P[],
  id: string,
  side: 'left' | 'right' | 'above' | 'below',
): P | undefined {
  const columns = columnsOf(panes)
  const at = columns.findIndex((column) => column.some((pane) => pane.id === id))
  const own = columns[at]
  if (!own) return undefined
  const row = own.findIndex((pane) => pane.id === id)
  if (side === 'above') return own[row - 1]
  if (side === 'below') return own[row + 1]
  const next = columns[at + (side === 'left' ? -1 : 1)]
  return next?.[Math.min(row, next.length - 1)]
}

/** The pane to go on in when `id` closes: the other one of its column, or the one before it. */
export function paneToGoTo<P extends Placed>(panes: readonly P[], id: string): P | undefined {
  const at = panes.findIndex((pane) => pane.id === id)
  return paneBeside(panes, id, 'above') ?? paneBeside(panes, id, 'below') ?? panes[at - 1] ?? panes[at + 1]
}

/** Where in a pane a tab is dropped: on its right or its lower quarter, or null for the pane itself. */
export function dropSide(x: number, y: number, box: { left: number; top: number; width: number; height: number }): PaneSide | null {
  if (box.width <= 0 || box.height <= 0) return null
  const [across, down] = [(x - box.left) / box.width, (y - box.top) / box.height]
  if (Math.max(across, down) < 0.75) return null
  return across > down ? 'right' : 'under'
}
