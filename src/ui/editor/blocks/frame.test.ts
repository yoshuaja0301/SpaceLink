// @vitest-environment jsdom
import { history, undo, undoDepth } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { BlockSetup } from './drawnBlocks'
import { blocks, drawingIn, rereadBlocks, redrawBlocks, settleBlocks } from './drawnBlocks'
import { MAX_DRAWN_NOTE } from './limit'
import { REREAD_AFTER, drawnBlocks } from './frame'
import type { BlockKind, BlockPlace } from './types'

let views: EditorView[] = []
const places: BlockPlace[] = []

/** Draws its own source, and says how often it was asked to. */
function kindOf(type: string, more: Partial<BlockKind> = {}): BlockKind & { drawn: number } {
  const kind = {
    name: type,
    drawn: 0,
    matches: (block: { type: string }) => block.type === type,
    draw(place: BlockPlace) {
      kind.drawn += 1
      places.push(place)
      const dom = document.createElement('p')
      dom.textContent = `drawn: ${place.source}`
      return { dom, label: `${type} with ${place.source.length} letters` }
    },
    ...more,
  }
  return kind
}

function open(doc: string, setup: Partial<BlockSetup> = {}, readOnly = false): EditorView {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [
        history(),
        EditorState.readOnly.of(readOnly),
        drawnBlocks({ kinds: [kindOf('math')], path: () => 'Note.md', render: (text) => `<p>${text}</p>`, draws: () => true, ...setup }),
      ],
    }),
    parent: document.body,
  })
  views.push(view)
  return view
}

const frames = (view: EditorView): string[] => [...view.contentDOM.querySelectorAll('.cm-drawn p')].map((one) => one.textContent ?? '')
const frame = (view: EditorView): HTMLElement => view.contentDOM.querySelector<HTMLElement>('.cm-drawn')!

const NOTE = 'one\n\n$$\nx\n$$\n\nlast'
const MATH = NOTE.indexOf('$$')

beforeAll(() => {
  const none = (): DOMRect[] => []
  Range.prototype.getClientRects = none as unknown as typeof Range.prototype.getClientRects
})
afterEach(() => {
  vi.useRealTimers()
  for (const view of views) view.destroy()
  views = []
  places.length = 0
})

describe('what is drawn', () => {
  it('stands in place of its lines, with a name and a way to the source', () => {
    const view = open(NOTE)
    expect(frames(view)).toEqual(['drawn: $$\nx\n$$'])
    expect(frame(view).getAttribute('role')).toBe('group')
    expect(frame(view).getAttribute('aria-label')).toBe('math with 7 letters')
    expect(frame(view).querySelector('button')?.getAttribute('aria-label')).toBe('Edit source')
    expect(view.state.doc.toString()).toBe(NOTE)
  })

  it('shows its lines while an end of the selection is in them, on every line of it', () => {
    const view = open(NOTE)
    for (const at of [MATH, MATH + 3, MATH + 7]) {
      view.dispatch({ selection: { anchor: at } })
      expect(frames(view), String(at)).toEqual([])
      view.dispatch({ selection: { anchor: 0 } })
      expect(frames(view), String(at)).toHaveLength(1)
    }
  })

  it('stays drawn inside a selection that goes past it', () => {
    const view = open(NOTE)
    view.dispatch({ selection: { anchor: 0, head: NOTE.length } })
    expect(frames(view)).toHaveLength(1)
  })

  it('is one frame for a block and not for those in it', () => {
    const view = open('a\n\n> $$\n> x\n> $$\n', { kinds: [kindOf('quote'), kindOf('math')] })
    expect(frames(view)).toEqual(['drawn: > $$\n> x\n> $$'])
  })

  it('is nothing for a person who wants the source, nor in a very long note', () => {
    expect(frames(open(NOTE, { draws: () => false }))).toEqual([])
    const long = open(`${NOTE}\n${'word '.repeat(MAX_DRAWN_NOTE / 5)}`)
    expect(frames(long)).toEqual([])
    expect(long.state.field(blocks).isTooLong).toBe(true)
  })

  it('keeps the drawing and has no controls for a reader who may not write', () => {
    const view = open(NOTE, {}, true)
    view.dispatch({ selection: { anchor: MATH + 3 } })
    expect(frames(view)).toHaveLength(1)
    expect(frame(view).querySelector('button')).toBeNull()
    expect(places[0]!.mayWrite).toBe(false)
    places[0]!.editSource()
    expect(frames(view)).toHaveLength(1)
  })

  it('is its text when it cannot be drawn', () => {
    const view = open(NOTE, {
      kinds: [
        kindOf('math', {
          draw: () => {
            throw new Error('no')
          },
        }),
      ],
    })
    expect(frame(view).querySelector('pre')?.textContent).toBe('$$\nx\n$$')
  })
})

