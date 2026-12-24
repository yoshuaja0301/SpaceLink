/**
 * SpaceLink — the card of a link: the note it leads to, as in the reading view,
 * at the heading or the block that the link names; or the text of a footnote.
 *
 * It can be entered, scrolled and used: a link in it opens what it leads to, and
 * the card goes. `HoverLinks` says when it comes, and closes it.
 */
import type { JSX, MouseEvent as ReactMouseEvent, RefObject } from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useAppStore } from '../state/store'
import type { CardRequest } from './HoverLinks'
import { followLink, useLeft } from './followLink'
import { openTarget } from './noteLinks'
import { NotePage, noteHtml } from './Preview'
import { useRenderContext } from './useRenderContext'

const WIDTH = 420
const HEIGHT = 320
/** Between the link and the card, and between the card and the edge of the window. */
const GAP = 6
const EDGE = 8

export interface CardProps {
  request: CardRequest
  onClose(): void
}

/** What of the page the card stands beside: of a link over two lines, the line the pointer is on. */
function boxOf({ anchor, at }: CardRequest): DOMRect {
  const lines = [...anchor.getClientRects()]
  const here = at && lines.find((line) => at.y >= line.top - 1 && at.y <= line.bottom + 1 && at.x >= line.left - 1 && at.x <= line.right + 1)
  return here ?? lines[0] ?? anchor.getBoundingClientRect()
}

/** Below the link, or above it; beside it for a row of a sidebar, whose neighbours stay in sight. */
export function placeCard(
  box: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  card: { width: number; height: number },
  view: { width: number; height: number },
  beside: boolean,
): { left: number; top: number } {
  const within = (value: number, size: number, room: number): number => Math.max(EDGE, Math.min(value, room - size - EDGE))
  if (beside) {
    const right = box.right + GAP
    const left = box.left - GAP - card.width
    if (right + card.width + EDGE <= view.width) return { left: right, top: within(box.top, card.height, view.height) }
    if (left >= EDGE) return { left, top: within(box.top, card.height, view.height) }
  }
  const below = box.bottom + GAP
  const above = box.top - GAP - card.height
  // With room on neither side it covers the link, on the side where there is more.
  const top = below + card.height + EDGE <= view.height || view.height - box.bottom > box.top ? below : above
  return { left: within(box.left, card.width, view.width), top: within(top, card.height, view.height) }
}

function NoteBody({ request, pageRef }: { request: CardRequest; pageRef: RefObject<HTMLDivElement | null> }): JSX.Element {
  const { path, part } = request
  const content = useAppStore((state) => state.notes.get(path)?.content ?? '')
  const ctx = useRenderContext(path)
  const html = useMemo(
    // Nobody opened this note yet: a picture from the web is not asked for by pointing at a link.
    () => noteHtml(content, { ...ctx, showProperties: false, web: false, ...(part ? { part } : {}) }),
    [content, ctx, part],
  )
  return html.trim() === '' ? <p className="hover-card-empty">This note is empty.</p> : <NotePage html={html} pageRef={pageRef} />
}

/** The footnote as it stands at the end of the page, without the arrow back to its mark. */
function FootnoteBody({ footnote, pageRef }: { footnote: Element; pageRef: RefObject<HTMLDivElement | null> }): JSX.Element {
  const html = useMemo(() => {
    const copy = footnote.cloneNode(true) as Element
    copy.querySelectorAll('.footnote-backref').forEach((arrow) => arrow.remove())
    return copy.innerHTML
  }, [footnote])
  return <NotePage html={html} pageRef={pageRef} />
}

export function HoverPreview({ request, onClose }: CardProps): JSX.Element | null {
  const { path, part, footnote, at } = request
  const title = useAppStore((state) => state.notes.get(path)?.parsed.title)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const pageRef = useRef<HTMLDivElement | null>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  useLeft(onClose)

  useLayoutEffect(() => {
    const card = cardRef.current?.getBoundingClientRect()
    if (!card) return
    const { innerWidth: width, innerHeight: height } = window
    setPlace(placeCard(boxOf(request), card, { width, height }, request.anchor.closest('.sidebar, .right-sidebar') !== null))
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [request])

  // Asked for by a key, it is read by key: the focus goes in, and back when it goes.
  const byKey = at === undefined
  const isPlaced = place !== null
  useEffect(() => {
    // Until it has its place it is not seen, and cannot have the focus.
    if (!byKey || !isPlaced) return undefined
    const before = document.activeElement
    const card = cardRef.current
    bodyRef.current?.focus()
    return () => {
      const now = document.activeElement
      if ((now === document.body || now === null || card?.contains(now)) && before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [byKey, isPlaced, request])

  if (title === undefined) return null
  const name = footnote ? 'Footnote' : title

  const onClick = (event: ReactMouseEvent): void => {
    if (!(event.target instanceof Element) || !pageRef.current?.contains(event.target)) return
    // What is live in it, a base say, sees to its own links.
    if (event.target.closest('.live-embed-body')) return
    const done = followLink(event.target, { page: pageRef.current, path, newTab: event.metaKey || event.ctrlKey })
    if (done !== null) event.preventDefault()
    if (done === 'left') onClose()
  }

  return (
    <div
      ref={cardRef}
      className={`hover-card${footnote ? ' is-footnote' : ''}`}
      role="dialog"
      aria-label={footnote ? 'Footnote' : `Preview of ${title}`}
      style={{ width: WIDTH, ...(footnote ? { maxHeight: HEIGHT } : { height: HEIGHT }), ...(place ?? { left: 0, top: 0, visibility: 'hidden' }) }}
      onClick={onClick}
      onBlur={(event) => {
        // A menu of a base in it is drawn beside it.
        const to = event.relatedTarget
        if (byKey && to !== null && !cardRef.current?.contains(to) && !to.closest('.base-panel')) onClose()
      }}
    >
      {!footnote && (
        <button
          type="button"
          className="hover-card-title"
          title={`Open ${path}`}
          onClick={(event) => {
            openTarget(`${path}${part}`, path, event.metaKey || event.ctrlKey)
            onClose()
          }}
        >
          {name}
        </button>
      )}
      <div className="hover-card-body" ref={bodyRef} tabIndex={-1}>
        {footnote ? <FootnoteBody footnote={footnote} pageRef={pageRef} /> : <NoteBody request={request} pageRef={pageRef} />}
      </div>
    </div>
  )
}

export default HoverPreview
