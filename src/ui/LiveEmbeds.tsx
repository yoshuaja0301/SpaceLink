/**
 * SpaceLink — the parts of a note that a string of HTML cannot hold: a PDF, a
 * sound, a film, a base and a canvas, each `![[embedded]]` in it.
 *
 * `renderMarkdown` leaves a place for each (`renderLiveEmbed` in
 * core/markdown/render.ts). Every one is drawn in an element of its own, the
 * body, which is put in its place after each new rendering of the note. When the
 * same embed comes back in a new place its body moves there, so a sound goes on
 * playing while the note around it is written.
 */
import type { CSSProperties, JSX, MouseEvent as ReactMouseEvent, RefObject } from 'react'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

import { mediaKindOf } from '../core/mediaKinds'
import { fileName, plainName, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { FileContent, numberIn } from './FileContent'
import { keyOf, nameOfKey } from './fileKeys'
import { Guard } from './Guard'
import { ViewLoading, fetched } from './lazy'
import { isPrinting, onPrinting } from './printNoteState'

const BaseEmbed = fetched('base', async () => ({ default: (await import('./bases/BaseView')).BaseEmbed }))
const CanvasEmbed = fetched('canvas', async () => ({ default: (await import('./canvas/CanvasEmbed')).CanvasEmbed }))

/** How far from the screen one is loaded, in px. */
const NEAR = 600

interface Embed {
  kind: string
  /** '' for a base that is a code block. */
  path: NotePath
  text: string
  subpath: string
  from: NotePath
  size: string
  /** What the file is called there: its name, or the words after the `|`. */
  name: string
}

interface Place {
  key: string
  embed: Embed
  body: HTMLElement
}

/**
 * What each place asked for, read before its body was put in it. The files stand
 * in it by their keys, and `name` is '' where it is only the name of the file.
 */
const asked = new WeakMap<HTMLElement, Embed>()

function readPlace(place: HTMLElement): Embed {
  const { kind = '', path = '', subpath = '', from = '', size = '' } = place.dataset
  const content = place.textContent ?? ''
  const name = path === '' || content === fileName(path) ? '' : content
  return { kind, path: keyOf(path), subpath, from: keyOf(from), size, name, text: path ? '' : content }
}

/** The same with its files as they are called now. */
function withNames(embed: Embed): Embed {
  const path = nameOfKey(embed.path)
  return { ...embed, path, from: nameOfKey(embed.from), name: embed.name || fileName(path) }
}

/** The embeds of the page as it is now, each with its body in its place. */
function findPlaces(page: HTMLElement, known: readonly Place[]): Place[] {
  const bodies = new Map(known.map(({ key, body }) => [key, body]))
  const times = new Map<string, number>()
  return [...page.querySelectorAll<HTMLElement>('.live-embed[data-kind]')]
    .filter((place) => !place.parentElement?.closest('.live-embed'))
    .map((place) => {
      const embed = asked.get(place) ?? readPlace(place)
      asked.set(place, embed)
      // The same embed twice in a note is two: the first and the second.
      const what = JSON.stringify(embed)
      const time = times.get(what) ?? 0
      times.set(what, time + 1)
      const key = `${time} ${what}`

      let body = bodies.get(key)
      if (!body) {
        body = document.createElement('div')
        body.className = 'live-embed-body'
      }
      // In the same turn as it was taken out, so that the browser does not stop what plays.
      if (body.parentElement !== place) place.replaceChildren(body)
      return { key, embed, body }
    })
}

/** True once `element` has been near the screen, or was to be printed. */
function useNear(element: HTMLElement): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver !== 'function')
  const printing = useSyncExternalStore(onPrinting, isPrinting)
  useEffect(() => {
    if (printing) setNear(true)
  }, [printing])
  useEffect(() => {
    if (near) return undefined
    const watcher = new IntersectionObserver((seen) => seen.some((one) => one.isIntersecting) && setNear(true), {
      // The reading view scrolls by itself, and a margin counts for the one that is named only.
      root: element.closest('.preview-host'),
      rootMargin: `${NEAR}px 0px`,
    })
    watcher.observe(element)
    return () => watcher.disconnect()
  }, [element, near])
  return near
}

function EmbeddedFile({ embed }: { embed: Embed }): JSX.Element {
  const { path, subpath } = embed
  const file = useAppStore((state) => state.attachments.find((entry) => entry.path === path))
  const kind = mediaKindOf(path)
  if (!file || kind === null) {
    return (
      <div className="file-message is-embedded" role="status">
        <p>“{plainName(path)}” is not in this vault any more</p>
      </div>
    )
  }
  return <FileContent file={file} kind={kind} {...(subpath ? { subpath } : {})} embedded />
}

function Content({ embed }: { embed: Embed }): JSX.Element {
  const { kind, path, text, subpath, from } = embed
  if (kind === 'canvas') return <CanvasEmbed path={path} />
  if (kind !== 'base') return <EmbeddedFile embed={embed} />
  return <BaseEmbed {...(path ? { path } : { text })} {...(subpath ? { viewName: subpath } : {})} self={from} />
}

function LiveEmbed({ embed: wanted, body }: { embed: Embed; body: HTMLElement }): JSX.Element {
  const near = useNear(body)
  // In the same drawing as what is in it hears of the new name: a moment with the old one ends a cell that is typed in.
  useAppStore((state) => state.renamed)
  const embed = withNames(wanted)
  const { kind, path, subpath, size, name } = embed
  const [width, high] = size.split('x')
  const height = high ?? numberIn(subpath, 'height')
  const open = (event: ReactMouseEvent): void => {
    const newTab = event.metaKey || event.ctrlKey
    useAppStore.getState().openFile(path, { newTab, ...(subpath ? { subpath } : {}) })
  }
  return (
    <div className={`file-embed is-${kind}`} style={width ? { maxWidth: `${width}px` } : undefined}>
      {path !== '' && (
        <button type="button" className="file-embed-name" title={`Open ${path}`} onClick={open}>
          {name}
        </button>
      )}
      <div className="file-embed-content" style={height ? ({ '--embed-height': `${height}px` } as CSSProperties) : undefined}>
        <Guard>{near ? <Content embed={embed} /> : <ViewLoading label="file" />}</Guard>
      </div>
    </div>
  )
}

export function LiveEmbeds({ pageRef, html }: { pageRef: RefObject<HTMLElement | null>; html: string }): JSX.Element {
  const places = useRef<Place[]>([])
  const [shown, setShown] = useState<Place[]>([])
  useLayoutEffect(() => {
    if (!pageRef.current) return
    const now = findPlaces(pageRef.current, places.current)
    const same = now.length === places.current.length && now.every(({ key }, index) => key === places.current[index]!.key)
    places.current = now
    if (!same) setShown(now)
  }, [html, pageRef])
  return <>{shown.map(({ key, embed, body }) => createPortal(<LiveEmbed embed={embed} body={body} />, body, key))}</>
}

export default LiveEmbeds
