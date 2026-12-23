/** SpaceLink — the views of a base: choosing, adding, naming, ordering and taking out. */
import type { JSX } from 'react'
import { useState } from 'react'

import type { BaseModel, BaseViewModel } from '../../core/bases/types'
import { useAppStore } from '../../state/store'
import { Icon } from '../Icon'
import type { IconName } from '../Icon'
import { MoveButtons, OrderList } from './OrderList'
import type { Base } from './useBase'

/** The types as the file names them. A board is a `kanban` in other programs too; the calendar is SpaceLink's own. */
export const VIEW_TYPES: readonly { type: string; label: string; icon: IconName }[] = [
  { type: 'table', label: 'Table', icon: 'table' },
  { type: 'list', label: 'List', icon: 'menu' },
  { type: 'cards', label: 'Cards', icon: 'image' },
  { type: 'kanban', label: 'Board', icon: 'board' },
  { type: 'spacelink-calendar', label: 'Calendar', icon: 'calendar' },
]

export const iconOf = (type: string): IconName => VIEW_TYPES.find((known) => known.type === type)?.icon ?? 'table'

/** `Table`, or `Table 2` when there is one: a link names a view by its name. */
export function freeName(model: BaseModel, wanted: string): string {
  const taken = new Set(model.views.map((view) => view.name))
  if (!taken.has(wanted)) return wanted
  const stem = wanted.replace(/ \d+$/, '')
  let number = 2
  while (taken.has(`${stem} ${number}`)) number += 1
  return `${stem} ${number}`
}

function add(base: Base, view: BaseViewModel): void {
  const index = base.layout.model.views.length
  if (base.apply([{ kind: 'addView', view }])) base.show(index, view.name)
}

/** A new view shows what the one before it did, so that it is not begun from nothing. */
export function addView(base: Base, type: string, label: string): void {
  const { model, view } = base.layout
  add(base, {
    type,
    name: freeName(model, label),
    order: view.order.length > 0 ? [...view.order] : ['file.name'],
    sort: [],
    summaries: {},
    columnSize: {},
    extra: {},
  })
}

export function ViewMenu({ base, onDone }: { base: Base; onDone(): void }): JSX.Element {
  const { model, viewIndex } = base.layout
  const { views } = model
  const [more, setMore] = useState<number | null>(null)
  const [naming, setNaming] = useState<{ index: number; text: string } | null>(null)

  const move = (from: number, to: number): void => {
    if (!base.apply([{ kind: 'moveView', from, to }])) return
    setMore(more === from ? to : null)
    // The view on the screen stays the one on the screen.
    const at = viewIndex === from ? to : viewIndex > from && viewIndex <= to ? viewIndex - 1 : viewIndex < from && viewIndex >= to ? viewIndex + 1 : viewIndex
    base.show(at, views[viewIndex]!.name)
  }
  const rename = (): void => {
    if (!naming) return
    const { index, text } = naming
    const name = text.trim()
    const before = views[index]?.name
    setNaming(null)
    if (before === undefined || name === '' || name === before) return
    if (views.some((view) => view.name === name)) {
      return useAppStore.getState().pushToast(`There is already a view called "${name}".`, 'error')
    }
    if (base.apply([{ kind: 'view', index, key: 'name', value: name }]) && index === viewIndex) base.show(index, name)
  }
  const remove = async (index: number): Promise<void> => {
    const { name } = views[index]!
    const sure = await useAppStore.getState().askConfirm(`Delete the view "${name}"?`, {
      message: 'The notes in it stay as they are.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!sure || !base.apply([{ kind: 'removeView', index }])) return
    setMore(null)
    const left = views.filter((_, at) => at !== index)
    const at = viewIndex > index || viewIndex === left.length ? viewIndex - 1 : viewIndex
    base.show(at, left[at]!.name)
  }

  return (
    <div className="base-views">
      <OrderList label="Views" items={views.map((view, index) => ({ view, index }))} keyOf={({ view, index }) => `${index} ${view.name}`} nameOf={({ view }) => view.name} onMove={move}>
        {({ view, index }) => (
          <div className="base-property">
            {naming?.index === index ? (
              <input
                className="input"
                autoFocus
                aria-label="Name of the view"
                value={naming.text}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setNaming({ index, text: event.target.value })}
                onBlur={rename}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Enter') rename()
                  if (event.key !== 'Escape') return
                  // Only the name is given up, and not the menu.
                  event.stopPropagation()
                  setNaming(null)
                }}
              />
            ) : (
              <button
                type="button"
                className="base-choice"
                aria-current={index === viewIndex}
                {...(index === viewIndex ? { 'data-first': '' } : {})}
                onClick={() => {
                  base.show(index, view.name)
                  onDone()
                }}
              >
                <Icon name={iconOf(view.type)} size={14} />
                <span>{view.name}</span>
                {index === viewIndex && <Icon name="check" size={14} />}
              </button>
            )}
            <button type="button" className="btn btn-ghost base-icon-button" aria-label={`More for ${view.name}`} aria-expanded={more === index} onClick={() => setMore(more === index ? null : index)}>
              <Icon name="more" size={14} />
            </button>
            {more === index && (
              <div className="base-property-more">
                <button type="button" className="btn" onClick={() => setNaming({ index, text: view.name })}>
                  Rename
                </button>
                <button type="button" className="btn" onClick={() => add(base, { ...view, name: freeName(model, view.name) })}>
                  Duplicate
                </button>
                <MoveButtons index={index} count={views.length} onMove={move} />
                <button
                  type="button"
                  className="btn"
                  disabled={views.length === 1}
                  title={views.length === 1 ? 'A base has at least one view.' : undefined}
                  onClick={() => void remove(index)}
                >
                  Delete
                </button>
              </div>
            )}
          </div>
        )}
      </OrderList>
      <h4>Add view</h4>
      <div className="base-actions">
        {VIEW_TYPES.map(({ type, label, icon }) => (
          <button
            key={type}
            type="button"
            className="btn"
            onClick={() => {
              addView(base, type, label)
              onDone()
            }}
          >
            <Icon name={icon} size={14} /> {label}
          </button>
        ))}
      </div>
    </div>
  )
}
