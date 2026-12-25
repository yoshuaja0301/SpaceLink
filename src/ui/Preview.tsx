/**
 * SpaceLink — the reading view.
 *
 * The note is rendered once into an HTML string (already sanitized by
 * `renderMarkdown`) and dropped into the DOM in one go. Everything
 * interactive — wiki links, tags, tasks, embeds, heading anchors — is handled
 * by a single delegated listener on the container rather than by wiring React
 * handlers into the generated markup. That keeps the render path a pure
 * string-in / string-out step, which is what makes it cheap enough to redo on
 * every keystroke in split view.
 *
 * What a string cannot hold, a PDF or a player, has a place in the HTML and is
 * drawn there by `LiveEmbeds`, which is fetched when a note first has one.
 */
import type { JSX, MouseEvent as ReactMouseEvent, RefObject } from 'react'
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'

import type { NotePath } from '../types'
import { headingElementId, slugOfHeadingId, slugifyHeading } from '../core/markdown/parse'
import type { RenderContext } from '../core/markdown/render'
import { clickTask, renderMarkdown } from '../core/markdown/render'
import { whyNot } from '../core/vault/access'
import { fileName, useAppStore } from '../state/store'
import { openAppLink, searchFor } from './appLinks'
import { keyOf } from './fileKeys'
import { Guard } from './Guard'
import { ownerIn, showBlock } from './noteLinks'
import { useRenderContext } from './useRenderContext'

const LiveEmbeds = lazy(() => import('./LiveEmbeds'))

/** The places for them in the HTML; see `renderLiveEmbed`. */
const LIVE = '.live-embed[data-kind]'
const LIVE_CLASS = 'class="live-embed"'

/**
 * Scroll offsets, keyed by pane + note, so switching tabs (which unmounts the
 * component) and coming back lands you where you left off. Module level on
 * purpose: the state has to outlive the component instance.
 */
const scrollPositions = new Map<string, number>()

function scrollKey(paneId: string, path: NotePath): string {
  return `${paneId}\u0000${path}`
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** `event.target` narrowed to something we can call `closest()` on. */
function asElement(target: EventTarget | null): Element | null {
  return target && typeof (target as Element).closest === 'function' ? (target as Element) : null
}

/** The same, of the note itself: null in what `LiveEmbeds` drew, which sees to its own links. */
function noteElement(target: EventTarget | null): Element | null {
  const element = asElement(target)
  return element?.closest('.live-embed-body') ? null : element
}

/** Attribute selector rather than `#id`: heading slugs are not CSS identifiers. */
function idSelector(slug: string): string {
  return `[id="${headingElementId(slug).replace(/["\\]/g, '\\$&')}"]`
}

/** `CustomEvent.detail` narrowed to the loose record the window event contract describes. */
function detailOf(event: Event): Record<string, unknown> | null {
  const detail = (event as CustomEvent<unknown>).detail
  return detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : null
}

/** Anchored headings, in document order. Only these can be reported to the outline. */
const HEADING_SELECTOR = 'h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]'

/** A heading this close to the top of the scroller counts as the one being read. */
const HEADING_TOP_SLACK = 4

function nextFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    const handle = requestAnimationFrame(callback)
    return () => cancelAnimationFrame(handle)
  }
  const handle = setTimeout(callback, 0)
  return () => clearTimeout(handle)
}

/** Point the URL fragment at a heading without letting the browser navigate. */
function updateHash(slug: string): void {
  try {
    if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
      history.replaceState(null, '', `#${slug}`)
    } else if (typeof location !== 'undefined') {
      location.hash = slug
    }
  } catch {
    /* sandboxed frames refuse replaceState — the scroll below still happens */
  }
}

/** What each block of the page was, as HTML, when it was put there: `LiveEmbeds` draws in some of them since. */
const sources = new WeakMap<Element, string>()

/** A new block as HTML, the same for a file in it that only got another name. */
function sourceOf(block: Element): string {
  const copy = block.cloneNode(true) as Element
  for (const { dataset, firstElementChild: link } of [copy, ...copy.querySelectorAll<HTMLElement>(LIVE)] as HTMLElement[]) {
    const { path, from } = dataset
    if (from) dataset.from = keyOf(from)
    if (!path) continue
    dataset.path = keyOf(path)
    // The words after a `|` are not its name.
    if (link && link.textContent === fileName(path)) link.remove()
    else link?.removeAttribute('data-href')
  }
  return copy.outerHTML
}

