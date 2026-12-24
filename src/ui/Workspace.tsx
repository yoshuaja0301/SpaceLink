/**
 * SpaceLink — the pane area.
 *
 * Renders every open pane side by side with a draggable splitter between them,
 * routes each pane's active tab to the view that can render it, and keeps the
 * per-pane navigation history in `paneHistory` up to date.
 *
 * Pane widths live in component state (not the store): they are a property of
 * this browser window, are persisted to `localStorage` under
 * `spacelink.paneSizes`, and change on every mouse move during a drag — which
 * is exactly the kind of churn the app store should be kept away from.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { Fragment, Suspense, useEffect, useRef, useState } from 'react'

import '../styles/access.css'
import { isDenied, mayMakeIn, NOTE_READ_ONLY, whyNotMake } from '../core/vault/access'
import { documentAt, dropUnsavedDocument, useDirtyDocuments } from '../state/documents'
import { dropUnsaved, moveUnsaved, plainName, sanitizeFileName, useAppStore } from '../state/store'
import type { NotePath, Pane, Tab } from '../types'
import { Guard } from './Guard'
import { keyOf } from './fileKeys'
import { Editor, FileView, GraphView, TableView, TextFileView, ViewLoading } from './lazy'
import { packTab } from './packs'
import { PageHeader } from './PageHeader'
import { Preview } from './Preview'
import { SearchPanel } from './SearchPanel'
import { TabBar } from './TabBar'
import { push as pushHistory, rename as renameHistory, reset as resetHistory } from './paneHistory'

export const PANE_SIZES_KEY = 'spacelink.paneSizes'
/** No pane may be squeezed below this, in px. */
export const MIN_PANE_WIDTH = 240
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

/** Persisted widths, or `[]` when there is nothing usable for `count` panes. */
export function loadPaneSizes(count: number): number[] {
  try {
    const raw = localStorage.getItem(PANE_SIZES_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length !== count) return []
    const sizes = parsed.map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0))
    return sizes.every((value) => value >= MIN_PANE_WIDTH) ? sizes : []
  } catch {
    return []
  }
}

function savePaneSizes(sizes: readonly number[]): void {
  try {
    localStorage.setItem(PANE_SIZES_KEY, JSON.stringify(sizes))
  } catch {
    /* private mode / quota — the layout simply does not persist */
  }
}

const widthListeners = new Set<(sizes: number[]) => void>()

/** Give the panes these widths from outside, as a stored layout does. None: equal shares. */
export function setPaneSizes(sizes: readonly number[]): void {
  savePaneSizes(sizes)
  for (const listener of [...widthListeners]) listener([...sizes])
}

interface ResizeDrag {
  index: number
  startX: number
  sizes: number[]
}

