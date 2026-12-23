/**
 * SpaceLink — which properties a view of a base shows, in which order, and the
 * formulas that make new ones.
 */
import type { JSX } from 'react'
import { useId, useState } from 'react'

import type { BaseChange, BaseModel, PropertyId } from '../../core/bases/types'
import { Icon } from '../Icon'
import { labelOf, nameOf } from './labels'
import type { KnownProperty } from './labels'
import { MoveButtons, OrderList, moved } from './OrderList'
import type { Base } from './useBase'

/** A formula being written. The toolbar keeps it, so that closing the menu loses nothing. */
export interface FormulaDraft {
  name: string
  source: string
  /** The formula that is changed; without it, a new one. */
  of?: string
}

export interface PropertyMenuProps {
  base: Base
  known: readonly KnownProperty[]
  draft: FormulaDraft | null
  onDraft(draft: FormulaDraft | null): void
}

/** The changes that take a formula out, and what shows or sorts by it. */
export function withoutFormula(model: BaseModel, name: string): BaseChange[] {
  const id = `formula.${name}`
  const changes: BaseChange[] = model.views.flatMap((view, index) => {
    const of: BaseChange[] = []
    if (view.order.includes(id)) of.push({ kind: 'view', index, key: 'order', value: view.order.filter((other) => other !== id) })
    if (view.sort.some(({ property }) => property === id)) {
      const sort = view.sort.filter(({ property }) => property !== id)
      of.push({ kind: 'view', index, key: 'sort', value: sort.length === 0 ? undefined : sort })
    }
    if (view.groupBy?.property === id) of.push({ kind: 'view', index, key: 'groupBy', value: undefined })
    return of
  })
  return [...changes, { kind: 'formula', name, value: undefined }]
}

