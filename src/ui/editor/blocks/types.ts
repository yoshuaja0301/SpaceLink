/**
 * SpaceLink — the blocks of a note that are drawn while it is written: a
 * callout, a formula, a table, a diagram.
 *
 * This is the seam between the frame that puts them into the editor (`blocks/`)
 * and whoever draws one (`blocks/` itself, and `tables/`). Only types: neither
 * side has to load the other for it.
 *
 * The frame reads the note with `blocksOf`, asks each kind in turn whether a
 * block is its, and puts what the first of them draws in place of the lines. It
 * knows the selection, the height, the group with its name and the button "Edit
 * source" around the drawing; a kind has none of these to care for. A block of
 * no kind stays text.
 */
import type { EditorView } from '@codemirror/view'

import type { Block } from '../../../core/markdown/render'
import type { NotePath } from '../../../types'

/** A block where it stands, and what its drawing may do. */
export interface BlockPlace {
  /** The editor. A change to the note is dispatched here, so that undo is the note's own. */
  view: EditorView
  path: NotePath
  block: Block
  /** Its lines as they are written, without the last line break. In a quote with the `>` before them. */
  source: string
  /**
   * Where these lines stand in the document at this moment: the text above may
   * have changed since. Null when they are gone, and then nothing may be written.
   */
  range(): { from: number; to: number } | null
  /** Clean HTML of a piece of Markdown, as the reading view of this note has it. */
  render(markdown: string): string
  /** False for a reader who may not change the note: no button, no menu, no field. */
  mayWrite: boolean
  /** Show the lines instead of the drawing until the selection leaves them; `at` is an offset in `source`. */
  editSource(at?: number): void
}

/** What stands in place of the lines. */
export interface DrawnBlock {
  dom: HTMLElement
  /** For who does not see it: "Table, 3 columns, 5 rows". */
  label: string
  /**
   * The same block with other lines, or at another place. True when `dom` and
   * `label` show it now; false, or without this, it is drawn anew. While somebody
   * types in the drawing itself this has to answer true, or the field is gone.
   */
  update?(place: BlockPlace): boolean
  /** The arrow keys come into it from the text. True when it has taken the focus. */
  enter?(from: 'above' | 'below'): boolean
  /** Whether the editor sees an event in the drawing as well. It sees none without this. */
  passesOn?(event: Event): boolean
  /** It is taken off the screen. */
  destroy?(): void
}

export interface BlockKind {
  /** Its own, among all kinds: "callout". */
  name: string
  /** Asked for each block of the note after every pause in writing, so it only looks. */
  matches(block: Block, source: string): boolean
  draw(place: BlockPlace): DrawnBlock
  /**
   * What is there when the selection touches the lines: the lines (without
   * this), the drawing still, for one that is written in itself, or both.
   */
  whenTouched?: 'source' | 'drawing' | 'both'
}
