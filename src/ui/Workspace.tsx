/**
 * SpaceLink — the pane area.
 *
 * Renders every open pane, in columns of one or two (`core/panes.ts`), with a
 * draggable splitter between them, routes each pane's active tab to the view
 * that can render it, and keeps the per-pane navigation history in
 * `paneHistory` up to date. On a narrow screen the sheet shows the active pane
 * alone (`panes.css`).
 *
 * The sizes live in component state (not the store): they are a property of
 * this browser window, are persisted to `localStorage`, one number for each
 * pane, and change on every pointer move during a drag — which is exactly the
 * kind of churn the app store should be kept away from.
 */
import type { DragEvent as ReactDragEvent, JSX, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { Fragment, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'

import '../styles/access.css'
import { columnsOf, dropSide, withTabSplitOff } from '../core/panes'
import type { PaneSide } from '../core/panes'
import { isDenied, mayMakeIn, NOTE_READ_ONLY, whyNotMake } from '../core/vault/access'
import { documentAt, dropUnsavedDocument, useDirtyDocuments } from '../state/documents'
import { dropUnsaved, folderOfNewNotes, joinPath, keepPanes, moveUnsaved, plainName, sanitizeFileName, useAppStore } from '../state/store'
import type { NotePath, Pane, Tab } from '../types'
import { Guard } from './Guard'
import { keyOf } from './fileKeys'
import { Editor, FileView, GraphView, SearchPanel, TableView, TextFileView, ViewLoading } from './lazy'
import { packTab } from './packs'
import { PageHeader } from './PageHeader'
import { Preview } from './Preview'
import { TabBar, endTabDrag, useTabDrag } from './TabBar'
import { push as pushHistory, rename as renameHistory, reset as resetHistory } from './paneHistory'
import { isNarrowViewport } from './useNarrowLayout'

export const PANE_SIZES_KEY = 'spacelink.paneSizes'
export const PANE_HEIGHTS_KEY = 'spacelink.paneHeights'
/** No pane may be squeezed below this, in px. */
export const MIN_PANE_WIDTH = 240
export const MIN_PANE_HEIGHT = 120
/** How far one arrow-key press moves a splitter, in px. */
export const PANE_KEY_STEP = 24

/**
 * Move the boundary between pane `index` and the one after it by `delta` px.
 * The pair's combined width never changes, so panes further along the row stay
 * exactly where they are, and neither side is allowed below `min`.
 */
export function resizePanes(
  sizes: readonly number[],
  index: number,
  delta: number,
  min: number = MIN_PANE_WIDTH,
): number[] {
  const next = [...sizes]
  const left = next[index]
  const right = next[index + 1]
  if (left === undefined || right === undefined) return next
  const total = left + right
  // Too little room for both minimums: leave the pair alone rather than
  // producing widths that violate the constraint anyway.
  if (total < min * 2) return next
  const width = Math.round(Math.min(Math.max(left + delta, min), total - min))
  next[index] = width
  next[index + 1] = total - width
  return next
}

function loadSizes(key: string, count: number, isRight: (size: number) => boolean): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!Array.isArray(parsed) || parsed.length !== count) return []
    return parsed.every((size) => typeof size === 'number' && Number.isFinite(size) && isRight(size)) ? (parsed as number[]) : []
  } catch {
    return []
  }
}

/** Persisted widths, or `[]` when there is nothing usable for `count` panes. */
export const loadPaneSizes = (count: number): number[] => loadSizes(PANE_SIZES_KEY, count, (size) => size >= MIN_PANE_WIDTH)
/** Persisted heights; 0 for a pane that shares its column equally, or has it alone. */
export const loadPaneHeights = (count: number): number[] =>
  loadSizes(PANE_HEIGHTS_KEY, count, (size) => size === 0 || size >= MIN_PANE_HEIGHT)

function saveSizes(key: string, sizes: readonly number[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(sizes))
  } catch {
    /* private mode / quota — the layout simply does not persist */
  }
}

/** By the id of the pane. One that is not there has an equal share. */
interface Sizes {
  widths: Record<string, number>
  heights: Record<string, number>
}

