/**
 * SpaceLink — the reminders on the screen. Unlike a toast they stay until the
 * person has seen them: whoever is reminded may not be at the screen just then.
 */
import { useEffect } from 'react'
import type { JSX } from 'react'

import { useAppStore } from '../state/store'
import { Icon } from './Icon'
import { useTaskReminders } from './useTaskReminders'

const MOST = 3

export function TaskReminders(): JSX.Element | null {
  const { reminders, dismiss } = useTaskReminders()
  const onBoard = useAppStore((state) => state.activeTab()?.kind === 'tasks')
  // Who goes to the board sees them there, by whichever way they went.
  useEffect(() => {
    if (onBoard) reminders.forEach(({ id, label }) => label === 'Open tasks' && dismiss(id))
    // Only on the way in: what comes due while they look at it is said.
  }, [onBoard])
  if (reminders.length === 0) return null
  return (
    <div className="task-reminders" role="region" aria-label="Reminders">
      {reminders.slice(-MOST).map(({ id, text, label, open }) => (
        <div key={id} className="task-reminder" role="status">
          <Icon name="tasks" size={16} />
          <span>{text}</span>
          {!(onBoard && label === 'Open tasks') && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                dismiss(id)
                open()
              }}
            >
              {label}
            </button>
          )}
          <button type="button" className="btn btn-ghost" aria-label="Dismiss reminder" onClick={() => dismiss(id)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  )
}

export default TaskReminders
