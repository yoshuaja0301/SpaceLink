/**
 * Two changes made to the same text, put together.
 *
 * Where only one side changed something, its version counts. Where both did,
 * or on lines that touch, nobody but the reader can say which: that place is a
 * conflict, unless both made the same of it.
 */
import { diffOf, splitLines, type Hunk } from './diff'
import { readBase } from '../bases/baseFile'
import { mergeCanvas } from '../canvas/merge'
import { mergeReview } from '../guardian/mergeReview'
import { extensionOf } from '../vault/paths'

export interface Conflict {
  ours: string
  theirs: string
  /** What both started from. */
  base: string
}

export type MergePiece = { text: string } | { conflict: Conflict }

export interface Merge {
  /** In the order of the text. Put together, they are all of it. */
  pieces: MergePiece[]
  /** How many of the pieces are conflicts. */
  conflicts: number
}

export function merge3(base: string, ours: string, theirs: string): Merge {
  if (ours === theirs || theirs === base) return whole(ours)
  if (ours === base) return whole(theirs)

  const lines = splitLines(base)
  const mine = diffOf(lines, splitLines(ours))
  const other = diffOf(lines, splitLines(theirs))
  const pieces: MergePiece[] = []
  let conflicts = 0
  let text = ''
  let at = 0
  let i = 0
  let j = 0
  while (i < mine.length || j < other.length) {
    const from = Math.min(mine[i]?.at ?? Infinity, other[j]?.at ?? Infinity)
    text += lines.slice(at, from).join('')
    // Everything that overlaps or touches is one place.
    let to = from
    const [firstMine, firstOther] = [i, j]
    for (;;) {
      if (i < mine.length && mine[i]!.at <= to) to = Math.max(to, endOf(mine[i++]!))
      else if (j < other.length && other[j]!.at <= to) to = Math.max(to, endOf(other[j++]!))
      else break
    }
    at = to
    const here = lines.slice(from, to)
    const left = rewritten(here, from, mine.slice(firstMine, i))
    const right = rewritten(here, from, other.slice(firstOther, j))
    if (j === firstOther || left === right) text += left
    else if (i === firstMine) text += right
    else {
      if (text !== '') pieces.push({ text })
      text = ''
      pieces.push({ conflict: { ours: left, theirs: right, base: here.join('') } })
      conflicts += 1
    }
  }
  text += lines.slice(at).join('')
  if (text !== '' || pieces.length === 0) pieces.push({ text })
  return { pieces, conflicts }
}

const whole = (text: string): Merge => ({ pieces: [{ text }], conflicts: 0 })

const endOf = (hunk: Hunk): number => hunk.at + hunk.removed.length

/** `lines`, which stand at `from` in the base, as the hunks leave them. */
function rewritten(lines: readonly string[], from: number, hunks: readonly Hunk[]): string {
  let out = ''
  let at = from
  for (const hunk of hunks) {
    out += lines.slice(at - from, hunk.at - from).join('') + hunk.added.join('')
    at = endOf(hunk)
  }
  return out + lines.slice(at - from).join('')
}

/**
 * The whole text. Of a conflict, `ours` is taken, or `theirs` for those whose
 * number is in `theirs`: the first conflict is 0.
 */
export function mergedText(merge: Merge, theirs: ReadonlySet<number> = new Set()): string {
  let conflict = 0
  return merge.pieces
    .map((piece) => ('text' in piece ? piece.text : theirs.has(conflict++) ? piece.conflict.theirs : piece.conflict.ours))
    .join('')
}

/**
 * `merge3` for the file at `path`. A canvas is one piece of JSON, and lines
 * from two sides can fit together and still be none; and two cards that have
 * nothing to do with each other stand on lines that touch. Where the lines do
 * not do, it is put together card by card. What was done to one card twice is
 * one conflict about the whole canvas, since no program could open a mix. A
 * base may be chosen place by place, as long as it can be read either way. The
 * review note is put together finding by finding.
 */
export function mergeFile(path: string, base: string, ours: string, theirs: string): Merge {
  const merge = mergeLines(base, ours, theirs)
  const extension = extensionOf(path)
  if (extension === 'canvas') {
    if (merge.conflicts === 0 && readsAsJson(mergedText(merge))) return merge
    const joined = mergeCanvas(base, theirs, ours)
    // `ours` again: all that `theirs` does was to a card somebody worked on since. That is a question, and not nothing.
    if (joined !== null && joined !== ours) return whole(joined)
  }
  if (extension === 'base' && everyChoiceReads(merge)) return merge
  if (extension === 'md' && merge.conflicts > 0) {
    const joined = mergeReview(base, ours, theirs)
    return joined === null ? merge : whole(joined)
  }
  if (extension !== 'canvas' && extension !== 'base') return merge
  return { pieces: [{ conflict: { ours, theirs, base } }], conflicts: 1 }
}

/**
 * Whether the base can be read when all places are taken from one side, and
 * from the other. A base is YAML, where a line that is fine by itself can be a
 * second key of the same name, or belong to another view.
 */
function everyChoiceReads(merge: Merge): boolean {
  const all = new Set(Array.from({ length: merge.conflicts }, (_, index) => index))
  return readBase(mergedText(merge)).ok && (merge.conflicts === 0 || readBase(mergedText(merge, all)).ok)
}

/**
 * `merge3`, but how the lines end is one thing of its own where each text ends
 * them all alike. Most programs write a file anew with `\n`: compared to the
 * letter every line of it was changed, and whatever somebody wrote in it
 * afterwards was one conflict with all of the note.
 */
function mergeLines(base: string, ours: string, theirs: string): Merge {
  const [first, mine, other] = [endingOf(base), endingOf(ours), endingOf(theirs)]
  if (first === null || mine === null || other === null) return merge3(base, ours, theirs)
  if (new Set([first, mine, other].filter((ending) => ending !== '')).size < 2) return merge3(base, ours, theirs)
  // The change that is taken back gave them another ending, or somebody did since, or nobody.
  const ending = first !== '' && other !== '' && other !== first ? other : mine || other
  const to = (text: string): string => text.replace(/\n/g, ending)
  const { pieces, conflicts } = merge3(plain(base), plain(ours), plain(theirs))
  return {
    conflicts,
    pieces: pieces.map((piece) => {
      if ('text' in piece) return { text: to(piece.text) }
      const { conflict } = piece
      return { conflict: { ours: to(conflict.ours), theirs: to(conflict.theirs), base: to(conflict.base) } }
    }),
  }
}

const plain = (text: string): string => text.replace(/\r\n?/g, '\n')

/** How all lines of a text end; `''` when it has no line that ends, null for a mix. */
function endingOf(text: string): string | null {
  const endings = new Set(text.match(/\r\n|\r|\n/g))
  return endings.size > 1 ? null : ([...endings][0] ?? '')
}

/** Whether a program can still open the file at `path` when it says `text`. */
export function opensAs(path: string, text: string): boolean {
  const extension = extensionOf(path)
  return extension === 'canvas' ? readsAsJson(text) : extension !== 'base' || readBase(text).ok
}

function readsAsJson(text: string): boolean {
  // An empty canvas is one a program has just made.
  if (text.trim() === '') return true
  try {
    JSON.parse(text.replace(/^\uFEFF/, ''))
    return true
  } catch {
    return false
  }
}

/**
 * The text in `bytes`, with its byte order mark, or null when they are not
 * text. A file that is not text is only ever put back whole.
 */
export function textIn(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}
