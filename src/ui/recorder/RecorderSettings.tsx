/** SpaceLink — the settings for recording sound, and the recordings that are not in the vault yet. */
import type { JSX } from 'react'
import { useEffect, useId } from 'react'

import '../../styles/recorder.css'
import { useAppStore } from '../../state/store'
import { Row } from '../settings/parts'
import { mostBytesIn } from './kinds'
import { look, useRecorder } from './record'
import { WaitingRow } from './WaitingRow'

export function RecorderSettings(): JSX.Element {
  const recordButton = useAppStore((state) => state.settings.recordButton)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const most = useAppStore((state) => mostBytesIn(state.adapter))
  const waiting = useRecorder((state) => state.waiting)
  const id = useId()
  useEffect(() => void look(), [])

  return (
    <>
      <Row
        label="Show a button for recording"
        description={
          'At the left edge of the window. The command "Record sound" is there without it. ' +
          (most === null
            ? 'A recording takes up to 4 hours, and about half a MB a minute.'
            : `The server takes files up to ${most / (1024 * 1024)} MB, about an hour of sound. A longer recording goes on in a second file.`)
        }
        htmlFor={id}
      >
        <input
          id={id}
          type="checkbox"
          className="switch"
          checked={recordButton}
          onChange={(event) => updateSettings({ recordButton: event.target.checked })}
        />
      </Row>
      {waiting.length > 0 && (
        <div className="recorder-list">
          {waiting.map((one) => (
            <WaitingRow key={one.id} waiting={one} />
          ))}
        </div>
      )}
    </>
  )
}

export default RecorderSettings
