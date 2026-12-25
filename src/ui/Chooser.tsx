/**
 * SpaceLink — a dialog to find one note in, in the style of the quick switcher:
 * a field, the notes that match, and at the foot what can be done with the one
 * that is chosen. For templates and for the notes that text is moved to.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { highlight } from '../core/search/fuzzy'
import { quickSwitch } from '../core/search/engine'
import { dirname } from '../state/store'
import type { Note, NotePath } from '../types'
import { isTab } from './focus'
import { isNarrowViewport } from './useNarrowLayout'

export interface ChooserAction {
  label: string
  /** As it is written: `Shift+Enter`. */
  keys: 'Enter' | 'Shift+Enter' | 'Ctrl+Enter'
  /** With what is typed, and not with the note that is chosen. */
  typed?: boolean
  run(choice: string): void
}

export interface ChooserProps {
  title: string
  placeholder: string
  notes: Map<NotePath, Note>
  /** The first is done on Enter, and on a click on a note. */
  actions: readonly ChooserAction[]
  /** Shown in place of the list when there is nothing to choose from at all. */
  empty?: ReactNode
  /** Beside the name of each note; its folder, without this. */
  place?(path: NotePath): string
  onClose(): void
}

const MOST = 50
const PAGE = 8

/** Everything Tab goes to. */
const STOPS = 'input, button:not([disabled])'

export function Chooser({ title, placeholder, notes, actions, empty, place, onClose }: ChooserProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  /** On a phone a tap chooses, and the buttons below do it: there are no keys to ask for another thing with. */
  const [narrow] = useState(isNarrowViewport)
  const ids = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)

  const rows = useMemo(() => quickSwitch(query, notes, MOST).filter((item) => !item.create), [query, notes])
  const at = Math.min(selected, rows.length - 1)
  const chosen = rows[at]?.path

  useEffect(() => {
    const before = document.activeElement
    field.current?.focus()
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])

  useEffect(() => {
    // jsdom has no scrollIntoView.
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [at, rows])

  const can = (action: ChooserAction): boolean => (action.typed ? query.trim() !== '' : chosen !== undefined)
  const act = (action: ChooserAction | undefined, choice = action?.typed ? query.trim() : chosen): void => {
    if (action && choice) action.run(choice)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    // Enter that ends a word written with an input method is not for the list.
    if (event.nativeEvent.isComposing) return
    const inField = event.target === field.current
    const move = (to: number): void => setSelected(Math.max(0, Math.min(rows.length - 1, to)))
    if (event.key === 'Escape') onClose()
    else if (isTab(event)) {
      const stops = [...(dialog.current?.querySelectorAll<HTMLElement>(STOPS) ?? [])]
      const next = stops.indexOf(document.activeElement as HTMLElement) + (event.shiftKey ? -1 : 1)
      stops[(next + stops.length) % stops.length]?.focus()
    } else if (!inField) return
    else if (event.key === 'ArrowDown') setSelected(rows.length === 0 ? 0 : (at + 1) % rows.length)
    else if (event.key === 'ArrowUp') setSelected(rows.length === 0 ? 0 : (at + rows.length - 1) % rows.length)
    else if (event.key === 'PageDown') move(at + PAGE)
    else if (event.key === 'PageUp') move(at - PAGE)
    else if (event.key === 'Enter') {
      const keys = event.ctrlKey || event.metaKey ? 'Ctrl+Enter' : event.shiftKey ? 'Shift+Enter' : 'Enter'
      act(actions.find((action) => action.keys === keys))
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  const status = rows.length === 0 ? 'No matching notes' : `${rows.length} note${rows.length === 1 ? '' : 's'}`
  return (
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="palette chooser" role="dialog" aria-modal="true" aria-label={title} ref={dialog} onKeyDown={onKeyDown}>
        <div className="chooser-title" aria-hidden="true">
          {title}
        </div>
        <input
          ref={field}
          className="palette-input"
          type="text"
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls={`${ids}-list`}
          aria-autocomplete="list"
          aria-label={placeholder}
          aria-activedescendant={at >= 0 ? `${ids}-${at}` : undefined}
          placeholder={placeholder}
          value={query}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value)
            setSelected(0)
          }}
        />
        {empty !== undefined && notes.size === 0 ? (
          <div className="palette-empty">{empty}</div>
        ) : (
          <>
            <div className="palette-section" role="status" aria-live="polite">
              {status}
            </div>
            <ul className="palette-list" id={`${ids}-list`} role="listbox" aria-label={title} ref={list}>
              {rows.map((row, index) => (
                <li
                  key={row.path}
                  id={`${ids}-${index}`}
                  role="option"
                  aria-selected={index === at}
                  className={`palette-item${index === at ? ' is-selected' : ''}`}
                  // The field keeps the keys.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    setSelected(index)
                    if (narrow && actions.length > 1) return
                    act(actions.find((action) => action.keys === (event.shiftKey ? 'Shift+Enter' : 'Enter')), row.path)
                  }}
                >
                  <span className="palette-item-title" dangerouslySetInnerHTML={{ __html: highlight(row.title, row.ranges) }} />
                  <span className="palette-item-subtitle">{place ? place(row.path) : dirname(row.path) || 'Vault root'}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="chooser-foot">
          {actions.map((action) => (
            <button
              key={action.keys}
              type="button"
              className="btn btn-ghost"
              // Not `disabled`: that takes the focus away while it has it.
              aria-disabled={!can(action)}
              onClick={() => act(action)}
            >
              {action.label}
              <kbd className="palette-shortcut" aria-hidden="true">{action.keys}</kbd>
            </button>
          ))}
          <button type="button" className="btn btn-ghost chooser-cancel" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
