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

const rawOf = ({ rows }: Table, row: number, column: number): string => rows[row]!.cells[column]?.raw ?? ''
const wordsOf = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? []
const sharesWord = (one: string, other: string): boolean => {
  const words = new Set(wordsOf(one))
  return wordsOf(other).some((word) => words.has(word))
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

/**
 * Where the cell `at` of `before` is in `after`; null when it is gone, or when it
 * cannot be told. `hint` is where its place in the text went, and decides only
 * between rows that are alike. With `isStrict` a row that was changed in many of
 * its cells is another one: something is about to be deleted.
 */
export function cellAfter(before: Table, after: Table, at: CellPlace, hint: CellPlace | null = null, isStrict = false): CellPlace | null {
  if (before.source === after.source) return at
  const columns = columnsAfter(before, after)
  const column = columns[at.column] ?? null
  if (column === null) return null
  if (at.row === 0) return { row: 0, column }

  const pairs = columns.flatMap((other, own) => (other === null ? [] : [[own, other] as const]))
  const keysOf = (table: Table, side: 0 | 1): string[] => table.rows.slice(1).map((_line, i) => pairs.map((pair) => rawOf(table, i + 1, pair[side])).join('|'))
  const [old, now] = [keysOf(before, 0), keysOf(after, 1)]
  const own = at.row - 1
  if (old.length === now.length && old.every((key, i) => key === now[i])) return { row: at.row, column }

  const placesOf = (key: string, keys: readonly string[]): number[] => keys.flatMap((one, i) => (one === key ? [i] : []))
  const same = placesOf(old[own]!, now)
  if (same.length > 0) {
    const twins = placesOf(old[own]!, old)
    // Rows that are alike to the letter are as good as one another. Without all of their cells they only seem to be.
    if (same.length > 1 && pairs.length < before.columns) return null
    if (twins.length === 1 && same.length === 1) return { row: same[0]! + 1, column }
    const hinted = hint ? same.find((i) => i + 1 === hint.row) : undefined
    return { row: (hinted ?? same[Math.min(twins.indexOf(own), same.length - 1)]!) + 1, column }
  }

  // It was changed itself: one of the rows there were not before.
  const left = new Map<string, number>()
  for (const key of old) left.set(key, (left.get(key) ?? 0) + 1)
  const fresh = now.flatMap((key, i) => {
    const count = left.get(key) ?? 0
    left.set(key, count - 1)
    return count > 0 ? [] : [i]
  })
  const cell = rawOf(before, at.row, at.column)
  const rated = fresh.flatMap((i) => {
    let equal = 0
    let alike = 0
    let lost = 0
    for (const [mine, theirs] of pairs) {
      const [was, is] = [rawOf(before, at.row, mine), rawOf(after, i + 1, theirs)]
      if (was === '') continue
      if (was === is) equal += 1
      else if (sharesWord(was, is)) alike += 1
      else lost += 1
    }
    // Nobody else touched the cell, and all around the row is as it was.
    const isInPlace = !isStrict && old.length === now.length && i === own && cell !== '' && cell === rawOf(after, i + 1, column)
    return lost === 0 || equal + alike > lost || isInPlace ? [{ row: i + 1, points: equal * 2 + alike - lost }] : []
  })
  const best = rated.filter(({ points }) => points === Math.max(...rated.map((one) => one.points)))
  const row = best.length === 1 ? best[0]!.row : best.find((one) => one.row === hint?.row)?.row
  return row === undefined ? null : { row, column }
}
