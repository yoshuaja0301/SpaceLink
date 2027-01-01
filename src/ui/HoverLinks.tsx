/**
 * SpaceLink — when the card of a link is shown: after resting on the link with
 * the mouse, or because a key asked for it. One for the whole app, always there
 * and so small; the card itself is fetched when it is first needed.
 */
import type { JSX } from 'react'
import { useEffect, useRef, useState } from 'react'

import { useAppStore } from '../state/store'
import type { NotePath } from '../types'
import type { PreviewRequest } from './ask'
import { PREVIEW_EVENT, previewOf } from './ask'
import { Guard } from './Guard'
import { fetched } from './lazy'
import { noteAt, ownerIn, targetOf } from './noteLinks'

/** How long the pointer rests on a link before its card comes. */
const REST_MS = 400
/** How long the card stays when the pointer has left the link: long enough to get to it. */
const LEAVE_MS = 300

export interface CardRequest {
  anchor: Element
  /** The note the link leads to, or that the footnote is in. */
  path: NotePath
  /** `#Risks`, `#^id`, or '' for all of it. */
  part: string
  /** The footnote to show, in place of the note: its element in the reading view. */
  footnote?: Element
  /** Where the pointer is; not there when a key asked. */
  at?: { x: number; y: number }
}

const Card = fetched<{ request: CardRequest; onClose(): void }>(null, () => import('./HoverPreview'))

const LINKS = '[data-preview], .markdown-preview .internal-link:not(.is-unresolved), .markdown-preview .footnote-ref a'
const CARD = '.hover-card'
/** The menus of a base in the card are drawn beside it, and belong to it. */
const PANEL = '.base-panel'

const isIn = (target: EventTarget | null, where: string): boolean => target instanceof Element && target.closest(where) !== null
/** Where links glide by themselves: there one may come under a mouse that lies still, and nobody asked for its card. */
const GLIDES = '.brain-stage'
/** Somebody types in the card or is in a menu of it, wherever the mouse was put meanwhile. */
const isUsed = (): boolean => isIn(document.activeElement, `${CARD} input:not([type="checkbox"]), ${PANEL}`)

/** The link `target` is in, if a card belongs beside it: not one in a card, on a slide or in a dialog. */
function linkAround(target: EventTarget | null): HTMLElement | null {
  const link = target instanceof Element ? target.closest<HTMLElement>(LINKS) : null
  return link?.closest(`${CARD}, [aria-modal="true"]`) ? null : link
}

/** What to show for `link`. Null when it leads to no note, or to nothing that is there. */
function cardOf({ target, from, anchor }: PreviewRequest): CardRequest | null {
  const note = noteAt(target, from)
  return note && { anchor, ...note }
}

function requestOf(link: HTMLElement): CardRequest | null {
  const asked = previewOf(link)
  // The editor does not say it for each link: it is about one note.
  if (asked) return cardOf({ ...asked, from: asked.from || (link.closest<HTMLElement>('.editor-host')?.dataset.path ?? '') })
  const page = link.closest<HTMLElement>('.preview-host')
  const path = ownerIn(link, page?.dataset.note ?? '')
  if (link.matches('.internal-link')) {
    return link.dataset.app || !link.dataset.href ? null : cardOf({ target: targetOf(link), from: path, anchor: link })
  }
  const id = link.getAttribute('href')?.slice(1)
  // A note shown in the note has footnotes of its own, by the same names.
  const footnote = [...((link.closest('.embed-body, .markdown-preview') ?? page)?.querySelectorAll('.footnote-item') ?? [])].find(
    (item) => item.id === id,
  )
  return footnote ? { anchor: link, path, part: '', footnote } : null
}

/** Whether resting on `link` is enough, by the settings. In the editor one points at links all the time. */
function isWanted(link: Element, { ctrlKey, metaKey }: { ctrlKey: boolean; metaKey: boolean }): boolean {
  const { hoverPreview } = useAppStore.getState().settings
  if (hoverPreview === 'never') return false
  return ctrlKey || metaKey || (hoverPreview === 'always' && !link.closest('.cm-editor'))
}

