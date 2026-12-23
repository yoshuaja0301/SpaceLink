/**
 * SpaceLink — a base or a canvas as the text it is.
 *
 * The way to such a file when it cannot be read as what it should be, and by
 * the command "Edit as text". Every view on a file shares one document
 * (`state/documents.ts`), which saves what is typed here.
 */
import type { JSX } from 'react'
import { useEffect } from 'react'

import { documentChanged, openDocument, setDocumentText, useDocument } from '../state/documents'
import { plainName, useAppStore } from '../state/store'
import type { NotePath, ViewMode } from '../types'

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
        <textarea
          className="file-text-input"
          aria-label={`Text of ${name}`}
          value={doc.text}
          readOnly={doc.readOnly}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          onChange={(event) => setDocumentText(path, event.currentTarget.value)}
        />
      ) : (
        <div className="view-loading" role="status" aria-live="polite">
          <span>Loading “{name}”…</span>
        </div>
      )}
    </div>
  )
}

export default TextFileView
