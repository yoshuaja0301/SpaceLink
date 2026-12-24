/** SpaceLink — choosing one of many for a canvas: a note, a file, a heading, another card. */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { fuzzyMatch } from '../../core/search/fuzzy'
import { useAppStore } from '../../state/store'
import { Modal } from '../Modal'

export interface Choice {
  id: string
  label: string
  /** Where it is, beside the label. */
  detail?: string
}

export interface PickerRequest {
  title: string
  /** What the field is for. */
  field: string
  /** Asked again when the vault changes: what is gone, or hidden from this reader by now, is not offered. */
  choices(): readonly Choice[]
  /** Said when there is nothing to choose. */
  none: string
  onPick(id: string): void
  /** A row that makes what was typed, when nothing is called exactly that. */
  make?: { label(name: string): string; run(name: string): void }
  /** Another way, under the list. */
  other?: { label: string; run(): void }
}

const MOST_SHOWN = 100

function found(choices: readonly Choice[], query: string): readonly Choice[] {
  if (query === '') return choices.slice(0, MOST_SHOWN)
  return choices
    .flatMap((choice) => {
      const match = fuzzyMatch(query, choice.label) ?? (choice.detail === undefined ? null : fuzzyMatch(query, choice.detail))
      return match ? [{ choice, score: match.score }] : []
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, MOST_SHOWN)
    .map(({ choice }) => choice)
}

export function CanvasPicker({ request, onClose }: { request: PickerRequest; onClose(): void }): JSX.Element {
  const { title, field, none, onPick, make, other } = request
  const notes = useAppStore((state) => state.notes)
  const attachments = useAppStore((state) => state.attachments)
  const choices = useMemo(() => request.choices(), [request, notes, attachments])
  const [text, setText] = useState('')
  const [at, setAt] = useState(0)
  const query = text.trim()
  const id = useId()
  const list = useRef<HTMLDivElement | null>(null)

  const rows = useMemo(() => {
    const shown = found(choices, query).map((choice) => ({ ...choice, run: () => onPick(choice.id) }))
    const known = choices.some(({ label }) => label.toLowerCase() === query.toLowerCase())
    if (make && query !== '' && !known) shown.push({ id: '', label: make.label(query), run: () => make.run(query) })
    return shown
  }, [choices, query, make, onPick])
  const current = Math.min(at, rows.length - 1)

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [current, rows])

  const choose = (run: () => void): void => {
    // Closed first: what comes next may want the focus.
    onClose()
    run()
  }
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step !== 0 && rows.length > 0) {
      event.preventDefault()
      setAt((current + step + rows.length) % rows.length)
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      const row = rows[current]
      if (row) choose(row.run)
    }
  }

  const footer: ReactNode = other && (
    <button type="button" className="btn" onClick={() => choose(other.run)}>
      {other.label}
    </button>
  )
  return (
    <Modal open title={title} onClose={onClose} width={480} footer={footer}>
      <div className="canvas-picker">
        <input
          className="input"
          type="text"
          autoFocus
          role="combobox"
          aria-label={field}
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={rows.length > 0 ? `${id}-${current}` : undefined}
          placeholder={field}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => {
            setText(event.currentTarget.value)
            setAt(0)
          }}
          onKeyDown={onKeyDown}
        />
        <div ref={list} className="canvas-picker-list" role="listbox" id={id} aria-label={title}>
          {rows.map((row, index) => (
            <div
              key={row.id === '' ? 'make' : row.id}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === current}
              className="canvas-picker-row"
              onClick={() => choose(row.run)}
              onMouseMove={() => setAt(index)}
            >
              <span>{row.label}</span>
              {row.detail !== undefined && row.detail !== '' && <span className="canvas-faint">{row.detail}</span>}
            </div>
          ))}
        </div>
        {rows.length === 0 && (
          <p className="canvas-faint" role="status">
            {query === '' ? none : 'Nothing is called that.'}
          </p>
        )}
      </div>
    </Modal>
  )
}