export function HoverLinks(): JSX.Element | null {
  const [shown, setShown] = useState<CardRequest | null>(null)
  const closeRef = useRef<() => void>(() => {})

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let open: CardRequest | null = null
    /** The link the pointer is on, and where on it. */
    let over: HTMLElement | null = null
    let at = { x: 0, y: 0 }
    /** That link came to the pointer, and not the pointer to it. */
    let glided = false
    const isAt = ({ clientX, clientY }: PointerEvent): boolean => clientX === at.x && clientY === at.y
    /** On its way out: the time runs from when the pointer left, wherever it goes since. */
    let leaving = false

    const stop = (): void => {
      clearTimeout(timer)
      leaving = false
    }
    const show = (next: CardRequest | null): void => {
      stop()
      open = next
      setShown(next)
    }
    const close = (): void => show(null)
    closeRef.current = close
    const leave = (): void => {
      if (leaving) return
      stop()
      leaving = true
      timer = setTimeout(() => (isUsed() ? stop() : close()), LEAVE_MS)
    }
    const rest = (keys: { ctrlKey: boolean; metaKey: boolean }): void => {
      const link = over
      if (link && isWanted(link, keys)) {
        stop()
        timer = setTimeout(() => {
          if (open && isUsed()) return
          const request = link.isConnected ? requestOf(link) : null
          show(request && { ...request, at })
        }, REST_MS)
      } else if (open) leave()
      else stop()
    }

    const onOver = (event: PointerEvent): void => {
      // A finger does not rest on a link: it opens it.
      if (event.pointerType === 'touch') return
      if (isIn(event.target, `${CARD}, ${PANEL}`)) {
        stop()
        over = null
        return
      }
      const isStill = isAt(event)
      at = { x: event.clientX, y: event.clientY }
      const link = linkAround(event.target)
      if (link === over && (link || !open)) return
      over = link
      glided = isStill && isIn(link, GLIDES)
      if (link && link === open?.anchor) stop()
      // Something is dragged, or text is selected.
      else if (event.buttons !== 0 || (glided && !open?.at)) stop()
      else if (glided) leave()
      // One asked for by a key does not go because the mouse is somewhere.
      else if (link || !open || open.at) rest(event)
    }
    const onMove = (event: PointerEvent): void => {
      if (isAt(event)) return
      at = { x: event.clientX, y: event.clientY }
      if (!glided || event.buttons !== 0) return
      glided = false
      if (over) rest(event)
    }
    const onOut = (event: PointerEvent): void => {
      // Out of the window. Between two things in it, the next one says it is over that.
      if (event.relatedTarget !== null || event.pointerType === 'touch') return
      over = null
      if (open?.at) leave()
      else stop()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Control' || event.key === 'Meta') {
        if (over && over !== open?.anchor && !event.repeat) rest(event)
        return
      }
      if (['Shift', 'Alt'].includes(event.key)) return
      // Escape ends what is typed first, or closes the menu.
      if (open && isUsed()) return
      // The space bar on a link of the reading view, as on a note in the file list.
      const link = event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey ? linkAround(event.target) : null
      if (link?.matches('.markdown-preview a')) {
        const request = requestOf(link)
        if (request) {
          event.preventDefault()
          event.stopPropagation()
          show(request)
          return
        }
      }
      if (event.key === 'Escape' && open) {
        // Only the card: what is under it stays as it is.
        event.preventDefault()
        event.stopPropagation()
        close()
      } else if (!isIn(event.target, CARD)) {
        close()
      }
    }
    const onElsewhere = (event: Event): void => {
      if (!isIn(event.target, `${CARD}, ${PANEL}`)) close()
    }
    const onAsked = (event: Event): void => {
      const asked = (event as CustomEvent<PreviewRequest>).detail
      const request = cardOf(asked)
      show(request)
      const name = asked.target.replace(/#.*/, '') || asked.target
      if (!request) useAppStore.getState().pushToast(`"${name}" is not a note in this vault.`, 'info')
    }

    document.addEventListener('pointerover', onOver)
    document.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('pointerout', onOut)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onElsewhere, true)
    window.addEventListener('scroll', onElsewhere, true)
    window.addEventListener('resize', close)
    window.addEventListener(PREVIEW_EVENT, onAsked)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerover', onOver)
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerout', onOut)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onElsewhere, true)
      window.removeEventListener('scroll', onElsewhere, true)
      window.removeEventListener('resize', close)
      window.removeEventListener(PREVIEW_EVENT, onAsked)
    }
  }, [])

  if (!shown) return null
  return (
    // A card that cannot be fetched is no loss worth a message: the link still opens.
    <Guard key={`${shown.path}${shown.part}${shown.at ? '' : ' key'}`} quiet>
      <Card request={shown} onClose={() => closeRef.current()} />
    </Guard>
  )
}

export default HoverLinks
