/**
 * The values a base works with: read from properties, compared, and written
 * as they are shown.
 */
import { displayName } from '../vault/paths'
import type { EvaluateContext, Value } from './types'

export const DAY = 86_400_000
/** A year is 365.2425 days, a month a twelfth of it; only for how long something is, never to move a date. */
export const YEAR = 365.2425 * DAY
export const MONTH = YEAR / 12

export const MAX_TEXT = 100_000
export const MAX_LIST = 10_000
/** Lists in lists, from a formula as well as from a note. */
const MAX_DEPTH = 64

export const TOO_LONG = 'This formula takes too long.'

/** Why a formula has no value. Thrown inside, and an `error` value by the time anybody else sees it. */
export class Fault {
  constructor(readonly message: string) {}
}

/** Count work against the cell it is done for. */
export function spend(context: EvaluateContext, work = 1): void {
  context.steps.left -= work
  if (context.steps.left < 0) throw new Fault(TOO_LONG)
}

export type DateValue = Extract<Value, { t: 'date' }>
export type DurationValue = Extract<Value, { t: 'duration' }>
type LinkValue = Extract<Value, { t: 'link' }>

export type Kind = 'null' | 'boolean' | 'number' | 'string' | Exclude<Value, null | boolean | number | string>['t']

export function kindOf(value: Value): Kind {
  if (value === null) return 'null'
  return typeof value === 'object' ? value.t : (typeof value as 'boolean' | 'number' | 'string')
}

export const isKind = <K extends Exclude<Value, null | boolean | number | string>['t']>(
  value: Value,
  kind: K,
): value is Extract<Value, { t: K }> => value !== null && typeof value === 'object' && value.t === kind

export const listOf = (items: Value[]): Value => ({ t: 'list', items })

/** Entries by any name, `constructor` and `__proto__` too, with nothing behind them. */
export const emptyEntries = <T>(): Record<string, T> => Object.create(null) as Record<string, T>

/** Whether a text is a number and nothing else, such as the `6.25` that `toFixed(2)` gives. */
export const isNumeric = (text: string): boolean => /^-?\d+(?:\.\d+)?$/.test(text)

/* ---- dates --------------------------------------------------------------- */

const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?: ?(Z|[+-]\d{2}:?\d{2}))?)?$/

/** A whole ISO date, with or without a time; in local time unless it says otherwise. */
export function readDate(text: string): DateValue | null {
  const found = ISO_DATE.exec(text)
  if (!found) return null
  const [year, month, day] = [Number(found[1]), Number(found[2]), Number(found[3])]
  const [hour, minute, second] = [Number(found[4] ?? 0), Number(found[5] ?? 0), Number(found[6] ?? 0)]
  if (hour > 23 || minute > 59 || second > 59) return null
  // The calendar, asked at noon in UTC, where no clock ever changes. The setter, as `new Date(26, …)` is 1926.
  const calendar = new Date(0)
  calendar.setUTCFullYear(year, month - 1, day)
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null
  const ms = Number((found[7] ?? '').slice(0, 3).padEnd(3, '0'))
  const zone = found[8]
  if (zone === undefined) {
    const at = new Date(2000, 0, 1)
    at.setFullYear(year, month - 1, day)
    at.setHours(hour, minute, second, ms)
    return { t: 'date', at, time: found[4] !== undefined }
  }
  calendar.setUTCHours(hour, minute, second, ms)
  const offset = zone === 'Z' ? 0 : (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) * (zone[0] === '-' ? -1 : 1)
  return { t: 'date', at: new Date(calendar.getTime() - offset * 60_000), time: true }
}

const UNITS: Readonly<Record<string, readonly [months: number, ms: number]>> = Object.assign(emptyEntries<never>(), {
  y: [12, 0], year: [12, 0], years: [12, 0],
  M: [1, 0], month: [1, 0], months: [1, 0],
  w: [0, 7 * DAY], week: [0, 7 * DAY], weeks: [0, 7 * DAY],
  d: [0, DAY], day: [0, DAY], days: [0, DAY],
  h: [0, 3_600_000], hour: [0, 3_600_000], hours: [0, 3_600_000],
  m: [0, 60_000], minute: [0, 60_000], minutes: [0, 60_000],
  s: [0, 1000], second: [0, 1000], seconds: [0, 1000],
  millisecond: [0, 1], milliseconds: [0, 1],
})