function storedSizes(panes: readonly Pane[]): Sizes {
  const byId = (sizes: number[]): Record<string, number> =>
    Object.fromEntries(panes.flatMap(({ id }, index) => (sizes[index] ? [[id, sizes[index]]] : [])))
  return { widths: byId(loadPaneSizes(panes.length)), heights: byId(loadPaneHeights(panes.length)) }
}

/** The sizes that belong together, or null when one of them is not known: then all are equal. */
const allOf = (sizes: (number | undefined)[]): number[] | null => (sizes.every(Boolean) ? (sizes as number[]) : null)
const widthsOf = (columns: Pane[][], { widths }: Sizes): number[] | null =>
  allOf(columns.map((column) => column.map(({ id }) => widths[id]).find(Boolean)))
const heightsOf = (column: Pane[], { heights }: Sizes): number[] | null => allOf(column.map(({ id }) => heights[id]))

const sizeListeners = new Set<() => void>()

/** Give the panes these sizes from outside, as a stored layout does. None: equal shares. */
export function setPaneSizes(widths: readonly number[], heights: readonly number[] = []): void {
  saveSizes(PANE_SIZES_KEY, widths)
  saveSizes(PANE_HEIGHTS_KEY, heights)
  for (const listener of [...sizeListeners]) listener()
}

/** Growing as well as shrinking by its size: the panes fill a window of any size, in the same proportion. */
const flexOf = (size: number | undefined): { flex: string } | undefined => (size ? { flex: `${size} 1 ${size}px` } : undefined)

/** Between which two panes a splitter is: two columns, or the two of one column. */
type Edge = { column: number; rows: boolean }

interface ResizeDrag extends Edge {
  start: number
  sizes: number[]
}

/** Lies over a pane while a tab is dragged, or its text would be dropped into the note there. */
function DropPlace({ pane }: { pane: Pane }): JSX.Element | null {
  const drag = useTabDrag()
  const [place, setPlace] = useState<PaneSide | 'in' | null>(null)
  if (!drag) return null

  const placeOf = (event: ReactDragEvent): PaneSide | 'in' | null => {
    const { panes } = useAppStore.getState()
    const side = isNarrowViewport() ? null : dropSide(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect())
    const isOnly = panes.find(({ id }) => id === drag.paneId)?.tabs.length === 1
    if (side && withTabSplitOff(panes, drag.paneId, isOnly, pane.id, side, { ...pane, id: '' })) return side
    return drag.paneId === pane.id ? null : 'in'
  }
  return (
    <div
      className="pane-drop"
      onDragOver={(event) => {
        const next = placeOf(event)
        if (next) event.preventDefault()
        setPlace(next)
      }}
      onDragLeave={() => setPlace(null)}
      onDrop={(event) => {
        event.preventDefault()
        const at = placeOf(event)
        const { moveTab, splitTab } = useAppStore.getState()
        if (at === 'in') moveTab(drag.paneId, drag.tabId, pane.id, pane.tabs.length)
        else if (at) splitTab(drag.paneId, drag.tabId, pane.id, at)
        setPlace(null)
        endTabDrag()
      }}
    >
      {place && <div className={place === 'in' ? 'pane-drop-hint' : `pane-drop-hint is-${place}`} />}
    </div>
  )
}

/** What a pane shows when its tab has no note yet. */
function PaneEmptyState({ paneId }: { paneId: string }): JSX.Element {
  const focusPane = (): void => useAppStore.getState().setActivePane(paneId)
  const refusal = useAppStore((s) => whyNotMake(s.adapter, joinPath(folderOfNewNotes(s), 'Untitled.md')))
  return (
    <div className="pane-empty empty-state">
      <p className="pane-empty-title">No note open</p>
      <div className="pane-empty-actions">
        <button
          type="button"
          className="empty-state-action"
          disabled={refusal !== null}
          title={refusal ?? undefined}
          onClick={() => {
            focusPane()
            void useAppStore.getState().createNoteFromTitle('Untitled')
          }}
        >
          Create new note
        </button>
        <button
          type="button"
          className="empty-state-action"
          onClick={() => {
            focusPane()
            useAppStore.getState().setPalette('quickswitch')
          }}
        >
          Open quick switcher (Ctrl+P)
        </button>
        <button
          type="button"
          className="empty-state-action"
          onClick={() => {
            focusPane()
            useAppStore.getState().openView('graph', { paneId })
          }}
        >
          Open the graph
        </button>
      </div>
    </div>
  )
}

