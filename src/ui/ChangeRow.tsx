/** SpaceLink — one change in a list: what it was, how much, and the button that takes it back. */
import type { JSX } from 'react'
import { memo, useEffect, useRef, useState } from 'react'

import { useAppStore } from '../state/store'
import type { Actor, ChangeEntry, VaultHistory } from '../types'
import { formatAbsoluteTime } from './NoteInfo'
import { useCounts, whyNot } from './changeList'
import type { Counts } from './changeList'
import { count, lostInRow, nameOf, whatOf, whenOf, whoOf } from './changeWords'

/** Who, with a mark on an AI: that is what the reader looks for first. */
export function Who({ actor }: { actor: Actor }): JSX.Element {
  return (
    <span className={`change-who is-${actor.kind}`}>
      <span className="change-who-name">{whoOf(actor)}</span>
      {actor.kind === 'ai' && <span className="change-ai">AI</span>}
    </span>
  )
}

export function LineCounts({ counts }: { counts: Counts }): JSX.Element {
  return (
    <span className="change-counts">
      {/* A side with nothing says nothing: a new note is only `+3`. */}
      <span aria-hidden="true">
        {(counts.added > 0 || counts.removed === 0) && <span className="change-added">+{counts.added}</span>}{' '}
        {counts.removed > 0 && <span className="change-removed">−{counts.removed}</span>}
      </span>
      <span className="changes-spoken">
        {count(counts.added, 'line')} added, {count(counts.removed, 'line')} removed
      </span>
    </span>
  )
}

/** Tells each row when it comes on the screen. One for all of them: there may be thousands. */
const onScreen = new WeakMap<Element, () => void>()
const observer =
  typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(
        (seen) => {
          for (const { isIntersecting, target } of seen) if (isIntersecting) onScreen.get(target)?.()
        },
        { rootMargin: '100px' },
      )
    : null

export interface ChangeRowProps {
  history: VaultHistory
  entry: ChangeEntry
  /** What the row starts with: who made the change, or which file it was. */
  lead: 'who' | 'file'
  open?: boolean
  onOpen(entry: ChangeEntry): void
  onUndo(entry: ChangeEntry): Promise<void>
}

export const ChangeRow = memo(function ChangeRow({ history, entry, lead, open, onOpen, onUndo }: ChangeRowProps): JSX.Element {
  const row = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(observer === null)
  const [busy, setBusy] = useState(false)
  // Drawn again when the reader may change other notes than before.
  useAppStore((state) => state.accessEpoch)
  useEffect(() => {
    const element = row.current
    if (!observer || !element) return undefined
    onScreen.set(element, () => {
      setVisible(true)
      observer.unobserve(element)
    })
    observer.observe(element)
    return () => observer.unobserve(element)
  }, [])
  const counts = useCounts(history, entry, visible)
  const undo = (): void => {
    setBusy(true)
    void onUndo(entry).finally(() => setBusy(false))
  }

  const folder = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf('/')))
  return (
    <div ref={row} className={`change-row${open ? ' is-open' : ''}${entry.undone ? ' is-undone' : ''}`} role="listitem">
      <button type="button" className="change-open" data-change={entry.id} aria-current={open || undefined} onClick={() => onOpen(entry)}>
        <span className="change-line">
          {lead === 'who' ? (
            <Who actor={entry.actor} />
          ) : (
            <span className="change-file" title={entry.path}>
              {nameOf(entry.path)}
              {folder !== '' && <span className="change-folder">{folder}</span>}
            </span>
          )}
          <time className="change-when" title={formatAbsoluteTime(entry.time)}>
            {whenOf(entry)}
          </time>
        </span>
        <span className="change-line change-what">
          <span className={entry.action === 'remove' ? 'change-gone' : undefined}>
            {whatOf(entry)}
            {lostInRow(entry)}
          </span>
          {counts && (
            <>
              <span aria-hidden="true">·</span>
              <LineCounts counts={counts} />
            </>
          )}
        </span>
      </button>
      {entry.undone ? (
        <span className="change-undone">Undone</span>
      ) : whyNot(entry) === undefined ? (
        <button type="button" className="btn change-undo" disabled={busy} aria-label={`Undo: ${whatOf(entry)}, ${nameOf(entry.path)}, ${whenOf(entry)}`} onClick={undo}>
          Undo
        </button>
      ) : null}
    </div>
  )
})
