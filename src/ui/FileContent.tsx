/**
 * SpaceLink — what is in a file that is not a note: read from the vault, and
 * shown by the browser. For the tab of a file (`FileView`) and for `![[…]]` in a
 * note (`LiveEmbeds`).
 *
 * The app and its saved sign-in are at the same address as the files it shows,
 * so nothing in a file may run here. The app says itself what a file is, by its
 * name and for a PDF by its first bytes, and never the file or the server. HTML
 * is not shown at all, an SVG only as a picture (see `pictureUrl`), and nothing
 * but a real PDF goes in a frame.
 */
import type { JSX, ReactNode, SyntheticEvent } from 'react'
import { useEffect, useState } from 'react'

import type { MediaKind } from '../core/mediaKinds'
import { mimeTypeOf } from '../core/vault/paths'
import { plainName, reasonOf, useAppStore } from '../state/store'
import type { NotePath, VaultFile } from '../types'
import { ViewLoading } from './lazy'
import { pictureUrl } from './useRenderContext'

/** Longer texts would hold the page up, and nobody reads them here. */
const MAX_TEXT = 5 * 1024 * 1024
/** Where a PDF may begin, in bytes: some have a few of something else before it. */
const PDF_HEAD = 1024

/* ---- keeping a file ------------------------------------------------------ */

/** Give `blob` to the browser to keep under `name`. False when it cannot. */
function giveFile(name: string, blob: Blob): boolean {
  let url = ''
  try {
    // Without its own type: a browser that opens a download instead of keeping
    // it must not run an HTML file at the address of the app.
    url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.rel = 'noopener'
    anchor.click()
    return true
  } catch {
    return false
  } finally {
    // Let go of late: some browsers fetch it only after the click is over.
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}

export async function downloadVaultFile(path: NotePath): Promise<void> {
  const { adapter, pushToast } = useAppStore.getState()
  if (!adapter) return
  const name = plainName(path)
  let blob: Blob
  try {
    blob = await adapter.readBinary(path)
  } catch (error) {
    pushToast(`Could not download "${name}": ${reasonOf(error, adapter, 'open')}`, 'error')
    return
  }
  if (!giveFile(name, blob)) pushToast('Downloads are not available in this browser', 'error')
}

export function DownloadButton({ path, primary = false }: { path: NotePath; primary?: boolean }): JSX.Element {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className={primary ? 'btn btn-primary' : 'btn'}
      disabled={busy}
      onClick={() => {
        setBusy(true)
        void downloadVaultFile(path).finally(() => setBusy(false))
      }}
    >
      Download
    </button>
  )
}

/* ---- reading a file ------------------------------------------------------ */

type Read =
  | { state: 'reading' }
  | { state: 'shown'; content: string }
  | { state: 'not'; why: string }
  | { state: 'failed'; reason: string }

async function isPdf(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, PDF_HEAD).arrayBuffer())
  return String.fromCharCode(...head).includes('%PDF-')
}

/** UTF-8, unless the file begins with the mark of UTF-16, as what Excel calls "Unicode text" does. */
async function readText(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const [first, second] = bytes
  const encoding = first === 0xff && second === 0xfe ? 'utf-16le' : first === 0xfe && second === 0xff ? 'utf-16be' : 'utf-8'
  return new TextDecoder(encoding).decode(bytes)
}

/** The address of what is in the file, or its text; or the sentence that says why there is none. */
async function contentOf(blob: Blob, path: NotePath, kind: MediaKind): Promise<Read> {
  if (kind === 'text') return { state: 'shown', content: await readText(blob) }
  if (kind === 'picture') return { state: 'shown', content: await pictureUrl(blob, path) }
  if (kind === 'pdf' && !(await isPdf(blob))) {
    return { state: 'not', why: 'This file says it is a PDF, but it is not one.' }
  }
  return { state: 'shown', content: URL.createObjectURL(new Blob([blob], { type: mimeTypeOf(path) })) }
}

/** Why it is not even read, or null. */
function whyNot(file: VaultFile, kind: MediaKind): string | null {
  if (kind === 'pdf' && navigator.pdfViewerEnabled === false) return 'This browser cannot show PDFs here.'
  if (kind === 'text' && file.size > MAX_TEXT) return 'This file is too large to show here.'
  return null
}

function useContent(file: VaultFile, kind: MediaKind): [Read, () => void] {
  const { path, size, mtime } = file
  const [read, setRead] = useState<Read>({ state: 'reading' })
  const [times, setTimes] = useState(0)
  const refused = whyNot(file, kind)

  useEffect(() => {
    if (refused !== null) return undefined
    const { adapter } = useAppStore.getState()
    if (!adapter) return undefined
    let left = false
    // What is there stays until the new one is: a file that somebody saves
    // again meanwhile does not go blank first.
    void adapter
      .readBinary(path)
      .then((blob) => contentOf(blob, path, kind))
      .catch((error: unknown): Read => ({ state: 'failed', reason: reasonOf(error, adapter, 'open') }))
      .then((next) => {
        if (!left) setRead(next)
        else if (next.state === 'shown') letGo(next.content, kind)
      })
    return () => {
      left = true
    }
    // Another size or time is another file under the same name.
  }, [path, size, mtime, kind, refused, times])

  const content = read.state === 'shown' ? read.content : null
  useEffect(() => () => letGo(content, kind), [content, kind])

  const again = (): void => {
    setRead({ state: 'reading' })
    setTimes((before) => before + 1)
  }
  return [refused === null ? read : { state: 'not', why: refused }, again]
}

