/**
 * The functions and fields of the language, each by its name and by the kind
 * of value it is asked of.
 *
 * A formula reaches these tables and nothing else. They have no prototype, so
 * a name such as `constructor` is as unknown as any other.
 */
import { formatMoment } from '../dates'
import { inFolder } from '../table/folderTable'
import { PatternError, patternOf, type Match } from './regexp'
import type { EvaluateContext, FileFacts, Value } from './types'
import {
  checked,
  compareValues,
  DAY,
  daysBetween,
  emptyEntries,
  equal,
  Fault,
  isAddress,
  isEmpty,
  isKind,
  isTruthy,
  kindOf,
  leadsTo,
  lengthOf,
  listOf,
  MAX_LIST,
  MAX_TEXT,
  MONTH,
  readDate,
  readDuration,
  readLink,
  shown,
  spend,
  valueOf,
  YEAR,
  type DateValue,
  type Kind,
} from './values'

/** Works out an argument that is needed only sometimes, or once for each item. */
export type Later = (item?: { value: Value; index: number; acc?: Value }) => Value

export interface FunctionEntry {
  /** The fewest values it takes. More than it knows are not looked at. */
  needs: number
  /** The arguments, this many from the first, come unevaluated. `if` takes all of them so. */
  lazy?: number
  run(args: Value[], context: EvaluateContext, later: Later[]): Value
}

export interface MethodEntry {
  needs: number
  lazy?: number
  /** What it gives when it is asked of nothing; nothing, unless said. */
  onNothing?: Value
  on: Partial<Record<Kind | 'any', (self: never, args: Value[], context: EvaluateContext, later: Later[]) => Value>>
}

/* ---- small helpers ----------------------------------------------------------- */

/** How a kind is called in a sentence. */
const KIND_NAMES: Record<Kind, string> = {
  null: 'nothing',
  boolean: 'yes or no',
  number: 'a number',
  string: 'a text',
  date: 'a date',
  duration: 'a duration',
  list: 'a list',
  object: 'an object',
  link: 'a link',
  file: 'a file',
  regexp: 'a pattern',
  image: 'a picture',
  icon: 'an icon',
  html: 'HTML',
  error: 'an error',
}
export const nameOf = (value: Value): string => KIND_NAMES[kindOf(value)]

/** A text inside a sentence: not all of a long one. */
const quoted = (text: string): string => `"${text.length > 40 ? `${text.slice(0, 40)}…` : text}"`

/** A number a formula gave, or nothing where there is none, as for 1 divided by 0. Never a zero below zero. */
export const finite = (value: number): Value => (Number.isFinite(value) ? value + 0 : null)

function numberArg(name: string, value: Value | undefined, otherwise: number): number {
  if (value === undefined || value === null) return otherwise
  if (typeof value !== 'number') throw new Fault(`"${name}" needs a number, not ${nameOf(value)}.`)
  return Math.trunc(value)
}

function between(name: string, value: number, from: number, to: number): number {
  if (value < from || value > to) {
    throw new Fault(`"${name}" needs a number from ${from} to ${to.toLocaleString('en-US')}.`)
  }
  return value
}

function limited(items: Value[], context: EvaluateContext): Value {
  if (items.length > MAX_LIST) throw new Fault('The list is too long.')
  spend(context, items.length / 10)
  return listOf(items)
}

/** Texts put together one by one, refused as soon as they are too long. */
class Text {
  private readonly parts: string[] = []
  private length = 0
  add(part: string): void {
    this.length += part.length
    if (this.length > MAX_TEXT) throw new Fault('The text is too long.')
    this.parts.push(part)
  }
  done(): string {
    return this.parts.join('')
  }
}

/* ---- patterns ------------------------------------------------------------------ */

type RegexpValue = Extract<Value, { t: 'regexp' }>
const MAX_SEARCHED = 10_000

function searching(pattern: RegexpValue, text: string, context: EvaluateContext) {
  if (text.length > MAX_SEARCHED) throw new Fault('This text is too long to look for a pattern in it.')
  try {
    const ready = patternOf(pattern.source, pattern.flags)
    return { ...ready, search: ready.on(text, (work) => spend(context, work)) }
  } catch (error) {
    throw error instanceof PatternError ? new Fault(error.message) : error
  }
}

