/** SpaceLink — at the foot of the backlinks: notes about the same thing that are not linked yet. */
import type { JSX } from 'react'
import { useState } from 'react'

import { dirName } from '../core/vault/paths'
import { useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { Section } from './BacklinksPanel'
import { copyText } from './copyText'
import { Icon } from './Icon'
import { shortestTarget } from './outgoing'
import { canAnswer, useAskedState, useRelated } from './useMeaning'

const COLLAPSE_KEY = 'spacelink.relatedCollapsed'

function loadCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === 'true'
  } catch {
    return false
  }
}

/** For the reader to paste where they want it: nothing is written into the note for them. */
async function copyLink(target: NotePath, from: NotePath): Promise<void> {
  const copied = await copyText(`[[${shortestTarget(target, from, useAppStore.getState().index)}]]`)
  const { pushToast } = useAppStore.getState()
  if (copied) pushToast('Link copied.', 'success')
  else pushToast('Could not reach the clipboard', 'error')
}

export function RelatedNotes({ path }: { path: NotePath }): JSX.Element | null {
  const meaning = useAppStore((state) => state.adapter?.meaning)
  const usable = canAnswer(useAskedState(meaning, path))
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  const answer = useRelated(meaning, collapsed ? null : path)

  if (!usable || answer?.failed) return null

  const toggle = (): void => {
    setCollapsed(!collapsed)
    try {
      localStorage.setItem(COLLAPSE_KEY, String(!collapsed))
    } catch {
      /* private mode: it just opens again next time */
    }
  }

  return (
    <Section title="Related notes" count={answer?.related.length} collapsed={collapsed} onToggle={toggle}>
      {answer?.related.map((note) => {
        const title = note.parsed.title || note.name
        const folder = dirName(note.path)
        return (
          <div className="finding-line meaning-related" key={note.path}>
            <button
              type="button"
              className="nav-item"
              title={note.path}
              data-preview={note.path}
              data-preview-from={path}
              onClick={(event) => useAppStore.getState().openPath(note.path, { newTab: event.metaKey || event.ctrlKey })}
            >
              <Icon name="file" size={13} />
              <span className="nav-item-title">
                {title}
                {folder && <> <span className="finding-note">{folder}</span></>}
              </span>
            </button>
            <button
              type="button"
              className="btn btn-ghost finding-do"
              aria-label={`Copy a link to ${title}`}
              title="Copy a link to this note"
              onClick={() => void copyLink(note.path, path)}
            >
              Link
            </button>
          </div>
        )
      })}
      {answer?.complete && answer.related.length === 0 && (
        <div className="empty-state">
          <p>No other note is close to this one.</p>
        </div>
      )}
      {answer?.complete === false && <p className="meaning-note">Still reading your notes, so some may be missing.</p>}
      {!answer && !collapsed && <p className="meaning-note">Looking for notes close to this one…</p>}
    </Section>
  )
}
