/**
 * SpaceLink — the guardian: what in the notes is worth a second look. This
 * holds the names, the dot and the ways in. The rules, the runner and the panel
 * are fetched once the browser has nothing better to do.
 */
import { Suspense, createElement, lazy, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useAppStore } from '../../state/store'
import { Guard } from '../Guard'
import { useReview } from '../reviewState'
import type { Pack } from './types'

const store = () => useAppStore.getState()
const Guardian = lazy(() => import('../Guardian'))

const open = (): void => store().openView('review')

async function writeWeek(): Promise<void> {
  try {
    await (await import('../useWeeklyReview')).writeThisWeek()
  } catch (error) {
    console.error(error)
    store().pushToast('The review note was not written. Check the connection and try again.', 'error')
  }
}

/** The runner, which nobody waits for: first the notes are to be on the screen. */
function Background(): ReactElement | null {
  const there = useAppStore((state) => state.adapter !== null)
  const ready = useAppStore((state) => state.adapter !== null && !state.loading)
  const [isIdle, setIdle] = useState(false)
  useEffect(() => {
    if (!ready || isIdle) return undefined
    const go = (): void => setIdle(true)
    // Safari has no `requestIdleCallback`.
    if (typeof requestIdleCallback !== 'function') {
      const timer = setTimeout(go, 2_000)
      return () => clearTimeout(timer)
    }
    const handle = requestIdleCallback(go, { timeout: 5_000 })
    return () => cancelIdleCallback(handle)
  }, [ready, isIdle])
  if (!there || !isIdle) return null
  return createElement(Guard, { quiet: true, children: createElement(Suspense, { fallback: null }, createElement(Guardian)) })
}

export const review: Pack = {
  commands: () => [
    { id: 'review:open', title: 'Open review', section: 'View', enabled: () => store().adapter !== null, run: open },
    {
      id: 'review:week',
      title: "Write this week's review note",
      section: 'File',
      enabled: () => store().adapter?.writable === true,
      run: writeWeek,
    },
  ],
  useRibbon() {
    const isNew = useReview((state) => state.isNew)
    return [{ icon: 'shield', label: isNew ? 'Review, something new' : 'Review', badge: isNew ? 'dot' : 0, run: open }]
  },
  tabs: { review: { title: () => 'Review', icon: 'shield', view: lazy(() => import('../ReviewPanel')) } },
  background: Background,
}
