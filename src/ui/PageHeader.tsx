/**
 * SpaceLink — the page header: icon, cover, and editable properties.
 *
 * A note's frontmatter has always been readable — the parser reads it, the
 * reading view prints it as a table, the note card lists it. None of it could
 * be *changed* without opening the YAML and editing it by hand, which is a
 * strange thing to ask of somebody who just wants to mark a note as done.
 *
 * ## Everything here is a property, and nothing here is a database
 *
 * The icon is `icon:` and the cover is `cover:`. They are ordinary frontmatter
 * keys, so they travel with the file, sync with the file, survive being read by
 * anything else that opens the vault, and can be typed by hand by somebody who
 * never opens this panel. They are drawn as the header rather than listed as
 * rows only because showing them twice is noise.
 *
 * ## Types are kept, not guessed
 *
 * Editing a value never changes what kind of value it is. A list stays a list,
 * split on commas; a number stays a number as long as the new text still reads
 * as one, and becomes text when it does not; everything else is text. A new
 * property is text, except `tags` and `aliases`, which the parser normalises
 * into lists — writing either of those as text would be undone on the next
 * read, and the file would churn on every save.
 *
 * What one line cannot show in full — several levels, several lines — is shown
 * and not edited: the field would write back less than the file holds.
 */
import type { ChangeEvent, Dispatch, JSX, KeyboardEvent, SetStateAction } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  editProperty,
  editPropertyName,
  hasProperty,
  lockedProperties,
  readProperties,
} from '../core/markdown/frontmatter'
import type { PropertyEdit, PropertyScalar, PropertyValue } from '../core/markdown/frontmatter'
import { whyNot } from '../core/vault/access'
import { basename, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { useRenderContext } from './useRenderContext'

/** Frontmatter keys the header draws itself, so they are not listed as rows. */
const HEADER_KEYS = new Set(['icon', 'cover'])

/** Keys the parser always reads back as a list, whatever was written. */
const ALWAYS_A_LIST = new Set(['tags', 'aliases'])

/**
 * Enough emoji to pick one without a picker library.
 *
 * Anything can be typed into the field beside them; this is the shortcut, not
 * the whole alphabet.
 */
const ICONS = [
  '📘', '📗', '📕', '📓', '📔', '📝', '🗒️', '📄',
  '💡', '🔧', '⚙️', '🧪', '🔬', '🧭', '🗺️', '🧩',
  '🌱', '🌳', '🔥', '⭐', '🎯', '🚀', '🏁', '⏳',
  '✅', '❗', '❓', '🔒', '🔑', '📌', '🔖', '🏷️',
  '👤', '👥', '🏠', '🏢', '💬', '📅', '📊', '💰',
]

/* ------------------------------------------------------------------ *
 * Values as text, and back
 * ------------------------------------------------------------------ */

/** A value of several levels, as it could be written on one line. */
function levelsToText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(levelsToText).join(', ')}]`
  if (value instanceof Object) return `{${pairsToText(value)}}`
  return String(value)
}

function pairsToText(value: object): string {
  return Object.entries(value)
    .map(([key, item]) => `${key}: ${levelsToText(item)}`)
    .join(', ')
}

/** A list item as text: in quotes when the comma or the spaces are its own. */
function itemToText(item: unknown): string {
  const text = String(item)
  if (text !== '' && text === text.trim() && !text.includes(',') && !text.startsWith('"')) return text
  return `"${text.replace(/["\\]/g, '\\$&')}"`
}

/** A property value as one line somebody can edit. */
export function valueToText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) {
    if (value.some((item) => item instanceof Object)) return levelsToText(value)
    return value.map(itemToText).join(', ')
  }
  if (typeof value === 'object') return pairsToText(value)
  return String(value)
}

/** The items of an edited list. One without a comma of its own needs no quotes. */
function textToItems(text: string): string[] {
  const items: string[] = []
  // A quoted item, or whatever stands before the next comma.
  for (const [, inQuotes, plain] of text.matchAll(/\s*(?:"((?:[^"\\]|\\.)*)"\s*(?=,|$)|([^,]+))(?:,|$)/g)) {
    if (inQuotes !== undefined) items.push(inQuotes.replace(/\\(.)/g, '$1'))
    else if (plain!.trim() !== '') items.push(plain!.trim())
  }
  return items
}

