/**
 * SpaceLink — the right sidebar shell.
 *
 * Views of the note the workspace is currently showing — its backlinks, its
 * outline, its local graph, its properties, and those of the packs — behind one
 * tab strip, plus the drag handle that sets the sidebar width and the button
 * that folds it away.
 *
 * The shell follows the *active* pane rather than taking a path prop: the user
 * moves between panes constantly and the sidebar should always describe what
 * they are looking at. When that is nothing (a graph tab, an empty pane) the
 * body says so instead of rendering an empty panel.
 *
 * `App` owns the `.right-sidebar` element and its width; this component owns
 * everything inside it.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { useAppStore } from '../state/store'
import { BacklinksPanel } from './BacklinksPanel'
import { ContextMenu } from './ContextMenu'
import { Guard } from './Guard'
import { GraphView, NoteInfo, OutlinePanel } from './lazy'
import { Icon } from './Icon'
import { packs, usePackPanels } from './packs'
import { useContextMenu } from './useContextMenu'

/** Matches the clamp in `setRightSidebarWidth`, so the handle reports honest bounds. */
const MIN_WIDTH = 220
const MAX_WIDTH = 560
const DEFAULT_WIDTH = 300
/** Width change per arrow-key press. */
const KEY_STEP = 16

const TAB_KEY = 'spacelink.rightSidebarTab'

/** One of `TABS`, or the `id` of a tab of a pack. */
export type RightSidebarTab = 'backlinks' | 'outline' | 'info' | 'graph' | (string & {})

const TABS: readonly { id: RightSidebarTab; label: string }[] = [
  { id: 'backlinks', label: 'Backlinks' },
  { id: 'outline', label: 'Outline' },
  { id: 'graph', label: 'Local graph' },
  { id: 'info', label: 'Info' },
]

export function loadRightSidebarTab(): RightSidebarTab {
  try {
    const stored = localStorage.getItem(TAB_KEY)
    const known = [...TABS, ...packs.flatMap((pack) => pack.sidebar ?? [])]
    if (stored !== null && known.some((tab) => tab.id === stored)) return stored
  } catch {
    /* private mode / storage disabled — start on backlinks */
  }
  return 'backlinks'
}

/** Fetches what the sidebar begins with, while the vault opens: it is on the first screen then. */
export function prefetchRightSidebar(): void {
  const view = { outline: OutlinePanel, info: NoteInfo, graph: GraphView }[loadRightSidebarTab() as string]
  if (view && useAppStore.getState().rightSidebarOpen) void view.prefetch()
}

function saveRightSidebarTab(tab: RightSidebarTab): void {
  try {
    localStorage.setItem(TAB_KEY, tab)
  } catch {
    /* private mode / quota — the choice just does not survive the reload */
  }
}

/** Mounted sidebars, so a tab can be selected from outside React. */
const tabListeners = new Set<(tab: RightSidebarTab) => void>()

/**
 * Show one of the sidebar's tabs, unfolding the sidebar when it is closed.
 * `nav:local-graph` is the caller.
 *
 * The choice is persisted *before* the sidebar is opened, so the instance
 * `toggleRightSidebar` is about to mount reads the right tab out of storage;
 * a sidebar that is already on screen is told directly.
 */
export function openRightSidebarTab(next: RightSidebarTab): void {
  saveRightSidebarTab(next)
  useAppStore.getState().toggleRightSidebar(true)
  for (const listener of [...tabListeners]) listener(next)
}

/** Out of sight and out of the way, but still as wide as it is. */
const AWAY = { position: 'absolute', visibility: 'hidden' } as const

/** The tabs of a strip of this width that are shown: the first ones, and always the chosen one. */
function fitting({ room, more, widths }: Sizes, chosen: number): boolean[] {
  const all = widths.reduce((sum, width) => sum + width, 0)
  if (all <= room) return widths.map(() => true)
  let left = room - more - (widths[chosen] ?? 0)
  return widths.map((width, nth) => {
    if (nth === chosen) return true
    left = left >= width ? left - width : -1
    return left >= 0
  })
}

interface Sizes {
  room: number
  /** The button for the others. */
  more: number
  widths: number[]
}

interface Drag {
  startX: number
  startWidth: number
}