/** What was typed in the file at `path`, and is not saved. */
const typedIn = (path: NotePath): string | undefined =>
  useAppStore.getState().notes.get(path)?.content ?? documentAt(path)?.text

function copyTyped(path: NotePath): void {
  const { pushToast } = useAppStore.getState()
  const failed = (): void => pushToast('Could not copy it. Select the text and copy it yourself.', 'error')
  const text = typedIn(path)
  if (text === undefined || !navigator.clipboard) return failed()
  void navigator.clipboard.writeText(text).then(() => pushToast('Copied.', 'success'), failed)
}

async function saveElsewhere(path: NotePath): Promise<void> {
  const store = useAppStore.getState()
  const isNote = store.notes.has(path)
  const ending = isNote ? '.md' : path.slice(path.lastIndexOf('.'))
  const own = path.slice(0, Math.max(0, path.lastIndexOf('/')))
  // A place they may use, if there is one to be found without looking far.
  const folder = [own, store.settings.newNoteFolder, ''].find((one) => mayMakeIn(store.adapter, one)) ?? own
  const name = path.slice(own === '' ? 0 : own.length + 1, -ending.length)
  const answer = await store.askText(isNote ? 'Save as another note' : 'Save as another file', `${folder && `${folder}/`}${name} (my changes)`, {
    confirmLabel: 'Save',
    inputLabel: 'Name, with the folder before it',
  })
  const parts = (answer ?? '').split('/').map((part) => part.trim()).filter(Boolean).map(sanitizeFileName)
  if (parts.length === 0) return
  const to = parts.join('/')
  const target = to.toLowerCase().endsWith(ending.toLowerCase()) ? to : `${to}${ending}`
  if (isNote) return void (await moveUnsaved(path, target))
  // As it is by now: it can only have become more.
  const text = documentAt(path)?.text
  if (text === undefined) return
  const made = await store.createTextFile(target, text)
  if (made === null) return
  await dropUnsavedDocument(path)
  useAppStore.getState().openFile(made)
}

async function discard(path: NotePath): Promise<void> {
  const store = useAppStore.getState()
  const sure = { message: 'They are saved nowhere else. This cannot be undone.', confirmLabel: 'Discard', danger: true }
  if (!(await store.askConfirm(`Discard your changes in "${plainName(path)}"?`, sure))) return
  await (useAppStore.getState().notes.has(path) ? dropUnsaved(path) : dropUnsavedDocument(path))
}

/** Above typed text that cannot be saved: the right to change the file was taken away meanwhile. */
function Unsaved({ path, what }: { path: NotePath; what: 'note' | 'file' }): JSX.Element {
  return (
    <div className="note-unsaved" role="alert">
      <p>You are not allowed to change this {what} any more. Your changes are not saved.</p>
      <button type="button" className="btn" onClick={() => copyTyped(path)}>
        Copy
      </button>
      <button type="button" className="btn btn-primary" onClick={() => void saveElsewhere(path)}>
        Save as another {what}…
      </button>
      <button type="button" className="btn btn-ghost" onClick={() => void discard(path)}>
        Discard…
      </button>
    </div>
  )
}

/** One tab, and above it what is unsaved in its file and cannot be saved. */
function TabContent({ tab, paneId }: { tab: Tab | null; paneId: string }): JSX.Element {
  const path = tab?.kind === 'note' ? null : (tab?.path ?? null)
  const unsaved = useDirtyDocuments()
  const denied = useAppStore((s) => path !== null && isDenied(s.adapter, path))
  return (
    <>
      {path !== null && denied && unsaved.has(path) && <Unsaved path={path} what="file" />}
      <TabView tab={tab} paneId={paneId} />
    </>
  )
}

