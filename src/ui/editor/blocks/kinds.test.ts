import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { noteLanguage } from '../language'
import { codeBlocks, codeIn } from './codeBlocks'
import { comments } from './comments'
import { blocks, redrawBlocks } from './drawnBlocks'
import { drawnBlocks } from './frame'
import { atMargin, drawnKinds } from './kinds'

beforeAll(() => {
  // jsdom lays nothing out, and the editor measures in the next frame.
  Range.prototype.getClientRects = (() => []) as unknown as typeof Range.prototype.getClientRects
})

const render = vi.fn((markdown: string) => `<p>${markdown.replace(/</g, '&lt;')}</p>`)
const views: EditorView[] = []
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy())
  render.mockReset().mockImplementation((markdown) => `<p>${markdown.replace(/</g, '&lt;')}</p>`)
})

function open(doc: string, isReadOnly = false): EditorView {
  const kinds = drawnKinds((target) => target === '' || target === 'Note')
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [noteLanguage, EditorState.readOnly.of(isReadOnly), drawnBlocks({ kinds, path: () => 'A.md', draws: () => true, render }), codeBlocks, comments],
    }),
    parent: document.body,
  })
  views.push(view)
  return view
}
const kindsIn = (doc: string): string[] => open(`${doc}\n\nend`).state.field(blocks).drawn.map(({ kind }) => kind.name)

describe('which blocks are drawn', () => {
  it.each([
    ['> [!note] A', ['callout']],
    ['> only quoted', []],
    ['$$\nx\n$$', ['math']],
    ['```mermaid\ngraph TD\n```', ['diagram']],
    ['```js\n1\n```', []],
    ['![[Note]]', ['embed']],
    ['![[#Part]]', ['embed']],
    ['![[picture.png]]', []],
    ['- one\n\n  > [!note] in a list', ['callout']],
    // Its bullet would be gone with the lines.
    ['- $$\n  x\n  $$', []],
  ])('%j', (doc, kinds) => expect(kindsIn(doc)).toEqual(kinds))

  it('takes the margin of a list away, and only that', () => {
    expect(atMargin('  > a\n\n    > b')).toEqual({ text: '> a\n\n  > b', indent: 2 })
    expect(atMargin('> a\n> b')).toEqual({ text: '> a\n> b', indent: 0 })
  })
})

describe('a drawing', () => {
  it('keeps what is folded open or shut when it is drawn anew', () => {
    render.mockReturnValue('<details open><summary>A</summary>1</details>')
    const view = open('> [!note]+ A\n\nend')
    const fold = (): HTMLDetailsElement => view.contentDOM.querySelector('details')!
    fold().open = false
    render.mockReturnValue('<details open><summary>A</summary>2</details>')
    view.dispatch({ effects: redrawBlocks.of(null) })
    expect(fold().textContent).toBe('A2')
    expect(fold().open).toBe(false)
  })

  it('leaves the picture of a diagram there until the next one is', () => {
    render.mockReturnValue('<figure class="diagram">old</figure>')
    const view = open('```mermaid\ngraph TD\n```\n\nend')
    render.mockReturnValue('<pre>graph</pre>')
    view.dispatch({ effects: redrawBlocks.of(null) })
    expect(view.contentDOM.querySelector('.cm-drawn-diagram')!.textContent).toBe('old')
    render.mockReturnValue('<figure class="diagram">new</figure>')
    view.dispatch({ effects: redrawBlocks.of(null) })
    expect(view.contentDOM.querySelector('.cm-drawn-diagram')!.textContent).toBe('new')
  })

  it('has boxes to tick only for who may write', () => {
    render.mockReturnValue('<ul><li class="task-item"><input type="checkbox" data-line="1" disabled></li></ul>')
    const box = (isReadOnly: boolean): HTMLInputElement => open('> [!note]\n> - [ ] a\n\nend', isReadOnly).contentDOM.querySelector('input')!
    expect(box(false).disabled).toBe(false)
    expect(box(true).disabled).toBe(true)
  })
})

describe('a block of code', () => {
  const copied = (doc: string): string => {
    const { state } = open(`${doc}\n\nend`)
    return codeIn(state, state.field(blocks).code[0]!)
  }

  it.each([
    ['```js\na\n\n  b\n```', 'a\n\n  b'],
    ['````\n```\n````', '```'],
    ['- item\n\n  ```\n  a\n    b\n  ```', 'a\n  b'],
    ['> ```\n> a\n> ```', 'a'],
    ['```js\nnever closed', 'never closed\n\nend'],
  ])('is copied without its fence: %j', (doc, code) => expect(copied(doc)).toBe(code))

  it('has a box, its language and a button, and shows its fence to the cursor only', () => {
    const view = open('```js\nconst a = 1\n```\n\nend')
    const lines = (): string[] => [...view.contentDOM.querySelectorAll('.cm-codeBlock')].map((line) => line.querySelector('.cm-hidden-syntax')?.textContent ?? '')
    expect(lines()).toEqual(['```js', '', '```'])
    expect(view.contentDOM.querySelector('.cm-codeSign')!.textContent).toBe('jsCopy')
    view.dispatch({ selection: { anchor: 8 } })
    expect(lines()).toEqual(['', '', ''])
  })
})

describe('what only the writer sees', () => {
  it('stays on the page, with a sign', () => {
    const view = open('a %%b%% c\n\n%%\nd\n%%\n\nend')
    expect([...view.contentDOM.querySelectorAll('.cm-comment')].map((one) => one.textContent).join('|')).toBe('%%b%%|%%|d|%%')
    expect(view.contentDOM.querySelectorAll('[aria-label="Readers do not see this"]')).toHaveLength(2)
    expect(view.contentDOM.textContent).toContain('a %%b%% c')
  })
})
