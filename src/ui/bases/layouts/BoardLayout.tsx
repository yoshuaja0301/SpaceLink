/**
 * SpaceLink — a view as a board: a column for each value of a property, and a
 * card is moved by changing that property.
 *
 * The change is that of `edit`, as in a cell of the table: one property, in the
 * note as it is by then, and undone in the same places. So a board over task
 * notes changes `status` and nothing else. A claim of an AI app counts only
 * while a task is being done (`core/tasks`), so moving the card away ends it.
 *
 * The mouse, a finger, the keys and the menu all end in `moveTo`.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { groupChange } from '../../../core/bases/edits'
import type { BaseRow } from '../../../core/bases/types'
import type { NotePath } from '../../../types'
import { ContextMenu } from '../../ContextMenu'
import { Icon } from '../../Icon'
import { Modal } from '../../Modal'
import { useContextMenu } from '../../useContextMenu'
import type { ContextMenuItem } from '../../useContextMenu'
import type { LayoutProps } from '../layoutProps'
import { addColumn, canMove, columnsOf, moveColumn, orderChange, orderOf, placesOf } from './boardModel'
import type { Column } from './boardModel'
import { openItems } from './CardsLayout'
import { BATCH, Card, CardPicture, ChooseProperty, More, isMenuKey, usePictures, useSpoken } from './parts'
import { pictureLook, propertiesIn, titleOf } from './shown'
import { useDrag } from './useDrag'
import { useMoves } from './useMoves'

/** More columns than this do not fit in a menu, and are asked for in a window. */
const IN_MENU = 12
/** For so long, in milliseconds, the focus follows a card that was moved, while the notes and the view catch up. */
const FOLLOW = 4_000

export function BoardLayout(props: LayoutProps): JSX.Element {
  const { model, view, viewIndex, result, label, change } = props
  const choices = useMemo(
    () => (view.groupBy ? [] : [...propertiesIn(model, result), 'file.folder']),
    [view.groupBy, model, result],
  )
  if (view.groupBy) return <Board {...props} property={view.groupBy.property} />
  return (
    <ChooseProperty
      question="Choose the property that makes the columns."
      icon="board"
      properties={choices}
      label={label}
      onChoose={(property) => change([{ kind: 'view', index: viewIndex, key: 'groupBy', value: { property, direction: 'ASC' } }])}
    />
  )
}

