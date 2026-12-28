/**
 * SpaceLink — the bookmarks: a list of links from the bookmarks note, in its
 * groups. Rows are dragged by their grip, by touch as well, and the menu of
 * each does the same without dragging.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { groupBookmark, groupsIn, moveBookmark, readBookmarks, refKey, removeBookmark, stepBookmark } from '../core/bookmarks'
import type { BookmarkItem, BookmarkRef, BookmarkTarget, Edited, Place } from '../core/bookmarks'
import { readAppLink } from '../core/markdown/render'
import { plainName, useAppStore } from '../state/store'
import { editBookmarks, fileOf, openBookmark } from './bookmarking'
import { ContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import type { IconName } from './Icon'
import { bookmarksPath, canBookmark, whyNoBookmarks, bookmarkTab } from './packs/finding'
import { useContextMenu } from './useContextMenu'
import type { ContextMenuItem } from './useContextMenu'

const CLOSED_KEY = 'spacelink.bookmarkGroupsClosed'

function loadClosed(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((key) => typeof key === 'string') : []
  } catch {
    return []
  }
}

function iconOf(target: BookmarkTarget | null, path: string | null): IconName {
  if (target === null) return 'folder'
  if (target.kind === 'app') {
    const open = readAppLink(target.href)?.open
    return open === 'graph' || open === 'brain' ? open : open === 'folder' ? 'table' : 'search'
  }
  if (target.kind !== 'file') return 'link'
  if (path && /\.base$/i.test(path)) return 'base'
  if (path && /\.canvas$/i.test(path)) return 'canvas'
  if (path && /\.(?:png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(path)) return 'image'
  return target.subpath ? 'bookmark' : 'file'
}

/** What a folder bookmark leads to, when nothing is in it any more. */
function isGone(target: BookmarkTarget | null, path: string | null, folders: ReadonlySet<string>): boolean {
  if (target?.kind === 'file') return path === null
  if (target?.kind !== 'app') return false
  const asked = readAppLink(target.href)
  return asked?.open === 'folder' && asked.path !== '' && !folders.has(asked.path)
}

/** Where a row that is dragged would land. */
interface Landing {
  key: string
  where: 'before' | 'after' | 'into'
}

const isInside = (ref: BookmarkRef, group: BookmarkRef): boolean => {
  const inner = [...group.groups, group.source]
  return ref.groups.length >= inner.length && inner.every((name, at) => ref.groups[at] === name)
}

