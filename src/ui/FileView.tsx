/**
 * SpaceLink — the tab of a file that is neither a note, a base nor a canvas:
 * what it is called, how large it is, what is in it when that can be shown, and
 * ways to have it.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'

import { mediaKindOf } from '../core/mediaKinds'
import { plainName, useAppStore } from '../state/store'
import type { NotePath, Tab } from '../types'
import { DownloadButton, FileContent } from './FileContent'

const UNITS = ['bytes', 'KB', 'MB', 'GB']

/** `1,234` as `1.2 KB`. */
export function sizeText(bytes: number): string {
  let [size, unit] = [bytes, 0]
  // Rounded first: 1,048,575 bytes are 1 MB, and not 1,024 KB.
  while (unit < UNITS.length - 1 && Math.round(size * 10) / 10 >= 1024) {
    size /= 1024
    unit += 1
  }
  if (unit === 0) return `${bytes.toLocaleString()} ${bytes === 1 ? 'byte' : 'bytes'}`
  return `${(Math.round(size * 10) / 10).toLocaleString()} ${UNITS[unit]}`
}

/** The link to `path`, as "Copy wiki link" of the explorer gives it: the name with its extension. */
async function copyLink(path: NotePath): Promise<void> {
  const { pushToast } = useAppStore.getState()
  try {
    await navigator.clipboard.writeText(`[[${plainName(path)}]]`)
    pushToast('Copied wiki link', 'success')
  } catch {
    // Not there without https, or not allowed.
    pushToast('Clipboard is not available', 'error')
  }
}

/* ---- a picture ----------------------------------------------------------- */

const ZOOM_STEP = 1.25
const [LEAST, MOST] = [0.05, 20]

/** A picture that fits the tab, or in any size, to be dragged about then. */
function Picture({ url, name }: { url: string; name: string }): JSX.Element {
  /** How many pixels of the screen one of the picture takes; null while it fits. */
  const [zoom, setZoom] = useState<number | null>(null)
  /** What it takes while it fits, for the number shown and for the first step. */
  const [fitted, setFitted] = useState(1)
  const box = useRef<HTMLDivElement | null>(null)
  const image = useRef<HTMLImageElement | null>(null)
  /** The middle of what is seen, as parts of the whole. */
  const middle = useRef<{ x: number; y: number } | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)

  /** An SVG may have no size of its own. */
  const naturalWidth = (): number => image.current?.naturalWidth || image.current?.clientWidth || 1
  const measure = (): number => {
    const now = (image.current?.clientWidth ?? 0) / naturalWidth() || 1
    if (zoom === null) setFitted(now)
    return now
  }

  const show = (next: number | null): void => {
    const element = box.current
    if (element) {
      middle.current = {
        x: (element.scrollLeft + element.clientWidth / 2) / element.scrollWidth,
        y: (element.scrollTop + element.clientHeight / 2) / element.scrollHeight,
      }
    }
    setZoom(next === null ? null : Math.min(MOST, Math.max(LEAST, next)))
  }
  const step = (by: number): void => show((zoom ?? measure()) * by)

  useLayoutEffect(() => {
    const element = box.current
    if (!element || !middle.current) return
    element.scrollLeft = middle.current.x * element.scrollWidth - element.clientWidth / 2
    element.scrollTop = middle.current.y * element.scrollHeight - element.clientHeight / 2
  }, [zoom])

  // What fits changes with the size of the tab.
  useLayoutEffect(() => {
    const element = box.current
    if (zoom !== null || !element || typeof ResizeObserver !== 'function') return undefined
    const watcher = new ResizeObserver(() => void measure())
    watcher.observe(element)
    return () => watcher.disconnect()
  }, [zoom])

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === '+' || event.key === '=') step(ZOOM_STEP)
    else if (event.key === '-') step(1 / ZOOM_STEP)
    else if (event.key === '0') show(null)
    else if (event.key === '1') show(1)
    else return
    event.preventDefault()
  }

  // A finger scrolls it by itself.
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return
    drag.current = { x: event.clientX, y: event.clientY }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return
    event.currentTarget.scrollLeft -= event.clientX - drag.current.x
    event.currentTarget.scrollTop -= event.clientY - drag.current.y
    drag.current = { x: event.clientX, y: event.clientY }
  }
  const stopDrag = (): void => {
    drag.current = null
  }

  return (
    <>
      <div
        ref={box}
        className={zoom === null ? 'file-picture is-fitted' : 'file-picture'}
        role="group"
        aria-label="Picture"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
      >
        <img
          ref={image}
          src={url}
          alt={name}
          draggable={false}
          onLoad={measure}
          // The one thing about it that the reader sets.
          style={zoom === null ? undefined : { width: naturalWidth() * zoom }}
        />
      </div>
      <div className="file-zoom" role="toolbar" aria-label="Size of the picture">
        <button type="button" className="btn" aria-label="Smaller" onClick={() => step(1 / ZOOM_STEP)}>
          −
        </button>
        <output aria-label="Size">{`${Math.round((zoom ?? fitted) * 100)}%`}</output>
        <button type="button" className="btn" aria-label="Larger" onClick={() => step(ZOOM_STEP)}>
          +
        </button>
        <button type="button" className="btn" aria-pressed={zoom === null} onClick={() => show(null)}>
          Fit
        </button>
        <button type="button" className="btn" aria-pressed={zoom === 1} onClick={() => show(1)}>
          Real size
        </button>
      </div>
    </>
  )
}

/* ---- the tab ------------------------------------------------------------- */

export function FileView({ path, subpath }: { path: NotePath; subpath?: string }): JSX.Element {
  const file = useAppStore((state) => state.attachments.find((entry) => entry.path === path))
  const name = plainName(path)
  if (!file) {
    return (
      <div className="file-message" role="status">
        <h2>“{name}” is not in this vault any more</h2>
      </div>
    )
  }
  const kind = mediaKindOf(path)
  return (
    <div className="file-view">
      <div className="file-bar">
        <h2 title={path}>{name}</h2>
        <span className="file-bar-note">{sizeText(file.size)}</span>
        <DownloadButton path={path} />
        <button type="button" className="btn" onClick={() => void copyLink(path)}>
          Copy link
        </button>
      </div>
      {kind === null ? (
        <div className="file-message">
          <p>SpaceLink cannot show this kind of file.</p>
        </div>
      ) : (
        <FileContent
          file={file}
          kind={kind}
          {...(subpath === undefined ? {} : { subpath })}
          picture={(url, title) => <Picture key={url} url={url} name={title} />}
        />
      )}
    </div>
  )
}

/** For the media pack, which gives the whole tab. */
export function FileTab({ tab }: { tab: Tab; paneId: string }): JSX.Element {
  return <FileView path={tab.path ?? ''} {...(tab.subpath === undefined ? {} : { subpath: tab.subpath })} />
}

export default FileTab