/**
 * List items as the kind they were: `1` in a list of numbers is a number.
 *
 * An item that is still there is taken from the old list, so that a list of
 * both kinds keeps each. A new one is a number only among numbers.
 */
function itemsToValues(items: readonly string[], previous: readonly unknown[]): PropertyScalar[] {
  const left = [...previous] as (PropertyScalar | undefined)[]
  const take = (item: string, at: number): PropertyScalar | undefined => {
    if (at === -1 || left[at] === undefined || String(left[at]) !== item) return undefined
    const value = left[at]
    left[at] = undefined
    return value
  }
  const numbers = previous.length > 0 && previous.every((item) => typeof item === 'number')
  const kept = items.map((item, i) => take(item, i))
  return items.map((item, i) => {
    const same = left.findIndex((value) => value !== undefined && String(value) === item)
    const old = kept[i] === undefined ? take(item, same) : kept[i]
    if (old !== undefined) return old
    return numbers && item.trim() !== '' && Number.isFinite(Number(item)) ? Number(item) : item
  })
}

/**
 * Edited text back into a value, keeping the kind the property already was.
 *
 * `previous` is what the property held before the edit — the only thing that
 * says whether "1, 2" is a list of two or a string with a comma in it.
 */
export function textToValue(text: string, previous: unknown, key: string): PropertyValue {
  if (Array.isArray(previous) || ALWAYS_A_LIST.has(key)) {
    return itemsToValues(textToItems(text), Array.isArray(previous) ? previous : [])
  }
  if (typeof previous === 'number') {
    const n = Number(text.trim())
    // Only when it still reads as one. `Number('')` is 0, which would turn a
    // cleared field into a zero rather than an empty value.
    if (text.trim() !== '' && Number.isFinite(n)) return n
  }
  if (typeof previous === 'boolean') {
    const lowered = text.trim().toLowerCase()
    if (lowered === 'true' || lowered === 'false') return lowered === 'true'
  }
  return text
}

/**
 * `source` with the text of a field written to one property.
 *
 * It goes by the source alone, not by what the field was drawn from, which can
 * be older by the time somebody leaves the field.
 */
export function editPropertyText(source: string, key: string, text: string): PropertyEdit {
  const refused = lockedProperties(source).get(key)
  if (refused !== undefined) return { source, refused }
  const value = readProperties(source)[key]
  return text === valueToText(value) ? { source } : editProperty(source, key, textToValue(text, value, key))
}

interface Field {
  value: string
  onChange: (event: ChangeEvent<HTMLInputElement>) => void
  onBlur: () => void
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
}

/**
 * A field that commits on blur and on Enter, and that Escape puts back.
 *
 * Until somebody types it follows `text`, focus or not: the note can change
 * underneath it, and leaving a field nobody typed in must not write the old
 * value over the new one. `commit` says whether it changed the note.
 */
export function useField(text: string, commit: (typed: string) => boolean): Field {
  const [draft, setDraft] = useState<string | null>(null)
  // What was typed and not committed yet. Not in the state alone, because
  // Escape leaves the field before the next render, and the blur would still
  // see the text that was just abandoned.
  const typed = useRef<string | null>(null)
  const latest = useRef(commit)

  useEffect(() => {
    latest.current = commit
  })
  useEffect(() => {
    // A committed text stays until the note, read again, brings its own.
    if (typed.current === null) setDraft(null)
  }, [text])
  useEffect(
    () => () => {
      // A shortcut to another tab takes the field away without a blur.
      if (typed.current !== null) latest.current(typed.current)
    },
    [],
  )

  return {
    value: draft ?? text,
    onChange: (event) => {
      typed.current = event.target.value
      setDraft(typed.current)
    },
    onBlur: () => {
      const text = typed.current
      typed.current = null
      if (text !== null && !commit(text)) setDraft(null)
    },
    onKeyDown: (event) => {
      if (event.key === 'Escape') {
        typed.current = null
        setDraft(null)
      }
      if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
    },
  }
}

/* ------------------------------------------------------------------ *
 * The header
 * ------------------------------------------------------------------ */

interface RowProps {
  name: string
  value: unknown
  /** Why the value can only be changed in the text of the note, if so. */
  locked: string | undefined
  /** Why nothing of the note can be changed, if so. */
  denied: string | undefined
  /** Both say whether the note was changed. */
  onRename: (to: string) => boolean
  onChange: (text: string) => boolean
  onRemove: () => void
}

