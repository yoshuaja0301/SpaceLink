/**
 * SpaceLink — which part of a canvas is on the screen.
 *
 * The view changes on every frame of a movement, so it is not in the state of
 * a component: the layers hear of it and move themselves. A component is drawn
 * again only when another part of the canvas has to be in the page, and then
 * in the background, so that the movement goes on meanwhile.
 */
import { createContext, startTransition, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'

import { isInside, seenBy } from '../../core/canvas/geometry'
import type { Box, Size, View } from '../../core/canvas/geometry'

/** Below this cards are too small to read, and show their names only. */
export const FAR = 0.35

/** What has to be in the page: what is seen, and half a screen more on every side. */
export interface Region {
  box: Box
  far: boolean
}

export interface Viewport {
  get(): View
  set(view: View): void
  size(): Size
  region(): Region
  subscribe(listener: () => void): () => void
}

const grown = (box: Box, by: number): Box => ({
  x: box.x - box.width * by,
  y: box.y - box.height * by,
  width: box.width * (1 + 2 * by),
  height: box.height * (1 + 2 * by),
})

const holds = (outer: Box, inner: Box): boolean =>
  isInside(inner, outer) && isInside({ x: inner.x + inner.width, y: inner.y + inner.height }, outer)

export function createViewport(size: () => Size, first: View = { x: 0, y: 0, zoom: 1 }): Viewport {
  let view = first
  const listeners = new Set<() => void>()
  const regionNow = (): Region => ({ box: grown(seenBy(view, size()), 0.5), far: view.zoom < FAR })
  let region = regionNow()
  return {
    get: () => view,
    set(next) {
      if (next.x === view.x && next.y === view.y && next.zoom === view.zoom) return
      view = next
      const seen = seenBy(view, size())
      const enough = holds(region.box, grown(seen, 0.1)) && region.box.width < seen.width * 4
      if (!enough || region.far !== view.zoom < FAR) region = regionNow()
      for (const listener of [...listeners]) listener()
    },
    size,
    region: () => region,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

export const ViewportContext = createContext<Viewport>(createViewport(() => ({ width: 1, height: 1 })))
export const useViewport = (): Viewport => useContext(ViewportContext)

/** Moves `layer` with the view, without drawing it again. */
export function useFollowsView(layer: RefObject<HTMLElement | null>, onView?: (view: View) => void): void {
  const viewport = useViewport()
  useLayoutEffect(() => {
    const place = (): void => {
      const { x, y, zoom } = viewport.get()
      layer.current!.style.transform = `scale(${zoom}) translate(${-x}px, ${-y}px)`
      onView?.(viewport.get())
    }
    place()
    return viewport.subscribe(place)
  }, [viewport, layer, onView])
}

/** The part of the canvas that has to be in the page. */
export function useRegion(): Region {
  const viewport = useViewport()
  const [region, setRegion] = useState(viewport.region)
  useEffect(() => {
    const look = (): void => {
      const now = viewport.region()
      startTransition(() => setRegion(now))
    }
    look()
    return viewport.subscribe(look)
  }, [viewport])
  return region
}

export function useZoom(): number {
  const viewport = useViewport()
  return useSyncExternalStore(viewport.subscribe, () => viewport.get().zoom)
}

/** Whether `box` is large enough on the screen to be worked on with dots and corners around it. */
export function useIsRoomy(box: Size | null, least: number): boolean {
  const viewport = useViewport()
  return useSyncExternalStore(viewport.subscribe, () => box !== null && Math.min(box.width, box.height) * viewport.get().zoom >= least)
}

/** Where each canvas was left in each pane, for when its tab is shown again. */
const places = new Map<string, View>()
export const placeOf = (key: string): View | undefined => places.get(key)
export const keepPlace = (key: string, view: View): void => void places.set(key, view)

/** The least that shows `box` whole; the view itself when it does already. */
export function showing(view: View, size: Size, box: Box, space = 24): View {
  const seen = seenBy(view, size)
  const gap = space / view.zoom
  const by = (start: number, length: number, from: number, room: number): number => {
    // What is larger than the screen is shown from its beginning.
    if (start - gap < from || length + 2 * gap > room) return start - gap
    return Math.max(from, start + length + gap - room)
  }
  if (holds(seen, box)) return view
  return { ...view, x: by(box.x, box.width, seen.x, seen.width), y: by(box.y, box.height, seen.y, seen.height) }
}

