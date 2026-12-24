/** Dates as people write them in a note, in English and Indonesian. */

export interface Day {
  year: number
  /** From 1. */
  month: number
  day: number
}

export interface Written extends Day {
  /** Where it stands in the text. */
  start: number
  end: number
}

/** By the first three letters, which are the same for a name and its short form. */
const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, agu: 8, ags: 8, agt: 8,
  sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, des: 12,
}
const NAMES =
  'january|januari|jan|february|februari|feb|march|maret|mar|april|apr|may|mei|june|juni|jun|july|juli|jul|' +
  'august|agustus|aug|agu|ags|agt|september|sept|sep|october|oktober|oct|okt|november|nov|december|desember|dec|des'

/** Each date has a year in it, so that is looked for, and then what stands before it. */
const YEAR = /(?:19|20)\d\d/g
const ISO_REST = /^-(\d\d)-(\d\d)(?![\d-])/
const DAY_MONTH = new RegExp(String.raw`(?<![\d.,/-])(\d{1,2})(?:st|nd|rd|th)?\s(?:of\s)?(${NAMES})\.?,?\s$`, 'iu')
const MONTH_DAY = new RegExp(String.raw`(?<!\p{L})(${NAMES})\.?\s(\d{1,2})(?:st|nd|rd|th)?,?\s$`, 'iu')
/** `30th of September, ` is the longest there is; one more for what may not stand before it. */
const LONGEST = 24

/** A quick look, so that a note without a date costs nothing more. */
export const mayHoldDate = (text: string): boolean => /(?:19|20)\d\d/.test(text)

const isDay = ({ year, month, day }: Day): boolean => {
  const at = new Date(Date.UTC(year, month - 1, day))
  return year >= 1000 && at.getUTCMonth() === month - 1 && at.getUTCDate() === day
}

/** The most years that are looked at: no paragraph a person wrote holds as many. */
const MOST = 5_000

/** Every whole date in `text`. One without a year is none: which year is meant cannot be told. */
export function datesIn(text: string): Written[] {
  const found: Written[] = []
  let looked = 0
  for (const { 0: year, index: at } of text.matchAll(YEAR)) {
    if ((looked += 1) > MOST) break
    const end = at + 4
    if (isDigit(text[at - 1]) || isDigit(text[end])) continue
    const add = (month: number, day: number, start: number, until: number): void => {
      const date = { year: Number(year), month, day }
      if (isDay(date)) found.push({ ...date, start, end: until })
    }
    if (text[end] === '-') {
      const rest = ISO_REST.exec(text.slice(end, end + 7))
      if (rest && text[at - 1] !== '-') add(Number(rest[1]), Number(rest[2]), at, end + 6)
      continue
    }
    const head = text.slice(Math.max(0, at - LONGEST), at)
    const [first, second] = [DAY_MONTH.exec(head), MONTH_DAY.exec(head)]
    const place = at - head.length + (first ?? second ?? { index: 0 }).index
    if (first) add(monthOf(first[2]!), Number(first[1]), place, end)
    else if (second) add(monthOf(second[1]!), Number(second[2]), place, end)
  }
  return found
}

const isDigit = (sign: string | undefined): boolean => sign !== undefined && sign >= '0' && sign <= '9'
const monthOf = (name: string): number => MONTHS[name.slice(0, 3).toLowerCase()]!

/** `2026-12-23` at the start of a text or as all of it, or null. */
export function isoDay(text: string): Day | null {
  const found = /^(\d{4})-(\d\d)-(\d\d)(?!\d)/.exec(text)
  if (!found) return null
  const date = { year: Number(found[1]), month: Number(found[2]), day: Number(found[3]) }
  return isDay(date) ? date : null
}

/** A number for each day, so that days can be counted. Of the calendar: no clock change moves it. */
export const dayNumber = ({ year, month, day }: Day): number => Date.UTC(year, month - 1, day) / 86_400_000

/** The day it is at `time` on this device. */
export function dayAt(time: number): Day {
  const at = new Date(time)
  return { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() }
}

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2 Oct`, with the year when that is not this one. */
export function dayText(date: Day, today: Day): string {
  const year = date.year === today.year ? '' : ` ${date.year}`
  return `${date.day} ${SHORT[date.month - 1]}${year}`
}
