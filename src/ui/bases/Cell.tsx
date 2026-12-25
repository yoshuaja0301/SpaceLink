/**
 * SpaceLink — one value of a base: how it is shown, and how it is changed.
 *
 * What is typed is changed back into the kind the property had, by the rules of
 * the page header. An empty property takes the kind most of its column has.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'

import type { BaseRow, PropertyId, Value } from '../../core/bases/types'
import { textOf } from '../../core/bases/values'
import type { PropertyValue } from '../../core/markdown/frontmatter'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { isTab } from '../focus'
import { textToValue, valueToText } from '../PageHeader'
import { useRenderContext } from '../useRenderContext'
import { nameOf } from './labels'
import type { PropertyKind } from './labels'
import { BaseHtml, BasePicture } from './webPictures'

/* ------------------------------------------------------------------ *
 * Showing
 * ------------------------------------------------------------------ */

export interface ValueViewProps {
  value: Value
  /** The file the value belongs to: its links and pictures are looked up from there. */
  from: NotePath
  /** The property it is of. */
  property?: PropertyId
}

/** What a row is called: a note without `.md`, any other file with its extension. */
export const rowName = (row: Pick<BaseRow, 'facts'>): string =>
  row.facts.ext.toLowerCase() === 'md' ? row.facts.basename : row.facts.name

const lastPart = (target: string): string => target.slice(target.lastIndexOf('/') + 1).replace(/\.md$/i, '')

const WEB = /^https?:\/\/\S+$/i

function InnerLink({ target, from, children }: { target: string; from: NotePath; children: string }): JSX.Element {
  const open = (event: ReactMouseEvent): void => {
    // The cell around it would be chosen, or changed, by the same click.
    event.stopPropagation()
    const newTab = event.ctrlKey || event.metaKey || event.button === 1
    void useAppStore.getState().openLink(target, from, newTab ? { newTab } : undefined)
  }
  return (
    <button
      type="button"
      className="base-link"
      tabIndex={-1}
      title={target}
      data-preview={target}
      data-preview-from={from}
      onClick={open}
      onAuxClick={open}
    >
      {children}
    </button>
  )
}

function Picture({ source, from, property }: { source: string; from: NotePath; property: PropertyId | undefined }): JSX.Element {
  const { resolveAsset } = useRenderContext(from)
  const url = resolveAsset?.(source.replace(/^!?\[\[([^\]|]+).*\]\]$/, '$1'), from) ?? null
  return url === null ? <span className="base-faint">{source}</span> : <BasePicture className="base-value-picture" url={url} property={property} />
}

/** A value as it is shown everywhere in a base: chips, links that open, pictures, and errors with their reason. */
export function ValueView({ value, from, property }: ValueViewProps): JSX.Element | null {
  if (value === null || value === '') return null
  if (typeof value === 'string') {
    if (!WEB.test(value)) return <>{value}</>
    return (
      <a className="base-link" href={value} target="_blank" rel="noopener noreferrer" tabIndex={-1} onClick={(event) => event.stopPropagation()}>
        {value}
      </a>
    )
  }
  if (typeof value !== 'object') return <>{textOf(value)}</>
  switch (value.t) {
    case 'link':
      return WEB.test(value.target) ? (
        <a className="base-link" href={value.target} target="_blank" rel="noopener noreferrer" tabIndex={-1} onClick={(event) => event.stopPropagation()}>
          {value.display ?? value.target}
        </a>
      ) : (
        <InnerLink target={value.target} from={from}>
          {value.display ?? lastPart(value.target)}
        </InnerLink>
      )
    case 'file':
      return (
        <InnerLink target={value.path} from={from}>
          {lastPart(value.path)}
        </InnerLink>
      )
    case 'list':
      return (
        <span className="base-chips">
          {value.items.map((item, at) => (
            <span key={at} className="base-chip">
              <ValueView value={item} from={from} {...(property === undefined ? {} : { property })} />
            </span>
          ))}
        </span>
      )
    case 'image':
      return <Picture source={value.source} from={from} property={property} />
    case 'html':
      return <BaseHtml html={value.html} />
    case 'error':
      return (
        <span className="base-error" title={value.message}>
          Error
        </span>
      )
    default:
      return <>{textOf(value)}</>
  }
}

/* ------------------------------------------------------------------ *
 * Changing
 * ------------------------------------------------------------------ */