/** A block as it came: its boxes can be ticked since, or say why not. */
function asDrawn(block: Node): Node {
  if (!(block instanceof Element) || block.querySelector('.task-checkbox') === null) return block
  const copy = block.cloneNode(true) as Element
  for (const box of copy.querySelectorAll('.task-checkbox')) {
    box.setAttribute('disabled', '')
    box.removeAttribute('title')
  }
  return copy
}

/**
 * Put `html` in `page`. What is the same before and behind a change stays: in
 * split view the page is drawn at every key, and to put it all in anew takes a
 * second when there is much code in colours. A block with something live in it
 * that has not changed stays too, and only what is around it is replaced: a PDF
 * that is taken out of the page and put back begins anew at its first page.
 */
function fillPage(page: HTMLElement, html: string): void {
  const isLive = (block: Node): block is Element => block instanceof Element && (block.matches(LIVE) || block.querySelector(LIVE) !== null)
  const remember = (blocks: Element[]): void => blocks.forEach((block) => void sources.set(block, sourceOf(block)))

  const hasLive = html.includes(LIVE_CLASS)
  page.classList.toggle('has-live', hasLive)
  if (page.firstChild === null) {
    page.innerHTML = html
    if (hasLive) remember([...page.children].filter(isLive))
    return
  }
  const next = document.createElement('template')
  next.innerHTML = html
  if (hasLive) remember([...next.content.children].filter(isLive))

  const [now, then] = [[...page.childNodes], [...next.content.childNodes]]
  const isSame = (one: Node | undefined, other: Node | undefined): boolean => {
    if (!one || !other) return false
    const source = sources.get(other as Element)
    // What was drawn into a live one is no change.
    return source === undefined ? !sources.has(one as Element) && asDrawn(one).isEqualNode(other) : sources.get(one as Element) === source
  }
  let end: ChildNode | null = null
  while (isSame(now[0], then[0])) {
    now.shift()
    then.shift()
  }
  while (isSame(now.at(-1), then.at(-1))) {
    end = now.pop()!
    then.pop()
  }
  const fresh = then.filter(isLive)

  /** The new block, and the old one that stays in its stead. */
  const stays = new Map<Node, Element>()
  let old = now.filter(isLive)
  for (const block of fresh) {
    const at = old.findIndex((one) => sources.get(one) === sources.get(block))
    if (at === -1) continue
    stays.set(block, old[at]!)
    // Never one from further up: what stays must not be moved.
    old = old.slice(at + 1)
  }
  const kept = new Set<Node>(stays.values())
  let here = now.find((block) => kept.has(block)) ?? end
  for (const block of now) if (!kept.has(block)) block.remove()
  for (const block of then) {
    const same = stays.get(block)
    if (same) here = same.nextSibling
    else page.insertBefore(block, here)
  }
}

/** The rendered note. A component of its own, so that it is in place before `LiveEmbeds` beside it looks for places. */
function Page({ html, pageRef }: { html: string; pageRef: RefObject<HTMLDivElement | null> }): JSX.Element {
  useLayoutEffect(() => {
    if (pageRef.current) fillPage(pageRef.current, html)
  }, [html, pageRef])
  return <div className="markdown-preview" ref={pageRef} />
}

/** What the sign in a box means, for who has not seen it before. An empty box and a tick need no words. */
export const stateName = (box: HTMLInputElement): string => (box.dataset.task && box.getAttribute('aria-label')) || ''

/** The HTML of a note, or a line that says why there is none. */
export function noteHtml(content: string, ctx: RenderContext): string {
  try {
    return renderMarkdown(content, ctx)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `<p class="preview-error">This note could not be rendered: ${escapeHtml(message)}</p>`
  }
}

/** A rendered note with what is live in it. The reading view has one, and so have the card of a link and a slide. */
export function NotePage({ html, pageRef }: { html: string; pageRef: RefObject<HTMLDivElement | null> }): JSX.Element {
  return (
    <>
      <Page html={html} pageRef={pageRef} />
      {html.includes(LIVE_CLASS) ? (
        // Without it, the links with the names of the files are still there.
        <Guard quiet>
          <Suspense fallback={null}>
            <LiveEmbeds pageRef={pageRef} html={html} />
          </Suspense>
        </Guard>
      ) : null}
    </>
  )
}

