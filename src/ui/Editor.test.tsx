/**
 * The editor owns its buffer, so these tests drive CodeMirror directly (through
 * the view React mounted) rather than firing synthetic key events: what matters
 * is that the seams around the buffer — the reveal events, the scroll event and
 * the store subscription — match the window event contract and never fight the
 * person typing.
 */
import { undo } from '@codemirror/commands'
import { foldCode, foldedRanges, unfoldCode } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { cleanup, render } from '@testing-library/react'
import { StrictMode, act } from 'react'
import { afterEach, beforeEach, vi } from 'vitest'

import { buildIndex, emptyIndex } from '../core/graph/index'
import { createMemoryVault } from '../core/vault/memoryVault'
import type { AppState } from '../state/store'
import { makeNote, useAppStore } from '../state/store'
import type { Note, NotePath, Tab, VaultAdapter } from '../types'
import { Editor } from './Editor'

/**
 * jsdom does no layout and leaves `Range.getClientRects` undefined, so
 * CodeMirror's measuring pass throws inside an animation frame as soon as a
 * transaction asks to scroll something into view. An empty rect list is the
 * "unmeasurable" answer it already knows how to handle.
 */
const rangeProto = Range.prototype as unknown as { getClientRects?: () => DOMRect[] }
if (typeof rangeProto.getClientRects !== 'function') rangeProto.getClientRects = () => []

/** The store as it was when the module loaded, actions included. */
const PRISTINE = useAppStore.getState()

const PANE_ID = 'pane-a'

/**
 * A path no other test in this file has used. The remembered cursor positions
 * are module-level — they outlive the component on purpose — so tests that
 * shared a path would inherit each other's caret.
 */
let pathCounter = 0
function freshPath(): NotePath {
  pathCounter += 1
  return `note-${pathCounter}.md`
}

function seed(files: Record<NotePath, string>, patch: Partial<AppState> = {}): void {
  const notes = new Map<NotePath, Note>()
  for (const [path, content] of Object.entries(files)) notes.set(path, makeNote(path, content, 1))
  useAppStore.setState({ notes, index: buildIndex(notes), ...patch })
}

/** The `EditorView` React mounted inside `container`. */
function view(container: HTMLElement): EditorView {
  const dom = container.querySelector<HTMLElement>('.cm-editor')
  const found = dom ? EditorView.findFromDOM(dom) : null
  if (!found) throw new Error('editor view missing')
  return found
}

/** Records the `detail` of every event of `type` until the test ends. */
const stopListening: Array<() => void> = []
function listen(type: string): Array<Record<string, unknown>> {
  const seen: Array<Record<string, unknown>> = []
  const handler = (event: Event): void => {
    seen.push(((event as CustomEvent<unknown>).detail ?? {}) as Record<string, unknown>)
  }
  window.addEventListener(type, handler)
  stopListening.push(() => window.removeEventListener(type, handler))
  return seen
}

function dispatchWindow(type: string, detail: unknown): void {
  act(() => {
    window.dispatchEvent(new CustomEvent(type, { detail }))
  })
}

/** jsdom does no layout, so the scroller's metrics have to be faked. */
function stubScroller(element: HTMLElement, metrics: { scrollHeight: number; clientHeight: number }): void {
  for (const [key, value] of Object.entries(metrics)) {
    Object.defineProperty(element, key, { configurable: true, writable: true, value })
  }
}

function scrollTo(target: EditorView, scrollTop: number): void {
  Object.defineProperty(target.scrollDOM, 'scrollTop', { configurable: true, writable: true, value: scrollTop })
  target.scrollDOM.dispatchEvent(new Event('scroll'))
}

/** Wait for the frame the scroll emit is throttled to. */
async function frame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
  })
}

const lines = ['one', 'two', 'three', 'four', 'five', 'six'].join('\n')

beforeEach(() => {
  useAppStore.setState(
    {
      ...PRISTINE,
      notes: new Map(),
      attachments: [],
      index: emptyIndex(),
      adapter: null,
      dirty: new Set(),
      saving: new Set(),
      searchQuery: '',
      sidebarPanel: 'files',
      starred: [],
      recent: [],
      toasts: [],
      revision: 0,
      panes: [
        { id: PANE_ID, tabs: [], activeTabId: null },
        { id: 'pane-b', tabs: [], activeTabId: null },
      ],
      // Not the pane under test: a mounted editor focuses itself for its own
      // pane, and focus is not what these tests are about.
      activePaneId: 'pane-b',
    },
    true,
  )
})