describe('while somebody writes', () => {
  it('moves along with the text above it, without being drawn again', () => {
    const math = kindOf('math')
    const view = open(NOTE, { kinds: [math] })
    view.dispatch({ changes: { from: 0, insert: 'more\n\n' }, userEvent: 'input.type' })
    expect(frames(view)).toEqual(['drawn: $$\nx\n$$'])
    expect(math.drawn).toBe(1)
    expect(places[0]!.range()).toEqual({ from: MATH + 6, to: MATH + 13 })
    expect(places[0]!.block.from).toBe(4)
  })

  it('has no place any more when its lines are gone', () => {
    const view = open(NOTE)
    view.dispatch({ changes: { from: MATH - 1, to: MATH + 8 } })
    expect(places[0]!.range()).toBeNull()
    expect(frames(view)).toEqual([])
  })

  it('reads the note again after a pause and not at every key', () => {
    vi.useFakeTimers()
    const view = open('one\n\n')
    view.dispatch({ changes: { from: 5, insert: '$$\ny\n$$' } })
    view.dispatch({ selection: { anchor: 0 } })
    vi.advanceTimersByTime(REREAD_AFTER - 10)
    expect(frames(view)).toEqual([])
    vi.advanceTimersByTime(20)
    expect(frames(view)).toEqual(['drawn: $$\ny\n$$'])
  })

  it('shows what was written in it as soon as it is left', () => {
    const view = open(NOTE)
    view.dispatch({ selection: { anchor: MATH + 3 } })
    view.dispatch({ changes: { from: MATH + 3, insert: 'zz' } })
    view.dispatch({ selection: { anchor: 0 } })
    expect(frames(view)).toEqual(['drawn: $$\nzzx\n$$'])
  })

  it('adds nothing to what can be undone', () => {
    const view = open(NOTE)
    view.dispatch({ changes: { from: 0, insert: 'a' }, userEvent: 'input.type' })
    view.dispatch({ effects: rereadBlocks.of(null) })
    places[0]!.editSource()
    expect(undoDepth(view.state)).toBe(1)
    undo(view)
    expect(view.state.doc.toString()).toBe(NOTE)
  })

  it('draws again what shows something of another note', () => {
    const update = vi.fn(() => true)
    const view = open(NOTE, {
      kinds: [kindOf('math', { draw: () => ({ dom: document.createElement('p'), label: 'x', update }) })],
    })
    view.dispatch({ effects: redrawBlocks.of(null) })
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('shows the drawing below the lines where a kind asks for both, as it was before the last keys', () => {
    const math = kindOf('math', { whenTouched: 'both' })
    const view = open(NOTE, { kinds: [math] })
    view.dispatch({ selection: { anchor: MATH + 3 } })
    expect(view.contentDOM.textContent).toContain('$$')
    expect(frames(view)).toEqual(['drawn: $$\nx\n$$'])
    view.dispatch({ changes: { from: MATH + 3, insert: 'zz' } })
    expect(frames(view)).toEqual(['drawn: $$\nx\n$$'])
    view.dispatch({ effects: rereadBlocks.of(null) })
    expect(frames(view)).toEqual(['drawn: $$\nzzx\n$$'])
  })
})

describe('the pointer and the keys', () => {
  it('opens nothing under a pointer that is still down', () => {
    vi.useFakeTimers()
    const view = open(NOTE)
    view.dispatch({ selection: { anchor: MATH + 3 }, userEvent: 'select.pointer' })
    expect(frames(view)).toHaveLength(1)
    view.dispatch({ effects: settleBlocks.of(null) })
    expect(frames(view)).toEqual([])
  })

  it('goes into the lines of it from above and from below', () => {
    const view = open('one\n$$\nabc\n$$\nlast')
    press(view, 'ArrowDown')
    expect(view.state.selection.main.head).toBe(4)
    view.dispatch({ selection: { anchor: view.state.doc.length } })
    press(view, 'ArrowUp')
    expect(view.state.sliceDoc(0, view.state.selection.main.head)).toBe('one\n$$\nabc\n$$')
  })

  it('opens at the button, and at a click on the drawing', () => {
    const view = open(NOTE)
    frame(view).querySelector('button')!.click()
    expect(frames(view)).toEqual([])
    expect(view.state.selection.main.head).toBe(MATH)
    view.dispatch({ selection: { anchor: 0 } })
    frame(view).querySelector('p')!.click()
    expect(frames(view)).toEqual([])
  })

  it('leaves a click on a link to who follows it', () => {
    const onClick = vi.fn(() => true)
    const view = open(NOTE, { onClick })
    frame(view).querySelector('p')!.click()
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(frames(view)).toHaveLength(1)
  })

  it('takes the keys into a drawing that is written in itself, and passes over one that is not', () => {
    const enter = vi.fn(() => true)
    const draw = () => ({ dom: document.createElement('p'), label: 'x', enter })
    const view = open('one\n$$\nabc\n$$\nlast', { kinds: [kindOf('math', { whenTouched: 'drawing', draw })] })
    press(view, 'ArrowDown')
    expect(enter).toHaveBeenLastCalledWith('above')
    expect(view.state.selection.main.head).toBe(0)
    view.dispatch({ selection: { anchor: view.state.doc.length - 4 } })
    for (const key of ['ArrowUp', 'ArrowLeft', 'Backspace']) {
      enter.mockClear()
      press(view, key)
      expect(enter, key).toHaveBeenLastCalledWith('below')
    }
    expect(view.state.doc.toString()).toBe('one\n$$\nabc\n$$\nlast')
    expect(drawingIn(view.state, 5, 5)).not.toBeNull()
  })
})

function press(view: EditorView, key: string): void {
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}