/**
 * One property.
 *
 * A half-typed name must not be written to the file on every keystroke, which
 * would rewrite the frontmatter once per character and fill the undo history.
 */
function PropertyRow({ name, value, locked, denied, onRename, onChange, onRemove }: RowProps): JSX.Element {
  const nameField = useField(name, (typed) => typed.trim() !== '' && onRename(typed.trim()))
  const valueField = useField(valueToText(value), onChange)

  return (
    <div className="page-property">
      <input
        {...nameField}
        className="page-property-name"
        aria-label={`Name of the property ${name}`}
        readOnly={denied !== undefined}
        title={denied}
      />
      <input
        {...valueField}
        className="page-property-value"
        aria-label={name}
        placeholder="Empty"
        readOnly={(denied ?? locked) !== undefined}
        title={denied ?? locked}
      />
      <button
        type="button"
        className="page-property-remove"
        aria-label={`Remove ${name}`}
        disabled={denied !== undefined}
        title={denied}
        onClick={onRemove}
      >
        ×
      </button>
    </div>
  )
}

export function PageHeader({ path }: { path: NotePath }): JSX.Element | null {
  const [showProperties, setShowProperties] = useState(false)
  // The key: a tab shows one note after another in the same place, and what was
  // begun in the fields of one must not end up in the next.
  return <Header key={path} path={path} showProperties={showProperties} setShowProperties={setShowProperties} />
}

interface HeaderProps {
  path: NotePath
  showProperties: boolean
  setShowProperties: Dispatch<SetStateAction<boolean>>
}

