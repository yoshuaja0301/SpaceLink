/**
 * SpaceLink — the properties of all notes, below the tags: what they are
 * called, what is in them, and in how many notes. From here one gets another
 * name everywhere.
 */
import type { JSX } from 'react'
import { useMemo, useRef, useState } from 'react'

import { listProperties, sortProperties } from '../core/properties'
import type { PropertyKind, PropertyOrder, PropertyUse } from '../core/properties'
import { propertyQuery } from '../core/search/engine'
import { plainName, useAppStore } from '../state/store'
import { searchFor } from './appLinks'
import { Section, ShowMore } from './BacklinksPanel'
import { ContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { askToRenameProperty, putRenameAway, undoPropertyRename, usePropertyRename } from './renameProperty'
import { useContextMenu } from './useContextMenu'
import type { ContextMenuItem } from './useContextMenu'
import { useRested } from './useRested'

const KEPT = 'spacelink.propertiesList'
const SHOWN = 100
const STEP = 200

const KINDS: Record<PropertyKind, { sign: string; name: string }> = {
  text: { sign: 'Aa', name: 'text' },
  number: { sign: '12', name: 'numbers' },
  date: { sign: '', name: 'dates' },
  checkbox: { sign: '', name: 'yes or no' },
  list: { sign: '', name: 'lists' },
}

interface Kept {
  order: PropertyOrder
  collapsed: boolean
}

function loadKept(): Kept {
  try {
    const stored = JSON.parse(localStorage.getItem(KEPT) ?? '{}') as Partial<Kept> | null
    return { order: stored?.order === 'count' ? 'count' : 'name', collapsed: stored?.collapsed === true }
  } catch {
    return { order: 'name', collapsed: false }
  }
}

function KindSign({ kind }: { kind: PropertyKind }): JSX.Element {
  return (
    <span className="finding-kind" aria-hidden="true">
      {kind === 'date' ? (
        <Icon name="calendar" size={13} />
      ) : kind === 'checkbox' ? (
        <Icon name="check" size={13} />
      ) : kind === 'list' ? (
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M6 4h8M6 8h8M6 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01" />
        </svg>
      ) : (
        KINDS[kind].sign
      )}
    </span>
  )
}

interface RenameNoticeProps {
  /** What it is called, as it is shown: `status`, `#work`. */
  from: string
  to: string
  state: 'working' | 'done' | 'undone'
  at: number
  all: number
  said: string
  /** Finds the notes that were not reached; null when there are none, or the search cannot ask for them. */
  rest: string | null
  onUndo: () => void
  onDismiss: () => void
}

/** How a rename goes, and what came of it, until it is put away. */
export function RenameNotice({ from, to, state, at, all, said, rest, onUndo, onDismiss }: RenameNoticeProps): JSX.Element {
  return (
    <div className="finding-notice">
      <p role="status">{state === 'working' ? `Renaming "${from}" to "${to}"…` : said}</p>
      {state === 'working' ? (
        <progress max={all} value={at} aria-label="Notes done" />
      ) : (
        <div className="finding-actions">
          {rest !== null && (
            <button type="button" className="btn" onClick={() => searchFor(rest)}>
              Show them
            </button>
          )}
          {state === 'done' && (
            <button type="button" className="btn" onClick={onUndo}>
              Undo
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}

function PropertyList({ order }: { order: PropertyOrder }): JSX.Element {
  const live = useAppStore((state) => state.notes)
  const epoch = useAppStore((state) => state.vaultEpoch)
  const writable = useAppStore((state) => state.adapter?.writable === true)
  const notes = useRested(live, epoch)
  const { menu, open: openMenu, close } = useContextMenu()
  const [shown, setShown] = useState(SHOWN)
  /** The one whose notes of another kind are listed. */
  const [odd, setOdd] = useState<string | null>(null)
  const opener = useRef<HTMLElement | null>(null)

  const all = useMemo(() => listProperties(notes), [notes])
  const properties = useMemo(() => sortProperties(all, order), [all, order])
  if (properties.length === 0) {
    return (
      <div className="empty-state">
        <p>No note has a property yet.</p>
      </div>
    )
  }

  const copy = async (name: string): Promise<void> => {
    const { pushToast } = useAppStore.getState()
    try {
      await navigator.clipboard.writeText(name)
      pushToast(`Copied "${name}".`, 'success')
    } catch {
      pushToast('This browser did not allow copying.', 'error')
    }
    opener.current?.focus()
  }

  const menuOf = ({ name, kind, others }: PropertyUse): ContextMenuItem[] => [
    {
      id: 'rename',
      label: 'Rename everywhere…',
      icon: 'edit',
      ...(!writable && { disabled: true, title: 'This vault is read-only.' }),
      onSelect: () => {
        // The question gives the focus back to where it was.
        opener.current?.focus()
        void askToRenameProperty(name)
      },
    },
    { id: 'copy', label: 'Copy name', icon: 'copy', onSelect: () => void copy(name) },
    {
      id: 'odd',
      label: odd === name ? 'Hide notes where it is a different kind' : 'Find notes where it is a different kind',
      icon: 'search',
      ...(others.length === 0 && { disabled: true, title: `It holds ${KINDS[kind].name} in every note.` }),
      onSelect: () => {
        setOdd(odd === name ? null : name)
        opener.current?.focus()
      },
    },
  ]

  const openMenuOf = (event: { currentTarget: Element; clientX: number; clientY: number }, property: PropertyUse): void => {
    const row = event.currentTarget.closest('.finding-row') ?? event.currentTarget
    opener.current = row.querySelector<HTMLElement>('.finding-more')
    const box = event.currentTarget.getBoundingClientRect()
    const byKey = event.clientX === 0 && event.clientY === 0
    openMenu({ clientX: byKey ? box.left : event.clientX, clientY: byKey ? box.bottom : event.clientY }, menuOf(property))
  }

  return (
    <>
      <ul role="list" className="finding-list" aria-label="Properties">
        {properties.slice(0, shown).map((property) => {
          const { name, count, kind, others } = property
          const query = propertyQuery(name)
          return (
            <li key={name}>
              <div
                className="finding-row"
                onContextMenu={(event) => {
                  event.preventDefault()
                  openMenuOf(event, property)
                }}
              >
                <button
                  type="button"
                  className="nav-item"
                  disabled={query === null}
                  title={query === null ? 'The search cannot ask for this name.' : `${name}: ${KINDS[kind].name}`}
                  aria-label={`${name}, ${KINDS[kind].name}, in ${count} note${count === 1 ? '' : 's'}`}
                  onClick={() => query !== null && searchFor(query)}
                >
                  <KindSign kind={kind} />
                  <span className="nav-item-title">{name}</span>
                  <span className="tag-count">{count}</span>
                </button>
                <button
                  type="button"
                  className="finding-more"
                  aria-haspopup="menu"
                  aria-label={`More for ${name}`}
                  title="More"
                  onClick={(event) => openMenuOf(event, property)}
                >
                  <Icon name="more" size={14} />
                </button>
              </div>
              {odd === name && others.length > 0 && (
                <ul role="list" className="finding-inner" aria-label={`Notes where ${name} does not hold ${KINDS[kind].name}`}>
                  {others.slice(0, SHOWN).map((path) => (
                    <li key={path}>
                      <button
                        type="button"
                        className="nav-item"
                        title={path}
                        data-preview={path}
                        onClick={() => useAppStore.getState().openPath(path)}
                      >
                        <Icon name="file" size={13} />
                        <span className="nav-item-title">{notes.get(path)?.parsed.title || plainName(path)}</span>
                      </button>
                    </li>
                  ))}
                  {others.length > SHOWN && <li className="finding-note">{`and ${(others.length - SHOWN).toLocaleString('en')} more`}</li>}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
      <ShowMore total={properties.length} showing={shown} onClick={() => setShown(shown + STEP)} />
      <ContextMenu menu={menu} onClose={close} label="Property" />
    </>
  )
}

export function PropertiesSection(): JSX.Element {
  const [kept, setKept] = useState(loadKept)
  const rename = usePropertyRename()

  const keep = (change: Partial<Kept>): void => {
    const next = { ...kept, ...change }
    setKept(next)
    try {
      localStorage.setItem(KEPT, JSON.stringify(next))
    } catch {
      /* private mode: as it was, next time */
    }
  }

  return (
    <div className="finding-section">
      <Section title="All properties" collapsed={kept.collapsed} onToggle={() => keep({ collapsed: !kept.collapsed })}>
        {!kept.collapsed && (
          <>
            {rename && (
              <RenameNotice
                {...rename}
                // Those that were not reached have the name they had before.
                rest={rename.notAll ? propertyQuery(rename.state === 'undone' ? rename.to : rename.from) : null}
                onUndo={() => void undoPropertyRename()}
                onDismiss={putRenameAway}
              />
            )}
            <label className="finding-order">
              <span>Sort by</span>
              <select className="nav-sort" value={kept.order} onChange={(event) => keep({ order: event.target.value as PropertyOrder })}>
                <option value="name">Name</option>
                <option value="count">Number of notes</option>
              </select>
            </label>
            <PropertyList order={kept.order} />
          </>
        )}
      </Section>
    </div>
  )
}

export default PropertiesSection