export function RightSidebar(): JSX.Element {
  const panes = useAppStore((state) => state.panes)
  const activePaneId = useAppStore((state) => state.activePaneId)
  const width = useAppStore((state) => state.rightSidebarWidth)
  const toggleRightSidebar = useAppStore((state) => state.toggleRightSidebar)

  const [chosen, setTab] = useState<RightSidebarTab>(loadRightSidebarTab)
  const added = usePackPanels()
  const tabs = [...TABS, ...added]
  // A tab that is not there for this vault is still the one to show in the next.
  const tab = tabs.some((entry) => entry.id === chosen) ? chosen : 'backlinks'
  const more = added.find((panel) => panel.id === tab)
  const Added = more?.view
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<Drag | null>(null)
  const tablistRef = useRef<HTMLDivElement | null>(null)
  const stripRef = useRef<HTMLDivElement | null>(null)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  const [sizes, setSizes] = useState<Sizes>({ room: 0, more: 0, widths: [] })
  const { menu, open: openMenu, close: closeMenu } = useContextMenu()

  useEffect(() => {
    const listener = (next: RightSidebarTab): void => setTab(next)
    tabListeners.add(listener)
    return () => {
      tabListeners.delete(listener)
    }
  }, [])

  const names = tabs.map((entry) => entry.id).join(' ')
  useLayoutEffect(() => {
    const buttons = [...tablistRef.current!.querySelectorAll<HTMLElement>('[role="tab"]')]
    const look = (): void => {
      const now = {
        room: stripRef.current!.offsetWidth,
        more: moreRef.current!.offsetWidth,
        widths: buttons.map((button) => button.offsetWidth),
      }
      setSizes((before) => (JSON.stringify(before) === JSON.stringify(now) ? before : now))
    }
    look()
    if (typeof ResizeObserver !== 'function') return undefined
    // The tabs as well: they grow with the size of the text.
    const observer = new ResizeObserver(look)
    for (const one of [stripRef.current!, ...buttons]) observer.observe(one)
    return () => observer.disconnect()
  }, [names])
  const shown = fitting(sizes, tabs.findIndex((entry) => entry.id === tab))
  const away = tabs.filter((_, nth) => shown[nth] === false)

  // The listeners live on the window so the pointer may leave the thin handle
  // (it always does) without the drag stopping.
  useEffect(() => {
    if (!dragging) return undefined
    const onMove = (event: MouseEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      // The handle sits on the sidebar's left edge: dragging left widens it.
      useAppStore.getState().setRightSidebarWidth(drag.startWidth - (event.clientX - drag.startX))
    }
    const onUp = (): void => {
      dragRef.current = null
      setDragging(false)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [dragging])

  const startDrag = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    dragRef.current = { startX: event.clientX, startWidth: width }
    setDragging(true)
  }

  const onResizerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const setWidth = useAppStore.getState().setRightSidebarWidth
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      setWidth(width + KEY_STEP)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      setWidth(width - KEY_STEP)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setWidth(MAX_WIDTH)
    } else if (event.key === 'End') {
      event.preventDefault()
      setWidth(MIN_WIDTH)
    }
  }

  const selectTab = useCallback((next: RightSidebarTab): void => {
    setTab(next)
    saveRightSidebarTab(next)
  }, [])

  /**
   * The APG tablist pattern: arrows and Home/End move selection *and* focus
   * together. Only the selected tab is a tab stop, so leaving focus behind
   * would strand it on a button that no longer answers the next arrow.
   */
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, position: number): void => {
    const next =
      event.key === 'ArrowRight'
        ? (position + 1) % tabs.length
        : event.key === 'ArrowLeft'
          ? (position - 1 + tabs.length) % tabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : null
    if (next === null) return
    event.preventDefault()
    goTo(tabs[next]!.id)
  }

  /** Drawn first: a tab from behind "more" cannot have the focus before it is there. */
  const goTo = (next: RightSidebarTab): void => {
    flushSync(() => selectTab(next))
    tablistRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
  }

  const pane = panes.find((candidate) => candidate.id === activePaneId) ?? panes[0]
  const activeTab = pane?.tabs.find((candidate) => candidate.id === pane.activeTabId) ?? null
  const path = activeTab && activeTab.kind === 'note' ? activeTab.path : null
  const label = tabs.find((candidate) => candidate.id === tab)?.label ?? 'Backlinks'

  return (
    <>
      <div className="sidebar-header right-sidebar-header">
        <div className="right-sidebar-strip" ref={stripRef}>
          <div className="right-sidebar-tabs" role="tablist" aria-label="Note panels" ref={tablistRef}>
            {tabs.map((entry, position) => (
              <button
                type="button"
                role="tab"
                key={entry.id}
                className={entry.id === tab ? 'right-sidebar-tab is-active' : 'right-sidebar-tab'}
                style={shown[position] === false ? AWAY : undefined}
                aria-selected={entry.id === tab}
                tabIndex={entry.id === tab ? 0 : -1}
                onClick={() => selectTab(entry.id)}
                onKeyDown={(event) => onTabKeyDown(event, position)}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="right-sidebar-tab"
            style={away.length === 0 ? AWAY : undefined}
            ref={moreRef}
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            aria-label={`${away.length} more ${away.length === 1 ? 'panel' : 'panels'}`}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect()
              const items = away.map(({ id, label }) => ({ id, label, onSelect: () => goTo(id) }))
              openMenu({ clientX: box.left, clientY: box.bottom }, items)
            }}
          >
            {away.length} more
          </button>
        </div>
        <div className="sidebar-actions">
          <button
            type="button"
            aria-label="Collapse right sidebar"
            title="Collapse right sidebar"
            onClick={() => toggleRightSidebar(false)}
          >
            <Icon name="arrow-right" size={16} />
          </button>
        </div>
      </div>

      <ContextMenu menu={menu} onClose={closeMenu} label="More panels" />

      <div className="right-sidebar-body sidebar-body" role="tabpanel" aria-label={label}>
        <Guard of={`${tab} ${path}`}>
          {Added && (path !== null || (more?.onCanvas && activeTab?.kind === 'canvas')) ? (
            <Added />
          ) : path === null ? (
            <div className="empty-state">
              <p>No note open.</p>
              <p>Open a note to see its backlinks, outline, local graph and properties.</p>
            </div>
          ) : tab === 'backlinks' ? (
            <BacklinksPanel path={path} />
          ) : tab === 'outline' ? (
            <OutlinePanel path={path} />
          ) : tab === 'graph' ? (
            <GraphView local focusPath={path} compact />
          ) : (
            <NoteInfo path={path} />
          )}
        </Guard>
      </div>

      <div
        className={dragging ? 'sidebar-resizer is-dragging' : 'sidebar-resizer'}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize right sidebar"
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        tabIndex={0}
        onMouseDown={startDrag}
        onKeyDown={onResizerKeyDown}
        onDoubleClick={() => useAppStore.getState().setRightSidebarWidth(DEFAULT_WIDTH)}
      />
    </>
  )
}

export default RightSidebar
