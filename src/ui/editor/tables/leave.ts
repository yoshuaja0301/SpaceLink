/** SpaceLink — out of a table, into the text above or below it. */
import type { EditorView } from '@codemirror/view'

import { parseFrontmatter } from '../../../core/markdown/parse'
import type { BlockPlace } from '../blocks/types'

/**
 * The cursor goes to the line beside the table. Where there is none, or only the
 * properties of the note, one is made; with `isOwnLine` also where that line has words.
 */
export function beyondTable(view: EditorView, place: BlockPlace, isBelow: boolean, isOwnLine = false): void {
  const range = place.range()
  if (!range) return
  const { doc } = view.state
  const at = isBelow ? range.to : range.from
  const isAtEdge = isBelow ? at === doc.length || (isOwnLine && doc.lineAt(at + 1).text.trim() !== '') : at === 0 || at <= parseFrontmatter(doc.toString()).bodyOffset
  view.dispatch({
    ...(isAtEdge && { changes: { from: at, insert: '\n' }, userEvent: 'input' }),
    selection: { anchor: isBelow ? at + 1 : isAtEdge ? at : at - 1 },
    scrollIntoView: true,
  })
  view.focus()
}
