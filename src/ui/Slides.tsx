/**
 * SpaceLink — a note shown as slides, over everything else: a line `---` is
 * where the next one begins (core/slides.ts).
 *
 * It starts at the slide of the cursor, and what is typed in the note
 * meanwhile, here or on another device, is on the slide at once.
 */
import type { JSX, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { slideAt, slidesOf } from '../core/slides'
import { useAppStore } from '../state/store'
import type { NotePath } from '../types'
import type { SlidesRequest } from './ask'
import { editorOfNote } from './editorOfNote'
import { isTab } from './focus'
import { Icon } from './Icon'
import { followLink, useLeft } from './followLink'
import type { OverlayProps } from './Overlays'
import { NotePage, noteHtml } from './Preview'
import { useRenderContext } from './useRenderContext'

/** The width at which the text has the size it has in a note: a wider screen shows it larger. */
const PLAIN_WIDTH = 760
const LARGEST = 2.4
/** A swipe is at least this long, in px, and more across than along. */
const SWIPE = 50
const USES_KEYS = 'input, select, textarea, audio, video, [contenteditable="true"]'
const STOPS = 'a[href], button, input, select, textarea, summary, audio[controls], video[controls], iframe, [contenteditable="true"], [tabindex]:not([tabindex="-1"])'
const USES_CLICKS = `a, button, summary, label, ${USES_KEYS}, .live-embed-body`

/** The slide the cursor is on; the first when the note is not open in an editor. */
function startOf(path: NotePath): number {
  const view = editorOfNote(path)
  return view ? Math.max(0, slideAt(slidesOf(view.state.doc.toString()), view.state.selection.main.head)) : 0
}

/** Full screen for as long as this is shown, where the browser allows it. Leaving that leaves the slides too. */
function useFullScreen(onLeave: () => void): void {
  const leave = useRef(onLeave)
  leave.current = onLeave
  useEffect(() => {
    // The whole page, so that a message over the slides is seen as well.
    const page = document.documentElement
    if (document.fullscreenElement || !page.requestFullscreen) return undefined
    let entered = false
    let over = false
    const back = (): void => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
    const onChange = (): void => {
      if (document.fullscreenElement) entered = true
      else if (entered && !over) leave.current()
    }
    document.addEventListener('fullscreenchange', onChange)
    page.requestFullscreen().then(
      () => {
        entered = true
        if (over) back()
      },
      () => {},
    )
    return () => {
      over = true
      document.removeEventListener('fullscreenchange', onChange)
      if (entered) back()
    }
  }, [])
}

export function Slides({ detail, onClose }: OverlayProps): JSX.Element | null {
  const { path } = detail as SlidesRequest
  const note = useAppStore((state) => state.notes.get(path))
  const content = note?.content ?? ''
  const slides = useMemo(() => slidesOf(content), [content])
  const count = slides.length
  const [wanted, setWanted] = useState(() => startOf(path))
  const index = Math.max(0, Math.min(wanted, count - 1))
  const go = useCallback((to: number) => setWanted(Math.max(0, Math.min(to, count - 1))), [count])

  const dialogRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const fitRef = useRef<HTMLDivElement | null>(null)
  const pageRef = useRef<HTMLDivElement | null>(null)
  const touch = useRef<{ x: number; y: number } | null>(null)
  const swiped = useRef(false)

  const ctx = useRenderContext(path)
  const text = slides[index]?.text
  const html = useMemo(
    // The line above keeps a slide that begins with `---` from being read as properties.
    () => (text === undefined ? '' : noteHtml(`\n${text}`, { ...ctx, showProperties: false, whole: content })),
    [content, ctx, text],
  )

  useFullScreen(onClose)
  useLeft(onClose)

  useEffect(() => {
    const before = document.activeElement
    stageRef.current?.focus()
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])

  // As large as the screen allows, and smaller when the slide is too tall, down
  // to half of that. What does not fit then is scrolled.
  useLayoutEffect(() => {
    const stage = stageRef.current
    const fit = fitRef.current
    if (!stage || !fit) return undefined
    const measure = (): void => {
      const most = Math.min(LARGEST, Math.max(1, stage.clientWidth / PLAIN_WIDTH))
      const fits = (size: number): boolean => {
        fit.style.zoom = String(size)
        return stage.scrollHeight <= stage.clientHeight
      }
      if (fits(most)) return
      let low = most / 2
      let high = most
      for (let step = 0; step < 6; step += 1) {
        const middle = (low + high) / 2
        if (fits(middle)) low = middle
        else high = middle
      }
      fits(low)
    }
    measure()
    // Pictures, formulas and diagrams come later.
    const later = new MutationObserver(measure)
    later.observe(fit, { childList: true, subtree: true })
    fit.addEventListener('load', measure, true)
    window.addEventListener('resize', measure)
    return () => {
      later.disconnect()
      fit.removeEventListener('load', measure, true)
      window.removeEventListener('resize', measure)
    }
  }, [html])

  useLayoutEffect(() => {
    if (stageRef.current) stageRef.current.scrollTop = 0
  }, [index])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const dialog = dialogRef.current
      // A question asked over the slides has the keys.
      if (!dialog || [...document.querySelectorAll('[aria-modal="true"]')].at(-1) !== dialog) return
      const target = event.target instanceof Element ? event.target : null
      const { key } = event
      // What is typed in a cell of a base, or a menu of it, ends before the slides do.
      if (target?.closest(key === 'Escape' ? '.base-panel, .base-field, .base-search' : '.base-panel')) return
      if (isTab(event)) {
        const stops = [...dialog.querySelectorAll<HTMLElement>(STOPS)].filter(
          // The focus does not go to what is not seen, such as the link of a heading, and would stay where it is.
          (stop) => !stop.matches(':disabled, [tabindex="-1"]') && stop.checkVisibility?.({ visibilityProperty: true }) !== false,
        )
        const now = document.activeElement as HTMLElement
        const at = stops.indexOf(now)
        const isIn = dialog.contains(now) && now !== stageRef.current
        // Within the slide the browser finds the next one itself.
        const next = event.shiftKey ? (at === 0 || !isIn ? stops.at(-1) : null) : at === stops.length - 1 || !isIn ? stops[0] : null
        if (!next) return
        event.preventDefault()
        next.focus()
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (key !== 'Escape' && target?.closest(USES_KEYS)) return
      // The space bar presses the button that has the focus.
      if (key === ' ' && target?.closest('button, summary')) return
      if (key === 'Escape') onClose()
      else if (key === 'ArrowRight' || key === 'PageDown' || (key === ' ' && !event.shiftKey)) go(index + 1)
      else if (key === 'ArrowLeft' || key === 'PageUp' || key === ' ') go(index - 1)
      else if (key === 'Home') go(0)
      else if (key === 'End') go(count - 1)
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [count, go, index, onClose])

  const onClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const target = event.target as Element
    if (swiped.current) {
      swiped.current = false
      event.preventDefault()
      return
    }
    if (pageRef.current?.contains(target) && !target.closest('.live-embed-body')) {
      const done = followLink(target, { page: pageRef.current, path, newTab: event.metaKey || event.ctrlKey })
      if (done !== null) {
        event.preventDefault()
        if (done === 'left') onClose()
        return
      }
    }
    // Text that was just selected is not a click, and what can be pressed is pressed.
    if (target.closest(USES_CLICKS) || window.getSelection()?.isCollapsed === false) return
    const { left, width } = event.currentTarget.getBoundingClientRect()
    go(event.clientX < left + width / 2 ? index - 1 : index + 1)
  }

  const onPointerUp = (event: ReactPointerEvent): void => {
    const start = touch.current
    touch.current = null
    if (!start) return
    const [across, along] = [event.clientX - start.x, event.clientY - start.y]
    if (Math.abs(across) < SWIPE || Math.abs(across) < Math.abs(along) * 1.5) return
    // Some browsers send a click after it, at once.
    swiped.current = true
    setTimeout(() => (swiped.current = false), 50)
    go(across < 0 ? index + 1 : index - 1)
  }

  return (
    <div
      ref={dialogRef}
      className="slides"
      role="dialog"
      aria-modal="true"
      aria-label={note ? `Presentation of ${note.parsed.title}` : 'Presentation'}
    >
      <div
        ref={stageRef}
        className="slides-stage"
        tabIndex={-1}
        onClick={onClick}
        onPointerDown={(event) => {
          touch.current = event.pointerType === 'touch' && event.isPrimary ? { x: event.clientX, y: event.clientY } : null
        }}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (touch.current = null)}
      >
        <div ref={fitRef} className="slides-fit">
          {count > 0 ? (
            <NotePage key={index} html={html} pageRef={pageRef} />
          ) : (
            <p className="slides-empty">{note ? 'No slides: the note is empty.' : 'This note is no longer in the vault.'}</p>
          )}
        </div>
      </div>
      <div className="slides-bar">
        <button type="button" className="btn btn-ghost" aria-label="Previous slide" disabled={index === 0} onClick={() => go(index - 1)}>
          <Icon name="arrow-left" />
        </button>
        <span className="slides-count" aria-hidden="true">
          {count === 0 ? 0 : index + 1} / {count}
        </span>
        <span className="tools-spoken" role="status">
          {count > 0 ? `Slide ${index + 1} of ${count}` : ''}
        </span>
        <button type="button" className="btn btn-ghost" aria-label="Next slide" disabled={index >= count - 1} onClick={() => go(index + 1)}>
          <Icon name="arrow-right" />
        </button>
        <button type="button" className="btn btn-ghost slides-close" aria-label="End presentation" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
    </div>
  )
}

export default Slides