/** `1d`, `2 weeks`, `1M 2d`. A sign counts for all that follows, up to the next one. */
export function readDuration(text: string): DurationValue | null {
  const part = /\s*([+-]?)\s*(\d+(?:\.\d+)?|\.\d+)\s*([A-Za-z]+)\s*/y
  let sign = 1
  let months = 0
  let ms = 0
  let at = 0
  // Anything this long is not a duration, however it goes on.
  if (text.length > 200) return null
  while (at < text.length) {
    part.lastIndex = at
    const found = part.exec(text)
    const unit = found ? UNITS[found[3]!.length === 1 ? found[3]! : found[3]!.toLowerCase()] : undefined
    if (!found || !unit) return null
    if (found[1] !== '') sign = found[1] === '-' ? -1 : 1
    months += sign * Number(found[2]) * unit[0]
    ms += sign * Number(found[2]) * unit[1]
    at = part.lastIndex
  }
  return at === 0 ? null : { t: 'duration', ms, months }
}

export const lengthOf = (duration: DurationValue): number => duration.months * MONTH + duration.ms

/** The same day of another month, or its last day where there is no such day. */
function moveMonths(at: Date, months: number): Date {
  const moved = new Date(at)
  moved.setDate(1)
  moved.setMonth(moved.getMonth() + months)
  const last = new Date(moved)
  last.setMonth(last.getMonth() + 1, 0)
  moved.setDate(Math.min(at.getDate(), last.getDate()))
  return moved
}

export function moveDate(date: DateValue, duration: DurationValue, sign: 1 | -1): DateValue {
  const months = Math.trunc(duration.months)
  let ms = Math.round(sign * (duration.ms + (duration.months - months) * MONTH))
  let at = months === 0 ? new Date(date.at) : moveMonths(date.at, sign * months)
  if (!date.time) {
    // A whole day moves by whole days, also over a night of 23 hours.
    const days = Math.trunc(ms / DAY)
    if (days !== 0) at.setDate(at.getDate() + days)
    ms -= days * DAY
  }
  if (ms !== 0) at = new Date(at.getTime() + ms)
  const year = at.getFullYear()
  if (!(year >= 0 && year <= 9999)) throw new Fault('This date is out of range.')
  return { t: 'date', at, time: date.time || ms !== 0 }
}

/** The day of a date as a number, which no change of clocks can bend. */
const dayNumber = (at: Date): number => {
  const day = new Date(0)
  day.setUTCFullYear(at.getFullYear(), at.getMonth(), at.getDate())
  return day.getTime() / DAY
}

export const daysBetween = (a: Date, b: Date): number => dayNumber(a) - dayNumber(b)

export function dateMinusDate(a: DateValue, b: DateValue): DurationValue {
  const ms = a.time || b.time ? a.at.getTime() - b.at.getTime() : daysBetween(a.at, b.at) * DAY
  return { t: 'duration', ms, months: 0 }
}

/* ---- links ----------------------------------------------------------------- */

/** `[[Note]]` or `[[Note|shown]]`, and nothing around it. */
export function readLink(text: string): LinkValue | null {
  const found = /^\[\[([^[\]\n]+)\]\]$/.exec(text)
  if (!found) return null
  const [target, ...display] = found[1]!.split('|')
  if (target!.trim() === '') return null
  const shown = display.join('|').trim()
  return shown === '' ? { t: 'link', target: target!.trim() } : { t: 'link', target: target!.trim(), display: shown }
}

/** A link out of the vault. To the functions it is a text. */
export const isAddress = (target: string): boolean => /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:)/i.test(target)

/** The file a target leads to. Paths come first, as that is what `file.links` holds. */
export function leadsTo(target: string, context: EvaluateContext): string | null {
  if (target.trim() === '' || isAddress(target)) return null
  if (context.facts(target)) return target
  return context.resolve(target, context.file.path)
}

/* ---- from a note ------------------------------------------------------------- */

/** A property as YAML gives it. */
export function valueOf(property: unknown, depth = 0): Value {
  switch (typeof property) {
    case 'string':
      return fromText(property)
    case 'number':
      return Number.isFinite(property) ? property : null
    case 'boolean':
      return property
    case 'object':
      break
    default:
      return null
  }
  if (property === null || depth > MAX_DEPTH) return null
  if (property instanceof Date) return Number.isNaN(property.getTime()) ? null : { t: 'date', at: property, time: true }
  if (Array.isArray(property)) return listOf(property.map((item) => valueOf(item, depth + 1)))
  const entries = emptyEntries<Value>()
  for (const [key, item] of Object.entries(property)) entries[key] = valueOf(item, depth + 1)
  return { t: 'object', entries }
}

