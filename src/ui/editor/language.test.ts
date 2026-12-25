import { ensureSyntaxTree, foldable, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { noteLanguage } from './language'

const parsed = (state: EditorState): EditorState => {
  ensureSyntaxTree(state, state.doc.length, 5000)
  return state
}
const open = (doc: string): EditorState => parsed(EditorState.create({ doc, extensions: [noteLanguage] }))
const names = (state: EditorState): string[] => {
  const found: string[] = []
  for (let node = ensureSyntaxTree(state, state.doc.length, 5000)!.topNode.firstChild; node; node = node.nextSibling) found.push(node.name)
  return found
}
const fold = (state: EditorState, line: number): string | null => {
  const at = state.doc.line(line)
  const range = foldable(state, at.from, at.to)
  return range && state.sliceDoc(range.from, range.to)
}

const NOTE = '---\ntitle: Hi\ntags: [a]\n---\n\n# One\n\ntext\n'

describe('the properties of a note, to the parser of the editor', () => {
  it('are one block, and neither a rule nor a heading', () => {
    expect(names(open(NOTE))).toEqual(['Properties', 'ATXHeading1', 'Paragraph'])
    expect(names(open('---\na: 1\n...\ntext'))).toEqual(['Properties', 'Paragraph'])
    expect(names(open('---\na: 1\n\n- b\n---'))).toEqual(['Properties'])
  })

  it('fold as one from the first ---, and no line in them folds', () => {
    const state = open(NOTE)
    expect(fold(state, 1)).toBe('\ntitle: Hi\ntags: [a]\n---')
    expect(fold(state, 2)).toBeNull()
    expect(fold(state, 3)).toBeNull()
    expect(fold(state, 6)).toBe('\n\ntext')
  })

  it('are none without an end, nor further down', () => {
    expect(names(open('---\ntitle: Hi\n\ntext'))).toEqual(['HorizontalRule', 'Paragraph', 'Paragraph'])
    expect(names(open('a\n\n---\n\nb'))).toEqual(['Paragraph', 'HorizontalRule', 'Paragraph'])
  })

  it('are seen as soon as their last line is written, and gone with it, in a long note too', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `property${i}: some value of it`).join('\n')
    let state = open(`---\n${lines}\n\ntext\n${'\nmore text\n'.repeat(300)}`)
    expect(names(state)[0]).toBe('HorizontalRule')
    const at = 4 + lines.length + 1
    state = state.update({ changes: { from: at, insert: '---' } }).state
    expect(names(state)[0]).toBe('Properties')
    expect(syntaxTree(state).topNode.firstChild!.to).toBe(at + 3)
    state = state.update({ changes: { from: at, to: at + 3 } }).state
    expect(names(state)[0]).toBe('HorizontalRule')
  })
})
