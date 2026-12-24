/**
 * SpaceLink — the dialogs of the packs, each loaded once its event is first
 * heard on `window`.
 *
 * The event that loads a dialog would be over by the time the dialog could
 * listen for it. So this listens for all of them, and gives the dialog what
 * came with its event (`detail`) and the way to close itself.
 */
import type { ComponentType, JSX } from 'react'
import { Suspense, useEffect, useState } from 'react'

import { useAppStore } from '../state/store'
import { COMMENT_EVENT, COMPOSE_EVENT, LOOK_EVENT, SAVE_EVENT, SLIDES_EVENT, TEMPLATE_EVENT, WEBSITE_EVENT, WORKSPACES_EVENT } from './ask'
import { Guard } from './Guard'
import { fetched } from './lazy'
import { loadComments } from './packs/comments'

export interface OverlayProps {
  /** `detail` of the event that opened it. */
  detail: unknown
  onClose(): void
}

export interface Overlay {
  /** `spacelink:…` */
  event: string
  /** Loaded when it is shown: `fetched`, which tries again the next time when it could not be. */
  view: ComponentType<OverlayProps>
}

/** One line for each dialog. */
const OVERLAYS: readonly Overlay[] = [
  { event: TEMPLATE_EVENT, view: fetched(null, () => import('./TemplatePicker')) },
  { event: COMPOSE_EVENT, view: fetched(null, () => import('./NoteComposer')) },
  { event: SLIDES_EVENT, view: fetched(null, () => import('./Slides')) },
  { event: WORKSPACES_EVENT, view: fetched(null, () => import('./WorkspacesDialog')) },
  { event: SAVE_EVENT, view: fetched(null, () => import('./outside/SaveDialog')) },
  { event: WEBSITE_EVENT, view: fetched(null, () => import('./publish/WebsiteDialog')) },
  { event: LOOK_EVENT, view: fetched(null, () => import('./look/LookDialog')) },
  { event: COMMENT_EVENT, view: fetched(null, async () => ({ default: (await loadComments()).AskComment })) },
]

/** `overlays` never changes while the app runs. */
export function Overlays({ overlays = OVERLAYS }: { overlays?: readonly Overlay[] }): JSX.Element {
  const [open, setOpen] = useState<ReadonlyMap<string, { detail: unknown; count: number }>>(new Map())

  useEffect(() => {
    const listeners = overlays.map(({ event }) => {
      const listener = (heard: Event): void => {
        const detail: unknown = (heard as CustomEvent).detail
        // Asked for again while it is open, it starts anew with what is asked now.
        setOpen((now) => new Map(now).set(event, { detail, count: (now.get(event)?.count ?? 0) + 1 }))
      }
      window.addEventListener(event, listener)
      return () => window.removeEventListener(event, listener)
    })
    return () => listeners.forEach((stop) => stop())
  }, [overlays])

  const close = (event: string): void =>
    setOpen((now) => {
      const next = new Map(now)
      next.delete(event)
      return next
    })

  return (
    <>
      {overlays.map(({ event, view: View }) => {
        const shown = open.get(event)
        if (!shown) return null
        return (
          // Nothing while it loads: the app behind it stays as it was.
          <Guard
            key={`${event} ${shown.count}`}
            quiet
            onError={(reason) => {
              useAppStore.getState().pushToast(`Could not open that. ${reason}`, 'error')
              close(event)
            }}
          >
            <Suspense fallback={null}>
              <View detail={shown.detail} onClose={() => close(event)} />
            </Suspense>
          </Guard>
        )
      })}
    </>
  )
}

export default Overlays