export interface PreviewProps {
  path: NotePath
  paneId: string
  /** Follow `spacelink:editor-scroll` events from the editor in this pane. */
  scrollSync?: boolean
}

export function Preview({ path, paneId, scrollSync = false }: PreviewProps): JSX.Element {
  const note = useAppStore((state) => state.notes.get(path))
  const revision = useAppStore((state) => state.revision)
  const readableLineLength = useAppStore((state) => state.settings.readableLineLength)
  const ctx = useRenderContext(path)
  const adapter = useAppStore((state) => state.adapter)
  const accessEpoch = useAppStore((state) => state.accessEpoch)

  const hostRef = useRef<HTMLDivElement | null>(null)
  const pageRef = useRef<HTMLDivElement | null>(null)
  /** Last slug reported to the outline, so an unchanged position stays quiet. */
  const reportedSlug = useRef<string | null>(null)

  const content = note?.content ?? ''

  /* ---- rendering --------------------------------------------------- */

  // `ctx` is memoised on the vault index, the text of the notes this one
  // transcludes and the asset cache generation, so this recomputes exactly when
  // the output could change: the note's own text, an edit to something it
  // embeds, a vault-wide refresh, or a link/asset resolving differently.
  const html = useMemo(() => {
    if (!note) return ''
    // The page header above this shows the properties, and lets them be
    // edited; printing them again here is the same list twice.
    return noteHtml(content, { ...ctx, showProperties: false })
  }, [note, content, revision, ctx])

  /** The note a piece of the page was written in. */
  const ownerOf = useCallback((element: Element | null): NotePath => ownerIn(element, path), [path])

  // The renderer emits `disabled` checkboxes (a preview is not a form), and
  // browsers do not dispatch mouse events on disabled controls. Re-enable them
  // so they can be clicked; the click handler prevents the default toggle and
  // rewrites the markdown instead, keeping the file the single source of truth.
  // Those of a note that may only be read stay as they are, and say why.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const boxes = host.querySelectorAll<HTMLInputElement>('.task-item input[type="checkbox"]')
    boxes.forEach((box) => {
      const refusal = whyNot(adapter, ownerOf(box))
      box.disabled = refusal !== null
      box.title = refusal ?? stateName(box)
    })
  }, [html, ownerOf, adapter, accessEpoch])

  /* ---- scrolling ---------------------------------------------------- */

  const key = scrollKey(paneId, path)

  // Restore on mount / when the note changes. The extra frame covers late
  // layout shifts (images, KaTeX, fonts). Nothing is written on the way out:
  // React swaps the next note's markup in *before* this cleanup runs, so by
  // then the browser has already clamped `scrollTop` against the new, possibly
  // much shorter content — writing that back would destroy the offset
  // `handleScroll` correctly recorded while the old note was on screen.
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    // A note that has just appeared has not reported a reading position yet.
    reportedSlug.current = null
    const saved = scrollPositions.get(key) ?? 0
    if (saved > 0) host.scrollTop = saved
    return nextFrame(() => {
      if (saved > 0 && host.scrollTop !== saved) host.scrollTop = saved
    })
  }, [key])

  /** Tell the outline which heading the reader has reached, once per change. */
  const reportHeading = useCallback(() => {
    const host = hostRef.current
    if (!host) return
    if (typeof window === 'undefined' || typeof window.CustomEvent !== 'function') return
    const top = host.getBoundingClientRect().top
    let slug = ''
    for (const heading of host.querySelectorAll<HTMLElement>(HEADING_SELECTOR)) {
      // Headings of a transcluded note belong to that note, not to this one.
      if (heading.closest('.embed')) continue
      if (heading.getBoundingClientRect().top - top > HEADING_TOP_SLACK) break
      slug = slugOfHeadingId(heading.id)
    }
    if (slug === reportedSlug.current) return
    reportedSlug.current = slug
    window.dispatchEvent(new CustomEvent('spacelink:preview-scroll', { detail: { path, slug } }))
  }, [path])

  const handleScroll = useCallback(() => {
    const host = hostRef.current
    if (host) scrollPositions.set(key, host.scrollTop)
    reportHeading()
  }, [key, reportHeading])

  // Split view: mirror the editor's scroll ratio, ignoring other panes.
  useEffect(() => {
    if (!scrollSync) return
    const onEditorScroll = (event: Event): void => {
      const detail = detailOf(event)
      if (!detail) return
      if (detail.paneId !== paneId) return
      const ratio = detail.ratio
      if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return
      const host = hostRef.current
      if (!host) return
      const range = host.scrollHeight - host.clientHeight
      if (range <= 0) return
      host.scrollTop = Math.max(0, Math.min(1, ratio)) * range
    }
    window.addEventListener('spacelink:editor-scroll', onEditorScroll)
    return () => window.removeEventListener('spacelink:editor-scroll', onEditorScroll)
  }, [paneId, scrollSync])

  /** Bring a heading into view. The note may still be mounting, so retry once. */
  /** Scroll the first element `selector` finds into view — here, or in another pane's preview. */
  const scrollToSelector = useCallback((selector: string) => {
    const find = (): boolean => {
      const local = hostRef.current?.querySelector(selector) ?? null
      // Opening in another pane renders the heading in a different Preview.
      const element = local ?? document.querySelector(`.preview-host .markdown-preview ${selector}`)
      if (!element) return false
      if (typeof element.scrollIntoView === 'function') {
        element.scrollIntoView({ block: 'start' })
      }
      return true
    }
    if (!find()) nextFrame(() => void find())
  }, [])

  const scrollToHeading = useCallback(
    (slug: string) => {
      if (slug) scrollToSelector(idSelector(slug))
    },
    [scrollToSelector],
  )

  /**
   * Reveal a source line. The reading view has no per-line anchors, so the
   * nearest thing to that line is the heading that owns it; a line above the
   * first heading reveals the top of the note.
   */
  const scrollToLine = useCallback(
    (line: number) => {
      const host = hostRef.current
      if (!host) return
      const headings = useAppStore.getState().notes.get(path)?.parsed.headings ?? []
      let slug = ''
      for (const heading of headings) {
        if (heading.line - 1 > line) break // `heading.line` is 1-based, the event is not
        slug = heading.slug
      }
      if (slug) scrollToHeading(slug)
      else host.scrollTop = 0
    },
    [path, scrollToHeading],
  )

  // Search hits, backlink context lines and the outline all point the reading
  // view at a place in a note. Events naming another note belong to another
  // Preview, so they are ignored here.
  useEffect(() => {
    const onRevealLine = (event: Event): void => {
      const detail = detailOf(event)
      if (!detail || detail.path !== path) return
      const line = detail.line
      if (typeof line !== 'number' || !Number.isFinite(line)) return
      scrollToLine(line)
    }
    const onRevealHeading = (event: Event): void => {
      const detail = detailOf(event)
      if (!detail || detail.path !== path) return
      const slug = detail.slug
      if (typeof slug === 'string' && slug) scrollToHeading(slug)
      else if (typeof detail.line === 'number') scrollToLine(detail.line)
    }
    window.addEventListener('spacelink:reveal-line', onRevealLine)
    window.addEventListener('spacelink:reveal-heading', onRevealHeading)
    return () => {
      window.removeEventListener('spacelink:reveal-line', onRevealLine)
      window.removeEventListener('spacelink:reveal-heading', onRevealHeading)
    }
  }, [path, scrollToHeading, scrollToLine])

  /* ---- interaction -------------------------------------------------- */

  /** Tick or untick exactly the source line the checkbox came from. */
  const toggleTask = useCallback(
    (checkbox: HTMLInputElement) => {
      const store = useAppStore.getState()
      // A checkbox inside a `![[Note]]` embed belongs to the embedded note:
      // toggling it has to rewrite that file, not the one being displayed.
      const owner = ownerOf(checkbox)
      const current = store.notes.get(owner)
      if (!current) return
      // `data-line` is a 0-based index into the ORIGINAL source of `owner`,
      // frontmatter included, so no offset maths is needed here.
      const line = Number(checkbox.dataset.line)
      if (!Number.isInteger(line) || line < 0) return

      const rewritten = clickTask(current.content, line)
      if (rewritten === current.content) return // not a task line after all — leave it alone
      store.setNoteContent(owner, rewritten)
    },
    [ownerOf],
  )

  const handleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const store = useAppStore.getState()
      store.setActivePane(paneId) // clicking anywhere in the pane focuses it
      const target = noteElement(event.target)
      if (!target) return
      const newTab = event.metaKey || event.ctrlKey

      const checkbox = target.closest('.task-item input[type="checkbox"]')
      if (checkbox) {
        // The markdown decides what is checked, not the DOM.
        event.preventDefault()
        toggleTask(checkbox as HTMLInputElement)
        return
      }

      const tag = target.closest('.tag')
      if (tag) {
        event.preventDefault()
        const name = (tag as HTMLElement).dataset.tag ?? (tag.textContent ?? '').replace(/^#/, '')
        if (name) searchFor(`tag:${name}`)
        return
      }

      const link = target.closest('.internal-link')
      if (link) {
        event.preventDefault()
        const anchor = link as HTMLElement
        if (anchor.dataset.app) {
          openAppLink(anchor.dataset.app)
          return
        }
        const href = anchor.dataset.href ?? ''
        if (!href) return
        const heading = anchor.dataset.heading ?? ''
        const block = anchor.dataset.block ?? ''
        // Navigate from the note the link was written in — the same origin the
        // renderer resolved it against — so a homonym cannot open one note in
        // the embed and a different one on click.
        // The heading goes along: of a file it is the page, or the view of a base.
        const opened = store.openLink(href, ownerOf(anchor), { newTab, ...(heading ? { subpath: heading } : {}) })
        if (block) {
          void Promise.resolve(opened).then(() => showBlock(block, hostRef.current))
        } else if (heading) {
          void Promise.resolve(opened).then(() => scrollToHeading(slugifyHeading(heading)))
        } else {
          void opened
        }
        return
      }

      const embedTitle = target.closest('.embed-title')
      if (embedTitle) {
        event.preventDefault()
        const embed = embedTitle.closest('.embed') as HTMLElement | null
        const href = embed?.dataset.href ?? ''
        // The `![[…]]` was written in whatever note *contains* this embed, so
        // the origin is the owner of its parent, not of the embed itself.
        if (href) void store.openLink(href, ownerOf(embed?.parentElement ?? null), { newTab })
        return
      }

      const anchor = target.closest('a') as HTMLAnchorElement | null
      if (!anchor) return
      // External links are plain anchors with target=_blank — let the browser go.
      if (anchor.classList.contains('external-link')) return

      const href = anchor.getAttribute('href') ?? ''
      if (href.startsWith('#')) {
        // Heading anchors and footnote refs: move the fragment and scroll, but
        // never let the SPA navigate.
        event.preventDefault()
        if (href.length > 1) {
          let slug = href.slice(1)
          try {
            slug = decodeURIComponent(slug)
          } catch {
            /* a malformed escape is used verbatim */
          }
          updateHash(slug)
          // A heading's `#` carries the bare slug and the heading's id is the
          // prefixed form of it; a footnote ref names its target's id as is.
          if (anchor.classList.contains('heading-anchor')) scrollToHeading(slug)
          else scrollToSelector(`[id="${slug.replace(/["\\]/g, '\\$&')}"]`)
        }
      }
    },
    [ownerOf, paneId, scrollToHeading, scrollToSelector, toggleTask],
  )

  /* ---- output ------------------------------------------------------- */

  const hostClass = `preview-host${readableLineLength ? ' is-readable-width' : ''}`

  if (!note || content.trim() === '') {
    return (
      <div className={hostClass} ref={hostRef} data-pane={paneId} onClick={handleClick}>
        <div className="pane-empty empty-state">
          {note ? (
            <>
              <p className="pane-empty-title">This note is empty.</p>
              <p>Switch to editing to start writing.</p>
            </>
          ) : (
            <>
              <p className="pane-empty-title">Nothing to preview.</p>
              <p>{path ? `${path} is not in this vault.` : 'Open a note to see it rendered here.'}</p>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      className={hostClass}
      ref={hostRef}
      data-pane={paneId}
      data-note={path}
      onClick={handleClick}
      onScroll={handleScroll}
    >
      <NotePage html={html} pageRef={pageRef} />
    </div>
  )
}

export default Preview
