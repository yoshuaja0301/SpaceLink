/** SpaceLink — the settings for reading: when the card of a link comes. */
import type { JSX } from 'react'
import { useId } from 'react'

import { useAppStore } from '../../state/store'
import type { Settings } from '../../types'
import { Row } from './parts'

export function ReadingSettings(): JSX.Element {
  const hoverPreview = useAppStore((state) => state.settings.hoverPreview)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const id = useId()
  return (
    <Row
      label="Preview a link when the mouse rests on it"
      description="Shows the note it leads to in a card. In the editor always with Ctrl. The space bar in the file list shows it too."
      htmlFor={id}
    >
      <select
        id={id}
        className="select"
        value={hoverPreview}
        onChange={(event) => updateSettings({ hoverPreview: event.currentTarget.value as Settings['hoverPreview'] })}
      >
        <option value="always">Always</option>
        <option value="ctrl">With Ctrl or Cmd held</option>
        <option value="never">Never</option>
      </select>
    </Row>
  )
}

export default ReadingSettings
