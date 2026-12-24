/**
 * SpaceLink — the notes and canvases that have comments, those that wait for
 * this person first. One of them opens with the comments beside it.
 */
import type { JSX } from 'react'
import { useEffect, useMemo, useState } from 'react'

import { readCanvas } from '../core/canvas/canvasFile'
import { documentAt } from '../state/documents'
import { dirname, personName, plainName, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { plural } from './canvas/words'
import { count } from './changeWords'
import { commentsOfCanvas, commentsOfNote, turnOf } from './CommentsPanelWork'
import type { Placed } from './CommentsPanelWork'
import { Modal } from './Modal'
import { openRightSidebarTab } from './RightSidebar'

/** So many canvases are read, the last changed first; this many at a time. */
const MOST_CANVASES = 500
const AT_ONCE = 6

interface Commented {
  path: NotePath
  comments: number
  yours: number
}

const rowOf = (path: NotePath, placed: readonly Placed[], me: string): Commented => ({
  path,
  comments: placed.length,
  yours: placed.filter(({ comment }) => turnOf(comment, me).yours).length,
})

const inOrder = (rows: readonly Commented[]): Commented[] =>
  rows.filter(({ comments }) => comments > 0).toSorted((a, b) => b.yours - a.yours || a.path.localeCompare(b.path))

const isCanvas = (path: NotePath): boolean => /\.canvas$/i.test(path)

/** The canvases with comments; null while they are read. */
function useCanvases(me: string): { rows: readonly Commented[]; unread: number } | null {
  const [found, setFound] = useState<{ rows: readonly Commented[]; unread: number } | null>(null)
  useEffect(() => {
    let isOpen = true
    const { adapter, attachments } = useAppStore.getState()
    const paths = attachments.filter(({ path }) => isCanvas(path)).toSorted((a, b) => b.mtime - a.mtime)
    const rows: Commented[] = []
    let unread = Math.max(0, paths.length - MOST_CANVASES)
    const left = paths.slice(0, MOST_CANVASES).map(({ path }) => path)
    const readSome = async (): Promise<void> => {
      for (let path = left.shift(); path !== undefined && isOpen; path = left.shift()) {
        try {
          // One that is open may say more than its file.
          const doc = documentAt(path)
          const read = readCanvas(doc?.status === 'ready' ? doc.text : await adapter!.read(path))
          if (read.ok) rows.push(rowOf(path, commentsOfCanvas(read.model), me))
          else unread += 1
        } catch {
          unread += 1
        }
      }
    }
    void Promise.all(Array.from({ length: AT_ONCE }, readSome)).then(() => {
      if (isOpen) setFound({ rows, unread })
    })
    return () => {
      isOpen = false
    }
  }, [me])
  return found
}

export function AllComments({ onClose }: { onClose(): void }): JSX.Element {
  const notes = useAppStore((state) => state.notes)
  const me = useAppStore((state) => personName(state.adapter))
  const inNotes = useMemo(() => [...notes.values()].map(({ path, content }) => rowOf(path, commentsOfNote(content), me)), [notes, me])
  const canvases = useCanvases(me)
  const rows = inOrder([...inNotes, ...(canvases?.rows ?? [])])
  const open = (path: NotePath): void => {
    onClose()
    useAppStore.getState().openFile(path)
    openRightSidebarTab('comments')
  }
  return (
    <Modal open title="All comments" width={560} onClose={onClose}>
      <div className="comments-all">
        {rows.length > 0 && (
          <ul>
            {rows.map(({ path, comments, yours }) => (
              <li key={path}>
                <button type="button" onClick={() => open(path)}>
                  <span className="comments-all-name">
                    {plainName(path)}
                    <small>{[isCanvas(path) && 'Canvas', dirname(path)].filter(Boolean).join(' in ')}</small>
                  </span>
                  <span className="comments-count">
                    {count(comments, 'comment')}
                    {yours > 0 && <strong>{yours} for you</strong>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="comments-none" role="status">
          {canvases === null
            ? 'Looking in the canvases…'
            : [rows.length === 0 && 'There are no comments in this vault.', canvases.unread > 0 && `${plural(canvases.unread, 'canvas', 'canvases')} could not be looked at.`].filter(Boolean).join(' ')}
        </p>
      </div>
    </Modal>
  )
}