/** Where to look on after a match; after an empty one, not at the same place again. */
const after = (match: Match): number => (match.end > match.start ? match.end : match.end + 1)

/** `$1`, `$<name>`, `$&` and `$$` in what comes instead of a match. */
function filledIn(template: string, text: string, match: Match, names: ReadonlyMap<string, number>): string {
  return template.replace(/\$(?:(\$)|(&)|(\d\d?)|<([^>]*)>)/g, (whole: string, dollar, all, number, name) => {
    if (dollar) return '$'
    if (all) return text.slice(match.start, match.end)
    if (name !== undefined) return names.size === 0 ? whole : (match.groups[names.get(name as string) ?? -1] ?? '')
    const digits = number as string
    if (Number(digits) >= 1 && Number(digits) <= match.groups.length) return match.groups[Number(digits) - 1] ?? ''
    // `$12` with fewer groups is the first one and a 2.
    if (digits.length === 2 && Number(digits[0]) >= 1 && Number(digits[0]) <= match.groups.length) {
      return (match.groups[Number(digits[0]) - 1] ?? '') + digits[1]!
    }
    return whole
  })
}

function replacePattern(text: string, pattern: RegexpValue, by: string, context: EvaluateContext): string {
  const { global, names, search } = searching(pattern, text, context)
  const out = new Text()
  let from = 0
  for (let match = search(0); match; match = after(match) <= text.length ? search(after(match)) : null) {
    spend(context, by.length / 100)
    out.add(text.slice(from, match.start))
    out.add(filledIn(by, text, match, names))
    from = match.end
    if (!global) break
  }
  out.add(text.slice(from))
  return out.done()
}

function splitPattern(text: string, pattern: RegexpValue, context: EvaluateContext): Value[] {
  const { search } = searching(pattern, text, context)
  if (text === '') return search(0) ? [] : ['']
  const items: Value[] = []
  let from = 0
  let at = 0
  while (at < text.length) {
    const match = search(at)
    if (!match || match.start >= text.length) break
    if (match.end === from) {
      at = match.start + 1
      continue
    }
    items.push(text.slice(from, match.start), ...match.groups.map((group) => group ?? null))
    if (items.length > MAX_LIST) break
    from = match.end
    at = after(match)
  }
  items.push(text.slice(from))
  return items
}

function replaceText(text: string, what: string, by: string): string {
  const pieces = text.split(what)
  if (text.length + (pieces.length - 1) * (by.length - what.length) > MAX_TEXT) throw new Fault('The text is too long.')
  return pieces.join(by)
}

/* ---- dates ------------------------------------------------------------------------ */

