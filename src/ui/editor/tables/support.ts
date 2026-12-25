/**
 * SpaceLink — what tables need of the editor around them.
 *
 * The cursor of the note says which cell is in use, wherever it was put: by a
 * key, a click, undo, a command or a hit of the search. This follows it, and
 * keeps what is written beside a table, or by a command into it, from breaking it.
 */
import type { Extension, Line, Text, TransactionSpec } from '@codemirror/state'
import { EditorState, Prec, StateEffect, Transaction } from '@codemirror/state'
import type { PluginValue, ViewUpdate } from '@codemirror/view'
import { EditorView, ViewPlugin, keymap } from '@codemirror/view'

import { readTable } from '../../../core/markdown/table'
import { useAppStore } from '../../../state/store'
import type { PlacedBlock } from '../blocks/drawnBlocks'
import { blocks, frameOfBlock, rereadBlocks, showLines, shownIn } from '../blocks/drawnBlocks'
import { fromTable, TableView, tableInUse } from './TableView'

const drawnTables = (state: EditorState): PlacedBlock[] => {
  const value = state.field(blocks, false)
  return value?.drawn.filter(({ id, kind }) => kind.name === 'table' && !value.open.has(id)) ?? []
}

function tableWith(state: EditorState): PlacedBlock | undefined {
  const { ranges, main } = state.selection
  if (state.readOnly || ranges.length > 1) return undefined
  return drawnTables(state).find(({ from, to }) => from <= main.from && main.to <= to)
}

function viewOf(view: EditorView, { id }: PlacedBlock): TableView | null {
  const frame = frameOfBlock(view, id)
  const drawn = frame && shownIn(frame)?.drawn
  return drawn instanceof TableView ? drawn : null
}

const isUndo = (tr: Transaction): boolean => tr.isUserEvent('undo') || tr.isUserEvent('redo')
/** From another device, or an AI: the editor takes it as it is. */
const isFromOutside = (tr: Transaction): boolean => tr.annotation(Transaction.addToHistory) === false

/** Lines that need a blank one before them once the letter that is being put together there is done. */
const gapsLater = StateEffect.define<readonly number[]>()

