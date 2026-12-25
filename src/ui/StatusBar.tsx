/**
 * SpaceLink — the status bar.
 *
 * Vault identity on the left (and the way back to the vault picker), readouts
 * for the note in the active pane on the right. With no note open the right
 * half simply disappears rather than showing a row of zeroes.
 */
import type { JSX } from 'react'
import { useMemo } from 'react'

import type { ViewMode } from '../types'
import { isDenied } from '../core/vault/access'
import { useDocument } from '../state/documents'
import { useAppStore } from '../state/store'
import { useSelected } from './editor/selected'
import { Icon } from './Icon'
import { Guard } from './Guard'
import { packs } from './packs'
import type { Pack } from './packs/types'

const MODE_LABELS: Record<ViewMode, string> = { edit: 'Edit', split: 'Split', preview: 'Preview' }

function plural(count: number, singular: string): string {
  return `${count.toLocaleString()} ${singular}${count === 1 ? '' : 's'}`
}

/** Ask the shell to show the vault picker. App listens for this on `window`. */
export function requestVaultPicker(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker'))
}

/** The items of one pack. By themselves, as a hook that throws takes its component along. */
function PackItems({ pack }: { pack: Pack }): JSX.Element {
  const items = pack.useStatus?.() ?? []
  return (
    <>
      {items.map(({ text, title, onPhones, run }, index) => (
        <button
          key={index}
          type="button"
          className={onPhones ? 'statusbar-item' : 'statusbar-item is-secondary'}
          title={title}
          onClick={run}
        >
          {text}
        </button>
      ))}
    </>
  )
}

export function StatusBar(): JSX.Element {
  const panes = useAppStore((s) => s.panes)
  const activePaneId = useAppStore((s) => s.activePaneId)
  const notes = useAppStore((s) => s.notes)
  const index = useAppStore((s) => s.index)
  const dirty = useAppStore((s) => s.dirty)
  const saving = useAppStore((s) => s.saving)
  const vaultName = useAppStore((s) => s.vaultName)

  const pane = panes.find((candidate) => candidate.id === activePaneId) ?? panes[0]
  const tab = pane?.tabs.find((candidate) => candidate.id === pane.activeTabId) ?? null
  const path = tab && tab.kind === 'note' ? tab.path : null
  const note = path ? (notes.get(path) ?? null) : null
  const selected = useSelected(pane?.id ?? '')

  // Backlinks are derived, not stored: recompute only when the note or the
  // link index changes (every edit anywhere rebuilds the index).
  const backlinks = useMemo(() => {
    if (!path) return 0
    return useAppStore
      .getState()
      .backlinksFor(path)
      .reduce((total, group) => total + group.edges.length, 0)
  }, [path, index])

  // A base or a canvas is saved like a note, and says so like one.
  const isText = tab?.kind === 'base' || tab?.kind === 'canvas'
  const doc = useDocument(isText ? (tab.path ?? '') : '')

  const isSaving = isText ? doc.saving : path !== null && saving.has(path)
  const isDirty = isText ? doc.dirty : path !== null && dirty.has(path)
  const isAway = useAppStore((s) => s.adapter === null)
  // One that may only be read is shown as a preview, whatever its tab says (`Workspace.tsx`).
  const denied = useAppStore((s) => path !== null && isDenied(s.adapter, path))
  const saveLabel = isSaving ? 'Saving…' : isDirty ? 'Unsaved changes' : 'Saved'

  return (
    <footer className="statusbar" inert={isAway}>
      <button
        type="button"
        className="statusbar-item"
        aria-label={`Vault: ${vaultName || 'none'}. Open the vault picker`}
        title="Open the vault picker"
        onClick={requestVaultPicker}
      >
        <Icon name="folder" size={12} />
        <span>{vaultName || 'No vault'}</span>
      </button>
      <span className="statusbar-item is-secondary">{plural(notes.size, 'note')}</span>

      <span className="statusbar-spacer" />

      {packs.map((pack, index) => (
        <Guard key={index} quiet>
          <PackItems pack={pack} />
        </Guard>
      ))}

      {note && tab && (
        <>
          {/* Everything from here to the save state is `is-secondary`: on a
              phone the bar cannot hold it all, and what must survive is
              whether the note is saved. See the media query in app.css. */}
          <span className="statusbar-item is-secondary" title="Current view mode">
            {MODE_LABELS[denied && !isDirty ? 'preview' : tab.mode]}
          </span>
          {selected ? (
            // On a phone too: it is what was asked for a moment ago.
            <span className="statusbar-item" title={selected.pieces > 1 ? `Selected in ${selected.pieces} places` : undefined}>
              {selected.words.toLocaleString()} of {plural(note.parsed.wordCount, 'word')}
            </span>
          ) : (
            <span className="statusbar-item is-secondary">{plural(note.parsed.wordCount, 'word')}</span>
          )}
          <span className="statusbar-item is-secondary">{plural(note.content.length, 'character')}</span>
          <span className="statusbar-item is-secondary" title="Links pointing at this note">
            {plural(backlinks, 'backlink')}
          </span>
        </>
      )}
      {((note && tab) || (isText && doc.status === 'ready' && !doc.readOnly)) && (
        <span
          className={isDirty || isSaving ? 'statusbar-item is-dirty' : 'statusbar-item'}
          role="status"
          aria-live="polite"
        >
          {!isSaving && !isDirty && <Icon name="check" size={12} />}
          {saveLabel}
        </span>
      )}
    </footer>
  )
}

export default StatusBar
