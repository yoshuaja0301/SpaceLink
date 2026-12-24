/** SpaceLink — a recording that is on this device and not in the vault, for the bar and for the settings. */
import type { JSX } from 'react'

import { Icon } from '../Icon'
import { spoken } from './kinds'
import { download, keep, throwAway, type Waiting } from './record'

export function WaitingRow({ waiting, onLater }: { waiting: Waiting; onLater?: () => void }): JSX.Element {
  const { id, ms, state, why } = waiting
  const cut = state === 'cut'
  return (
    <div className="recorder-row" role="group" aria-label={`Recording of ${spoken(ms)}`}>
      <span className="recorder-text">
        {cut ? `A recording of ${spoken(ms)} was not finished.` : 'Could not save the recording. It is kept on this device.'}
        {why !== undefined && ` ${why}`}
      </span>
      <span className="recorder-actions">
        <button type="button" className="btn btn-primary" onClick={() => void keep(id)}>
          {cut ? 'Keep it' : 'Try again'}
        </button>
        {!cut && (
          <button type="button" className="btn" onClick={() => void download(id)}>
            Download
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={() => void throwAway(id)}>
          Throw away…
        </button>
        {onLater && (
          <button type="button" className="btn btn-ghost recorder-close" aria-label="Not now" title="Not now" onClick={onLater}>
            <Icon name="close" size={14} />
          </button>
        )}
      </span>
    </div>
  )
}
