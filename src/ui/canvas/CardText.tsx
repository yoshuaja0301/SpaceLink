/**
 * SpaceLink — Markdown in a card: the text of the card itself, or a note.
 *
 * It is drawn as the reading view draws a note. One thing differs: a canvas is
 * no note, and may come from an AI app or from somebody else. So a picture that
 * a card takes from the web stands as a button until somebody asks for it.
 */
import type { JSX, MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'
import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { renderMarkdown } from '../../core/markdown/render'
import { isDenied, whyNot } from '../../core/vault/access'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { openAppLink, searchFor } from '../appLinks'
import { quiet } from '../bases/webPictures'
import { Guard } from '../Guard'
import { useCardHost } from './host'

const LiveEmbeds = lazy(() => import('../LiveEmbeds'))

const TASK_MARKER = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\])/

/** `text` with the box in its line ticked, or not any more. */
export function toggled(text: string, line: number): string {
  const lines = text.split('\n')
  if (lines[line] === undefined) return text
  lines[line] = lines[line].replace(TASK_MARKER, (_all, before: string, mark: string, after: string) => `${before}${mark === ' ' ? 'x' : ' '}${after}`)
  return lines.join('\n')
}

/** The cards whose web pictures were asked for, by what they say. In memory only: gone when the app is closed. */
const allowed = new Set<string>()

const WHY = 'No website has been asked for anything yet. A click shows the pictures of this card.'

/** The rendered text, in place before `LiveEmbeds` beside it looks for places. */
function Page({ html, web, pageRef }: { html: string; web: boolean; pageRef: RefObject<HTMLDivElement | null> }): JSX.Element {
  useLayoutEffect(() => {
    const page = pageRef.current!
    if (web) {
      page.innerHTML = html
      return
    }
    // As elements and not as text again: what was looked through is what is drawn.
    page.replaceChildren(document.importNode(quiet(html), true))
    for (const button of page.querySelectorAll<HTMLElement>('.base-web')) button.title = WHY
  }, [html, web, pageRef])
  return <div className="markdown-preview canvas-page" ref={pageRef} />
}

interface MarkdownProps {
  text: string
  /** What links in it start from. */
  from: NotePath
  /** One heading or block of it. */
  part?: string
  /** Its web pictures may be shown without a click, as in the note itself. */
  web: boolean
  /** Ticks a box in the text of the card. Without it the boxes cannot be ticked. */
  onTask?(line: number): void
}

const BOXES = '.task-item input[type="checkbox"]'
/** The note a part of a text came from, inside `![[Note]]`. */
const sourceOf = (element: Element): NotePath | undefined =>
  element.closest<HTMLElement>('.task-checkbox[data-src], .embed[data-src]')?.dataset.src

function Markdown({ text, from, part, web, onTask }: MarkdownProps): JSX.Element {
  const { render } = useCardHost()
  const page = useRef<HTMLDivElement | null>(null)
  const [shown, setShown] = useState(() => web || allowed.has(text))
  const html = useMemo(() => {
    try {
      return renderMarkdown(text, { ...render, currentPath: from, showProperties: false, ...(part ? { part } : {}) })
    } catch {
      return null
    }
  }, [text, render, from, part])

  // They come disabled, and a disabled one hears of no click. Those of a note
  // that may only be read stay as they are, and say why.
  const canTick = onTask !== undefined
  const adapter = useAppStore((state) => state.adapter)
  const accessEpoch = useAppStore((state) => state.accessEpoch)
  useEffect(() => {
    page.current?.querySelectorAll<HTMLInputElement>(BOXES).forEach((box) => {
      const refusal = whyNot(adapter, sourceOf(box) ?? from)
      box.disabled = !canTick || refusal !== null
      box.title = refusal ?? ''
    })
  }, [html, shown, canTick, from, adapter, accessEpoch])

  const onClick = (event: ReactMouseEvent): void => {
    const target = event.target as Element
    // What `LiveEmbeds` drew sees to its own.
    if (target.closest('.live-embed-body')) return
    if (target.closest('.base-web')) {
      allowed.add(text)
      setShown(true)
      return
    }
    const tick = onTask && ((line: number): void => {
      // With a box ticked it is still the text that was said yes to.
      if (allowed.has(text)) allowed.add(toggled(text, line))
      onTask(line)
    })
    followClick(event, target, from, tick)
  }

  if (html === null) return <p className="canvas-faint">This text could not be shown.</p>
  return (
    <div onClick={onClick}>
      <Page html={html} web={shown} pageRef={page} />
      {html.includes('class="live-embed"') && (
        <Guard quiet>
          <Suspense fallback={null}>
            <LiveEmbeds pageRef={page} html={shown ? html : `${html} `} />
          </Suspense>
        </Guard>
      )}
    </div>
  )
}

/** The same as a click in the reading view does. Nothing in a card may leave the app by itself. */
function followClick(event: ReactMouseEvent, target: Element, path: NotePath, onTask?: (line: number) => void): void {
  const store = useAppStore.getState()
  const from = sourceOf(target) ?? path
  const newTab = event.ctrlKey || event.metaKey

  const box = target.closest<HTMLInputElement>(BOXES)
  if (box) {
    // The text decides what is ticked, and not the page.
    event.preventDefault()
    const line = Number(box.dataset.line)
    if (!Number.isInteger(line) || line < 0 || !onTask) return
    if (from === path) onTask(line)
    else tickInNote(from, line)
    return
  }
  const tag = target.closest<HTMLElement>('.tag')
  if (tag) {
    event.preventDefault()
    searchFor(`tag:${tag.dataset.tag ?? (tag.textContent ?? '').replace(/^#/, '')}`)
    return
  }
  const link = target.closest<HTMLElement>('.internal-link')
  if (link) {
    event.preventDefault()
    const { app, href = '', heading } = link.dataset
    if (app) openAppLink(app)
    else if (href) void store.openLink(href, from, { newTab, ...(heading ? { subpath: heading, heading } : {}) })
    return
  }
  const title = target.closest<HTMLElement>('.embed-title')
  if (title) {
    const href = title.closest<HTMLElement>('.embed')?.dataset.href
    if (href) void store.openLink(href, path, { newTab })
    return
  }
  const anchor = target.closest('a')
  // A place in this text: the address of the app must not change for it.
  if (anchor && !anchor.classList.contains('external-link')) event.preventDefault()
}

export function tickInNote(path: NotePath, line: number): void {
  const { notes, adapter, setNoteContent } = useAppStore.getState()
  const note = notes.get(path)
  if (!note || !adapter?.writable || isDenied(adapter, path)) return
  const next = toggled(note.content, line)
  if (next !== note.content) setNoteContent(path, next)
}

export function CardText({ text, onTask }: { text: string; onTask?: ((line: number) => void) | undefined }): JSX.Element {
  const { path } = useCardHost()
  // Another text gets its own yes for the pictures in it.
  const key = useRef({ text, count: 0 })
  if (key.current.text !== text) key.current = { text, count: key.current.count + 1 }
  return <Markdown key={key.current.count} text={text} from={path} web={false} {...(onTask ? { onTask } : {})} />
}

export function CardNote({ path, part, missing }: { path: NotePath; part: string; missing: ReactNode }): ReactNode {
  const text = useAppStore((state) => state.notes.get(path)?.content)
  const canTick = useAppStore(({ adapter }) => adapter?.writable === true && !isDenied(adapter, path))
  if (text === undefined) return missing
  return <Markdown text={text} from={path} part={part} web {...(canTick ? { onTask: (line: number) => tickInNote(path, line) } : {})} />
}
