/**
 * SpaceLink — a view as a calendar: every file on the day of one of its
 * properties, over many days when it has an end as well.
 *
 * The days are a grid with one focused day. The Tab key goes from the day to
 * what stands on it. On a phone the days have dots, and what stands on the
 * chosen one is in a list under them; the same list shows a day with more on it
 * than fits, and the files without a date.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import type { BaseRow, PropertyId } from '../../../core/bases/types'
import { propertyId } from '../../../core/bases/source'
import { WEEKDAY_NAMES } from '../../../core/dates'
import type { NotePath } from '../../../types'
import { ContextMenu } from '../../ContextMenu'
import { Icon } from '../../Icon'
import { Modal } from '../../Modal'
import { useContextMenu } from '../../useContextMenu'
import type { ContextMenuItem } from '../../useContextMenu'
import type { LayoutProps } from '../layoutProps'
import {
  addMonths,
  dayFrom,
  dayName,
  dayOf,
  dayText,
  entriesOn,
  monthName,
  monthWeeks,
  moveOnto,
  nearestTo,
  partsOf,
  placeWeek,
  readEntries,
  shortDayName,
  weekOf,
} from './calendarModel'
import type { Day, Entry, Placed, Undated, WeekStart } from './calendarModel'
import { openItems } from './CardsLayout'
import { BATCH, ChooseProperty, Lines, More, PropertySelect, isMenuKey, useSpoken } from './parts'
import { noteKey, propertiesIn, titleOf, valueFor } from './shown'
import { useDrag } from './useDrag'
import { useMoves } from './useMoves'

/** More than this on a day is behind a button. */
const ON_A_DAY = 3
const MANY = 'This property holds more than one value. Edit it in the text of the note.'

const count = (number: number): string => `${number === 0 ? 'no' : number.toLocaleString('en')} ${number === 1 ? 'file' : 'files'}`
const isDate = (value: ReturnType<typeof valueFor>): boolean => value !== null && typeof value === 'object' && value.t === 'date'

export function CalendarLayout(props: LayoutProps): JSX.Element {
  const { model, view, viewIndex, result, label, change } = props
  const date = propertyId(view.extra.dateProperty)
  const choices = useMemo(() => (date === null ? [...propertiesIn(model, result, isDate), 'file.mtime'] : []), [date, model, result])
  if (date !== null) return <Calendar {...props} date={date} />
  return (
    <ChooseProperty
      question="Choose the property that holds the date."
      icon="calendar"
      properties={choices}
      label={label}
      onChoose={(property) => change([{ kind: 'view', index: viewIndex, key: 'dateProperty', value: property }])}
    />
  )
}

/** Where an entry stands, as `useMoves` compares it. */
const spanOf = (start: Day, end: Day): string => `${start} ${end}`