export function PropertyMenu({ base, known, draft, onDraft }: PropertyMenuProps): JSX.Element {
  const { model, view, viewIndex } = base.layout
  const [query, setQuery] = useState('')
  const [more, setMore] = useState<PropertyId | null>(null)
  const needle = query.trim().toLowerCase()
  const fits = (id: PropertyId): boolean => needle === '' || `${labelOf(model, id)} ${nameOf(id)}`.toLowerCase().includes(needle)

  const setOrder = (order: PropertyId[]): void => void base.apply([{ kind: 'view', index: viewIndex, key: 'order', value: order }])
  const move = (from: number, to: number): void => setOrder(moved(view.order, from, to))

  const row = (id: PropertyId, index: number): JSX.Element => {
    const shown = index >= 0
    const label = labelOf(model, id)
    return (
      <div className="base-property">
        <label className="base-check">
          <input type="checkbox" checked={shown} onChange={() => setOrder(shown ? view.order.filter((other) => other !== id) : [...view.order, id])} />
          <span>{label}</span>
          {id.startsWith('formula.') && <span className="base-faint">formula</span>}
        </label>
        <button type="button" className="btn btn-ghost base-icon-button" aria-label={`More for ${label}`} aria-expanded={more === id} onClick={() => setMore(more === id ? null : id)}>
          <Icon name="more" size={14} />
        </button>
        {more === id && (
          <div className="base-property-more">
            <ShownName key={label} label={label} own={nameOf(id)} onSave={(value) => void base.apply([{ kind: 'displayName', property: id, value }])} />
            {shown && <MoveButtons index={index} count={view.order.length} onMove={move} />}
            {id.startsWith('formula.') && (
              <>
                <button type="button" className="btn" onClick={() => onDraft({ name: nameOf(id), source: model.formulas[nameOf(id)] ?? '', of: nameOf(id) })}>
                  Change the formula
                </button>
                <button type="button" className="btn" onClick={() => void base.apply(withoutFormula(model, nameOf(id)))}>
                  Delete the formula
                </button>
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  const shown = view.order.filter(fits)
  const rest = known.filter(({ id }) => !view.order.includes(id) && fits(id))
  return (
    <div className="base-properties">
      <input data-first="" className="input" type="search" aria-label="Search properties" placeholder="Search properties" value={query} onChange={(event) => setQuery(event.target.value)} />
      {shown.length > 0 && (
        <OrderList
          label="Shown"
          items={shown}
          keyOf={(id) => id}
          nameOf={(id) => labelOf(model, id)}
          // In a part of the list a place would not say where.
          {...(needle === '' ? { onMove: move } : {})}
        >
          {(id) => row(id, view.order.indexOf(id))}
        </OrderList>
      )}
      <ul className="base-order" role="list" aria-label="Not shown">
        {rest.map(({ id }) => (
          <li key={id}>{row(id, -1)}</li>
        ))}
      </ul>
      {shown.length + rest.length === 0 && <p className="base-faint">No property has this name.</p>}
      {(view.order.includes('file.ctime') || fits('file.ctime')) && <p className="base-faint">Created time: taken from the property "created".</p>}
      {draft ? (
        <FormulaForm key={draft.of ?? ''} base={base} draft={draft} onDraft={onDraft} />
      ) : (
        <button type="button" className="btn" onClick={() => onDraft({ name: '', source: '' })}>
          <Icon name="plus" size={12} /> Add formula
        </button>
      )}
    </div>
  )
}

/** What a property is called in the base. Empty gives it its own name again. */
function ShownName({ label, own, onSave }: { label: string; own: string; onSave(value: string | undefined): void }): JSX.Element {
  const [text, setText] = useState(label)
  const save = (): void => {
    const name = text.trim()
    if (name !== label) onSave(name === '' || name === own ? undefined : name)
  }
  return (
    <label className="base-named">
      <span>Name</span>
      <input
        className="input"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && save()}
      />
    </label>
  )
}

function FormulaForm({ base, draft, onDraft }: Omit<PropertyMenuProps, 'known'>  & { draft: FormulaDraft }): JSX.Element {
  const { model, view, viewIndex } = base.layout
  const told = useId()
  const name = draft.name.trim()
  const taken = draft.of === undefined && Object.hasOwn(model.formulas, name)
  const tried = draft.source.trim() === '' ? null : base.tryFormula(name || 'formula', draft.source)
  const ready = name !== '' && !taken && tried !== null && !('unreadable' in tried)

  const save = (): void => {
    if (!ready) return
    const id = `formula.${name}`
    const done = base.apply([
      { kind: 'formula', name, value: draft.source.trim() },
      // A new one is made to be seen.
      ...(draft.of === undefined && !view.order.includes(id) ? [{ kind: 'view', index: viewIndex, key: 'order', value: [...view.order, id] } as const] : []),
    ])
    if (done) onDraft(null)
  }

  return (
    <form
      className="base-formula"
      aria-label={draft.of === undefined ? 'Add formula' : 'Change the formula'}
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <label className="base-named">
        <span>Name</span>
        <input className="input" autoFocus={draft.of === undefined} disabled={draft.of !== undefined} value={draft.name} onChange={(event) => onDraft({ ...draft, name: event.target.value })} />
      </label>
      <label className="base-named">
        <span>Formula</span>
        <textarea
          className="input base-code"
          rows={3}
          spellCheck={false}
          autoCapitalize="off"
          autoFocus={draft.of !== undefined}
          placeholder="price * 1.2"
          aria-describedby={told}
          value={draft.source}
          onChange={(event) => onDraft({ ...draft, source: event.target.value })}
        />
      </label>
      <p id={told} role="status" className={taken || (tried && 'error' in tried) ? 'base-wrong' : 'base-faint'}>
        {taken
          ? 'There is a formula with this name.'
          : tried === null
            ? 'The result for the first file is shown here.'
            : 'error' in tried
              ? tried.error
              : tried.file === ''
                ? 'There is no file to try it on.'
                : `${tried.file}: ${tried.value === '' ? 'empty' : tried.value}`}
      </p>
      <div className="base-actions">
        <button type="submit" className="btn btn-primary" disabled={!ready}>
          {draft.of === undefined ? 'Add' : 'Save'}
        </button>
        <button type="button" className="btn" onClick={() => onDraft(null)}>
          Cancel
        </button>
      </div>
    </form>
  )
}
