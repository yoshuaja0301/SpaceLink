/**
 * SpaceLink — what every way of drawing a view of a base is given: table,
 * list, cards, board and calendar.
 *
 * A layout draws rows and says what the reader did. The screen around it knows
 * the file, the notes and the rights, and does the work.
 */
import type { PropertyValue } from '../../core/markdown/frontmatter'
import type { BaseChange, BaseGroup, BaseModel, BaseResult, BaseRow, BaseViewModel, PropertyId } from '../../core/bases/types'
import type { NotePath } from '../../types'

/** `undefined` removes the property. */
export type PropertyChange = readonly [property: PropertyId, value: PropertyValue | undefined]

export interface LayoutProps {
  model: BaseModel
  view: BaseViewModel
  viewIndex: number
  /** What to draw: after the filters, the search, the sort and the limit. */
  result: BaseResult
  /** Whether notes of this vault can be changed at all. For one value of one row, ask `locked`. */
  writable: boolean
  narrow: boolean
  /** The groups that are folded, by `groupId`. */
  collapsed: ReadonlySet<string>
  toggleGroup(id: string): void
  open(path: NotePath, options?: { newTab?: boolean }): void
  /**
   * Set a property of a note; `undefined` removes it. `file.folder` moves the
   * file, and `file.name` or `file.basename` renames it. Answers whether that
   * was done; why it was not has been said by then, in a toast.
   */
  edit(row: BaseRow, property: PropertyId, value: PropertyValue | undefined): Promise<boolean>
  /** Several properties of one note as one change: all of them, or none. No `file.` ones. */
  editMany(row: BaseRow, changes: readonly PropertyChange[]): Promise<boolean>
  /** Why this value cannot be changed here, as the title to show; undefined when it can. */
  locked(row: BaseRow, property: PropertyId): string | undefined
  /** Make a note that this view shows, in `group` if one is given, with `properties` besides, and open it beside this. */
  create(group?: BaseGroup, properties?: Record<string, PropertyValue>): void
  /** Why the rules let no such note be made, as the title to show; undefined when they do. */
  noNew(group?: BaseGroup): string | undefined
  /** Change the `.base` file, or only the screen where the file cannot be changed. */
  change(changes: BaseChange[]): void
  /** What a property is called on the screen. */
  label(property: PropertyId): string
}

/** What a group is remembered by in `collapsed`. The group `None` has no text, so it cannot be mixed up with one named so. */
export const groupId = (group: Pick<BaseGroup, 'key'>): string => (group.key === null ? 'none' : `=${group.key}`)