export function BookmarksSection(): JSX.Element {
  const notes = useAppStore((state) => state.notes)
  const index = useAppStore((state) => state.index)
  const attachments = useAppStore((state) => state.attachments)
  const panes = useAppStore((state) => state.panes)
  const activePaneId = useAppStore((state) => state.activePaneId)
  // Read for what they decide below, and so that a change of them is drawn.
  useAppStore((state) => state.adapter)
  useAppStore((state) => state.accessEpoch)
  useAppStore((state) => state.settings.bookmarksNote)
  const { menu, open: openMenu, close: closeMenu } = useContextMenu()
  const list = useRef<HTMLUListElement | null>(null)
  const [closed, setClosed] = useState(loadClosed)
  const [drag, setDrag] = useState<{ key: string; landing: Landing | null } | null>(null)
  const [said, setSaid] = useState('')
  /** The row to go to once it has been moved: another group makes another element of it. */
  const goTo = useRef<string | null>(null)

  const path = bookmarksPath()
  const text = notes.get(path)?.content ?? ''
  const items = useMemo(() => readBookmarks(text), [text])
  const refs = useMemo(() => {
    const all = new Map<string, BookmarkItem>()
    const add = (item: BookmarkItem): void => {
      all.set(refKey(item.ref), item)
      item.items.forEach(add)
    }
    items.forEach(add)
    return all
  }, [items])
  const count = [...refs.values()].filter((item) => item.target !== null).length
  const folders = useMemo(() => {
    const found = new Set<string>()
    for (const file of [...notes.keys(), ...attachments.map((one) => one.path)]) {
      for (let at = file.lastIndexOf('/'); at > 0 && !found.has(file.slice(0, at)); at = file.lastIndexOf('/', at - 1)) found.add(file.slice(0, at))
    }
    return found
  }, [notes, attachments])

  const why = whyNoBookmarks()
  const pane = panes.find(({ id }) => id === activePaneId)
  const tab = pane?.tabs.find(({ id }) => id === pane.activeTabId) ?? null

  useEffect(() => {
    const source = goTo.current
    if (source === null) return
    goTo.current = null
    // Only where the menu left it: whoever went elsewhere meanwhile stays there.
    if (document.activeElement !== document.body && !list.current?.contains(document.activeElement)) return
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-source]') ?? [])]
    rows.find((row) => row.dataset.source === source)?.querySelector<HTMLElement>('.finding-more')?.focus()
  }, [items])

  const change = async (edit: (text: string) => Edited, ref: BookmarkRef, done: string): Promise<void> => {
    goTo.current = ref.source
    if (await editBookmarks(edit)) setSaid(done)
    else goTo.current = null
  }

  const toggle = (key: string): void => {
    const next = closed.includes(key) ? closed.filter((one) => one !== key) : [...closed, key]
    setClosed(next)
    try {
      localStorage.setItem(CLOSED_KEY, JSON.stringify(next.slice(-200)))
    } catch {
      /* private mode: they are open again next time */
    }
  }

  const move = (item: BookmarkItem, place: Place, where: string): Promise<void> =>
    change((now) => moveBookmark(now, item.ref, place), item.ref, `"${item.label}" is now ${where}.`)

  const newGroup = async (item: BookmarkItem): Promise<void> => {
    const name = await useAppStore.getState().askText('New group', '', { inputLabel: 'Name of the group', confirmLabel: 'Move' })
    if (name?.trim()) await change((now) => groupBookmark(now, item.ref, name), item.ref, `"${item.label}" is now in "${name.trim()}".`)
  }

  const groupMenu = (at: { clientX: number; clientY: number }, item: BookmarkItem): void => {
    const own = item.ref.groups.at(-1)
    const groups = groupsIn(items).filter(({ ref }) => refKey(ref) !== refKey(item.ref) && !isInside(ref, item.ref))
    openMenu(at, [
      ...(own === undefined ? [] : [{ id: 'top', label: 'Out of all groups', onSelect: () => void move(item, { into: null }, 'in no group') }]),
      ...groups
        .filter(({ ref }) => !(ref.source === own && ref.groups.length === item.ref.groups.length - 1))
        .map(({ ref, label }) => ({
          id: refKey(ref),
          label,
          icon: 'folder' as const,
          onSelect: () => void move(item, { into: ref }, `in "${label}"`),
        })),
      { id: 'new', label: 'New group…', icon: 'plus' as const, onSelect: () => void newGroup(item) },
    ])
  }

  const menuOf = (item: BookmarkItem, at: { clientX: number; clientY: number }): ContextMenuItem[] => {
    const { target, ref } = item
    const beside = ref.groups.length === 0 ? items : ([...refs.values()].find((one) => one.items.includes(item))?.items ?? [])
    const place = beside.indexOf(item)
    const held = why === null ? {} : { disabled: true, title: why }
    return [
      ...(target?.kind === 'file' && fileOf(target.target) !== null
        ? [
            { id: 'open', label: 'Open', onSelect: () => openBookmark(target) },
            { id: 'tab', label: 'Open in a new tab', onSelect: () => openBookmark(target, true) },
            { id: 'line', label: '', separator: true },
          ]
        : []),
      {
        id: 'up',
        label: 'Move up',
        disabled: place <= 0,
        ...held,
        onSelect: () => void change((now) => stepBookmark(now, ref, -1), ref, `"${item.label}" moved up.`),
      },
      {
        id: 'down',
        label: 'Move down',
        disabled: place === beside.length - 1,
        ...held,
        onSelect: () => void change((now) => stepBookmark(now, ref, 1), ref, `"${item.label}" moved down.`),
      },
      { id: 'group', label: 'Move to group…', icon: 'folder', ...held, onSelect: () => groupMenu(at, item) },
      {
        id: 'remove',
        label: target ? 'Remove bookmark' : 'Remove group, keep what is in it',
        icon: 'trash',
        danger: true,
        ...held,
        onSelect: () => void change((now) => removeBookmark(now, ref), ref, `"${item.label}" was removed.`),
      },
    ]
  }

  /* ---- dragging ---------------------------------------------------------- */

  const landingAt = (y: number, moving: BookmarkItem): Landing | null => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('.finding-row') ?? [])]
    const row = rows.find((one) => y < one.getBoundingClientRect().bottom) ?? rows.at(-1)
    const over = row && refs.get(row.dataset.key!)
    if (!row || !over || over === moving || isInside(over.ref, moving.ref)) return null
    const { top, height } = row.getBoundingClientRect()
    const part = (y - top) / height
    const key = row.dataset.key!
    if (over.target !== null) return { key, where: part < 0.5 ? 'before' : 'after' }
    // Below an open group is in it.
    return { key, where: part < 0.3 ? 'before' : part > 0.7 && closed.includes(key) ? 'after' : 'into' }
  }

  const take = (event: ReactPointerEvent<HTMLElement>, item: BookmarkItem): void => {
    if (event.button !== 0 || why !== null) return
    event.preventDefault()
    const grip = event.currentTarget
    grip.setPointerCapture?.(event.pointerId)
    const key = refKey(item.ref)
    let landing: Landing | null = null
    setDrag({ key, landing })
    const over = (now: PointerEvent): void => {
      landing = landingAt(now.clientY, item)
      setDrag({ key, landing })
    }
    const leave = (now: KeyboardEvent): void => {
      if (now.key === 'Escape') stop()
    }
    const stop = (): void => {
      grip.removeEventListener('pointermove', over)
      grip.removeEventListener('pointerup', drop)
      grip.removeEventListener('pointercancel', stop)
      window.removeEventListener('keydown', leave)
      setDrag(null)
    }
    const drop = (): void => {
      stop()
      const onto = landing && refs.get(landing.key)
      if (!landing || !onto) return
      const place: Place = landing.where === 'into' ? { into: onto.ref } : landing.where === 'before' ? { before: onto.ref } : { after: onto.ref }
      void move(item, place, landing.where === 'into' ? `in "${onto.label}"` : `${landing.where} "${onto.label}"`)
    }
    grip.addEventListener('pointermove', over)
    grip.addEventListener('pointerup', drop)
    grip.addEventListener('pointercancel', stop)
    window.addEventListener('keydown', leave)
  }

  /* ---- rows -------------------------------------------------------------- */

  const openMenuOf = (event: { currentTarget: Element; clientX: number; clientY: number }, item: BookmarkItem): void => {
    // By a key there is no pointer to put it at.
    const box = event.currentTarget.getBoundingClientRect()
    const at = event.clientX === 0 && event.clientY === 0 ? { clientX: box.left, clientY: box.bottom } : { clientX: event.clientX, clientY: event.clientY }
    openMenu(at, menuOf(item, at))
  }

  const onKey = (event: ReactKeyboardEvent, item: BookmarkItem): void => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || why !== null) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.key === 'ArrowUp' ? -1 : 1
    void change((now) => stepBookmark(now, item.ref, step), item.ref, `"${item.label}" moved ${step === 1 ? 'down' : 'up'}.`)
  }

  const draw = (item: BookmarkItem): JSX.Element => {
    const { target, label, ref } = item
    const key = refKey(ref)
    const file = target?.kind === 'file' ? fileOf(target.target, index) : null
    const gone = isGone(target, file, folders)
    const isClosed = closed.includes(key)
    const landing = drag?.landing?.key === key ? `lands-${drag.landing.where}` : ''
    // A note under its own title, as everywhere else, unless the link says another.
    const title =
      target?.kind === 'file' && file && !target.subpath && label === target.target.slice(target.target.lastIndexOf('/') + 1)
        ? notes.get(file)?.parsed.title || plainName(file)
        : label
    const body = (
      <>
        <Icon name={iconOf(target, file)} size={14} />
        <span className="nav-item-title">
          {title}
          {gone && <span className="finding-note finding-below">Not in this vault</span>}
        </span>
      </>
    )
    return (
      <li key={key}>
        <div
          className={['finding-row', drag?.key === key ? 'is-dragged' : '', landing].join(' ').trim()}
          data-key={key}
          data-source={ref.source}
          onContextMenu={(event) => openMenuOf(event, item)}
          onKeyDown={(event) => onKey(event, item)}
        >
          {why === null && (
            // The keyboard has the menu beside it, and Alt with the arrows.
            <span className="finding-grip" aria-hidden="true" title={`Drag ${title}`} onPointerDown={(event) => take(event, item)}>
              <svg width="8" height="14" viewBox="0 0 10 16" fill="currentColor">
                {[3, 8, 13].map((y) => [2.5, 7.5].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.2" />))}
              </svg>
            </span>
          )}
          {target === null ? (
            <button type="button" className="nav-item finding-group" aria-expanded={!isClosed} onClick={() => toggle(key)}>
              <Icon name={isClosed ? 'chevron-right' : 'chevron-down'} size={14} />
              <span className="nav-item-title">{label}</span>
              <span className="tag-count">{item.items.length}</span>
            </button>
          ) : target.kind === 'web' ? (
            <a className="nav-item" href={target.href} target="_blank" rel="noopener noreferrer" title={target.href}>
              {body}
            </a>
          ) : gone || target.kind === 'none' ? (
            <span className={gone ? 'nav-item finding-missing' : 'nav-item finding-plain'} title={gone ? undefined : 'SpaceLink does not open this link'}>
              {body}
            </span>
          ) : (
            <button
              type="button"
              className="nav-item"
              title={file ?? undefined}
              {...(target.kind === 'file' && {
                'data-preview': target.subpath ? `${target.target}#${target.subpath}` : (file ?? undefined),
                'data-preview-from': path,
              })}
              onClick={(event) => openBookmark(target, event.ctrlKey || event.metaKey)}
            >
              {body}
            </button>
          )}
          {gone && (
            <button
              type="button"
              className="btn btn-ghost finding-do"
              aria-label={`Remove the bookmark ${title}`}
              disabled={why !== null}
              title={why ?? undefined}
              onClick={() => void change((now) => removeBookmark(now, ref), ref, `"${title}" was removed.`)}
            >
              Remove
            </button>
          )}
          <button
            type="button"
            className="finding-more"
            aria-haspopup="menu"
            aria-label={`More for ${title}`}
            title="More"
            onClick={(event) => openMenuOf(event, item)}
          >
            <Icon name="more" size={14} />
          </button>
        </div>
        {item.items.length > 0 && !(target === null && isClosed) && (
          <ul role="list" className="finding-inner" aria-label={title}>
            {item.items.map(draw)}
          </ul>
        )}
      </li>
    )
  }

  const hint = why ?? (tab && !canBookmark(tab) ? 'This tab cannot be bookmarked.' : 'Bookmark what is open')
  return (
    <section className="panel finding-section" aria-label="Bookmarks">
      <div className="panel-header">
        <span>Bookmarks</span>
        <span className="nav-file-count">{count}</span>
      </div>
      <div className="finding-actions">
        <button
          type="button"
          className="btn btn-ghost"
          aria-label="Add a bookmark of what is open"
          disabled={!canBookmark(tab)}
          title={hint}
          onClick={() => tab && void bookmarkTab(tab)}
        >
          <Icon name="plus" size={14} />
          <span>Add</span>
        </button>
        {notes.has(path) && (
          <button type="button" className="btn btn-ghost" title={path} onClick={() => useAppStore.getState().openPath(path)}>
            <Icon name="edit" size={14} />
            <span>Edit as a note</span>
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <div className="empty-state">
          <p>No bookmarks yet.</p>
          <p>A bookmark leads to a note, a heading, a folder or a search. They are kept in the note “{plainName(path)}”.</p>
        </div>
      ) : (
        <ul ref={list} role="list" className="finding-list" aria-label="Bookmarks">
          {items.map(draw)}
        </ul>
      )}
      <p className="finding-spoken" role="status">
        {said}
      </p>
      <ContextMenu menu={menu} onClose={closeMenu} label="Bookmark" />
    </section>
  )
}

export default BookmarksSection
