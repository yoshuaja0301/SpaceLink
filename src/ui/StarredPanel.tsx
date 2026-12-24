/**
 * SpaceLink — starred notes, bookmarks and recent files. The stars are of this
 * browser, and the bookmarks are a note of the vault (`BookmarksSection`).
 *
 * The store owns *which* notes are starred (`starred`, persisted for each
 * vault); it has no action for re-ordering them, so the order the user drags
 * into lives here, in a list of its own kept the same way. Keeping it separate
 * means a note starred from anywhere else in the app still shows up — it simply
 * lands at the end of the list until it is dragged somewhere.
 *
 * Underneath sits the recently-opened list, which is pure store state and needs
 * no persistence of its own.
 */
import type { DragEvent as ReactDragEvent, JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useCallback, useMemo, useState } from 'react'

import type { NotePath } from '../types'
import { loadVaultList, saveVaultList } from '../core/vaultLists'
import type { VaultNames } from '../core/vaultLists'
import { basename, useAppStore } from '../state/store'
import { Guard } from './Guard'
import { Icon } from './Icon'
import { fetched } from './lazy'

const BookmarksSection = fetched<object>(null, async () => ({
  default: (await import('./findingParts')).BookmarksSection,
}))

/** How many entries the "Recent files" section shows. */
export const RECENT_LIMIT = 15

/* ------------------------------------------------------------------ *
 * Ordering
 * ------------------------------------------------------------------ */

export function loadStarredOrder(vault: VaultNames = []): NotePath[] {
  return loadVaultList('starredOrder', vault)
}

/**
 * Apply the remembered order to the store's starred list.
 *
 * Paths the user has never dragged have no rank and keep their store order at
 * the end of the list; ranks for notes that are no longer starred are ignored.
 * `Array.prototype.sort` is stable, so equal ranks preserve that order exactly.
 */
export function orderStarred(starred: readonly NotePath[], order: readonly NotePath[]): NotePath[] {
  const rank = new Map<NotePath, number>()
  order.forEach((path, at) => {
    if (!rank.has(path)) rank.set(path, at)
  })
  return [...starred].sort((a, b) => {
    const ra = rank.get(a)
    const rb = rank.get(b)
    if (ra === undefined && rb === undefined) return 0
    if (ra === undefined) return 1
    if (rb === undefined) return -1
    return ra - rb
  })
}