afterEach(() => {
  for (const off of stopListening.splice(0)) off()
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Editor — spacelink:reveal-line', () => {
  it('puts the caret on the requested line and flashes it', () => {
    const path = freshPath()
    seed({ [path]: lines })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)

    dispatchWindow('spacelink:reveal-line', { path, line: 3 })

    // 0-based line 3 is `four`.
    expect(cm.state.selection.main.head).toBe(cm.state.doc.line(4).from)
    expect([...cm.dom.querySelectorAll('.cm-flash-line')].map((el) => el.textContent)).toEqual(['four'])
  })

  it('ignores a reveal aimed at another note', () => {
    const path = freshPath()
    const other = freshPath()
    seed({ [path]: lines, [other]: lines })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)

    dispatchWindow('spacelink:reveal-line', { path: other, line: 3 })

    expect(cm.state.selection.main.head).toBe(0)
    expect(cm.dom.querySelectorAll('.cm-flash-line')).toHaveLength(0)
  })

  it('follows the note the editor has actually switched to', () => {
    const first = freshPath()
    const second = freshPath()
    seed({ [first]: lines, [second]: lines })
    const { container, rerender } = render(<Editor path={first} paneId={PANE_ID} />)
    rerender(<Editor path={second} paneId={PANE_ID} />)

    dispatchWindow('spacelink:reveal-line', { path: first, line: 2 })
    expect(view(container).state.selection.main.head).toBe(0)

    dispatchWindow('spacelink:reveal-line', { path: second, line: 2 })
    expect(view(container).state.selection.main.head).toBe(view(container).state.doc.line(3).from)
  })

  it('clears the flash after about a second', () => {
    const path = freshPath()
    seed({ [path]: lines })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)

    vi.useFakeTimers()
    dispatchWindow('spacelink:reveal-line', { path, line: 1 })
    expect(cm.dom.querySelectorAll('.cm-flash-line')).toHaveLength(1)

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(cm.dom.querySelectorAll('.cm-flash-line')).toHaveLength(0)
  })

  it('clamps a line beyond the end of the note instead of throwing', () => {
    const path = freshPath()
    seed({ [path]: lines })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)

    expect(() => dispatchWindow('spacelink:reveal-line', { path, line: 900 })).not.toThrow()
    expect(cm.state.selection.main.head).toBe(cm.state.doc.line(cm.state.doc.lines).from)
  })

  it('ignores a malformed detail', () => {
    const path = freshPath()
    seed({ [path]: lines })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)

    dispatchWindow('spacelink:reveal-line', null)
    dispatchWindow('spacelink:reveal-line', { path })
    dispatchWindow('spacelink:reveal-line', { path, line: 'three' })

    expect(cm.state.selection.main.head).toBe(0)
    expect(cm.dom.querySelectorAll('.cm-flash-line')).toHaveLength(0)
  })
})

describe('Editor — spacelink:reveal-heading', () => {
  it('scrolls to the heading line and ignores other notes', () => {
    const path = freshPath()
    const other = freshPath()
    seed({ [path]: lines })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)

    dispatchWindow('spacelink:reveal-heading', { path: other, slug: 'five', line: 4 })
    expect(cm.state.selection.main.head).toBe(0)

    dispatchWindow('spacelink:reveal-heading', { path, slug: 'five', line: 4 })
    expect(cm.state.selection.main.head).toBe(cm.state.doc.line(5).from)
    expect([...cm.dom.querySelectorAll('.cm-flash-line')].map((el) => el.textContent)).toEqual(['five'])
  })
})

