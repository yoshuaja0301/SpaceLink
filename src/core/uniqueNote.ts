/** SpaceLink — the names of unique notes: a moment, written the way the reader chose. */
import { formatMoment } from './dates'

/** Signs that a file name, or a link to it, cannot have. As `sanitizeFileName` leaves them out. */
const NOT_IN_NAMES = /[\\/:*?"<>|#^[\]]/

/** How many minutes on a free name is looked for. */
const TRIES = 1000

/** Why no note can be called what `format` gives, in words; null when one can. */
export function whyNoName(format: string, now: Date): string | null {
  const name = formatMoment(format, now)
  if (name.trim() === '') return 'Write a format, such as YYYYMMDDHHmm.'
  const sign = NOT_IN_NAMES.exec(name)
  if (sign) return `The name of a note cannot have "${sign[0]}" in it.`
  if (/^[. ]|[. ]$/.test(name)) return 'The name of a note cannot start or end with a dot or a space.'
  return name.length > 120 ? 'This name is too long.' : null
}

/** The name for `now`, or for the first minute after it whose name is free. Null when there is none. */
export function uniqueName(format: string, now: Date, taken: (name: string) => boolean): string | null {
  for (let minute = 0; minute < TRIES; minute += 1) {
    const name = formatMoment(format, new Date(now.getTime() + minute * 60_000))
    if (!taken(name)) return name
  }
  return null
}
