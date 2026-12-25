/**
 * SpaceLink — dragging a block to reorder a note.
 *
 * A grip in its own gutter, beside the fold arrows, on every line that starts a
 * block. Drag it and the block goes where you drop it; the file on disk is
 * still plain Markdown, and the edit is a text move.
 *
 * ## Why a gutter rather than a grip floating over the text
 *
 * Notion puts its ⠿ inside the block, because in Notion the block is a DOM
 * element. Here it is a run of lines in one text buffer, and anything floating
 * over that text has to be positioned by hand against a scroller that moves,
 * re-measured on every resize, and kept from swallowing clicks meant for the
 * words underneath. A gutter is a first-class CodeMirror concept that never
 * overlaps the text at all, so it cannot fight live syntax hiding, the
 * completion popup, or a selection drag.
 *
 * ## What moves, and where it can land
 *
 * The block's extent and its neighbours come from `blockRange.ts` — the same
 * rules the keyboard "Move block up/down" uses, so the two cannot drift apart.
 * A block is dropped among its *siblings*: the blocks at its own level, inside
 * the same section. Dragging a paragraph across a heading into somebody else's
 * section is deliberately not offered — the drop targets simply are not there —
 * because a paragraph that silently changed which section it belonged to is a
 * worse outcome than a drag that does nothing.
 *
 * ## Touch
 *
 * HTML5 drag events do not fire from a finger, and this app ships a phone
 * layout. On a touch screen the grip does nothing and the palette's "Move block
 * up / down" is the way — which is also the keyboard's way, so there is one
 * fallback rather than two.
 */
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Range } from '@codemirror/state'
import { RangeSet, StateEffect, StateField } from '@codemirror/state'
import type { BlockInfo, WidgetType } from '@codemirror/view'
import { Decoration, EditorView, GutterMarker, gutter } from '@codemirror/view'

import type { BlockRange } from './blockRange'
import { blockAt, frontmatterEnd, reorderSiblings, siblingsOf } from './blockRange'
import { DrawnWidget, isOpen, shownIn } from './blocks/drawnBlocks'

/** What the drag is doing right now. Both null when nothing is being dragged. */
interface DragState {
  /** The block that was picked up. */
  block: BlockRange | null
  /** Index among its siblings that the drop would land on. */
  target: number | null
}

const NOTHING: DragState = { block: null, target: null }

const setDrag = StateEffect.define<DragState>()

/**
 * The drag, as editor state rather than as a variable in a closure.
 *
 * It has to be state because the drop indicator is a decoration, and a
 * decoration is computed from state. Cleared on any document change: an edit
 * arriving mid-drag — from a sync, or from the other pane — moves the offsets
 * this was holding, and a stale range would move the wrong lines.
 */
const dragState = StateField.define<DragState>({
  create: () => NOTHING,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setDrag)) return effect.value
    return tr.docChanged ? NOTHING : value
  },
})

/** The grip itself. One instance: it carries no per-line state. */
class BlockGrip extends GutterMarker {
  override toDOM(): HTMLElement {
    const grip = document.createElement('div')
    grip.className = 'cm-blockGrip'
    grip.draggable = true
    grip.textContent = '⠿'
    // Not a button and not focusable: the keyboard route is the palette's
    // "Move block up / down", and a tab stop on every block would put dozens of
    // them between the reader and the text.
    grip.setAttribute('aria-hidden', 'true')
    grip.title = 'Drag to move this block'
    return grip
  }
}

const GRIP = new BlockGrip()

/**
 * A grip on the first line of every block in view.
 *
 * Walks the syntax tree's own children across the visible ranges — one pass
 * over the blocks on screen, rather than asking "what block is this?" once per
 * line, which would be a scan of the whole tree per line.
 */