function Header({ path, showProperties, setShowProperties }: HeaderProps): JSX.Element | null {
  const note = useAppStore((state) => state.notes.get(path))
  const setNoteContent = useAppStore((state) => state.setNoteContent)
  const pushToast = useAppStore((state) => state.pushToast)
  const denied = useAppStore((state) => whyNot(state.adapter, path)) ?? undefined
  const context = useRenderContext(path)

  const [pickingIcon, setPickingIcon] = useState(false)
  const [addingProperty, setAddingProperty] = useState(false)
  const [coverDraft, setCoverDraft] = useState<string | null>(null)
  const newNameRef = useRef<HTMLInputElement>(null)

  // From the text itself: what was read of a very long note can be older.
  const content = note?.content
  const frontmatter = useMemo(() => readProperties(content ?? ''), [content])
  const rows = useMemo(
    () => Object.entries(frontmatter).filter(([key]) => !HEADER_KEYS.has(key)),
    [frontmatter],
  )

  const locked = useMemo(() => lockedProperties(content ?? ''), [content])

  /** Put an edit in the note as it is now, or say why it was refused. Whether the note changed. */
  const write = useCallback(
    (edit: (source: string) => PropertyEdit): boolean => {
      const now = useAppStore.getState().notes.get(path)?.content
      if (now === undefined) return false
      const { source, refused } = edit(now)
      if (refused !== undefined) pushToast(refused, 'error')
      if (refused !== undefined || source === now) return false
      // A field that is left as the right to change the note goes still has what was typed in it.
      setNoteContent(path, source, { typed: true })
      return true
    },
    [path, pushToast, setNoteContent],
  )

  const set = useCallback(
    (key: string, value: PropertyValue | undefined): boolean => write((source) => editProperty(source, key, value)),
    [write],
  )

  useEffect(() => {
    if (addingProperty) newNameRef.current?.focus()
  }, [addingProperty])

  if (!note) return null

  const icon = typeof frontmatter.icon === 'string' ? frontmatter.icon.trim() : ''
  const cover = typeof frontmatter.cover === 'string' ? frontmatter.cover.trim() : ''
  const coverUrl = cover === '' ? null : (context.resolveAsset?.(cover, path) ?? null)
  const title = note.parsed.title || basename(path)

  return (
    <header className="page-header">
      {cover !== '' && (
        <div className="page-cover">
          {/* A cover that cannot be resolved says so rather than showing a
              broken image: the path is usually a typo, and the reader is the
              only one who can fix it. */}
          {coverUrl ? (
            <img src={coverUrl} alt="" />
          ) : (
            <p className="page-cover-missing">Cover not found: {cover}</p>
          )}
          <button
            type="button"
            className="page-cover-remove"
            disabled={denied !== undefined}
            title={denied}
            onClick={() => set('cover', undefined)}
          >
            Remove cover
          </button>
        </div>
      )}

      <div className="page-header-title">
        <button
          type="button"
          className="page-icon"
          aria-label={icon === '' ? 'Add an icon' : 'Change the icon'}
          aria-expanded={pickingIcon}
          disabled={denied !== undefined}
          title={denied}
          onClick={() => setPickingIcon((open) => !open)}
        >
          {icon === '' ? '＋' : icon}
        </button>
        <h1>{title}</h1>
        {/*
          Collapsed by default, and that is not a preference — expanded, the
          header was measured at 257px on a note with five properties, which is
          a quarter of the window spent on chrome above every note and enough to
          hide the top of a scrolled note behind it.
        */}
        <button
          type="button"
          className="page-properties-toggle"
          aria-expanded={showProperties}
          onClick={() => setShowProperties((open) => !open)}
        >
          {rows.length === 0
            ? 'Properties'
            : `${rows.length} ${rows.length === 1 ? 'property' : 'properties'}`}
        </button>
      </div>

      {pickingIcon && denied === undefined && (
        <div className="page-icon-picker" role="group" aria-label="Pick an icon">
          {ICONS.map((choice) => (
            <button
              type="button"
              key={choice}
              aria-label={choice}
              onClick={() => {
                set('icon', choice)
                setPickingIcon(false)
              }}
            >
              {choice}
            </button>
          ))}
          <input
            className="page-icon-any"
            defaultValue={icon}
            aria-label="Any icon"
            placeholder="or type one"
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              const typed = event.currentTarget.value.trim()
              set('icon', typed === '' ? undefined : typed)
              setPickingIcon(false)
            }}
          />
          {icon !== '' && (
            <button
              type="button"
              onClick={() => {
                set('icon', undefined)
                setPickingIcon(false)
              }}
            >
              Remove
            </button>
          )}
        </div>
      )}

      <div className="page-properties" hidden={!showProperties}>
        {rows.map(([key, value]) => (
          <PropertyRow
            key={key}
            name={key}
            value={value}
            locked={locked.get(key)}
            denied={denied}
            onRename={(to) => write((source) => editPropertyName(source, key, to))}
            onChange={(text) => write((source) => editPropertyText(source, key, text))}
            onRemove={() => set(key, undefined)}
          />
        ))}

        {addingProperty ? (
          <div className="page-property">
            <input
              ref={newNameRef}
              className="page-property-name"
              aria-label="Name of the new property"
              placeholder="Property"
              onBlur={(event) => {
                const key = event.target.value.trim()
                setAddingProperty(false)
                if (key === '') return
                // A name that is already there would set the property somebody
                // can see to empty, which reads as the panel having deleted
                // their value.
                if (hasProperty(note.content, key)) {
                  pushToast(`This note already has a property called "${key}".`, 'error')
                  return
                }
                set(key, ALWAYS_A_LIST.has(key) ? [] : '')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
                if (event.key === 'Escape') {
                  event.currentTarget.value = ''
                  event.currentTarget.blur()
                }
              }}
            />
          </div>
        ) : (
          <div className="page-header-actions">
            <button type="button" disabled={denied !== undefined} title={denied} onClick={() => setAddingProperty(true)}>
              Add a property
            </button>
            {cover === '' && coverDraft === null && (
              <button type="button" disabled={denied !== undefined} title={denied} onClick={() => setCoverDraft('')}>
                Add a cover
              </button>
            )}
          </div>
        )}

        {coverDraft !== null && cover === '' && (
          <div className="page-property">
            <label className="page-property-name" htmlFor={`${path}-cover`}>
              cover
            </label>
            <input
              id={`${path}-cover`}
              className="page-property-value"
              autoFocus
              aria-label="Cover image"
              placeholder="An image in the vault, or a URL"
              onBlur={(event) => {
                const target = event.target.value.trim()
                setCoverDraft(null)
                if (target !== '') set('cover', target)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
                if (event.key === 'Escape') {
                  event.currentTarget.value = ''
                  event.currentTarget.blur()
                }
              }}
            />
          </div>
        )}
      </div>
    </header>
  )
}
