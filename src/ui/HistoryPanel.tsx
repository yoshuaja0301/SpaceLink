/** SpaceLink — the History tab: what happened to the note on the screen, newest first. */
import type { JSX } from 'react'
import { useCallback } from 'react'

import { whyNot } from '../core/vault/access'
import { useAppStore } from '../state/store'
import type { ChangeEntry } from '../types'
import { ChangeRow } from './ChangeRow'
import { useChangeList } from './changeList'
import { count, nameOf } from './changeWords'
import { undoFromAfar } from './undo'
import { useHistoryState } from './useHistory'

export function HistoryPanel(): JSX.Element {
  const history = useAppStore((state) => state.adapter?.history ?? null)
  const path = useAppStore((state) => state.activeNote()?.path ?? '')
  const refusal = useAppStore((state) => whyNot(state.adapter, path)) ?? undefined
  const state = useHistoryState()
  const list = useChangeList(path === '' ? null : history, { path })

  const open = useCallback((entry: ChangeEntry): void => useAppStore.getState().openChanges({ entry }), [])
  const undo = useCallback((entry: ChangeEntry): Promise<void> => undoFromAfar(history!, entry), [history])

  if (!history || path === '') return <div className="empty-state">No note open.</div>

  const erase = async (): Promise<void> => {
    const { askConfirm, pushToast } = useAppStore.getState()
    const name = nameOf(path)
    const sure = await askConfirm(`Erase the old versions of "${name}"?`, {
      message: 'The note itself stays. This cannot be undone.',
      confirmLabel: 'Erase',
      danger: true,
    })
    if (!sure) return
    try {
      const erased = await history.forget(path)
      pushToast(`Erased ${count(erased, 'change')} from the history of "${name}".`, 'success')
    } catch (error) {
      pushToast(`The history was not erased: ${error instanceof Error ? error.message : String(error)}`, 'error')
    }
    list.again()
  }

  return (
    <div className="history-panel">
      <div className="panel-header">
        <span>History</span>
      </div>
      {state && !state.working && <HistoryOff problem={state.problem} />}
      {state?.older && <OlderPc />}
      {list.error && (
        <p className="changes-note" role="alert">
          {list.error}{' '}
          <button type="button" className="btn" onClick={list.again}>
            Try again
          </button>
        </p>
      )}
      {list.entries.length === 0 && !list.error && (
        <p className="empty-state" role="status">
          {list.loading ? 'Loading the history…' : state?.working === false ? 'No changes.' : 'No changes yet. Changes made from now on are listed here.'}
        </p>
      )}
      <div role="list" aria-label={`Changes to ${nameOf(path)}`}>
        {list.entries.map((entry) => (
          <ChangeRow key={entry.id} history={history} entry={entry} lead="who" onOpen={open} onUndo={undo} />
        ))}
      </div>
      {list.more && (
        <button type="button" className="btn changes-older" disabled={list.loading} onClick={list.older}>
          {list.loading ? 'Loading…' : 'Show older changes'}
        </button>
      )}
      {list.entries.length > 0 && !list.more && (
        <footer className="history-end">
          {state && <p>Older versions are kept for {count(state.days, 'day')}.</p>}
          <button type="button" className="btn btn-ghost" disabled={refusal !== undefined} title={refusal} onClick={() => void erase()}>
            Erase this note's history…
          </button>
        </footer>
      )}
    </div>
  )
}

/** Said above every list, as what is missing from it cannot be seen. */
export function HistoryOff({ problem }: { problem?: string }): JSX.Element {
  return (
    <div className="history-off" role="status">
      <strong>History is off.</strong> {problem ?? 'Changes are not written down at the moment, so they cannot be undone.'}
    </div>
  )
}

/** Beside every number of days, which is not true while this is so. */
export const OlderPc = (): JSX.Element => (
  <p className="changes-note" role="status">
    Another PC on this folder has an older SpaceLink. It drops old versions after 90 days, for all. Update it there.
  </p>
)

export default HistoryPanel
