/**
 * SpaceLink — the bar above a view of a base, and what opens from it.
 *
 * On a phone it holds what is used most; the rest is behind "Display".
 */
import type { JSX } from 'react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import { toCsv, toMarkdown } from '../../core/bases/exportView'
import type { BaseChange, BaseViewModel, Direction } from '../../core/bases/types'
import { downloadFile } from '../../core/download'
import { sanitizeFileName, useAppStore } from '../../state/store'
import { Icon } from '../Icon'
import type { IconName } from '../Icon'
import { copyText } from '../copyText'
import { FilterEditor } from './FilterEditor'
import type { KnownProperty } from './labels'
import { MoveButtons, OrderList, moved } from './OrderList'
import { Panel } from './Panel'
import { PropertyMenu } from './PropertyMenu'
import type { FormulaDraft } from './PropertyMenu'
import { PropertySelect } from './PropertySelect'
import type { Base } from './useBase'
import { iconOf, ViewMenu } from './ViewMenu'

export type BasePanel = 'views' | 'results' | 'sort' | 'group' | 'filter' | 'properties' | 'display'

const TITLES: Record<BasePanel, string> = {
  views: 'Views',
  results: 'Results',
  sort: 'Sort',
  group: 'Group',
  filter: 'Filter',
  properties: 'Properties',
  display: 'Display',
}

export interface BaseToolbarProps {
  base: Base
  /** What the base is called, for a file that is saved from it. */
  name: string
  panel: BasePanel | null
  onPanel(panel: BasePanel | null): void
  /** To the text of the file; without it there is no such way from here. */
  onText?(): void
}

/** All of it, with a short name, needs this much. */
const TIGHT = 640

const DIRECTIONS: readonly [Direction, string][] = [
  ['ASC', 'Ascending'],
  ['DESC', 'Descending'],
]

function DirectionSelect({ label, value, onChange }: { label: string; value: Direction; onChange(value: Direction): void }): JSX.Element {
  return (
    <select className="select base-select" aria-label={label} value={value} onChange={(event) => onChange(event.target.value as Direction)}>
      {DIRECTIONS.map(([direction, words]) => (
        <option key={direction} value={direction}>
          {words}
        </option>
      ))}
    </select>
  )
}

/** The view as a table for a note, on the clipboard. */
export async function copyView(base: Base): Promise<void> {
  const { result, view, label } = base.drawn
  const copied = await copyText(toMarkdown(result, view.order, label))
  useAppStore.getState().pushToast(copied ? `Copied "${view.name}" as a table` : 'Could not reach the clipboard', copied ? 'success' : 'error')
}

