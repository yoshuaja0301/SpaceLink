/**
 * SpaceLink — a table that is written in as it is drawn.
 *
 * The cell with the cursor of the note holds a small editor; all others show
 * what the reading view shows. There is one truth, the text of the note: the
 * field writes into it at every key, and shows again what comes back from it.
 */
import { redo, undo } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import type { EditorState, SelectionRange, Transaction } from '@codemirror/state'
import { Annotation, MapMode } from '@codemirror/state'
import type { KeyBinding, ViewUpdate } from '@codemirror/view'
import { Direction, EditorView } from '@codemirror/view'

import { findComments, parseFrontmatter } from '../../../core/markdown/parse'
import type { CellPlace, Table } from '../../../core/markdown/table'
import { cellAt, changeCell, moveColumn, moveRow, placeOf, readTable, shownOffset, shownText, writtenText } from '../../../core/markdown/table'
import { useAppStore } from '../../../state/store'
import type { BlockPlace, DrawnBlock } from '../blocks/types'
import { textChanges } from '../textChanges'
import { runTableAction, tableAt, writeTable } from './actions'
import { cellEditor } from './cellEditor'
import type { TableActionId } from './labels'
import { beyondTable } from './leave'
import { cellAfter } from './sameCell'
import { TableTools } from './tools'

/** What a table itself wrote into the note, or selected in it: it shows that already. */
export const fromTable = Annotation.define<boolean>()

/** The table with the field in it, in each editor. */
const inUse = new WeakMap<EditorView, TableView>()
export const tableInUse = (view: EditorView): TableView | undefined => inUse.get(view)

interface Field extends CellPlace {
  editor: EditorView
}

type Caret = 'start' | 'end' | 'all'

/** So many cells are drawn one by one before the whole table is drawn at once. */
const ONE_BY_ONE = 6
/** From so many rows on the columns keep their widths while a cell is in use. */
const LONG = 200
const FROM_THE_RIGHT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/

const parse = (html: string): HTMLTableElement | null => {
  const page = document.createElement('div')
  page.innerHTML = html
  return page.querySelector('table')
}
const cellsOf = (table: HTMLTableElement): HTMLTableCellElement[][] => [...table.rows].map((row) => [...row.cells])
const rawAt = ({ rows }: Table, { row, column }: CellPlace): string => rows[row]?.cells[column]?.raw ?? ''
const isSame = (one: CellPlace, other: CellPlace): boolean => one.row === other.row && one.column === other.column
const trimmed = (text: string): string => text.replace(/^[ \t]+|[ \t]+$/g, '')
const blanksBefore = (text: string): number => /^[ \t]*/.exec(text)![0].length

export class TableView implements DrawnBlock {
  readonly dom = document.createElement('div')
  readonly scroller = document.createElement('div')
  label = ''
  table: Table
  /** Something of its own is on the way into the note. */
  isWriting = false
  /** The cursor of the note has to go where the field is, once the change is through. */
  isAhead = false
  /** Somebody else deleted the cell with the field in it. */
  isCut = false
  /** It had the focus, which has to go on below the table. */
  lostFocus = false
  private readonly view: EditorView
  private readonly tools: TableTools | null
  private cells: HTMLTableCellElement[][] = []
  /** What each cell was drawn with; null for the one with the field. */
  private html: (string | null)[][] = []
  private drawnSource = ''
  private field: Field | null = null
  /** The field as Ctrl+A left it. */
  private allTaken: EditorState | null = null
  /** Where in the note the cell with the field begins. Null when it was deleted. */
  private start: number | null = null
  /** Whoever changed the note put the cursor there, too: that is the cell to be in. */
  private isGiven = false

  constructor(private readonly place: BlockPlace) {
    const table = readTable(place.source)
    if (!table) throw new Error('No table')
    this.table = table
    this.view = place.view
    this.dom.className = 'cm-drawn-body markdown-preview cm-table'
    // Back and forward in the history of notes have the same keys.
    this.dom.dataset.altArrows = ''
    this.scroller.className = 'cm-table-scroll'
    this.dom.append(this.scroller)
    this.tools = place.mayWrite ? new TableTools(this) : null
    this.drawAll()
    if (place.mayWrite) {
      this.dom.addEventListener('mousedown', this.press)
      this.dom.addEventListener('click', this.tap)
      this.dom.addEventListener('contextmenu', this.menu)
    }
  }

