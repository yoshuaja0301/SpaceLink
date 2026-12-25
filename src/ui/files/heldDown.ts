/**
 * SpaceLink — the menu of a row in the list of files for a finger that is held
 * down on it. Some browsers for phones open one by themselves, and others, such
 * as Safari's on an iPhone, never do.
 */
import { useEffect, useRef } from 'react'
import type { TouchEvent } from 'react'

/** Shorter than the browsers that do it themselves wait, and than a drag takes to begin. */
const HELD_MS = 450
/** A finger that lies still moves as much as this. */
const STILL = 10

interface Held {
  x: number
  y: number
  timer: ReturnType<typeof setTimeout>
  isOpen: boolean
}

export function useHeldDown() {
  const held = useRef<Held | null>(null)
  const letGo = (): void => {
    if (held.current && !held.current.isOpen) clearTimeout(held.current.timer)
    held.current = null
  }
  useEffect(() => letGo, [])

  return {
    onTouchStart(event: TouchEvent): void {
      letGo()
      const [finger, another] = Array.from(event.touches)
      const target = event.target as Element
      const row = target.closest('[role="treeitem"]')
      if (!finger || another || !row || target.closest('input')) return
      const { clientX: x, clientY: y } = finger
      const timer = setTimeout(() => {
        if (held.current) held.current.isOpen = true
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      }, HELD_MS)
      held.current = { x, y, timer, isOpen: false }
    },
    onTouchMove(event: TouchEvent): void {
      const from = held.current
      const finger = event.touches[0]
      if (from && !from.isOpen && finger && Math.hypot(finger.clientX - from.x, finger.clientY - from.y) > STILL) letGo()
    },
    onTouchEnd(event: TouchEvent): void {
      // The click that comes with it would open the file, or close the menu.
      if (held.current?.isOpen && event.cancelable) event.preventDefault()
      letGo()
    },
    onTouchCancel: letGo,
    onContextMenuCapture(): void {
      if (held.current && !held.current.isOpen) letGo()
    },
  }
}
