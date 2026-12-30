/**
 * From what was found to what a model is sent: the best notes are told with
 * what stands around the place, and passages that touch become one.
 */
import type { AskRequest, Found, FoundPassage, KeptSource, Note, NotePath, PassagePair } from '../../types'
import { questionOf } from '../aiApps'
import { isSource, MOST_PASSAGES } from './find'
import type { Asked } from './find'
import { cutPassages, headingsAt } from './passages'
import { tokens } from './words'

export interface GrowInput extends Asked {
  found: Found
  notes: ReadonlyMap<NotePath, Note>
  /** The sources of the last answer in the conversation. Up to four of them come after what was found, and take the places of what fits least. None from outside the folder that is asked about. */
  last?: readonly KeptSource[]
  /** How many tokens there are for passages; 6,000 when left out. */
  room?: number
}

/** What is to be sent. The numbers in the pairs are places in this list, from 1. */
export interface Grown {
  passages: FoundPassage[]
  replaced: PassagePair[]
  disagree: PassagePair[]
}

/** The most characters the three best notes are told with. */
export const NEAR = 2400
const BEST_NOTES = 3
/** How many sources of the last answer come along: *And when?* is about those. */
const MOST_OF_LAST = 4
const ROOM = 6000
/** What stands around each passage: its number, the name of the note, the day. */
const AROUND = 20

/** One passage on its way. `sides` are the numbers it had among those that were found. */
interface Part {
  passage: FoundPassage
  sides: number[]
}

export function growPassages({ found, notes, last = [], room = ROOM, ...about }: GrowInput): Grown {
  const pairs = [...found.replaced, ...found.disagree]
  const told = tellerOf(notes)
  /** Two that say something else have to stay two, or nobody could be told which is which. */
  const isPair = (a: Part, b: Part): boolean =>
    pairs.some(([x, y]) => (a.sides.includes(x) && b.sides.includes(y)) || (a.sides.includes(y) && b.sides.includes(x)))

  const parts: Part[] = found.passages.flatMap((passage, nth) => (notes.has(passage.path) ? [{ passage, sides: [nth + 1] }] : []))
  const best = [...new Set(parts.map(({ passage }) => passage.path))].slice(0, BEST_NOTES)
  for (const part of parts) {
    if (!best.includes(part.passage.path)) continue
    const others = parts.filter((other) => other.passage.path === part.passage.path && isPair(part, other))
    part.passage = grow(part.passage, told, others.map((other) => other.passage))
  }

  const joined: Part[] = []
  for (const part of parts) {
    let whole = part
    for (;;) {
      const at = joined.findIndex((other) => touches(whole.passage, other.passage) && !isPair(whole, other))
      if (at === -1) break
      // It goes to where the better one is, and may touch a further one now.
      const other = joined[at]!
      whole = { passage: join(other.passage, whole.passage, told), sides: [...other.sides, ...whole.sides] }
      if (joined.some((third, nth) => nth !== at && touches(whole.passage, third.passage) && !isPair(whole, third))) {
        joined.splice(at, 1)
        continue
      }
      joined[at] = whole
      break
    }
    if (!joined.includes(whole)) joined.push(whole)
  }

  // Whoever asks is told how many go at most, and it is no more when the last answer brings its own. One of a pair is
  // kept as long as there is another: without the other one nobody could tell that it was replaced.
  const before = sourcesOf(last, notes, about)
  const isNew = ({ path, from, to }: FoundPassage): boolean =>
    !joined.some(({ passage }) => passage.path === path && passage.from <= from && passage.to >= to)
  const isPaired = ({ sides }: Part): boolean => pairs.some((pair) => sides.some((side) => pair.includes(side)))
  while (joined.length + before.filter(isNew).length > MOST_PASSAGES) {
    const least = joined.findLastIndex((part) => !isPaired(part))
    joined.splice(least > 0 ? least : -1, 1)
  }
  joined.push(...before.filter(isNew).map((passage): Part => ({ passage, sides: [] })))

  // What does not fit is left out, and a smaller one behind it may still go. The first one always does: it is cut where it is read.
  let used = 0
  const kept = joined.filter(({ passage }, nth) => {
    const size = tokens(passage.text) + tokens(passage.path) + AROUND
    if (nth > 0 && used + size > room) return false
    used += size
    return true
  })
  const numbers = new Map(kept.flatMap(({ sides }, nth) => sides.map((side): [number, number] => [side, nth + 1])))
  return {
    passages: kept.map(({ passage }) => passage),
    replaced: counted(found.replaced, numbers),
    disagree: counted(found.disagree, numbers),
  }
}

/** The pairs under other numbers. One of which a side is gone is none, nor one whose sides are one passage now. */
function counted(pairs: readonly PassagePair[], numbers: ReadonlyMap<number, number>): PassagePair[] {
  const seen = new Set<string>()
  return pairs.flatMap(([one, other]): PassagePair[] => {
    const [a, b] = [numbers.get(one), numbers.get(other)]
    if (a === undefined || b === undefined || a === b || seen.has(`${a} ${b}`)) return []
    seen.add(`${a} ${b}`)
    return [[a, b]]
  })
}

