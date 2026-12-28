/**
 * The note about one week: what was done, what waits for the person, and what
 * is worth a look. It is written once and is the person's from then on.
 */
import type { NotePath } from '../../types'
import { formatMoment } from '../dates'
import { otherName } from '../names'
import type { Board, Card } from '../tasks'
import { quoteOf } from './blocks'
import { linkTo } from './reviewNote'
import type { Finding } from './types'

/** A week as ISO 8601 counts it, from Monday to Sunday. */
export interface Week {
  /** `2026-W52` */
  name: string
  /** The first and the last day of it: `2026-12-21`. */
  first: string
  last: string
}

const dateOf = (day: Date): string => formatMoment('YYYY-MM-DD', day)

/** The week `time` is in, or the one so many weeks from it. */
export function weekAt(time: number, further = 0): Week {
  const at = new Date(time)
  const intoWeek = (at.getDay() + 6) % 7
  // By the calendar, at noon: a day may have 23 or 25 hours.
  const day = (nth: number): Date => new Date(at.getFullYear(), at.getMonth(), at.getDate() - intoWeek + 7 * further + nth, 12)
  return { name: formatMoment('GGGG-[W]WW', day(0)), first: dateOf(day(0)), last: dateOf(day(6)) }
}

export const weekPath = (folder: string, week: Week): NotePath => `${folder === '' ? '' : `${folder}/`}Review/${week.name}.md`

/** The most lines in a section. */
const MOST = 20

/** Said by another note, so nothing in it is to be a link, a tag or a mark of this one. */
const plain = (text: string): string => quoteOf(text).replace(/[[\]<>`#$*\\]|%(?=%)|_(?=_)|=(?==)|~(?=~)/g, '\\$&')

function section(title: string, lines: readonly string[]): string[] {
  if (lines.length === 0) return []
  const kept = lines.length > MOST ? lines.slice(0, MOST - 1) : lines
  const more = lines.length - kept.length
  return [`## ${title}`, ...kept.map((line) => `- ${line}`), ...(more > 0 ? [`- … and ${more} more`] : []), '']
}

export interface WeekInput {
  week: Week
  board: Board
  findings: readonly Finding[]
  now: number
}

/** The text of the note, or null when there is nothing to say. */
export function weekNote({ week, board, findings, now }: WeekInput): string | null {
  const { needsYou, todo, doing, done } = board.columns
  const due = ({ task, overdue }: Card): string => (overdue && task.due ? `, due ${task.due.date}` : '')
  const ended = done.filter(({ task }) => task.status === 'done' && task.done !== null && task.done >= week.first && task.done <= week.last)
  const lines = [
    ...section('Done', ended.map(({ task }) => `${linkTo(task.path)} (${task.claimedBy === null ? '' : `${plain(otherName(task.claimedBy))}, `}${task.done})`)),
    ...section(
      'Needs you',
      needsYou.map((card) => `${linkTo(card.task.path)}${due(card)}${card.task.question ? `: "${plain(card.task.question.text)}"` : ''}`),
    ),
    // What needs the person is above already, with its date.
    ...section('Overdue', [...todo, ...doing].filter(({ overdue }) => overdue).map((card) => `${linkTo(card.task.path)}${due(card)}`)),
    ...section('Worth a look', findings.map(worthALook)),
  ]
  if (lines.length === 0) return null
  const [year, number] = week.name.split('-W')
  const properties = `type: review-week\nweek: ${week.name}\ncreated: ${dateOf(new Date(now))}`
  return `---\n${properties}\n---\n# Review of week ${Number(number)}, ${year}\n\n${lines.join('\n')}`
}

function worthALook({ places, text }: Finding): string {
  const links = [...new Set(places.map(({ path }) => path))].map(linkTo)
  const said = plain(text)
  if (links.length === 0) return said
  return `${links.length === 1 ? links[0]! : `${links.slice(0, -1).join(', ')} and ${links.at(-1)!}`}: ${said}`
}
