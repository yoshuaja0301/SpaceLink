/**
 * What is different between two texts, line by line.
 *
 * Myers' algorithm in linear space ("An O(ND) Difference Algorithm and Its
 * Variations", 1986). Lines keep their endings, so that putting pieces of a
 * text together again gives every byte back: CRLF, a mix of both, or a last
 * line without an ending.
 */

/** Lines of the old text that were taken out, and those that stand there instead. */
export interface Hunk {
  /** Where in the old text, counted in lines from 0. */
  at: number
  /** Where in the new one. */
  to: number
  removed: string[]
  added: string[]
}

/** Beyond this many differing lines nobody reads a difference, and finding it takes seconds. */
export const MOST_DIFFERING_LINES = 20_000

const NEVER = 0x7fffffff

/** The lines of a text, each with its ending. None for an empty text. */
export function splitLines(text: string): string[] {
  const lines: string[] = []
  const ending = /\r\n|\r|\n/g
  let from = 0
  while (ending.test(text)) {
    lines.push(text.slice(from, ending.lastIndex))
    from = ending.lastIndex
  }
  if (from < text.length) lines.push(text.slice(from))
  return lines
}

export function diffLines(a: string, b: string): Hunk[] {
  return a === b ? [] : diffOf(splitLines(a), splitLines(b))
}

/** `diffLines` for texts that are in lines already. */
export function diffOf(a: readonly string[], b: readonly string[]): Hunk[] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }

  const keptA = new Uint8Array(a.length)
  const keptB = new Uint8Array(b.length)
  keptA.fill(1, 0, start).fill(1, endA)
  keptB.fill(1, 0, start).fill(1, endB)
  match(a, b, start, endA, endB, keptA, keptB)

  const hunks: Hunk[] = []
  let at = 0
  let to = 0
  while (at < a.length || to < b.length) {
    if (keptA[at] && keptB[to]) {
      at += 1
      to += 1
      continue
    }
    const from = { at, to }
    while (at < a.length && !keptA[at]) at += 1
    while (to < b.length && !keptB[to]) to += 1
    hunks.push({ ...from, removed: a.slice(from.at, at), added: b.slice(from.to, to) })
  }
  return hunks
}

/** Marks the lines both texts have, in the same order, from `start` to their ends. */
function match(
  a: readonly string[],
  b: readonly string[],
  start: number,
  endA: number,
  endB: number,
  keptA: Uint8Array,
  keptB: Uint8Array,
): void {
  // Numbers are compared faster than lines. And a line that only one of the
  // two has is changed whatever comes out, so it is left out of the search:
  // two texts with nothing in common are done at once.
  const inB = new Set(b.slice(start, endB))
  const numbers = new Map<string, number>()
  const atA: number[] = []
  const x: number[] = []
  for (let at = start; at < endA; at += 1) {
    const line = a[at]!
    if (!inB.has(line)) continue
    let number = numbers.get(line)
    if (number === undefined) numbers.set(line, (number = numbers.size))
    atA.push(at)
    x.push(number)
  }
  const atB: number[] = []
  const y: number[] = []
  for (let at = start; at < endB; at += 1) {
    const number = numbers.get(b[at]!)
    if (number === undefined) continue
    atB.push(at)
    y.push(number)
  }

  // Furthest reach on each diagonal, from the start and from the end.
  const size = x.length + y.length + 3
  const down = new Int32Array(size)
  const up = new Int32Array(size)
  const middle = y.length + 1

  /** A stretch still to be compared: x from, x to, y from, y to. */
  const todo: [number, number, number, number][] = [[0, x.length, 0, y.length]]
  for (let part = todo.pop(); part; part = todo.pop()) {
    let [xFrom, xTo, yFrom, yTo] = part
    while (xFrom < xTo && yFrom < yTo && x[xFrom] === y[yFrom]) {
      keptA[atA[xFrom++]!] = 1
      keptB[atB[yFrom++]!] = 1
    }
    while (xFrom < xTo && yFrom < yTo && x[xTo - 1] === y[yTo - 1]) {
      keptA[atA[--xTo]!] = 1
      keptB[atB[--yTo]!] = 1
    }
    if (xFrom === xTo || yFrom === yTo) continue
    const cut = middleOf(x, y, xFrom, xTo, yFrom, yTo, down, up, middle)
    // Only the first search can be over the limit: the rest look for less.
    if (!cut) return
    todo.push([cut[0], xTo, cut[1], yTo], [xFrom, cut[0], yFrom, cut[1]])
  }
}