  /* ---------------------------------------------------------------- *
   * Drawing
   * ---------------------------------------------------------------- */

  private drawAll(): void {
    const { rows, columns, source } = this.table
    const drawn = parse(this.place.render(source))
    const cells = drawn ? cellsOf(drawn) : []
    if (!drawn || cells.length !== rows.length || cells.some((row) => row.length !== columns)) throw new Error('Read in two ways')
    this.label = `Table, ${columns} ${columns === 1 ? 'column' : 'columns'}, ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`
    this.drawnSource = source
    this.html = cells.map((row, r) => row.map((cell, c) => this.dress(cell, r, c)))
    this.cells = cells
    const place = this.field?.editor.dom.closest('td, th')
    if (this.field && place) {
      const cell = cells[this.field.row]![this.field.column]!
      this.html[this.field.row]![this.field.column] = null
      this.cells[this.field.row]![this.field.column] = place as HTMLTableCellElement
      drawAround(place, cell, this.scroller)
      place.classList.add('is-in-use')
      this.holdWidths()
    } else this.scroller.replaceChildren(drawn)
    this.tools?.refresh()
  }

  /** To work out the columns of a long table again takes longer than the letter that was typed. */
  private holdWidths(): void {
    const table = this.scroller.querySelector('table')
    if (!table || this.table.rows.length < LONG || table.style.tableLayout === 'fixed') return
    const widths = this.cells[0]!.map((cell) => cell.getBoundingClientRect().width)
    const group = document.createElement('colgroup')
    group.append(...widths.map((width) => Object.assign(document.createElement('col'), { width: String(Math.round(width)) })))
    table.prepend(group)
    table.style.width = `${Math.round(widths.reduce((sum, width) => sum + width, 0))}px`
    table.style.tableLayout = 'fixed'
  }

  private freeWidths(): void {
    const table = this.scroller.querySelector('table')
    table?.querySelector('colgroup')?.remove()
    table?.removeAttribute('style')
  }

  /** Room for the field around what a cell shows. Returns the HTML it had, to know later whether it changed. */
  private dress(cell: HTMLTableCellElement, row: number, column: number): string {
    const html = cell.outerHTML
    const box = document.createElement('div')
    box.className = 'cm-table-cell'
    box.append(...cell.childNodes)
    const raw = rawAt(this.table, { row, column })
    // Readers do not see a comment. Who writes would think it is gone.
    for (const [from, to] of raw.includes('%%') ? findComments(raw) : []) {
      const comment = document.createElement('span')
      comment.className = 'cm-table-comment'
      comment.textContent = raw.slice(from, to)
      box.append(' ', comment)
    }
    cell.append(box)
    return html
  }

  /** One cell, without the rest of the table. */
  private drawCell({ row, column }: CellPlace): void {
    const isHead = row === 0
    const raw = rawAt(this.table, { row, column })
    const dashes = '--'.replace(/^-/, /left|center/.test(this.table.ways[column]!) ? ':' : '-').replace(/-$/, /right|center/.test(this.table.ways[column]!) ? ':' : '-')
    const small = parse(this.place.render(isHead ? `| ${raw} |\n| ${dashes} |` : `| |\n| ${dashes} |\n| ${raw} |`))
    const cell = small?.rows[isHead ? 0 : 1]?.cells[0]
    if (cell) this.replace(row, column, cell)
  }

  private replace(row: number, column: number, cell: HTMLTableCellElement): void {
    this.html[row]![column] = this.dress(cell, row, column)
    this.cells[row]![column]!.replaceWith(cell)
    this.cells[row]![column] = cell
  }

