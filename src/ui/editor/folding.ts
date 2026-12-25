/**
 * SpaceLink — folding a whole note: all of it, or one level more or less. The
 * levels are those of the headings, and below them those of the lists.
 */
import { ensureSyntaxTree, foldEffect, foldable, foldedRanges, unfoldAll, unfoldEffect } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { Command, EditorView } from '@codemirror/view'

interface Fold {
  from: number
  to: number
  level: number
  isFolded: boolean
}

/** Long enough for any note a person wrote; a longer one folds as far as it was read. */
const READING_MS = 1000
const LISTS_FROM = 7

function foldsIn(state: EditorState, withProperties = false): Fold[] {
  const folded = new Set<string>()
  foldedRanges(state).between(0, state.doc.length, (from, to) => void folded.add(`${from}-${to}`))
  const folds: Fold[] = []
  let depth = 0
  const add = (at: number, level: number): void => {
    const line = state.doc.lineAt(at)
    const range = foldable(state, line.from, line.to)
    if (range) folds.push({ ...range, level, isFolded: folded.has(`${range.from}-${range.to}`) })
  }
  ensureSyntaxTree(state, state.doc.length, READING_MS)?.iterate({
    enter({ name, from }) {
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name)
      if (heading) add(from, Number(heading[1]))
      else if (name === 'Properties' && withProperties) add(from, 0)
      else if (name === 'ListItem') {
        add(from, LISTS_FROM + depth)
        depth += 1
      }
    },
    leave({ name }) {
      if (name === 'ListItem') depth -= 1
    },
  })
  return folds
}

function change(view: EditorView, folds: readonly Fold[], effect: typeof foldEffect): boolean {
  if (folds.length === 0) return false
  view.dispatch({ effects: folds.map(({ from, to }) => effect.of({ from, to })) })
  return true
}

/** The properties too, which are no level of the text and open with `unfoldEverything` or their arrow. */
export const foldEverything: Command = (view) => change(view, foldsIn(view.state, true).filter(({ isFolded }) => !isFolded), foldEffect)

/** The innermost level that is still open. */
export const foldMore: Command = (view) => {
  const open = foldsIn(view.state).filter(({ isFolded }) => !isFolded)
  const level = Math.max(...open.map((one) => one.level))
  return change(view, open.filter((one) => one.level === level), foldEffect)
}

/** The outermost level that is folded. */
export const foldLess: Command = (view) => {
  const folded = foldsIn(view.state).filter(({ isFolded }) => isFolded)
  const level = Math.min(...folded.map((one) => one.level))
  return change(view, folded.filter((one) => one.level === level), unfoldEffect)
}

/** Code and properties that were folded by their arrow too. */
export const unfoldEverything: Command = (view) => unfoldAll(view)