function Calendar(props: LayoutProps & { date: PropertyId }): JSX.Element {
  const { view, result, writable, narrow, open, editMany, locked, create, noNew, date, label } = props
  const { order } = view
  const end = propertyId(view.extra.endProperty)
  const weekStart: WeekStart = view.extra.weekStart === 'sunday' ? 'sunday' : 'monday'
  const root = useRef<HTMLDivElement | null>(null)
  const { menu, open: openMenu, close: closeMenu } = useContextMenu()
  const [spoken, say] = useSpoken()
  const today = dayOf(new Date())

  /* ---- what stands where ------------------------------------------------- */

  const [dropped, setDropped] = useState<{ id: string; onto: string } | null>(null)
  const holding = useDrag(root, (id, onto) => setDropped({ id, onto }))
  const kept = useRef(result)
  if (!holding.current) kept.current = result
  const { groups } = kept.current

  const { entries: read, undated } = useMemo(
    () =>
      readEntries(
        groups.flatMap((group) => group.rows),
        date,
        end,
      ),
    [groups, date, end],
  )
  const places = useMemo(
    () =>
      new Map<NotePath, string>([
        ...read.map((entry) => [entry.row.path, spanOf(entry.start, entry.end)] as const),
        ...undated.map(({ row }) => [row.path, ''] as const),
      ]),
    [read, undated],
  )
  const { moved, move } = useMoves(places)
  const entries = useMemo((): Entry[] => {
    if (moved.size === 0) return read
    const to = (row: BaseRow): { start: Day; end: Day } | null => {
      const [start, last] = (moved.get(row.path) ?? '').split(' ').map(Number)
      return start === undefined || last === undefined ? null : { start, end: last }
    }
    return [
      ...read.map((entry) => ({ ...entry, ...to(entry.row) })),
      ...undated.flatMap(({ row }) => {
        const span = to(row)
        return span ? [{ row, time: null, ...span }] : []
      }),
    ]
  }, [read, undated, moved])
  const without = moved.size === 0 ? undated : undated.filter(({ row }) => !moved.has(row.path))

  /* ---- which days ---------------------------------------------------------- */

  const [span, setSpan] = useState<'month' | 'week'>('month')
  /** A day of the month or week that is shown. Not saved: a calendar opens on today. */
  const [page, setPage] = useState<Day>(today)
  const [day, setDay] = useState<Day>(today)
  const weeks = useMemo(() => (span === 'month' ? monthWeeks(page, weekStart) : [weekOf(page, weekStart)]), [span, page, weekStart])
  const first = weeks[0]![0]!
  const last = weeks.at(-1)![6]!
  /** The day the Tab key stops at. */
  const active = day >= first && day <= last ? day : page
  const { year, month } = partsOf(page)
  // Of a month, its own days: those of the months beside it are in the grid as well.
  const from = span === 'month' ? dayFrom(year, month, 1) : first
  const to = span === 'month' ? dayFrom(year, month + 1, 0) : last
  const isEmpty = !entries.some((entry) => entry.start <= to && entry.end >= from)
  const near = isEmpty ? nearestTo(entries, from, to) : null
  const name = span === 'month' ? monthName(page) : `${shortDayName(first)} to ${shortDayName(last)}`

  /** The list: a day, or the files without a date. On a phone the chosen day is always there. */
  const [list, setList] = useState<Day | 'undated' | null>(null)
  const listed = list === 'undated' && without.length === 0 ? null : list
  const inList = narrow && listed !== 'undated' ? active : listed
  const openList = (which: Day | 'undated'): void => {
    setList(which)
    setFocus({ list: true })
  }

  const [focus, setFocus] = useState<{ day?: Day; path?: NotePath; list?: true } | null>(null)
  useEffect(() => {
    if (!focus) return
    const area = root.current
    if (focus.list) {
      area?.querySelector<HTMLElement>('.base-day-list h3')?.focus()
      return
    }
    const cell = area?.querySelector<HTMLElement>(`[data-day="${focus.day}"]`)
    const entry = [...(cell?.querySelectorAll<HTMLElement>('[data-entry]') ?? [])].find((one) => one.dataset.entry === focus.path)
    ;(entry ?? cell)?.focus()
  }, [focus])

  const showDay = (to: Day): void => {
    setDay(to)
    if (to < first || to > last) setPage(to)
  }
  const turn = (by: -1 | 1): void => {
    const to = span === 'month' ? addMonths(page, by) : page + 7 * by
    // The first of the month, unless today is in it.
    const start = span === 'month' ? to - partsOf(to).date + 1 : weekOf(to, weekStart)[0]!
    const end = span === 'month' ? addMonths(start, 1) - 1 : start + 6
    setPage(start)
    setDay(today >= start && today <= end ? today : start)
  }

  /* ---- moving ---------------------------------------------------------------- */

  const key = noteKey(date)
  const movable = key !== null
  const fixed = (row: BaseRow): string | undefined => {
    if (!movable) return undefined
    const value = valueFor(row, date)
    // A date would take the place of all of them.
    const many = value !== null && typeof value === 'object' && (value.t === 'list' || value.t === 'object')
    const why = locked(row, date) ?? (many ? MANY : undefined) ?? (writable ? undefined : 'This vault is read-only.')
    if (why !== undefined || end === null || !isDate(valueFor(row, end))) return why
    return locked(row, end)
  }
  const mayMove = (row: BaseRow): boolean => movable && fixed(row) === undefined
  const mayCreate = writable && movable && noNew() === undefined

  /** Moves an entry by so many days; a file without a date gets the day `to`. */
  const moveTo = async (path: NotePath, to: Day, from: Day | null): Promise<boolean> => {
    const entry = entries.find(({ row }) => row.path === path)
    const row = entry?.row ?? without.find((one) => one.row.path === path)?.row
    if (!row || !mayMove(row)) return false
    const days = entry ? to - (from ?? entry.start) : 0
    if (entry && days === 0) return false
    const start = entry ? entry.start + days : to
    const until = entry ? entry.end + days : to
    const changes: [PropertyId, string][] = entry ? moveOnto(row, start, date, end) : [[date, dayText(to)]]
    const title = titleOf(row, order)
    const done = await move(path, spanOf(start, until), () => editMany(row, changes))
    say(done ? `"${title}" moved to ${dayName(start)}.` : `"${title}" was not moved.`)
    return done
  }
  // `day path` for something on a day, ` path` for one that has none.
  const held = (row: BaseRow, on: Day | null): string | undefined => (mayMove(row) ? `${on ?? ''} ${row.path}` : undefined)
  useEffect(() => {
    if (!dropped) return
    setDropped(null)
    const space = dropped.id.indexOf(' ')
    const from = space === 0 ? null : Number(dropped.id.slice(0, space))
    void moveTo(dropped.id.slice(space + 1), Number(dropped.onto), from)
  }, [dropped])

  const [asking, setAsking] = useState<{ row: BaseRow; day: Day } | null>(null)
  const showMenu = (row: BaseRow, start: Day | null, at: { clientX: number; clientY: number }): void => {
    const items: ContextMenuItem[] = openItems(row.path, open)
    if (movable) {
      items.push({ id: 'line', label: '', separator: true })
      items.push({ id: 'date', label: 'Set the date…', icon: 'calendar', disabled: !mayMove(row), onSelect: () => setAsking({ row, day: start ?? active }) })
    }
    openMenu(at, items)
  }

  /* ---- keys --------------------------------------------------------------------- */

  const onGridKey = (event: ReactKeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey) return
    const target = event.target as HTMLElement
    const cell = target.closest<HTMLElement>('[data-day]')
    if (!cell) return
    const at = Number(cell.dataset.day)
    const path = target.closest<HTMLElement>('[data-entry]')?.dataset.entry
    const entry = path === undefined ? undefined : entries.find(({ row }) => row.path === path)
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key]
    const go = (to: Day, on?: NotePath): void => {
      showDay(to)
      setFocus({ day: to, path: on })
    }
    if (event.altKey) {
      if (by === undefined || !entry) return
      if (mayMove(entry.row)) {
        go(at + by, path)
        void moveTo(entry.row.path, at + by, at).then((done) => {
          if (!done) go(at, path)
        })
      }
    } else if (by !== undefined) go(at + by)
    else if (event.key === 'Home') go(weekOf(at, weekStart)[0]!)
    else if (event.key === 'End') go(weekOf(at, weekStart)[6]!)
    else if (event.key === 'PageUp') go(span === 'month' ? addMonths(at, -1) : at - 7)
    else if (event.key === 'PageDown') go(span === 'month' ? addMonths(at, 1) : at + 7)
    else if (event.key === 'Escape' && path !== undefined) go(at)
    else if (entry && isMenuKey(event)) {
      const box = target.getBoundingClientRect()
      showMenu(entry.row, entry.start, { clientX: box.left, clientY: box.bottom })
    } else if (target === cell && event.key === ' ') openList(at)
    else if (target === cell && event.key === 'Enter') {
      if (mayCreate) newNote(at)
      else openList(at)
    } else return
    event.preventDefault()
    event.stopPropagation()
  }
  const newNote = (on: Day): void => {
    if (mayCreate) create(undefined, { [key!]: dayText(on) })
  }

  /* ---- the page ------------------------------------------------------------------- */

  const entryOf = ({ entry, lane }: Placed, on: Day, column: number): JSX.Element => {
    const { row, start, end: until, time } = entry
    const title = titleOf(row, order)
    const begins = on === start || column === 0
    return (
      <button
        key={row.path}
        type="button"
        className={['base-entry', until > start && 'is-long', on > start && 'goes-on', on < until && 'has-more'].filter(Boolean).join(' ')}
        style={{ gridRow: lane + 1 }}
        data-entry={row.path}
        data-drag={held(row, on)}
        title={fixed(row) ?? title}
        aria-label={until > start ? `${title}, ${shortDayName(start)} to ${shortDayName(until)}` : time === null ? title : `${title}, ${time}`}
        tabIndex={on === active ? 0 : -1}
        onClick={(event) => open(row.path, { newTab: event.ctrlKey || event.metaKey })}
        onContextMenu={(event) => {
          event.preventDefault()
          showMenu(row, start, event)
        }}
      >
        {begins ? (
          // Over all of its days in this week, and not only over the first.
          <span className="base-entry-text" style={{ width: `calc(${Math.min(until - on, 6 - column) + 1} * 100%)` }}>
            {time !== null && on === start && <span className="base-time">{time}</span>}
            {title}
          </span>
        ) : (
          '\u00a0'
        )}
      </button>
    )
  }

  return (
    <div ref={root} className={`base-calendar is-${span}${narrow ? ' is-narrow' : ''}`} data-alt-arrows="">
      {spoken}
      <div className="base-calendar-bar">
        <h2 aria-live="polite">{name}</h2>
        <span className="base-span">
          <button type="button" className="btn btn-ghost base-turn" aria-label={span === 'month' ? 'Previous month' : 'Previous week'} onClick={() => turn(-1)}>
            <Icon name="arrow-left" size={16} />
          </button>
          <button type="button" className="btn btn-ghost base-turn" aria-label={span === 'month' ? 'Next month' : 'Next week'} onClick={() => turn(1)}>
            <Icon name="arrow-right" size={16} />
          </button>
        </span>
        <button type="button" className="btn" onClick={() => (setPage(today), setDay(today))}>
          Today
        </button>
        <span className="base-span" role="group" aria-label="Show">
          {(['month', 'week'] as const).map((one) => (
            <button
              key={one}
              type="button"
              className="btn btn-ghost"
              aria-pressed={span === one}
              onClick={() => {
                setSpan(one)
                setPage(active)
              }}
            >
              {one === 'month' ? 'Month' : 'Week'}
            </button>
          ))}
        </span>
        {without.length > 0 && (
          <button type="button" className="btn btn-ghost" aria-expanded={listed === 'undated'} onClick={() => (listed === 'undated' ? setList(null) : openList('undated'))}>
            {without.length === 1 ? '1 file has no date' : `${without.length.toLocaleString('en')} files have no date`}
          </button>
        )}
        <Settings {...props} end={end} weekStart={weekStart} />
      </div>
      <div aria-live="polite">
        {isEmpty && (
          <p className="base-nothing">
            {span === 'month' ? `Nothing in ${name}.` : `Nothing from ${name}.`}
            {near && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setPage(near.day)
                  setDay(near.day)
                  setFocus({ day: near.day })
                }}
              >
                {near.later ? 'Next' : 'Last'} with something: {shortDayName(near.day)}
              </button>
            )}
          </p>
        )}
      </div>
      {!movable && <p className="base-note">These dates are worked out, so files cannot be moved.</p>}
      <div className="base-calendar-body">
        <div className="base-grid" role="grid" aria-label={name} onKeyDown={onGridKey}>
          <div className="base-week base-weekdays" role="row">
            {weeks[0]!.map((one) => {
              const weekday = WEEKDAY_NAMES[partsOf(one).weekday]!
              return (
                <span key={one} role="columnheader" aria-label={weekday}>
                  {weekday.slice(0, 3)}
                </span>
              )
            })}
          </div>
          {weeks.map((week) => {
            const placed = placeWeek(entries, week)
            return (
              <div key={week[0]} className="base-week" role="row">
                {week.map((one, column) => {
                  const all = placed[column]!
                  const shown = narrow ? [] : span === 'week' ? all.slice(0, BATCH) : all.filter(({ lane }) => lane < ON_A_DAY)
                  const parts = partsOf(one)
                  return (
                    <div
                      key={one}
                      role="gridcell"
                      className={['base-day', one === today && 'is-today', span === 'month' && parts.month !== month && 'is-outside'].filter(Boolean).join(' ')}
                      data-day={one}
                      data-drop={one}
                      aria-label={`${dayName(one)}, ${count(all.length)}`}
                      aria-selected={one === (narrow ? active : listed)}
                      aria-current={one === today ? 'date' : undefined}
                      tabIndex={one === active ? 0 : -1}
                      onFocus={() => setDay(one)}
                      onClick={() => {
                        setDay(one)
                        if (narrow) setList(null)
                      }}
                      onDoubleClick={(event) => {
                        if (!narrow && !(event.target as HTMLElement).closest('button')) newNote(one)
                      }}
                    >
                      <span className="base-date" aria-hidden="true">
                        {parts.date}
                      </span>
                      {narrow ? (
                        <span className="base-dots" aria-hidden="true">
                          {all.slice(0, ON_A_DAY).map(({ entry }) => (
                            <i key={entry.row.path} />
                          ))}
                        </span>
                      ) : (
                        <div className="base-entries">
                          {shown.map((each) => entryOf(each, one, column))}
                          {all.length > shown.length && (
                            <button type="button" className="base-rest" style={{ gridRow: (span === 'week' ? BATCH : ON_A_DAY) + 1 }} tabIndex={one === active ? 0 : -1} aria-label={`${all.length - shown.length} more on ${dayName(one)}`} onClick={() => openList(one)}>
                              {(all.length - shown.length).toLocaleString('en')} more
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
        {inList !== null && (
          <DayList
            key={inList}
            title={inList === 'undated' ? 'Files without a date' : dayName(inList)}
            hint={inList === 'undated' && movable && writable ? 'Drag one to a day, or set the date in its menu.' : undefined}
            items={
              inList === 'undated'
                ? without.map(({ row, said }: Undated) => ({ row, said: said === '' ? '' : `${label(date)}: ${said}`, start: null }))
                : entriesOn(entries, inList).map(({ row, start, end: until, time }) => ({
                    row,
                    start,
                    said: until > start ? `${shortDayName(start)} to ${shortDayName(until)}` : (time ?? ''),
                  }))
            }
            order={order}
            label={label}
            drag={(row) => held(row, inList === 'undated' ? null : inList)}
            fixed={fixed}
            open={open}
            onMenu={showMenu}
            onNew={mayCreate && inList !== 'undated' ? () => newNote(inList) : undefined}
            onClose={
              narrow && inList !== 'undated'
                ? undefined
                : () => {
                    setList(null)
                    setFocus({ day: active })
                  }
            }
          />
        )}
      </div>
      <ContextMenu menu={menu} onClose={closeMenu} label="Actions for the file" />
      {asking && (
        <AskDate
          title={titleOf(asking.row, order)}
          day={asking.day}
          onClose={() => setAsking(null)}
          onSet={(to) => {
            setAsking(null)
            void moveTo(asking.row.path, to, null).then((done) => done && showDay(to))
          }}
        />
      )}
    </div>
  )
}

interface Listed {
  row: BaseRow
  said: string
  start: Day | null
}

function DayList(props: {
  title: string
  hint?: string
  items: readonly Listed[]
  order: readonly PropertyId[]
  label: LayoutProps['label']
  drag(row: BaseRow): string | undefined
  fixed(row: BaseRow): string | undefined
  open: LayoutProps['open']
  onMenu(row: BaseRow, start: Day | null, at: { clientX: number; clientY: number }): void
  onNew?: () => void
  onClose?: () => void
}): JSX.Element {
  const { title, hint, items, order, label, drag, fixed, open, onMenu, onNew, onClose } = props
  const [size, setSize] = useState(BATCH)
  const id = useId()
  return (
    <section
      className="base-day-list"
      aria-labelledby={id}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !onClose || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      <div className="base-day-head">
        <h3 id={id} tabIndex={-1}>
          {title}
        </h3>
        {onNew && (
          <button type="button" className="btn btn-ghost" onClick={onNew}>
            <Icon name="plus" size={14} />
            New note
          </button>
        )}
        {onClose && (
          <button type="button" className="btn btn-ghost base-turn" aria-label="Close the list" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      {hint !== undefined && <p className="base-hint">{hint}</p>}
      {items.length === 0 && <p className="base-hint">Nothing on this day.</p>}
      <ul role="list">
        {items.slice(0, size).map(({ row, said, start }) => {
          const name = titleOf(row, order)
          return (
            <li
              key={row.path}
              className="base-card"
              data-drag={drag(row)}
              title={fixed(row)}
              onContextMenu={(event) => {
                event.preventDefault()
                onMenu(row, start, event)
              }}
            >
              <div className="base-card-top">
                <button type="button" className="base-card-title" onClick={(event) => open(row.path, { newTab: event.ctrlKey || event.metaKey })}>
                  {name}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost base-card-more"
                  data-no-drag=""
                  aria-label={`More actions for "${name}"`}
                  aria-haspopup="menu"
                  onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect()
                    onMenu(row, start, { clientX: box.left, clientY: box.bottom })
                  }}
                >
                  <Icon name="more" size={16} />
                </button>
              </div>
              {said !== '' && <p className="base-when">{said}</p>}
              <Lines row={row} order={order} label={label} />
            </li>
          )
        })}
      </ul>
      <More hidden={items.length - size} onMore={() => setSize(size + BATCH)} />
    </section>
  )
}

/** The way without dragging. */
function AskDate({ title, day, onSet, onClose }: { title: string; day: Day; onSet(day: Day): void; onClose(): void }): JSX.Element {
  const [text, setText] = useState(dayText(day))
  const id = useId()
  const [year, month, date] = text.split('-').map(Number)
  const wanted = /^\d{4}-\d\d-\d\d$/.test(text) && year! >= 1000 ? dayOf(new Date(year!, month! - 1, date)) : null
  return (
    <Modal open title={`Date of "${title}"`} onClose={onClose} width={360}>
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (wanted !== null) onSet(wanted)
        }}
      >
        <label htmlFor={id}>Date</label>
        <input id={id} type="date" className="input dialog-input" autoFocus value={text} onChange={(event) => setText(event.target.value)} />
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={wanted === null}>
            Set the date
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Settings(props: LayoutProps & { date: PropertyId; end: PropertyId | null; weekStart: WeekStart }): JSX.Element {
  const { model, result, viewIndex, label, change, date, end, weekStart } = props
  const [open, setOpen] = useState(false)
  const id = useId()
  const properties = useMemo(() => (open ? [...propertiesIn(model, result, isDate), 'file.mtime'] : []), [open, model, result])
  const set = (name: string, value: unknown): void => change([{ kind: 'view', index: viewIndex, key: name, value }])
  return (
    <>
      <button type="button" className="btn btn-ghost base-turn" aria-label="Calendar settings" title="Calendar settings" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name="settings" size={16} />
      </button>
      {open && (
        <div id={id} className="base-settings-fields">
          <PropertySelect name="Date" value={date} properties={properties} label={label} onChoose={(property) => set('dateProperty', property!)} />
          <PropertySelect name="End" none="None" value={end} properties={properties} label={label} onChoose={(property) => set('endProperty', property ?? undefined)} />
          <label>
            <span>Week starts on</span>
            <select className="select" value={weekStart} onChange={(event) => set('weekStart', event.target.value)}>
              <option value="monday">Monday</option>
              <option value="sunday">Sunday</option>
            </select>
          </label>
        </div>
      )}
    </>
  )
}
