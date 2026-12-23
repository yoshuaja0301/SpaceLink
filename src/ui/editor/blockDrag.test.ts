/**
 * Dragging a block.
 *
 * The drop *rule* is a pure function of the document and a position, so it is
 * tested directly rather than through synthetic drag events — jsdom does not
 * implement HTML5 drag, and a test that faked it would be testing the fake.
 * The wiring around it (a grip exists, a dragstart is not cancelled, a block is
 * picked up) is exercised through a real `EditorView`. Whether a drag runs all
 * the way to a drop is a question only a browser can answer, and
 * `e2e/13-block-drag.mjs` asks it.
 */
import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'

import { blockAt, siblingsOf } from './blockRange'
import { blockDrag, dropIndexFor } from './blockDrag'

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
})

function stateFor(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: [markdown()] })
  // On a busy PC the first few milliseconds may not be enough to parse it.
  ensureSyntaxTree(state, state.doc.length, 5000)
  return state
}

function editor(doc: string): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [markdown(), blockDrag()] }),
    parent,
  })
  views.push(view)
  return view
}

/**
 * Where a drop on the given line (1-based) would put the dragged block.
 *
 * `half` is which half of that line the pointer is in — the browser works it
 * out from the line's box; here it is simply stated.
 */
function dropOn(doc: string, draggedLine: number, overLine: number, half: 'top' | 'bottom' = 'top'): number | null {
  const state = stateFor(doc)
  const block = blockAt(state, state.doc.line(draggedLine).from)!
  return dropIndexFor(state, siblingsOf(state, block), state.doc.line(overLine).from, half === 'bottom')
}

const THREE = 'first\n\nsecond\n\nthird\n'

describe('where a drop lands', () => {
  it('lands before a block when the pointer is in its top half', () => {
    expect(dropOn(THREE, 5, 1)).toBe(0)
    expect(dropOn(THREE, 1, 3)).toBe(1)
  })

  it('lands after a block when the pointer is past its middle', () => {
    const doc = 'first\nstill first\n\nsecond\n'
    expect(dropOn(doc, 4, 2)).toBe(1)
    expect(dropOn(doc, 4, 1)).toBe(0)
    // The middle of a two-line block is the boundary between its lines, and a
    // pointer exactly there lands before it — the same tie-break as everywhere
    // else here. Half a line further down is after it.
    expect(dropOn(doc, 4, 1, 'bottom')).toBe(0)
    expect(dropOn(doc, 4, 2, 'bottom')).toBe(1)
  })

  it('gives a one-line block a top half and a bottom half', () => {
    // Without this, a block of one line is its own first and last line, the
    // halfway test can never be true of it, and no drop anywhere on the page can
    // put anything after it — measured in a browser before the rule took the
    // pointer's half-line into account.
    expect(dropOn(THREE, 5, 1, 'top')).toBe(0)
    expect(dropOn(THREE, 5, 1, 'bottom')).toBe(1)
    expect(dropOn(THREE, 1, 5, 'bottom')).toBe(3)
  })

  it('answers about the block the pointer is over, not the first one it tries', () => {
    // Every block above the pointer reads as "past its middle", so without
    // stepping over them the answer would be 1 for a pointer anywhere below the
    // first block, however far down the note it is.
    expect(dropOn(THREE, 1, 3)).toBe(1)
    expect(dropOn(THREE, 1, 5)).toBe(2)
  })

  it('lands at the end when the pointer is below every block', () => {
    const state = stateFor(THREE)
    const block = blockAt(state, 0)!
    expect(dropIndexFor(state, siblingsOf(state, block), state.doc.length)).toBe(3)
  })

  it('has nowhere to land when there is nothing to land among', () => {
    const state = stateFor('only one\n')
    expect(dropIndexFor(state, [], 0)).toBeNull()
  })

  it('counts positions among siblings, not among every block in the note', () => {
    // A paragraph inside a section can only land among that section's blocks.
    const doc = '# A\none\n\ntwo\n\n# B\nunder b\n'
    const state = stateFor(doc)
    const one = blockAt(state, state.doc.line(2).from)!
    const siblings = siblingsOf(state, one)
    expect(siblings).toHaveLength(2)
    // Over the far-away section, the answer is still bounded by the siblings.
    expect(dropIndexFor(state, siblings, state.doc.line(7).from)).toBe(2)
  })
})