/** Route one tab to the view that can render it. */
function TabView({ tab, paneId }: { tab: Tab | null; paneId: string }): JSX.Element {
  if (!tab) return <PaneEmptyState paneId={paneId} />
  const isText = tab.kind === 'base' || tab.kind === 'canvas'
  const added = packTab(tab.kind)
  // The mode of a base or a canvas is how it is shown: `edit` is as text.
  if (added && !(isText && tab.mode === 'edit')) {
    return (
      <Suspense fallback={<ViewLoading label="view" />}>
        {/* A canvas goes on by itself when it is drawn anew (`canvas/useCanvasDocument.ts`). */}
        <added.view key={tab.kind === 'base' && tab.path !== null ? keyOf(tab.path) : tab.path} tab={tab} paneId={paneId} />
      </Suspense>
    )
  }
  if (tab.path !== null && isText) {
    return <TextFileView key={keyOf(tab.path)} path={tab.path} paneId={paneId} hasView={added !== undefined} />
  }
  if (tab.path !== null && tab.kind === 'file') return <FileView key={tab.path} path={tab.path} />
  if (tab.kind === 'graph') return <GraphView />
  if (tab.kind === 'search') return <SearchPanel variant="tab" paneId={paneId} />
  // A table's `path` is the folder it shows, so it is routed before the check
  // below that treats a missing path as an empty tab — the vault root is `''`,
  // which is a folder and not "nothing chosen".
  if (tab.kind === 'table') return <TableView folder={tab.path ?? ''} paneId={paneId} />
  // Every kind there is has a view. Should one ever lose its own, it does not pass for an empty tab.
  if (tab.kind !== 'note') {
    return (
      <div className="empty-state">
        <p>This version of SpaceLink cannot show this tab. Reload the page, or close the tab.</p>
      </div>
    )
  }
  if (tab.path === null) return <PaneEmptyState paneId={paneId} />

  // The header sits above whichever view the tab is in, because the icon, the
  // cover and the properties belong to the *note* rather than to reading it or
  // to writing it — they were only ever visible in the reading view, printed as
  // a table nobody could edit.
  return <NoteView path={tab.path} mode={tab.mode} paneId={paneId} />
}

function NoteView({ path, mode, paneId }: { path: NotePath; mode: Tab['mode']; paneId: string }): JSX.Element {
  const denied = useAppStore((s) => isDenied(s.adapter, path))
  // Typed before the right was taken away: it stays where it was typed.
  const unsaved = useAppStore((s) => s.dirty.has(path))
  return (
    <div className="note-view">
      {denied &&
        (unsaved ? (
          <Unsaved path={path} what="note" />
        ) : (
          <p className="note-locked" role="note">
            {NOTE_READ_ONLY}
          </p>
        ))}
      <PageHeader path={path} />
      <div className="note-view-body">
        {/* The mode of the tab stays what it is, for when the note may be changed. */}
        <NoteContent path={path} mode={denied && !unsaved ? 'preview' : mode} paneId={paneId} />
      </div>
    </div>
  )
}

/** The note itself, in whichever mode the tab is in. */
function NoteContent({ path, mode, paneId }: { path: NotePath; mode: Tab['mode']; paneId: string }): JSX.Element {
  if (mode === 'preview') return <Preview path={path} paneId={paneId} />
  if (mode === 'split') {
    return (
      <div className="split-view">
        <div className="split-editor">
          <Editor path={path} paneId={paneId} />
        </div>
        <div className="split-preview">
          <Preview path={path} paneId={paneId} scrollSync />
        </div>
      </div>
    )
  }
  return <Editor path={path} paneId={paneId} />
}

