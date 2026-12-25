/**
 * SpaceLink — a table as text: which cells it has, and what the text is when one
 * of them, a row or a column changes.
 *
 * Only the letters that change are written. A table is never lined up anew by
 * itself: every change would touch every line, in the history, in what an AI
 * proposes and where the work of two people is brought together.
 *
 * It reads lines as markdown-it does, so a `|` in code ends a cell too, and only
 * `\|` does not. Which lines are a table says `blocksOf`; what it is handed here
 * are these lines.
 */
import { MONTH_NAMES } from '../dates'
import { findComments, toPlainText } from './parse'

export type Alignment = '' | 'left' | 'center' | 'right'

/** A cell where it stands in the text. */
export interface TableCell {
  /** What is written in it, without the blanks around it. */
  raw: string
  from: number
  to: number
  /** With the blanks: from one `|` to the next. */
  start: number
  end: number
}

export interface TableLine {
  from: number
  to: number
  /** Blanks before the first sign. */
  indent: string
  cells: readonly TableCell[]
  /** Whether it has a `|` before the first cell, and one behind the last. */
  opens: boolean
  closes: boolean
}

export interface Table {
  source: string
  columns: number
  ways: readonly Alignment[]
  divider: TableLine
  /** The first one has the names of the columns. A row can have fewer cells than there are columns. */
  rows: readonly TableLine[]
  /** A `^id` below the last row names the table, and is none of its rows. */
  name: string | null
}

export interface CellPlace {
  row: number
  column: number
}

const DIVIDER_CELL = /^(:?)-+(:?)$/
const TABLE_NAME = /^\s*\^[A-Za-z0-9-]+\s*$/
const isBlank = (letter: string | undefined): boolean => letter === ' ' || letter === '\t'

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

function readCell(source: string, start: number, end: number): TableCell {
  let from = start
  let to = end
  while (from < to && isBlank(source[from])) from += 1
  while (to > from && isBlank(source[to - 1])) to -= 1
  // An empty one is written in behind the first of its blanks.
  if (from === to) from = to = Math.min(start + 1, end)
  return { raw: source.slice(from, to), from, to, start, end }
}

function readLine(source: string, from: number, to: number): TableLine {
  let first = from
  let last = to
  while (first < last && isBlank(source[first])) first += 1
  while (last > first && isBlank(source[last - 1])) last -= 1
  const signs: number[] = []
  for (let at = first; at < last; at += 1) if (source[at] === '|' && (at === first || source[at - 1] !== '\\')) signs.push(at)
  const opens = signs[0] === first
  const closes = signs.at(-1) === last - 1 && signs.length > (opens ? 1 : 0)
  const inner = signs.slice(opens ? 1 : 0, closes ? -1 : undefined)
  const starts = [opens ? first + 1 : first, ...inner.map((at) => at + 1)]
  const ends = [...inner, closes ? last - 1 : last]
  return { from, to, indent: source.slice(from, first), cells: starts.map((start, i) => readCell(source, start, ends[i]!)), opens, closes }
}

function readWay({ raw }: TableCell): Alignment | null {
  const found = DIVIDER_CELL.exec(raw)
  if (!found) return null
  return found[1] ? (found[2] ? 'center' : 'left') : found[2] ? 'right' : ''
}

/** A comment within one cell is text like any other. One that goes further makes other cells than there are signs. */
const isCutByComment = (source: string): boolean =>
  findComments(source).some(([from, to]) => /[|\n]/.test(source.slice(from, to).replace(/\\\|/g, '')))

/** The lines of a table. Null when it cannot be told without doubt what each cell of it is. */
export function readTable(source: string): Table | null {
  if (isCutByComment(source)) return null
  const lines: TableLine[] = []
  for (let from = 0; from <= source.length; ) {
    const end = source.indexOf('\n', from)
    const to = end === -1 ? source.length : end
    lines.push(readLine(source, from, to))
    from = to + 1
  }
  const [head, divider, ...body] = lines
  if (!head || !divider) return null
  const columns = head.cells.length
  const ways = divider.cells.map(readWay)
  if (ways.length !== columns || ways.includes(null)) return null
  const last = body.at(-1)
  const name = last && TABLE_NAME.test(source.slice(last.from, last.to)) ? source.slice(last.from, last.to) : null
  const rows = [head, ...(name === null ? body : body.slice(0, -1))]
  if (rows.some(({ cells }) => cells.length > columns)) return null
  return { source, columns, ways: ways as Alignment[], divider, rows, name }
}