class Follower implements PluginValue {
  private isAsked = false
  private isGone = false
  /** The tables there were when the note was read last. */
  private known: ReadonlySet<number>
  /** Somebody writes the lines themselves: a table that comes of it stays text until they leave it. */
  private isTyping = false
  /** The last change was taken back, or made again. */
  private isUndone = false
  private marked: TableView | null = null
  /** Where blank lines are still to come, and what waits to make them. */
  private gaps: readonly number[] = []
  private closing: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly view: EditorView) {
    view.contentDOM.addEventListener('compositionend', this.composed)
    this.known = new Set(view.state.field(blocks).drawn.map(({ id }) => id))
    this.ask()
  }

  update(update: ViewUpdate): void {
    for (const tr of update.transactions) {
      this.gaps = [...this.gaps.map((at) => tr.changes.mapPos(at, -1)), ...tr.effects.flatMap((effect) => (effect.is(gapsLater) ? effect.value : []))]
    }
    if (this.gaps.length > 0 && update.docChanged) this.closeGaps(50)
    const table = tableInUse(this.view)
    if (table?.isWriting) return
    const others = update.transactions.filter((tr) => !tr.annotation(fromTable))
    if (others.length === 0 && !update.focusChanged && !update.viewportChanged) return
    if (table && others.some(({ docChanged }) => docChanged)) table.moveStart(update)
    for (const tr of others) {
      if (tr.docChanged) this.isUndone = isUndo(tr)
      if (tr.isUserEvent('input.insertTable')) queueMicrotask(() => !this.isGone && this.view.dispatch({ effects: rereadBlocks.of(null) }))
      if (tr.docChanged && !isFromOutside(tr)) this.isTyping = !isUndo(tr) && !tr.isUserEvent('input.insertTable') && !tr.isUserEvent('input.table')
      else if (tr.selection) this.isTyping = false
    }
    this.ask()
  }

  destroy(): void {
    this.isGone = true
    this.view.contentDOM.removeEventListener('compositionend', this.composed)
    if (this.closing !== null) clearTimeout(this.closing)
  }

  private readonly composed = (): void => {
    // The editor takes in what the letter became first.
    if (this.gaps.length > 0) this.closeGaps(0)
  }

  /** The blank lines that `guard` left out: the line would have moved away under the letter, which then comes twice. */
  private closeGaps(delay: number): void {
    if (this.closing !== null) clearTimeout(this.closing)
    this.closing = setTimeout(() => {
      this.closing = null
      const { view } = this
      if (view.composing || view.compositionStarted) {
        this.closeGaps(50)
        return
      }
      const { doc, selection } = view.state
      const at = this.gaps.filter((from) => doc.lineAt(from).from === from && doc.lineAt(from).text.trim() !== '')
      this.gaps = []
      if (at.length === 0) return
      const changes = view.state.changes(at.map((from) => ({ from, insert: '\n' })))
      view.dispatch({ changes, selection: { anchor: changes.mapPos(selection.main.anchor, 1), head: changes.mapPos(selection.main.head, 1) }, userEvent: 'input.type' })
    }, delay)
  }

  /** Once all that is going on at this moment is through. */
  private ask(): void {
    if (this.isAsked) return
    this.isAsked = true
    queueMicrotask(() => {
      this.isAsked = false
      if (!this.isGone) this.follow()
    })
  }

  private follow(): void {
    const { view } = this
    const { state } = view
    const value = state.field(blocks)
    if (value.isHeld) return
    const isNew = (id: number): boolean => !this.known.has(id)
    const last = tableInUse(view)
    if (last?.isCut) {
      if (!this.isUndone) {
        last.leaveCut()
        return
      }
      // The cursor is where the change was. A line written here would end what can be made again.
      last.endCut()
    }
    if (last?.isAhead) last.tellNote()
    const block = tableWith(view.state)
    const isWrittenAsText = block !== undefined && isNew(block.id) && this.isTyping
    this.known = new Set(value.drawn.map(({ id }) => id))
    if (isWrittenAsText) {
      view.dispatch({ effects: showLines.of(block.id) })
      return
    }
    const table = block ? viewOf(view, block) : null
    const hadFocus = last?.hasFocus === true || last?.lostFocus === true
    if (last) last.lostFocus = false
    if (last && last !== table) {
      last.close()
      if (hadFocus) view.focus()
    }
    this.marked?.mark(null)
    this.marked = null
    if (!table) return
    const isHere = view.root.activeElement === view.contentDOM || table.hasFocus || hadFocus
    if (isHere && !table.take(view.state.selection.main) && table.hasFocus) {
      table.close()
      view.focus()
    }
    // A hit of the search: the field to find keeps the focus.
    if (!isHere && view.dom.contains(view.root.activeElement)) {
      table.close()
      table.mark(view.state.selection.main.head)
      this.marked = table
    }
  }
}

/* ------------------------------------------------------------------ *
 * What others write into a table, and beside it
 * ------------------------------------------------------------------ */

const toOneLine = (text: string): string =>
  text
    .replace(/^\s*\n|\n\s*$/g, '')
    .replace(/[ \t]*\n[ \t]*/g, '<br>')
    .replace(/(?<!\\)\|/g, '\\|')

/** Pasted text and files, which do not know that they are in a cell. A command that makes several lines does not fit at all. */
const mayBeOneLine = (tr: Transaction): boolean => tr.annotation(Transaction.userEvent) === undefined || tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop')

const cellHolds = ({ from, to, source }: PlacedBlock, start: number, end: number): boolean =>
  from <= start && end <= to && (readTable(source)?.rows.some(({ cells }) => cells.some((cell) => cell.start <= start - from && end - from <= cell.end)) ?? false)