function grips(view: EditorView): RangeSet<GutterMarker> {
  const marks: Range<GutterMarker>[] = []
  const tree = syntaxTree(view.state)
  // Nothing in the frontmatter gets a grip: it is the note's properties, not a block.
  const skipTo = frontmatterEnd(view.state)
  let last = -1
  for (const { from, to } of view.visibleRanges) {
    for (let node = tree.topNode.childAfter(from); node && node.from <= to; node = node.nextSibling) {
      const line = view.state.doc.lineAt(node.from)
      if (line.from <= last || (skipTo > 0 && line.from <= skipTo)) continue
      last = line.from
      marks.push(GRIP.range(line.from))
    }
  }
  // `childAfter` can start before `from`, so the marks are not guaranteed
  // sorted across two visible ranges.
  marks.sort((a, b) => a.from - b.from)
  return RangeSet.of(marks, true)
}

/** The grip of a block that is drawn instead of its lines, which has no line for `grips` to stand on. */
function gripOf(view: EditorView, widget: WidgetType, { from }: BlockInfo): GutterMarker | null {
  if (!(widget instanceof DrawnWidget) || isOpen(view.state, widget.id)) return null
  const node = syntaxTree(view.state).topNode.childAfter(from)
  return node && view.state.doc.lineAt(node.from).from === from ? GRIP : null
}

/**
 * Where a drop at `pos` would land, as an index among `siblings`.
 *
 * Past the halfway point of a block means "after it" — the same rule the tab bar
 * uses for its own reorder, so a drop never feels like it landed on the wrong
 * side of what the pointer was over.
 *
 * `bottomHalf` says whether the pointer is in the lower half of the *line* it is
 * over, and it is not a refinement — it is what makes the rule work at all. A
 * one-line block is its own first and last line, so a rule counting only whole
 * lines can never say "after" about one. Measured in a browser: with three
 * one-line paragraphs, no drop anywhere on the page could put a block last, and
 * dropping a block just under its neighbour moved nothing. Half a line of
 * resolution is the least that answers the question being asked.
 */
export function dropIndexFor(
  state: EditorState,
  siblings: readonly BlockRange[],
  pos: number,
  bottomHalf = false,
): number | null {
  if (siblings.length === 0) return null
  const line = state.doc.lineAt(pos)
  for (let i = 0; i < siblings.length; i += 1) {
    const block = siblings[i]!
    if (line.from > block.to) continue
    const first = state.doc.lineAt(block.from).number
    const last = state.doc.lineAt(block.to).number
    const where = line.number + (bottomHalf ? 0.5 : 0)
    return where > (first + last) / 2 ? i + 1 : i
  }
  return siblings.length
}

/** The indicator: a line the drop would land above, and the block being carried. */
const dragDecorations = EditorView.decorations.compute([dragState], (state) => {
  const { block, target } = state.field(dragState)
  if (!block) return Decoration.none

  const marks: Range<Decoration>[] = []
  const siblings = siblingsOf(state, block)
  for (let pos = block.from; pos <= block.to; ) {
    const line = state.doc.lineAt(pos)
    marks.push(Decoration.line({ class: 'cm-blockDragging' }).range(line.from))
    if (line.to >= block.to) break
    pos = line.to + 1
  }

  if (target !== null && siblings.length > 0) {
    // At the end there is no line below to draw above, so the last block is
    // marked instead and the rule is drawn under it.
    const after = target >= siblings.length
    const anchor = after ? siblings[siblings.length - 1]!.to : siblings[target]!.from
    marks.push(
      Decoration.line({ class: after ? 'cm-blockDropAfter' : 'cm-blockDropBefore' }).range(
        state.doc.lineAt(anchor).from,
      ),
    )
  }
  marks.sort((a, b) => a.from - b.from)
  return Decoration.set(marks, true)
}) as unknown as Extension

/**
 * The same signs on the blocks that are drawn: there is no line under them that
 * a decoration could mark. A class on the frame is nothing the editor looks at.
 */
const dragOnDrawings = EditorView.updateListener.of(({ view, startState, state }) => {
  const { block, target } = state.field(dragState)
  if (!block && !startState.field(dragState).block) return
  const siblings = block ? siblingsOf(state, block) : []
  const isAfter = target !== null && target >= siblings.length
  const anchor = target === null ? undefined : isAfter ? siblings.at(-1)?.to : siblings[target]!.from
  for (const frame of view.contentDOM.querySelectorAll('.cm-drawn')) {
    const range = shownIn(frame)?.place.range()
    if (!range) continue
    const isHere = anchor !== undefined && range.from <= anchor && anchor <= range.to
    frame.classList.toggle('cm-blockDragging', block !== null && range.from >= block.from && range.to <= block.to)
    frame.classList.toggle('cm-blockDropBefore', isHere && !isAfter)
    frame.classList.toggle('cm-blockDropAfter', isHere && isAfter)
  }
})