function fromText(text: string): Value {
  // Every property of every row comes by here: look closer only at what can be one of the two.
  const first = text.charCodeAt(0)
  if (first >= 48 && first <= 57 && text.length <= 40) return readDate(text) ?? text
  return first === 91 ? (readLink(text) ?? text) : text
}

/* ---- as shown ----------------------------------------------------------------- */

const two = (value: number): string => String(value).padStart(2, '0')

export function dateText({ at, time }: DateValue): string {
  const day = `${String(at.getFullYear()).padStart(4, '0')}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
  if (!time) return day
  return `${day} ${two(at.getHours())}:${two(at.getMinutes())}${at.getSeconds() === 0 ? '' : `:${two(at.getSeconds())}`}`
}

/** Written so that `duration()` reads it again; parts of a second only when there is nothing longer. */
function durationText(duration: DurationValue): string {
  const months = Math.trunc(duration.months)
  let ms = Math.round(duration.ms + (duration.months - months) * MONTH)
  if (months !== 0 || Math.abs(ms) >= 1000) ms = Math.trunc(ms / 1000) * 1000
  const parts: string[] = []
  let last = 1
  const add = (sign: number, amounts: readonly (readonly [number, string])[]): void => {
    for (const [amount, unit] of amounts) {
      if (amount === 0) continue
      const mark = sign === last ? '' : sign < 0 ? '-' : '+'
      last = sign
      parts.push(`${mark}${amount} ${unit}${amount === 1 ? '' : 's'}`)
    }
  }
  const [m, t] = [Math.abs(months), Math.abs(ms)]
  add(Math.sign(months), [
    [Math.floor(m / 12), 'year'],
    [m % 12, 'month'],
  ])
  add(Math.sign(ms), [
    [Math.floor(t / DAY), 'day'],
    [Math.floor((t % DAY) / 3_600_000), 'hour'],
    [Math.floor((t % 3_600_000) / 60_000), 'minute'],
    [(t % 60_000) / 1000, 'second'],
  ])
  return parts.length === 0 ? '0 days' : parts.join(' ')
}

/** Adds the text of a value to `out`, and stops soon after the most it may be. */
function write(value: Value, out: { text: string }, depth: number): void {
  if (out.text.length > MAX_TEXT) return
  if (value === null) return
  if (typeof value !== 'object') {
    out.text += String(value)
    return
  }
  switch (value.t) {
    case 'date':
      out.text += dateText(value)
      return
    case 'duration':
      out.text += durationText(value)
      return
    case 'list':
    case 'object': {
      if (depth >= MAX_DEPTH) {
        out.text += '…'
        return
      }
      const keys = value.t === 'object' ? Object.keys(value.entries) : null
      const count = keys ? keys.length : (value as { items: Value[] }).items.length
      for (let i = 0; i < count && out.text.length <= MAX_TEXT; i += 1) {
        if (i > 0) out.text += ', '
        if (keys) out.text += `${keys[i]!}: `
        write(keys ? value.t === 'object' && value.entries[keys[i]!]! : (value as { items: Value[] }).items[i]!, out, depth + 1)
      }
      return
    }
    case 'link':
      out.text += value.display ?? value.target
      return
    case 'file':
      out.text += displayName(value.path)
      return
    case 'regexp':
      out.text += `/${value.source}/${value.flags}`
      return
    case 'image':
      out.text += value.source
      return
    case 'icon':
      out.text += value.name
      return
    case 'html':
      out.text += value.html
      return
    case 'error':
      out.text += 'Error'
  }
}

/** As shown. Whether it was too long is for `shown` to say. */
function fullText(value: Value): string {
  if (typeof value === 'string') return value
  const out = { text: '' }
  write(value, out, 0)
  return out.text
}

/** A value as shown: in cells, groups, the search and what is exported. */
export function textOf(value: Value): string {
  const text = fullText(value)
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text
}

/** `textOf` inside a formula, where a text that is too long is not cut but refused. */
export function shown(value: Value, context: EvaluateContext): string {
  const text = fullText(value)
  spend(context, text.length / 100)
  return checked(text)
}

export function checked(text: string): string {
  if (text.length > MAX_TEXT) throw new Fault('The text is too long.')
  return text
}

/* ---- questions ------------------------------------------------------------------- */

const isBare = (value: Value): boolean =>
  (isKind(value, 'list') && value.items.length === 0) ||
  (isKind(value, 'object') && Object.keys(value.entries).length === 0)

/** Whether there is nothing in it. `0` and `false` are something. */
export const isEmpty = (value: Value): boolean => value === null || value === '' || isBare(value)

/** What `if`, `!` and a filter go by. */
export const isTruthy = (value: Value): boolean =>
  value !== false && value !== 0 && !isEmpty(value) && !isKind(value, 'error')

/** By content. Counted against the cell, so it may throw a `Fault`. */
export function equal(a: Value, b: Value, context: EvaluateContext, depth = 0): boolean {
  spend(context, 0.2)
  if (a === b) return true
  if (a === null || b === null) return false
  if (typeof a !== 'object' || typeof b !== 'object') {
    if (typeof a === 'object') return equalsBare(a, b as string | number | boolean, context)
    if (typeof b === 'object') return equalsBare(b, a, context)
    if (typeof a === 'string' && typeof b === 'string' && a.length === b.length) spend(context, a.length / 1000)
    return false
  }
  if (a.t === 'link' && b.t === 'link') return sameTarget(a.target, b.target, context)
  if (a.t === 'link' && b.t === 'file') return leadsTo(a.target, context) === b.path
  if (a.t === 'file' && b.t === 'link') return leadsTo(b.target, context) === a.path
  if (a.t !== b.t || depth > MAX_DEPTH) return false
  switch (a.t) {
    case 'date':
      return a.at.getTime() === (b as DateValue).at.getTime()
    case 'duration':
      return a.ms === (b as DurationValue).ms && a.months === (b as DurationValue).months
    case 'list': {
      const other = (b as typeof a).items
      return a.items.length === other.length && a.items.every((item, i) => equal(item, other[i]!, context, depth + 1))
    }
    case 'object': {
      const other = (b as typeof a).entries
      const keys = Object.keys(a.entries)
      return (
        keys.length === Object.keys(other).length &&
        keys.every((key) => Object.hasOwn(other, key) && equal(a.entries[key]!, other[key]!, context, depth + 1))
      )
    }
    case 'file':
      return a.path === (b as typeof a).path
    default:
      return fullText(a) === fullText(b)
  }
}

function sameTarget(a: string, b: string, context: EvaluateContext): boolean {
  if (a === b) return true
  const file = leadsTo(a, context)
  return file !== null && file === leadsTo(b, context)
}

function equalsBare(value: Exclude<Value, null | boolean | number | string>, bare: string | number | boolean, context: EvaluateContext): boolean {
  if (typeof bare !== 'string') return false
  if (value.t === 'date') return readDate(bare)?.at.getTime() === value.at.getTime()
  if (value.t !== 'link') return false
  const link = readLink(bare)
  return link ? sameTarget(value.target, link.target, context) : value.target === bare
}

/** `equal` for those outside a formula: what takes too long to compare is not the same. */
export function sameValue(a: Value, b: Value, context: EvaluateContext): boolean {
  try {
    return equal(a, b, context)
  } catch {
    return false
  }
}

/* ---- order ------------------------------------------------------------------------ */

const alphabet = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function rankOf(value: Value): number {
  if (isEmpty(value)) return 4
  switch (kindOf(value)) {
    case 'number':
      return 0
    case 'date':
      return 1
    case 'string':
    case 'link':
    case 'file':
      return 2
    default:
      return 3
  }
}

/** Numbers, dates, texts, the rest; and nothing always last, so whoever turns the order leaves that where it is. */
export function compareValues(a: Value, b: Value): number {
  const rank = rankOf(a)
  const other = rankOf(b)
  if (rank !== other) return rank - other
  if (rank === 4) return 0
  if (typeof a === 'number') return a - (b as number)
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  if (isKind(a, 'date')) return a.at.getTime() - (b as DateValue).at.getTime()
  if (isKind(a, 'duration') && isKind(b, 'duration')) return lengthOf(a) - lengthOf(b)
  return alphabet.compare(fullText(a), fullText(b))
}
