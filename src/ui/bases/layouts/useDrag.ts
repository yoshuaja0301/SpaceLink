/**
 * SpaceLink — taking a card with the mouse or a finger and putting it down.
 *
 * What can be taken has `data-drag`, where it can be put has `data-drop`; both
 * are plain texts that the caller reads. A mouse has to move 5 px first, so
 * that a click stays a click. A finger has to rest for 300 ms, so that a list
 * can still be scrolled by its cards.
 *
 * Nothing is drawn by React while it lasts: what is under the pointer and the
 * copy that follows it are marked on the page itself, as this runs with every
 * move of the pointer.
 */
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

const MOUSE_SLOP = 5
const FINGER_SLOP = 10
const PRESS_MS = 300
/** This near an edge, what can be scrolled there is. */
const EDGE = 44
/** So many px in one frame of a screen that is drawn 60 times a second. */
const SPEED = 14
const FRAME_MS = 1000 / 60

interface Held {
  source: HTMLElement
  id: string
  pointer: number
  x: number
  y: number
  /** Where in the card it was taken. */
  dx: number
  dy: number
  ghost: HTMLElement | null
  over: HTMLElement | null
}

/** Scrolls whatever is under the pointer and can go further that way, by `step` px. */
function scrollAt(x: number, y: number, root: HTMLElement, step: number): boolean {
  let scrolled = false
  let element = document.elementFromPoint(x, y)
  if (!element || !root.contains(element)) element = root
  const way = (at: number, from: number, to: number): number => (at < from + EDGE ? -1 : at > to - EDGE ? 1 : 0)
  let across = false
  let down = false
  for (; element && element !== document.documentElement; element = element.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(element)
    const box = element.getBoundingClientRect()
    if (!across && /auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth) {
      across = true
      const before = element.scrollLeft
      element.scrollLeft += way(x, box.left, box.right) * step
      scrolled ||= element.scrollLeft !== before
    }
    if (!down && /auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight) {
      down = true
      const before = element.scrollTop
      element.scrollTop += way(y, box.top, box.bottom) * step
      scrolled ||= element.scrollTop !== before
    }
  }
  return scrolled
}

/**
 * `drop` is told what was put where. Gives whether something is held now; the
 * caller had better not take away what is held, as a finger on it would then
 * scroll the page.
 */
