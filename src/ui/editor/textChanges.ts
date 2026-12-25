/**
 * The changes that turn one version of a note into another, each as small as it
 * can be, so that whatever lies between two of them is left alone.
 *
 * A note changed elsewhere rarely changed in one place: a sync of the front
 * matter's date and a paragraph at the end, or two links rewritten by a rename.
 * Replaced as one stretch from the first difference to the last, the line the
 * reader was typing in went with it — the caret jumped to the end of the
 * stretch, and undo no longer knew what they had just typed.
 */

export interface TextChange {
  from: number
  to: number
  insert: string
}

/**
 * How many tokens may differ before the search is given up on, and the stretch
 * replaced whole. The work grows with its square; a note that differs in more
 * places than this was rewritten, not edited.
 */
const MOST_EDITS = 400

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff

/** The one change that turns `from` into `to`: everything between their common start and end. */
function stretch(from: string, to: string): TextChange {
  const most = Math.min(from.length, to.length)
  let start = 0
  while (start < most && from.charCodeAt(start) === to.charCodeAt(start)) start += 1
  // Never between the two halves of an emoji or any other surrogate pair.
  if (start > 0 && isHighSurrogate(from.charCodeAt(start - 1))) start -= 1
  let end = 0
  while (end < most - start && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)) end += 1
  if (end > 0 && isLowSurrogate(from.charCodeAt(from.length - end))) end -= 1
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) }
}

/** Runs of tokens to replace: `[aFrom, aTo)` of the old by `[bFrom, bTo)` of the new. */
type Run = [aFrom: number, aTo: number, bFrom: number, bTo: number]

/**
 * The shortest way from `a` to `b` (Myers), as runs in order, or `null` when it
 * takes more than `MOST_EDITS` tokens put in or taken out.
 */
export function runs(a: readonly string[], b: readonly string[]): Run[] | null {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1
  const n = a.length - head - tail
  const m = b.length - head - tail
  if (n === 0 && m === 0) return []
  if (n === 0 || m === 0) return [[head, head + n, head, head + m]]

  // `reach[k + offset]`: how far into `a` one gets on diagonal k with `d` edits.
  const limit = Math.min(n + m, MOST_EDITS)
  const offset = limit + 1
  const reach = new Int32Array(2 * limit + 3)
  const steps: Int32Array[] = []
  let found = false
  for (let d = 0; d <= limit && !found; d += 1) {
    steps.push(reach.slice(offset - d - 1, offset + d + 2))
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && reach[offset + k - 1]! < reach[offset + k + 1]!)
      let x = down ? reach[offset + k + 1]! : reach[offset + k - 1]! + 1
      while (x < n && x - k < m && a[head + x] === b[head + x - k]) x += 1
      reach[offset + k] = x
      if (x >= n && x - k >= m) {
        found = true
        break
      }
    }
  }
  if (!found) return null

  // Back along the way taken, joining edits with nothing kept between them.
  const result: Run[] = []
  let x = n
  let y = m
  for (let d = steps.length - 1; d > 0; d -= 1) {
    const before = steps[d]!
    const at = (k: number): number => before[k + d + 1]!
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const fromX = down ? at(k + 1) : at(k - 1)
    const fromY = fromX - (down ? k + 1 : k - 1)
    const toX = down ? fromX : fromX + 1
    const toY = down ? fromY + 1 : fromY
    const next = result[0]
    if (next && next[0] === head + toX && next[2] === head + toY) {
      next[0] = head + fromX
      next[2] = head + fromY
    } else {
      result.unshift([head + fromX, head + toX, head + fromY, head + toY])
    }
    x = fromX
    y = fromY
  }
  return result
}

/** Where each token starts, and where the last one ends. */
function offsets(tokens: readonly string[]): number[] {
  const starts = [0]
  for (const token of tokens) starts.push(starts[starts.length - 1]! + token.length)
  return starts
}

/** Lines, each with its line break. */
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

/** Words, runs of blanks, and everything else a character at a time. */
const words = (text: string): string[] => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? []

function compare(from: string, to: string, split: (text: string) => string[], refine: (from: string, to: string) => TextChange[]): TextChange[] {
  const a = split(from)
  const b = split(to)
  const found = runs(a, b)
  if (!found) return [stretch(from, to)]
  const atA = offsets(a)
  const atB = offsets(b)
  return found.flatMap(([aFrom, aTo, bFrom, bTo]) => {
    const start = atA[aFrom]!
    return refine(from.slice(start, atA[aTo]!), to.slice(atB[bFrom]!, atB[bTo]!)).map((change) => ({
      from: start + change.from,
      to: start + change.to,
      insert: change.insert,
    }))
  })
}

/** The changes that turn `from` into `to`, in order and apart: by line, then by word within the lines that differ. */
export function textChanges(from: string, to: string): TextChange[] {
  if (from === to) return []
  return compare(from, to, lines, (oldLines, newLines) =>
    compare(oldLines, newLines, words, (oldWords, newWords) => [stretch(oldWords, newWords)]),
  )
}
