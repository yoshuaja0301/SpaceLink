/**
 * The views that are fetched separately.
 *
 * Two of them are heavy. The editor is CodeMirror, and the graph is its own canvas renderer and
 * force layout; together they are most of what the app weighs, and neither is
 * needed to show the vault, read a note, or pick a vault in the first place.
 * Splitting them out is what lets the first screen arrive without them.
 *
 * They are prefetched as soon as the browser is idle, so in practice the chunk
 * is already there by the time anyone opens a note to edit it — the fallbacks
 * below are for a slow connection, not for the ordinary case.
 *
 * The table of a folder and the views of files that are not notes are small, but
 * most vaults never need them at the start: they come when one is opened, and not
 * before.
 *
 * The settings, the palette, the vault picker and the panels that are not open at
 * the start are not on the first screen either, and are prefetched before the two.
 */
import type { ComponentType, JSX } from 'react'
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { NotePath } from '../types'
import { useAppStore } from '../state/store'
import { focusIsInsideModal, isTab } from './focus'
import type { GraphViewProps } from './GraphView'
import type { NoteInfoProps } from './NoteInfo'
import type { OutlinePanelProps } from './OutlinePanel'
import type { SearchPanelProps } from './SearchPanel'
import type { TextFileViewProps } from './TextFileView'
import type { VaultPickerProps } from './VaultPicker'

/** Shown only while a chunk is in flight. Deliberately quiet: a spinner that
 *  appears for 20 ms is worse than nothing at all. */
export function ViewLoading({ label }: { label: string }): JSX.Element {
  return (
    <div className="view-loading" role="status" aria-live="polite">
      <span>Loading the {label}…</span>
    </div>
  )
}

