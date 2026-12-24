/**
 * SpaceLink — a base or a canvas as the text it is.
 *
 * The way to such a file when it cannot be read as what it should be, and by
 * the command "Edit as text". Every view on a file shares one document
 * (`state/documents.ts`), which saves what is typed here.
 */
import type { JSX } from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'

import { documentChanged, openDocument, setDocumentText, useDocument } from '../state/documents'
import { plainName, useAppStore } from '../state/store'
import type { NotePath, ViewMode } from '../types'
import { textChanges } from './editor/textChanges'

export interface TextFileViewProps {
  path: NotePath
  paneId: string
  /** Why the file cannot be shown as what it is. Its text is one click away then. */
  problem?: { line?: number; message: string }
  /** There is a view of this file to go back to. */
  hasView?: boolean
}

/** What the file is called in a sentence. */
const kindOf = (path: NotePath): string => (path.toLowerCase().endsWith('.canvas') ? 'canvas' : 'base')

/** The mode of a tab says how it shows its file: `edit` is as text. */
function show(paneId: string, mode: ViewMode): void {
  const store = useAppStore.getState()
  // `setViewMode` is about the active pane, so claim it first.
  store.setActivePane(paneId)
  store.setViewMode(mode)
}

/** Where the place `at` of the text `was` is in `now`: before the same words. */
function placeIn(was: string, now: string, at: number): number {
  let moved = 0
  for (const { from, to, insert } of textChanges(was, now)) {
    if (from > at || (from === at && to > at)) break
    // In the middle of what was replaced: behind what stands there now.
    moved += insert.length - (Math.min(to, at) - from)
  }
  return at + moved
}

/** The text of the file. A change made elsewhere leaves the caret at the words it was at; the browser puts it at the end. */
function TextField({ name, text, readOnly, onText }: { name: string; text: string; readOnly: boolean; onText(text: string): void }): JSX.Element {
  const field = useRef<HTMLTextAreaElement | null>(null)
  const caret = useRef<[number, number, HTMLTextAreaElement['selectionDirection']] | null>(null)
  const { current } = field
  // Read before React puts the new text in, which moves it.
  if (current && current.value !== text && document.activeElement === current) {
    const place = (at: number): number => placeIn(current.value, text, at)
    caret.current = [place(current.selectionStart), place(current.selectionEnd), current.selectionDirection]
  }
  useLayoutEffect(() => {
    if (caret.current) field.current!.setSelectionRange(...caret.current)
    caret.current = null
  })
  return (
    <textarea
      ref={field}
      className="file-text-input"
      aria-label={`Text of ${name}`}
      value={text}
      readOnly={readOnly}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      onChange={(event) => onText(event.currentTarget.value)}
    />
  )
}

export function TextFileView({ path, paneId, problem, hasView = false }: TextFileViewProps): JSX.Element {
  const doc = useDocument(path)
  const writable = useAppStore((state) => state.adapter?.writable ?? false)
  useEffect(() => openDocument(path), [path])

  const name = plainName(path)
  if (problem) {
    return (
      <div className="file-message" role="alert">
        <h2>“{name}” could not be read</h2>
        <p>{problem.line === undefined ? problem.message : `Line ${problem.line}: ${problem.message}`}</p>
        <p>Nothing in the file has been changed.</p>
        <button type="button" className="btn" onClick={() => show(paneId, 'edit')}>
          Edit as text
        </button>
      </div>
    )
  }
  if (doc.status === 'failed') {
    return (
      <div className="file-message" role="alert">
        <h2>“{name}” could not be opened</h2>
        <p>{doc.error}</p>
        <button type="button" className="btn" onClick={() => void documentChanged({ type: 'upsert', path })}>
          Try again
        </button>
      </div>
    )
  }
  if (doc.status === 'missing') {
    return (
      <div className="file-message" role="status">
        <h2>“{name}” is not in this vault any more</h2>
      </div>
    )
  }

  // Nothing typed before the text is there would be kept, so there is no box yet.
  const ready = doc.status === 'ready'
  return (
    <div className="file-text">
      <div className="file-bar">
        <h2>{name}</h2>
        {ready && doc.readOnly && (
          <span className="file-bar-note">
            {writable ? 'You can read this file but not change it.' : 'This vault is read-only.'}
          </span>
        )}
        {hasView && (
          <button type="button" className="btn" onClick={() => show(paneId, 'preview')}>
            Show the {kindOf(path)}
          </button>
        )}
      </div>
      {ready ? (
        <TextField name={name} text={doc.text} readOnly={doc.readOnly} onText={(text) => setDocumentText(path, text)} />
      ) : (
        <div className="view-loading" role="status" aria-live="polite">
          <span>Loading “{name}”…</span>
        </div>
      )}
    </div>
  )
}

export default TextFileView
