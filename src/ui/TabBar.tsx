/**
 * SpaceLink — the tab strip at the top of a pane.
 *
 * One instance per pane. It owns the tab affordances people expect from an
 * editor: horizontal overflow, middle-click close, drag to reorder (or to move
 * a tab into the other pane), a right-click menu, and the per-pane navigation
 * arrows backed by `paneHistory`.
 *
 * Store reads go through selectors so the strip re-renders when the workspace
 * changes; store *writes* go through `useAppStore.getState()` at call time so a
 * handler never closes over a stale action.
 */
import type {
  DragEvent as ReactDragEvent,
  JSX,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import type { Note, NotePath, Pane, Tab, VaultFile, ViewMode } from '../types'
import { whyNotSplit } from '../core/panes'
import type { PaneSide } from '../core/panes'
import { whyNot } from '../core/vault/access'
import { documentAt, useDirtyDocuments } from '../state/documents'
import { plainName, useAppStore } from '../state/store'
import { ContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import type { ContextMenuItem } from './useContextMenu'
import { useContextMenu } from './useContextMenu'
import { fromPacks, packTab } from './packs'
import { focusPane, leavePane, moveTabBy, nextPane, whyNoSplit } from './packs/panes'
import {
  back,
  canBack,
  canForward,
  canReopen,
  forward,
  getVersion,
  popClosed,
  pushClosed,
  subscribe,
} from './paneHistory'
import { isNarrowViewport } from './useNarrowLayout'

/** The tab being dragged right now, shared by every pane's strip. */
interface TabDrag {
  paneId: string
  tabId: string
}

/**
 * Drag state lives at module scope because the drop target needs it during
 * `dragover`, where the browser deliberately makes `dataTransfer.getData`
 * return an empty string. The DataTransfer payload is still set, so dragging a
 * tab into another application yields the note path.
 */
let activeDrag: TabDrag | null = null
const dragListeners = new Set<() => void>()

function setTabDrag(drag: TabDrag | null): void {
  activeDrag = drag
  for (const listener of [...dragListeners]) listener()
}

/** The tab that is being dragged, for whatever it can be dropped on. */
export const useTabDrag = (): TabDrag | null =>
  useSyncExternalStore((listener) => {
    dragListeners.add(listener)
    return () => dragListeners.delete(listener)
  }, () => activeDrag)

/** Said by whoever took the tab: one that has moved is a new element, and its own drag never ends. */
export const endTabDrag = (): void => setTabDrag(null)

let blankSeq = 0

/** Human-readable label for a tab. */
export function tabTitle(tab: Tab, notes: Map<NotePath, Note>): string {
  const added = packTab(tab.kind)
  try {
    if (added) return added.title(tab)
  } catch (error) {
    // The strip that holds every other tab is not lost over the name of one.
    console.error(error)
  }
  if (tab.kind === 'graph') return 'Graph'
  if (tab.kind === 'search') return 'Search'
  if (tab.kind === 'table') return tab.path === '' ? 'All notes' : (tab.path?.split('/').pop() ?? 'Table')
  if (!tab.path) return 'New tab'
  return notes.get(tab.path)?.parsed.title || plainName(tab.path)
}

/**
 * Append an empty note tab to a pane and focus it.
 *
 * The store has no "new blank tab" action — the only blank tab it creates is
 * the placeholder left behind when the last tab of the last pane closes — so
 * the tab is built here in exactly the shape the store uses. Workspace routes
 * a pathless note tab to its empty state, which is what the user sees.
 */
export function openBlankTab(paneId: string): void {
  const tab: Tab = {
    id: `tab-new-${(blankSeq += 1).toString(36)}-${Date.now().toString(36)}`,
    kind: 'note',
    path: null,
    mode: 'edit',
    pinned: false,
  }
  useAppStore.setState((state) => ({
    activePaneId: paneId,
    panes: state.panes.map((pane) =>
      pane.id === paneId ? { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id } : pane,
    ),
  }))
}

/** A tab that shows a file of the vault which is not a note. */
export function isFileTab(tab: Tab): boolean {
  return tab.kind === 'base' || tab.kind === 'canvas' || tab.kind === 'file'
}

/**
 * A closed tab can only come back when what it showed still exists — a note
 * deleted while its tab was closed must not be resurrected as an empty buffer.
 */
export function isReopenable(
  tab: Tab,
  notes: Map<NotePath, Note>,
  attachments: readonly VaultFile[] = useAppStore.getState().attachments,
): boolean {
  if (isFileTab(tab)) {
    // What was typed in it may still be unsaved while the file itself is gone.
    return tab.path !== null && (attachments.some((file) => file.path === tab.path) || documentAt(tab.path)?.dirty === true)
  }
  // A blank placeholder is nothing to bring back.
  return tab.kind !== 'note' || (tab.path !== null && notes.has(tab.path))
}

/**
 * Reopen the most recently closed tab in `paneId`, skipping any whose file has
 * since been deleted. Both the tab menu and the `nav:reopen-tab` command come
 * through here, so there is exactly one closed-tab stack.
 */
export function reopenClosedTab(paneId: string): void {
  const store = useAppStore.getState()
  const tab = popClosed((candidate) => isReopenable(candidate, store.notes))
  if (!tab) return
  // A table's `path` is the folder it showed, so reopening it is that folder
  // again rather than a fresh empty one.
  if (tab.kind === 'table') store.openTable(tab.path ?? '', { paneId })
  // As the view it was, or as text: a base remembers which in its mode.
  else if (isFileTab(tab) && tab.path) {
    store.openFile(tab.path, { paneId, newTab: true, ...(tab.subpath === undefined ? {} : { subpath: tab.subpath }) })
    if (tab.mode !== 'preview') useAppStore.getState().setViewMode(tab.mode)
  }
  else if (tab.kind !== 'note') store.openView(tab.kind, { paneId })
  else if (tab.path) store.openPath(tab.path, { paneId, newTab: true, mode: tab.mode })
  else openBlankTab(paneId)
}

/** Close these tabs of a pane, except pinned ones, and keep them to be reopened. */
export function closeTabs(paneId: string, tabs: readonly Tab[]): void {
  for (const tab of tabs) {
    if (tab.pinned) continue // pinned against every way of closing
    // A blank one brought back would hand back nothing, in front of the note that was closed.
    if (tab.kind !== 'note' || tab.path) pushClosed(tab)
    useAppStore.getState().closeTab(paneId, tab.id)
  }
  // What had the focus may have gone with it: then it goes on in the pane that is used now.
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return
    const { activePaneId } = useAppStore.getState()
    if (!isNarrowViewport()) return focusPane(activePaneId)
    // On its tab: in the note a phone brings its keyboard up.
    document.querySelector<HTMLElement>(`[data-pane-id="${activePaneId}"] [role="tab"][aria-selected="true"]`)?.focus()
  })
}

