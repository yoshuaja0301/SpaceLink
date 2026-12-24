/** SpaceLink — the guardian behind the app: it looks at the notes, and writes the note of the week. Draws nothing. */
import { useGuardian } from './useGuardian'
import { useWeeklyReview } from './useWeeklyReview'

export default function Guardian(): null {
  useGuardian()
  useWeeklyReview()
  return null
}