/** The same change with what goes into a cell as one line of text; null when nothing of it needs that. */
function fitted(tr: Transaction, tables: readonly PlacedBlock[]): TransactionSpec | null {
  const changes: { from: number; to: number; insert: string }[] = []
  const pieces: { from: number; to: number; text: string; at: number }[] = []
  let grown = 0
  let isFitted = false
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const text = inserted.toString()
    const isInCell = tables.some((table) => cellHolds(table, fromA, toA))
    const isFit = !isInCell || (text.includes('\n') && !mayBeOneLine(tr))
    const insert = isFit ? text : toOneLine(text)
    isFitted ||= insert !== text
    changes.push({ from: fromA, to: toA, insert })
    pieces.push({ from: fromB, to: toB, text: isFit ? '' : text, at: fromB + grown })
    grown += insert.length - text.length
  })
  if (!isFitted) return null
  const place = (offset: number): number => {
    const piece = pieces.findLast(({ from }) => from <= offset)
    if (!piece) return offset
    if (offset >= piece.to) return offset + grownBy(piece.to)
    return piece.at + (piece.text === '' ? offset - piece.from : toOneLine(piece.text.slice(0, offset - piece.from)).length)
  }
  const grownBy = (end: number): number => {
    const next = pieces.find(({ from }) => from > end)
    return next ? next.at - next.from : grown
  }
  const { main } = tr.newSelection
  const event = tr.annotation(Transaction.userEvent)
  return {
    changes,
    selection: { anchor: place(main.anchor), head: place(main.head) },
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
    ...(event !== undefined && { userEvent: event }),
  }
}

/** Whether a change to the lines of a table, or up to them, leaves something that is none. A table that goes as a whole may go. */
function breaks(tr: Transaction, { from, to }: PlacedBlock): boolean {
  if (!tr.changes.touchesRange(from, to)) return false
  let isGone = false
  tr.changes.iterChangedRanges((fromA, toA) => (isGone ||= fromA <= from && toA >= to))
  if (isGone) return false
  const before = readTable(tr.startState.sliceDoc(from, to))
  const after = readTable(tr.newDoc.sliceString(tr.newDoc.lineAt(tr.changes.mapPos(from, 1)).from, tr.newDoc.lineAt(tr.changes.mapPos(to, -1)).to))
  return before !== null && after === null
}

function isTablePasted(tr: Transaction, at: number): boolean {
  if (!tr.isUserEvent('input.paste') && !tr.isUserEvent('input.drop')) return false
  let isTable = false
  tr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
    if (fromB <= at && at < toB) isTable ||= readTable(tr.newDoc.sliceString(at, toB).split(/\n[ \t]*(?:\n|$)/)[0]!) !== null
  })
  return isTable
}

/** Where a blank line is missing now: a line right below a table is a row of it. */
function gapsNeeded(tr: Transaction, tables: readonly PlacedBlock[]): number[] {
  const { newDoc: doc, startState } = tr
  const gaps = new Set<number>()
  const lineBelow = (end: number): { from: number; text: string } | null => {
    const line = doc.lineAt(end)
    return line.number < doc.lines ? doc.line(line.number + 1) : null
  }
  for (const { from, to } of tables) {
    const old = startState.doc.lineAt(to)
    const wasFree = old.number === startState.doc.lines || startState.doc.line(old.number + 1).text.trim() === ''
    const below = lineBelow(tr.changes.mapPos(to, -1))
    if (!wasFree || !below || below.text.trim() === '' || tr.changes.mapPos(from, 1) >= tr.changes.mapPos(to, -1)) continue
    // A row can be typed there. A table that is pasted is one of its own.
    if (tr.isUserEvent('input.insertTable') || !below.text.trimStart().startsWith('|') || isTablePasted(tr, below.from)) gaps.add(below.from)
  }
  if (tr.isUserEvent('input.insertTable')) {
    tr.changes.iterChanges((_fromA, _toA, _fromB, toB, inserted) => {
      const below = inserted.line(inserted.lines).length === 0 ? doc.lineAt(toB) : lineBelow(toB)
      if (below && below.text.trim() !== '') gaps.add(below.from)
    })
  }
  return [...gaps]
}

const WHY_NOT = 'A cell of a table holds one line of text. To write anything else there, use “Edit source” of the table.'
const WHY_NOT_BESIDE = 'That would break the table beside it. To change its lines, use “Edit source” of the table.'

