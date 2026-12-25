/**
 * SpaceLink — the frame that draws blocks while a note is written: when the
 * note is read again, what the pointer and the keys do at a drawn block.
 *
 * Which blocks are drawn, and the widget around a drawing, is `drawnBlocks.ts`.
 */
import type { Extension } from '@codemirror/state'
import { EditorSelection, Prec } from '@codemirror/state'
import type { BlockInfo, PluginValue, ViewUpdate, WidgetType } from '@codemirror/view'
import { EditorView, GutterMarker, ViewPlugin, keymap, lineNumberWidgetMarker } from '@codemirror/view'

import type { BlockSetup, PlacedBlock } from './drawnBlocks'
import {
  DrawnWidget,
  blockSetup,
  blocks,
  drawingIn,
  frameOf,
  frameOfBlock,
  isUnsettled,
  rereadBlocks,
  settleBlocks,
  showLines,
  shownIn,
} from './drawnBlocks'

/** How long after the last key the note is read again. */
export const REREAD_AFTER = 150

/** What does something of its own when it is clicked. */
const DOES_SOMETHING = 'a, button, input, select, textarea, summary, audio, video, [contenteditable="true"], .internal-link, .tag, .embed-title'

class FrameKeeper implements PluginValue {
  private rereading: ReturnType<typeof setTimeout> | null = null
  private settling: ReturnType<typeof setTimeout> | null = null
  private isDown = false
  private readonly page: Window

  constructor(private readonly view: EditorView) {
    this.page = view.dom.ownerDocument.defaultView ?? window
    view.contentDOM.addEventListener('pointerdown', this.press)
    view.contentDOM.addEventListener('click', this.click)
    this.page.addEventListener('pointerup', this.letGo)
    this.page.addEventListener('pointercancel', this.letGo)
  }

  update(update: ViewUpdate): void {
    if (update.docChanged) this.rereadLater()
    // A finger, or a selection made by a script: nobody will let go.
    if (update.state.field(blocks).isHeld && !this.isDown) this.settleSoon()
  }

  /** A drawing below its own lines has nothing to say of them. */
  docViewUpdate({ contentDOM, state }: EditorView): void {
    const { open } = state.field(blocks)
    for (const frame of contentDOM.querySelectorAll('.cm-drawn')) {
      const show = shownIn(frame)
      if (show?.kind.whenTouched === 'both') frame.classList.toggle('is-beside', open.has(show.id))
    }
  }

  destroy(): void {
    if (this.rereading !== null) clearTimeout(this.rereading)
    if (this.settling !== null) clearTimeout(this.settling)
    this.view.contentDOM.removeEventListener('pointerdown', this.press)
    this.view.contentDOM.removeEventListener('click', this.click)
    this.page.removeEventListener('pointerup', this.letGo)
    this.page.removeEventListener('pointercancel', this.letGo)
  }

  private rereadLater(): void {
    if (this.rereading !== null) clearTimeout(this.rereading)
    this.rereading = setTimeout(() => {
      this.rereading = null
      // A letter that is put together from several keys would be cut off.
      if (this.view.composing) this.rereadLater()
      else this.view.dispatch({ effects: rereadBlocks.of(null) })
    }, REREAD_AFTER)
  }

  private readonly press = (event: PointerEvent): void => {
    this.isDown = event.pointerType === 'mouse'
  }

  private readonly letGo = (): void => {
    this.isDown = false
    if (this.view.state.field(blocks).isHeld) this.settleSoon()
  }

  /** After the editor has done its own part with the same event. */
  private settleSoon(): void {
    this.settling ??= setTimeout(() => {
      this.settling = null
      settle(this.view)
    })
  }

  private readonly click = (event: MouseEvent): void => {
    const frame = frameOf(event.target)
    const show = frame && shownIn(frame)
    if (!show || event.defaultPrevented || !(event.target instanceof Element)) return
    if (this.view.state.facet(blockSetup)?.onClick?.(event, show.place)) return
    // The text around the frame can be edited too, so what is found has to be in it.
    if (show.kind.whenTouched === 'drawing' || frame.contains(event.target.closest(DOES_SOMETHING))) return
    // Somebody marks words in it, to copy them.
    const marked = this.view.dom.ownerDocument.getSelection()
    if (marked && !marked.isCollapsed && frame.contains(marked.anchorNode)) return
    show.place.editSource(offsetAt(event, frame, show.place.source))
  }
}

/** Open and close what the selection asks for, with the line of the cursor staying where it is on the screen. */
function settle(view: EditorView): void {
  const isUnchanged = !isUnsettled(view.state)
  const { head } = view.state.selection.main
  const top = isUnchanged ? undefined : view.coordsAtPos(head)?.top
  const box = view.scrollDOM.getBoundingClientRect()
  const stays = top !== undefined && top >= box.top && top <= box.bottom
  view.dispatch({
    effects: [
      settleBlocks.of(null),
      ...(stays ? [EditorView.scrollIntoView(head, { y: 'start', yMargin: top - box.top })] : []),
    ],
  })
}