export function BaseToolbar({ base, name, panel, onPanel, onText }: BaseToolbarProps): JSX.Element {
  const { model, view, viewIndex, result, narrow, writable } = base.layout
  const noNew = base.layout.noNew()
  const buttons = useRef(new Map<BasePanel, HTMLElement>())
  const [draft, setDraft] = useState<FormulaDraft | null>(null)
  const [searching, setSearching] = useState(false)

  /** A phone, or a pane beside others that is as small as one. */
  const bar = useRef<HTMLDivElement | null>(null)
  const [small, setSmall] = useState(false)
  const tight = narrow || small
  useLayoutEffect(() => {
    if (!bar.current || typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(([seen]) => setSmall(seen!.contentRect.width < TIGHT))
    observer.observe(bar.current)
    return () => observer.disconnect()
  }, [])

  // It goes through every note, so only while something is chosen from it.
  // A change of the file ends in another `all`, a moment later.
  const open = panel !== null && panel !== 'views'
  const known = useMemo(() => (open ? base.known() : []), [open, base.all])
  const set = (key: keyof BaseViewModel, value: unknown): void => {
    const change: BaseChange = { kind: 'view', index: viewIndex, key, value }
    base.apply([change])
  }

  const button = (of: BasePanel, words: string, icon: IconName | null, on: boolean): JSX.Element => (
    <button
      ref={(element) => void (element ? buttons.current.set(of, element) : buttons.current.delete(of))}
      type="button"
      className="btn btn-ghost base-tool"
      aria-haspopup="dialog"
      aria-expanded={panel === of}
      aria-label={on ? `${words}, on` : undefined}
      onClick={() => onPanel(panel === of ? null : of)}
    >
      {icon && <Icon name={icon} size={14} />}
      <span className="base-tool-name">{words}</span>
      {of === 'views' && <Icon name="chevron-down" size={12} />}
      {on && <span className="base-dot" aria-hidden="true" />}
    </button>
  )
  const filtered = model.filters !== undefined || view.filters !== undefined
  const count = `${result.shown.toLocaleString('en')} ${result.shown === 1 ? 'file' : 'files'}`

  const search = (
    <input
      className="input base-search"
      type="search"
      aria-label="Search in this view"
      placeholder="Search"
      autoFocus={searching}
      value={base.query}
      onChange={(event) => base.setQuery(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.stopPropagation()
        base.setQuery('')
        setSearching(false)
      }}
    />
  )

  const parts: Record<Exclude<BasePanel, 'display'>, () => JSX.Element> = {
    views: () => (
      <>
        <ViewMenu base={base} onDone={() => onPanel(null)} />
        {onText && (
          <button type="button" className="btn base-as-text" onClick={onText}>
            Edit as text
          </button>
        )}
      </>
    ),
    results: () => <Results base={base} name={name} onLimit={(limit) => set('limit', limit)} />,
    sort: () => <Sorting view={view} known={known} label={base.layout.label} onChange={(sort) => set('sort', sort.length === 0 ? undefined : sort)} />,
    group: () => (
      <div className="base-part">
        <div className="base-filter-row">
          <PropertySelect
            label="Group by"
            known={known}
            none="No groups"
            value={view.groupBy?.property ?? ''}
            onChange={(property) => {
              const changes: BaseChange[] = [
                { kind: 'view', index: viewIndex, key: 'groupBy', value: property === '' ? undefined : { property, direction: view.groupBy?.direction ?? 'ASC' } },
              ]
              // The order was that of the values of another property, and would hide all of these.
              if (view.groupOrder) changes.push({ kind: 'view', index: viewIndex, key: 'groupOrder', value: undefined })
              base.apply(changes)
            }}
          />
          {view.groupBy && <DirectionSelect label="Order of the groups" value={view.groupBy.direction} onChange={(direction) => set('groupBy', { ...view.groupBy!, direction })} />}
        </div>
        {view.groupOrder && (
          <button type="button" className="btn" title="The file names which groups are shown, and in which order." onClick={() => set('groupOrder', undefined)}>
            Show all groups
          </button>
        )}
      </div>
    ),
    filter: () => (
      <div className="base-part">
        <FilterEditor title="All views" filter={model.filters} known={known} onChange={(value) => base.apply([{ kind: 'filters', value }])} />
        <FilterEditor key={`${viewIndex} ${view.name}`} title="This view" filter={view.filters} known={known} onChange={(value) => set('filters', value)} />
      </div>
    ),
    properties: () => <PropertyMenu base={base} known={known} draft={draft} onDraft={setDraft} />,
  }

  return (
    <div ref={bar} className={tight ? 'base-bar is-tight' : 'base-bar'} role="toolbar" aria-label="Base">
      {button('views', view.name, iconOf(view.type), false)}
      {tight ? (
        <>
          {button('filter', 'Filter', null, filtered)}
          <button
            type="button"
            className="btn btn-ghost base-tool"
            aria-label="Search"
            aria-expanded={searching || base.query !== ''}
            onClick={() => {
              if (searching || base.query !== '') base.setQuery('')
              setSearching(!(searching || base.query !== ''))
            }}
          >
            <Icon name="search" size={16} />
          </button>
          {button('display', 'Display', null, view.sort.length > 0 || view.groupBy !== undefined)}
        </>
      ) : (
        <>
          {button('results', count, null, false)}
          <span className="base-space" />
          {button('sort', 'Sort', null, view.sort.length > 0)}
          {button('group', 'Group', null, view.groupBy !== undefined)}
          {button('filter', 'Filter', null, filtered)}
          {button('properties', 'Properties', null, false)}
          {search}
        </>
      )}
      {writable && (
        <button type="button" className="btn btn-primary base-new" aria-label="New" disabled={noNew !== undefined} title={noNew} onClick={() => base.layout.create()}>
          <Icon name="plus" size={14} /> {!tight && 'New'}
        </button>
      )}
      {tight && (searching || base.query !== '') && search}
      {panel && (
        <Panel title={TITLES[panel]} anchor={buttons.current.get(panel) ?? buttons.current.get('display') ?? null} narrow={narrow} onClose={() => onPanel(null)}>
          {panel === 'display' ? (
            <>
              <p className="base-faint">{count}</p>
              {(['sort', 'group', 'properties', 'results'] as const).map((part) => (
                <section key={part} aria-label={TITLES[part]}>
                  <h4>{TITLES[part]}</h4>
                  {parts[part]()}
                </section>
              ))}
            </>
          ) : (
            parts[panel]()
          )}
        </Panel>
      )}
    </div>
  )
}

function Sorting(props: { view: BaseViewModel; known: readonly KnownProperty[]; label(id: string): string; onChange(sort: BaseViewModel['sort']): void }): JSX.Element {
  const { view, known, label, onChange } = props
  const { sort } = view
  const move = (from: number, to: number): void => onChange(moved(sort, from, to))
  const next = known.find(({ id }) => !sort.some(({ property }) => property === id))
  return (
    <div className="base-part">
      {sort.length > 0 && (
        <OrderList label="Sorted by" items={sort} keyOf={({ property }) => property} nameOf={({ property }) => label(property)} onMove={move}>
          {(one, index) => (
            <div className="base-filter-row">
              <PropertySelect
                label="Sort by"
                // Twice by the same says nothing the second time.
                known={known.filter(({ id }) => id === one.property || !sort.some(({ property }) => property === id))}
                value={one.property}
                onChange={(property) => onChange(sort.map((other, at) => (at === index ? { ...other, property } : other)))}
              />
              <DirectionSelect label={`Direction of ${label(one.property)}`} value={one.direction} onChange={(direction) => onChange(sort.map((other, at) => (at === index ? { ...other, direction } : other)))} />
              <button type="button" className="btn btn-ghost base-icon-button" aria-label={`Do not sort by ${label(one.property)}`} onClick={() => onChange(sort.filter((_, at) => at !== index))}>
                <Icon name="close" size={14} />
              </button>
              {sort.length > 1 && <MoveButtons index={index} count={sort.length} onMove={move} />}
            </div>
          )}
        </OrderList>
      )}
      <button type="button" className="btn" disabled={!next} onClick={() => next && onChange([...sort, { property: next.id, direction: 'ASC' }])}>
        <Icon name="plus" size={12} /> Add sort
      </button>
    </div>
  )
}

function Results({ base, name, onLimit }: { base: Base; name: string; onLimit(limit: number | undefined): void }): JSX.Element {
  const { result, view, label } = base.layout
  const [text, setText] = useState(String(view.limit ?? ''))
  const limit = /^\d+$/.test(text.trim()) ? Number(text) : undefined
  const save = (): void => {
    if (text.trim() !== '' && !limit) return
    if (limit !== view.limit) onLimit(limit)
  }
  return (
    <div className="base-part">
      {result.shown < base.all.total && (
        <p className="base-faint">
          {result.shown.toLocaleString('en')} of {base.all.total.toLocaleString('en')} files are shown.
        </p>
      )}
      <label className="base-named">
        <span>Limit results</span>
        <input
          className="input"
          inputMode="numeric"
          placeholder="All"
          aria-invalid={text.trim() !== '' && !limit}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => event.key === 'Enter' && save()}
        />
      </label>
      <div className="base-actions">
        <button type="button" className="btn" onClick={() => void copyView(base)}>
          Copy as a table
        </button>
        <button type="button" className="btn" onClick={() => downloadFile(`${sanitizeFileName(`${name} ${view.name}`)}.csv`, toCsv(result, view.order, label), 'text/csv;charset=utf-8')}>
          Save as CSV
        </button>
      </div>
    </div>
  )
}

