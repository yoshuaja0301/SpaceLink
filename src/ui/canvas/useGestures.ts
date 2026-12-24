/** SpaceLink — from the events of the pointer to the gestures of `gestures.ts`. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react'

import { nodesById, toCanvas } from '../../core/canvas/geometry'
import type { Handle, Point } from '../../core/canvas/geometry'
import { kindOf } from '../../core/canvas/types'
import type { Side } from '../../core/canvas/types'
import type { MenuRequest } from './CanvasMenu'
import { begin, beginPinch, follow, followPinch, wheeled } from './gestures'
import type { Board, Gesture, Hit, Pinch, Press, Shown } from './gestures'
import type { Sheet } from './useSheet'
import type { Viewport } from './viewport'

/** How far the pointer may slip in a click, in px. */
const SLIP = { mouse: 4, touch: 9 }
const LONG_PRESS_MS = 500

/** These want the pointer for themselves. */
const BUSY = 'button, input, textarea, select, summary, audio, video, iframe, [role="grid"], [role="separator"], .base-bar, .file-plain'
const TYPED_IN = '.canvas-text-input, .canvas-line-input'

/** What of the canvas an element of the page is. */
export function hitOf(target: Element): Hit {
  const dot = target.closest<HTMLElement>('[data-dot]')
  if (dot) return { on: 'dot', id: dot.dataset.of!, side: dot.dataset.dot as Side }
  const handle = target.closest<HTMLElement>('[data-handle]')
  if (handle) return { on: 'handle', id: handle.dataset.of!, handle: handle.dataset.handle as Handle }
  const edge = target.closest<HTMLElement | SVGElement>('[data-edge]')
  if (edge) return { on: 'edge', id: edge.dataset.edge! }
  const node = target.closest<HTMLElement>('[data-node]')
  if (node) return { on: 'card', id: node.dataset.node! }
  const group = target.closest<HTMLElement>('[data-group]')
  if (group) return { on: 'group', id: group.dataset.group! }
  return { on: 'nothing' }
}

interface Going {
  hit: Hit
  press: Press
  pointer: number
  gesture: Gesture | null
  moved: boolean
  timer?: ReturnType<typeof setTimeout>
}

export interface Gestures {
  shown: Shown | null
  /** The card under the mouse. */
  over: string | null
  holdsSpace: boolean
  setSpace(on: boolean): void
  /** Whether there was something to stop. */
  cancel(): boolean
  /** Edits a card, or opens what is in it. */
  enter(id: string): void
  handlers: {
    onPointerDown(event: ReactPointerEvent): void
    onPointerMove(event: ReactPointerEvent): void
    onPointerUp(event: ReactPointerEvent): void
    onPointerCancel(event: ReactPointerEvent): void
    onPointerLeave(): void
    onClickCapture(event: ReactMouseEvent): void
    onDoubleClick(event: ReactMouseEvent): void
    onContextMenu(event: ReactMouseEvent): void
  }
}

