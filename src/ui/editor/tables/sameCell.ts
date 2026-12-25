/**
 * SpaceLink — a cell after somebody else changed the table: which one is it now?
 *
 * A place in the text does not tell. The difference of two texts puts a new
 * column before or behind the same `|`, and a row that moved is one deleted and
 * one put in. So a column is known by its name and what is in it, and a row by
 * its cells. Where that leaves a doubt the answer is null: words that go below
 * the table can be found again, words in the cell of somebody else cannot.
 */
import type { CellPlace, Table } from '../../../core/markdown/table'
import { runs } from '../textChanges'

const rawOf = ({ rows }: Table, row: number, column: number): string => rows[row]!.cells[column]?.raw ?? ''
const wordsOf = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? []

/** The same word, or one with a letter or two more, less or other ones. A number is itself or another one. */
function isWordLike(one: string, other: string): boolean {
  if (one === other) return true
  if (/\p{N}/u.test(one + other)) return false
  const [short, long] = one.length < other.length ? [one, other] : [other, one]
  let start = 0
  while (start < short.length && short[start] === long[start]) start += 1
  let end = 0
  while (end < short.length - start && short.at(-1 - end) === long.at(-1 - end)) end += 1
  return (start + end) * 2 > long.length
}

/** How near two cells are: 2 the same, 1 one may have become the other, 0 neither. Two empty ones tell nothing. */
function nearness(one: string, other: string): number {
  if (one === '' || other === '') return 0
  if (one === other) return 2
  const [few, many] = [wordsOf(one), wordsOf(other)].sort((a, b) => a.length - b.length) as [string[], string[]]
  const kept = few.filter((word) => many.some((another) => isWordLike(word, another)))
  if (few.some((word) => /\p{N}/u.test(word) && !kept.includes(word))) return 0
  return kept.length > 0 && (kept.length === few.length || kept.length * 2 > many.length) ? 1 : 0
}

/** How many of `cells` are in `others`, each counted once. */
function shared(cells: readonly string[], others: readonly string[]): number {
  const left = [...others]
  return cells.filter((cell) => {
    const at = left.indexOf(cell)
    if (at !== -1) left.splice(at, 1)
    return at !== -1
  }).length
}

/** For each column of `before` the one it is in `after`, or null. */
function columnsAfter(before: Table, after: Table): (number | null)[] {
  const names = (table: Table): string[] => Array.from({ length: table.columns }, (_none, column) => rawOf(table, 0, column))
  const [old, now] = [names(before), names(after)]
  const isOwn = (name: string, all: readonly string[]): boolean => name !== '' && all.indexOf(name) === all.lastIndexOf(name)
  const found = old.map((name) => (isOwn(name, old) && isOwn(name, now) ? now.indexOf(name) : -1)).map((at) => (at === -1 ? null : at))

  const rest = old.flatMap((_name, column) => (found[column] === null ? [column] : []))
  if (rest.length === 0) return found
  const free = now.flatMap((_name, column) => (found.includes(column) ? [] : [column]))
  const body = (table: Table, column: number): string[] => table.rows.slice(1).flatMap((_line, i) => rawOf(table, i + 1, column) || [])
  const bodies = new Map(free.map((column) => [column, body(after, column)]))
  const likeness = rest.map((column) => {
    const cells = body(before, column)
    return { column, size: cells.length, points: free.map((other) => shared(cells, bodies.get(other)!) * 2 + (old[column] === now[other] ? 1 : 0)) }
  })
  // The same ones in the same order, one of them with another name.
  if (rest.length === free.length && likeness.every(({ size, points }, i) => size === 0 || points[i]! >= Math.max(size, ...points))) {
    rest.forEach((column, i) => (found[column] = free[i]!))
    return found
  }
  for (const { column, size, points } of likeness) {
    const best = Math.max(...points)
    if (best > 1 && best >= size && points.indexOf(best) === points.lastIndexOf(best)) found[column] = free[points.indexOf(best)]!
  }
  return found.map((column, i) => (column !== null && found.indexOf(column) !== i ? null : column))
}

/** The numbers of those of `keys` that are not in `others`, each counted once. */
function missing(keys: readonly string[], others: readonly string[]): number[] {
  const left = new Map<string, number>()
  for (const key of others) left.set(key, (left.get(key) ?? 0) + 1)
  return keys.flatMap((key, i) => {
    const count = left.get(key) ?? 0
    left.set(key, count - 1)
    return count > 0 ? [] : [i]
  })
}

/**
 * Where the cell `at` of `before` is in `after`; null when it is gone, or when it
 * cannot be told. `hint` is where its place in the text went, and decides only
 * between rows that are alike to the letter. With `isStrict` a row that was
 * changed itself is not looked for: something is about to be deleted.
 */