/** What a pane shows when its tab has no note yet. */
function PaneEmptyState({ paneId }: { paneId: string }): JSX.Element {
  const focusPane = (): void => useAppStore.getState().setActivePane(paneId)
  const refusal = useAppStore((s) => whyNotMake(s.adapter, `${s.settings.newNoteFolder && `${s.settings.newNoteFolder}/`}Untitled.md`))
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
  if (tab.kind === 'search') return <SearchPanel variant="tab" />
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
  const [sizes, setSizes] = useState<number[]>(() => loadPaneSizes(useAppStore.getState().panes.length))
  const [drag, setDrag] = useState<ResizeDrag | null>(null)
  /** Latest widths, readable from the mouseup listener without re-subscribing. */
  const sizesRef = useRef(sizes)
  sizesRef.current = sizes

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

  /* ---- splitter -------------------------------------------------------- */

  // Widths only apply while they describe the current row of panes; a split or
  // a closed pane falls back to equal shares until the user drags again.
  const widths = sizes.length === panes.length ? sizes : null

  useEffect(() => {
    setSizes((current) => (current.length === panes.length ? current : loadPaneSizes(panes.length)))
  }, [panes.length])

  useEffect(() => {
    widthListeners.add(setSizes)
    return () => void widthListeners.delete(setSizes)
  }, [])

  useEffect(() => {
    if (!drag) return undefined
    const onMove = (event: MouseEvent): void => {
      setSizes(resizePanes(drag.sizes, drag.index, event.clientX - drag.startX))
    }
    const onUp = (): void => {
      setDrag(null)
      savePaneSizes(sizesRef.current)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [drag])

  /** Current pixel width of every pane, with sensible fallbacks when unlaid out. */
  const measure = (): number[] => {
    const container = containerRef.current
    const elements = container ? [...container.querySelectorAll<HTMLElement>('[data-pane-id]')] : []
    const containerWidth = container?.getBoundingClientRect().width ?? 0
    const share = panes.length > 0 && containerWidth > 0 ? containerWidth / panes.length : MIN_PANE_WIDTH * 2
    return panes.map((_, index) => {
      const measured = elements[index]?.getBoundingClientRect().width ?? 0
      return measured > 0 ? measured : (widths?.[index] ?? share)
    })
  }

  const startResize = (index: number, event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    // Stops the browser from starting a text selection under the cursor.
    event.preventDefault()
    setDrag({ index, startX: event.clientX, sizes: measure() })
  }

  const resetSizes = (): void => {
    setSizes([])
    savePaneSizes([])
  }

  /**
   * Move a boundary without a mouse. `delta` is unbounded on purpose:
   * `resizePanes` clamps to the pair's minimums, so ±Infinity is "as far as
   * this splitter goes", which is what Home/End mean.
   */
  const resizeByKey = (index: number, delta: number): void => {
    const next = resizePanes(widths ?? measure(), index, delta)
    setSizes(next)
    savePaneSizes(next)
  }

  const onResizerKeyDown = (index: number, event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const delta =
      event.key === 'ArrowLeft'
        ? -PANE_KEY_STEP
        : event.key === 'ArrowRight'
          ? PANE_KEY_STEP
          : event.key === 'Home'
            ? -Infinity
            : event.key === 'End'
              ? Infinity
              : null
    if (delta === null) return
    event.preventDefault()
    resizeByKey(index, delta)
  }

  return (
    <div className="workspace" ref={containerRef}>
      {panes.map((pane: Pane, index: number) => {
        const tab = pane.tabs.find((candidate) => candidate.id === pane.activeTabId) ?? null
        const width = widths?.[index]
        // Where the boundary sits, as the left pane's share of the pair. A
        // percentage rather than pixels so the value is defined before anything
        // has been dragged, when the panes are simply equal shares.
        const pairTotal = (widths?.[index - 1] ?? 0) + (widths?.[index] ?? 0)
        const ratio = pairTotal > 0 ? Math.round(((widths?.[index - 1] ?? 0) / pairTotal) * 100) : 50
        return (
          <Fragment key={pane.id}>
            {index > 0 && (
              <div
                className={drag?.index === index - 1 ? 'pane-resizer is-dragging' : 'pane-resizer'}
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize panes"
                aria-valuenow={ratio}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuetext={`${ratio}%`}
                tabIndex={0}
                // Computed geometry: the stylesheet has no rule for the pane
                // splitter, and the grab area has to exist for the drag to work.
                style={{ flex: '0 0 6px', cursor: 'col-resize' }}
                onMouseDown={(event) => startResize(index - 1, event)}
                onKeyDown={(event) => onResizerKeyDown(index - 1, event)}
                onDoubleClick={resetSizes}
              />
            )}
            <section
              className={pane.id === activePaneId ? 'pane is-active' : 'pane'}
              data-pane-id={pane.id}
              aria-label={`Pane ${index + 1}`}
              // Pointer-down rather than click: focusing a pane must happen
              // before the editor inside it handles the same gesture.
              onMouseDownCapture={() => {
                if (useAppStore.getState().activePaneId !== pane.id) useAppStore.getState().setActivePane(pane.id)
              }}
              onFocusCapture={() => {
                if (useAppStore.getState().activePaneId !== pane.id) useAppStore.getState().setActivePane(pane.id)
              }}
              style={width !== undefined ? { flex: `0 1 ${width}px` } : undefined}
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
              </div>
            </section>
          </Fragment>
        )
      })}
    </div>
  )
}

export default Workspace