function letGo(content: string | null, kind: MediaKind): void {
  if (kind !== 'text' && content?.startsWith('blob:')) URL.revokeObjectURL(content)
}

/* ---- showing it ---------------------------------------------------------- */

/** `page` of `page=3&height=400`, when it is a number. */
export function numberIn(subpath: string | undefined, name: string): string | null {
  const value = new URLSearchParams(subpath).get(name)
  return value !== null && /^\d{1,6}$/.test(value) ? value : null
}

/** `#t=90`, `#t=1:30` and `#t=10,20`, as browsers take it. */
function timeIn(subpath: string | undefined): string {
  const time = new URLSearchParams(subpath).get('t')
  return time !== null && /^[\d:.,]+$/.test(time) ? `#t=${time}` : ''
}

/** iPads say they are Macs, but no Mac has a touch screen. */
const isIOS = (): boolean =>
  /iP(?:hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

/**
 * A sound that was recorded in a browser does not say how long it is, and then
 * shows no length and cannot be moved in. The browser finds it out when it is
 * sent far past the end; after that it goes back to where it was.
 */
function findLength(player: HTMLMediaElement): void {
  if (player.duration !== Infinity) return
  const from = player.currentTime
  const known = (): void => {
    if (player.duration === Infinity) return
    player.removeEventListener('durationchange', known)
    player.currentTime = from
  }
  player.addEventListener('durationchange', known)
  player.currentTime = Number.MAX_SAFE_INTEGER
}

function Player({ kind, src, name, message }: { kind: 'audio' | 'video'; src: string; name: string; message: Message }): JSX.Element {
  const [broken, setBroken] = useState(false)
  /** A film with no picture in it, as every recorded sound in a WebM file is: as low as a sound, and not a black box. */
  const [dark, setDark] = useState(false)
  if (broken) return message('This browser cannot play this file.')
  const onLoadedMetadata = ({ currentTarget }: SyntheticEvent<HTMLMediaElement>): void => {
    if (currentTarget instanceof HTMLVideoElement && currentTarget.videoWidth === 0) setDark(true)
    else findLength(currentTarget)
  }
  const same = { src, controls: true, preload: 'metadata', 'aria-label': name, onError: () => setBroken(true), onLoadedMetadata } as const
  return kind === 'audio' || dark ? <audio className="file-audio" {...same} /> : <video className="file-video" playsInline {...same} />
}

type Message = (text: string, more?: ReactNode) => JSX.Element

export interface FileContentProps {
  file: VaultFile
  kind: MediaKind
  subpath?: string
  /** In a note: what cannot be shown comes with a "Download" of its own, which a tab has in its header. */
  embedded?: boolean
  picture?: (url: string, name: string) => JSX.Element
}

export function FileContent({ file, kind, subpath, embedded = false, picture }: FileContentProps): JSX.Element {
  const [read, again] = useContent(file, kind)
  const { path } = file
  const name = plainName(path)
  const message: Message = (text, more) => (
    <div className={embedded ? 'file-message is-embedded' : 'file-message'} role="status">
      <p>{text}</p>
      {more}
      {embedded && <DownloadButton path={path} />}
    </div>
  )

  if (read.state === 'reading') return <ViewLoading label="file" />
  if (read.state === 'not') return message(read.why)
  if (read.state === 'failed') {
    const retry = (
      <button type="button" className="btn" onClick={again}>
        Try again
      </button>
    )
    return message(`"${name}" could not be loaded: ${read.reason}`, retry)
  }
  const { content } = read
  if (kind === 'text') {
    return (
      <pre className="file-plain" role="region" aria-label={name} tabIndex={0}>
        {content}
      </pre>
    )
  }
  if (kind === 'picture') return picture ? picture(content, name) : <img src={content} alt={name} />
  if (kind === 'pdf') {
    const page = numberIn(subpath, 'page')
    const src = page === null ? content : `${content}#page=${page}`
    return (
      <>
        {/* There, a frame holds the first page only. */}
        {!embedded && isIOS() && (
          <a className="btn file-open-pdf" href={src} target="_blank" rel="noopener noreferrer">
            Open in the browser
          </a>
        )}
        {/* Another page is another frame: not every viewer follows a change of the address. */}
        <iframe key={src} className="file-frame" src={src} title={name} />
      </>
    )
  }
  const src = content + timeIn(subpath)
  return <Player key={src} kind={kind} src={src} name={name} message={message} />
}