/** Read the drag out of an event's own state, so a stale closure cannot. */
function currentDrag(view: EditorView): DragState {
  return view.state.field(dragState, false) ?? NOTHING
}

function beginDrag(view: EditorView, line: number, event: DragEvent): boolean {
  const block = blockAt(view.state, line)
  if (!block) return false
  // Firefox refuses to start a drag unless something is on the clipboard.
  event.dataTransfer?.setData('text/plain', view.state.doc.sliceString(block.from, block.to))
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  view.dispatch({ effects: setDrag.of({ block, target: null }) })
  return true
}

function dragOver(view: EditorView, event: DragEvent): boolean {
  const { block } = currentDrag(view)
  if (!block) return false
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
  if (pos === null) return false
  // Which half of the line the pointer is in. `lineBlockAt` measures from the
  // top of the document, so the pointer has to be put in the same space.
  const box = view.lineBlockAt(pos)
  const bottomHalf = event.clientY - view.documentTop > (box.top + box.bottom) / 2
  const target = dropIndexFor(view.state, siblingsOf(view.state, block), pos, bottomHalf)
  // preventDefault is what makes this a valid drop target at all.
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (target !== currentDrag(view).target) view.dispatch({ effects: setDrag.of({ block, target }) })
  return true
}

function finishDrag(view: EditorView, event: DragEvent): boolean {
  const { block, target } = currentDrag(view)
  view.dispatch({ effects: setDrag.of(NOTHING) })
  if (!block || target === null) return false
  event.preventDefault()

  const siblings = siblingsOf(view.state, block)
  const at = siblings.findIndex((one) => one.from === block.from && one.to === block.to)
  if (at === -1) return false
  // Dropping just below yourself is where you already are.
  const landing = target > at ? target - 1 : target
  const edit = reorderSiblings(view.state, siblings, at, landing)
  if (!edit) return false

  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: { anchor: edit.landsAt },
    scrollIntoView: true,
    userEvent: 'move.block',
  })
  return true
}

/**
 * Drag a block by its grip to reorder the note.
 */
export function blockDrag(): Extension {
  return [
    dragState,
    dragDecorations,
    dragOnDrawings,
    gutter({
      class: 'cm-blockDragGutter',
      markers: grips,
      widgetMarker: gripOf,
      // Every handler here returns false, and that is load-bearing rather than
      // laziness: CodeMirror's gutter calls `event.preventDefault()` on any
      // handler that returns true (`gutter.ts`: `if (config.domEventHandlers
      // [prop](view, line, event)) event.preventDefault()`), and
      // `preventDefault` on a `dragstart` tells the browser to cancel the drag.
      // Measured in Chromium: returning true gives one `dragstart` and then
      // silence — no `dragover`, no `drop`, not even a `dragend` — because the
      // drag session never opens. The grip rendered, the block dimmed, and
      // nothing could ever be dropped. False means "not handled" to CodeMirror;
      // the work has already been done by then.
      domEventHandlers: {
        dragstart: (view, line, event) => {
          beginDrag(view, line.from, event as DragEvent)
          return false
        },
        dragend: (view) => {
          view.dispatch({ effects: setDrag.of(NOTHING) })
          return false
        },
      },
    }),
    EditorView.domEventHandlers({
      dragover: (event, view) => dragOver(view, event),
      drop: (event, view) => finishDrag(view, event),
      // A drag that leaves the editor takes its indicator with it.
      dragleave: (event, view) => {
        if (event.relatedTarget && view.dom.contains(event.relatedTarget as Node)) return false
        if (currentDrag(view).block) view.dispatch({ effects: setDrag.of({ ...currentDrag(view), target: null }) })
        return false
      },
    }),
  ]
}