/** Dates a date field can hold without losing any of it: no offset, and no part of a second. */
const DAY = /^\d{4}-\d{2}-\d{2}$/
const MOMENT = /^(\d{4}-\d{2}-\d{2})([T ])(\d{2}:\d{2}(?::\d{2})?)$/

export type FieldKind = 'text' | 'number' | 'day' | 'moment' | 'list' | 'checkbox'

/** The raw value of the property in the note, as YAML gives it. */
export const rawOf = (row: BaseRow, property: PropertyId): unknown =>
  Object.hasOwn(row.facts.properties, nameOf(property)) ? row.facts.properties[nameOf(property)] : undefined

/** What the value is typed in. `column` is the kind most of the column has, for a value that is empty. */
export function fieldKind(raw: unknown, column: PropertyKind | null): FieldKind {
  if (raw === undefined || raw === null || raw === '') {
    if (column === 'date') return 'day'
    return column === null || column === 'file' ? 'text' : column
  }
  if (Array.isArray(raw)) return 'list'
  if (typeof raw === 'boolean') return 'checkbox'
  if (typeof raw === 'number') return 'number'
  if (typeof raw === 'string' && DAY.test(raw)) return 'day'
  if (typeof raw === 'string' && MOMENT.test(raw)) return 'moment'
  return 'text'
}

/** The text a field starts with, and what is compared to tell whether it was changed. */
export function fieldText(raw: unknown, kind: FieldKind): string {
  const text = valueToText(raw)
  return kind === 'moment' ? text.replace(' ', 'T') : text
}

/** What was typed as the value to write. `null` empties the property and keeps its name. */
export function typedValue(text: string, raw: unknown, kind: FieldKind, key: string): PropertyValue {
  if (text.trim() === '') return null
  if (kind === 'moment') return MOMENT.exec(String(raw ?? ''))?.[2] === ' ' ? text.replace('T', ' ') : text
  const empty = raw === undefined || raw === null || raw === ''
  if (!empty) return textToValue(text, raw, key)
  if (kind === 'number') return textToValue(text, 0, key)
  if (kind === 'list') return textToValue(text, [], key)
  return textToValue(text, '', key)
}

const INPUT_TYPES: Partial<Record<FieldKind, string>> = { day: 'date', moment: 'datetime-local' }
export const NOT_A_DATE = 'That is not a whole date, so nothing was changed.'

/** Where the reader goes after an edit: nowhere, a row down, or a column on. */
export type After = 'stay' | 'down' | 'next' | 'previous' | 'left'

interface CellFieldProps {
  label: string
  kind: FieldKind
  initial: string
  /** What the reader typed to get here: it takes the place of what was there. */
  typed?: string
  /** `text` null: given up. `after` is `left` when the field lost the focus by itself. */
  onDone(text: string | null, after: After): void
}

/** The field in a cell. What is typed counts when it is left in any way but with Escape. */
export function CellField({ label, kind, initial, typed, onDone }: CellFieldProps): JSX.Element {
  const [text, setText] = useState(typed ?? initial)
  const input = useRef<HTMLInputElement | null>(null)
  const now = useRef({ text, half: false, done: false, there: true, first: initial, onDone })
  now.current.text = text
  now.current.onDone = onDone

  useEffect(() => {
    const field = input.current
    field?.focus()
    if (field && typed === undefined && field.type === 'text') field.select()
  }, [typed])

  const finish = (given: string | null, after: After): void => {
    if (now.current.done) return
    // Half a date reads as none at all, which would empty the property.
    if (given !== null && input.current?.validity?.badInput) {
      if (after === 'left') given = null
      useAppStore.getState().pushToast(NOT_A_DATE, 'error')
      if (after !== 'left') return
    }
    now.current.done = true
    now.current.onDone(given === initial && typed === undefined ? null : given, after)
  }
  useEffect(() => {
    const { current } = now
    current.there = true
    return () => {
      current.there = false
      // A moment later, because a check of the development build takes effects away and brings them back.
      queueMicrotask(() => {
        if (current.there || current.done) return
        // The tab was closed, or the row went: what was typed is kept all the same.
        current.done = true
        current.onDone(current.text === current.first || current.half ? null : current.text, 'left')
      })
    }
  }, [])

  const leave = useRef(finish)
  leave.current = finish
  // Closing the page is no leaving of the field. The browser asks first, and what was typed is saved meanwhile.
  useEffect(() => {
    const save = (event: BeforeUnloadEvent): void => {
      if (now.current.text === now.current.first) return
      leave.current(now.current.text, 'left')
      askFirst(event)
    }
    window.addEventListener('beforeunload', save, true)
    return () => window.removeEventListener('beforeunload', save, true)
  }, [])

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    // While a word is being composed, Enter belongs to that.
    if (event.nativeEvent.isComposing) return
    // The table around it hears no key that is meant for the text.
    event.stopPropagation()
    if (event.key === 'Escape') finish(null, 'stay')
    else if (event.key === 'Enter') finish(text, 'down')
    else if (isTab(event)) finish(text, event.shiftKey ? 'previous' : 'next')
    else return
    event.preventDefault()
  }

  return (
    <input
      ref={input}
      className="base-field"
      aria-label={label}
      type={INPUT_TYPES[kind] ?? 'text'}
      {...(kind === 'number' ? { inputMode: 'decimal' as const } : {})}
      {...(kind === 'moment' ? { step: 1 } : {})}
      placeholder={kind === 'list' ? 'one, two' : undefined}
      value={text}
      onChange={(event) => {
        now.current.half = event.target.validity?.badInput ?? false
        setText(event.target.value)
      }}
      onBlur={() => finish(text, 'left')}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    />
  )
}