export function Workspace(): JSX.Element {
  const panes = useAppStore((s) => s.panes)
  const activePaneId = useAppStore((s) => s.activePaneId)

  const containerRef = useRef<HTMLDivElement | null>(null)
  const [sizes, setSizes] = useState(() => storedSizes(panes))
  const [drag, setDrag] = useState<ResizeDrag | null>(null)
  const columns = columnsOf(panes)
  const widths = widthsOf(columns, sizes)

  // A column is the same one when the pane it began with has gone. Were it
  // drawn anew, the editor left in it would lose its place and its undo.
  const columnKeys = useRef(new Map<string, string>())
  const keyOfColumn = (column: Pane[]): string => {
    const key = column.map(({ id }) => columnKeys.current.get(id)).find(Boolean) ?? column[0]!.id
    for (const { id } of column) columnKeys.current.set(id, key)
    return key
  }

  /* ---- navigation history --------------------------------------------- */

  const knownPanes = useRef<string[]>([])
  const renamed = useAppStore((state) => state.renamed)
  const seenRename = useRef(0)
  useEffect(() => {
    // A rename changes the tab's path without anyone going anywhere; the
    // history entry is renamed too, so the push below finds nothing new.
    if (renamed && renamed.seq !== seenRename.current) {
      seenRename.current = renamed.seq
      renameHistory(renamed.from, renamed.to)
    }
    for (const pane of panes) {
      const tab = pane.tabs.find((candidate) => candidate.id === pane.activeTabId)
      // `push` ignores a repeat of the entry already on screen, which is what
      // makes going back (which also changes the active path) a no-op here.
      if (tab && tab.kind === 'note' && tab.path) pushHistory(pane.id, tab.path)
    }
    const ids = panes.map((pane) => pane.id)
    for (const id of knownPanes.current) {
      if (!ids.includes(id)) resetHistory(id)
    }
    knownPanes.current = ids
  }, [panes, renamed])

  const adapter = useAppStore((s) => s.adapter)
  useEffect(keepPanes, [panes, activePaneId, adapter])

  /* ---- splitters ------------------------------------------------------- */

  // Another number of panes, and no width known for one of the columns: those
  // that were last used with this number, or equal shares.
  useLayoutEffect(() => {
    setSizes((current) => {
      const now = useAppStore.getState().panes
      return widthsOf(columnsOf(now), current) ? current : storedSizes(now)
    })
  }, [panes.length])

  useEffect(() => {
    const load = (): void => setSizes(storedSizes(useAppStore.getState().panes))
    sizeListeners.add(load)
    return () => void sizeListeners.delete(load)
  }, [])

  // What is on the screen is kept, so a reload has the same. Not while it is
  // dragged, and equal shares are not kept over what was chosen once.
  useEffect(() => {
    if (drag) return
    if (widths && columns.length > 1) saveSizes(PANE_SIZES_KEY, columns.flatMap((column, at) => column.map(() => widths[at]!)))
    const heights = columns.flatMap((column) => (column.length > 1 && heightsOf(column, sizes)) || column.map(() => 0))
    if (heights.some(Boolean)) saveSizes(PANE_HEIGHTS_KEY, heights)
    // Only the sizes and which panes there are: a tab that changes is no change of these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizes, drag, panes.length])

  /** The panes with the edge between them, and how large each is now. */
  const measure = ({ column, rows }: Edge): number[] => {
    const box = (id: string): DOMRect | undefined =>
      containerRef.current?.querySelector(`[data-pane-id="${id}"]`)?.getBoundingClientRect()
    if (rows) return columns[column]!.map(({ id }) => box(id)?.height || MIN_PANE_HEIGHT * 2)
    const share = (containerRef.current?.getBoundingClientRect().width || 0) / columns.length || MIN_PANE_WIDTH * 2
    return columns.map(([top], at) => box(top!.id)?.width || widths?.[at] || share)
  }

  const resize = (edge: Edge, from: number[], delta: number): void => {
    const { column, rows } = edge
    if (rows) {
      const next = resizePanes(from, 0, delta, MIN_PANE_HEIGHT)
      const heights = Object.fromEntries(columns[column]!.map(({ id }, at) => [id, next[at]!]))
      return setSizes((current) => ({ ...current, heights: { ...current.heights, ...heights } }))
    }
    const next = resizePanes(from, column, delta)
    setSizes((current) => ({ ...current, widths: Object.fromEntries(columns.flatMap((one, at) => one.map(({ id }) => [id, next[at]!]))) }))
  }

  const latest = useRef(resize)
  latest.current = resize
  useEffect(() => {
    if (!drag) return undefined
    const onMove = (event: PointerEvent): void => latest.current(drag, drag.sizes, (drag.rows ? event.clientY : event.clientX) - drag.start)
    const onEnd = (): void => setDrag(null)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
    }
  }, [drag])

  const startResize = (edge: Edge, event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    // Stops the browser from starting a text selection under the cursor.
    event.preventDefault()
    // Or a finger on its way over another part would be that part's.
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setDrag({ ...edge, start: edge.rows ? event.clientY : event.clientX, sizes: measure(edge) })
  }

  /** Equal shares again, across or in one column. */
  const reset = ({ column, rows }: Edge): void => {
    saveSizes(rows ? PANE_HEIGHTS_KEY : PANE_SIZES_KEY, [])
    setSizes(({ widths: across, heights }) => {
      if (!rows) return { widths: {}, heights }
      const others = Object.entries(heights).filter(([id]) => !columns[column]!.some((pane) => pane.id === id))
      return { widths: across, heights: Object.fromEntries(others) }
    })
  }

  /**
   * Move a boundary without a mouse. The step is unbounded on purpose:
   * `resizePanes` clamps to the pair's minimums, so ±Infinity is "as far as
   * this splitter goes", which is what Home/End mean.
   */
  const onResizerKeyDown = (edge: Edge, event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const [less, more] = edge.rows ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
    const step = { [less!]: -PANE_KEY_STEP, [more!]: PANE_KEY_STEP, Home: -Infinity, End: Infinity }[event.key]
    if (step === undefined) return
    event.preventDefault()
    const known = edge.rows ? heightsOf(columns[edge.column]!, sizes) : widths
    resize(edge, known ?? measure(edge), step)
  }

  const splitter = (edge: Edge, [before, after]: readonly (number | undefined)[]): JSX.Element => {
    // Where the boundary sits, as the first one's share of the pair. A
    // percentage rather than pixels so the value is defined before anything
    // has been dragged, when the panes are simply equal shares.
    const ratio = before && after ? Math.round((before / (before + after)) * 100) : 50
    const isDragging = drag?.column === edge.column && drag.rows === edge.rows
    return (
      <div
        className={`pane-resizer${edge.rows ? ' is-between-rows' : ''}${isDragging ? ' is-dragging' : ''}`}
        role="separator"
        aria-orientation={edge.rows ? 'horizontal' : 'vertical'}
        aria-label={edge.rows ? 'Resize the panes above and below' : 'Resize panes'}
        aria-valuenow={ratio}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={`${ratio}%`}
        tabIndex={0}
        onPointerDown={(event) => startResize(edge, event)}
        onKeyDown={(event) => onResizerKeyDown(edge, event)}
        onDoubleClick={() => reset(edge)}
      />
    )
  }

  const paneView = (pane: Pane, height: number | undefined): JSX.Element => {
    const tab = pane.tabs.find((candidate) => candidate.id === pane.activeTabId) ?? null
    return (
      <section
        className={pane.id === activePaneId ? 'pane is-active' : 'pane'}
        data-pane-id={pane.id}
        aria-label={`Pane ${panes.indexOf(pane) + 1}`}
        // Pointer-down rather than click: focusing a pane must happen
        // before the editor inside it handles the same gesture.
        onMouseDownCapture={() => {
          if (useAppStore.getState().activePaneId !== pane.id) useAppStore.getState().setActivePane(pane.id)
        }}
        onFocusCapture={() => {
          if (useAppStore.getState().activePaneId !== pane.id) useAppStore.getState().setActivePane(pane.id)
        }}
        style={flexOf(height)}
      >
        <TabBar pane={pane} />
        {/* The panel the pane's tab strip controls; see `aria-controls`. */}
        <div
          className="pane-content"
          id={`pane-panel-${pane.id}`}
          role="tabpanel"
          aria-labelledby={tab ? `pane-tab-${tab.id}` : undefined}
        >
          <Guard of={tab && `${tab.id} ${tab.kind} ${tab.mode} ${tab.path}`}>
            <TabContent tab={tab} paneId={pane.id} />
          </Guard>
          <DropPlace pane={pane} />
        </div>
      </section>
    )
  }

  return (
    <div className="workspace" ref={containerRef}>
      {columns.map((column, at) => {
        const heights = column.length > 1 ? heightsOf(column, sizes) : null
        return (
          <Fragment key={keyOfColumn(column)}>
            {at > 0 && splitter({ column: at - 1, rows: false }, [widths?.[at - 1], widths?.[at]])}
            <div
              className={column.some((pane) => pane.id === activePaneId) ? 'pane-column is-active' : 'pane-column'}
              style={flexOf(widths?.[at])}
            >
              {column.map((pane, row) => (
                <Fragment key={pane.id}>
                  {row > 0 && splitter({ column: at, rows: true }, heights ?? [])}
                  {paneView(pane, heights?.[row])}
                </Fragment>
              ))}
            </div>
          </Fragment>
        )
      })}
    </div>
  )
}

export default Workspace