describe('Editor — spacelink:editor-scroll', () => {
  it('emits one clamped ratio per frame for its own pane', async () => {
    const path = freshPath()
    seed({ [path]: lines })
    const emitted = listen('spacelink:editor-scroll')
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    stubScroller(cm.scrollDOM, { scrollHeight: 1000, clientHeight: 200 })

    // Three events inside one frame must not become three dispatches.
    scrollTo(cm, 400)
    scrollTo(cm, 401)
    scrollTo(cm, 400)
    await frame()

    expect(emitted).toEqual([{ paneId: PANE_ID, ratio: 0.5 }])

    scrollTo(cm, 5000)
    await frame()
    expect(emitted[1]).toEqual({ paneId: PANE_ID, ratio: 1 })
  })

  it('reports 0 rather than a division by zero when nothing can scroll', async () => {
    const path = freshPath()
    seed({ [path]: lines })
    const emitted = listen('spacelink:editor-scroll')
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    stubScroller(cm.scrollDOM, { scrollHeight: 200, clientHeight: 200 })

    scrollTo(cm, 0)
    await frame()

    expect(emitted).toEqual([{ paneId: PANE_ID, ratio: 0 }])
    expect(Number.isFinite(emitted[0]!.ratio as number)).toBe(true)
  })
})

describe('Editor — a click on a link', () => {
  const opened = async (text: string, words: string): Promise<{ lines: unknown[]; web: unknown[][] }> => {
    const [path, long] = [freshPath(), freshPath()]
    seed({ [path]: text.replaceAll('LONG', long.replace('.md', '')), [long]: '# Top\n\n## Far away\n\nHere.\n' })
    const web = vi.spyOn(window, 'open').mockReturnValue(null)
    const reveals = listen('spacelink:reveal-line')
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    // The editor draws its links anew once it knows which notes there are.
    await act(async () => void (await new Promise((done) => setTimeout(done, 50))))
    const link = [...container.querySelectorAll('.cm-wikilink, .cm-link')].find((one) => one.textContent?.includes(words))
    await act(async () => {
      link!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      await new Promise((done) => setTimeout(done, 200))
    })
    const seen = { lines: reveals.map((one) => (one.path === long ? one.line : null)), web: web.mock.calls }
    web.mockRestore()
    return seen
  }

  // The event counts lines from 0.
  it('goes to the heading that is named, in a link of either kind', async () => {
    expect((await opened('\n\nSee [[LONG#Far away]].', 'Far away')).lines).toContain(2)
    cleanup()
    expect((await opened('\n\nSee [there](LONG.md#Far%20away).', 'there')).lines).toContain(2)
  })

  it('opens a website in a tab of its own, and nothing that is none', async () => {
    expect((await opened('\n\nSee [web](https://example.com/a).', 'web')).web).toEqual([
      ['https://example.com/a', '_blank', 'noopener,noreferrer'],
    ])
    cleanup()
    expect((await opened('\n\nSee [bad](javascript:alert).', 'bad')).web).toEqual([])
  })

  // More of them, without a click, in `editor/leadsTo.test.ts`.
  it.each([
    ['https://x.example/?a=1&amp;b=2', 'https://x.example/?a=1&b=2'],
    ['https://x.example/a\\_b', 'https://x.example/a_b'],
    ['https://x.example/a\\)b', 'https://x.example/a)b'],
    ['<https://x.example/a b>', 'https://x.example/a%20b'],
    ['https://x.example/100%', 'https://x.example/100%25'],
    ['https&colon;//x.example', 'https://x.example'],
    ['mailto:a@x.example?subject=a&amp;body=b', 'mailto:a@x.example?subject=a&body=b'],
    ['javascript&colon;alert', null],
    ['&#47;&#47;x.example', null],
  ])('opens %s as the reading view does', async (address, wanted) => {
    const { web } = await opened(`\n\nSee [web](${address}).`, 'web')
    expect(web.map(([to]) => to)).toEqual(wanted === null ? [] : [wanted])
  })
})