/**
 * A point in the middle of a shortest way from one text to the other, found
 * by going from both ends until they meet. Null when that is further than
 * `MOST_DIFFERING_LINES`. The two stretches differ at both ends, so the point
 * is never one of the corners.
 */
function middleOf(
  x: readonly number[],
  y: readonly number[],
  xFrom: number,
  xTo: number,
  yFrom: number,
  yTo: number,
  down: Int32Array,
  up: Int32Array,
  middle: number,
): [number, number] | null {
  // A diagonal is x minus y. These two hold a corner each.
  const first = xFrom - yFrom
  const last = xTo - yTo
  const odd = ((last - first) & 1) !== 0
  // The diagonals there are, and those reached from either side.
  const lowest = xFrom - yTo
  const highest = xTo - yFrom
  let downFrom = first
  let downTo = first
  let upFrom = last
  let upTo = last
  down[middle + first] = xFrom
  up[middle + last] = xTo

  for (let steps = 1; steps <= MOST_DIFFERING_LINES / 2; steps += 1) {
    // One diagonal further out on each side, with something past it that is
    // never the better way; at the edge, back in.
    if (downFrom > lowest) down[middle + --downFrom - 1] = -1
    else downFrom += 1
    if (downTo < highest) down[middle + ++downTo + 1] = -1
    else downTo -= 1
    for (let k = downTo; k >= downFrom; k -= 2) {
      const below = down[middle + k - 1]!
      const above = down[middle + k + 1]!
      let i = below < above ? above : below + 1
      while (i < xTo && i - k < yTo && x[i] === y[i - k]) i += 1
      down[middle + k] = i
      if (odd && k >= upFrom && k <= upTo && up[middle + k]! <= i) return [i, i - k]
    }

    if (upFrom > lowest) up[middle + --upFrom - 1] = NEVER
    else upFrom += 1
    if (upTo < highest) up[middle + ++upTo + 1] = NEVER
    else upTo -= 1
    for (let k = upTo; k >= upFrom; k -= 2) {
      const below = up[middle + k - 1]!
      const above = up[middle + k + 1]!
      let i = below < above ? below : above - 1
      while (i > xFrom && i - k > yFrom && x[i - 1] === y[i - k - 1]) i -= 1
      up[middle + k] = i
      if (!odd && k >= downFrom && k <= downTo && i <= down[middle + k]!) return [i, i - k]
    }
  }
  return null
}

/** `base` with only the hunks whose place in the list is in `chosen`. `hunks` as `diffLines(base, …)` gave them. */
export function applyHunks(base: string, hunks: readonly Hunk[], chosen: ReadonlySet<number>): string {
  const lines = splitLines(base)
  let out = ''
  let at = 0
  hunks.forEach((hunk, index) => {
    if (!chosen.has(index)) return
    out += lines.slice(at, hunk.at).join('') + hunk.added.join('')
    at = hunk.at + hunk.removed.length
  })
  return out + lines.slice(at).join('')
}

/**
 * `text` with its lines ended as `like` ends them: a field on the screen makes
 * every ending `\n`, and so do most programs. A line `like` has too keeps the
 * ending it has there; any other gets the one most lines of `like` have.
 */
export function endedLike(like: string, text: string): string {
  const old = splitLines(like)
  const endings = old.map((line) => /\r?\n$|\r$/.exec(line)?.[0] ?? '')
  const times = (ending: string): number => endings.filter((one) => one === ending).length
  const usual = ['\n', '\r\n', '\r'].reduce((a, b) => (times(b) > times(a) ? b : a))
  const plain = (line: string): string => line.replace(/\r?\n$|\r$/, '\n')
  const lines = splitLines(text.replace(/\r\n?/g, '\n'))
  let out = ''
  let at = 0
  for (const hunk of diffOf(old.map(plain), lines)) {
    out += old.slice(at, hunk.at).join('') + hunk.added.map((line) => line.replace(/\n$/, usual)).join('')
    at = hunk.at + hunk.removed.length
  }
  return out + old.slice(at).join('')
}

/** `+12 −3`: how many lines came and went. */
export function countLines(hunks: readonly Hunk[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    added += hunk.added.length
    removed += hunk.removed.length
  }
  return { added, removed }
}