const touches = (a: FoundPassage, b: FoundPassage): boolean => a.path === b.path && a.from <= b.to + 1 && b.from <= a.to + 1

/** Tells other lines of the note a passage is of. */
interface Teller {
  linesOf: (path: NotePath) => { lines: readonly string[]; first: number }
  tell: (passage: FoundPassage, from: number, to: number) => FoundPassage
}

/** Each note is parted into its lines once, however many of its passages there are. */
function tellerOf(notes: ReadonlyMap<NotePath, Note>): Teller {
  const known = new Map<NotePath, ReturnType<Teller['linesOf']>>()
  const linesOf: Teller['linesOf'] = (path) => {
    let one = known.get(path)
    if (!one) {
      const { content, parsed } = notes.get(path)!
      // The first line that is no property.
      one = { lines: content.split('\n'), first: content.slice(0, parsed.bodyOffset).split('\n').length }
      known.set(path, one)
    }
    return one
  }
  return {
    linesOf,
    tell: (passage, from, to) => {
      const { lines } = linesOf(passage.path)
      while (from < to && lines[from - 1]!.trim() === '') from += 1
      while (to > from && lines[to - 1]!.trim() === '') to -= 1
      if (from === passage.from && to === passage.to) return passage
      const { headings } = notes.get(passage.path)!.parsed
      return { ...passage, from, to, headings: headingsAt(from, headings), text: lines.slice(from - 1, to).join('\n') }
    },
  }
}

const join = (a: FoundPassage, b: FoundPassage, { tell }: Teller): FoundPassage => tell(a, Math.min(a.from, b.from), Math.max(a.to, b.to))

/** A passage with the lines around it, one above and one below in turn, but none of `others`. A short note is told whole. */
function grow(passage: FoundPassage, { linesOf, tell }: Teller, others: readonly FoundPassage[]): FoundPassage {
  const { lines, first } = linesOf(passage.path)
  const top = Math.max(first, ...others.filter(({ to }) => to < passage.from).map(({ to }) => to + 1))
  const bottom = Math.min(lines.length, ...others.filter(({ from }) => from > passage.to).map(({ from }) => from - 1))
  let { from, to } = passage
  let size = passage.text.length
  const takes = (line: number): boolean => {
    if (size + lines[line - 1]!.length + 1 > NEAR) return false
    size += lines[line - 1]!.length + 1
    return true
  }
  for (let more = true; more; ) {
    more = false
    if (from > top && takes(from - 1)) {
      from -= 1
      more = true
    }
    if (to < bottom && takes(to + 1)) {
      to += 1
      more = true
    }
  }
  return tell(passage, from, to)
}

/** The passages the last answer rests on, as far as they are still there and something is asked about their notes. */
function sourcesOf(last: readonly KeptSource[], notes: ReadonlyMap<NotePath, Note>, about: Asked): FoundPassage[] {
  const found: FoundPassage[] = []
  for (const { path, line, to, quote, day } of last) {
    if (found.length === MOST_OF_LAST) break
    const note = notes.get(path)
    if (!note || !isSource(note, about)) continue
    // By what it says: lines may have come before it since. A quote is in composed letters, whatever the note is in.
    const said = quote.split(' … ')[0]!
    const text = note.content.normalize('NFC')
    let at = line
    if (!text.split('\n').slice(line - 1, to).join('\n').includes(said)) {
      const there = text.indexOf(said)
      if (there === -1) continue
      at = text.slice(0, there).split('\n').length
    }
    const passage = cutPassages(note.content, note.parsed).find(({ from, to }) => from <= at && at <= to)
    if (!passage || found.some((one) => one.path === path && one.from === passage.from)) continue
    found.push({ path, ...passage, day, score: 0, as: 'match' })
  }
  return found
}

/* ------------------------------------------------------------------ *
 * The request
 * ------------------------------------------------------------------ */

/** A request, and what each of its numbers stands for: `passages[0]` is number 1. */
export interface Ready {
  request: AskRequest
  passages: FoundPassage[]
}

/** What a server takes in one request. */
const MOST_SENT = 24
const MOST_EARLIER = 4
const MOST_PAIRS = 12

/**
 * The request for a model. A passage of a note whose hash nobody could tell is
 * left out, and the pairs are counted anew. Null when none is left.
 */
export function askRequest(
  question: string,
  earlier: readonly string[],
  grown: Grown,
  hashes: ReadonlyMap<NotePath, string>,
): Ready | null {
  const passages: FoundPassage[] = []
  const numbers = new Map<number, number>()
  grown.passages.forEach((passage, nth) => {
    if (passages.length < MOST_SENT && hashes.has(passage.path)) numbers.set(nth + 1, passages.push(passage))
  })
  const asked = questionOf(question)
  if (passages.length === 0 || asked === '') return null
  return {
    passages,
    request: {
      question: asked,
      earlier: earlier.map(questionOf).filter((one) => one !== '').slice(-MOST_EARLIER),
      passages: passages.map(({ path, from, to }) => ({ path, hash: hashes.get(path)!, from, to })),
      replaced: counted(grown.replaced, numbers).slice(0, MOST_PAIRS),
      disagree: counted(grown.disagree, numbers).slice(0, MOST_PAIRS),
    },
  }
}
