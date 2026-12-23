/**
 * SpaceLink — a filter as a row of a form, and back.
 *
 * Most filters are one property, one operator and one value, and nobody should
 * have to write those by hand. Whatever is more than that is not guessed at:
 * `readFilterRow` answers null, and the filter stays the text it is.
 */
import type { PropertyId } from './types'
import { DAY, readDate, readDuration } from './values'

export type FilterKind = 'text' | 'number' | 'date' | 'checkbox' | 'list' | 'file'

export interface FilterRow {
  /** For the kind `file` it is `file.file`: the file itself. */
  property: PropertyId
  kind: FilterKind
  /** One of the names in `FILTER_OPERATORS`. */
  operator: string
  /** As typed; empty for an operator that takes none. */
  value: string
}

/** What an operator is in the language: a comparison, or a function and whether it must be false. */
type Spelling = { compare: string } | { call: string; not?: true } | { literal: string }

const EMPTY: readonly [string, Spelling][] = [
  ['is empty', { call: 'isEmpty' }],
  ['is not empty', { call: 'isEmpty', not: true }],
]
const CONTAINS: readonly [string, Spelling][] = [
  ['contains', { call: 'contains' }],
  ['does not contain', { call: 'contains', not: true }],
]

const SPELLINGS: Readonly<Record<FilterKind, ReadonlyMap<string, Spelling>>> = {
  text: new Map<string, Spelling>([
    ['is', { compare: '==' }],
    ['is not', { compare: '!=' }],
    ...CONTAINS,
    ['starts with', { call: 'startsWith' }],
    ['ends with', { call: 'endsWith' }],
    ...EMPTY,
  ]),
  number: new Map<string, Spelling>([
    ['=', { compare: '==' }],
    ['≠', { compare: '!=' }],
    ['>', { compare: '>' }],
    ['<', { compare: '<' }],
    ['≥', { compare: '>=' }],
    ['≤', { compare: '<=' }],
    ...EMPTY,
  ]),
  date: new Map<string, Spelling>([
    ['on', { compare: '==' }],
    ['not on', { compare: '!=' }],
    ['before', { compare: '<' }],
    ['after', { compare: '>' }],
    ['on or before', { compare: '<=' }],
    ['on or after', { compare: '>=' }],
    ...EMPTY,
  ]),
  checkbox: new Map<string, Spelling>([
    ['is checked', { literal: '== true' }],
    ['is not checked', { literal: '!= true' }],
  ]),
  list: new Map<string, Spelling>([...CONTAINS, ...EMPTY]),
  file: new Map<string, Spelling>([
    ['has tag', { call: 'hasTag' }],
    ['has no tag', { call: 'hasTag', not: true }],
    ['is in folder', { call: 'inFolder' }],
    ['is not in folder', { call: 'inFolder', not: true }],
    ['links to', { call: 'hasLink' }],
    ['has property', { call: 'hasProperty' }],
  ]),
}

const takesValue = (spelling: Spelling): boolean =>
  'compare' in spelling || ('call' in spelling && spelling.call !== 'isEmpty')

/** The operators of each kind as they are shown, and whether each takes a value. */
export const FILTER_OPERATORS = Object.fromEntries(
  Object.entries(SPELLINGS).map(([kind, operators]) => [
    kind,
    [...operators].map(([name, spelling]) => ({ name, value: takesValue(spelling) })),
  ]),
) as unknown as Readonly<Record<FilterKind, readonly { name: string; value: boolean }[]>>

/* ------------------------------------------------------------------ *
 * Names, texts and dates in the language
 * ------------------------------------------------------------------ */

const FILE = 'file.file'

const PLAIN_NAME = /^[\p{L}_$][\p{L}\p{N}_$]*$/u
/** Names that mean something else when they stand alone. */
const TAKEN = new Set(['note', 'file', 'formula', 'this', 'value', 'index', 'acc', 'values', 'true', 'false', 'null'])

function quote(text: string): string {
  const inside = text.replace(/[\\"\0-\x1f\u2028\u2029]/g, (character) => {
    if (character === '\n') return '\\n'
    if (character === '\t') return '\\t'
    if (character === '\\' || character === '"') return `\\${character}`
    return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  })
  return `"${inside}"`
}

const ESCAPES: Readonly<Record<string, string>> = { '\\': '\\', '"': '"', "'": "'", n: '\n', t: '\t' }

/** The text between the quotes, or null when it has an escape the language does not know. */
function unquote(literal: string): string | null {
  let known = true
  const text = literal.slice(1, -1).replace(/\\(?:u([\da-fA-F]{4})|([^]))/g, (_, code?: string, character?: string) => {
    if (code !== undefined) return String.fromCharCode(Number.parseInt(code, 16))
    if (!Object.hasOwn(ESCAPES, character!)) known = false
    return ESCAPES[character!] ?? ''
  })
  return known ? text : null
}