const guard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(fromTable) || isFromOutside(tr) || isUndo(tr) || tr.isUserEvent('input.table')) return tr
  const tables = drawnTables(tr.startState)
  if (tables.length === 0 && !tr.isUserEvent('input.insertTable')) return tr
  const spec = tables.length === 0 ? null : fitted(tr, tables)
  const now = spec ? tr.startState.update({ ...spec, filter: false }) : tr
  const broken = tables.find((table) => breaks(now, table))
  if (broken) {
    const { from, to } = broken
    let isWithin = true
    tr.changes.iterChangedRanges((fromA, toA) => (isWithin &&= from <= fromA && toA <= to))
    queueMicrotask(() => useAppStore.getState().pushToast(isWithin ? WHY_NOT : WHY_NOT_BESIDE, 'info'))
    return []
  }
  const gaps = gapsNeeded(now, tables)
  const first = spec ?? tr
  if (gaps.length > 0 && tr.isUserEvent('input.type.compose')) return [first, { effects: gapsLater.of(gaps), sequential: true }]
  return gaps.length === 0 ? first : [first, { changes: gaps.map((from) => ({ from, insert: '\n' })), sequential: true }]
})

/** A list, a quote, a footnote, HTML and another table go on until a blank line. */
const TAKES_TABLE = /(?:^|\n)(?:[ \t]*(?:[-*+>]|\d+[.)]|\[\^|<)|[ \t]{2})|\|/

/** The lines right above a place, up to a blank one. */
function linesAbove(doc: Text, at: Line): string {
  let first = at
  while (first.number > 1 && doc.line(first.number - 1).text.trim() !== '') first = doc.line(first.number - 1)
  return doc.sliceString(first.from, at.from)
}

/** Alt and an arrow beside a table: the lines go past all of it, and not between its rows. */
const movePast = (isDown: boolean) => (view: EditorView): boolean => {
  const { state } = view
  const { doc, selection } = state
  const { main, ranges } = selection
  if (state.readOnly || ranges.length > 1) return false
  const first = doc.lineAt(main.from)
  let last = doc.lineAt(main.to)
  if (!main.empty && main.to === last.from) last = doc.line(last.number - 1)
  const table = drawnTables(state).find(({ from, to }) =>
    isDown ? from === last.to + 1 : to < first.from && /^\n(?:[ \t]*\n)?$/.test(doc.sliceString(to, first.from)),
  )
  if (!table) return false
  const lines = doc.sliceString(first.from, last.to)
  const gap = TAKES_TABLE.test(isDown ? linesAbove(doc, first) : lines) ? '\n' : ''
  // Another table right below them would go on with the rows of this one.
  const rest = !isDown && last.number < doc.lines && doc.line(last.number + 1).text.trim() !== '' ? '\n' : ''
  const start = isDown ? table.to - (table.from - first.from) + gap.length + 2 : table.from
  const place = (offset: number): number => start + Math.min(offset - first.from, lines.length)
  view.dispatch({
    changes: isDown
      ? [{ from: first.from, to: table.from, insert: gap }, { from: table.to, insert: `\n\n${lines}` }]
      : [{ from: table.from, insert: `${lines}\n${gap}` }, { from: table.to, to: last.to, insert: rest }],
    selection: { anchor: place(main.anchor), head: place(main.head) },
    scrollIntoView: true,
    userEvent: 'move.line',
  })
  return true
}

/** The cell with the cursor comes into view, and not the edge of a table that is higher than the screen. */
const scrollToCell = EditorView.scrollHandler.of((view, range) => {
  const block = drawnTables(view.state).find(({ from, to }) => from <= range.head && range.head <= to)
  const table = block && viewOf(view, block)
  const cell = table?.elementFor(range.head - block!.from)
  cell?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  return cell !== undefined
})

export const support: Extension = [ViewPlugin.define((view) => new Follower(view)), guard, scrollToCell, Prec.high(keymap.of([{ key: 'Alt-ArrowDown', run: movePast(true) }, { key: 'Alt-ArrowUp', run: movePast(false) }]))]
