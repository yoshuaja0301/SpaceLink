/** SpaceLink — the settings of the task board: whether and how it reminds. */
import type { JSX } from 'react'
import { useId, useState } from 'react'

import { useAppStore } from '../../state/store'
import { notificationsAllowed } from '../useTaskReminders'
import { Row } from './parts'

/** Asked already and refused, or not to be asked at all: then a switch would do nothing. */
const possible = (): boolean =>
  typeof Notification === 'function' && window.isSecureContext && Notification.permission !== 'denied'

export function TaskSettings(): JSX.Element {
  const { taskReminders, taskNotifications } = useAppStore((state) => state.settings)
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
    </>
  )
}

export default TaskSettings
