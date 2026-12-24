/**
 * SpaceLink — a view of a base as a table.
 *
 * It is one `grid` with one tab stop: the table keeps the focus and says which
 * cell is meant (`aria-activedescendant`), so a cell that scrolls out of sight
 * and is not drawn any more never takes the focus with it. What is meant is
 * remembered by the file and not by the place, or the next sort would move it.
 */
import type { CSSProperties, JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { SUMMARIES } from '../../core/bases/summaries'
import type { BaseGroup, BaseRow, PropertyId, Value } from '../../core/bases/types'
import { textOf } from '../../core/bases/values'
import { useAppStore } from '../../state/store'
import { ContextMenu } from '../ContextMenu'
import { Icon } from '../Icon'
import { copyText } from '../copyText'
import { useContextMenu } from '../useContextMenu'
import { CellField, CellValue, fieldKind, fieldText, keepUnsaved, rawOf, rowName, typedValue, unsavedIn } from './Cell'
import type { After, FieldKind } from './Cell'
import { asCells } from './copy'
import { commonKind, nameOf } from './labels'
import type { PropertyKind } from './labels'
import { groupId } from './layoutProps'
import type { LayoutProps } from './layoutProps'
import type { CellRef } from './useBase'
import { showWebIn } from './webPictures'

export interface TableLayoutProps extends LayoutProps {
  onUndo(): void
  /** Empty these cells, as one change. */
  onClear(cells: readonly CellRef[]): void
}

const ROW = 34
/** A finger needs more. */
const ROW_NARROW = 44
/** Up to here every row is drawn, which the search of the browser likes. */
const DRAW_ALL = 200
const OVERSCAN = 10
export const LEAST_WIDTH = 60
export const MOST_WIDTH = 800
const WIDTH_STEP = 10

export const clampWidth = (width: number): number => Math.round(Math.min(Math.max(width, LEAST_WIDTH), MOST_WIDTH))
const defaultWidth = (property: PropertyId, first: boolean): number => (first || property === 'file.name' ? 260 : 170)

/** One line of the body. */
type Line =
  | { kind: 'group'; key: string; group: BaseGroup; id: string }
  | { kind: 'row'; key: string; row: BaseRow }
  | { kind: 'sums'; key: string; group: BaseGroup }

interface At {
  /** `head`, `foot`, or the key of a line. */
  key: string
  column: number
}

interface Editing extends At {
  row: BaseRow
  property: PropertyId
  field: FieldKind
  raw: unknown
  initial: string
  typed?: string
}

const cellId = (id: string, key: string, column: number): string => `${id}-${key}-${column}`
const isName = (property: PropertyId): boolean => property === 'file.name' || property === 'file.basename'

/* ------------------------------------------------------------------ *
 * One row
 * ------------------------------------------------------------------ */

interface RowProps {
  id: string
  line: { key: string; row: BaseRow }
  index: number
  top: number
  order: readonly PropertyId[]
  kinds: readonly (PropertyKind | null)[]
  /** The cell that is meant, or -1. */
  active: number
  /** The columns that are selected in this row; `from` above `to` when none is. */
  from: number
  to: number
  editing: Editing | null
  /** Another number when what could not be saved is another. */
  version: number
  label: LayoutProps['label']
  locked: LayoutProps['locked']
  onDone(text: string | null, after: After): void
  onTick(row: BaseRow, property: PropertyId, value: boolean): void
  onOpen(row: BaseRow, newTab: boolean): void
}

const Row = memo(function Row(props: RowProps): JSX.Element {
  const { id, line, index, top, order, kinds, active, from, to, editing, label, locked, onDone, onTick, onOpen } = props
  const { row, key } = line
  return (
    <div className="base-tr" role="row" aria-rowindex={index + 2} data-line={key} style={{ top }}>
      {order.map((property, column) => {
        const why = locked(row, property)
        const waiting = unsavedIn(row, property)
        const kind = kinds[column] ?? null
        const classes = ['base-td']
        if (column === active) classes.push('is-active')
        if (column >= from && column <= to) classes.push('is-selected')
        if (kind === 'number') classes.push('is-number')
        if (waiting?.failed) classes.push('is-unsaved')
        return (
          <div
            key={property}
            id={cellId(id, key, column)}
            className={classes.join(' ')}
            role={column === 0 ? 'rowheader' : 'gridcell'}
            aria-colindex={column + 1}
            aria-selected={column >= from && column <= to}
            aria-readonly={why !== undefined}
            data-column={column}
            title={waiting?.failed ? 'This has not been saved.' : why}
          >
            {editing?.property === property ? (
              <CellField
                label={`${label(property)} of ${rowName(row)}`}
                kind={editing.field}
                initial={editing.initial}
                {...(editing.typed === undefined ? {} : { typed: editing.typed })}
                onDone={onDone}
              />
            ) : waiting ? (
              <span>{waiting.text}</span>
            ) : (
              <CellValue row={row} property={property} kind={kind} label={label(property)} locked={why} onTick={onTick} onOpen={onOpen} />
            )}
          </div>
        )
      })}
    </div>
  )
})

/* ------------------------------------------------------------------ *
 * The table
 * ------------------------------------------------------------------ */

export function TableLayout(props: TableLayoutProps): JSX.Element {
  const { model, view, viewIndex, result, narrow, collapsed, toggleGroup, open, edit, locked, change, label, onUndo, onClear } = props
  const { order } = view
  const id = useId()
  const grid = useRef<HTMLDivElement | null>(null)
  const height = narrow ? ROW_NARROW : ROW
  const { menu, open: openMenu, close: closeMenu } = useContextMenu()

  const grouped = view.groupBy !== undefined
  const sums = Object.keys(view.summaries).some((property) => order.includes(property))

  const lines = useMemo(() => {
    const all: Line[] = []
    for (const group of result.groups) {
      const of = groupId(group)
      if (grouped) all.push({ kind: 'group', key: `g:${of}`, group, id: of })
      if (grouped && collapsed.has(of)) continue
      // By the file alone, as it is in one group only: in another one it is the same row, with the field somebody types in.
      for (const row of group.rows) all.push({ kind: 'row', key: `r:${row.path}`, row })
      if (grouped && sums) all.push({ kind: 'sums', key: `s:${of}`, group })
    }
    return all
  }, [result, grouped, collapsed, sums])
  const places = useMemo(() => new Map(lines.map((line, index) => [line.key, index])), [lines])

  const kinds = useMemo(() => {
    const some = result.groups.flatMap((group) => group.rows.slice(0, 100)).slice(0, 500)
    return order.map((property) => commonKind(some.map((row) => row.values[property])))
  }, [result, order])

  /* -- widths -------------------------------------------------------- */

  const [sizing, setSizing] = useState<{ property: PropertyId; width: number } | null>(null)
  const sizingNow = useRef(sizing)
  const size = (next: typeof sizing): void => {
    sizingNow.current = next
    setSizing(next)
  }
  const widthOf = (property: PropertyId, column: number): number => {
    const width = sizing?.property === property ? sizing.width : clampWidth(view.columnSize[property] ?? defaultWidth(property, column === 0))
    // The first column stays in place, and must leave room for the others on a phone.
    return narrow && column === 0 ? Math.min(width, 170) : width
  }
  const widths = order.map(widthOf)
  const saveSize = (): void => {
    const now = sizingNow.current
    if (!now) return
    if (now.width === view.columnSize[now.property]) return size(null)
    // Still drawn at that width until the view with it is here, or the column would jump back for a moment.
    sizingNow.current = null
    change([{ kind: 'view', index: viewIndex, key: 'columnSize', value: { ...view.columnSize, [now.property]: now.width } }])
  }
  useLayoutEffect(() => {
    if (sizingNow.current === null) setSizing(null)
  }, [view.columnSize])
  const dragSize = (event: ReactPointerEvent<HTMLElement>, property: PropertyId, column: number): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget
    const from = { x: event.clientX, width: widths[column]! }
    handle.setPointerCapture?.(event.pointerId)
    const move = (now: PointerEvent): void => size({ property, width: clampWidth(from.width + now.clientX - from.x) })
    const stop = (end: PointerEvent): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', stop)
      handle.removeEventListener('pointercancel', stop)
      if (end.type === 'pointerup') latest.current.saveSize()
      else size(null)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', stop)
    handle.addEventListener('pointercancel', stop)
  }

  /* -- what is in sight ---------------------------------------------- */

  const [sight, setSight] = useState({ first: 0, count: 60 })
  const look = useCallback((): void => {
    const box = grid.current
    if (!box) return
    // In steps, so that most of the scrolling draws nothing.
    const first = Math.max(0, Math.floor(box.scrollTop / height / OVERSCAN) * OVERSCAN - OVERSCAN)
    const count = Math.ceil((box.clientHeight || 600) / height / OVERSCAN) * OVERSCAN + 3 * OVERSCAN
    setSight((now) => (now.first === first && now.count === count ? now : { first, count }))
  }, [height])
  useLayoutEffect(() => {
    look()
    if (!grid.current || typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(look)
    observer.observe(grid.current)
    return () => observer.disconnect()
  }, [look, lines.length])

  /* -- which cell is meant ------------------------------------------- */

  const [at, setAt] = useState<At | null>(null)
  const [anchor, setAnchor] = useState<At | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [version, setVersion] = useState(0)
  /** Where it was last: a row that went leaves the one that took its place. */
  const lastPlace = useRef(0)

  const last = lines.length
  /** -1 is the head, `lines.length` the foot. */
  const placeOf = (cell: At | null): number => {
    if (!cell) return lines.length > 0 ? 0 : -1
    if (cell.key === 'head') return -1
    if (cell.key === 'foot') return last
    return places.get(cell.key) ?? Math.min(lastPlace.current, last - 1)
  }
  const keyAt = (place: number): string => (place < 0 ? 'head' : place >= last ? 'foot' : lines[place]!.key)
  const place = placeOf(at)
  const column = Math.min(at?.column ?? 0, Math.max(0, order.length - 1))
  lastPlace.current = Math.max(0, place)
  const activeKey = keyAt(place)

  const from = anchor ? placeOf(anchor) : place
  const selection = {
    top: Math.min(from, place),
    bottom: Math.max(from, place),
    left: Math.min(anchor?.column ?? column, column),
    right: Math.max(anchor?.column ?? column, column),
  }

  const reveal = (to: number, toColumn: number): void => {
    const box = grid.current
    if (!box) return
    if (to >= 0 && to < last) {
      const top = to * height
      const inside = box.clientHeight - 2 * height
      if (top < box.scrollTop) box.scrollTop = top
      else if (top + height > box.scrollTop + inside) box.scrollTop = top + height - inside
    }
    if (toColumn === 0) box.scrollLeft = 0
    else {
      const left = widths.slice(0, toColumn).reduce((sum, width) => sum + width, 0)
      const kept = widths[0] ?? 0
      if (left - kept < box.scrollLeft) box.scrollLeft = left - kept
      else if (left + widths[toColumn]! > box.scrollLeft + box.clientWidth) box.scrollLeft = left + widths[toColumn]! - box.clientWidth
    }
  }
  const go = (to: number, toColumn: number, extend = false, still = false): void => {
    const nextPlace = Math.min(Math.max(to, -1), last)
    const nextColumn = Math.min(Math.max(toColumn, 0), order.length - 1)
    setAnchor(extend ? (anchor ?? { key: activeKey, column }) : null)
    setAt({ key: keyAt(nextPlace), column: nextColumn })
    if (!still) reveal(nextPlace, nextColumn)
  }

  /* -- changing ------------------------------------------------------ */

  const say = (text: string): void => useAppStore.getState().pushToast(text, 'info')

  const save = async (row: BaseRow, property: PropertyId, text: string, value: Parameters<typeof edit>[2]): Promise<void> => {
    // Shown, and kept, until the note has it.
    keepUnsaved(row, property, text)
    setVersion((now) => now + 1)
    let done = false
    try {
      done = await edit(row, property, value)
    } finally {
      keepUnsaved(row, property, done ? null : text, true)
      setVersion((now) => now + 1)
    }
  }

  const start = (to: number, toColumn: number, typed?: string): void => {
    const line = lines[to]
    const property = order[toColumn]
    if (line?.kind !== 'row' || property === undefined) return
    const { row, key } = line
    const why = locked(row, property)
    // What was typed there and could not be saved can still be read, copied or given up.
    if (why !== undefined && !unsavedIn(row, property)?.failed) return say(why)
    const raw = property === 'file.folder' ? row.facts.folder : isName(property) ? (property === 'file.name' ? rowName(row) : row.facts.basename) : rawOf(row, property)
    const field = property.startsWith('note.') ? fieldKind(raw, kinds[toColumn] ?? null) : 'text'
    if (field === 'checkbox') return void save(row, property, raw === true ? 'No' : 'Yes', raw !== true)
    const waiting = unsavedIn(row, property)
    // A date is put together by its field; one letter cannot begin it.
    const begun = waiting?.failed ? waiting.text : field === 'day' || field === 'moment' ? undefined : typed
    setAnchor(null)
    setAt({ key, column: toColumn })
    setEditing({ key, column: toColumn, row, property, field, raw, initial: fieldText(raw, field), ...(begun === undefined ? {} : { typed: begun }) })
  }

  const finish = (text: string | null, after: After): void => {
    if (!editing) return
    const { row, property, field, raw } = editing
    setEditing(null)
    if (after !== 'left') {
      grid.current?.focus({ preventScroll: true })
      const here = placeOf(editing)
      if (after === 'down') go(Math.min(here + 1, last - 1), editing.column)
      else if (after === 'next') editing.column + 1 < order.length ? go(here, editing.column + 1) : go(Math.min(here + 1, last - 1), 0)
      else if (after === 'previous') editing.column > 0 ? go(here, editing.column - 1) : go(Math.max(here - 1, 0), order.length - 1)
    }
    if (text === null) {
      // Given up with Escape: what could not be saved before goes too.
      if (after === 'stay') keepUnsaved(row, property, null)
      setVersion((now) => now + 1)
      return
    }
    const value = property.startsWith('note.') ? typedValue(text, raw, field, nameOf(property)) : text
    // Emptied where there is nothing: no name without a value is added to the note.
    if (value === null && raw === undefined) return
    void save(row, property, text, value)
  }

  const sortBy = (property: PropertyId): void => {
    const [first] = view.sort
    const now = first?.property === property ? first.direction : undefined
    const next = now === undefined ? 'ASC' : now === 'ASC' ? 'DESC' : undefined
    change([{ kind: 'view', index: viewIndex, key: 'sort', value: next ? [{ property, direction: next }] : undefined }])
  }

  const askSummary = (toColumn: number, near: Element | null): void => {
    const property = order[toColumn]!
    const box = near?.getBoundingClientRect()
    const kind = kinds[toColumn] ?? null
    const fits = SUMMARIES.filter(({ kinds: works }) => works.some((one) => one === 'any' || one === kind || kind === null)).map(({ name }) => name)
    const choose = (name: string | undefined): void => {
      const { [property]: _, ...others } = view.summaries
      const next = name === undefined ? others : { ...view.summaries, [property]: name }
      change([{ kind: 'view', index: viewIndex, key: 'summaries', value: Object.keys(next).length === 0 ? undefined : next }])
      grid.current?.focus({ preventScroll: true })
    }
    const now = view.summaries[property]
    openMenu({ clientX: box?.left ?? 0, clientY: box?.top ?? 0 }, [
      { id: 'none', label: 'No summary', disabled: now === undefined, onSelect: () => choose(undefined) },
      ...[...fits, ...Object.keys(model.summaries).filter((name) => !fits.includes(name))].map((name) => ({
        id: name,
        label: name,
        ...(name === now ? { icon: 'check' as const } : {}),
        onSelect: () => choose(name),
      })),
    ])
  }

  const activate = (to: number, toColumn: number): void => {
    if (to < 0) return sortBy(order[toColumn]!)
    if (to >= last) return askSummary(toColumn, document.getElementById(cellId(id, 'foot', toColumn)))
    const line = lines[to]!
    if (line.kind === 'group') toggleGroup(line.id)
    else if (line.kind === 'row' && order[toColumn] === 'file.name') open(line.row.path)
    else if (!showWebIn(document.getElementById(cellId(id, line.key, toColumn)))) start(to, toColumn)
  }

  const selectedRows = (): BaseRow[] =>
    lines.slice(Math.max(0, selection.top), selection.bottom + 1).flatMap((line) => (line.kind === 'row' ? [line.row] : []))

  const copy = async (): Promise<void> => {
    const text = asCells(selectedRows(), order.slice(selection.left, selection.right + 1))
    if (!(await copyText(text))) useAppStore.getState().pushToast('Could not reach the clipboard', 'error')
  }

  const clear = (): void => {
    const cells = selectedRows().flatMap((row) => order.slice(selection.left, selection.right + 1).map((property) => ({ row, property })))
    const open = cells.filter(({ row, property }) => property.startsWith('note.') && locked(row, property) === undefined)
    const [only] = cells
    if (open.length > 0) {
      for (const { row, property } of open) keepUnsaved(row, property, null)
      onClear(open)
    } else if (only) say(locked(only.row, only.property) ?? 'A file cannot be without this.')
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (order.length === 0 || editing || event.nativeEvent.isComposing) return
    const { key, shiftKey: shift, altKey: alt } = event
    const mod = event.ctrlKey || event.metaKey
    const page = Math.max(1, Math.floor((grid.current?.clientHeight || 600) / height) - 3)
    const property = order[column]!

    if (alt && place < 0 && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      size({ property, width: clampWidth(widths[column]! + (key === 'ArrowLeft' ? -WIDTH_STEP : WIDTH_STEP)) })
    } else if (alt) return
    else if (key === 'ArrowDown') go(place + 1, column, shift)
    else if (key === 'ArrowUp') go(place - 1, column, shift)
    else if (key === 'ArrowLeft') go(place, column - 1, shift)
    else if (key === 'ArrowRight') go(place, column + 1, shift)
    else if (key === 'Home') go(mod ? 0 : place, 0, shift)
    else if (key === 'End') go(mod ? last - 1 : place, order.length - 1, shift)
    else if (key === 'PageDown') go(Math.min(place + page, last - 1), column, shift)
    else if (key === 'PageUp') go(Math.max(place - page, 0), column, shift)
    else if (mod && key.toLowerCase() === 'c') void copy()
    else if (mod && !shift && key.toLowerCase() === 'z') onUndo()
    else if (mod) return
    else if (key === 'Enter') activate(place, column)
    else if (key === 'F2') start(place, column)
    else if (key === 'Delete' || key === 'Backspace') clear()
    else if (key === 'Escape' && anchor) setAnchor(null)
    else if (key === ' ') {
      const line = lines[place]
      if (line?.kind === 'group') toggleGroup(line.id)
      else if (line?.kind === 'row' && (kinds[column] === 'checkbox' || typeof line.row.values[property] === 'boolean')) start(place, column)
    } else if ([...key].length === 1 && lines[place]?.kind === 'row') start(place, column, key)
    else return
    event.preventDefault()
    // The app has keys of its own, and undo in an editor beside this is not meant.
    event.stopPropagation()
  }

  /** The cell under the pointer. */
  const cellOf = (target: EventTarget | null): { place: number; column: number } | null => {
    if (!(target instanceof Element)) return null
    const cell = target.closest<HTMLElement>('[data-column]')
    const line = target.closest<HTMLElement>('[data-line]')?.dataset.line
    if (!cell || line === undefined) return null
    return { place: placeOf({ key: line, column: 0 }), column: Number(cell.dataset.column) }
  }
  /** Whether the press now ending began on the cell that was meant already: the second click edits. */
  const again = useRef(false)
  const onMouseDown = (event: ReactMouseEvent): void => {
    const cell = cellOf(event.target)
    if (!cell || event.button !== 0) return
    // The table keeps the focus, whatever is in the cell.
    event.preventDefault()
    grid.current?.focus({ preventScroll: true })
    again.current = !event.shiftKey && anchor === null && at !== null && cell.place === place && cell.column === column
    // Not brought into full view: what is pressed would move away from under the pointer before it is let go.
    go(cell.place, cell.column, event.shiftKey, true)
  }
  const onClick = (event: ReactMouseEvent): void => {
    const cell = cellOf(event.target)
    if (!cell || editing || event.shiftKey) return
    const line = lines[cell.place]
    if (line?.kind === 'group' || cell.place < 0 || cell.place >= last) activate(cell.place, cell.column)
    // Reading a cell that cannot be changed needs no answer to every click.
    else if (line?.kind === 'row' && again.current && locked(line.row, order[cell.column]!) === undefined) start(cell.place, cell.column)
  }

  const latest = useRef({ finish, save, open, saveSize })
  latest.current = { finish, save, open, saveSize }
  const onDone = useCallback((text: string | null, after: After) => latest.current.finish(text, after), [])
  const onTick = useCallback(
    (row: BaseRow, property: PropertyId, value: boolean) => void latest.current.save(row, property, value ? 'Yes' : 'No', value),
    [],
  )
  const onOpen = useCallback((row: BaseRow, newTab: boolean) => latest.current.open(row.path, newTab ? { newTab } : undefined), [])

  /* -- drawing ------------------------------------------------------- */

  const drawn: number[] = []
  if (last <= DRAW_ALL) for (let i = 0; i < last; i += 1) drawn.push(i)
  else {
    for (let i = sight.first; i < Math.min(last, sight.first + sight.count); i += 1) drawn.push(i)
    // Never without the cell that is meant, nor the one that is typed in.
    for (const extra of [place, editing ? (places.get(editing.key) ?? -1) : -1]) {
      if (extra >= 0 && extra < last && !drawn.includes(extra)) drawn.push(extra)
    }
  }

  const summary = (values: Readonly<Record<PropertyId, Value>>, property: PropertyId): JSX.Element | null => {
    const name = view.summaries[property]
    if (name === undefined) return null
    const value = values[property] ?? null
    const wrong = value !== null && typeof value === 'object' && value.t === 'error' ? value.message : undefined
    return (
      <span title={wrong}>
        <span className="base-faint">{name}</span> {wrong === undefined ? textOf(value) : 'Error'}
      </span>
    )
  }

  const style = {
    '--base-cols': `${widths.map((width) => `${width}px`).join(' ')} minmax(0, 1fr)`,
    '--base-width': `${widths.reduce((sum, width) => sum + width, 0)}px`,
    '--base-row': `${height}px`,
  } as CSSProperties
  const [sorted] = view.sort

  return (
    <>
      <div
        ref={grid}
        className="base-table"
        role="grid"
        aria-label={view.name}
        aria-rowcount={last + 2}
        aria-colcount={order.length}
        aria-multiselectable="true"
        aria-activedescendant={order.length > 0 ? cellId(id, activeKey, lines[place]?.kind === 'group' ? 0 : column) : undefined}
        tabIndex={0}
        style={style}
        // `Alt` and an arrow is "Back" of the app everywhere but on the head of a column.
        {...(place < 0 ? { 'data-alt-arrows': '' } : {})}
        // And F2 renames the file everywhere but on a cell.
        {...(lines[place]?.kind === 'row' ? { 'data-f2': '' } : {})}
        onScroll={look}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => {
          if (event.key === 'Alt' || event.key.startsWith('Arrow')) saveSize()
        }}
        onBlur={saveSize}
        onMouseDown={onMouseDown}
        onClick={onClick}
        onDoubleClick={(event) => {
          const cell = cellOf(event.target)
          if (cell && !editing && lines[cell.place]?.kind === 'row') start(cell.place, cell.column)
        }}
      >
        <div className="base-tr base-head" role="row" aria-rowindex={1} data-line="head">
          {order.map((property, at) => {
            const direction = sorted?.property === property ? sorted.direction : undefined
            return (
              <div
                key={property}
                id={cellId(id, 'head', at)}
                className={`base-td${activeKey === 'head' && at === column ? ' is-active' : ''}`}
                role="columnheader"
                aria-colindex={at + 1}
                aria-sort={direction === undefined ? 'none' : direction === 'ASC' ? 'ascending' : 'descending'}
                data-column={at}
                title={label(property)}
              >
                <span>{label(property)}</span>
                {direction !== undefined && <span className="base-arrow" aria-hidden="true">{direction === 'ASC' ? '↑' : '↓'}</span>}
                <span className="base-edge" aria-hidden="true" onPointerDown={(event) => dragSize(event, property, at)} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} />
              </div>
            )
          })}
        </div>
        <div className="base-tbody" role="rowgroup" style={{ height: last * height }}>
          {drawn.map((index) => {
            const line = lines[index]!
            const top = index * height
            if (line.kind === 'row') {
              const selected = index >= selection.top && index <= selection.bottom && anchor !== null
              return (
                <Row
                  key={line.key}
                  id={id}
                  line={line}
                  index={index}
                  top={top}
                  order={order}
                  kinds={kinds}
                  active={index === place ? column : -1}
                  from={selected ? selection.left : 1}
                  to={selected ? selection.right : 0}
                  editing={editing?.key === line.key ? editing : null}
                  version={version}
                  label={label}
                  locked={locked}
                  onDone={onDone}
                  onTick={onTick}
                  onOpen={onOpen}
                />
              )
            }
            if (line.kind === 'group') {
              const folded = collapsed.has(line.id)
              return (
                <div key={line.key} className="base-tr base-group" role="row" aria-rowindex={index + 2} aria-expanded={!folded} data-line={line.key} style={{ top }}>
                  <div
                    id={cellId(id, line.key, 0)}
                    className={`base-td${index === place ? ' is-active' : ''}`}
                    role="gridcell"
                    aria-colindex={1}
                    aria-colspan={order.length}
                    data-column={0}
                  >
                    <Icon name={folded ? 'chevron-right' : 'chevron-down'} size={14} />
                    <span>{line.group.label}</span>
                    <span className="base-count">{line.group.rows.length.toLocaleString('en')}</span>
                  </div>
                </div>
              )
            }
            return (
              <div key={line.key} className="base-tr base-sums" role="row" aria-rowindex={index + 2} data-line={line.key} style={{ top }}>
                {order.map((property, at) => (
                  <div
                    key={property}
                    id={cellId(id, line.key, at)}
                    className={`base-td${index === place && at === column ? ' is-active' : ''}`}
                    role="gridcell"
                    aria-colindex={at + 1}
                    data-column={at}
                  >
                    {summary(line.group.summaries, property)}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
        <div className="base-tr base-foot" role="row" aria-rowindex={last + 2} data-line="foot">
          {order.map((property, at) => (
            <div
              key={property}
              id={cellId(id, 'foot', at)}
              className={`base-td${activeKey === 'foot' && at === column ? ' is-active' : ''}`}
              role="gridcell"
              aria-colindex={at + 1}
              aria-haspopup="menu"
              data-column={at}
              title={`Summary of ${label(property)}`}
            >
              {summary(result.summaries, property) ?? <span className="base-add-sum">Summary</span>}
            </div>
          ))}
        </div>
      </div>
      <ContextMenu menu={menu} onClose={closeMenu} label="Summary" />
    </>
  )
}
