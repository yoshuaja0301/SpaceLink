/**
 * SpaceLink — where a line of its own goes in a note, so that what it embeds is
 * shown: with an empty line on both sides, and never inside the properties, a
 * block of code, a formula or a table.
 */

export interface Insertion {
  from: number
  insert: string
}

interface Range {
  start: number
  end: number
  closed: boolean
}

const FENCE = /^\s*(?:>\s?)*\s*(`{3,}|~{3,})(.*)$/

/** Lines that belong together whatever is in them, and where they end. */
function rangesOf(lines: readonly string[]): Range[] {
  const ranges: Range[] = []
  let from = 0
  if (lines[0]?.trimEnd() === '---') {
    const end = lines.findIndex((line, row) => row > 0 && /^(?:---|\.\.\.)\s*$/.test(line))
    if (end > 0) {
      ranges.push({ start: 0, end, closed: true })
      from = end + 1
    }
  }
  for (let row = from; row < lines.length; row += 1) {
    const fence = FENCE.exec(lines[row]!)
    const bare = lines[row]!.trim()
    const ends = fence
      ? (line: string): boolean => {
          const other = FENCE.exec(line)
          return other !== null && other[1]!.startsWith(fence[1]!) && other[2]!.trim() === ''
        }
      : bare === '$$' || bare === '%%'
        ? (line: string): boolean => line.trim() === bare
        : null
    if (!ends) continue
    const found = lines.findIndex((line, other) => other > row && ends(line))
    ranges.push({ start: row, end: found < 0 ? lines.length - 1 : found, closed: found >= 0 })
    row = found < 0 ? lines.length : found
  }
  return ranges
}

/**
 * How `line` comes into `text` near `at`, by default at its end: on the line of
 * `at` when that is empty, else below the paragraph, list or table it is in.
 * Null when it is there already.
 */
export function lineInto(text: string, line: string, at: number = text.length): Insertion | null {
  if (text.includes(line)) return null
  const lines = text.split('\n')
  const startOf = (row: number): number => lines.slice(0, row).reduce((sum, one) => sum + one.length + 1, 0)
  const empty = (row: number): boolean => lines[row]!.trim() === ''
  const ranges = rangesOf(lines)
  const rangeAt = (row: number): Range | undefined => ranges.find(({ start, end }) => start <= row && row <= end)

  let row = text.slice(0, Math.max(0, at)).split('\n').length - 1
  if (!empty(row) || rangeAt(row)) {
    for (;;) {
      const range = rangeAt(row)
      // Code that never ends takes all that is below it, so it goes above.
      if (range && !range.closed) {
        const above = range.start > 0 && !empty(range.start - 1) ? '\n' : ''
        return { from: startOf(range.start), insert: `${above}${line}\n\n` }
      }
      if (range) row = range.end
      if (row + 1 >= lines.length || empty(row + 1)) break
      row += 1
    }
    const last = row === lines.length - 1
    return { from: startOf(row) + lines[row]!.length, insert: `\n\n${line}${last ? '\n' : ''}` }
  }
  return { from: startOf(row), insert: `${row > 0 && !empty(row - 1) ? '\n' : ''}${line}\n` }
}

/** Where the file called `name` is shown in `text`, for the one that goes on from it. */
export function placeAfter(text: string, name: string | undefined): number | undefined {
  const at = name === undefined ? -1 : text.indexOf(`${name}]]`)
  return at < 0 ? undefined : at
}

/** `text` with it, for `changeNote`; null when it is there already. */
export function withLine(text: string, line: string, at?: number): string | null {
  const put = lineInto(text, line, at)
  return put && text.slice(0, put.from) + put.insert + text.slice(put.from)
}