export function cellAfter(before: Table, after: Table, at: CellPlace, hint: CellPlace | null = null, isStrict = false): CellPlace | null {
  if (before.source === after.source) return at
  const columns = columnsAfter(before, after)
  const column = columns[at.column] ?? null
  if (column === null) return null
  if (at.row === 0) return { row: 0, column }

  const pairs = columns.flatMap((other, own) => (other === null ? [] : [[own, other] as const]))
  const cellsOf = (table: Table, side: 0 | 1): string[][] => table.rows.slice(1).map((_line, i) => pairs.map((pair) => rawOf(table, i + 1, pair[side])))
  const [oldCells, nowCells] = [cellsOf(before, 0), cellsOf(after, 1)]
  const [old, now] = [oldCells, nowCells].map((rows) => rows.map((cells) => cells.join('|'))) as [string[], string[]]
  const own = at.row - 1
  if (old.length === now.length && old.every((key, i) => key === now[i])) return { row: at.row, column }

  const placesOf = (key: string, keys: readonly string[]): number[] => keys.flatMap((one, i) => (one === key ? [i] : []))
  const same = placesOf(old[own]!, now)
  if (same.length > 0) {
    const twins = placesOf(old[own]!, old)
    // Rows that are alike to the letter are as good as one another. Without all of their cells they only seem to be.
    if ((same.length > 1 || twins.length > 1) && pairs.length < before.columns) return null
    if (twins.length === 1 && same.length === 1) return { row: same[0]! + 1, column }
    const hinted = hint ? same.find((i) => i + 1 === hint.row) : undefined
    return { row: (hinted ?? same[Math.min(twins.indexOf(own), same.length - 1)]!) + 1, column }
  }
  if (isStrict) return null

  // It was changed itself: one of the new rows between the same neighbours, unless that became of another old one.
  const [gone, fresh] = [missing(old, now), missing(now, old)]
  const run = runs(old, now)?.find(([from, to]) => from <= own && own < to) ?? [0, old.length, 0, now.length]
  const isOldHere = (i: number): boolean => i >= run[0] && i < run[1]
  const isNewHere = (i: number): boolean => i >= run[2] && i < run[3]
  const [goneHere, freshHere] = [gone.filter(isOldHere), fresh.filter(isNewHere)]
  const [goneElsewhere, freshElsewhere] = [gone.filter((i) => !isOldHere(i)), fresh.filter((i) => !isNewHere(i))]
  const near = (i: number, j: number): number[] => oldCells[i]!.map((cell, k) => nearness(cell, nowCells[j]![k]!))
  const isAsNear = (one: readonly number[], other: readonly number[]): boolean => one.every((points, k) => points >= other[k]!)
  const isNearer = (one: readonly number[], other: readonly number[]): boolean => isAsNear(one, other) && !isAsNear(other, one)

  const cell = rawOf(before, at.row, at.column)
  const isEmpty = before.rows[at.row]!.cells.every(({ raw }) => raw === '')
  // What stands in the first column names a row, when no other one has it and it is more than a number.
  const name = columns[0] === null ? '' : oldCells[own]![0]!
  const bearers = (rows: readonly string[][]): number[] => (/\p{L}/u.test(name) ? rows.flatMap((cells, i) => (cells[0] === name ? [i] : [])) : [])
  const named = bearers(oldCells).length === 1 && bearers(nowCells).length === 1 ? bearers(nowCells)[0]! : null
  /** How many cells more of the old row `i` are left in the new one `j` than are not. */
  const left = (i: number, j: number): number => near(i, j).reduce((sum, point, k) => sum + (point > 0 ? 1 : oldCells[i]![k] === '' ? 0 : -1), 0)

  const all = freshHere.map((row) => ({ row, points: near(own, row) }))
  const found = all.find(({ row, points }, i) => {
    // As many rows as before, and the cell in the one at its place is as it was. An empty one tells that only in an empty row.
    const isCellKept = cell === rawOf(after, row + 1, column)
    const isInPlace = goneHere.length === freshHere.length && goneHere.indexOf(own) === i && (cell !== '' || isEmpty) && isCellKept
    const kept = left(own, row)
    if (!isInPlace && kept < (row === named && isCellKept ? 0 : 1)) return false
    const isLeft = (other: readonly number[]): boolean => (isInPlace ? !isNearer(other, points) : isNearer(points, other))
    if (!all.every((other) => other.row === row || isLeft(other.points)) || !goneHere.every((other) => other === own || isLeft(near(other, row)))) return false
    // The place is no proof: one elsewhere that is as much like it may be the row, or what this one was. An empty one is like none.
    const isRival = (i: number, j: number): boolean => left(i, j) >= kept && near(i, j).some((point) => point > 0)
    return !freshElsewhere.some((other) => isRival(own, other)) && !goneElsewhere.some((other) => isRival(other, row))
  })
  if (found) return { row: found.row + 1, column }

  // It went elsewhere as well: only one with its name, this very cell and most of the others, and nothing else like it.
  if (named === null || !fresh.includes(named) || cell !== rawOf(after, named + 1, column)) return null
  const points = near(own, named)
  const isOwn =
    left(own, named) > 0 &&
    fresh.every((row) => row === named || isNearer(points, near(own, row))) &&
    gone.every((other) => other === own || isNearer(points, near(other, named)))
  return isOwn ? { row: named + 1, column } : null
}
