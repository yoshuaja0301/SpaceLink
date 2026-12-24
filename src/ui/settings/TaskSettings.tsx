/** SpaceLink — the settings of tasks and the review: whether and how it reminds, and the note of the week. */
import type { JSX } from 'react'
import { useId, useState } from 'react'

import { useAppStore } from '../../state/store'
import { READ_THERE } from '../readThere'
import { notificationsAllowed } from '../useTaskReminders'
import { Row } from './parts'

/** Asked already and refused, or not to be asked at all: then a switch would do nothing. */
const possible = (): boolean =>
  typeof Notification === 'function' && window.isSecureContext && Notification.permission !== 'denied'

export function TaskSettings(): JSX.Element {
  const { taskReminders, taskNotifications, weeklyReview } = useAppStore((state) => state.settings)
  const isShared = useAppStore((state) => state.adapter?.kind === 'remote')
  const updateSettings = useAppStore((state) => state.updateSettings)
  const [can, setCan] = useState(possible)
  const ids = useId()

  const setNotifications = async (on: boolean): Promise<void> => {
    // The browser asks the person, and only ever because they turned this on.
    if (on && Notification.permission !== 'granted') await Notification.requestPermission().catch(() => 'denied')
    updateSettings({ taskNotifications: on && notificationsAllowed() })
    setCan(possible())
  }

  return (
    <>
      <Row
        label="Remind me of due tasks"
        description="Tasks for you or for anyone, and checkboxes with a due date. Nothing is shown while SpaceLink is closed."
        htmlFor={`${ids}-remind`}
      >
        <input
          id={`${ids}-remind`}
          type="checkbox"
          className="switch"
          checked={taskReminders}
          onChange={(event) => updateSettings({ taskReminders: event.target.checked })}
        />
      </Row>
      <Row
        label="Also as system notifications"
        description={can ? 'Your browser asks whether SpaceLink may show them.' : 'This browser cannot show notifications here.'}
        htmlFor={`${ids}-notify`}
      >
        <input
          id={`${ids}-notify`}
          type="checkbox"
          className="switch"
          checked={taskNotifications && can && notificationsAllowed()}
          disabled={!can || !taskReminders}
          onChange={(event) => void setNotifications(event.target.checked)}
        />
      </Row>
      <Row
        label="Write a review note every week"
        description={
          'On Monday, about the week before: what was done, what needs you, and what is worth a look. ' +
          `It names those notes and quotes them, in a folder your AI apps may read.${isShared ? ` ${READ_THERE}` : ''}`
        }
        htmlFor={`${ids}-week`}
      >
        <input
          id={`${ids}-week`}
          type="checkbox"
          className="switch"
          checked={weeklyReview}
          onChange={(event) => updateSettings({ weeklyReview: event.target.checked })}
        />
      </Row>
    </>
  )
}

export default TaskSettings
