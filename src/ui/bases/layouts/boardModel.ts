/**
 * SpaceLink — the columns of a board, and what a change to them writes in the
 * file. No screen here.
 *
 * The columns are the groups of the query. `groupOrder` in the file says which
 * are shown and in what order, so hiding, moving and adding one all write that
 * list, and no note changes.
 */
import type { BaseChange, BaseGroup, BaseRow, PropertyId } from '../../../core/bases/types'
import type { NotePath } from '../../../types'
import { groupId } from '../layoutProps'

export interface Column {
  id: string
  group: BaseGroup
  label: string
  rows: BaseRow[]
}

/** Whether a card can go to another column: only by a property of the note, or by its folder. */
export const canMove = (property: PropertyId): boolean => property.startsWith('note.') || property === 'file.folder'

/** The columns, with the cards that were just moved where they are going, on top so that they are seen. */
export function columnsOf(groups: readonly BaseGroup[], moved: ReadonlyMap<NotePath, string>): Column[] {
  const columns = groups.map((group): Column => ({ id: groupId(group), group, label: group.key === null ? group.label || 'None' : group.label, rows: group.rows }))
  if (moved.size === 0) return columns
  const there = new Set(columns.map(({ id }) => id))
  const coming = new Map<string, BaseRow[]>()
  for (const column of columns) {
    column.rows = column.rows.filter((row) => {
      const to = moved.get(row.path)
      if (to === undefined || to === column.id || !there.has(to)) return true
      coming.set(to, [...(coming.get(to) ?? []), row])
      return false
    })
  }
  for (const column of columns) column.rows = [...(coming.get(column.id) ?? []), ...column.rows]
  return columns
}

/** Where every card is by the notes themselves. */
export function placesOf(groups: readonly BaseGroup[]): Map<NotePath, string> {
  return new Map(groups.flatMap((group) => group.rows.map((row) => [row.path, groupId(group)] as const)))
}

type Order = (string | null)[]
export const orderOf = (columns: readonly Pick<Column, 'group'>[]): Order => columns.map(({ group }) => group.key)

/** One column to the left (-1) or to the right (1); null at the edge. */
export function moveColumn(order: Order, at: number, by: -1 | 1): Order | null {
  if (at < 0 || at + by < 0 || at + by >= order.length) return null
  const next = [...order]
  ;[next[at], next[at + by]] = [next[at + by]!, next[at]!]
  return next
}

/** A new column goes last, but before `None` when that is last. Null when it is there already. */
export function addColumn(order: Order, name: string): Order | null {
  if (order.includes(name)) return null
  return order.at(-1) === null ? [...order.slice(0, -1), name, null] : [...order, name]
}

export const orderChange = (index: number, order: Order | undefined): BaseChange => ({
  kind: 'view',
  index,
  key: 'groupOrder',
  value: order,
})