describe('the grip', () => {
  it('appears once per block, not once per line', () => {
    // A paragraph of four lines is one block and gets one grip.
    const view = editor('one\ntwo\nthree\nfour\n\nsecond\n')
    expect(view.dom.querySelectorAll('.cm-blockGrip')).toHaveLength(2)
  })

  it('is draggable, and hidden from the accessibility tree', () => {
    // The keyboard route is the palette's "Move block up / down"; a tab stop on
    // every block would put dozens of them between the reader and the text.
    const view = editor('one\n\ntwo\n')
    const grip = view.dom.querySelector('.cm-blockGrip') as HTMLElement
    expect(grip.draggable).toBe(true)
    expect(grip.getAttribute('aria-hidden')).toBe('true')
    expect(grip.getAttribute('title')).toMatch(/drag/i)
  })

  it('does not put a grip on the frontmatter', () => {
    // The parser reports `---\ntitle: Hi\n---` as a HorizontalRule and a
    // SetextHeading2 — two blocks a grip would let somebody tear apart, taking
    // the note's title, tags, icon and cover with it.
    const view = editor('---\ntitle: Hi\ntags: [a]\n---\n\n# Heading\n\nbody\n')
    // Only the heading's section and the paragraph inside it.
    expect(view.dom.querySelectorAll('.cm-blockGrip')).toHaveLength(2)
  })

  it('does not put a grip on a blank line', () => {
    const view = editor('one\n\n\n\ntwo\n')
    expect(view.dom.querySelectorAll('.cm-blockGrip')).toHaveLength(2)
  })

  it('gives the heading a grip and the paragraph under it one too', () => {
    // Both are draggable, and they mean different things: the heading's grip
    // carries the whole section, the paragraph's reorders it among the blocks
    // of that section. One grip per section would take the second away.
    const view = editor('# A\nunder a\n\nmore\n\n# B\nunder b\n')
    // Five top-level blocks: two headings and three paragraphs.
    expect(view.dom.querySelectorAll('.cm-blockGrip')).toHaveLength(5)
  })
})

describe('starting the drag', () => {
  const dragstart = () => new Event('dragstart', { bubbles: true, cancelable: true })

  it('lets the browser get on with the drag it just started', () => {
    // CodeMirror's gutter calls `event.preventDefault()` on any domEventHandler
    // that returns true, and `preventDefault` on a `dragstart` cancels the drag
    // outright. Measured in Chromium with a handler that returned true: one
    // `dragstart` and then silence — no `dragover`, no `drop`, not even a
    // `dragend`. The grip rendered, the block dimmed, and nothing could ever be
    // dropped. So the assertion is on the event, not on a return value: what
    // matters is that nothing in the chain cancelled it.
    const view = editor('one\n\ntwo\n')
    const event = dragstart()
    view.dom.querySelector('.cm-blockGrip')!.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('picks up the whole block, every line of it', () => {
    // Which block a grip resolves to is decided by CodeMirror from the marker's
    // bounding rect, and jsdom gives every element a zero-size one — so under
    // jsdom every grip resolves to the first line. That makes "which block" a
    // question only a browser can answer (the end-to-end suite asks it), and
    // leaves this test the part jsdom *can* see: a dragstart marks the block's
    // full extent, not just the line the grip sits on.
    const view = editor('one\nstill one\n\ntwo\n')
    view.dom.querySelector('.cm-blockGrip')!.dispatchEvent(dragstart())
    const dimmed = [...view.dom.querySelectorAll('.cm-line.cm-blockDragging')]
    expect(dimmed.map((line) => line.textContent)).toEqual(['one', 'still one'])
  })

  it('drops the drag when the document changes underneath it', () => {
    // A sync or the other pane can edit mid-drag. The offsets this was holding
    // have moved by then, and reordering by them would move the wrong lines.
    const view = editor('one\n\ntwo\n')
    view.dom.querySelector('.cm-blockGrip')!.dispatchEvent(dragstart())
    expect(view.dom.querySelectorAll('.cm-line.cm-blockDragging')).toHaveLength(1)
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(view.dom.querySelectorAll('.cm-line.cm-blockDragging')).toHaveLength(0)
  })
})
