import { codeFolding, foldedRanges } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import type { Command } from '@codemirror/view'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'

import { foldEverything, foldLess, foldMore, unfoldEverything } from './folding'
import { noteLanguage } from './language'

const NOTE = '# One\n\ntext\n\n## Two\n\n- a\n  - b\n    - c\n- d\n\n### Three\n\nmore\n\n# Four\n\nend\n'
let view: EditorView
afterEach(() => view.destroy())

function open(doc: string): (command: Command) => string[] {
  view = new EditorView({ state: EditorState.create({ doc, extensions: [noteLanguage, codeFolding()] }), parent: document.body })
  return (command) => {
    command(view)
    const from: number[] = []
    foldedRanges(view.state).between(0, view.state.doc.length, (at) => void from.push(at))
    return from.sort((a, b) => a - b).map((at) => view.state.doc.lineAt(at).text.trim())
  }
}

describe('folding a whole note', () => {
  it('folds everything, and opens it again', () => {
    const run = open(NOTE)
    expect(run(foldEverything)).toEqual(['# One', '## Two', '- a', '- b', '### Three', '# Four'])
    expect(run(unfoldEverything)).toEqual([])
  })

  it('folds one level more, from the inside, and one level less, from the outside', () => {
    const run = open(NOTE)
    expect(run(foldMore)).toEqual(['- b'])
    expect(run(foldMore)).toEqual(['- a', '- b'])
    expect(run(foldMore)).toEqual(['- a', '- b', '### Three'])
    expect(run(foldEverything)).toHaveLength(6)
    expect(run(foldLess)).toEqual(['## Two', '- a', '- b', '### Three'])
    expect(run(foldLess)).toEqual(['- a', '- b', '### Three'])
  })

  it('folds the properties along with the rest, and they stay so one level less', () => {
    const run = open(`---\na: 1\n---\n\n${NOTE}`)
    expect(run(foldEverything)).toEqual(['---', '# One', '## Two', '- a', '- b', '### Three', '# Four'])
    expect(run(foldLess)).toEqual(['---', '## Two', '- a', '- b', '### Three'])
    expect(run(unfoldEverything)).toEqual([])
  })

  it.each([
    ['text', '# One and more'],
    ['b\n', '# One and more'],
    ['end', '# Four and more'],
  ])('with the cursor in what is folded, at %j, the next words stand at the fold', (words, line) => {
    const run = open(NOTE)
    view.dispatch({ selection: { anchor: NOTE.indexOf(words) + 1 } })
    run(foldEverything)
    for (const letter of ' and more') view.dispatch(view.state.replaceSelection(letter), { userEvent: 'input.type' })
    expect(view.state.doc.toString()).toBe(NOTE.replace(line.replace(' and more', ''), line))
  })

  it('does nothing in a note with nothing to fold', () => {
    const run = open('just text')
    for (const command of [foldEverything, foldMore, foldLess, unfoldEverything]) expect(run(command)).toEqual([])
  })
})
