/**
 * SpaceLink — the days of a calendar, and what stands on them. No screen here.
 *
 * A day is a number: the days since 1 January 1970 on the reader's calendar.
 * So a day has no hours, and the change of clocks cannot make one longer,
 * shorter or twice there. Only what is written into a note goes back to a text.
 */
import { MONTH_NAMES, WEEKDAY_NAMES } from '../../../core/dates'
import type { BaseRow, PropertyId, Value } from '../../../core/bases/types'
import { readDate } from '../../../core/bases/values'
import { noteKey, shownText, valueFor } from './shown'

export type Day = number
export type WeekStart = 'monday' | 'sunday'

const LENGTH = 86_400_000

/** `month` from 0, as `Date` has it. One past the end goes on in the next month. */
export function dayFrom(year: number, month: number, date: number): Day {
  // The setter, as `Date.UTC(26, …)` is 1926.
  return new Date(0).setUTCFullYear(year, month, date) / LENGTH
}
export const dayOf = (at: Date): Day => dayFrom(at.getFullYear(), at.getMonth(), at.getDate())

export function partsOf(day: Day): { year: number; month: number; date: number; weekday: number } {
  const at = new Date(day * LENGTH)
  return { year: at.getUTCFullYear(), month: at.getUTCMonth(), date: at.getUTCDate(), weekday: at.getUTCDay() }
}

const pad = (value: number, width: number): string => String(value).padStart(width, '0')

/** `2026-01-02`, as it is written in a property. */
export function dayText(day: Day): string {
  const { year, month, date } = partsOf(day)
  return `${pad(year, 4)}-${pad(month + 1, 2)}-${pad(date, 2)}`
}

/** `2 January 2026` */
export function shortDayName(day: Day): string {
  const { year, month, date } = partsOf(day)
  return `${date} ${MONTH_NAMES[month]} ${year}`
}
/** `Friday 2 January 2026` */
export const dayName = (day: Day): string => `${WEEKDAY_NAMES[partsOf(day).weekday]} ${shortDayName(day)}`
/** `January 2026` */
export const monthName = (day: Day): string => `${MONTH_NAMES[partsOf(day).month]} ${partsOf(day).year}`

/** The seven days of the week that `day` is in. */
export function weekOf(day: Day, start: WeekStart): Day[] {
  const { weekday } = partsOf(day)
  const first = day - (start === 'monday' ? (weekday + 6) % 7 : weekday)
  return Array.from({ length: 7 }, (_, nth) => first + nth)
}

/** The whole weeks that the month of `day` touches: four to six. */
export function monthWeeks(day: Day, start: WeekStart): Day[][] {
  const { year, month } = partsOf(day)
  const last = dayFrom(year, month + 1, 0)
  const weeks: Day[][] = []
  for (let week = weekOf(dayFrom(year, month, 1), start); week[0]! <= last; week = weekOf(week[0]! + 7, start)) weeks.push(week)
  return weeks
}

/** The same date in another month, or its last day: a month after 31 January is 28 February. */
export function addMonths(day: Day, months: number): Day {
  const { year, month, date } = partsOf(day)
  return Math.min(dayFrom(year, month + months, date), dayFrom(year, month + months + 1, 0))
}

/* ------------------------------------------------------------------ *
 * What stands on the days
 * ------------------------------------------------------------------ */

export interface Entry {
  row: BaseRow
  start: Day
  /** The last day it covers; the same as `start` for one without an end. */
  end: Day
  /** `09:45`, or null for the whole day. */
  time: string | null
}

/** A file without a date. `said` is what stands in the property instead, if anything does. */
export interface Undated {
  row: BaseRow
  said: string
}

const dateIn = (value: Value): { at: Date; time: boolean } | null =>
  value !== null && typeof value === 'object' && value.t === 'date' && !Number.isNaN(value.at.getTime()) ? value : null

const clock = (at: Date): string => `${pad(at.getHours(), 2)}:${pad(at.getMinutes(), 2)}`

export function readEntries(
  rows: readonly BaseRow[],
  date: PropertyId,
  end: PropertyId | null,
): { entries: Entry[]; undated: Undated[] } {
  const entries: Entry[] = []
  const undated: Undated[] = []
  for (const row of rows) {
    const value = valueFor(row, date)
    const found = dateIn(value)
    if (!found) {
      undated.push({ row, said: shownText(value) })
      continue
    }
    const start = dayOf(found.at)
    const until = end === null ? null : dateIn(valueFor(row, end))
    // An end before the start is a slip of the pen, and no reason to hide the file.
    entries.push({ row, start, end: until ? Math.max(start, dayOf(until.at)) : start, time: found.time ? clock(found.at) : null })
  }
  return { entries, undated }
}