/** `note.status` as `status`, `note.Due date` as `note["Due date"]`. */
function reference(property: PropertyId): string {
  const dot = property.indexOf('.')
  const [of, name] = [property.slice(0, dot), property.slice(dot + 1)]
  if (!PLAIN_NAME.test(name)) return `${of}[${quote(name)}]`
  return of === 'note' && !TAKEN.has(name) ? name : `${of}.${name}`
}

/** `today`, `today() - "7d"`, and the same with the signs left out that are easily forgotten. */
const RELATIVE = /^(today|now)(?:\(\))?(?:\s*([+-])\s*(["']?)([^"']+)\3)?$/i

/** A date as typed, in the language, or null when it is none. */
function dateExpression(typed: string): string | null {
  if (readDate(typed)) return `date(${quote(typed)})`
  const relative = RELATIVE.exec(typed)
  if (!relative) return null
  const start = `${relative[1]!.toLowerCase()}()`
  if (relative[2] === undefined) return start
  const by = relative[4]!.trim()
  return readDuration(by) ? `${start} ${relative[2]} ${quote(by)}` : null
}

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

export type Literal =
  | { t: 'text'; value: string }
  | { t: 'number'; value: number }
  | { t: 'checkbox'; value: boolean }
  /** A date as in `FilterRow.value`: `2026-01-02` or `today() - "7d"`. */
  | { t: 'date'; value: string }

/** An expression of one property, taken apart. */
export interface SimpleTest {
  property: PropertyId
  not: boolean
  call?: string
  operator?: string
  /** What it is compared with, or the only argument of `call`. */
  literal?: Literal
}

const TEXT = String.raw`"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'`
const NAME = String.raw`[\p{L}_$][\p{L}\p{N}_$]*`
const REFERENCE = String.raw`(?:(note|file|formula)\s*(?:\.\s*(${NAME})(?!\s*\()|\[\s*(${TEXT})\s*\])|(${NAME})(?!\s*[([]))`
const CALL = new RegExp(String.raw`^(!?)\s*${REFERENCE}\s*\.\s*(${NAME})\s*\(\s*(${TEXT})?\s*\)$`, 'u')
const COMPARE = new RegExp(String.raw`^${REFERENCE}(\s*\.\s*date\s*\(\s*\))?\s*(==|!=|>=|<=|>|<)\s*([^]+)$`, 'u')
const DATE_LITERAL = new RegExp(String.raw`^date\(\s*(${TEXT})\s*\)$`)
const RELATIVE_LITERAL = new RegExp(String.raw`^(today|now)\(\s*\)(?:\s*([+-])\s*(${TEXT}))?$`)
const WHOLE_TEXT = new RegExp(`^(?:${TEXT})$`)

/** The property that groups 1 to 4 of `REFERENCE` found, or null when it is not one. */
function propertyOf(of?: string, name?: string, quoted?: string, bare?: string): PropertyId | null {
  if (bare !== undefined) return TAKEN.has(bare) ? null : `note.${bare}`
  const inside = name ?? unquote(quoted!)
  return inside === null || inside === '' ? null : `${of}.${inside}`
}

function literalOf(source: string): Literal | null {
  if (source === 'true' || source === 'false') return { t: 'checkbox', value: source === 'true' }
  if (/^-?\d+(?:\.\d+)?$/.test(source)) return { t: 'number', value: Number(source) }
  if (WHOLE_TEXT.test(source)) {
    const value = unquote(source)
    return value === null ? null : { t: 'text', value }
  }
  const date = DATE_LITERAL.exec(source)
  if (date) {
    const value = unquote(date[1]!)
    return value !== null && readDate(value) ? { t: 'date', value } : null
  }
  const relative = RELATIVE_LITERAL.exec(source)
  if (!relative) return null
  const by = relative[3] === undefined ? '' : unquote(relative[3])
  const value = dateExpression(relative[3] === undefined ? `${relative[1]}()` : `${relative[1]}() ${relative[2]} "${by}"`)
  return value === null ? null : { t: 'date', value }
}

/** `expression` taken apart, or null when it is more than one property and one test. */
export function readTest(expression: string): SimpleTest | null {
  const text = expression.trim()
  const call = CALL.exec(text)
  if (call) {
    const [, not, of, name, quoted, bare, func, argument] = call
    const property = bare === 'file' ? FILE : propertyOf(of, name, quoted, bare)
    const value = argument === undefined ? undefined : unquote(argument)
    if (property === null || value === null) return null
    return {
      property,
      not: not === '!',
      call: func!,
      ...(value === undefined ? {} : { literal: { t: 'text' as const, value } }),
    }
  }
  const compare = COMPARE.exec(text)
  if (!compare) return null
  const [, of, name, quoted, bare, whole, operator, right] = compare
  const property = propertyOf(of, name, quoted, bare)
  const literal = literalOf(right!.trim())
  if (property === null || literal === null) return null
  // `.date()` is how a day is compared here with the time of a file, and nowhere else.
  if (whole !== undefined && !(literal.t === 'date' && comparesDays(property, operator!, literal.value))) return null
  return { property, not: false, operator: operator!, literal }
}

/**
 * Whether the time of day must be left out: a file saved at 09:45 was changed
 * *on* that day, and not *after* it, though its time is not midnight.
 */
function comparesDays(property: PropertyId, operator: string, date: string): boolean {
  if (property !== 'file.mtime' && property !== 'file.ctime') return false
  if (operator === '<' || operator === '>=') return false
  const relative = RELATIVE.exec(date)
  if (!relative) return !readDate(date)?.time
  if (relative[1]!.toLowerCase() === 'now') return false
  return relative[4] === undefined || (readDuration(relative[4])?.ms ?? 1) % DAY === 0
}

/**
 * The row for `expression`, or null when it is not one the form can show.
 *
 * Some expressions fit more kinds: `x.isEmpty()` does not say whether x is a
 * number. `kindOf` tells what the property is, if the caller knows.
 */
export function readFilterRow(
  expression: string,
  kindOf?: (property: PropertyId) => FilterKind | undefined,
): FilterRow | null {
  const test = readTest(expression)
  if (!test) return null
  const { property, literal } = test

  let kind: FilterKind
  if (property === FILE) kind = 'file'
  else if (test.operator !== undefined) kind = literal!.t
  else {
    const said = kindOf?.(property)
    kind = said !== undefined && said !== 'file' ? said : 'text'
    // Asked of a value of another kind, it is still the question it is.
    if (![...SPELLINGS[kind].values()].some((one) => 'call' in one && one.call === test.call)) kind = 'text'
  }

  for (const [operator, spelling] of SPELLINGS[kind]) {
    if (takesValue(spelling) !== (literal !== undefined && kind !== 'checkbox')) continue
    if ('literal' in spelling) {
      if (spelling.literal === `${test.operator} ${String(literal!.value)}`) return { property, kind, operator, value: '' }
    } else if ('compare' in spelling ? spelling.compare === test.operator : isCall(spelling, test)) {
      return { property, kind, operator, value: literal === undefined ? '' : String(literal.value) }
    }
  }
  return null
}

const isCall = (spelling: { call: string; not?: true }, test: SimpleTest): boolean =>
  spelling.call === test.call && (spelling.not ?? false) === test.not

/* ------------------------------------------------------------------ *
 * Writing
 * ------------------------------------------------------------------ */

/** What is typed for the value of a filter on the file, without the signs that are not part of it. */
function fileValue(call: string, typed: string): string {
  if (call === 'hasTag') return typed.replace(/^#+/, '')
  if (call === 'inFolder') return typed.replace(/^\/+|\/+$/g, '')
  if (call === 'hasLink') return typed.replace(/^\[\[|\]\]$/g, '')
  return typed
}

/**
 * `row` in the language. Null when its value is not (yet) one of its kind, such
 * as `12-` for a number: whoever asks must then keep what was typed, and leave
 * the filter in the file as it was.
 */
export function writeFilterRow(row: FilterRow): string | null {
  const spelling = SPELLINGS[row.kind].get(row.operator)
  if (!spelling) return null
  const subject = row.kind === 'file' ? 'file' : reference(row.property)
  if ('literal' in spelling) return `${subject} ${spelling.literal}`

  const typed = row.value.trim()
  if ('call' in spelling) {
    const start = `${spelling.not ? '!' : ''}${subject}.${spelling.call}`
    if (spelling.call === 'isEmpty') return `${start}()`
    if (row.kind !== 'file') return `${start}(${quote(row.value)})`
    const value = fileValue(spelling.call, typed)
    return value === '' ? null : `${start}(${quote(value)})`
  }

  if (row.kind === 'text') return `${subject} ${spelling.compare} ${quote(row.value)}`
  if (row.kind === 'number') {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(typed)) return null
    const digits = typed.replace(/^\+/, '').replace(/^(-?)\./, '$10.').replace(/\.$/, '')
    return `${subject} ${spelling.compare} ${digits}`
  }
  const date = dateExpression(typed)
  if (date === null) return null
  const day = comparesDays(row.property, spelling.compare, typed) ? '.date()' : ''
  return `${subject}${day} ${spelling.compare} ${date}`
}
