/// <reference types="node" />
import { afterEach, describe, expect, it } from 'vitest'

import type { BaseRow } from '../../../core/bases/types'
import { propertiesOf } from './testing'
import {
  addMonths, dayFrom, dayName, dayOf, dayText, entriesOn, monthName, monthWeeks, movedText, moveOnto, nearestTo, partsOf, placeWeek, readEntries, weekOf,
} from './calendarModel'

const HOME = process.env.TZ
const live = (zone: string): void => void (process.env.TZ = zone)
afterEach(() => {
  if (HOME === undefined) delete process.env.TZ
  else process.env.TZ = HOME
})

const row = (name: string, properties: Record<string, unknown>): BaseRow => propertiesOf(name, properties)
const day = (text: string): number => dayFrom(Number(text.slice(0, 4)), Number(text.slice(5, 7)) - 1, Number(text.slice(8, 10)))
const names = (days: readonly number[]): string[] => days.map(dayText)
const read = (rows: BaseRow[], end: string | null = null): ReturnType<typeof readEntries> => readEntries(rows, 'note.date', end)

describe('days', () => {
  it('goes through a leap day, and past the end of a month', () => {
    expect(dayText(day('2028-02-28') + 1)).toBe('2028-02-29')
    expect(dayText(day('2028-02-29') + 1)).toBe('2028-03-01')
    expect(dayText(day('2026-02-28') + 1)).toBe('2026-03-01')
    expect(dayText(addMonths(day('2028-01-31'), 1))).toBe('2028-02-29')
    expect(dayText(addMonths(day('2028-02-29'), 12))).toBe('2029-02-28')
    expect(dayText(addMonths(day('2028-02-29'), -12))).toBe('2027-02-28')
    expect(dayText(addMonths(day('2026-12-15'), 1))).toBe('2027-01-15')
    expect(dayText(addMonths(day('2026-01-15'), -1))).toBe('2025-12-15')
  })
  it('names a day and a month as they are said', () => {
    expect(dayName(day('2026-01-02'))).toBe('Friday 2 January 2026')
    expect(monthName(day('2028-02-29'))).toBe('February 2028')
  })
  it('does not take the year 50 for 1950', () => {
    expect(dayText(day('0050-03-04'))).toBe('0050-03-04')
    expect(partsOf(day('0050-03-04')).year).toBe(50)
  })
  it.each(['Europe/Berlin', 'America/New_York', 'America/Sao_Paulo', 'Pacific/Apia', 'UTC'])('has every day once, with clocks as in %s', (zone) => {
    live(zone)
    // Two years, so all changes of the clocks are among them. Seen from midnight and from just before the next one.
    for (let one = day('2025-12-30'); one < day('2028-03-02'); one += 1) {
      const { year, month, date } = partsOf(one)
      expect(dayOf(new Date(year, month, date))).toBe(one)
      expect(dayOf(new Date(year, month, date, 23, 59))).toBe(one)
    }
  })
})

describe('weeks', () => {
  it('starts on a Monday or on a Sunday', () => {
    const friday = day('2026-01-02')
    expect(names(weekOf(friday, 'monday'))).toEqual(['2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'])
    expect(names(weekOf(friday, 'sunday'))).toEqual(['2025-12-28', '2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03'])
    expect(weekOf(day('2026-01-04'), 'monday')[6]).toBe(day('2026-01-04'))
    expect(weekOf(day('2026-01-04'), 'sunday')[0]).toBe(day('2026-01-04'))
  })
  it('shows a month in four to six whole weeks', () => {
    // February 2027 starts on a Monday and has 28 days.
    expect(monthWeeks(day('2027-02-10'), 'monday')).toHaveLength(4)
    expect(monthWeeks(day('2027-02-10'), 'sunday')).toHaveLength(5)
    // August 2026 starts on a Saturday and has 31 days.
    expect(monthWeeks(day('2026-08-31'), 'monday')).toHaveLength(6)
    const weeks = monthWeeks(day('2026-01-20'), 'monday').flat()
    expect(names([weeks[0]!, weeks.at(-1)!])).toEqual(['2025-12-29', '2026-02-01'])
  })
})

