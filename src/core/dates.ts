/**
 * Dates written the way the templates of other note apps write them: the
 * tokens of moment.js, with its English names. For templates, unique notes and
 * the function `format` of a base.
 *
 * The name of a daily note has its own, older rules (`formatDate` in the
 * store), where `DDDD` is a weekday. They stay apart: giving a format somebody
 * has saved another meaning would lose them their daily notes.
 */

export const MONTH_NAMES: readonly string[] = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
export const WEEKDAY_NAMES: readonly string[] = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

const DAY = 86_400_000

const pad = (value: number, width: number): string => String(value).padStart(width, '0')

function ordinal(value: number): string {
  const tens = value % 100
  if (tens >= 11 && tens <= 13) return `${value}th`
  return `${value}${['th', 'st', 'nd', 'rd'][value % 10] ?? 'th'}`
}

/** The date on the reader's calendar as a day number, so that no clock change can move it. */
const dayOf = (date: Date): number => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY

/**
 * The week a date is in, and the year that week belongs to. Which year that is
 * is told by one day of the week: the week is the first of the year when it
 * holds that year's 4 January (ISO, weeks from Monday) or its 1 January
 * (weeks from Sunday).
 */
function weekOf(date: Date, iso: boolean): { year: number; week: number } {
  const day = dayOf(date)
  const intoWeek = iso ? (date.getDay() + 6) % 7 : date.getDay()
  // Thursday of an ISO week, Saturday of the other: always in the year the week belongs to.
  const telling = day - intoWeek + (iso ? 3 : 6)
  const year = new Date(telling * DAY).getUTCFullYear()
  const first = Date.UTC(year, 0, 1) / DAY
  return { year, week: Math.floor((telling - first) / 7) + 1 }
}

function offset(date: Date, separator: string): string {
  const minutes = -date.getTimezoneOffset()
  const size = Math.abs(minutes)
  return `${minutes < 0 ? '-' : '+'}${pad(Math.floor(size / 60), 2)}${separator}${pad(size % 60, 2)}`
}

const TOKENS: Readonly<Record<string, (date: Date) => string>> = {
  YYYY: (d) => pad(d.getFullYear(), 4),
  YY: (d) => pad(d.getFullYear() % 100, 2),
  Q: (d) => String(Math.floor(d.getMonth() / 3) + 1),
  M: (d) => String(d.getMonth() + 1),
  MM: (d) => pad(d.getMonth() + 1, 2),
  MMM: (d) => MONTH_NAMES[d.getMonth()]!.slice(0, 3),
  MMMM: (d) => MONTH_NAMES[d.getMonth()]!,
  D: (d) => String(d.getDate()),
  DD: (d) => pad(d.getDate(), 2),
  Do: (d) => ordinal(d.getDate()),
  d: (d) => String(d.getDay()),
  ddd: (d) => WEEKDAY_NAMES[d.getDay()]!.slice(0, 3),
  dddd: (d) => WEEKDAY_NAMES[d.getDay()]!,
  E: (d) => String(d.getDay() || 7),
  w: (d) => String(weekOf(d, false).week),
  ww: (d) => pad(weekOf(d, false).week, 2),
  gggg: (d) => pad(weekOf(d, false).year, 4),
  W: (d) => String(weekOf(d, true).week),
  WW: (d) => pad(weekOf(d, true).week, 2),
  GGGG: (d) => pad(weekOf(d, true).year, 4),
  H: (d) => String(d.getHours()),
  HH: (d) => pad(d.getHours(), 2),
  h: (d) => String(d.getHours() % 12 || 12),
  hh: (d) => pad(d.getHours() % 12 || 12, 2),
  m: (d) => String(d.getMinutes()),
  mm: (d) => pad(d.getMinutes(), 2),
  s: (d) => String(d.getSeconds()),
  ss: (d) => pad(d.getSeconds(), 2),
  SSS: (d) => pad(d.getMilliseconds(), 3),
  A: (d) => (d.getHours() < 12 ? 'AM' : 'PM'),
  a: (d) => (d.getHours() < 12 ? 'am' : 'pm'),
  X: (d) => String(Math.floor(d.getTime() / 1000)),
  x: (d) => String(d.getTime()),
  Z: (d) => offset(d, ':'),
  ZZ: (d) => offset(d, ''),
}

/** `[literal]`, `Do`, or one letter as often as it is repeated. */
const PIECE = /\[([^[\]]*)\]|Do|([A-Za-z])\2*/g

/**
 * `date` in the reader's own time zone. What is not a token is copied, and so
 * is text in square brackets, without them.
 */
export function formatMoment(format: string, date: Date): string {
  if (Number.isNaN(date.getTime())) return 'Invalid date'
  return format.replace(PIECE, (piece: string, literal: string | undefined) => {
    if (literal !== undefined) return literal
    return Object.hasOwn(TOKENS, piece) ? TOKENS[piece]!(date) : piece
  })
}