/** The text at a point of the page, where the browser can tell. */
function textAt(page: Document, x: number, y: number): { node: Node; offset: number } | null {
  if (typeof page.caretPositionFromPoint === 'function') {
    const at = page.caretPositionFromPoint(x, y)
    return at && { node: at.offsetNode, offset: at.offset }
  }
  const range = (page as { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

/** Which place in the source was clicked: the same words, or else as far down in it as in the drawing. */
function offsetAt(event: MouseEvent, frame: HTMLElement, source: string): number {
  const at = textAt(frame.ownerDocument, event.clientX, event.clientY)
  const text = at?.node.nodeType === Node.TEXT_NODE && frame.contains(at.node) ? (at.node.textContent ?? '') : ''
  if (at && text.trim().length > 3) {
    const start = Math.max(0, at.offset - 12)
    const found = source.indexOf(text.slice(start, at.offset + 12))
    if (found !== -1) return found + at.offset - start
  }
  const box = frame.getBoundingClientRect()
  const lines = source.split('\n')
  const line = Math.floor(((event.clientY - box.top) / Math.max(1, box.height)) * lines.length)
  return lines.slice(0, Math.max(0, Math.min(line, lines.length - 1))).reduce((sum, { length }) => sum + length + 1, 0)
}

/** Go into the drawing itself, where it can be written in. */
function enter(view: EditorView, block: PlacedBlock, from: 'above' | 'below'): boolean {
  const frame = frameOfBlock(view, block.id)
  return (frame && shownIn(frame)?.drawn.enter?.(from)) === true
}

/**
 * Up and down, where the next line is drawn. The editor would look for the next
 * line of text and pass over the block; here the cursor goes into its lines.
 */
function goByLine(view: EditorView, forward: boolean): boolean {
  const { state } = view
  const { main, ranges } = state.selection
  if (state.readOnly || ranges.length > 1 || !main.empty) return false
  const next = view.moveVertically(main, forward)
  // On a line that is wrapped the next one can be its own.
  const own = state.doc.lineAt(main.head)
  const isInLine = next.head >= own.from && next.head <= own.to && next.head !== main.head
  if (isInLine) return false
  const block = forward ? drawingIn(state, own.to + 1, own.to + 1) : drawingIn(state, own.from - 1, own.from - 1)
  if (!block) return false
  if (block.kind.whenTouched === 'drawing') return enter(view, block, forward ? 'above' : 'below')
  const line = state.doc.lineAt(forward ? block.from : block.to)
  const at = Math.min(line.from + main.head - own.from, line.to)
  view.dispatch({
    selection: EditorSelection.single(at),
    scrollIntoView: true,
    userEvent: 'select',
  })
  return true
}

/** Left and right, and the keys that would pull a line into a block that is written in as it is drawn. */
const goInto = (forward: boolean) => (view: EditorView): boolean => {
  const { main, ranges } = view.state.selection
  if (view.state.readOnly || ranges.length > 1 || !main.empty) return false
  const line = view.state.doc.lineAt(main.head)
  if (main.head !== (forward ? line.to : line.from)) return false
  const beside = forward ? line.to + 1 : line.from - 1
  const block = drawingIn(view.state, beside, beside)
  return block?.kind.whenTouched === 'drawing' && enter(view, block, forward ? 'above' : 'below')
}

const keys = keymap.of([
  { key: 'ArrowDown', run: (view) => goByLine(view, true) },
  { key: 'ArrowUp', run: (view) => goByLine(view, false) },
  { key: 'ArrowRight', run: goInto(true) },
  { key: 'ArrowLeft', run: goInto(false) },
  { key: 'Delete', run: goInto(true) },
  { key: 'Backspace', run: goInto(false) },
])

/** Beside a drawing the cursor is in none of its lines. What is typed there shows where it goes. */
const typedBeside = EditorView.inputHandler.of((view, from, to) => {
  const block = drawingIn(view.state, from, to)
  if (block) view.dispatch({ effects: showLines.of(block.id) })
  return false
})

class LineNumber extends GutterMarker {
  constructor(readonly number: number) {
    super()
  }
  override eq(other: LineNumber): boolean {
    return other.number === this.number
  }
  override toDOM(): Node {
    return document.createTextNode(String(this.number))
  }
}

const numberOf = (view: EditorView, widget: WidgetType, { from }: BlockInfo): GutterMarker | null =>
  widget instanceof DrawnWidget && !view.state.field(blocks).open.has(widget.id) ? new LineNumber(view.state.doc.lineAt(from).number) : null

export function drawnBlocks(setup: BlockSetup): Extension {
  return [
    blockSetup.of(setup),
    blocks,
    ViewPlugin.define((view) => new FrameKeeper(view)),
    Prec.high(keys),
    typedBeside,
    lineNumberWidgetMarker.of(numberOf),
  ]
}