/**
 * How much has to go from a bar this wide, so that the tabs keep their names: 1
 * is the way back and the split, 2 the views as well. What goes is in "More
 * options". In a narrow window, where there is no split, the buttons are bigger.
 */
export function tightnessOf(width: number, hasNextPane: boolean, isNarrow: boolean): 0 | 1 | 2 {
  if (!isNarrow) return width < 370 ? 1 : 0
  const room = width - (hasNextPane ? 5 : 4) * 40
  return room - 80 >= 180 ? 0 : room >= 130 ? 1 : 2
}

const MODES: { mode: ViewMode; icon: 'edit' | 'columns' | 'eye'; label: string }[] = [
  { mode: 'edit', icon: 'edit', label: 'Edit' },
  { mode: 'split', icon: 'columns', label: 'Split' },
  { mode: 'preview', icon: 'eye', label: 'Preview' },
]

/**
 * Which slot a drop lands in: before this tab (`index`) or after it
 * (`index + 1`). Past the midpoint means "after". An unmeasurable tab — a
 * zero-width rect, or a pointer position the browser did not report, both of
 * which happen in jsdom — falls back to "before".
 */
export function dropSlotFor(index: number, clientX: number, rect: { left: number; width: number } | null): number {
  if (!rect || rect.width <= 0 || !Number.isFinite(clientX)) return index
  return clientX - rect.left > rect.width / 2 ? index + 1 : index
}

