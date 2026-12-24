/**
 * SpaceLink — following a link of a rendered note from outside the reading
 * view: from the card of a link, or from a slide.
 */
import { useEffect, useRef } from 'react'

import { useAppStore } from '../state/store'
import type { AppState } from '../state/store'
import type { NotePath } from '../types'
import { openAppLink, searchFor } from './appLinks'
import { openTarget, ownerIn, targetOf } from './noteLinks'

/**
 * Follow the link at `at`, in a note shown on its own in `page`. `left`: the
 * app shows something else now, and what lies over it can go. `stayed`: it was
 * done on the page. Null: there is no link, or one that is for the browser.
 */
export function followLink(
  at: Element,
  { page, path, newTab }: { page: Element; path: NotePath; newTab: boolean },
): 'left' | 'stayed' | null {
  const tag = at.closest<HTMLElement>('.tag')
  if (tag) {
    searchFor(`tag:${tag.dataset.tag ?? (tag.textContent ?? '').replace(/^#/, '')}`)
    return 'left'
  }
  const link = at.closest<HTMLElement>('.internal-link')
  if (link) {
    if (link.dataset.app) openAppLink(link.dataset.app)
    else if (link.dataset.href) openTarget(targetOf(link), ownerIn(link, path), newTab)
    return 'left'
  }
  const title = at.closest('.embed-title')
  const embed = title?.closest<HTMLElement>('.embed')
  if (embed?.dataset.href) {
    // It was written in whatever note *contains* the embed.
    openTarget(embed.dataset.href, ownerIn(embed.parentElement, path), newTab)
    return 'left'
  }
  const href = at.closest('a')?.getAttribute('href')
  if (!href?.startsWith('#')) return null
  const place = [...page.querySelectorAll('[id]')].find(({ id }) => `#${id}` === href)
  place?.scrollIntoView?.({ block: 'nearest' })
  return 'stayed'
}

const activeIn = ({ panes, activePaneId }: AppState) => {
  const pane = panes.find(({ id }) => id === activePaneId)
  return pane?.tabs.find(({ id }) => id === pane.activeTabId)
}

/** `left`, for what follows its links itself: a base in the note, or a canvas. */
export function useLeft(onLeft: () => void): void {
  const latest = useRef(onLeft)
  latest.current = onLeft
  useEffect(
    () =>
      useAppStore.subscribe((state, before) => {
        // Another device can rename the note behind this, or delete it. Nobody left then.
        if (state.panes === before.panes || state.renamed !== before.renamed) return
        const [now, was] = [activeIn(state), activeIn(before)]
        const isGone = !state.panes.some(({ tabs }) => tabs.some(({ id }) => id === was?.id))
        if (now && !isGone && (now.id !== was?.id || now.path !== was.path)) latest.current()
      }),
    [],
  )
}