/** On one day: what goes on from before comes first, then by the time. The order of the view decides the rest. */
export function entriesOn(entries: readonly Entry[], day: Day): Entry[] {
  return entries
    .filter((entry) => entry.start <= day && day <= entry.end)
    .sort((a, b) => a.start - b.start || (a.time ?? '').localeCompare(b.time ?? ''))
}

/**
 * Where to look when nothing stands on the days from `first` to `last`: the
 * first day after them with something, or the last one before when nothing comes.
 * Null when there is something on them, or nowhere.
 */
export function nearestTo(entries: readonly Entry[], first: Day, last: Day): { day: Day; later: boolean } | null {
  if (entries.some((entry) => entry.start <= last && entry.end >= first)) return null
  const after = entries.filter((entry) => entry.start > last).map((entry) => entry.start)
  if (after.length > 0) return { day: after.reduce((a, b) => Math.min(a, b)), later: true }
  const before = entries.map((entry) => entry.end)
  return before.length > 0 ? { day: before.reduce((a, b) => Math.max(a, b)), later: false } : null
}

export interface Placed {
  entry: Entry
  /** The line it stands on, the same on all days of the week. */
  lane: number
}

/** What stands on each day of a week, by line, so that an entry over many days is one bar. */
export function placeWeek(entries: readonly Entry[], week: readonly Day[]): Placed[][] {
  const first = week[0]!
  const last = week[week.length - 1]!
  const days: Placed[][] = week.map(() => [])
  /** The last day that is taken on each line. */
  const taken: Day[] = []
  const shown = entries
    .filter((entry) => entry.start <= last && entry.end >= first)
    .sort(
      (a, b) =>
        Math.max(a.start, first) - Math.max(b.start, first) ||
        b.end - b.start - (a.end - a.start) ||
        (a.time ?? '').localeCompare(b.time ?? ''),
    )
  for (const entry of shown) {
    const from = Math.max(entry.start, first)
    const to = Math.min(entry.end, last)
    let lane = taken.findIndex((until) => until < from)
    if (lane < 0) lane = taken.length
    taken[lane] = to
    for (let day = from; day <= to; day += 1) days[day - first]!.push({ entry, lane })
  }
  for (const day of days) day.sort((a, b) => a.lane - b.lane)
  return days
}

/* ------------------------------------------------------------------ *
 * Moving
 * ------------------------------------------------------------------ */

const WRITTEN = /^(\d{4}-\d\d-\d\d)(?:([T ])(\d\d:\d\d)((?::\d\d(?:\.\d+)?)?)(?:( ?)(Z|[+-]\d\d:?\d\d))?)?$/

/**
 * What is written for a date once it is on the day `to`: the time of day stays,
 * and so does the way it was written. One with a place in the world
 * (`…T18:05:00Z`) keeps that too, and is worked out so that the reader's clock
 * shows the same time on the new day.
 */
export function movedText(written: unknown, to: Day): string {
  const text = typeof written === 'string' ? written.trim() : ''
  const found = WRITTEN.exec(text)
  if (!found || found[2] === undefined) return dayText(to)
  const [, , between, time, rest, space, zone] = found as unknown as [string, string, string, string, string, string?, string?]
  if (zone === undefined) return `${dayText(to)}${between}${time}${rest}`
  const at = readDate(text)?.at ?? new Date(NaN)
  if (Number.isNaN(at.getTime())) return dayText(to)
  const { year, month, date } = partsOf(to)
  const moved = new Date(year, month, date, at.getHours(), at.getMinutes(), at.getSeconds(), at.getMilliseconds())
  const sign = zone.startsWith('-') ? -1 : 1
  const minutes = zone === 'Z' ? 0 : sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)))
  const there = new Date(moved.getTime() + minutes * 60_000).toISOString()
  return `${there.slice(0, 10)}${between}${there.slice(11, 16)}${rest}${space}${zone}`
}

/** The property as it stands in the note. */
const written = (row: BaseRow, property: PropertyId): unknown => {
  const key = noteKey(property)
  return key !== null && Object.hasOwn(row.facts.properties, key) ? row.facts.properties[key] : undefined
}

/** What is to be written for an entry to start on the day `to`, its end as many days after it as before. */
export function moveOnto(row: BaseRow, to: Day, date: PropertyId, end: PropertyId | null): [PropertyId, string][] {
  const changes: [PropertyId, string][] = [[date, movedText(written(row, date), to)]]
  const from = dateIn(valueFor(row, date))
  const until = end === null || end === date ? null : dateIn(valueFor(row, end))
  // By what the note says, and not by where the entry is shown: that may be the place of a move that is not saved yet.
  if (from && until) changes.push([end!, movedText(written(row, end!), dayOf(until.at) + to - dayOf(from.at))])
  return changes
}