describe('Editor — teardown', () => {
  it('removes its window listeners on unmount', async () => {
    const path = freshPath()
    seed({ [path]: lines })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const emitted = listen('spacelink:editor-scroll')
    const { container, unmount } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    stubScroller(cm.scrollDOM, { scrollHeight: 1000, clientHeight: 200 })
    const notesBefore = useAppStore.getState().notes
    const reveals = added.mock.calls.filter(([type]) => type.startsWith('spacelink:reveal'))
    expect(reveals.map(([type]) => type)).toEqual(['spacelink:reveal-line', 'spacelink:reveal-heading'])

    unmount()

    // Same handler identity, or the listener is still on `window`.
    for (const [type, handler] of reveals) expect(removed).toHaveBeenCalledWith(type, handler)

    expect(() => {
      dispatchWindow('spacelink:reveal-line', { path, line: 2 })
      dispatchWindow('spacelink:reveal-heading', { path, slug: 'three', line: 2 })
      scrollTo(cm, 400)
    }).not.toThrow()
    await frame()

    expect(emitted).toEqual([])
    expect(useAppStore.getState().notes).toBe(notesBefore)
    expect(useAppStore.getState().dirty.size).toBe(0)
    expect(errors).not.toHaveBeenCalled()
  })

  it('cancels a scroll emit that was still queued when it unmounted', async () => {
    const path = freshPath()
    seed({ [path]: lines })
    const emitted = listen('spacelink:editor-scroll')
    const { container, unmount } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    stubScroller(cm.scrollDOM, { scrollHeight: 1000, clientHeight: 200 })

    scrollTo(cm, 500)
    unmount()
    await frame()

    expect(emitted).toEqual([])
  })

  it('survives StrictMode double mounting with exactly one live editor', async () => {
    const path = freshPath()
    seed({ [path]: lines })
    const emitted = listen('spacelink:editor-scroll')
    const { container } = render(
      <StrictMode>
        <Editor path={path} paneId={PANE_ID} />
      </StrictMode>,
    )
    expect(container.querySelectorAll('.cm-editor')).toHaveLength(1)
    const cm = view(container)
    // The second mount restores the position the first one remembered, on a
    // frame of its own. Let it land before faking a scroll of our own.
    await frame()
    stubScroller(cm.scrollDOM, { scrollHeight: 1000, clientHeight: 200 })

    dispatchWindow('spacelink:reveal-line', { path, line: 2 })
    expect(cm.state.selection.main.head).toBe(cm.state.doc.line(3).from)

    scrollTo(cm, 200)
    await frame()
    expect(emitted).toEqual([{ paneId: PANE_ID, ratio: 0.25 }])
  })
})

