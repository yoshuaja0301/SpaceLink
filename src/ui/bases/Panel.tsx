/**
 * SpaceLink — what opens under a button of the toolbar of a base: a small
 * dialog beside it, or a sheet at the bottom of a phone.
 *
 * It hangs on the body, because a pane cuts off what sticks out of it.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, ReactNode, SyntheticEvent } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { isTab } from '../focus'
import { Icon } from '../Icon'

const STOPS = 'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]'

export interface PanelProps {
  title: string
  /** The button it belongs to, which gets the focus back. */
  anchor: HTMLElement | null
  narrow: boolean
  onClose(): void
  children: ReactNode
}

/** For React it is inside a slide or a card of a canvas, and what is pressed here would be pressed there too. */
const keep = (event: SyntheticEvent): void => event.stopPropagation()

export function Panel({ title, anchor, narrow, onClose, children }: PanelProps): JSX.Element {
  const box = useRef<HTMLDivElement | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight: number } | null>(null)

  useLayoutEffect(() => {
    if (narrow || !anchor) return undefined
    const put = (): void => {
      const from = anchor.getBoundingClientRect()
      const width = box.current?.offsetWidth ?? 0
      const top = from.bottom + 4
      setPlace({
        left: Math.max(8, Math.min(from.left, window.innerWidth - width - 8)),
        top: Math.min(top, Math.max(8, window.innerHeight - 200)),
        maxHeight: Math.max(192, window.innerHeight - top - 8),
      })
    }
    put()
    window.addEventListener('resize', put)
    return () => window.removeEventListener('resize', put)
  }, [anchor, narrow])

  // Until it has its place it is not seen, and cannot have the focus.
  const isSeen = narrow || place !== null
  useEffect(() => {
    if (isSeen && !box.current?.contains(document.activeElement)) {
      // On a phone a field would bring up the keyboard over half of what was asked for.
      const first = narrow ? null : box.current?.querySelector<HTMLElement>('[data-first]') ?? box.current?.querySelector<HTMLElement>(STOPS)
      ;(first ?? box.current)?.focus({ preventScroll: true })
    }
  }, [isSeen, narrow])

  useEffect(() => {
    const away = (event: PointerEvent): void => {
      const target = event.target as Element
      // Menus and questions that were opened from here stand beside it in the page.
      if (box.current?.contains(target) || anchor?.contains(target) || target.closest?.('.context-menu, .modal-backdrop, .toast')) return
      // A field writes what was typed when it is left, and one that is taken out of the page hears of no leaving.
      if (box.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
      close.current()
    }
    document.addEventListener('pointerdown', away, true)
    const panel = box.current
    return () => {
      document.removeEventListener('pointerdown', away, true)
      // Only what is lost with the panel: a click elsewhere has put the focus where it is wanted.
      if (panel?.contains(document.activeElement) || document.activeElement === document.body) anchor?.focus({ preventScroll: true })
    }
  }, [anchor, narrow])

  // A field that is done, or a row that is taken out, goes with the focus in it, and the next key would go nowhere.
  useEffect(() => {
    const panel = box.current
    if (!panel || typeof MutationObserver !== 'function') return undefined
    const observer = new MutationObserver(() => {
      if (document.activeElement === document.body) panel.focus({ preventScroll: true })
    })
    observer.observe(panel, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      close.current()
    } else if (isTab(event)) {
      const stops = [...(box.current?.querySelectorAll<HTMLElement>(STOPS) ?? [])]
      const edge = event.shiftKey ? stops[0] : stops[stops.length - 1]
      if (stops.length > 0 && (document.activeElement === edge || document.activeElement === box.current)) {
        event.preventDefault()
        ;(event.shiftKey ? stops[stops.length - 1] : stops[0])!.focus()
      }
    }
    // What is typed here is meant for nothing else.
    event.stopPropagation()
  }

  return createPortal(
    <div
      ref={box}
      className={narrow ? 'base-panel is-sheet' : 'base-panel'}
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      style={narrow ? undefined : (place ?? { left: 0, top: 0, visibility: 'hidden' })}
      onKeyDown={onKeyDown}
      onPointerDown={keep}
      onClick={keep}
      onDoubleClick={keep}
      onContextMenu={keep}
    >
      <div className="base-panel-head">
        <h3>{title}</h3>
        <button type="button" className="btn btn-ghost base-icon-button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {children}
    </div>,
    document.body,
  )
}
