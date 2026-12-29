/**
 * SpaceLink — the buttons around a table that is written in: with a mouse the
 * grips and signs at its edges, without one a bar above it. All of them do what
 * the menu and the command palette do too, so none is a stop for the Tab key.
 */
import { EditorView } from '@codemirror/view'

import type { CellPlace, Table } from '../../../core/markdown/table'
import { useAppStore } from '../../../state/store'
import { whyBarred } from './actions'
import { TABLE_ACTIONS, type TableActionId } from './labels'
import type { TableView } from './TableView'

const NAMES = new Map<TableActionId, string>(TABLE_ACTIONS)

/** In a box of 24. The box with a line is the row or column that is meant. */
const SIGNS = {
  'row-below': 'M4 4h16v7H4zM12 14v7M8.5 17.5h7',
  'column-right': 'M4 4h7v16H4zM14 12h7M17.5 8.5v7',
  'move-up': 'M12 20V5M6 11l6-6 6 6',
  'move-down': 'M12 4v15M6 13l6 6 6-6',
  'move-left': 'M20 12H5M11 6l-6 6 6 6',
  'move-right': 'M4 12h15M13 6l6 6-6 6',
  'sort-up': 'M7 4v16M3 16l4 4 4-4M14 6h3M14 12h5M14 18h7',
  'sort-down': 'M7 4v16M3 16l4 4 4-4M14 6h7M14 12h5M14 18h3',
  'delete-row': 'M4 8h16v7H4zM8 19l8 3M16 19l-8 3M8 2h8',
  'delete-column': 'M4 4h7v16H4zM15 9l6 6M21 9l-6 6',
} satisfies Partial<Record<TableActionId, string>>

const MORE = 'M5 12h.01M12 12h.01M19 12h.01'
const GRIP = 'M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01'
const PLUS = 'M12 5v14M5 12h14'

function button(name: string, sign: string, className: string): HTMLButtonElement {
  const made = document.createElement('button')
  made.type = 'button'
  made.tabIndex = -1
  made.className = className
  made.title = name
  made.setAttribute('aria-label', name)
  made.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${sign}"/></svg>`
  // The field keeps the focus, and a phone its keyboard.
  made.addEventListener('mousedown', (event) => event.preventDefault())
  return made
}

interface Drag {
  isRow: boolean
  from: CellPlace
  /** Between which rows or columns it would land: before this one. */
  to: number
  x: number
  y: number
  isMoving: boolean
  /** The table then. With other rows or columns it is another one by now. */
  table: Table
}

export class TableTools {
  private readonly bar = document.createElement('div')
  private readonly rowGrip = button('Row: menu, or drag to move', GRIP, 'cm-table-grip is-row')
  private readonly columnGrip = button('Column: menu, or drag to move', GRIP, 'cm-table-grip is-column')
  private readonly addRow = button('Add a row at the end', PLUS, 'cm-table-add is-row')
  private readonly addColumn = button('Add a column at the end', PLUS, 'cm-table-add is-column')
  private readonly line = document.createElement('div')
  /** The cell the pointer is over. */
  private over: CellPlace | null = null
  private drag: Drag | null = null

  constructor(private readonly table: TableView) {
    this.bar.className = 'cm-table-bar'
    this.bar.setAttribute('role', 'toolbar')
    this.bar.setAttribute('aria-label', 'Rows and columns')
    this.line.className = 'cm-table-drop'
    for (const [id, sign] of Object.entries(SIGNS) as [TableActionId, string][]) {
      const one = button(NAMES.get(id)!, sign, 'cm-table-tool')
      one.dataset.action = id
      one.addEventListener('click', () => {
        if (one.getAttribute('aria-disabled') !== 'true') table.run(id)
      })
      this.bar.append(one)
    }
    const more = button('More for this table', MORE, 'cm-table-tool')
    more.addEventListener('click', () => {
      const { left, top } = more.getBoundingClientRect()
      table.openMenu(undefined, { x: left, y: top })
    })
    this.bar.append(more)
    const edges = document.createElement('div')
    edges.className = 'cm-table-edges'
    edges.append(this.rowGrip, this.columnGrip, this.addRow, this.addColumn, this.line)
    table.dom.prepend(this.bar)
    table.dom.append(edges)
    table.dom.addEventListener('pointermove', this.hover)
    table.dom.addEventListener('pointerleave', this.leave)
    table.scroller.addEventListener('scroll', this.place)
    this.addRow.addEventListener('click', () => table.run('row-below', { row: table.table.rows.length - 1, column: table.at?.column ?? 0 }))
    this.addColumn.addEventListener('click', () => {
      const at = { row: table.at?.row ?? 0, column: table.table.columns - 1 }
      table.run(table.isFromRight ? 'column-left' : 'column-right', at)
    })
    for (const grip of [this.rowGrip, this.columnGrip]) {
      grip.addEventListener('pointerdown', this.press)
      grip.addEventListener('pointermove', this.pull)
      grip.addEventListener('pointerup', this.drop)
      grip.addEventListener('pointercancel', this.stop)
      grip.addEventListener('lostpointercapture', this.stop)
    }
  }

