/**
 * SpaceLink — the layouts this browser keeps: what is open and where, each
 * under a name, to open, to replace with what is open now, and to delete.
 */
import type { FormEvent, JSX } from 'react'
import { useMemo, useState } from 'react'

import { loadVaultList, saveVaultList } from '../core/vaultLists'
import type { NamedLayout } from '../core/workspaces'
import { MAX_NAME, MAX_WORKSPACES, sameName, withWorkspace, withoutWorkspace, workspacesIn } from '../core/workspaces'
import { useAppStore } from '../state/store'
import type { WorkspaceLayout } from '../types'
import { currentLayout, openLayout } from './layout'
import { Modal } from './Modal'
import type { OverlayProps } from './Overlays'

const counted = (count: number, what: string): string => `${count} ${what}${count === 1 ? '' : 's'}`

/** What is in one, for the line under its name. */
function contentsOf({ panes }: WorkspaceLayout): string {
  const tabs = panes.reduce((sum, pane) => sum + pane.tabs.length, 0)
  return panes.length > 1 ? `${counted(tabs, 'tab')} in ${counted(panes.length, 'pane')}` : counted(tabs, 'tab')
}

export function WorkspacesDialog({ onClose }: OverlayProps): JSX.Element {
  const names = useAppStore((state) => state.listsOf)
  const pushToast = useAppStore((state) => state.pushToast)
  /** Counts what was stored here: the list is in the browser, and is read again. */
  const [stored, setStored] = useState(0)
  const entries = useMemo(() => (void stored, loadVaultList('workspaces', names)), [names, stored])
  const saved = useMemo(() => workspacesIn(entries), [entries])
  /** They are kept, and count when it is full: so they are not passed over in silence. */
  const unread = entries.length - saved.length
  const [name, setName] = useState('')
  const [opening, setOpening] = useState(false)
  const [said, setSaid] = useState('')

  const full = entries.length >= MAX_WORKSPACES
  const taken = saved.some((one) => sameName(one.name, name))

  const store = (next: readonly string[] | null, done: string): boolean => {
    const kept = next !== null && saveVaultList('workspaces', names, next)
    setSaid(
      kept ? done : next === null ? `There is room for ${MAX_WORKSPACES} workspaces. Delete one first.` : 'This browser has no room to keep it.',
    )
    if (kept) setStored((count) => count + 1)
    return kept
  }

  // Read again each time: another window may have saved one meanwhile.
  const now = (): string[] => loadVaultList('workspaces', names)
  const save = (event: FormEvent): void => {
    event.preventDefault()
    const wanted = name.trim()
    if (wanted !== '' && store(withWorkspace(now(), wanted, currentLayout()), `"${wanted}" is saved.`)) setName('')
  }

  const open = async (one: NamedLayout): Promise<void> => {
    setOpening(true)
    try {
      const gone = await openLayout(one.layout)
      if (gone > 0) {
        pushToast(`${gone} ${gone === 1 ? 'note in this workspace is' : 'notes in this workspace are'} no longer in the vault.`, 'info')
      }
      onClose()
    } catch (error) {
      setOpening(false)
      pushToast(`Could not open "${one.name}". ${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }

  const remove = async (one: NamedLayout): Promise<void> => {
    const sure = await useAppStore.getState().askConfirm(`Delete the workspace "${one.name}"?`, {
      message: 'The notes in it stay as they are.',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (sure) store(withoutWorkspace(now(), one.name), `"${one.name}" is deleted.`)
  }

  return (
    <Modal open title="Workspaces" onClose={onClose} width={560}>
      <div className="workspaces">
        <p className="workspaces-about">
          A workspace is what is open now and where: the panes, their tabs and the sidebars. It is kept in this browser.
        </p>
        <form className="workspaces-new" onSubmit={save}>
          <input
            className="input"
            aria-label="Name of the workspace"
            placeholder="Name"
            value={name}
            maxLength={MAX_NAME}
            autoFocus
            autoComplete="off"
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={name.trim() === '' || opening || (full && !taken)}>
            {taken ? 'Replace' : 'Save'}
          </button>
        </form>
        <p className="workspaces-said" role="status">
          {opening
            ? 'Saving what is open first…'
            : taken
              ? 'There is a workspace with this name. It is replaced.'
              : said || (full ? `There is room for ${MAX_WORKSPACES} workspaces. Delete one first.` : '')}
        </p>
        {saved.length > 0 ? (
          <ul className="workspaces-list" aria-label="Saved workspaces">
            {saved.map((one) => (
              <li key={one.name}>
                <div className="workspaces-name">
                  <strong>{one.name}</strong>
                  <span>{contentsOf(one.layout)}</span>
                </div>
                <div className="workspaces-actions">
                  <button type="button" className="btn" aria-label={`Open ${one.name}`} disabled={opening} onClick={() => void open(one)}>
                    Open
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-label={`Replace ${one.name} with the current one`}
                    disabled={opening}
                    onClick={() => store(withWorkspace(now(), one.name, currentLayout()), `"${one.name}" is what is open now.`)}
                  >
                    Replace with the current one
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-label={`Delete ${one.name}`}
                    disabled={opening}
                    onClick={() => void remove(one)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          entries.length === 0 && <p className="workspaces-about">None saved yet.</p>
        )}
        {unread > 0 && (
          <p className="workspaces-about">
            {counted(unread, 'workspace')} cannot be read here. A newer version of SpaceLink may have saved {unread === 1 ? 'it' : 'them'}: reload
            the page to get that version.
          </p>
        )}
      </div>
    </Modal>
  )
}

export default WorkspacesDialog