/** Where to write in a cell: before its first letter. For one its row does not have, the end of the row. */
export function placeOf({ rows }: Table, row: number, column: number): number {
  const line = rows[row]!
  return line.cells[column]?.from ?? line.to
}

/**
 * The cell an offset is in, or the nearest in its line. `column` is where one was:
 * a cell its row does not have yet has no place of its own, only the end of the row.
 */
export function cellAt({ rows, divider, columns }: Table, offset: number, column = 0): CellPlace {
  const line = offset >= divider.from && offset <= divider.to ? divider : (rows.findLast(({ from }) => from <= offset) ?? rows[0]!)
  const row = line === divider ? 0 : rows.indexOf(line)
  if (offset === line.to && column >= line.cells.length && column < columns) return { row, column }
  const behind = line.cells.findIndex(({ end }) => offset <= end)
  return { row, column: behind === -1 ? line.cells.length - 1 : behind }
}

/* ------------------------------------------------------------------ *
 * What is written, and what is shown to who writes it
 * ------------------------------------------------------------------ */

/** `\|` as the `|` it stands for, and `<br>` as the end of a line. */
export const shownText = (raw: string): string => raw.replace(/\\\|/g, '|').replace(/<br>/g, '\n')

export const writtenText = (shown: string): string => shown.replace(/\|/g, '\\|').replace(/\r\n?|\n/g, '<br>')

/** The place in `shownText(raw)` for one in `raw`. In the middle of a `<br>` it is the one before it: half of it would count as letters. */
export function shownOffset(raw: string, offset: number): number {
  const half = [...raw.matchAll(/\\\||<br>/g)].find(({ index, 0: sign }) => index < offset && offset < index + sign.length)
  return shownText(raw.slice(0, half?.index ?? offset)).length
}

/* ------------------------------------------------------------------ *
 * One cell
 * ------------------------------------------------------------------ */

/** As the first thing in a line, only a letter cannot make something else of the line than a row. */
const mayBegin = (raw: string): boolean => /^\p{L}/u.test(raw)

/** The change that puts `raw` into a cell. Null when it is there already. */
export function changeCell({ source, rows }: Table, row: number, column: number, raw: string): { from: number; to: number; insert: string } | null {
  const line = rows[row]!
  const cell = line.cells[column]
  if (raw === (cell?.raw ?? '')) return null
  if (!cell) {
    const end = line.from + source.slice(line.from, line.to).trimEnd().length
    const missing = '  |'.repeat(column - line.cells.length)
    return { from: end, to: end, insert: `${line.closes ? '' : source[end - 1] === ' ' ? '|' : ' |'}${missing} ${raw} |` }
  }
  const { start, end, from, to } = cell
  const blanks = end - start
  let before = source.slice(start, from)
  let after = source.slice(to, end)
  if (cell.raw === '' && raw !== '') {
    before = source.slice(start, from) || ' '
    after = blanks > 1 ? source.slice(from, end) : ' '
  }
  if (raw.endsWith('\\') && after === '') after = ' '
  // The names need a sign in their line, or there is no table.
  const hasSign = row > 0 || line.closes || line.cells.length > 1
  if (column === 0 && !line.opens && !(mayBegin(raw) && hasSign)) before = '| '
  if (column === line.cells.length - 1 && !line.closes && raw === '') after = `${before + after === '' ? ' ' : after} |`
  return shortest(source.slice(start, end), before + raw + after, start)
}