function Board(props: LayoutProps & { property: string }): JSX.Element {
  const { view, viewIndex, result, writable, narrow, open, edit, locked, create, noNew, change, label, property } = props
  const root = useRef<HTMLDivElement | null>(null)
  const ids = useId()
  const pictures = usePictures()
  const look = pictureLook(view.extra)
  const { menu, open: openMenu, close: closeMenu } = useContextMenu()
  const [spoken, say] = useSpoken()
  const movable = canMove(property)

  /* ---- where the cards are ------------------------------------------------ */

  // A card that is held must stay on the page: taken away, the finger on it would scroll instead.
  const [rowsToMove, setRowsToMove] = useState<{ id: string; onto: string } | null>(null)
  const holding = useDrag(root, (id, onto) => setRowsToMove({ id, onto }))
  const kept = useRef(result)
  if (!holding.current) kept.current = result
  const { groups } = kept.current

  const places = useMemo(() => placesOf(groups), [groups])
  const { moved, move } = useMoves(places)
  const columns = useMemo(() => columnsOf(groups, moved), [groups, moved])

  const [counts, setCounts] = useState<Readonly<Record<string, number>>>({})
  const drawnIn = (column: Column): BaseRow[] => column.rows.slice(0, counts[column.id] ?? BATCH)
  const more = (id: string): void => setCounts((now) => ({ ...now, [id]: (now[id] ?? BATCH) + BATCH }))

  /* ---- the focus ------------------------------------------------------------ */

  const [last, setLast] = useState<NotePath | null>(null)
  const drawn = columns.flatMap(drawnIn)
  const active = (drawn.find(({ path }) => path === last) ?? drawn[0])?.path
  const find = (path: NotePath): HTMLElement | undefined =>
    [...(root.current?.querySelectorAll<HTMLElement>('[data-card]') ?? [])].find((one) => one.dataset.card === path)
  const focusCard = (path: NotePath): boolean => {
    const title = find(path)?.querySelector<HTMLElement>('.base-card-title')
    title?.focus()
    return title != null
  }
  /** The card the focus goes to once it is drawn where it belongs. */
  const [next, setNext] = useState<{ path: NotePath; at: number; there?: boolean } | null>(null)
  useEffect(() => {
    if (!next || Date.now() - next.at > FOLLOW) return
    const at = document.activeElement
    // Whoever went on to something else meanwhile stays there. A card that is put in another place on the page loses the focus.
    if (at && at !== document.body && (next.there === true || !root.current?.contains(at))) return
    next.there = focusCard(next.path)
  }, [next, columns])

  const placeOf = (path: NotePath): { column: number; nth: number } | null => {
    for (const [column, { rows }] of columns.entries()) {
      const nth = rows.findIndex((row) => row.path === path)
      if (nth >= 0) return { column, nth }
    }
    return null
  }
  const go = (path: NotePath, key: string): boolean => {
    const at = placeOf(path)
    if (!at) return false
    const { rows, id } = columns[at.column]!
    let to: BaseRow | undefined
    if (key === 'ArrowDown') {
      to = rows[at.nth + 1]
      if (at.nth + 1 >= (counts[id] ?? BATCH) && to) more(id)
    } else if (key === 'ArrowUp') to = rows[at.nth - 1]
    else if (key === 'Home') to = rows[0]
    else if (key === 'End') to = drawnIn(columns[at.column]!).at(-1)
    else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const by = key === 'ArrowRight' ? 1 : -1
      for (let beside = at.column + by; !to && columns[beside]; beside += by) {
        const cards = drawnIn(columns[beside]!)
        to = cards[Math.min(at.nth, cards.length - 1)]
      }
    } else return false
    if (to) {
      setLast(to.path)
      if (!focusCard(to.path)) setNext({ path: to.path, at: Date.now() })
    }
    return true
  }

  /* ---- moving ---------------------------------------------------------------- */

  /** Why a card stays where it is; undefined when it can be moved. */
  const fixed = (row: BaseRow): string | undefined =>
    !movable ? undefined : (locked(row, property) ?? (writable ? undefined : 'This vault is read-only.'))
  const mayMove = (row: BaseRow): boolean => movable && fixed(row) === undefined

  const moveTo = async (path: NotePath, id: string, focus = false): Promise<void> => {
    const from = columns.find(({ rows }) => rows.some((row) => row.path === path))
    const to = columns.find((column) => column.id === id)
    const row = from?.rows.find((one) => one.path === path)
    if (!from || !to || !row || from === to || !mayMove(row)) return
    const wanted = groupChange(view, to.group)
    if (!wanted) return
    setLast(path)
    if (focus) setNext({ path, at: Date.now() })
    const title = titleOf(row, view.order)
    // The reason was said by `edit`; the card is back by then.
    if (await move(path, id, () => edit(row, wanted.property, wanted.value))) say(`"${title}" moved to ${to.label}.`)
    else say(`"${title}" is back in ${from.label}.`)
  }
  // After the drop has let go of the card, so that it is moved by what is known now.
  useEffect(() => {
    if (!rowsToMove) return
    setRowsToMove(null)
    void moveTo(rowsToMove.id, rowsToMove.onto)
  }, [rowsToMove])

  /** The card that is asked where to go, when there are too many columns for a menu. */
  const [asking, setAsking] = useState<BaseRow | null>(null)
  const showMenu = (row: BaseRow, at: { clientX: number; clientY: number }): void => {
    setLast(row.path)
    const items: ContextMenuItem[] = [...openItems(row.path, open)]
    const why = fixed(row)
    if (movable) items.push({ id: 'line', label: '', separator: true })
    if (why !== undefined) items.push({ id: 'fixed', label: 'Move to…', disabled: true })
    else if (movable && columns.length > IN_MENU) items.push({ id: 'move', label: 'Move to…', icon: 'arrow-right', onSelect: () => setAsking(row) })
    else if (movable) {
      const here = placeOf(row.path)?.column
      columns.forEach((column, nth) =>
        items.push({
          id: `move-${nth}`,
          label: `Move to ${column.label}`,
          icon: nth === here ? 'check' : 'arrow-right',
          disabled: nth === here,
          onSelect: () => void moveTo(row.path, column.id, true),
        }),
      )
    }
    openMenu(at, items)
  }

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey) return
    const path = (event.target as HTMLElement).closest<HTMLElement>('[data-card]')?.dataset.card
    const at = path === undefined ? null : placeOf(path)
    if (path === undefined || !at) return
    if (event.altKey) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const beside = columns[at.column + (event.key === 'ArrowRight' ? 1 : -1)]
      if (beside) void moveTo(path, beside.id, true)
    } else if (isMenuKey(event)) {
      const box = find(path)!.querySelector('.base-card-more')!.getBoundingClientRect()
      showMenu(columns[at.column]!.rows[at.nth]!, { clientX: box.left, clientY: box.bottom })
    } else if (!go(path, event.key)) return
    event.preventDefault()
    event.stopPropagation()
  }

  /* ---- the columns -------------------------------------------------------------- */

  const order = orderOf(columns)
  const setOrder = (to: (string | null)[] | undefined): void => change([orderChange(viewIndex, to)])
  const columnMenu = (nth: number, at: { clientX: number; clientY: number }): void => {
    const shift = (by: -1 | 1): (() => void) | undefined => {
      const to = moveColumn(order, nth, by)
      return to === null ? undefined : () => setOrder(to)
    }
    const [left, right] = [shift(-1), shift(1)]
    openMenu(at, [
      { id: 'left', label: 'Move left', icon: 'arrow-left', disabled: !left, onSelect: left },
      { id: 'right', label: 'Move right', icon: 'arrow-right', disabled: !right, onSelect: right },
      { id: 'hide', label: 'Hide', icon: 'close', onSelect: () => setOrder(order.filter((_, one) => one !== nth)) },
    ])
  }
  const jump = (nth: number): void => {
    const column = root.current?.querySelectorAll<HTMLElement>('.base-column')[nth]
    // Not `scrollIntoView`: that would move the pane around the board as well.
    const list = column?.parentElement
    if (column && list) list.scrollBy({ left: column.getBoundingClientRect().left - list.getBoundingClientRect().left - 12, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  return (
    <div
      ref={root}
      className={narrow ? 'base-board is-narrow' : 'base-board'}
      data-alt-arrows=""
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        const path = event.target.closest<HTMLElement>('[data-card]')?.dataset.card
        if (path !== undefined) setLast(path)
      }}
    >
      {spoken}
      {!movable && <p className="base-note">These columns are worked out, so cards cannot be moved.</p>}
      {narrow && columns.length > 1 && (
        <div className="base-jump" role="group" aria-label="Go to a column">
          {columns.map((column, nth) => (
            // A card can be put down on the name too, when its column is off the screen.
            <button key={column.id} type="button" data-drop={column.id} onClick={() => jump(nth)}>
              {column.label} <span className="base-count">{column.rows.length.toLocaleString('en')}</span>
            </button>
          ))}
        </div>
      )}
      <div className="base-columns">
        {columns.map((column, nth) => {
          const rows = drawnIn(column)
          return (
            <section key={column.id} className="base-column" data-drop={column.id} aria-labelledby={`${ids}${nth}`}>
              <div className="base-column-head">
                <h2 id={`${ids}${nth}`}>
                  {column.label} <span className="base-count">{column.rows.length.toLocaleString('en')}</span>
                </h2>
                <button
                  type="button"
                  className="btn btn-ghost base-card-more"
                  aria-label={`Actions for the column ${column.label}`}
                  aria-haspopup="menu"
                  onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect()
                    columnMenu(nth, { clientX: box.left, clientY: box.bottom })
                  }}
                >
                  <Icon name="more" size={16} />
                </button>
              </div>
              <div className="base-column-cards">
                <ul role="list">
                  {rows.map((row) => (
                    <Card
                      key={row.path}
                      row={row}
                      order={view.order}
                      label={label}
                      active={row.path === active}
                      drag={mayMove(row) ? row.path : undefined}
                      fixed={fixed(row)}
                      picture={look && <CardPicture row={row} look={look} pictures={pictures} active={row.path === active} />}
                      onOpen={(event) => open(row.path, { newTab: event.ctrlKey || event.metaKey })}
                      onMenu={(at) => showMenu(row, at)}
                    />
                  ))}
                </ul>
                <More hidden={column.rows.length - rows.length} onMore={() => more(column.id)} />
              </div>
              {writable && movable && (
                <button
                  type="button"
                  className="btn btn-ghost base-new"
                  aria-label={`New note in ${column.label}`}
                  disabled={noNew(column.group) !== undefined}
                  title={noNew(column.group)}
                  onClick={() => create(column.group)}
                >
                  <Icon name="plus" size={14} />
                  New note
                </button>
              )}
            </section>
          )
        })}
        <div className="base-column is-last">
          <AddColumn taken={(name) => addColumn(order, name) === null} onAdd={(name) => setOrder(addColumn(order, name)!)} />
          {view.groupOrder && (
            <button
              type="button"
              className="btn btn-ghost"
              title="Shows the columns that were hidden too, in the order of their names. A column without files is not shown then."
              onClick={() => setOrder(undefined)}
            >
              Show all columns
            </button>
          )}
        </div>
      </div>
      <ContextMenu menu={menu} onClose={closeMenu} label="Actions" />
      <Modal open={asking !== null} title={asking ? `Move "${titleOf(asking, view.order)}" to` : ''} onClose={() => setAsking(null)} width={360}>
        <ul role="list" className="base-pick">
          {columns.map((column) => (
            <li key={column.id}>
              <button
                type="button"
                className="btn"
                disabled={asking !== null && column.rows.includes(asking)}
                onClick={() => {
                  setAsking(null)
                  if (asking) void moveTo(asking.path, column.id, true)
                }}
              >
                {column.label}
              </button>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  )
}

/** No note changes: the name goes into the file as a column of its own. */
function AddColumn({ taken, onAdd }: { taken(name: string): boolean; onAdd(name: string): void }): JSX.Element {
  const [text, setText] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement | null>(null)
  const id = useId()
  const name = text?.trim() ?? ''
  const wrong = name !== '' && taken(name)
  const close = (): void => {
    setText(null)
    // The field takes the focus with it when it goes.
    requestAnimationFrame(() => button.current?.focus())
  }
  if (text === null) {
    return (
      <button ref={button} type="button" className="btn btn-ghost" onClick={() => setText('')}>
        <Icon name="plus" size={14} />
        Add column
      </button>
    )
  }
  return (
    <form
      className="base-add"
      onSubmit={(event) => {
        event.preventDefault()
        if (name === '' || wrong) return
        onAdd(name)
        close()
      }}
    >
      <label htmlFor={id}>Name of the column</label>
      <input
        id={id}
        className="input"
        autoFocus
        value={text}
        aria-invalid={wrong}
        aria-describedby={wrong ? `${id}-wrong` : undefined}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          close()
        }}
      />
      {wrong && (
        <p id={`${id}-wrong`} className="base-wrong" role="alert">
          There is a column "{name}" already.
        </p>
      )}
      <div>
        <button type="submit" className="btn btn-primary" aria-disabled={name === '' || wrong}>
          Add
        </button>
        <button type="button" className="btn btn-ghost" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  )
}