  /** The lines are others now, or the notes that are linked to in them. True: it shows them. */
  update(place: BlockPlace): boolean {
    const before = this.table
    const table = readTable(place.source)
    if (!table) return false
    this.table = table
    const isMoved = !this.isWriting && this.field !== null && this.follow(before)
    const isOtherShape = table.columns !== before.columns || table.rows.length !== before.rows.length || table.ways.join() !== before.ways.join()
    if (isOtherShape || isMoved) this.drawAll()
    else this.patch()
    if (!this.isWriting) this.syncField()
    return true
  }

  /** The field goes with its cell when rows or columns came before it. True when it is in another one now, or gone. */
  private follow(before: Table): boolean {
    const field = this.field!
    const range = this.place.range()
    const isThere = this.start !== null && range !== null && this.start >= range.from && this.start <= range.to
    const there = isThere ? cellAt(this.table, this.start! - range!.from, field.column) : null
    const next = this.isGiven && there ? there : cellAfter(before, this.table, field, there)
    if (!next) {
      this.lostFocus = this.hasFocus
      this.isCut = true
      this.field = null
      field.editor.destroy()
      return true
    }
    if (isSame(field, next)) return false
    Object.assign(field, next)
    return true
  }

  private patch(): void {
    const { source, rows } = this.table
    const old = this.drawnSource === source ? null : readTable(this.drawnSource)
    const changed = old
      ? rows.flatMap((line, row) =>
          line.cells.length === old.rows[row]!.cells.length && line.cells.every(({ raw }, column) => raw === old.rows[row]!.cells[column]!.raw)
            ? []
            : Array.from({ length: this.table.columns }, (_none, column) => ({ row, column })).filter((at) => rawAt(this.table, at) !== rawAt(old, at)),
        )
      : null
    this.drawnSource = source
    // Which way it is read depends on the first letters of all of it.
    if (changed && changed.length <= ONE_BY_ONE && !FROM_THE_RIGHT.test(source)) {
      for (const at of changed) if (this.html[at.row]![at.column] !== null) this.drawCell(at)
      return
    }
    const fresh = parse(this.place.render(source))
    if (!fresh) return
    const element = this.cells[0]![0]!.closest('table')!
    if (fresh.dir) element.dir = fresh.dir
    else element.removeAttribute('dir')
    cellsOf(fresh).forEach((row, r) =>
      row.forEach((cell, c) => {
        const known = this.html[r]?.[c]
        if (known !== null && known !== undefined && known !== cell.outerHTML) this.replace(r, c, cell)
      }),
    )
  }

  get isFromRight(): boolean {
    return getComputedStyle(this.cells[0]![0]!.closest('table')!).direction === 'rtl'
  }

  cellOf(target: EventTarget | null): CellPlace | null {
    const cell = target instanceof Element ? target.closest<HTMLTableCellElement>('td, th') : null
    const row = cell ? this.cells.findIndex((cells) => cells.includes(cell)) : -1
    return cell && row !== -1 ? { row, column: this.cells[row]!.indexOf(cell) } : null
  }

  /** The cell for an offset in the text of the table. */
  elementFor = (offset: number): HTMLTableCellElement | undefined => this.elementAt(cellAt(this.table, offset, this.field?.column))

  get outer(): EditorView {
    return this.view
  }

  elementAt = ({ row, column }: CellPlace): HTMLTableCellElement | undefined => this.cells[row]?.[column]

  /* ---------------------------------------------------------------- *
   * The field
   * ---------------------------------------------------------------- */

  get at(): CellPlace | null {
    return this.field && { row: this.field.row, column: this.field.column }
  }

  get hasFocus(): boolean {
    return this.dom.contains(this.view.root.activeElement)
  }

  /** Into a cell, from wherever the focus is. */
  go(at: CellPlace, caret: Caret): void {
    const raw = rawAt(this.table, at)
    const [anchor, head] = caret === 'start' ? [0, 0] : caret === 'end' ? [raw.length, raw.length] : [0, raw.length]
    this.open(at, anchor, head)
    this.focus()
    this.tellNote('select')
    this.reveal()
  }