  /** The table is drawn anew, or another cell is in use. */
  refresh(): void {
    this.over = null
    const { at, table } = this.table
    this.table.dom.classList.remove('is-hovered')
    if (this.drag && (this.drag.table.rows.length !== table.rows.length || this.drag.table.columns !== table.columns)) this.stop()
    if (!at) return
    for (const one of this.bar.querySelectorAll<HTMLElement>('[data-action]')) {
      const why = whyBarred(one.dataset.action as TableActionId, { from: 0, to: 0, table, at }, this.table.isFromRight)
      // Not `disabled`, which would take the press through to the text below.
      if (why === false) one.removeAttribute('aria-disabled')
      else one.setAttribute('aria-disabled', 'true')
      one.title = why === false ? (one.getAttribute('aria-label') ?? '') : why
    }
  }

  /** For who does not see it happen. */
  say(id: TableActionId): void {
    this.view.dispatch({ effects: EditorView.announce.of(`${NAMES.get(id)}: done`) })
  }

  fail(): void {
    useAppStore.getState().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
  }

  private get view(): EditorView {
    return this.table.outer
  }

  private readonly hover = (event: PointerEvent): void => {
    if (event.pointerType !== 'mouse' || this.drag) return
    const at = this.table.cellOf(event.target)
    if (!at || (this.over?.row === at.row && this.over.column === at.column)) return
    this.over = at
    this.table.dom.classList.add('is-hovered')
    this.place()
  }

  private readonly leave = (): void => {
    if (this.drag) return
    this.over = null
    this.table.dom.classList.remove('is-hovered')
  }

  /** The grips go to the row and the column under the pointer. */
  private readonly place = (): void => {
    const cell = this.over && this.table.elementAt(this.over)
    if (!cell || !this.over) return
    const own = this.table.dom.getBoundingClientRect()
    const box = cell.getBoundingClientRect()
    const seen = this.table.scroller.getBoundingClientRect()
    this.rowGrip.style.top = `${box.top - own.top + box.height / 2}px`
    this.rowGrip.hidden = this.over.row === 0
    const middle = box.left + box.width / 2
    this.columnGrip.style.left = `${middle - own.left}px`
    this.columnGrip.style.top = `${seen.top - own.top}px`
    this.columnGrip.hidden = middle < seen.left || middle > seen.right
  }

  /* ---------------------------------------------------------------- *
   * Dragging
   * ---------------------------------------------------------------- */

  private readonly press = (event: PointerEvent): void => {
    if (event.button !== 0 || !this.over) return
    const grip = event.currentTarget as HTMLElement
    grip.setPointerCapture?.(event.pointerId)
    const isRow = grip === this.rowGrip
    this.drag = { isRow, from: this.over, to: isRow ? this.over.row : this.over.column, x: event.clientX, y: event.clientY, isMoving: false, table: this.table.table }
    this.view.dom.ownerDocument.addEventListener('keydown', this.cancel, true)
  }

  private readonly pull = (event: PointerEvent): void => {
    const { drag } = this
    if (!drag) return
    if (!drag.isMoving && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
    drag.isMoving = true
    this.table.dom.classList.add('is-dragging')
    const { rows, columns } = this.table.table
    const boxes = Array.from({ length: drag.isRow ? rows.length : columns }, (_none, i) =>
      this.table.elementAt(drag.isRow ? { row: i, column: 0 } : { row: 0, column: i })!.getBoundingClientRect(),
    )
    const isBehind = ({ left, top, width, height }: DOMRect): boolean => {
      if (drag.isRow) return event.clientY > top + height / 2
      return this.table.isFromRight ? event.clientX < left + width / 2 : event.clientX > left + width / 2
    }
    drag.to = Math.max(drag.isRow ? 1 : 0, boxes.filter(isBehind).length)
    this.showLine(drag, boxes)
  }

  private showLine({ isRow, to }: Drag, boxes: readonly DOMRect[]): void {
    const own = this.table.dom.getBoundingClientRect()
    const seen = this.table.scroller.getBoundingClientRect()
    const box = boxes[Math.min(to, boxes.length - 1)]!
    const isLast = to === boxes.length
    const { style } = this.line
    if (isRow) {
      Object.assign(style, { left: `${seen.left - own.left}px`, top: `${(isLast ? box.bottom : box.top) - own.top - 1}px`, width: `${seen.width}px`, height: '2px' })
      return
    }
    const x = isLast !== this.table.isFromRight ? box.right : box.left
    Object.assign(style, { left: `${Math.min(Math.max(x, seen.left), seen.right) - own.left - 1}px`, top: `${seen.top - own.top}px`, width: '2px', height: `${seen.height}px` })
  }

  private readonly drop = (event: PointerEvent): void => {
    const { drag } = this
    this.stop()
    if (!drag) return
    if (!drag.isMoving) {
      const now = this.table.sameAs(drag.table, drag.from)
      if (now) this.table.openMenu(now, { x: event.clientX, y: event.clientY })
      return
    }
    const now = this.table.sameAs(drag.table, drag.from)
    if (!now) return
    const from = drag.isRow ? now.row : now.column
    const to = drag.to > from ? drag.to - 1 : drag.to
    if (to !== from) this.table.moveTo(drag.isRow, now, to)
  }

  private readonly stop = (): void => {
    this.drag = null
    this.table.dom.classList.remove('is-dragging')
    this.view.dom.ownerDocument.removeEventListener('keydown', this.cancel, true)
  }

  private readonly cancel = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    this.stop()
  }

  destroy(): void {
    this.stop()
  }
}