describe('Editor — buffer ownership', () => {
  it('does not let the store subscription clobber the keystroke that caused it', () => {
    const path = freshPath()
    seed({ [path]: 'alpha' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)

    act(() => {
      cm.dispatch({
        changes: { from: 5, insert: '!' },
        selection: { anchor: 6 },
        userEvent: 'input.type',
      })
    })

    expect(cm.state.doc.toString()).toBe('alpha!')
    expect(cm.state.selection.main.head).toBe(6)
    expect(useAppStore.getState().notes.get(path)?.content).toBe('alpha!')
    expect([...useAppStore.getState().dirty]).toEqual([path])
  })

  it('takes in a change made outside and keeps the caret inside the new text', () => {
    const path = freshPath()
    seed({ [path]: 'a long first version' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    act(() => {
      cm.dispatch({ selection: { anchor: 20 } })
    })

    act(() => {
      useAppStore.getState().setNoteContent(path, 'short')
    })

    expect(cm.state.doc.toString()).toBe('short')
    expect(cm.state.selection.main.head).toBe(5)
  })

  it('does not let undo take back a change made on another device', () => {
    // Undo after another device's paragraph arrived took that paragraph back
    // out, and the autosave then wrote the older text over it — passing the
    // version check, since this device had just read the newer one.
    const path = freshPath()
    seed({ [path]: 'one\n' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    act(() => {
      cm.dispatch({ changes: { from: 0, insert: 'mine ' }, selection: { anchor: 5 }, userEvent: 'input.type' })
    })
    // Saved, then another device adds a paragraph and this one reads it.
    act(() => {
      const notes = new Map(useAppStore.getState().notes)
      notes.set(path, makeNote(path, 'mine one\nTWO from other PC\n', 2))
      useAppStore.setState({ notes, dirty: new Set() })
    })
    expect(cm.state.doc.toString()).toBe('mine one\nTWO from other PC\n')

    act(() => {
      undo(cm)
    })
    // The reader's own last change is what undo takes back; the paragraph stays.
    expect(cm.state.doc.toString()).toBe('one\nTWO from other PC\n')
    act(() => {
      undo(cm)
    })
    expect(cm.state.doc.toString()).toBe('one\nTWO from other PC\n')
  })

  it('keeps the caret on the same text when another device inserts above it', () => {
    const path = freshPath()
    seed({ [path]: 'line one\nline two\n' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    act(() => {
      cm.dispatch({ selection: { anchor: 15 } }) // line t|wo
    })
    act(() => {
      const notes = new Map(useAppStore.getState().notes)
      notes.set(path, makeNote(path, 'a new first line\nline one\nline two\n', 2))
      useAppStore.setState({ notes })
    })
    // Still between "line t" and "wo", seventeen characters further on.
    expect(cm.state.selection.main.head).toBe(15 + 'a new first line\n'.length)
  })

  it('keeps the caret and what undo knows when a note changes elsewhere above and below it', () => {
    const path = freshPath()
    seed({ [path]: 'see [[Old]] first\n\nmy sentence here\n\nand [[Old]] again\n' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    const at = cm.state.doc.toString().indexOf('sentence')
    act(() => {
      cm.dispatch({ changes: { from: at, insert: 'typed ' }, userEvent: 'input.type', selection: { anchor: at + 6 } })
    })
    act(() => {
      const notes = new Map(useAppStore.getState().notes)
      const text = 'see [[Brand New]] first\n\nmy typed sentence here\n\nand [[Brand New]] again\n'
      notes.set(path, makeNote(path, text, 2))
      useAppStore.setState({ notes })
    })
    const text = cm.state.doc.toString()
    expect(cm.state.selection.main.head).toBe(text.indexOf('sentence'))
    act(() => {
      undo(cm)
    })
    expect(cm.state.doc.toString()).toBe('see [[Brand New]] first\n\nmy sentence here\n\nand [[Brand New]] again\n')
  })

  it('writes keystrokes to the note it switched to, not the one it left', () => {
    const first = freshPath()
    const second = freshPath()
    seed({ [first]: 'alpha', [second]: 'bravo' })
    const { container, rerender } = render(<Editor path={first} paneId={PANE_ID} />)
    rerender(<Editor path={second} paneId={PANE_ID} />)
    const cm = view(container)

    act(() => {
      cm.dispatch({ changes: { from: 5, insert: '!' }, selection: { anchor: 6 }, userEvent: 'input.type' })
    })

    expect(useAppStore.getState().notes.get(second)?.content).toBe('bravo!')
    expect(useAppStore.getState().notes.get(first)?.content).toBe('alpha')
  })
})

describe('Editor — remembered positions', () => {
  it(
    'restores where you were, but forgets the least recently visited notes',
    () => {
      // One more note than the memory holds, so the first one visited falls out
      // of it while the most recent are still there.
      const visits = 110
      const first = freshPath()
      const files: Record<NotePath, string> = { [first]: lines }
      const visited: NotePath[] = []
      for (let i = 0; i < visits; i += 1) {
        const path = freshPath()
        visited.push(path)
        files[path] = lines
      }
      seed(files)

      const { container, rerender } = render(<Editor path={first} paneId={PANE_ID} />)
      act(() => {
        view(container).dispatch({ selection: { anchor: 4 } })
      })

      for (const path of visited) rerender(<Editor path={path} paneId={PANE_ID} />)
      const last = visited[visits - 1]!
      act(() => {
        view(container).dispatch({ selection: { anchor: 8 } })
      })

      // The note just left is still remembered…
      rerender(<Editor path={visited[0]!} paneId={PANE_ID} />)
      rerender(<Editor path={last} paneId={PANE_ID} />)
      expect(view(container).state.selection.main.anchor).toBe(8)

      // …while the one visited a hundred switches ago has been dropped.
      rerender(<Editor path={first} paneId={PANE_ID} />)
      expect(view(container).state.selection.main.anchor).toBe(0)
    },
    20000,
  )
})

describe('Editor — folding a heading', () => {
  /**
   * `markdown()` has always known how to fold a heading's section. Nothing in
   * this editor ever switched folding on, so it never did — no gutter arrow, no
   * command, and `foldCode` refusing because the state it writes to was not
   * there. These pin the decision to turn it on, not the language's idea of
   * where a section ends.
   */
  it('folds a heading and hides the section under it', () => {
    const path = freshPath()
    seed({ [path]: '# One\nfirst\n\n# Two\nsecond' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)

    act(() => {
      cm.dispatch({ selection: { anchor: 0 } })
    })
    expect(foldCode(cm), 'folding is not switched on').toBe(true)

    const folded: string[] = []
    foldedRanges(cm.state).between(0, cm.state.doc.length, (from, to) => {
      folded.push(cm.state.doc.sliceString(from, to))
    })
    expect(folded).toEqual(['\nfirst'])
    // And the reader sees something in its place they can click to bring it
    // back. `foldCode` installs the fold state on its own if nobody did, so
    // without `codeFolding()` the range folds and there is nothing to click.
    expect(cm.dom.querySelector('.cm-foldPlaceholder'), 'a fold with nothing to undo it').not.toBeNull()
    // The heading itself stays, and so does the next one — a fold that hid its
    // own title would leave nothing to click to undo it.
    expect(cm.state.doc.sliceString(0, 5)).toBe('# One')

    act(() => {
      unfoldCode(cm)
    })
    const left: string[] = []
    foldedRanges(cm.state).between(0, cm.state.doc.length, (from, to) => {
      left.push(cm.state.doc.sliceString(from, to))
    })
    expect(left).toEqual([])
  })

  it('gives the gutter its arrow', () => {
    const path = freshPath()
    seed({ [path]: '# One\nfirst' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    expect(view(container).dom.querySelector('.cm-foldGutter'), 'no fold gutter').not.toBeNull()
  })

  it('offers nothing on a note with no headings', () => {
    const path = freshPath()
    seed({ [path]: 'just a paragraph' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const cm = view(container)
    act(() => {
      cm.dispatch({ selection: { anchor: 0 } })
    })
    expect(foldCode(cm)).toBe(false)
  })
})

describe('Editor — the note it shows moves to another name', () => {
  /** Shows the editor for whatever the pane's first tab points at, as the workspace does. */
  function Host(): React.JSX.Element {
    const path = useAppStore((s) => s.panes.find((pane) => pane.id === PANE_ID)?.tabs[0]?.path ?? '')
    return <Editor path={path} paneId={PANE_ID} />
  }

  /** A vault whose reads answer from `files`, each held until `hold` lets it go. */
  function fakeVault(files: Map<NotePath, string>, hold: () => Promise<void> = () => Promise.resolve()): VaultAdapter {
    return {
      kind: 'remote',
      name: 'Shared',
      writable: true,
      list: async () => [],
      read: async (path) => {
        await hold()
        const text = files.get(path)
        if (text === undefined) throw new Error(`File not found: ${path}`)
        return text
      },
      readBinary: async () => new Blob(),
      write: async (path, text) => {
        files.set(path, text)
      },
      writeBinary: async () => {},
      remove: async () => {},
      rename: async () => {},
      exists: async () => false,
    }
  }

  function openIn(path: NotePath, text: string, adapter: VaultAdapter): void {
    seed(
      { [path]: text },
      {
        adapter,
        panes: [{ id: PANE_ID, tabs: [{ id: 'tab-1', kind: 'note', path, mode: 'edit' } as Tab], activeTabId: 'tab-1' }],
      },
    )
  }

  it('keeps the caret and the undo history when another device renames it', async () => {
    // The tab follows the rename, and the editor used to start the note
    // afresh: the caret went to the top, where the next keystrokes landed,
    // and nothing typed before could be undone.
    const text = 'line one\nline two\nline three here\n'
    const files = new Map([['b.md', text]])
    openIn('b.md', text, fakeVault(files))
    const { container } = render(<Host />)
    const cm = view(container)
    act(() => {
      cm.dispatch({ changes: { from: 30, insert: 'X' }, selection: { anchor: 31 }, userEvent: 'input.type' })
    })
    files.delete('b.md')
    files.set('c.md', 'line one\nline two\nline three hXere\n')

    await act(async () => {
      await useAppStore.getState().applyVaultChange({ type: 'rename', from: 'b.md', to: 'c.md' })
    })

    expect(useAppStore.getState().panes[0]?.tabs[0]?.path).toBe('c.md')
    expect(view(container).state.selection.main.head).toBe(31)
    act(() => {
      undo(view(container))
    })
    expect(view(container).state.doc.toString()).toBe(text)
  })

  it('keeps the caret where the reader was typing when their text moves to a conflict copy', async () => {
    let release: () => void = () => {}
    const files = new Map([['n.md', 'para one\npara two\n']])
    openIn('n.md', 'para one\npara two\n', fakeVault(files, () => new Promise<void>((resolve) => (release = resolve))))
    const { container } = render(<Host />)
    const cm = view(container)

    // Another device's save is being read when the reader types.
    files.set('n.md', 'para one\npara two\nfrom the other device\n')
    let applying: Promise<void> = Promise.resolve()
    act(() => {
      applying = useAppStore.getState().applyVaultChange({ type: 'upsert', path: 'n.md' })
    })
    act(() => {
      cm.dispatch({ changes: { from: 4, insert: 'C' }, selection: { anchor: 5 }, userEvent: 'input.type' })
    })
    await act(async () => {
      release()
      await applying
    })

    const tab = useAppStore.getState().panes[0]?.tabs[0]?.path ?? ''
    expect(tab).toMatch(/^n \(conflict .+\)\.md$/)
    expect(view(container).state.doc.toString()).toBe('paraC one\npara two\n')
    expect(view(container).state.selection.main.head).toBe(5)
  })
})

describe('Editor — another vault with a note of the same name', () => {
  const open = (adapter: VaultAdapter): Promise<unknown> => act(() => useAppStore.getState().openVault(adapter))
  const vault = (name: string, text: string): VaultAdapter => createMemoryVault({ 'Home.md': text }, { name })
  const type = (target: EditorView, insert: string): void =>
    act(() => target.dispatch({ changes: { from: target.state.doc.length, insert }, selection: { anchor: 4 }, userEvent: 'input' }))

  it('undo does not bring back what was typed in the vault before', async () => {
    await open(vault('Anna', '# Anna\n'))
    const { container } = render(<Editor path="Home.md" paneId={PANE_ID} />)
    type(view(container), 'my pin is 4711')
    const bens = vault('Ben', '# Home of Ben\n')
    await open(bens)

    expect(view(container).state.doc.toString()).toBe('# Home of Ben\n')
    act(() => void undo(view(container)))
    await act(() => useAppStore.getState().saveAll())
    expect(view(container).state.doc.toString()).toBe('# Home of Ben\n')
    expect(await bens.read('Home.md')).toBe('# Home of Ben\n')
    // Nor is the caret where the reader before had left it.
    expect(view(container).state.selection.main.head).toBe(0)

    // And what is typed now is undone as ever.
    type(view(container), 'bread')
    act(() => void undo(view(container)))
    expect(view(container).state.doc.toString()).toBe('# Home of Ben\n')
  })

  it('a reload, or the same vault reached another way, leaves what can be undone', async () => {
    const adapter = vault('Anna', '# Anna\n')
    await open(adapter)
    const { container } = render(<Editor path="Home.md" paneId={PANE_ID} />)
    type(view(container), 'more')
    await act(() => useAppStore.getState().reloadVault())
    await open({ ...adapter, sameVault: async () => true })
    expect(view(container).state.doc.toString()).toBe('# Anna\nmore')
    act(() => void undo(view(container)))
    expect(view(container).state.doc.toString()).toBe('# Anna\n')
  })

  it('forgets the caret of a note that was closed before the vault changed', async () => {
    await open(vault('Anna', '# Anna\n'))
    const first = render(<Editor path="Home.md" paneId={PANE_ID} />)
    type(view(first.container), 'more')
    first.unmount()
    await open(vault('Ben', '# Home of Ben\n'))
    const second = render(<Editor path="Home.md" paneId={PANE_ID} />)
    expect(view(second.container).state.selection.main.head).toBe(0)
  })
})

describe('Editor — "Keep single line breaks"', () => {
  it('counts in what is drawn as well, and when it is switched', async () => {
    const path = freshPath()
    seed({ [path]: 'text\n\n> [!note] A\n> one\n> two\n\n![[Other]]\n', 'Other.md': 'three\nfour\n' })
    const { container } = render(<Editor path={path} paneId={PANE_ID} />)
    const breaks = (): number => container.querySelectorAll('.cm-drawn br').length
    expect(container.querySelectorAll('.cm-drawn')).toHaveLength(2)
    expect(breaks()).toBe(0)
    act(() => useAppStore.getState().updateSettings({ strictLineBreaks: false }))
    await vi.waitFor(() => expect(breaks()).toBe(2))
    act(() => useAppStore.getState().updateSettings({ strictLineBreaks: true }))
    await vi.waitFor(() => expect(breaks()).toBe(0))
  })
})
