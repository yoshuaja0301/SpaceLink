/**
 * SpaceLink — a view of a base to take elsewhere: a table for a note, a CSV
 * file for a spreadsheet. Both hold what the view shows, as it shows it.
 */
import { shownText } from './query'
import type { BaseResult, BaseRow, PropertyId } from './types'

type Label = (id: PropertyId) => string

const rowsOf = (result: BaseResult): BaseRow[] => result.groups.flatMap((group) => group.rows)

/**
 * In one line, and with every `|` marked as not the end of the cell. The signs
 * before it are doubled, or `\|` would read as a `\` and then the end.
 */
const markdownCell = (text: string): string =>
  text
    .replace(/\s*\r?\n\s*/g, ' ')
    .trim()
    .replace(/(\\*)\|/g, '$1$1\\|')

/**
 * Only text, as the view shows it. In a note HTML and `![](…)` are a picture that
 * is fetched at once, from an address that can hold values of other notes. As
 * entities, since a backslash is one more or one less after another.
 */
const noPicture = (text: string): string => text.replace(/<(?=[a-z])/gi, '&lt;').replace(/!(?=\[)/g, '&#33;')

/** The text of a cell to paste elsewhere, which may be in a note. */
export const copiedText = (row: BaseRow, id: PropertyId): string => (id.startsWith('formula.') ? noPicture(shownText(row, id)) : shownText(row, id))

/** The rows of a view as a Markdown table. */
export function toMarkdown(result: BaseResult, order: readonly PropertyId[], label: Label): string {
  if (order.length === 0) return ''
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |\n`
  const rows = rowsOf(result).map((row) => line(order.map((id) => markdownCell(copiedText(row, id)))))
  return line(order.map((id) => markdownCell(noPicture(label(id))))) + line(order.map(() => '---')) + rows.join('')
}

/** A spreadsheet runs a text that starts like this as a formula, and a note may come from anyone. */
const harmless = (text: string): string => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text)

const csvField = (text: string): string => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text)

function csvCell(row: BaseRow, id: PropertyId): string {
  const text = shownText(row, id)
  return csvField(typeof row.values[id] === 'number' ? text : harmless(text))
}

/**
 * The rows of a view as CSV (RFC 4180). The mark at the start tells a
 * spreadsheet that it is UTF-8; without it names in many scripts come out wrong.
 */
export function toCsv(result: BaseResult, order: readonly PropertyId[], label: Label): string {
  if (order.length === 0) return '\uFEFF'
  const rows = rowsOf(result).map((row) => order.map((id) => csvCell(row, id)))
  return `\uFEFF${[order.map((id) => csvField(harmless(label(id)))), ...rows].map((cells) => `${cells.join(',')}\r\n`).join('')}`
}
