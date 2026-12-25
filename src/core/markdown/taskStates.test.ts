import { describe, expect, it } from 'vitest'

import { extractTasks } from './parse'
import cases from './task-cases.json'
import notes from './task-notes.json'
import { TASK_SIGN, TASK_STATES, clickedSign, readTaskLine, taskStateOf } from './taskStates'

/** Read by the memory program too: `line` is one, `sign` null when it is no task, `click` what a click writes. */
interface Case {
  line: string
  sign: string | null
  open?: boolean
  text?: string
  click?: string
  why?: string
}

describe('the lines of task-cases.json', () => {
  it.each(cases as Case[])('$line', ({ line, sign, open, text, click }) => {
    const read = readTaskLine(line)
    if (sign === null) return expect(read).toBeNull()
    expect(read).toMatchObject({ sign, text, state: { isOpen: open } })
    expect(line[read!.at]).toBe(sign)
    expect(clickedSign(sign)).toBe(click)
  })

  it('agree with the tasks of a note', () => {
    for (const { line, sign, open, text } of cases as Case[]) {
      const [task] = extractTasks(line, 0)
      expect(task && [task.checked, task.text], line).toEqual(sign === null ? undefined : [!open, text])
    }
  })
})

/** `tasks` has the line, whether it is open, and the text. The memory program reads the same notes. */
describe('the notes of task-notes.json', () => {
  it.each(notes)('$about', ({ note, tasks }) => {
    expect(extractTasks(note, 0).map(({ line, checked, text }) => [line, !checked, text])).toEqual(tasks)
  })
})

describe('the states', () => {
  const signs = [...' xX/-><!?*']

  it('has one pattern for exactly the signs of the list', () => {
    const pattern = new RegExp(`^${TASK_SIGN}$`)
    for (let code = 0; code < 0x250; code += 1) {
      const sign = String.fromCharCode(code)
      expect(pattern.test(sign), sign).toBe(signs.includes(sign))
      expect(taskStateOf(sign) !== null, sign).toBe(signs.includes(sign))
    }
  })

  it('reads X as x, and names each state once', () => {
    expect(taskStateOf('X')).toBe(taskStateOf('x'))
    expect(new Set(TASK_STATES.map((state) => state.name)).size).toBe(TASK_STATES.length)
  })

  it('knows no click on another sign', () => {
    expect(clickedSign('1')).toBeNull()
    expect(clickedSign('')).toBeNull()
  })
})
