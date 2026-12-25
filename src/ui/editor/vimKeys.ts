/** SpaceLink — the keys of Vim. Fetched only by who has turned them on (`vimKeys`). */
import type { Extension } from '@codemirror/state'
import { Prec } from '@codemirror/state'
import { ViewPlugin } from '@codemirror/view'
import { getCM, vim } from '@replit/codemirror-vim'

import { drawingIn } from './blocks/drawnBlocks'

/**
 * To these keys a drawn block is like folded text, which `j` passes over, and
 * `dj` takes with it. Here it has lines, as it has for the arrow keys. Only one
 * that is written in as it is drawn, a table, stays one step.
 */
const linesOfBlocks = ViewPlugin.define((view) => {
  const keys = getCM(view)
  if (!keys) return {}
  const passOver = keys.findPosV.bind(keys)
  const isInBlock = (line: number): boolean => {
    const { doc } = view.state
    if (line < 0 || line >= doc.lines) return false
    const { from } = doc.line(line + 1)
    const block = drawingIn(view.state, from, from)
    return block !== null && block.kind.whenTouched !== 'drawing'
  }
  keys.findPosV = (start, amount, unit, column) => {
    if (unit !== 'line') return passOver(start, amount, unit, column)
    const by = Math.sign(amount)
    let at: ReturnType<typeof passOver> = passOver(start, 0, unit, column)
    for (let i = 0; i < Math.round(Math.abs(amount)); i += 1) {
      if (isInBlock(at.line + by)) at = Object.assign(at, { line: at.line + by })
      else at = passOver(at, by, unit, column)
    }
    return at
  }
  return {}
})

/** With its mode in words below the text: a cursor of another shape says it to nobody who cannot see it. */
export const vimExtension: Extension = Prec.highest([vim({ status: true }), linesOfBlocks])