/** Move `from` to sit at index `to`, the way a drag-and-drop reorder reads. */
export function moveStarred(list: readonly NotePath[], from: number, to: number): NotePath[] {
  const next = [...list]
  if (from < 0 || from >= next.length) return next
  const moved = next.splice(from, 1)[0]
  if (moved === undefined) return next
  next.splice(Math.max(0, Math.min(to, next.length)), 0, moved)
  return next
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function classes(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

/* ------------------------------------------------------------------ *
 * Component
 * ------------------------------------------------------------------ */

export function StarredPanel(): JSX.Element {
  const notes = useAppStore((s) => s.notes)
  const starred = useAppStore((s) => s.starred)
  const recent = useAppStore((s) => s.recent)
  const openPath = useAppStore((s) => s.openPath)
  const toggleStar = useAppStore((s) => s.toggleStar)
  const setHoveredPath = useAppStore((s) => s.setHoveredPath)

  const listsOf = useAppStore((s) => s.listsOf)

  const [order, setOrder] = useState<NotePath[]>(() => loadStarredOrder(listsOf))
  // Another vault was opened with the panel on the screen: its order, not the
  // last one's, which the next drag would have saved as its own.
  const [orderOf, setOrderOf] = useState(listsOf)
  if (orderOf !== listsOf) {
    setOrderOf(listsOf)
    if (orderOf[0] !== listsOf[0]) setOrder(loadStarredOrder(listsOf))
  }
  const [dragPath, setDragPath] = useState<NotePath | null>(null)
  const [dropTarget, setDropTarget] = useState<NotePath | null>(null)

  const ordered = useMemo(() => orderStarred(starred, order), [starred, order])
  // Not named: a note that is gone here may have been hidden from this reader.
  const here = ordered.filter((path) => notes.has(path))
  const away = ordered.filter((path) => !notes.has(path))
  const recentPaths = useMemo(() => recent.slice(0, RECENT_LIMIT), [recent])

  /** Title as the note itself calls it, falling back to the file name. */
  const titleOf = useCallback(
    (path: NotePath): string => notes.get(path)?.parsed.title || basename(path),
    [notes],
  )

  /* -- reordering ---------------------------------------------------- */

  const commitOrder = useCallback((next: NotePath[]): void => {
    setOrder(next)
    saveVaultList('starredOrder', listsOf, next)
  }, [listsOf])

  const handleDragStart = useCallback((event: ReactDragEvent<HTMLDivElement>, path: NotePath): void => {
    event.dataTransfer?.setData('text/plain', path)
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
    setDragPath(path)
  }, [])

  const handleDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, path: NotePath): void => {
      if (!dragPath || dragPath === path) return
      // Only a prevented dragover marks a valid drop zone.
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      setDropTarget(path)
    },
    [dragPath],
  )

  const handleDragEnd = useCallback((): void => {
    setDragPath(null)
    setDropTarget(null)
  }, [])

  const handleDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, path: NotePath): void => {
      event.preventDefault()
      event.stopPropagation()
      const source = dragPath ?? event.dataTransfer?.getData('text/plain') ?? null
      setDragPath(null)
      setDropTarget(null)
      if (!source || source === path) return
      const from = ordered.indexOf(source)
      const to = ordered.indexOf(path)
      if (from === -1 || to === -1) return
      commitOrder(moveStarred(ordered, from, to))
    },
    [commitOrder, dragPath, ordered],
  )

  /* -- opening ------------------------------------------------------- */

  const open = useCallback(
    (path: NotePath): void => {
      if (notes.has(path)) openPath(path)
    },
    [notes, openPath],
  )

  /**
   * The row is the flex container the whole layout hangs off (`.nav-item`) and
   * it holds the star toggle, so it carries the button contract itself rather
   * than wrapping its label in a nested control. Keys pressed on the star
   * button are its own business and are left alone.
   */
  const onRowKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>, path: NotePath): void => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      if (event.target !== event.currentTarget) return
      event.preventDefault()
      open(path)
    },
    [open],
  )

  /* -- render -------------------------------------------------------- */

  const renderStarred = (path: NotePath): JSX.Element => {
    return (
      <div
        key={path}
        className={classes(
          'nav-item',
          'starred-item',
          dragPath === path && 'is-dragging',
          dropTarget === path && 'is-drop-target',
        )}
        role="button"
        tabIndex={0}
        draggable
        title={path}
        onClick={() => open(path)}
        onKeyDown={(event) => onRowKeyDown(event, path)}
        onMouseEnter={() => setHoveredPath(path)}
        onMouseLeave={() => setHoveredPath(null)}
        onDragStart={(event) => handleDragStart(event, path)}
        onDragEnd={handleDragEnd}
        onDragOver={(event) => handleDragOver(event, path)}
        onDrop={(event) => handleDrop(event, path)}
      >
        <Icon name="file" size={14} />
        <span className="nav-item-title">{titleOf(path)}</span>
        <button
          type="button"
          className="starred-toggle"
          aria-label={`Unstar ${titleOf(path)}`}
          title="Unstar"
          onClick={(event) => {
            event.stopPropagation()
            toggleStar(path)
          }}
        >
          <Icon name="star" size={14} />
        </button>
      </div>
    )
  }

  const renderRecent = (path: NotePath): JSX.Element => {
    const isStarred = starred.includes(path)
    return (
      <div
        key={path}
        className={classes('nav-item', 'recent-item', !notes.has(path) && 'is-missing')}
        role="button"
        tabIndex={0}
        aria-disabled={notes.has(path) ? undefined : true}
        title={path}
        onClick={() => open(path)}
        onKeyDown={(event) => onRowKeyDown(event, path)}
        onMouseEnter={() => setHoveredPath(path)}
        onMouseLeave={() => setHoveredPath(null)}
      >
        <Icon name="file" size={14} />
        <span className="nav-item-title">{titleOf(path)}</span>
        <button
          type="button"
          className={classes('starred-toggle', isStarred && 'is-starred')}
          aria-label={isStarred ? `Unstar ${titleOf(path)}` : `Star ${titleOf(path)}`}
          title={isStarred ? 'Unstar' : 'Star'}
          onClick={(event) => {
            event.stopPropagation()
            toggleStar(path)
          }}
        >
          <Icon name="star" size={14} />
        </button>
      </div>
    )
  }

  return (
    <div className="starred-panel">
      <div className="sidebar-header">
        <div className="sidebar-title">Starred and bookmarks</div>
      </div>

      <div className="sidebar-body">
        <div className="panel-header">
          <span>Starred</span>
          <span className="nav-file-count">{here.length}</span>
        </div>
        {ordered.length === 0 ? (
          <div className="empty-state">
            <p>Nothing starred yet.</p>
            <p>
              Right-click a file in the explorer and choose <strong>Star</strong>, or press <kbd>Ctrl</kbd>+
              <kbd>Shift</kbd>+<kbd>S</kbd> while a note is open.
            </p>
          </div>
        ) : here.length > 0 && (
          <div className="starred-list" role="group" aria-label="Starred notes">
            {here.map(renderStarred)}
          </div>
        )}
        {away.length > 0 && (
          <div className="finding-actions">
            <p className="finding-note">
              {away.length === 1 ? '1 starred note is' : `${away.length} starred notes are`} not in this vault now.
            </p>
            <button type="button" className="btn btn-ghost" onClick={() => away.forEach(toggleStar)}>
              Unstar {away.length === 1 ? 'it' : 'them'}
            </button>
          </div>
        )}

        <Guard quiet>
          <BookmarksSection />
        </Guard>

        <div className="panel starred-recent">
          <div className="panel-header">
            <span>Recent files</span>
            <span className="nav-file-count">{recentPaths.length}</span>
          </div>
          <div className="panel-body">
            {recentPaths.length === 0 ? (
              <div className="empty-state">
                <p>Notes you open show up here.</p>
              </div>
            ) : (
              <div className="recent-list" role="group" aria-label="Recent files">
                {recentPaths.map(renderRecent)}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default StarredPanel