/** Give `text` to the field that gets the focus next, as if it were typed there. Not to the note, and not much later. */
function handOn(text: string): void {
  const stop = (): void => {
    document.removeEventListener('focusin', give)
    document.removeEventListener('pointerdown', stop, true)
  }
  const give = ({ target }: FocusEvent): void => {
    // A dialog may take it itself first, and then give it to its field.
    if (target instanceof Element && target.matches('[aria-modal="true"]')) return
    stop()
    const isField = target instanceof HTMLInputElement || (target instanceof HTMLTextAreaElement && focusIsInsideModal())
    // A box to tick has no place for text.
    if (!isField || target.selectionStart === null) return
    // After what the part does itself with its field when it begins.
    queueMicrotask(() => {
      target.setRangeText(text, target.selectionStart ?? 0, target.selectionEnd ?? 0, 'end')
      target.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  document.addEventListener('focusin', give)
  // What the reader clicks is of their own choice, and may be any field.
  document.addEventListener('pointerdown', stop, true)
  setTimeout(stop, 1000)
}

/**
 * Has the focus while a part comes that is typed in. Without it, what is typed
 * right after `Ctrl+P` would be written into the note. A field, so that a paste
 * and every keyboard work in it; what stands there in the end is handed on.
 * With `onEscape` it is a dialog that comes, and an editor that is there before
 * it leaves the focus here.
 */
export function KeysHeld({ label = 'Type to search', onEscape }: { label?: string; onEscape?: () => void }): JSX.Element {
  const ref = useRef<HTMLInputElement | null>(null)
  const before = useRef<Element | null>(null)
  const take = (): void => {
    if (document.activeElement === ref.current) return
    before.current = document.activeElement
    ref.current?.focus()
  }
  useLayoutEffect(() => {
    const field = ref.current
    take()
    // Given back before the part looks where the focus was, to return it there in the end.
    return () => {
      if (document.activeElement === field && before.current instanceof HTMLElement && before.current.isConnected) before.current.focus()
      if (field?.value) handOn(field.value)
    }
  }, [])
  // Again, as the palette that closed as this came has now given the focus back to the note.
  useEffect(take, [])
  const field = (
    <input
      ref={ref}
      aria-label={label}
      style={{ position: 'fixed', opacity: 0, pointerEvents: 'none' }}
      onKeyDown={(event) => {
        if (!onEscape) return
        if (isTab(event)) return event.preventDefault()
        if (event.key !== 'Escape') return
        // Put away, with what was typed for it.
        event.currentTarget.value = ''
        onEscape()
      }}
    />
  )
  if (!onEscape) return field
  return (
    <div role="dialog" aria-modal="true" aria-label={label}>
      {field}
    </div>
  )
}

/** In place of a dialog while its code comes. */
export const dialogComes = ({ onClose }: { onClose?: () => void }): JSX.Element => (
  <KeysHeld label="Loading" onEscape={onClose ?? (() => {})} />
)

/** A view whose code comes later, and the way to fetch it before it is shown. */
export interface FetchedView<Props extends object> {
  (props: Props): JSX.Element
  /** Fetch it now. It is then drawn at once, with nothing in its place before. Never fails: it is tried again when it is shown. */
  prefetch(): Promise<void>
}

/**
 * A view whose code comes when it is first shown. `lazy` keeps a failure for
 * good; this fetches it again the next time the view is mounted, which is what
 * "Try again" does. Whoever shows it has a `Guard` around it. With `null` for a
 * label nothing is shown while it comes; `waiting` is for one that needs
 * something else there, as a dialog does: `dialogComes`.
 */
export function fetched<Props extends object>(
  label: string | null,
  load: () => Promise<{ default: ComponentType<Props> }>,
  waiting: JSX.Element | null | ((props: Props) => JSX.Element) = label === null ? null : <ViewLoading label={label} />,
): FetchedView<Props> {
  let failed = false
  /** Once it is here: `lazy` would show what stands in its place first even then. */
  let here: ComponentType<Props> | null = null
  const get = async (): Promise<{ default: ComponentType<Props> }> => {
    const module = await load()
    here = module.default
    return module
  }
  const make = (): ComponentType<Props> =>
    lazy(() =>
      get().catch((error: unknown) => {
        failed = true
        throw error
      }),
    ) as unknown as ComponentType<Props>
  let latest = make()
  function Fetched(props: Props): JSX.Element {
    const [View] = useState(() => {
      if (here) return here
      if (failed) latest = make()
      failed = false
      return latest
    })
    return (
      <Suspense fallback={typeof waiting === 'function' ? waiting(props) : waiting}>
        <View {...props} />
      </Suspense>
    )
  }
  return Object.assign(Fetched, {
    prefetch: async () => {
      if (!here) await get().catch(() => {})
    },
  })
}

export const Editor = fetched<{ path: NotePath; paneId: string }>('editor', async () => ({
  default: (await import('./Editor')).Editor,
}))
export const GraphView = fetched<GraphViewProps>('graph', async () => ({ default: (await import('./GraphView')).GraphView }))
export const TextFileView = fetched<TextFileViewProps>('file', async () => ({
  default: (await import('./TextFileView')).TextFileView,
}))
export const TableView = fetched<{ folder: NotePath; paneId: string }>('table', async () => ({ default: (await import('./TableView')).TableView }))
export const SettingsModal = fetched<{ open: boolean; onClose: () => void }>(
  null,
  async () => ({ default: (await import('./SettingsModal')).SettingsModal }),
  dialogComes,
)
export const FileView = fetched<{ path: NotePath }>('file', async () => ({ default: (await import('./FileView')).FileView }))
/** The panel of the comments and the question for one together: named in one place, the two cost the first download the least. */
export const loadComments = () => import('./CommentsPanel')
export const VaultPicker = fetched<VaultPickerProps>(null, async () => ({ default: (await import('./VaultPicker')).VaultPicker }), dialogComes)
/** Whether a search has the caret as soon as it is there. Not in a pane beside the one in use, as after a reload. */
export const isSearchInUse = (paneId: string | undefined): boolean =>
  paneId === undefined || paneId === useAppStore.getState().activePaneId
export const SearchPanel = fetched<SearchPanelProps>(
  'search',
  async () => ({ default: (await import('./SearchPanel')).SearchPanel }),
  ({ paneId }) => (
    <>
      {isSearchInUse(paneId) && <KeysHeld />}
      <ViewLoading label="search" />
    </>
  ),
)
export const TagPanel = fetched<object>('tags', async () => ({ default: (await import('./TagPanel')).TagPanel }))
export const StarredPanel = fetched<object>('starred notes', async () => ({ default: (await import('./StarredPanel')).StarredPanel }))
export const OutlinePanel = fetched<OutlinePanelProps>('outline', async () => ({ default: (await import('./OutlinePanel')).OutlinePanel }))
export const NoteInfo = fetched<NoteInfoProps>('properties', async () => ({ default: (await import('./NoteInfo')).NoteInfo }))

const Palette = fetched<object>(
  null,
  async () => ({ default: (await import('./CommandPalette')).CommandPalette }),
  <KeysHeld onEscape={() => useAppStore.getState().setPalette(null)} />,
)
/** The palette and the quick switcher, once one of them is asked for. */
export function CommandPalette(): JSX.Element | null {
  const isOpen = useAppStore((state) => state.palette !== null)
  return isOpen ? <Palette /> : null
}

/** What a key or a click opens. The small ones first, those that are typed in before the others. */
const SOON = [Palette, SearchPanel, OutlinePanel, NoteInfo, TagPanel, StarredPanel, VaultPicker, Editor, GraphView, SettingsModal]

/**
 * Fetch these once the browser has nothing better to do.
 *
 * Mounted once, at the top of the app. Failures are swallowed on purpose: this
 * is an optimisation, and if it does not happen the `Suspense` boundaries above
 * fetch the chunk when it is actually needed.
 */
export function usePrefetchHeavyViews(): void {
  useEffect(() => {
    let cancelled = false
    const prefetch = (): void => {
      if (cancelled) return
      for (const view of SOON) void view.prefetch()
    }

    if (typeof requestIdleCallback === 'function') {
      const handle = requestIdleCallback(prefetch, { timeout: 3000 })
      return () => {
        cancelled = true
        cancelIdleCallback(handle)
      }
    }
    // Safari has no `requestIdleCallback`; a timeout is close enough for work
    // that is only ever a head start.
    const timer = setTimeout(prefetch, 1200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [])
}
