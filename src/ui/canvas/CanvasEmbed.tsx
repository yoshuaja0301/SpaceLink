/** SpaceLink — a canvas inside a note, or on another canvas: a drawing of it that opens it. */
import type { JSX, MouseEvent as ReactMouseEvent } from 'react'
import { useEffect, useMemo, useRef } from 'react'

import { readCanvas } from '../../core/canvas/canvasFile'
import { mergeCanvas } from '../../core/canvas/merge'
import { openDocument, useDocument } from '../../state/documents'
import { plainName, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { THEMED, drawCanvas } from './picture'
import { plural } from './words'

export function CanvasEmbed({ path }: { path: NotePath }): JSX.Element {
  const doc = useDocument(path)
  useEffect(() => openDocument(path, mergeCanvas), [path])
  const read = useMemo(() => (doc.status === 'ready' ? readCanvas(doc.text) : null), [doc.status, doc.text])
  const drawing = useMemo(() => (read?.ok ? drawCanvas(read.model, THEMED).svg : ''), [read])
  const name = plainName(path)

  // Drawn by hand: all of it was escaped where it was written.
  const place = useRef<HTMLSpanElement | null>(null)
  useEffect(() => {
    if (place.current) place.current.innerHTML = drawing
  }, [drawing])

  const message = (text: string): JSX.Element => (
    <div className="file-message is-embedded" role="status">
      <p>{text}</p>
    </div>
  )
  if (doc.status === 'missing') return message(`${path} is not in this vault.`)
  if (doc.status === 'failed') return message(`“${name}” could not be opened. ${doc.error ?? ''}`.trim())
  if (!read) return message('Loading…')
  if (!read.ok) return message(`“${name}” could not be read. ${read.line === undefined ? '' : `Line ${read.line}: `}${read.message}`)

  const { nodes, edges } = read.model
  const what = `${plural(nodes.length, 'card')} and ${plural(edges.length, 'arrow')}`
  const open = (event: ReactMouseEvent): void => useAppStore.getState().openFile(path, { newTab: event.metaKey || event.ctrlKey })
  if (nodes.length === 0) return message('This canvas is empty.')
  return (
    <button type="button" className="canvas-embed" aria-label={`Open ${path}, ${what}`} onClick={open}>
      <span ref={place} aria-hidden="true" />
    </button>
  )
}
