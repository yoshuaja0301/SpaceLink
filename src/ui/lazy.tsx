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
 * The settings are not on the first screen either, and are prefetched with the two.
 */
import type { ComponentType, JSX } from 'react'
import { Suspense, lazy, useEffect, useState } from 'react'

import type { NotePath } from '../types'
import type { GraphViewProps } from './GraphView'
import type { TextFileViewProps } from './TextFileView'

/** Shown only while a chunk is in flight. Deliberately quiet: a spinner that
 *  appears for 20 ms is worse than nothing at all. */
export function ViewLoading({ label }: { label: string }): JSX.Element {
  return (
    <div className="view-loading" role="status" aria-live="polite">
      <span>Loading the {label}…</span>
    </div>
  )
}

/**
 * A view whose code comes when it is first shown. `lazy` keeps a failure for
 * good; this fetches it again the next time the view is mounted, which is what
 * "Try again" does. Whoever shows it has a `Guard` around it. With `null` for a
 * label nothing is shown while it comes, as for a dialog.
 */
export function fetched<Props extends object>(
  label: string | null,
  load: () => Promise<{ default: ComponentType<Props> }>,
): (props: Props) => JSX.Element {
  let failed = false
  const make = (): ComponentType<Props> =>
    lazy(() =>
      load().catch((error: unknown) => {
        failed = true
        throw error
      }),
    ) as unknown as ComponentType<Props>
  let latest = make()
  return function Fetched(props) {
    const [View] = useState(() => {
      if (failed) latest = make()
      failed = false
      return latest
    })
    return (
      <Suspense fallback={label === null ? null : <ViewLoading label={label} />}>
        <View {...props} />
      </Suspense>
    )
  }
}

export const Editor = fetched<{ path: NotePath; paneId: string }>('editor', async () => ({
  default: (await import('./Editor')).Editor,
}))
export const GraphView = fetched<GraphViewProps>('graph', async () => ({ default: (await import('./GraphView')).GraphView }))
export const TextFileView = fetched<TextFileViewProps>('file', async () => ({
  default: (await import('./TextFileView')).TextFileView,
}))
export const TableView = fetched<{ folder: NotePath; paneId: string }>('table', async () => ({ default: (await import('./TableView')).TableView }))
export const SettingsModal = fetched<{ open: boolean; onClose: () => void }>(null, async () => ({
  default: (await import('./SettingsModal')).SettingsModal,
}))
export const FileView = fetched<{ path: NotePath }>('file', async () => ({ default: (await import('./FileView')).FileView }))

/**
 * Fetch both heavy chunks, and the settings, once the browser has nothing better to do.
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
      void import('./Editor').catch(() => {})
      void import('./GraphView').catch(() => {})
      void import('./SettingsModal').catch(() => {})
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
