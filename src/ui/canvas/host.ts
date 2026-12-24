/** SpaceLink — what every card of a canvas needs from the canvas around it. */
import { createContext, startTransition, useContext, useEffect, useState } from 'react'

import type { RenderContext } from '../../core/markdown/render'
import type { NotePath } from '../../types'
import { useRenderContext } from '../useRenderContext'

export interface CardHost {
  /** The canvas. */
  path: NotePath
  render: RenderContext
}

const Host = createContext<CardHost | null>(null)
export const CardHostProvider = Host.Provider

export function useCardHost(): CardHost {
  const host = useContext(Host)
  if (!host) throw new Error('A card stands on a canvas')
  return host
}

/** How long the vault must rest before every card is looked at again, in ms. */
const SETTLE_MS = 250

/**
 * One context for all the cards. It is another one at every key typed in any
 * note, and hundreds of cards would be drawn anew for each; so they follow a
 * moment later, and let go whenever there is something more pressing.
 */
export function useSharedContext(path: NotePath): RenderContext {
  const latest = useRenderContext(path)
  const [settled, setSettled] = useState(latest)
  useEffect(() => {
    if (latest === settled) return undefined
    const timer = setTimeout(() => startTransition(() => setSettled(latest)), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [latest, settled])
  return settled.currentPath === path ? settled : latest
}