export function useGestures(sheet: Sheet, viewport: Viewport, root: RefObject<HTMLElement | null>, openMenu: (request: MenuRequest) => void): Gestures {
  const [shown, setShown] = useState<Shown | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [holdsSpace, setHoldsSpace] = useState(false)
  const latest = useRef({ sheet, openMenu, holdsSpace })
  latest.current = { sheet, openMenu, holdsSpace }

  const inner = useMemo(() => {
    const fingers = new Map<number, Point>()
    let going: Going | null = null
    let pinch: Pinch | null = null
    let frame = 0
    let last: Press | null = null
    /** The click that ends a drag is not a click. */
    let swallow = false
    let pointer = 'mouse'
    let longPressed = false

    const pressOf = (event: ReactPointerEvent | ReactMouseEvent): Press => {
      const { left, top } = root.current!.getBoundingClientRect()
      return {
        x: event.clientX - left,
        y: event.clientY - top,
        button: event.button,
        pointer: 'pointerType' in event ? event.pointerType : pointer,
        shift: event.shiftKey,
        alt: event.altKey,
        mod: event.ctrlKey || event.metaKey,
        space: latest.current.holdsSpace,
      }
    }

    const board = (): Board => {
      const { model, chosen, canChange } = latest.current.sheet
      return { model, view: viewport.get(), chosen, locked: !canChange }
    }

    const draw = (): void => {
      frame = 0
      if (!going?.gesture || !last) return
      const next = follow(going.gesture, last, board())
      if (next.view) viewport.set(next.view)
      else setShown(next)
    }

    const stop = (): void => {
      if (going?.timer) clearTimeout(going.timer)
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      going = null
      last = null
      setShown(null)
    }

    /** What a press without a movement does. */
    const tap = ({ hit, press }: Going): void => {
      const { sheet: now } = latest.current
      if (press.button === 2 || press.space) return
      const touch = press.pointer === 'touch'
      switch (hit.on) {
        case 'nothing':
          now.choose([])
          return
        case 'edge':
          now.chooseEdge(hit.id)
          return
        case 'dot':
          now.pickTarget(hit.id)
          return
        // The corners lie over the card, and on a small one over much of it.
        case 'handle':
        case 'card':
        case 'group':
          if (press.shift || now.several) return now.toggle(hit.id)
          if (touch && now.chosen.size === 1 && now.chosen.has(hit.id)) return enter(hit.id)
          now.choose([hit.id])
      }
    }

    /** Edits a card, or opens what is in it. */
    const enter = (id: string): void => {
      const { sheet: now } = latest.current
      const card = nodesById(now.model.nodes).get(id)
      if (!card) return
      const kind = kindOf(card)
      if (kind === 'text' || kind === 'group') now.edit({ what: 'card', id })
      else now.open(id)
    }

    const finish = (done: Going, press: Press): void => {
      const { sheet: now, openMenu: open } = latest.current
      if (!done.gesture) return
      const end = follow(done.gesture, press, board())
      if (end.view) return viewport.set(end.view)
      if (end.change && !now.change(end.change)) return
      if (end.chosen) now.choose(end.chosen)
      if (end.change && done.gesture.does === 'move') now.say(end.chosen ? 'Copied.' : 'Moved.')
      if (end.arrow && done.gesture.does === 'arrow') {
        const { id, side } = done.gesture
        if (end.arrow.over !== null) return now.connect(id, end.arrow.over, side, end.arrow.to.side)
        const { left, top } = root.current!.getBoundingClientRect()
        const { x, y } = toCanvas(viewport.get(), press)
        open({ kind: 'new', x: left + press.x, y: top + press.y, at: { x, y }, arrow: { from: id, side } })
      }
    }

    const menuAt = (hit: Hit, clientX: number, clientY: number): void => {
      const { sheet: now, openMenu: open } = latest.current
      const { left, top } = root.current!.getBoundingClientRect()
      const at = toCanvas(viewport.get(), { x: clientX - left, y: clientY - top })
      if (hit.on === 'edge') now.chooseEdge(hit.id)
      else if (hit.on === 'nothing') now.choose([])
      else if (!now.chosen.has(hit.id)) now.choose([hit.id])
      open({ kind: hit.on === 'edge' ? 'edge' : hit.on === 'nothing' ? 'sheet' : 'card', x: clientX, y: clientY, at })
    }

    const handlers: Gestures['handlers'] = {
      onPointerDown(event) {
        const target = event.target as Element
        swallow = false
        longPressed = false
        pointer = event.pointerType
        const press = pressOf(event)
        if (press.pointer === 'touch') {
          // The first finger of a touch. One before it whose card went away under it was never seen to lift.
          if (event.isPrimary) {
            // Its menu would come under this one.
            stop()
            fingers.clear()
            pinch = null
          }
          fingers.set(event.pointerId, press)
          if (fingers.size === 2) {
            stop()
            const [a, b] = [...fingers.values()]
            pinch = beginPinch(viewport.get(), a!, b!)
            swallow = true
            return
          }
          if (fingers.size > 2) return
        }
        const hit = hitOf(target)
        if (target.closest(TYPED_IN)) return
        const { sheet: now } = latest.current
        now.edit(null)
        now.setConnecting(null)
        if (press.button === 1) event.preventDefault()
        if (target.closest(BUSY) && hit.on !== 'dot' && hit.on !== 'handle') {
          // Used without being dragged; the card it is in is chosen all the same.
          if ((hit.on === 'card' || hit.on === 'group') && !now.chosen.has(hit.id) && !press.shift) now.choose([hit.id])
          return
        }
        going = { hit, press, pointer: event.pointerId, gesture: begin(hit, press, board()), moved: false }
        if (press.pointer === 'touch') {
          const [x, y] = [event.clientX, event.clientY]
          going.timer = setTimeout(() => {
            stop()
            longPressed = true
            swallow = true
            // Drawn before the menu is made, which is about the card that is chosen by then.
            flushSync(() => menuAt(hit, x, y))
          }, LONG_PRESS_MS)
        }
      },

      onPointerMove(event) {
        const press = pressOf(event)
        if (press.pointer === 'touch' && fingers.has(event.pointerId)) {
          fingers.set(event.pointerId, press)
          if (pinch && fingers.size >= 2) {
            const [a, b] = [...fingers.values()]
            viewport.set(followPinch(pinch, a!, b!))
            return
          }
        }
        if (!going) {
          if (press.pointer !== 'touch' && event.buttons === 0) {
            const hit = hitOf(event.target as Element)
            setOver(hit.on === 'card' || hit.on === 'dot' || hit.on === 'handle' ? hit.id : null)
          }
          return
        }
        if (event.pointerId !== going.pointer) return
        // Let go where it was not heard: outside the sheet, before it moved far enough to be a drag.
        if (press.pointer !== 'touch' && event.buttons === 0) return stop()
        if (!going.moved) {
          const slip = press.pointer === 'touch' ? SLIP.touch : SLIP.mouse
          if (Math.hypot(press.x - going.press.x, press.y - going.press.y) < slip) return
          going.moved = true
          swallow = true
          if (going.timer) clearTimeout(going.timer)
          // Not before: a captured pointer would take the click from a link.
          root.current!.setPointerCapture?.(event.pointerId)
          const { hit, gesture } = going
          const { sheet: now } = latest.current
          if (gesture?.does === 'move' && 'id' in hit && !now.chosen.has(hit.id)) now.choose([hit.id])
          if (gesture?.does === 'choose' && !press.shift) now.choose([])
        }
        last = press
        if (!frame) frame = requestAnimationFrame(draw)
      },

      onPointerUp(event) {
        fingers.delete(event.pointerId)
        if (pinch) {
          if (fingers.size < 2) pinch = null
          return
        }
        if (!going || event.pointerId !== going.pointer) return
        const done = going
        const press = pressOf(event)
        stop()
        if (done.moved) finish(done, press)
        else tap(done)
      },

      onPointerCancel(event) {
        fingers.delete(event.pointerId)
        if (fingers.size < 2) pinch = null
        stop()
      },

      onPointerLeave: () => setOver(null),

      onClickCapture(event) {
        if (!swallow) return
        swallow = false
        event.preventDefault()
        event.stopPropagation()
      },

      onDoubleClick(event) {
        const target = event.target as Element
        if (target.closest(`${BUSY}, ${TYPED_IN}, a`)) return
        const hit = hitOf(target)
        const { sheet: now } = latest.current
        if (hit.on === 'edge') return now.edit({ what: 'edge', id: hit.id })
        // With a finger the second tap has done it already.
        if (hit.on === 'card' || hit.on === 'handle') return pointer === 'touch' ? undefined : enter(hit.id)
        if (hit.on !== 'nothing' && hit.on !== 'group') return
        if (now.canChange) now.addText(toCanvas(viewport.get(), pressOf(event)))
        else now.say(now.readOnly ?? 'This canvas is locked.')
      },

      onContextMenu(event) {
        const target = event.target as Element
        // The browser's own menu has the spelling, and what a link can do.
        if (target.closest(TYPED_IN)) return
        event.preventDefault()
        event.stopPropagation()
        stop()
        fingers.clear()
        pinch = null
        if (pointer === 'touch') {
          longPressed = true
          swallow = true
        }
        menuAt(hitOf(target), event.clientX, event.clientY)
      },
    }

    return {
      handlers,
      enter,
      cancel(): boolean {
        const was = going !== null && going.moved
        stop()
        return was
      },
      /** The lift of the finger after a long press must not become a click: it would close the menu. */
      onTouchEnd(event: TouchEvent): void {
        if (!longPressed || !event.cancelable) return
        event.preventDefault()
        longPressed = false
      },
      onWheel(event: WheelEvent): void {
        const target = event.target as Element
        const zoom = event.ctrlKey || event.metaKey
        if (!zoom && scrollsInside(target, event, latest.current.sheet.chosen)) return
        event.preventDefault()
        const { left, top, height } = root.current!.getBoundingClientRect()
        const wheel = { x: event.clientX - left, y: event.clientY - top, dx: event.deltaX, dy: event.deltaY, unit: event.deltaMode, shift: event.shiftKey, zoom }
        viewport.set(wheeled(viewport.get(), wheel, height))
        // What is held goes along with the pointer, over another place of the canvas now.
        if (going?.moved && !frame) frame = requestAnimationFrame(draw)
      },
    }
  }, [viewport, root])

  useEffect(() => {
    const element = root.current!
    // React listens to both without the right to stop them.
    element.addEventListener('wheel', inner.onWheel, { passive: false })
    element.addEventListener('touchend', inner.onTouchEnd, { passive: false })
    return () => {
      element.removeEventListener('wheel', inner.onWheel)
      element.removeEventListener('touchend', inner.onTouchEnd)
      inner.cancel()
    }
  }, [inner, root])

  return { shown, over, holdsSpace, setSpace: setHoldsSpace, cancel: inner.cancel, enter: inner.enter, handlers: inner.handlers }
}

/** Whether the wheel is for the inside of a card: one that is chosen or written in, and has more that way. */
function scrollsInside(target: Element, { deltaX, deltaY }: WheelEvent, chosen: ReadonlySet<string>): boolean {
  const card = target.closest<HTMLElement>('[data-node]')
  if (!card || !(chosen.has(card.dataset.node!) || target.closest(TYPED_IN))) return false
  for (let element: Element | null = target; element && element !== card; element = element.parentElement) {
    const { overflowY, overflowX } = getComputedStyle(element)
    const down = /auto|scroll/.test(overflowY) && (deltaY < 0 ? element.scrollTop > 0 : deltaY > 0 && element.scrollTop + element.clientHeight < element.scrollHeight - 1)
    const across = /auto|scroll/.test(overflowX) && (deltaX < 0 ? element.scrollLeft > 0 : deltaX > 0 && element.scrollLeft + element.clientWidth < element.scrollWidth - 1)
    if (down || across) return true
  }
  return false
}