function dropSlot(event: ReactDragEvent<HTMLElement>, index: number): number {
  return dropSlotFor(index, event.clientX, event.currentTarget.getBoundingClientRect())
}

export function TabBar({ pane }: { pane: Pane }): JSX.Element {
  const notes = useAppStore((s) => s.notes)
  const dirty = useAppStore((s) => s.dirty)
  const saving = useAppStore((s) => s.saving)
  const dirtyDocuments = useDirtyDocuments()
  const attachments = useAppStore((s) => s.attachments)
  const paneCount = useAppStore((s) => s.panes.length)
  const paneNumber = useAppStore((s) => s.panes.findIndex(({ id }) => id === pane.id) + 1)
  const noRoom = useAppStore((s) => whyNotSplit(s.panes, pane.id, 'right'))
  const { menu, open, close } = useContextMenu()
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const draggingId = useTabDrag()?.tabId
  const tabsRef = useRef<HTMLDivElement | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)
  const [tightness, setTightness] = useState<0 | 1 | 2>(0)
  const hasNextPane = paneCount > 1

  // The tab in front is in view, whatever the room for the strip.
  const showActive = (): void => {
    // jsdom has no scrollIntoView. A new Chromium answers with a promise, which an effect may not return.
    tabsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
  useEffect(showActive, [pane.activeTabId, pane.tabs.length, tightness])

  useEffect(() => {
    if (!barRef.current || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(([entry]) => {
      setTightness(tightnessOf(entry!.contentRect.width, hasNextPane, isNarrowViewport()))
      showActive()
    })
    observer.observe(barRef.current)
    return () => observer.disconnect()
  }, [hasNextPane])

  // Navigation history is module state, so React has to be told when it moves.
  useSyncExternalStore(subscribe, getVersion)

  const activeTab = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? null
  const notePath = activeTab?.kind === 'note' ? activeTab.path : null
  /** Why the note is only shown to be read. One with unsaved text stays where that was typed (`Workspace.tsx`). */
  const readOnly = useAppStore((s) => (notePath === null || s.dirty.has(notePath) ? null : whyNot(s.adapter, notePath)))
  const shownMode = readOnly === null ? activeTab?.mode : 'preview'

  /* ---- navigation ---------------------------------------------------- */

  /** History entries pointing at a deleted note are stepped over, not opened. */
  const exists = (path: NotePath): boolean => notes.has(path)

  const navigate = (path: NotePath | null): void => {
    if (path) useAppStore.getState().openPath(path, { paneId: pane.id })
  }

  /* ---- closing ------------------------------------------------------- */

  const closeOne = (tab: Tab): void => closeTabs(pane.id, [tab])

  const reopenClosed = (): void => reopenClosedTab(pane.id)

  /* ---- pane / view actions ------------------------------------------- */

  const applyMode = (mode: ViewMode): void => {
    const store = useAppStore.getState()
    // `setViewMode` targets the active pane, so claim it first.
    store.setActivePane(pane.id)
    store.setViewMode(mode)
  }

  const split = (side: PaneSide, tabId?: string): void => {
    const store = useAppStore.getState()
    if (tabId) store.setActiveTab(pane.id, tabId)
    else store.setActivePane(pane.id)
    store.splitPane(side)
  }

  /** The two ways to split. Nobody sees the title of an item on a phone, so there the reason is in its name. */
  const splitItems = (tabId?: string): ContextMenuItem[] =>
    ([['right', 'Split right'], ['under', 'Split down']] as const).map(([side, label]) => {
      const why = whyNoSplit(pane.id, side)
      return {
        id: `split-${side}`,
        label: why !== null && isNarrowViewport() ? `${label} (on a wider screen)` : label,
        ...(side === 'right' && { icon: 'split' }),
        disabled: why !== null,
        title: why ?? undefined,
        onSelect: () => split(side, tabId),
      }
    })

  const copyPath = (path: NotePath | null): void => {
    if (!path) return
    const store = useAppStore.getState()
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      store.pushToast('Clipboard is not available in this browser', 'error')
      return
    }
    void clipboard.writeText(path).then(
      () => store.pushToast(`Copied ${path}`, 'success'),
      () => store.pushToast('Could not copy the path', 'error'),
    )
  }

  /* ---- drag and drop -------------------------------------------------- */

  const endDrag = (): void => {
    endTabDrag()
    setDropIndex(null)
  }

  const onDragStart = (event: ReactDragEvent<HTMLElement>, tab: Tab): void => {
    setTabDrag({ paneId: pane.id, tabId: tab.id })
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', tab.path ?? tabTitle(tab, notes))
    }
  }

  const onDragOver = (event: ReactDragEvent<HTMLElement>, slot: number): void => {
    if (!activeDrag) return
    // Without preventDefault the browser refuses the drop entirely.
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    setDropIndex(slot)
  }

  const drop = (slot: number): void => {
    const drag = activeDrag
    if (!drag) return
    let target = slot
    if (drag.paneId === pane.id) {
      const from = pane.tabs.findIndex((tab) => tab.id === drag.tabId)
      if (from === -1) {
        endDrag()
        return
      }
      // `moveTab` removes the tab before inserting it, so every slot to the
      // right of the original position shifts down by one.
      if (from < target) target -= 1
      if (from === target) {
        endDrag()
        return
      }
    }
    useAppStore.getState().moveTab(drag.paneId, drag.tabId, pane.id, target)
    endDrag()
  }

  /* ---- menus ---------------------------------------------------------- */

  /** What the packs add for a tab, behind a line of its own. */
  const packItems = (tab: Tab | undefined): ContextMenuItem[] => {
    const added = tab ? fromPacks((pack) => pack.tabMenu?.(tab)) : []
    return added.length > 0 ? [{ id: 'sep-packs', label: '', separator: true }, ...added] : []
  }

  const tabMenuItems = (tab: Tab, index: number): ContextMenuItem[] => {
    const others = pane.tabs.filter((other) => other.id !== tab.id && !other.pinned)
    const toTheRight = pane.tabs.slice(index + 1).filter((other) => !other.pinned)
    return [
      { id: 'close', label: 'Close', icon: 'close', onSelect: () => closeOne(tab) },
      {
        id: 'close-others',
        label: 'Close others',
        disabled: others.length === 0,
        onSelect: () => {
          closeTabs(pane.id, others)
          useAppStore.getState().setActiveTab(pane.id, tab.id)
        },
      },
      {
        id: 'close-right',
        label: 'Close to the right',
        disabled: toTheRight.length === 0,
        onSelect: () => closeTabs(pane.id, toTheRight),
      },
      { id: 'sep-close', label: '', separator: true },
      {
        id: 'pin',
        label: tab.pinned ? 'Unpin' : 'Pin',
        icon: 'pin',
        onSelect: () => useAppStore.getState().togglePinTab(pane.id, tab.id),
      },
      ...splitItems(tab.id),
      { id: 'sep-copy', label: '', separator: true },
      {
        id: 'copy-path',
        label: 'Copy path',
        icon: 'copy',
        disabled: tab.path === null,
        onSelect: () => copyPath(tab.path),
      },
      ...packItems(tab),
    ]
  }

  /** What the bar has no room for. */
  const hiddenItems = (): ContextMenuItem[] => [
    ...(tightness < 1
      ? []
      : ([['Back', canBack, back], ['Forward', canForward, forward]] as const).map(([label, can, go]) => ({
          id: label.toLowerCase(),
          label,
          icon: label === 'Back' ? ('arrow-left' as const) : ('arrow-right' as const),
          disabled: !can(pane.id, exists),
          onSelect: () => navigate(go(pane.id, exists)),
        }))),
    ...(tightness < 2
      ? []
      : MODES.map(({ mode, icon, label }) => ({
          id: `view-${mode}`,
          label: `${label} view`,
          icon,
          disabled: shownMode === mode || activeTab?.kind !== 'note' || readOnly !== null,
          title: readOnly ?? undefined,
          onSelect: () => applyMode(mode),
        }))),
    ...(tightness < 1 ? [] : [{ id: 'sep-hidden', label: '', separator: true }]),
  ]

  const moreMenuItems = (): ContextMenuItem[] => [
    ...hiddenItems(),
    { id: 'new-tab', label: 'New tab', icon: 'plus', onSelect: () => openBlankTab(pane.id) },
    {
      id: 'reopen',
      label: 'Reopen closed tab',
      icon: 'arrow-left',
      disabled: !canReopen((tab) => isReopenable(tab, notes, attachments)),
      onSelect: reopenClosed,
    },
    { id: 'sep-more', label: '', separator: true },
    {
      id: 'close-all',
      label: 'Close all tabs',
      icon: 'close',
      disabled: pane.tabs.every((tab) => tab.pinned),
      onSelect: () => closeTabs(pane.id, pane.tabs),
    },
    ...splitItems(),
    {
      id: 'close-pane',
      label: 'Close this pane',
      icon: 'trash',
      danger: true,
      disabled: paneCount <= 1,
      onSelect: () => leavePane(pane.id),
    },
    // Not every phone opens the menu of a tab when it is held.
    ...packItems(pane.tabs.find((tab) => tab.id === pane.activeTabId)),
  ]

  /* ---- keyboard -------------------------------------------------------- */

  /** Selection and focus move together, so only one tab is ever a tab stop. */
  const selectAndFocus = (index: number): void => {
    const tab = pane.tabs[index]
    if (!tab) return
    useAppStore.getState().setActiveTab(pane.id, tab.id)
    tabsRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[index]?.focus()
  }

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, tab: Tab, index: number): void => {
    const count = pane.tabs.length
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      useAppStore.getState().setActiveTab(pane.id, tab.id)
      return
    }
    // The close button is out of the tab order, so the tab itself carries the
    // shortcut that reaches it.
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      const strip = tabsRef.current
      // On to the tab that is in front now, so that the next one can go the same way.
      requestAnimationFrame(() => strip?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
      closeOne(tab)
      return
    }
    // What dragging it along the strip does.
    if (event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      const strip = tabsRef.current
      moveTabBy(pane, tab, event.key === 'ArrowLeft' ? -1 : 1)
      requestAnimationFrame(() => strip?.querySelector<HTMLElement>(`[data-tab-id="${tab.id}"]`)?.focus())
      return
    }
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % count
        : event.key === 'ArrowLeft'
          ? (index - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : null
    if (next === null) return
    event.preventDefault()
    selectAndFocus(next)
  }

  const openMoreMenu = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    open({ clientX: rect.left, clientY: rect.bottom, preventDefault: () => event.preventDefault() }, moreMenuItems())
  }

  /* ---- render ---------------------------------------------------------- */

  return (
    <div className="tab-bar" data-tight={tightness || undefined} ref={barRef}>
      {/* `sidebar-actions` supplies the 24px icon-button geometry. */}
      <div className="tab-nav sidebar-actions">
        <button
          type="button"
          aria-label="Navigate back"
          data-tooltip="Back"
          disabled={!canBack(pane.id, exists)}
          onClick={() => navigate(back(pane.id, exists))}
        >
          <Icon name="arrow-left" size={15} />
        </button>
        <button
          type="button"
          aria-label="Navigate forward"
          data-tooltip="Forward"
          disabled={!canForward(pane.id, exists)}
          onClick={() => navigate(forward(pane.id, exists))}
        >
          <Icon name="arrow-right" size={15} />
        </button>
      </div>

      <div
        className="tabs"
        role="tablist"
        aria-label="Open tabs"
        ref={tabsRef}
        onDoubleClick={(event) => {
          // Only the strip itself — a double-click on a tab must not spawn one.
          if (event.target === event.currentTarget) openBlankTab(pane.id)
        }}
        onDragOver={(event) => onDragOver(event, pane.tabs.length)}
        onDragLeave={(event) => {
          // `dragleave` also fires when the pointer moves between tabs; only a
          // move out of the strip itself should clear the drop indicator.
          const next = event.relatedTarget
          if (next instanceof Node && event.currentTarget.contains(next)) return
          setDropIndex(null)
        }}
        onDrop={(event) => {
          event.preventDefault()
          drop(pane.tabs.length)
        }}
      >
        {pane.tabs.map((tab, index) => {
          const title = tabTitle(tab, notes)
          const isActive = tab.id === pane.activeTabId
          const isDirty = tab.path !== null && (dirty.has(tab.path) || saving.has(tab.path) || dirtyDocuments.has(tab.path))
          const className = [
            'tab',
            isActive ? 'is-active' : '',
            tab.pinned ? 'is-pinned' : '',
            draggingId === tab.id ? 'is-dragging' : '',
            dropIndex === index ? 'is-drop-before' : '',
            dropIndex === index + 1 ? 'is-drop-after' : '',
          ]
            .filter(Boolean)
            .join(' ')

          return (
            <div
              key={tab.id}
              className={className}
              role="tab"
              id={`pane-tab-${tab.id}`}
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              aria-controls={`pane-panel-${pane.id}`}
              data-tab-id={tab.id}
              data-path={tab.path ?? ''}
              title={tab.path ?? title}
              draggable
              onClick={() => useAppStore.getState().setActiveTab(pane.id, tab.id)}
              onKeyDown={(event) => onTabKeyDown(event, tab, index)}
              onMouseDown={(event) => {
                // Suppress the middle-click autoscroll cursor; the close itself
                // happens on `auxclick`, after the button is released.
                if (event.button === 1) event.preventDefault()
              }}
              onAuxClick={(event) => {
                if (event.button !== 1) return
                event.preventDefault()
                closeOne(tab)
              }}
              onContextMenu={(event) => open(event, tabMenuItems(tab, index))}
              onDragStart={(event) => onDragStart(event, tab)}
              onDragEnd={endDrag}
              onDragOver={(event) => {
                event.stopPropagation()
                onDragOver(event, dropSlot(event, index))
              }}
              onDrop={(event) => {
                event.preventDefault()
                event.stopPropagation()
                drop(dropSlot(event, index))
              }}
            >
              {tab.pinned && <Icon name="pin" size={12} className="tab-pin" />}
              <span className="tab-title">{title}</span>
              {isDirty && <span className="tab-dirty-dot" role="img" aria-label="Unsaved changes" />}
              <button
                type="button"
                className="tab-close"
                aria-label={`Close ${title}`}
                // Reached from the tab itself (Delete/Backspace) rather than by
                // Tab, which would otherwise stop on every tab's close button.
                tabIndex={-1}
                onClick={(event) => {
                  event.stopPropagation()
                  closeOne(tab)
                }}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          )
        })}
      </div>

      <div className="tab-actions">
        {hasNextPane && (
          // Shown where the others are not (`panes.css`).
          <button
            type="button"
            className="pane-next"
            aria-label={`Next pane. This is ${paneNumber} of ${paneCount}`}
            onClick={() => focusPane(nextPane(pane.id))}
          >
            {paneNumber}/{paneCount}
          </button>
        )}
        {MODES.map(({ mode, icon, label }) => (
          <button
            key={mode}
            type="button"
            className={shownMode === mode ? 'is-active' : undefined}
            aria-label={`${label} view`}
            data-tooltip={`${label} view`}
            aria-pressed={shownMode === mode}
            disabled={activeTab?.kind !== 'note' || (readOnly !== null && mode !== 'preview')}
            title={mode === 'preview' ? undefined : (readOnly ?? undefined)}
            // For reading it is shown already; the way it was shown before is kept for when it may be changed.
            onClick={() => readOnly === null && applyMode(mode)}
          >
            <Icon name={icon} size={15} />
          </button>
        ))}
        <button
          type="button"
          aria-label="Split right"
          data-tooltip="Split right"
          className="pane-split"
          disabled={noRoom !== null}
          title={noRoom ?? undefined}
          onClick={() => split('right')}
        >
          <Icon name="split" size={15} />
        </button>
        <button type="button" aria-label="More options" data-tooltip="More options" aria-haspopup="menu" onClick={openMoreMenu}>
          <Icon name="more" size={15} />
        </button>
      </div>

      <ContextMenu menu={menu} onClose={close} label="Tab menu" />
    </div>
  )
}

export default TabBar
