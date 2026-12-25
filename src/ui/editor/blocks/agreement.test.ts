/**
 * Two promises about the drawn blocks: they stand where the reading view has
 * them, and the text of the note is the same with them as without them.
 */
import { redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import fixtures from '../../../core/markdown/render.test.ts?raw'
import { blocksOf, loadMath, renderMarkdown } from '../../../core/markdown/render'
import type { EditorSetupOptions } from '../setup'
import { createEditorExtensions } from '../setup'
import { blocks, rereadBlocks } from './drawnBlocks'

/** Every text in the tests of the reading view that has more than one line or a sign of a block. */
function notesIn(source: string): string[] {
  const found = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && /\n|\$\$|^>|!\[\[|%%/.test(node.text)) found.add(node.text)
    // Notes that are written as a list of lines.
    if (ts.isArrayLiteralExpression(node) && node.elements.length > 1 && node.elements.every(ts.isStringLiteralLike)) {
      found.add(node.elements.map((one) => (one as ts.StringLiteral).text).join('\n'))
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('render.test.ts', source, ts.ScriptTarget.Latest, true))
  return [...found]
}

const views: EditorView[] = []
function open(doc: string, isDrawn: boolean): EditorView {
  const options: EditorSetupOptions = {
    resolveLink: () => 'Other.md',
    liveSyntaxHiding: () => true,
    showLineNumbers: true,
    spellcheck: false,
    fontSize: 16,
    editorFont: '',
    onChange: () => {},
    ...(isDrawn && {
      blocks: {
        path: () => 'Note.md',
        isNote: () => true,
        render: (markdown: string, names: string) =>
          renderMarkdown(markdown, { currentPath: 'Note.md', whole: names, showProperties: false, resolveLink: () => 'Other.md', getEmbedContent: () => 'the other note' }),
      },
    }),
  }
  const view = new EditorView({ state: EditorState.create({ doc, extensions: createEditorExtensions(options) }), parent: document.body })
  views.push(view)
  return view
}

beforeAll(async () => {
  Range.prototype.getClientRects = (() => []) as unknown as typeof Range.prototype.getClientRects
  await loadMath()
})
afterAll(() => views.forEach((view) => view.destroy()))

const placesOf = (state: EditorState): string[] =>
  state.field(blocks).drawn.map(({ from, to, kind }) => `${kind.name} ${state.doc.lineAt(from).number - 1}-${state.doc.lineAt(to).number}`)
const plain = (text: string | null): string => (text ?? '').replace(/\s+/g, '')

describe('the places of drawn blocks', () => {
  const notes = notesIn(fixtures)

  it('are those of the reading view, in every note its tests have', () => {
    expect(notes.length).toBeGreaterThan(200)
    let drawn = 0
    for (const note of notes) {
      const { state } = open(note, true)
      const read = blocksOf(state.doc.toString())
      for (const one of state.field(blocks).drawn) {
        drawn += 1
        const lines = [state.doc.lineAt(one.from).number - 1, state.doc.lineAt(one.to).number]
        expect(read.map(({ from, to }) => [from, to]), note).toContainEqual(lines)
        expect(one.source, note).toBe(state.doc.toString().split('\n').slice(...lines).join('\n'))
      }
      views.pop()!.destroy()
    }
    expect(drawn).toBeGreaterThan(70)
  }, 60_000)

  it('move with lines above them to where the note would be read anew', () => {
    for (const note of notes) {
      const view = open(`first\n\n${note}`, true)
      const before = view.state.field(blocks).drawn.map(({ id }) => id)
      view.dispatch({ changes: { from: 0, insert: 'new line\n\nand another\n' } })
      const moved = placesOf(view.state)
      view.dispatch({ effects: rereadBlocks.of(null) })
      expect(placesOf(view.state), note).toEqual(moved)
      expect(view.state.field(blocks).drawn.map(({ id }) => id), note).toEqual(before)
      views.pop()!.destroy()
    }
  }, 60_000)

  it('show what the reading view shows there', () => {
    const note = '# A\n\n> [!tip]+ Do *this*\n> - [ ] one\n> - [x] two [[Other|there]]\n\ntext\n\n$$\nx^2\n$$\n\n> [!note]\n> see [the page][p]\n\n[p]: https://example.org\n'
    const view = open(note, true)
    const page = document.createElement('div')
    page.innerHTML = renderMarkdown(note, { currentPath: 'Note.md', resolveLink: () => 'Other.md' })
    const parts = [...page.querySelectorAll('.callout, .math-block')]
    const drawn = [...view.contentDOM.querySelectorAll('.cm-drawn-body > *')]
    expect(drawn.map((one) => one.className)).toEqual(parts.map((one) => one.className))
    expect(drawn.map((one) => plain(one.textContent))).toEqual(parts.map((one) => plain(one.textContent)))
    expect(drawn[2]!.querySelector('a')?.getAttribute('href')).toBe('https://example.org')
  })
})

describe('the text', () => {
  /** The same numbers every time, so a failure can be looked at. */
  let seed = 20261224
  const random = (below: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed % below
  }

  const PIECES = [
    '> [!note] Title\n> body with *signs*\n\n',
    '$$\n\\frac{a}{b}\n$$\n\n',
    'words and $x^2$ in a line\n\n',
    '```js\nconst a = 1\n```\n\n',
    '```mermaid\ngraph TD; A-->B\n```\n\n',
    '![[Other]]\n\n',
    '%%hidden\nin two lines%%\n\n',
    '- [ ] a task\n- [/] half\n\n',
    '## Heading\n\n',
    // Drawn as in reading. One that is written in keeps what is written beside it apart from its rows: see `tables.test.ts`.
    '> | a | b |\n> | - | - |\n> | 1 | 2 |\n\n',
    'plain text that goes on for a while, as text does. '.repeat(6) + '\n\n',
  ]
  const TYPED = ['a', ' ', '\n', '$$', '$', '>', '```', '%%', '|', '- [ ] ', '#', '![[Other]]', '---\n', 'é', '漢字', '\t']

  it('stays that of the same note without them, in 1,000 rounds of writing, pasting, deleting and undoing', () => {
    let doc = '---\ntitle: Long\n---\n\n'
    while (doc.length < 100_000) doc += PIECES[random(PIECES.length)]
    const pair = [open(doc, true), open(doc, false)]
    const both = (act: (view: EditorView) => void): void => pair.forEach(act)

    for (let round = 0; round < 1000; round += 1) {
      const { length } = pair[0]!.state.doc
      const at = random(length)
      const near = Math.min(length, at + random(3) * random(60))
      const far = Math.min(length, at + random(400))
      const goes = random(2) === 0 ? redo : undo
      const what = random(12)
      // Mostly near where one is, as people write.
      if (what < 5) {
        const insert = TYPED[random(TYPED.length)]!
        both((view) => view.dispatch(view.state.replaceSelection(insert), { userEvent: 'input.type' }))
      } else if (what < 7) both((view) => view.dispatch({ selection: { anchor: at, head: near } }))
      else if (what === 7) {
        const insert = PIECES[random(PIECES.length)]! + PIECES[random(PIECES.length)]!
        both((view) => view.dispatch(view.state.replaceSelection(insert), { userEvent: 'input.paste' }))
      } else if (what === 8) both((view) => view.dispatch({ changes: { from: at, to: far }, userEvent: 'delete' }))
      else if (what === 9) both(undo)
      else if (what === 10) both(goes)
      else {
        const key = ['Enter', 'Backspace', 'Delete', 'Tab'][random(4)]!
        both((view) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
      }
      if (random(15) === 0) pair[0]!.dispatch({ effects: rereadBlocks.of(null) })
      if (!pair[0]!.state.doc.eq(pair[1]!.state.doc)) expect(pair[0]!.state.doc.toString(), `round ${round}`).toBe(pair[1]!.state.doc.toString())
    }
    // As far back as either can go.
    let steps = 0
    while (undo(pair[1]!)) {
      expect(undo(pair[0]!)).toBe(true)
      steps += 1
    }
    expect(steps).toBeGreaterThan(50)
    expect(undo(pair[0]!)).toBe(false)
    expect(pair[0]!.state.doc.toString()).toBe(pair[1]!.state.doc.toString())
  }, 120_000)
})
