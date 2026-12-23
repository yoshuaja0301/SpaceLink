/** Expected values were made with moment.js, whose tokens these are. */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { formatMoment } from './dates'

const ALL =
  'YYYY YY Q M MM MMM MMMM D DD Do d ddd dddd E w ww W WW gggg GGGG H HH h hh m mm s ss SSS A a'

describe('formatMoment', () => {
  it.each([
    [
      new Date(2026, 11, 23, 15, 4, 5, 67),
      '2026 26 4 12 12 Dec December 23 23 23rd 3 Wed Wednesday 3 52 52 52 52 2026 2026 15 15 3 03 4 04 5 05 067 PM pm',
    ],
    [
      new Date(2027, 0, 1, 0, 0, 0, 0),
      '2027 27 1 1 01 Jan January 1 01 1st 5 Fri Friday 5 1 01 53 53 2027 2026 0 00 12 12 0 00 0 00 000 AM am',
    ],
    [
      new Date(2024, 11, 29, 12, 30, 9, 999),
      '2024 24 4 12 12 Dec December 29 29 29th 0 Sun Sunday 7 1 01 52 52 2025 2024 12 12 12 12 30 30 9 09 999 PM pm',
    ],
  ])('knows every token: %s', (date, expected) => {
    expect(formatMoment(ALL, date)).toBe(expected)
  })

  it.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [30, '30th'],
  ])('writes the day %i as %s', (day, expected) => {
    expect(formatMoment('Do', new Date(2026, 0, day))).toBe(expected)
  })

  it('copies literal text and whatever is no token', () => {
    const date = new Date(2026, 5, 7, 9, 8)
    expect(formatMoment('YYYYMMDDHHmm', date)).toBe('202606070908')
    expect(formatMoment('[Day] D [of] MMMM, YYYY', date)).toBe('Day 7 of June, 2026')
    expect(formatMoment('[]YYYY/MM – ü 5 $& _', date)).toBe('2026/06 – ü 5 $& _')
    expect(formatMoment('constructor', date)).toBe('con0tructor')
  })

  it('gives the week of every day the same number as its neighbours in that week', () => {
    for (let day = 0; day < 3000; day += 1) {
      const date = new Date(2019, 0, 1 + day)
      const next = new Date(2019, 0, 2 + day)
      const week = (at: Date): string => formatMoment('GGGG-WW', at)
      const local = (at: Date): string => formatMoment('gggg-ww', at)
      expect(week(date) === week(next)).toBe(date.getDay() !== 0)
      expect(local(date) === local(next)).toBe(date.getDay() !== 6)
      expect(week(date) <= week(next)).toBe(true)
      expect(local(date) <= local(next)).toBe(true)
    }
  })

  it('says when there is no date', () => {
    expect(formatMoment('YYYY', new Date(NaN))).toBe('Invalid date')
  })
})

describe('the time zone', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    [-420, '+07:00 +0700'],
    [210, '-03:30 -0330'],
    [0, '+00:00 +0000'],
  ])('at %i minutes', (minutes, expected) => {
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(minutes)
    expect(formatMoment('Z ZZ', new Date(2026, 0, 1))).toBe(expected)
  })

  it('leaves timestamps alone', () => {
    const at = new Date(1782200000123)
    expect(formatMoment('X x', at)).toBe('1782200000 1782200000123')
  })
})
