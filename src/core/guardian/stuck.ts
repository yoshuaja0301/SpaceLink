/** Tasks that will not move by themselves. One that is only late is on the board, and not here. */
import type { Note, NotePath, VaultIndex } from '../../types'
import { resolveLinkTarget } from '../graph/index'
import { named } from '../names'
import { boardOf, readTasks, type Task } from '../tasks'
import { dayAt, dayNumber, dayText, isoDay, type Day } from './dates'

export interface Stuck {
  task: Task
  /** One sentence for the panel. */
  text: string
  /** What the id is made of: the state, without how long it has lasted, or it would be a new one every day. */
  about: string
  /** The other notes the sentence names. */
  names: NotePath[]
}

const HOURS = 3_600_000
/** After the end of a claim, for another AI app to take the task by itself. */
const CLAIM_REST = 24 * HOURS
const WAITING_DAYS = 7

const LOG_LINE = /^- (\d{4}-\d\d-\d\d) \d\d:\d\d \(/gm

/** The day of the last line of its log, else of its last change. */
function lastMoved(note: Note): Day {
  const lines = [...note.content.matchAll(LOG_LINE)]
  return isoDay(lines.at(-1)?.[1] ?? '') ?? dayAt(note.mtime)
}

export function stuckTasks(notes: ReadonlyMap<NotePath, Note>, index: VaultIndex, now: number): Stuck[] {
  const tasks = readTasks(notes)
  if (tasks.length === 0) return []
  const resolve = (target: string, from: NotePath): NotePath | null => resolveLinkTarget(target, from, index)
  const board = boardOf(tasks, now, resolve)
  const today = dayAt(now)
  const found: Stuck[] = []
  const cycles = new Set<string>()

  /** Open parts, by the path of what they are part of: a card tells them only of a task that is open itself. */
  const parts = new Map<NotePath, Task[]>()
  for (const task of tasks) {
    if (task.partOf === null || task.status === 'done' || task.status === 'cancelled') continue
    const whole = resolve(task.partOf, task.path)
    if (whole !== null) parts.set(whole, [...(parts.get(whole) ?? []), task])
  }

  for (const card of board.byPath.values()) {
    const { task } = card
    const name = `"${task.title}"`
    const add = (about: string, text: string, names: NotePath[] = []): void =>
      void found.push({ task, text, about: `${about}\n${task.title}`, names })
    if (task.claimedUntil !== null && task.claimedUntil > 0 && now - task.claimedUntil > CLAIM_REST) {
      const ended = dayText(dayAt(task.claimedUntil), today)
      add(`claim ${task.claimedUntil}`, `${named(task.claimedBy ?? 'An AI app', 'ai')} took ${name}, and its time ended on ${ended} without a word.`)
    }
    if (task.status === 'waiting') {
      const since = lastMoved(notes.get(task.path)!)
      const days = dayNumber(today) - dayNumber(since)
      const on = task.question ? 'your answer' : 'you'
      if (days > WAITING_DAYS) add(`waiting ${dayNumber(since)}`, `${name} has been waiting for ${on} for ${days} days.`)
    }
    for (const need of card.blockedBy) {
      if (need.status === 'cancelled') add(`cancelled ${need.path}`, `${name} waits for "${need.title}", which was cancelled.`, [need.path])
    }
    // A need that leads to a note of another kind was meant so, and holds nothing up.
    for (const need of card.lostNeeds) {
      if (resolve(need, task.path) === null) add(`missing ${need}`, `${name} needs "${need}", and there is no such note.`)
    }
    if (card.cycle) {
      // Each task in it has the cycle on its card, from itself on: it is one finding.
      const all = [...new Set(card.cycle)].sort().join('\n')
      if (!cycles.has(all)) add('cycle', `${name} waits for itself: ${card.cycle.slice(0, 6).join(', ')}.`, card.blockedBy.map(({ path }) => path))
      cycles.add(all)
    }
    const open = task.status === 'done' ? (parts.get(task.path) ?? []) : []
    if (open.length > 0) {
      const names = open.slice(0, 3).map((part) => `"${part.title}"`).join(', ')
      const more = open.length > 3 ? ` and ${open.length - 3} more` : ''
      add('parts', `${name} is done, but a part of it is not: ${names}${more}.`, open.map(({ path }) => path))
    }
  }
  return found
}