const plural = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? '' : 's'}`

function relative(date: DateValue, now: Date): string {
  const said = (count: number, unit: string, past: boolean): string =>
    past ? `${plural(count, unit)} ago` : `in ${plural(count, unit)}`
  const byDays = (days: number, past: boolean): string => {
    if (days < 30) return said(days, 'day', past)
    if (days < 365) return said(Math.max(1, Math.round((days * DAY) / MONTH)), 'month', past)
    return said(Math.max(1, Math.round((days * DAY) / YEAR)), 'year', past)
  }
  if (!date.time) {
    const days = daysBetween(date.at, now)
    if (days === 0) return 'today'
    if (Math.abs(days) === 1) return days < 0 ? 'yesterday' : 'tomorrow'
    return byDays(Math.abs(days), days < 0)
  }
  const ms = date.at.getTime() - now.getTime()
  const minutes = Math.floor(Math.abs(ms) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return said(minutes, 'minute', ms < 0)
  if (minutes < 24 * 60) return said(Math.floor(minutes / 60), 'hour', ms < 0)
  return byDays(Math.floor(minutes / (24 * 60)), ms < 0)
}

function startOfDay(at: Date): DateValue {
  const day = new Date(at)
  day.setHours(0, 0, 0, 0)
  return { t: 'date', at: day, time: false }
}

/* ---- files -------------------------------------------------------------------------- */

const withoutHash = (tag: string): string => (tag.startsWith('#') ? tag.slice(1) : tag).toLowerCase()

/** The file a value names: a file, a link, or a path or name in a text. */
function fileOf(value: Value, context: EvaluateContext): Value {
  if (isKind(value, 'file')) return value
  const target = isKind(value, 'link') ? value.target : typeof value === 'string' ? (readLink(value)?.target ?? value) : null
  if (target === null) {
    if (value === null) return null
    throw new Fault(`A file cannot be made from ${nameOf(value)}.`)
  }
  const path = leadsTo(target, context)
  return path === null ? null : { t: 'file', path }
}

/** Whether `facts` link to what `other` names. An unwritten note is known by its name only. */
function linksTo(facts: FileFacts, other: Value, context: EvaluateContext): boolean {
  if (other === null) return false
  // A file shown inside another is linked to as well: it is among that one's backlinks.
  const links = facts.embeds.length === 0 ? facts.links : [...facts.links, ...facts.embeds]
  spend(context, links.length / 10)
  const file = fileOf(other, context)
  if (isKind(file, 'file')) {
    if (links.includes(file.path)) return true
    return links.some((link) => leadsTo(link, context) === file.path)
  }
  const target = isKind(other, 'link') ? other.target : typeof other === 'string' ? (readLink(other)?.target ?? other) : ''
  return target !== '' && links.includes(target)
}

const links = (targets: readonly string[], context: EvaluateContext): Value =>
  limited(targets.slice(0, MAX_LIST).map((target): Value => ({ t: 'link', target })), context)

const dateAt = (ms: number): Value => ({ t: 'date', at: new Date(ms), time: true })

type FileFieldReader = (facts: FileFacts, context: EvaluateContext) => Value

export const FILE_FIELDS: Readonly<Record<string, FileFieldReader>> = Object.assign(emptyEntries<FileFieldReader>(), {
  file: (facts) => ({ t: 'file', path: facts.path }),
  name: (facts) => facts.name,
  basename: (facts) => facts.basename,
  path: (facts) => facts.path,
  folder: (facts) => facts.folder,
  ext: (facts) => facts.ext,
  size: (facts) => facts.size,
  mtime: (facts) => dateAt(facts.mtime),
  ctime: (facts) => (facts.ctime === null ? null : dateAt(facts.ctime)),
  tags: (facts, context) => limited(facts.tags.slice(0, MAX_LIST), context),
  links: (facts, context) => links(facts.links, context),
  embeds: (facts, context) => links(facts.embeds, context),
  backlinks: (facts, context) =>
    limited(context.backlinks(facts.path).slice(0, MAX_LIST).map((path): Value => ({ t: 'file', path })), context),
  properties: (facts, context) => {
    spend(context, Object.keys(facts.properties).length)
    return valueOf(facts.properties)
  },
} satisfies Record<string, FileFieldReader>)

/* ---- fields: `x.length`, `due.year` ----------------------------------------------------- */

const DATE_FIELDS: Readonly<Record<string, (at: Date) => number>> = Object.assign(emptyEntries<never>(), {
  year: (at: Date) => at.getFullYear(),
  month: (at: Date) => at.getMonth() + 1,
  day: (at: Date) => at.getDate(),
  hour: (at: Date) => at.getHours(),
  minute: (at: Date) => at.getMinutes(),
  second: (at: Date) => at.getSeconds(),
  millisecond: (at: Date) => at.getMilliseconds(),
})

const DURATION_FIELDS: Readonly<Record<string, number>> = Object.assign(emptyEntries<never>(), {
  years: YEAR,
  months: MONTH,
  weeks: 7 * DAY,
  days: DAY,
  hours: 3_600_000,
  minutes: 60_000,
  seconds: 1000,
  milliseconds: 1,
})

export function fieldOf(value: Value, name: string, context: EvaluateContext): Value {
  if (typeof value === 'string') return name === 'length' ? value.length : null
  if (value === null || typeof value !== 'object') return null
  switch (value.t) {
    case 'list':
      return name === 'length' ? value.items.length : null
    case 'object':
      return Object.hasOwn(value.entries, name) ? value.entries[name]! : null
    case 'link':
      return name === 'length' && isAddress(value.target) ? value.target.length : null
    case 'date':
      if (DATE_FIELDS[name]) return DATE_FIELDS[name](value.at)
      break
    case 'duration': {
      const unit = DURATION_FIELDS[name]
      if (unit === undefined) break
      // A year is twelve months, whatever 365.2425 days divided by it come to.
      return unit === MONTH || unit === YEAR
        ? value.months / (unit === YEAR ? 12 : 1) + value.ms / unit
        : lengthOf(value) / unit
    }
    case 'file': {
      const read = FILE_FIELDS[name]
      if (!read) break
      const facts = context.facts(value.path)
      return facts ? read(facts, context) : null
    }
    default:
      return null
  }
  throw new Fault(`${nameOf(value).replace(/^a/, 'A')} has no "${name}".`)
}

/* ---- functions without a value in front ---------------------------------------------------- */

/** The numbers, or the dates, among `values`; what is nothing is passed over. */
function extreme(name: string, values: readonly Value[], sign: 1 | -1): Value {
  let best: Value = null
  for (const value of values) {
    if (value === null) continue
    if (typeof value !== 'number' && !isKind(value, 'date')) throw new Fault(`"${name}" needs numbers, not ${nameOf(value)}.`)
    if (best === null) best = value
    else if (kindOf(best) !== kindOf(value)) throw new Fault(`"${name}" cannot compare a number and a date.`)
    else if (compareValues(value, best) * sign > 0) best = value
  }
  return best
}

export const FUNCTIONS: Readonly<Record<string, FunctionEntry>> = Object.assign(emptyEntries<FunctionEntry>(), {
  date: {
    needs: 1,
    run: ([value]) => {
      if (value === null || isKind(value!, 'date')) return value!
      if (typeof value === 'number') return Math.abs(value) < 8.64e15 ? dateAt(value) : null
      if (typeof value !== 'string') throw new Fault(`A date cannot be made from ${nameOf(value!)}.`)
      const date = readDate(value.trim())
      if (!date) throw new Fault(`${quoted(value)} is not a date.`)
      return date
    },
  },
  duration: {
    needs: 1,
    run: ([value]) => {
      if (value === null || isKind(value!, 'duration')) return value!
      if (typeof value !== 'string') throw new Fault(`A duration cannot be made from ${nameOf(value!)}.`)
      const duration = readDuration(value)
      if (!duration) throw new Fault(`${quoted(value)} is not a duration.`)
      return duration
    },
  },
  escapeHTML: {
    needs: 1,
    run: ([value], context) =>
      value === null
        ? null
        : checked(
            shown(value!, context)
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;')
              .replace(/'/g, '&#39;'),
          ),
  },
  file: { needs: 1, run: ([value], context) => fileOf(value!, context) },
  html: {
    needs: 1,
    run: ([value], context) => (value === null ? null : { t: 'html', html: shown(value!, context) }),
  },
  icon: {
    needs: 1,
    run: ([value], context) => (value === null ? null : { t: 'icon', name: shown(value!, context) }),
  },
  if: {
    needs: 2,
    lazy: Infinity,
    run: (_, __, [condition, yes, no]) => (isTruthy(condition!()) ? yes!() : no ? no() : null),
  },
  image: {
    needs: 1,
    run: ([value], context) => {
      if (value === null || isKind(value!, 'image')) return value!
      if (isKind(value!, 'file')) return { t: 'image', source: value.path }
      if (isKind(value!, 'link')) return { t: 'image', source: value.target }
      const source = shown(value!, context)
      return { t: 'image', source: readLink(source)?.target ?? source }
    },
  },
  link: {
    needs: 1,
    run: ([value, display], context) => {
      if (value === null) return null
      const link: Value = isKind(value!, 'link')
        ? value
        : isKind(value!, 'file')
          ? { t: 'link', target: value.path }
          : (readLink(shown(value!, context)) ?? { t: 'link', target: shown(value!, context) })
      if (!isKind(link, 'link') || link.target.trim() === '') return null
      const text = display === undefined || isKind(display, 'icon') ? '' : shown(display, context)
      return text === '' ? link : { t: 'link', target: link.target, display: text }
    },
  },
  list: { needs: 1, run: ([value]) => (isKind(value!, 'list') ? value : listOf([value!])) },
  max: { needs: 1, run: (values) => extreme('max', values, 1) },
  min: { needs: 1, run: (values) => extreme('min', values, -1) },
  now: { needs: 0, run: (_, context) => ({ t: 'date', at: context.now, time: true }) },
  number: {
    needs: 1,
    run: ([value]) => {
      if (value === null || typeof value === 'number') return value!
      if (typeof value === 'boolean') return value ? 1 : 0
      if (isKind(value!, 'date')) return value.at.getTime()
      if (isKind(value!, 'duration')) return lengthOf(value)
      if (typeof value !== 'string') throw new Fault(`A number cannot be made from ${nameOf(value!)}.`)
      const text = value.trim()
      const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) ? Number(text) : NaN
      if (!Number.isFinite(number)) throw new Fault(`${quoted(value)} is not a number.`)
      return number
    },
  },
  random: { needs: 0, run: () => Math.random() },
  today: { needs: 0, run: (_, context) => startOfDay(context.now) },
} satisfies Record<string, FunctionEntry>)

/* ---- functions of a value ------------------------------------------------------------------- */

type ListValue = Extract<Value, { t: 'list' }>
type FileValue = Extract<Value, { t: 'file' }>
type LinkValue = Extract<Value, { t: 'link' }>
type ObjectValue = Extract<Value, { t: 'object' }>

/** `contains`, `containsAll` and `containsAny`, of a text and of a list. */
function contains(all: boolean): MethodEntry {
  const told = (args: Value[], has: (value: Value) => boolean): boolean => (all ? args.every(has) : args.some(has))
  return {
    needs: 1,
    onNothing: false,
    on: {
      string: (self: string, args, context) =>
        told(args, (value) => {
          spend(context, self.length / 100)
          return value !== null && self.includes(shown(value, context))
        }),
      list: (self: ListValue, args, context) =>
        told(args, (value) => self.items.some((item) => equal(item, value, context))),
    },
  }
}

function atAnEnd(name: 'startsWith' | 'endsWith'): MethodEntry {
  return {
    needs: 1,
    onNothing: false,
    on: { string: (self: string, [value], context) => value !== null && self[name](shown(value!, context)) },
  }
}

const changedText = (change: (text: string) => string): MethodEntry => ({
  needs: 0,
  on: {
    string: (self: string, _, context) => {
      spend(context, self.length / 100)
      return checked(change(self))
    },
  },
})

const ofNumber = (needs: number, run: (self: number, args: Value[]) => Value): MethodEntry => ({
  needs,
  on: { number: run },
})

const ofList = (run: (self: ListValue, args: Value[], context: EvaluateContext) => Value): MethodEntry => ({
  needs: 0,
  on: {
    list: (self: ListValue, args, context) => {
      spend(context, self.items.length / 10)
      return run(self, args, context)
    },
  },
})

const numbersIn = (list: ListValue): number[] => list.items.filter((item) => typeof item === 'number')
const sumOf = (numbers: readonly number[]): number => numbers.reduce((sum, item) => sum + item, 0)

/** The numbers or dates of a list, whichever its first one is; the rest is passed over. */
function extremeOf(name: string, list: ListValue, sign: 1 | -1): Value {
  const first = list.items.find((item) => typeof item === 'number' || isKind(item, 'date'))
  if (first === undefined) return null
  return extreme(name, list.items.filter((item) => kindOf(item) === kindOf(first)), sign)
}

/** Sorting compares each item about log2(n) times, and long texts take their time. */
function sorted(list: ListValue, context: EvaluateContext): Value {
  const { items } = list
  const size = items.reduce<number>((sum, item) => {
    if (typeof item === 'string') return sum + item.length
    return item !== null && typeof item === 'object' ? sum + shown(item, context).length : sum
  }, 0)
  spend(context, Math.log2(items.length + 1) * (items.length / 20 + size / 100))
  return listOf([...items].sort(compareValues))
}

function unique(list: ListValue, context: EvaluateContext): Value {
  const bare = new Set<Value>()
  const kept: Value[] = []
  const others: Value[] = []
  for (const item of list.items) {
    if (item === null || typeof item !== 'object') {
      // A text may be the same as a date or a link that is there already.
      if (bare.has(item) || (typeof item === 'string' && others.some((other) => equal(other, item, context)))) continue
      bare.add(item)
    } else {
      if (kept.some((other) => equal(other, item, context))) continue
      others.push(item)
    }
    kept.push(item)
  }
  return listOf(kept)
}

export const METHODS: Readonly<Record<string, MethodEntry>> = Object.assign(emptyEntries<MethodEntry>(), {
  /* anything */
  isTruthy: { needs: 0, onNothing: false, on: { any: (self: Value) => isTruthy(self) } },
  isEmpty: { needs: 0, onNothing: true, on: { any: (self: Value) => isEmpty(self) } },
  toString: { needs: 0, onNothing: '', on: { any: (self: Value, _: Value[], context: EvaluateContext) => shown(self, context) } },
  isType: {
    needs: 1,
    on: {
      any: (self: Value, [type]) =>
        type === kindOf(self) || (type === 'url' && isKind(self, 'link') && isAddress(self.target)),
    },
  },

  /* text and lists */
  contains: contains(true),
  containsAll: contains(true),
  containsAny: contains(false),
  startsWith: atAnEnd('startsWith'),
  endsWith: atAnEnd('endsWith'),
  lower: changedText((text) => text.toLowerCase()),
  trim: changedText((text) => text.trim()),
  title: changedText((text) => text.replace(/(^|\s)(\p{L})/gu, (_, space: string, letter: string) => space + letter.toUpperCase())),
  reverse: {
    needs: 0,
    on: {
      string: (self: string, _, context) => {
        spend(context, self.length / 100)
        return Array.from(self).reverse().join('')
      },
      list: (self: ListValue, _, context) => limited([...self.items].reverse(), context),
    },
  },
  slice: {
    needs: 1,
    on: {
      string: (self: string, [from, to]) => self.slice(numberArg('slice', from, 0), numberArg('slice', to, self.length)),
      list: (self: ListValue, [from, to], context) =>
        limited(self.items.slice(numberArg('slice', from, 0), numberArg('slice', to, self.items.length)), context),
    },
  },
  replace: {
    needs: 2,
    on: {
      string: (self: string, [what, by], context) => {
        if (what === null) return self
        spend(context, self.length / 100)
        const instead = shown(by!, context)
        if (isKind(what!, 'regexp')) return replacePattern(self, what, instead, context)
        const text = shown(what!, context)
        // Nothing to look for would be found between any two letters.
        return text === '' ? self : replaceText(self, text, instead)
      },
    },
  },
  repeat: {
    needs: 1,
    on: {
      string: (self: string, [count], context) => {
        const times = between('repeat', numberArg('repeat', count, 0), 0, MAX_LIST)
        if (self.length * times > MAX_TEXT) throw new Fault('The text is too long.')
        spend(context, (self.length * times) / 100)
        return self.repeat(times)
      },
    },
  },
  split: {
    needs: 1,
    on: {
      string: (self: string, [separator, count], context) => {
        const most = numberArg('split', count, MAX_LIST + 1)
        spend(context, self.length / 100)
        if (separator === null) return listOf([self])
        const items: Value[] = isKind(separator!, 'regexp')
          ? splitPattern(self, separator, context)
          : shown(separator!, context) === ''
            ? Array.from(self.slice(0, 2 * (MAX_LIST + 1)))
            : self.split(shown(separator!, context), MAX_LIST + 1)
        return limited(most < 0 ? items : items.slice(0, most), context)
      },
    },
  },

  /* numbers */
  abs: ofNumber(0, (self) => Math.abs(self)),
  ceil: ofNumber(0, (self) => finite(Math.ceil(self))),
  floor: ofNumber(0, (self) => finite(Math.floor(self))),
  round: ofNumber(0, (self, [digits]) => {
    const factor = 10 ** between('round', numberArg('round', digits, 0), -20, 20)
    const rounded = Math.round(self * factor) / factor
    // A number too large for that has no digits behind the point to lose.
    return finite(rounded) ?? self
  }),
  toFixed: ofNumber(0, (self, [digits]) => self.toFixed(between('toFixed', numberArg('toFixed', digits, 0), 0, 100))),

  /* dates */
  date: { needs: 0, on: { date: (self: DateValue) => startOfDay(self.at) } },
  format: {
    needs: 1,
    on: {
      date: (self: DateValue, [format], context) =>
        format === null ? null : checked(formatMoment(shown(format!, context), self.at)),
    },
  },
  time: { needs: 0, on: { date: (self: DateValue) => formatMoment('HH:mm:ss', self.at) } },
  relative: { needs: 0, on: { date: (self: DateValue, _, context) => relative(self, context.now) } },

  /* lists */
  filter: {
    needs: 1,
    lazy: 1,
    on: {
      list: (self: ListValue, _, context, [keep]) =>
        limited(self.items.filter((value, index) => isTruthy(keep!({ value, index }))), context),
    },
  },
  map: {
    needs: 1,
    lazy: 1,
    on: {
      list: (self: ListValue, _, context, [change]) =>
        limited(self.items.map((value, index) => change!({ value, index })), context),
    },
  },
  reduce: {
    needs: 1,
    lazy: 1,
    on: {
      list: (self: ListValue, [start], _, [step]) =>
        self.items.reduce<Value>((acc, value, index) => step!({ value, index, acc }), start ?? null),
    },
  },
  flat: ofList((self, _, context) => {
    const items: Value[] = []
    for (const item of self.items) {
      if (isKind(item, 'list')) for (const inner of item.items) items.push(inner)
      else items.push(item)
      if (items.length > MAX_LIST) break
    }
    return limited(items, context)
  }),
  join: ofList((self, [separator], context) => {
    const between = separator === undefined || separator === null ? ',' : shown(separator, context)
    const out = new Text()
    self.items.forEach((item, i) => {
      if (i > 0) out.add(between)
      out.add(shown(item, context))
    })
    return out.done()
  }),
  sort: ofList((self, _, context) => sorted(self, context)),
  unique: ofList((self, _, context) => unique(self, context)),
  sum: ofList((self) => finite(sumOf(numbersIn(self)))),
  mean: ofList((self) => finite(sumOf(numbersIn(self)) / numbersIn(self).length)),
  min: ofList((self) => extremeOf('min', self, -1)),
  max: ofList((self) => extremeOf('max', self, 1)),

  /* links */
  asFile: { needs: 0, on: { link: (self: LinkValue, _, context) => fileOf(self, context), file: (self: FileValue) => self } },
  linksTo: {
    needs: 1,
    onNothing: false,
    on: {
      link: (self: LinkValue, [other], context) => {
        const path = leadsTo(self.target, context)
        const facts = path === null ? null : context.facts(path)
        return facts !== null && linksTo(facts, other!, context)
      },
    },
  },

  /* files */
  asLink: {
    needs: 0,
    on: {
      file: (self: FileValue, [display], context) => {
        const text = display === undefined ? '' : shown(display, context)
        return text === '' ? { t: 'link', target: self.path } : { t: 'link', target: self.path, display: text }
      },
    },
  },
  hasLink: ofFile((facts, [other], context) => linksTo(facts, other!, context)),
  hasProperty: ofFile((facts, [name]) => typeof name === 'string' && Object.hasOwn(facts.properties, name)),
  hasTag: ofFile((facts, tags, context) => {
    spend(context, (facts.tags.length * tags.length) / 10)
    const wanted = tags.filter((tag) => typeof tag === 'string').map(withoutHash)
    return facts.tags.some((tag) => {
      const own = withoutHash(tag)
      return wanted.some((one) => own === one || own.startsWith(`${one}/`))
    })
  }),
  inFolder: ofFile((facts, [folder]) => {
    if (typeof folder !== 'string') return false
    // As written in the vault, whatever slashes stand around it.
    return inFolder(facts.path, folder.replace(/^\/+/, '').replace(/\/+$/, ''))
  }),

  /* objects */
  keys: {
    needs: 0,
    on: { object: (self: ObjectValue, _, context) => limited(Object.keys(self.entries), context) },
  },
  values: {
    needs: 0,
    on: { object: (self: ObjectValue, _, context) => limited(Object.values(self.entries), context) },
  },

  /* patterns */
  matches: {
    needs: 1,
    onNothing: false,
    on: {
      regexp: (self: RegexpValue, [value], context) =>
        value !== null && searching(self, shown(value!, context), context).search(0) !== null,
    },
  },
} satisfies Record<string, MethodEntry>)

function ofFile(run: (facts: FileFacts, args: Value[], context: EvaluateContext) => Value): MethodEntry {
  return {
    needs: 1,
    onNothing: false,
    on: {
      file: (self: FileValue, args, context) => {
        const facts = context.facts(self.path)
        return facts !== null && run(facts, args, context)
      },
    },
  }
}
