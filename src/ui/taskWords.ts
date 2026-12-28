/** SpaceLink — a task in words, and the few things that are done to one from the screen. */
import { named } from '../core/names'
import { isForPerson } from '../core/tasks'
import type { Due, Resolve, Task, TextEdit } from '../core/tasks'
import { useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { clockOf, dayOf, nameOf } from './changeWords'

/** Midday, so that no change of the clocks makes it another day. */
const timeOfDay = (date: string): number => new Date(`${date}T12:00:00`).getTime()

/** `today`, `30 Dec`. */
export const dayIn = (date: string, now: number): string => dayOf(timeOfDay(date), now)

/** `due 30 Dec`, `due today, 14:00`. */
export const dueWords = (due: Due, now: number): string =>
  `due ${dayIn(due.date, now)}${due.time === null ? '' : `, ${due.time}`}`

/** `18:05`, and with the day when that is another one. */
export function momentWords(time: number, now: number): string {
  const day = dayOf(time, now)
  return day === 'today' ? clockOf(time) : `${day} ${clockOf(time)}`
}

/**
 * Who is at a task, or did it. Nobody named: a person, as an AI app always gives
 * its name. `isAi`: it is known to be one, which is never the reader, whatever it is called.
 */
export function whoIs(name: string | null, me: string, isAi = false): string {
  if (name === null) return 'the user'
  if (isAi) return named(name, 'ai')
  return isForPerson(name, me) ? 'you' : named(name)
}

/** `YYYY-MM-DD` */
export function dateOf(time: number): string {
  const at = new Date(time)
  const two = (part: number): string => String(part).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}

/** Changes a task or a note with a checkbox. False when it was not, which has then been said. */
export async function changeIt(path: NotePath, title: string, edit: TextEdit): Promise<boolean> {
  const { changeNote, pushToast } = useAppStore.getState()
  const outcome = await changeNote(path, edit)
  if (outcome === 'missing') pushToast(`"${title}" is not there any more.`, 'error')
  return outcome === 'saved' || outcome === 'unchanged'
}

/** How a link in the note `from` names `path`: by its name alone where that finds it. */
export function linkTo(path: NotePath, from: NotePath, resolve: Resolve): string {
  const name = nameOf(path)
  return resolve(name, from) === path ? name : path.replace(/\.md$/i, '')
}

/** Tasks by what they are called in a list to choose from. Two of one name are told apart by where they are. */
export function labelsOf(tasks: readonly Task[]): Map<string, NotePath> {
  const times = new Map<string, number>()
  for (const { title } of tasks) times.set(title, (times.get(title) ?? 0) + 1)
  return new Map(
    tasks.map(({ title, path }) => [times.get(title) === 1 ? title : `${title} (${path.replace(/\.md$/i, '')})`, path]),
  )
}