export function useDrag(root: RefObject<HTMLElement | null>, drop: (id: string, onto: string) => void): RefObject<boolean> {
  const latest = useRef(drop)
  latest.current = drop
  const holding = useRef(false)
  const [, draw] = useState(0)

  useEffect(() => {
    const area = root.current
    if (!area) return undefined
    let held: Held | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    let drawn: number | undefined

    const mark = (over: HTMLElement | null): void => {
      if (!held || held.over === over) return
      held.over?.removeAttribute('data-over')
      over?.setAttribute('data-over', '')
      held.over = over
    }
    const look = (): void => {
      if (!held?.ghost) return
      held.ghost.style.transform = `translate(${held.x - held.dx}px, ${held.y - held.dy}px)`
      const under = document.elementFromPoint(held.x, held.y)?.closest<HTMLElement>('[data-drop]') ?? null
      mark(under && area.contains(under) ? under : null)
    }
    const run = (now: number): void => {
      if (!held?.ghost) return
      // By the time that went by, as many screens are drawn 120 times a second; and no jump after a pause.
      const step = SPEED * Math.min(1, (now - (drawn ?? now)) / FRAME_MS)
      drawn = now
      if (step > 0 && scrollAt(held.x, held.y, area, step)) look()
      frame = requestAnimationFrame(run)
    }
    const start = (): void => {
      if (!held || held.ghost) return
      const box = held.source.getBoundingClientRect()
      held.dx = held.x - box.left
      held.dy = held.y - box.top
      const ghost = held.source.cloneNode(true) as HTMLElement
      for (const one of [ghost, ...ghost.querySelectorAll('[id]')]) one.removeAttribute('id')
      ghost.classList.add('base-ghost')
      ghost.setAttribute('aria-hidden', 'true')
      ghost.inert = true
      ghost.style.width = `${box.width}px`
      document.body.append(ghost)
      held.ghost = ghost
      held.source.setAttribute('data-held', '')
      area.setAttribute('data-dragging', '')
      holding.current = true
      getSelection()?.removeAllRanges()
      look()
      drawn = undefined
      frame = requestAnimationFrame(run)
    }
    const end = (put: boolean): void => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
      window.removeEventListener('keydown', onKey, true)
      const was = held
      if (!was) return
      const onto = was.over?.dataset.drop
      mark(null)
      held = null
      if (!was.ghost) return
      was.ghost.remove()
      was.source.removeAttribute('data-held')
      area.removeAttribute('data-dragging')
      holding.current = false
      // The click that ends it is no click on the card.
      const swallow = (event: Event): void => {
        event.preventDefault()
        event.stopPropagation()
      }
      window.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', swallow, true), 50)
      if (put && onto !== undefined) latest.current(was.id, onto)
      draw((nth) => nth + 1)
    }

    const onMove = (event: PointerEvent): void => {
      if (!held || event.pointerId !== held.pointer) return
      const far = Math.hypot(event.clientX - held.x, event.clientY - held.y)
      if (!held.ghost) {
        if (event.pointerType === 'touch') {
          // Moved before it rested: that is scrolling.
          if (far > FINGER_SLOP) end(false)
          return
        }
        if (far < MOUSE_SLOP) return
        start()
      }
      held.x = event.clientX
      held.y = event.clientY
      look()
    }
    const onUp = (event: PointerEvent): void => {
      if (!held || event.pointerId !== held.pointer) return
      // What is there now: it may have been scrolled away since the last move.
      held.x = event.clientX
      held.y = event.clientY
      look()
      end(true)
    }
    const onCancel = (): void => end(false)
    const onKey = (event: KeyboardEvent): void => {
      if (!held?.ghost) return
      // No key does anything else while a card is held.
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') end(false)
    }
    const onDown = (event: PointerEvent): void => {
      // A second finger is a pinch and moves no card.
      if (held) return end(false)
      if (event.button !== 0 || event.ctrlKey || !(event.target instanceof Element)) return
      if (event.target.closest('input, select, textarea, [data-no-drag]')) return
      const source = event.target.closest<HTMLElement>('[data-drag]')
      if (!source || !area.contains(source)) return
      held = { source, id: source.dataset.drag!, pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0, ghost: null, over: null }
      if (event.pointerType === 'touch') timer = setTimeout(start, PRESS_MS)
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('blur', onCancel)
      window.addEventListener('keydown', onKey, true)
    }
    // Only a listener that is not passive can keep a finger from scrolling, and only one that was there before it came down.
    const onTouch = (event: TouchEvent): void => {
      if (held?.ghost && event.cancelable) event.preventDefault()
    }
    // A long press asks for the browser's own menu as well.
    const onMenu = (event: Event): void => {
      if (!held) return
      if (held.ghost) {
        event.preventDefault()
        event.stopPropagation()
      } else end(false)
    }
    // The browser would drag the picture or the text instead.
    const onNative = (event: Event): void => {
      if (held) event.preventDefault()
    }

    area.addEventListener('pointerdown', onDown)
    area.addEventListener('touchmove', onTouch, { passive: false })
    area.addEventListener('contextmenu', onMenu, true)
    area.addEventListener('dragstart', onNative)
    return () => {
      end(false)
      area.removeEventListener('pointerdown', onDown)
      area.removeEventListener('touchmove', onTouch)
      area.removeEventListener('contextmenu', onMenu, true)
      area.removeEventListener('dragstart', onNative)
    }
  }, [root])

  return holding
}
