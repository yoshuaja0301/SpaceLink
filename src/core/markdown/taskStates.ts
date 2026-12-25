/**
 * SpaceLink — the states of a checkbox: `- [ ]`, `- [x]`, and seven more, each
 * with one sign between the brackets. The one rule for them in the app.
 *
 * Only these signs. With any sign, as in Obsidian, `- [1] see the source` and
 * nearly `- [a](x)` would be tasks. The memory program has the same rule in
 * Rust (`checkbox` in `tasks.rs`); `task-cases.json` is the test of both.
 *
 * The lists the guardian writes (`core/guardian/**`) have two states on purpose.
 */

export type TaskSign = ' ' | 'x' | 'X' | '/' | '-' | '>' | '<' | '!' | '?' | '*'

export interface TaskState {
  /** Between the brackets. `X` is read as `x`, and is not in the list. */
  sign: Exclude<TaskSign, 'X'>
  /** For a menu, and for who does not see the sign. */
  name: string
  /** There is still something to do. */
  isOpen: boolean
}

/** In the order a menu has them. */
export const TASK_STATES: readonly TaskState[] = [
  { sign: ' ', name: 'To do', isOpen: true },
  { sign: '/', name: 'Half done', isOpen: true },
  { sign: 'x', name: 'Done', isOpen: false },
  { sign: '-', name: 'Dropped', isOpen: false },
  { sign: '>', name: 'Moved', isOpen: true },
  { sign: '<', name: 'Planned', isOpen: true },
  { sign: '!', name: 'Important', isOpen: true },
  { sign: '?', name: 'Question', isOpen: true },
  { sign: '*', name: 'Starred', isOpen: true },
]

/** All signs as a class of a regular expression: `new RegExp(`^\\[${TASK_SIGN}\\]`)`. */
export const TASK_SIGN = '[ xX/\\-><!?*]'

/** The state a sign stands for; null when it is none of them. */
export const taskStateOf = (sign: string): TaskState | null =>
  TASK_STATES.find((state) => state.sign === (sign === 'X' ? 'x' : sign)) ?? null

/** What a click writes: an open one is done, and a closed one is to do again. Null when `sign` is no state. */
export function clickedSign(sign: string): 'x' | ' ' | null {
  const state = taskStateOf(sign)
  return state && (state.isOpen ? 'x' : ' ')
}

/** Up to the bracket, the sign, and the text. A letter right after the bracket makes it a link or a word. */
const TASK_LINE = new RegExp(`^([ \\t]*(?:[-+*]|\\d{1,9}[.)])[ \\t]+)\\[(${TASK_SIGN})\\](?=[ \\t]|$)(.*)$`)

export interface TaskLine {
  state: TaskState
  /** The sign as it is written, so `X` too. */
  sign: TaskSign
  /** Where its sign stands in the line. */
  at: number
  text: string
}

/** A line of a list with a checkbox. The line has no ending, and is not in a block of code. */
export function readTaskLine(line: string): TaskLine | null {
  const found = TASK_LINE.exec(line)
  const state = found && taskStateOf(found[2]!)
  if (!found || !state) return null
  return { state, sign: found[2] as TaskSign, at: found[1]!.length + 1, text: found[3]!.trim() }
}
