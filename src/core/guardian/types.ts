/**
 * What the guardian says about the notes. `ReviewPanel` shows it, `Review.md`
 * remembers what was settled.
 */
import type { NotePath } from '../../types'
import type { TextEdit } from '../tasks'

export type Rule =
  | 'conflict-copy'
  | 'same-key'
  | 'still-open'
  | 'past-date'
  | 'overdue-box'
  | 'broken-link'
  | 'duplicate'
  | 'stuck-task'

/** What an AI app concludes about two statements. */
export type Verdict = 'contradiction' | 'outdated'

export interface Place {
  path: NotePath
  /** The line in the note, from 1. */
  line: number
  /** The line as it is written, without its list mark; '' when there is none to show. */
  quote: string
}

export interface Fix {
  /** For the button: `Link to "Home"`. */
  label: string
  /** For `changeNote`, on the note of the first place. */
  edit: TextEdit
}

export interface Finding {
  /** `r-` or `p-` and 16 hex digits. */
  id: string
  rule: Rule | Verdict
  /** The AI app that filed it; null for a rule. */
  by: string | null
  /** One sentence that says what is wrong and why. */
  text: string
  /** 1 to 4, the first the one to change. None when an AI app named none. */
  places: Place[]
  /** Further notes that the text names. When one of them goes, nothing is said of it any more. */
  names?: readonly NotePath[]
  fix?: Fix
}