  /** What is selected in the note lies in this table: show it in the field of its cell. False when it is in several. */
  take({ anchor, head }: SelectionRange): boolean {
    const range = this.place.range()
    if (!range) return false
    const place = (offset: number): CellPlace => cellAt(this.table, offset - range.from, this.field?.column)
    const [one, other] = [place(anchor), place(head)]
    if (!isSame(one, other)) return false
    const { from, to } = this.table.rows[one.row]!.cells[one.column] ?? { from: 0, to: 0 }
    const within = (offset: number): number => Math.max(0, Math.min(offset - range.from, to) - from)
    const own = this.inNote()
    // It says where the field is itself, which knows of blanks at the end that the note does not have.
    if (own?.anchor !== anchor || own.head !== head) this.open(one, within(anchor), within(head))
    if (!this.field!.editor.hasFocus) {
      this.focus()
      this.reveal()
    }
    return true
  }

  private focus(): void {
    this.lostFocus = false
    this.field?.editor.focus()
  }

  private open(at: CellPlace, anchorRaw: number, headRaw: number): void {
    const raw = rawAt(this.table, at)
    const [anchor, head] = [shownOffset(raw, anchorRaw), shownOffset(raw, headRaw)]
    if (this.field && isSame(this.field, at)) {
      this.syncField()
      const { editor } = this.field
      const shown = editor.state.doc.toString()
      const isAsWritten = trimmed(shown) === shownText(raw)
      const inField = (offset: number, offsetRaw: number): number => {
        const before = raw.slice(0, offsetRaw)
        const hidden = isAsWritten ? 0 : before.length - withoutEscape(before).length
        return Math.min(blanksBefore(shown) + offset - hidden, shown.length)
      }
      const next = { anchor: inField(anchor, anchorRaw), head: inField(head, headRaw) }
      const { main } = editor.state.selection
      if (main.anchor !== next.anchor || main.head !== next.head) this.quietly(() => editor.dispatch({ selection: next }))
      return
    }
    const other = inUse.get(this.view)
    if (other && other !== this) other.close()
    const old = this.field
    const editor = cellEditor({
      text: shownText(raw),
      anchor,
      head,
      label: at.row === 0 ? `Name of column ${at.column + 1}` : `Row ${at.row + 1}, ${shownText(rawAt(this.table, { row: 0, column: at.column })) || `column ${at.column + 1}`}`,
      outer: this.view,
      keys: this.keys,
      write: (transactions) => this.write(transactions),
      onMove: () => {
        if (!this.isQuiet) this.tellNote('select')
      },
      onFiles: (event) => {
        this.view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: event.clipboardData, bubbles: true, cancelable: true }))
      },
    })
    this.field = { ...at, editor }
    this.holdWidths()
    this.seat(this.field)
    inUse.set(this.view, this)
    this.keepStart()
    if (old) {
      // The new one takes the focus before the old one is gone: a phone would put its keyboard away.
      if (old.editor.hasFocus) editor.focus()
      this.unseat(old)
    }
    this.dom.classList.add('is-in-use')
    this.tools?.refresh()
  }

  private seat({ row, column, editor }: Field): void {
    const cell = this.cells[row]![column]!
    // The column stays as wide as it was, and grows with what is written.
    const width = cell.firstElementChild?.getBoundingClientRect().width ?? 0
    cell.replaceChildren(editor.dom)
    editor.dom.style.minWidth = width > 0 ? `${Math.floor(width)}px` : ''
    cell.classList.add('is-in-use')
    this.html[row]![column] = null
  }

  private unseat({ row, column, editor }: Field): void {
    if (this.cells[row]?.[column] && this.html[row]![column] === null) this.drawCell({ row, column })
    editor.destroy()
  }

  /** Where the cell was is another one now: what is typed next must not go into that. */
  leaveCut(): void {
    this.endCut()
    if (this.lostFocus) beyondTable(this.view, this.place, true, true)
    this.lostFocus = false
  }

  endCut(): void {
    this.isCut = false
    inUse.delete(this.view)
    this.dom.classList.remove('is-in-use')
  }

  close(): void {
    const { field } = this
    if (!field) return
    this.field = null
    if (inUse.get(this.view) === this) inUse.delete(this.view)
    this.unseat(field)
    this.freeWidths()
    this.dom.classList.remove('is-in-use')
    this.tools?.refresh()
  }

  /** With the change `transactions` make in the field, the cell in the note as it is at this moment. */
  private write(transactions: readonly Transaction[]): boolean {
    const field = this.field
    const last = transactions.at(-1)!
    if (this.isQuiet) return true
    const range = this.place.range()
    const table = range && this.place.mayWrite ? readTable(this.view.state.sliceDoc(range.from, range.to)) : null
    if (!field || !range || !table?.rows[field.row]) return false
    const shown = last.state.doc.toString()
    const raw = writtenText(trimmed(shown))
    let written = raw
    let change = changeCell(table, field.row, field.column, written)
    if (change && raw.includes('%%') && this.opensComment(range.from, table.rows[field.row]!.cells[field.column], change)) {
      written = withoutOpenComment(raw)
      change = changeCell(table, field.row, field.column, written)
    }
    if (!change) return true
    const source = table.source.slice(0, change.from) + change.insert + table.source.slice(change.to)
    const next = readTable(source)
    const { main } = last.newSelection
    const at = next && { row: field.row, column: field.column }
    const start = next && at ? range.from + placeOf(next, at.row, at.column) : range.from + change.from + change.insert.length
    const inNote = (offset: number): number => (next ? start + writtenOffset(shown, offset, written) : start)
    this.isWriting = true
    try {
      // Without a name of what was done: the suggestions of the note would open for `input.type`.
      this.view.dispatch({
        changes: { from: range.from + change.from, to: range.from + change.to, insert: change.insert },
        selection: { anchor: inNote(main.anchor), head: inNote(main.head) },
        annotations: fromTable.of(true),
      })
    } finally {
      this.isWriting = false
    }
    this.keepStart()
    return true
  }

  /** Whether this change makes a comment that reaches out of the cell, to a `%%` elsewhere in the note. The table would be gone, in the middle of a word. */
  private opensComment(from: number, cell: { start: number; end: number } | undefined, change: { from: number; to: number; insert: string }): boolean {
    const now = this.view.state.doc.toString()
    const { body, bodyOffset } = parseFrontmatter(now.slice(0, from + change.from) + change.insert + now.slice(from + change.to))
    const start = from + (cell?.start ?? change.from) - bodyOffset
    const end = from + (cell?.end ?? change.to) + change.insert.length - (change.to - change.from) - bodyOffset
    return findComments(body).some(([first, last]) => first < end && last > start && (first < start || last > end))
  }

  private isQuiet = false
  private quietly(change: () => void): void {
    this.isQuiet = true
    try {
      change()
    } finally {
      this.isQuiet = false
    }
  }

  /** What the note holds for this cell, in the field. A blank somebody just typed at an end stays: it is not in the note yet. */
  private syncField(): void {
    if (!this.field) return
    const { editor } = this.field
    const shown = editor.state.doc.toString()
    const wanted = shownText(rawAt(this.table, this.field))
    if (withoutEscape(trimmed(shown)) === withoutEscape(wanted)) return
    const ends = trimmed(shown) === '' ? ['', ''] : [/^[ \t]*/.exec(shown)![0], /[ \t]*$/.exec(shown)![0]]
    this.quietly(() => editor.dispatch({ changes: textChanges(shown, ends[0]! + wanted + ends[1]!) }))
  }

  /** The cursor of the note goes where the one of the field is: commands and other editors go by it. */
  tellNote(userEvent?: string): void {
    this.isAhead = false
    const selection = this.inNote()
    if (!selection) return
    this.view.dispatch({ selection, annotations: fromTable.of(true), ...(userEvent && { userEvent }) })
    this.keepStart()
  }

  /** What is selected in the field, as places in the note. */
  private inNote(): { anchor: number; head: number } | null {
    const range = this.place.range()
    const { field } = this
    if (!field || !range) return null
    const start = range.from + placeOf(this.table, field.row, field.column)
    const { doc, selection } = field.editor.state
    const raw = rawAt(this.table, field)
    const place = (offset: number): number => start + writtenOffset(doc.toString(), offset, raw)
    return { anchor: place(selection.main.anchor), head: place(selection.main.head) }
  }

  private keepStart(): void {
    const range = this.place.range()
    const cell = this.field && this.table.rows[this.field.row]?.cells[this.field.column]
    this.start = range && this.field ? range.from + (cell?.start ?? placeOf(this.table, this.field.row, this.field.column)) : null
  }

  /** Something else changed the note: where is the cell now? Asked before `update`. */
  moveStart(update: ViewUpdate): void {
    for (const tr of update.transactions) {
      if (tr.selection) {
        this.start = tr.newSelection.main.head
        this.isGiven = true
        this.isAhead = false
      } else if (tr.docChanged) {
        this.start = this.start === null ? null : tr.changes.mapPos(this.start, 1, MapMode.TrackDel)
        this.isGiven = false
        this.isAhead = true
      }
    }
  }

  /** Show which cell a place in the note is in, for who is not in the table: a hit of the search. */
  mark(offset: number | null): void {
    this.dom.querySelector('.is-marked')?.classList.remove('is-marked')
    const range = this.place.range()
    if (offset !== null && range) this.elementFor(offset - range.from)?.classList.add('is-marked')
  }

  /** Bring the cell into view, and not the whole table. */
  reveal(): void {
    if (this.field) this.elementAt(this.field)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }

  /* ---------------------------------------------------------------- *
   * Keys, pointer, menu
   * ---------------------------------------------------------------- */

  /** So many cells on, line by line. Before the first and behind the last is the text around the table. */
  private step(by: 1 | -1, caret: Caret, addsRow = false): boolean {
    const { row, column } = this.field!
    const { columns, rows } = this.table
    const next = row * columns + column + by
    if (next >= 0 && next < rows.length * columns) this.go({ row: Math.floor(next / columns), column: next % columns }, caret)
    else if (addsRow && next > 0) {
      this.run('row-below')
      if (this.table.rows.length > rows.length) this.go({ row: rows.length, column: 0 }, 'end')
    } else beyondTable(this.view, this.place, by === 1)
    return true
  }

  private goRow(by: 1 | -1): boolean {
    const { row, column } = this.field!
    if (this.table.rows[row + by]) this.go({ row: row + by, column }, 'end')
    else beyondTable(this.view, this.place, by === 1)
    return true
  }

  private readonly goSideways = (isRight: boolean) => (inner: EditorView): boolean => {
    const { main } = inner.state.selection
    if (!main.empty) return false
    const isForward = isRight === (inner.textDirectionAt(main.head) === Direction.LTR)
    if (main.head !== (isForward ? inner.state.doc.length : 0)) return false
    const by = isRight !== this.isFromRight ? 1 : -1
    return this.step(by, by === 1 ? 'start' : 'end')
  }

  private readonly goUpOrDown = (isDown: boolean) => (inner: EditorView): boolean => {
    const { main } = inner.state.selection
    if (!main.empty) return false
    const next = inner.moveVertically(main, isDown)
    const [here, there] = [inner.coordsAtPos(main.head), inner.coordsAtPos(next.head)]
    if (next.head !== main.head && here && there && Math.abs(here.top - there.top) > 2) return false
    return this.goRow(isDown ? 1 : -1)
  }

  private readonly act = (id: TableActionId) => (): boolean => {
    this.run(id)
    // Barred or not, the key does nothing else here.
    return true
  }

  private readonly keys: readonly KeyBinding[] = [
    { key: 'Tab', run: () => this.step(1, 'end', true), shift: () => this.step(-1, 'end') },
    {
      key: 'Enter',
      run: () => this.goRow(1),
      shift: (inner) => {
        inner.dispatch(inner.state.replaceSelection('\n'), { userEvent: 'input' })
        return true
      },
    },
    {
      key: 'Escape',
      run: () => {
        beyondTable(this.view, this.place, true)
        return true
      },
    },
    { key: 'ArrowLeft', run: this.goSideways(false) },
    { key: 'ArrowRight', run: this.goSideways(true) },
    { key: 'ArrowUp', run: this.goUpOrDown(false) },
    { key: 'ArrowDown', run: this.goUpOrDown(true) },
    { key: 'Alt-ArrowUp', run: this.act('move-up') },
    { key: 'Alt-ArrowDown', run: this.act('move-down') },
    { key: 'Alt-ArrowLeft', run: this.act('move-left') },
    { key: 'Alt-ArrowRight', run: this.act('move-right') },
    { key: 'Mod-z', run: () => undo(this.view) || true },
    { key: 'Mod-Shift-z', run: () => redo(this.view) || true },
    { key: 'Mod-y', run: () => redo(this.view) || true },
    { key: 'Mod-f', run: () => openSearchPanel(this.view) },
    { key: 'Mod-a', run: (inner) => this.selectAll(inner) },
    { key: 'Shift-F10', run: () => this.openMenu() },
    { key: 'ContextMenu', run: () => this.openMenu() },
  ]

  /** The cell first, and the note when the key comes again with nothing in between: what a hit of the search or Tab marked is still the cell. */
  private selectAll(inner: EditorView): boolean {
    if (inner.state !== this.allTaken) {
      inner.dispatch({ selection: { anchor: 0, head: inner.state.doc.length }, userEvent: 'select' })
      this.allTaken = inner.state
      return true
    }
    this.view.focus()
    this.view.dispatch({ selection: { anchor: 0, head: this.view.state.doc.length }, userEvent: 'select' })
    return true
  }

  /** What it does it does to the table as it is now, in the cell `at` or the one in use. */
  run(id: TableActionId, at: CellPlace | null = this.at): void {
    const range = this.place.range()
    if (!at || !range) return
    const offset = range.from + placeOf(this.table, at.row, at.column)
    if (!this.hasFocus) this.view.focus()
    const isDone = runTableAction(this.view, id, { find: (state) => tableAt(state, offset, at.column), isFromRight: this.isFromRight })
    if (isDone) this.tools?.say(id)
  }

  /** The cell a menu was opened on, or a grip was pressed at, when somebody changed the table since. Null, and a word of it, when that cannot be told. */
  sameAs(before: Table, at: CellPlace): CellPlace | null {
    const now = this.place.range() && cellAfter(before, this.table, at, null, true)
    if (!now) useAppStore.getState().pushToast('The table was changed elsewhere in the meantime, so nothing was done. Try again.', 'info')
    return now
  }

  /** A row or a column that was dragged. */
  moveTo(isRow: boolean, from: CellPlace, to: number): void {
    const range = this.place.range()
    const found = range && tableAt(this.view.state, range.from)
    if (!found) return
    if (!this.hasFocus) this.view.focus()
    const { table } = found
    const source = isRow ? moveRow(table, from.row, to) : moveColumn(table, from.column, to)
    writeTable(this.view, found, { source, at: isRow ? { row: to, column: from.column } : { row: from.row, column: to } })
  }

  readonly openMenu = (at: CellPlace | null = this.at, point?: { x: number; y: number }): boolean => {
    const cell = at && this.elementAt(at)
    const range = this.place.range()
    if (!cell || !range) return false
    const { left, bottom } = cell.getBoundingClientRect()
    const offset = range.from + placeOf(this.table, at.row, at.column)
    const found = tableAt(this.view.state, offset, at.column)
    const before = this.table
    const run = (id: TableActionId): void => {
      const now = this.sameAs(before, at)
      if (now) this.run(id, now)
    }
    void import('./menu')
      .then(({ openTableMenu }) => openTableMenu({ found, isFromRight: this.isFromRight, ...(point ?? { x: left, y: bottom }), run }))
      .catch(() => this.tools?.fail())
    return true
  }

  private readonly menu = (event: MouseEvent): void => {
    // A long press selects a word there; the bar has all of this.
    if (window.matchMedia('(hover: none)').matches) return
    const at = this.cellOf(event.target)
    if (!at || this.isForLink(event)) return
    event.preventDefault()
    this.openMenu(at, { x: event.clientX, y: event.clientY })
  }

  /** What is a link goes where it leads; it is changed from the cell around it, or with the keys. */
  private isForLink(event: Event): boolean {
    return event.target instanceof Element && event.target.closest('a, button, input, summary, audio, video, .internal-link, .tag') !== null
  }

  private readonly press = (event: MouseEvent): void => {
    const at = this.cellOf(event.target)
    if (event.button !== 0 || !at || this.isForLink(event) || this.isInField(event) || window.matchMedia('(hover: none)').matches) return
    event.preventDefault()
    this.openAt(at, event)
    // From here on the field follows the pointer itself, to select with it.
    this.field?.editor.contentDOM.dispatchEvent(new MouseEvent('mousedown', event))
  }

  private readonly tap = (event: MouseEvent): void => {
    const at = this.cellOf(event.target)
    if (event.defaultPrevented || !at || this.isForLink(event) || this.isInField(event)) return
    if (this.field && isSame(this.field, at) && this.hasFocus) return
    this.openAt(at, event)
  }

  private isInField(event: Event): boolean {
    return event.target instanceof Node && this.field?.editor.dom.contains(event.target) === true
  }

  private openAt(at: CellPlace, { clientX, clientY }: MouseEvent): void {
    // The pane this is in becomes the one in front.
    if (!this.hasFocus && !this.view.hasFocus) this.view.focus()
    this.go(at, 'end')
    const { editor } = this.field!
    const caret = editor.posAtCoords({ x: clientX, y: clientY })
    if (caret !== null) editor.dispatch({ selection: { anchor: caret } })
  }

  enter(from: 'above' | 'below'): boolean {
    this.go({ row: from === 'above' ? 0 : this.table.rows.length - 1, column: 0 }, from === 'above' ? 'start' : 'end')
    return true
  }

  destroy(): void {
    const { field, view } = this
    const hadFocus = this.hasFocus
    this.field = null
    if (inUse.get(view) === this) inUse.delete(view)
    this.tools?.destroy()
    field?.editor.destroy()
    // Its lines show, or it is no table any more: the next key goes on where the last one was.
    if (hadFocus) queueMicrotask(() => view.dom.isConnected && !view.dom.contains(view.root.activeElement) && view.focus())
  }
}

