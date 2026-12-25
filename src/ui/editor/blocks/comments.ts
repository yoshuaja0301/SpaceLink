/**
 * SpaceLink — `%%what readers do not see%%`, in the editor. It is dimmed and has
 * a sign that says so, and it is never hidden: whoever writes has to know what
 * is in the file.
 */
import type { EditorState, Extension, Range } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'

import type { Region } from './drawnBlocks'
import { blocks } from './drawnBlocks'

const EYE = 'M3 3l18 18M10.6 5.1A10 10 0 0 1 22 12a13 13 0 0 1-2.5 3.6M6.5 6.6A13 13 0 0 0 2 12s3.5 7 10 7a10 10 0 0 0 5-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2'

class NotSeen extends WidgetType {
  override eq(): boolean {
    return true
  }

  override toDOM(): HTMLElement {
    const sign = document.createElement('span')
    sign.className = 'cm-comment-sign'
    sign.title = 'Readers do not see this'
    sign.setAttribute('role', 'img')
    sign.setAttribute('aria-label', 'Readers do not see this')
    sign.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${EYE}"/></svg>`
    return sign
  }

  override ignoreEvent(): boolean {
    return false
  }
}

const SIGN = Decoration.widget({ widget: new NotSeen(), side: -1 })
const DIMMED = Decoration.mark({ class: 'cm-comment' })

const drawn = new WeakMap<readonly Region[], DecorationSet>()

function marks(state: EditorState): DecorationSet {
  const { comments } = state.field(blocks)
  let set = drawn.get(comments)
  if (!set) {
    const ranges: Range<Decoration>[] = comments.flatMap(({ from, to }) => [SIGN.range(from), DIMMED.range(from, to)])
    drawn.set(comments, (set = Decoration.set(ranges, true)))
  }
  return set
}

export const comments: Extension = EditorView.decorations.compute([blocks], marks)