describe('what stands on a day', () => {
  it('reads dates with and without a time, and tells the files without one', () => {
    const { entries, undated } = read([
      row('A', { date: '2026-01-02' }),
      row('B', { date: '2026-01-02T09:45' }),
      row('C', {}),
      row('D', { date: 'next week' }),
      row('E', { date: '2026-02-30' }),
    ])
    expect(entries.map(({ row: { path }, start, time }) => [path, dayText(start), time])).toEqual([
      ['A.md', '2026-01-02', null],
      ['B.md', '2026-01-02', '09:45'],
    ])
    expect(undated.map(({ row: { path }, said }) => [path, said])).toEqual([['C.md', ''], ['D.md', 'next week'], ['E.md', '2026-02-30']])
  })
  it('stands on all days from the start to the end, over a new year too', () => {
    const { entries } = read([row('Trip', { date: '2025-12-30', end: '2026-01-02' }), row('Slip', { date: '2026-01-02', end: '2025-01-01' })], 'note.end')
    expect(entriesOn(entries, day('2025-12-29'))).toHaveLength(0)
    expect(entriesOn(entries, day('2025-12-30'))).toHaveLength(1)
    expect(entriesOn(entries, day('2026-01-02')).map(({ row: { path } }) => path)).toEqual(['Trip.md', 'Slip.md'])
    expect(entriesOn(entries, day('2026-01-03'))).toHaveLength(0)
  })
  it('keeps a long entry on one line, and fills the lines under and above it', () => {
    const { entries } = read(
      [
        row('Late', { date: '2025-12-31T18:00' }),
        row('Early', { date: '2025-12-31T08:00' }),
        row('Trip', { date: '2025-12-20', end: '2026-01-01' }),
        row('After', { date: '2026-01-02' }),
      ],
      'note.end',
    )
    const week = placeWeek(entries, weekOf(day('2026-01-01'), 'monday'))
    const said = week.map((on) => on.map(({ entry, lane }) => `${entry.row.facts.basename} ${lane}`))
    expect(said).toEqual([['Trip 0'], ['Trip 0'], ['Trip 0', 'Early 1', 'Late 2'], ['Trip 0'], ['After 0'], [], []])
  })
})

describe('moving a date', () => {
  const to = day('2026-07-04')
  it.each([
    ['2026-01-02', '2026-07-04'],
    ['2026-01-02T09:45', '2026-07-04T09:45'],
    ['2026-01-02 09:45:30', '2026-07-04 09:45:30'],
    ['2026-01-02T09:45:30.250', '2026-07-04T09:45:30.250'],
    [undefined, '2026-07-04'],
    ['some day', '2026-07-04'],
    [null, '2026-07-04'],
  ])('keeps the time of day and the writing of %s', (written, wanted) => expect(movedText(written, to)).toBe(wanted))

  it('keeps the time on the clock of the reader for one with a zone, over a change of the clocks', () => {
    live('Europe/Berlin')
    // 19:05 in Berlin, in winter and then in summer.
    expect(movedText('2026-01-02T18:05:00Z', to)).toBe('2026-07-04T17:05:00Z')
    expect(movedText('2026-01-02T19:05+01:00', to)).toBe('2026-07-04T18:05+01:00')
    expect(movedText('2026-01-02 19:05 +0100', to)).toBe('2026-07-04 18:05 +0100')
    // Late in the evening in UTC is the next day already.
    expect(movedText('2026-01-02T23:30:00Z', to)).toBe('2026-07-03T22:30:00Z')
  })
  it('takes the end along, each with its own time', () => {
    const trip = row('Trip', { date: '2025-12-30T10:00', end: '2026-01-02T16:00' })
    expect(moveOnto(trip, day('2028-02-27'), 'note.date', 'note.end')).toEqual([
      ['note.date', '2028-02-27T10:00'],
      ['note.end', '2028-03-01T16:00'],
    ])
    expect(moveOnto(trip, to, 'note.date', null)).toEqual([['note.date', '2026-07-04T10:00']])
    // An end that cannot be read is left alone.
    expect(moveOnto(row('A', { date: '2026-01-02', end: 'open' }), to, 'note.date', 'note.end')).toEqual([['note.date', '2026-07-04']])
  })
})

describe('where there is something', () => {
  const { entries } = read(
    [
      row('Before', { date: '2026-10-30', until: '2026-11-02' }),
      row('Long', { date: '2026-12-30', until: '2027-01-02' }),
      row('Later', { date: '2027-02-09' }),
      row('Next', { date: '2027-02-04' }),
    ],
    'note.until',
  )
  const near = (from: string, to: string) => {
    const found = nearestTo(entries, day(from), day(to))
    return found && [found.later ? 'later' : 'before', dayText(found.day)]
  }

  it('is the first day after, and the last before when nothing comes', () => {
    expect(near('2027-01-03', '2027-01-31')).toEqual(['later', '2027-02-04'])
    expect(near('2027-03-01', '2027-03-31')).toEqual(['before', '2027-02-09'])
    expect(near('2026-11-03', '2026-11-30')).toEqual(['later', '2026-12-30'])
  })

  it('is nothing where something is, be it a day of what goes on, or where there are no days', () => {
    expect(near('2027-01-01', '2027-01-31')).toBeNull()
    expect(near('2026-11-01', '2026-11-30')).toBeNull()
    expect(nearestTo([], day('2027-01-01'), day('2027-01-31'))).toBeNull()
  })
})