/** A `%%` without its pair as `%\%`, which reads the same and opens no comment. With its pair it is written as it is. */
function withoutOpenComment(raw: string): string {
  let next = ''
  let at = 0
  for (const [from, to] of [...findComments(raw), [raw.length, raw.length] as const]) {
    next += raw.slice(at, from).replace(/%(?=%)/g, '%\\') + raw.slice(from, to)
    at = to
  }
  return next
}
const withoutEscape = (shown: string): string => shown.replace(/%\\(?=%)/g, '%')

/**
 * Puts a table drawn anew around the cell with the field, which stays where it
 * is on the page: moved, it would lose the focus and the letter that is being
 * put together from several keys.
 */
function drawAround(kept: Element, fresh: Element, root: Element): void {
  for (let [old, now] = [kept, fresh]; old !== root && now.parentElement; [old, now] = [old.parentElement!, now.parentElement]) {
    for (const { name } of [...old.attributes]) old.removeAttribute(name)
    for (const { name, value } of [...now.attributes]) old.setAttribute(name, value)
    const siblings = [...now.parentElement.childNodes]
    const at = siblings.indexOf(now)
    for (const other of [...old.parentElement!.childNodes]) if (other !== old) other.remove()
    old.before(...siblings.slice(0, at))
    old.after(...siblings.slice(at + 1))
  }
}

/** The place in `raw`, what a cell has in the note, for one in the field. Blanks at the ends are not in the note, and the sign in `%\%` may be only there. */
function writtenOffset(shown: string, offset: number, raw: string): number {
  const text = trimmed(shown)
  const within = Math.max(0, Math.min(offset - blanksBefore(shown), text.length))
  let at = 0
  for (const letter of writtenText(text.slice(0, within)).split('')) {
    if (letter === '%' && at > 0 && raw.startsWith('%\\%', at - 1)) at += 1
    at += 1
  }
  return Math.min(at, raw.length)
}