/* ------------------------------------------------------------------ *
 * What could not be saved
 * ------------------------------------------------------------------ */

/**
 * What was typed in a cell and refused, or never reached the vault. It is kept
 * outside the table, so that neither a sort nor another tab takes it away.
 */
const unsaved = new Map<string, { path: NotePath; text: string; failed: boolean }>()
const draftKey = (row: BaseRow, property: PropertyId): string =>
  `${useAppStore.getState().vaultEpoch} ${row.path} ${property}`

/** What was typed here and is not in the note: on its way, or `failed`. */
export const unsavedIn = (row: BaseRow, property: PropertyId): { text: string; failed: boolean } | undefined =>
  unsaved.size === 0 ? undefined : unsaved.get(draftKey(row, property))
export function keepUnsaved(row: BaseRow, property: PropertyId, text: string | null, failed = false): void {
  if (text === null) unsaved.delete(draftKey(row, property))
  else unsaved.set(draftKey(row, property), { path: row.path, text, failed })
  if (unsaved.size > 0) window.addEventListener('beforeunload', askFirst)
  else window.removeEventListener('beforeunload', askFirst)
}

/** The browser asks whether to close the page, as it does for a note that is not saved. */
function askFirst(event: BeforeUnloadEvent): void {
  const { vaultEpoch, notes } = useAppStore.getState()
  // Not for a note that is deleted or in another vault: no cell shows that text any more, and a message did.
  if (![...unsaved].some(([key, { path, failed }]) => key.startsWith(`${vaultEpoch} `) && (!failed || notes.has(path)))) return
  event.preventDefault()
  event.returnValue = ''
}

export interface CellValueProps {
  row: BaseRow
  property: PropertyId
  kind: PropertyKind | null
  label: string
  /** A yes or no that can be changed is a box to tick. */
  locked: string | undefined
  onTick(row: BaseRow, property: PropertyId, value: boolean): void
  onOpen(row: BaseRow, newTab: boolean): void
}

/** What a cell holds while nobody changes it. */
export const CellValue = memo(function CellValue({ row, property, kind, label, locked, onTick, onOpen }: CellValueProps): JSX.Element | null {
  const value = row.values[property] ?? null
  const text = useMemo(() => rowName(row), [row])
  if (property === 'file.name' || property === 'file.basename') {
    const open = (event: ReactMouseEvent): void => {
      event.stopPropagation()
      onOpen(row, event.ctrlKey || event.metaKey || event.button === 1)
    }
    return (
      <button type="button" className="base-link base-name" tabIndex={-1} title={row.path} onClick={open} onAuxClick={open}>
        {property === 'file.name' ? text : row.facts.basename}
      </button>
    )
  }
  const ticks = typeof value === 'boolean' || (kind === 'checkbox' && value === null)
  if (ticks) {
    // One that cannot be ticked and says nothing would be a promise.
    if (value === null && locked !== undefined) return null
    return (
      <input
        type="checkbox"
        className="base-tick"
        tabIndex={-1}
        aria-label={`${label} of ${text}`}
        checked={value === true}
        disabled={locked !== undefined}
        title={locked}
        onChange={(event) => onTick(row, property, event.target.checked)}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      />
    )
  }
  return <ValueView value={value} from={row.path} property={property} />
})