/** Without what is the same at both ends. */
function shortest(old: string, next: string, at: number): { from: number; to: number; insert: string } {
  const most = Math.min(old.length, next.length)
  let head = 0
  while (head < most && old[head] === next[head]) head += 1
  // Not between the two halves of an emoji.
  if (head > 0 && /[\ud800-\udbff]/.test(next[head - 1]!)) head -= 1
  let tail = 0
  while (tail < most - head && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1
  if (tail > 0 && /[\udc00-\udfff]/.test(next[next.length - tail]!)) tail -= 1
  return { from: at + head, to: at + old.length - tail, insert: next.slice(head, next.length - tail) }
}

/* ------------------------------------------------------------------ *
 * Rows
 * ------------------------------------------------------------------ */

const textOf = ({ source }: Table, { from, to }: TableLine): string => source.slice(from, to)

/** The table with these rows below its first two lines. */
function withRows(table: Table, body: readonly string[]): string {
  const head = [textOf(table, table.rows[0]!), textOf(table, table.divider)]
  return [...head, ...body, ...(table.name === null ? [] : [table.name])].join('\n')
}

const bodyOf = (table: Table): string[] => table.rows.slice(1).map((line) => textOf(table, line))

/** An empty row that will be row `at`; the names are row 0. */
export function addRow(table: Table, at: number): string {
  const body = bodyOf(table)
  body.splice(at - 1, 0, `${table.rows[0]!.indent}|${'  |'.repeat(table.columns)}`)
  return withRows(table, body)
}

export function copyRow(table: Table, at: number): string {
  const body = bodyOf(table)
  body.splice(at, 0, body[at - 1]!)
  return withRows(table, body)
}

export function deleteRow(table: Table, at: number): string {
  return withRows(table, bodyOf(table).filter((_line, i) => i !== at - 1))
}

export function moveRow(table: Table, from: number, to: number): string {
  const body = bodyOf(table)
  body.splice(to - 1, 0, ...body.splice(from - 1, 1))
  return withRows(table, body)
}

/* ------------------------------------------------------------------ *
 * Columns
 * ------------------------------------------------------------------ */

/** Every line with other cells. `change` gets them with their blanks; the divider is the line whose cells are all there. */
function mapCells(table: Table, change: (cells: string[], isDivider: boolean) => string[]): string {
  const map = (line: TableLine): string => {
    const cells = line.cells.map(({ start, end }) => table.source.slice(start, end))
    // What stands first and last in a line can be any cell afterwards, an empty one too.
    if (!line.opens) cells[0] = ` ${cells[0]}`
    if (!line.closes) cells.push(`${cells.pop()!.trimEnd()} `)
    const next = change(cells, line === table.divider)
    return `${line.indent}|${(next.length > 0 ? next : ['  ']).join('|')}|${line.closes ? /[ \t]*$/.exec(textOf(table, line))![0] : ''}`
  }
  const [head, ...body] = table.rows.map(map)
  return [head!, map(table.divider), ...body, ...(table.name === null ? [] : [table.name])].join('\n')
}

/** An empty column that will be column `at`. */
export function addColumn(table: Table, at: number): string {
  const beside = table.divider.cells[Math.max(0, at - 1)]!
  const isTight = beside.start === beside.from
  return mapCells(table, (cells, isDivider) => {
    // A row that ends before it has nothing there as it is.
    if (at <= cells.length) cells.splice(at, 0, isDivider ? (isTight ? '---' : ' --- ') : '  ')
    return cells
  })
}

export function copyColumn(table: Table, at: number): string {
  return mapCells(table, (cells) => {
    if (at < cells.length) cells.splice(at, 0, cells[at]!)
    return cells
  })
}

export function deleteColumn(table: Table, at: number): string {
  return mapCells(table, (cells) => cells.filter((_cell, i) => i !== at))
}

export function moveColumn(table: Table, from: number, to: number): string {
  return mapCells(table, (cells) => {
    if (from >= cells.length && to >= cells.length) return cells
    while (cells.length <= Math.max(from, to)) cells.push('  ')
    cells.splice(to, 0, ...cells.splice(from, 1))
    return cells
  })
}

export function alignColumn({ source, divider }: Table, at: number, way: Alignment): string {
  const { raw, from, to } = divider.cells[at]!
  const dashes = raw.replace(/:/g, '')
  const next = `${way === 'left' || way === 'center' ? ':' : ''}${dashes}${way === 'right' || way === 'center' ? ':' : ''}`
  return source.slice(0, from) + next + source.slice(to)
}

/* ------------------------------------------------------------------ *
 * Sorting
 * ------------------------------------------------------------------ */

/** What is seen of a cell. The letter before it keeps `10. x` from being an item of a list. */
const seen = (raw: string): string => toPlainText(`x ${raw.replace(/\\\|/g, '|').replace(/<br>/g, ' ')}`).slice(2).trim()

const MONTHS = new Map(MONTH_NAMES.flatMap((name, i) => [[name.toLowerCase(), i + 1], [name.slice(0, 3).toLowerCase(), i + 1]] as const))

/** Names as the reader's own language has them, beside the English ones. */
function monthOf(word: string): number | undefined {
  const name = word.toLowerCase().replace(/\.$/, '')
  const known = MONTHS.get(name)
  if (known !== undefined) return known
  for (const month of ['long', 'short'] as const) {
    const own = new Intl.DateTimeFormat(undefined, { month })
    for (let i = 0; i < 12; i += 1) if (own.format(new Date(2000, i, 1)).toLowerCase().replace(/\.$/, '') === name) return i + 1
  }
  return undefined
}

const TIME = '(?:[T ,]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?.*)?$'
const YEAR_FIRST = new RegExp(`^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})${TIME}`)
const YEAR_LAST = new RegExp(`^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})${TIME}`)
const DAY_AND_NAME = new RegExp(`^(\\d{1,2})\\.? (\\p{L}+\\.?),? (\\d{4})${TIME}`, 'u')
const NAME_AND_DAY = new RegExp(`^(\\p{L}+\\.?) (\\d{1,2}),? (\\d{4})${TIME}`, 'u')

/** Whether `1/2/2026` is the first of February for this reader, when nothing in the column tells. */
const isDayFirst = (): boolean => {
  const parts = new Intl.DateTimeFormat().formatToParts(new Date(2000, 0, 31)).map(({ type }) => type)
  return parts.indexOf('day') < parts.indexOf('month')
}

function readDates(cells: readonly string[]): number[] | null {
  const slashed = cells.flatMap((cell) => {
    const found = YEAR_LAST.exec(cell)
    return found && found[2] !== '.' ? [[Number(found[1]), Number(found[3])] as const] : []
  })
  const dayFirst = slashed.some(([one]) => one > 12) || (!slashed.some(([, other]) => other > 12) && isDayFirst())
  const found = cells.map((cell) => {
    let parts: (string | number | undefined)[] | null = null
    let match = YEAR_FIRST.exec(cell)
    if (match) parts = [match[1], match[2], match[3], ...match.slice(4)]
    else if ((match = YEAR_LAST.exec(cell))) {
      const [day, month] = dayFirst || match[2] === '.' ? [match[1], match[3]] : [match[3], match[1]]
      parts = [match[4]!.length === 2 ? `20${match[4]}` : match[4], month, day, ...match.slice(5)]
    } else if ((match = DAY_AND_NAME.exec(cell))) parts = [match[3], monthOf(match[2]!), match[1], ...match.slice(4)]
    else if ((match = NAME_AND_DAY.exec(cell))) parts = [match[3], monthOf(match[1]!), match[2], ...match.slice(4)]
    if (!parts) return null
    const [year, month = 0, day, hour = 0, minute = 0, second = 0] = parts.map((part) => (part === undefined ? undefined : Number(part)))
    const isDate = month >= 1 && month <= 12 && day! >= 1 && day! <= 31
    return isDate ? Date.UTC(year!, month - 1, day, hour, minute, second) : null
  })
  return found.includes(null) ? null : (found as number[])
}

/** The sign before the decimals in these numbers: what one of them shows, or else what the reader's language has. */
function decimalSign(numbers: readonly string[]): string {
  for (const number of numbers) {
    const last = Math.max(number.lastIndexOf('.'), number.lastIndexOf(','))
    if (last === -1) continue
    const sign = number[last]!
    const other = sign === '.' ? ',' : '.'
    if (number.includes(other)) return sign
    if (number.indexOf(sign) !== last) return other
    if (number.length - last - 1 !== 3) return sign
  }
  return new Intl.NumberFormat().format(1.5).includes(',') ? ',' : '.'
}

/** `€ 1,200.50`, `-3`, `12 %`, `5 kg`. Numbers of two kinds are not compared: 5 kg is more than 300 g. */
function readNumbers(cells: readonly string[]): number[] | null {
  const found = cells.map((cell) => /^([^\d\s.,+\-−]{0,3})([+\-−]?)([^\d\s.,+\-−]{0,3})(\d[\d.,]*|[.,]\d+)([^\d.,]{0,4})$/u.exec(cell.replace(/[\s'’]/g, '')))
  if (found.some((match) => match === null || `${match[1]}${match[3]}${match[5]}` !== `${found[0]![1]}${found[0]![3]}${found[0]![5]}`)) return null
  const decimal = decimalSign(found.map((match) => match![4]!))
  const isNumber = decimal === ',' ? /^(?:\d+|\d{1,3}(?:\.\d{3})+)?(?:,\d+)?$/ : /^(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/
  const numbers = found.map((match) => {
    if (!isNumber.test(match![4]!)) return NaN
    const value = Number(match![4]!.replaceAll(decimal === ',' ? '.' : ',', '').replace(',', '.'))
    return match![2] === '' || match![2] === '+' ? value : -value
  })
  return numbers.some(Number.isNaN) ? null : numbers
}

/**
 * The rows in the order of one column. Numbers are compared as numbers and dates
 * as dates when all of the column are; an empty cell comes last both ways.
 */
export function sortRows(table: Table, column: number, isDown: boolean): string {
  const rows = table.rows.slice(1).map((line) => ({ text: textOf(table, line), cell: seen(line.cells[column]?.raw ?? '') }))
  const isEmpty = ({ cell }: { cell: string }): boolean => /^[-–—]?$/.test(cell)
  const full = rows.filter((row) => !isEmpty(row))
  const cells = full.map(({ cell }) => cell)
  const values = readDates(cells) ?? readNumbers(cells)
  const words = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const compare = (a: number, b: number): number => (values ? values[a]! - values[b]! : words.compare(cells[a]!, cells[b]!))
  const order = full.map((_row, i) => i).sort((a, b) => (isDown ? compare(b, a) : compare(a, b)) || a - b)
  return withRows(table, [...order.map((i) => full[i]!), ...rows.filter(isEmpty)].map(({ text }) => text))
}

/* ------------------------------------------------------------------ *
 * Lining up
 * ------------------------------------------------------------------ */

/** Letters that are as wide as two, and signs that are drawn on the letter before them. */
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}\u3000-\u303f\uff01-\uff60]/u
const NARROW = /[\p{M}\u200b-\u200d\ufe0f]/u
const widthOf = (text: string): number => [...text].reduce((sum, letter) => sum + (NARROW.test(letter) ? 0 : WIDE.test(letter) ? 2 : 1), 0)

/** Every column as wide as its widest cell. */
export function lineUp({ rows, ways, columns, name }: Table): string {
  const widths = ways.map((_way, i) => Math.max(3, ...rows.map(({ cells }) => widthOf(cells[i]?.raw ?? ''))))
  const pad = (raw: string, column: number): string => {
    const free = widths[column]! - widthOf(raw)
    const before = ways[column] === 'right' ? free : ways[column] === 'center' ? Math.floor(free / 2) : 0
    return ' '.repeat(before) + raw + ' '.repeat(free - before)
  }
  const { indent } = rows[0]!
  const line = (cells: readonly string[]): string => `${indent}| ${cells.join(' | ')} |`
  const [head, ...body] = rows.map(({ cells }) => line(Array.from({ length: columns }, (_none, i) => pad(cells[i]?.raw ?? '', i))))
  const divider = line(ways.map((way, i) => {
    const signs = (way === 'left' || way === 'center' ? 1 : 0) + (way === 'right' || way === 'center' ? 1 : 0)
    return `${way === 'left' || way === 'center' ? ':' : ''}${'-'.repeat(widths[i]! - signs)}${way === 'right' || way === 'center' ? ':' : ''}`
  }))
  return [head!, divider, ...body, ...(name === null ? [] : [name])].join('\n')
}
