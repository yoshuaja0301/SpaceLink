/**
 * SpaceLink — the lines of a note as a source shows them: without the marks of
 * Markdown, and with what an answer rests on marked in them.
 */
import { BETWEEN } from '../core/ask/saved'
import { alike, fold } from '../core/ask/words'
import { findComments, getContext } from '../core/markdown/parse'
import type { FoundPassage, KeptSource, PartIs } from '../types'

export interface Piece {
  text: string
  isMarked: boolean
  /** Crossed out in the note: it does not hold any more. */
  isStruck?: true
}

export interface Line {
  /** Its number in the note, from 1. */
  line: number
  /** For a task what stands in its box: a blank while it is not done. */
  box?: string
  pieces: Piece[]
}

/** From and to, as places in a text. The end does not belong to it. */
type Range = readonly [number, number]

/** Text around what is marked, in characters, and all that is shown of a passage nobody quotes. */
const AROUND = 150
const SHOWN = 420

/** What only says how something looks, with what is to be left of it as the first group. A pair may go over lines, and not over an empty one. */
const MARKS: readonly RegExp[] = [
  /^[ \t]*#{1,6}[ \t]+()/gm,
  /^[ \t]*(?:>[ \t]?)+(?:\[![\w-]+\][+-]?[ \t]*)?()/gm,
  /^[ \t]*[-*+][ \t]+()/gm,
  // The line below the head of a table, and the bars at both ends of a row.
  /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$()/gm,
  /^[ \t]*\|[ \t]*()/gm,
  /[ \t]*\|[ \t]*$()/gm,
  /!?\[\[(?:[^\]|\n]*\|)?([^\]|\n]*)\]\]/g,
  /!?\[([^\]\n]*)\]\([^)\n]*\)/g,
  /<\/?[a-z][^>\n]*>()/gi,
  /\*\*(?=\S)((?:[^\n]|\n(?!\s*\n))+?)(?<=\S)\*\*/g,
  /(?<!\w)__(?=\S)((?:[^\n]|\n(?!\s*\n))+?)(?<=\S)__(?!\w)/g,
  /==(?=[^\s=])((?:[^=\n]|\n(?!\s*\n))+)(?<=\S)==/g,
  /(?<![\w*])\*(?=[^\s*])([^*\n]+)(?<=\S)\*(?![\w*])/g,
  /(?<![\w_])_(?=[^\s_])([^_\n]+)(?<=\S)_(?![\w_])/g,
  /[ \t]\^[\w-]+[ \t]*$()/gm,
]
const STRUCK = /~~(?=\S)((?:[^\n]|\n(?!\s*\n))+?)(?<=\S)~~/g
/** The same in HTML, whose signs go with all the others of it. */
const STRUCK_HTML = /<(s|del|strike)(?:\s[^>\n]*)?>(?:[^\n]|\n(?!\s*\n))*?<\/\1>/gi
const BOX = /^[ \t]*(?:>[ \t]?)*(?:[-*+]|\d{1,9}[.)])[ \t]+(\[(.)\][ \t]+)/gm
const HTML_COMMENT = /<!--[^]*?-->/g
const MATHS = /\$\$[^]*?\$\$|(?<![\\$\w])\$(?![\s$])(?:\\.|[^$\\\n])*?(?<!\s)\$(?![\w$])/g
const LIST = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/

/**
 * The text with every sign of its code and its maths put out of sight: `*` is a
 * mark in a sentence and times in a sum. `around`: what only says that something
 * is code, and stands beside it.
 */
function withoutCode(text: string): { plain: string; around: Range[] } {
  const around: Range[] = []
  const { mask } = getContext(text)
  const isCode = (at: number): boolean => mask[at] !== text[at]
  let fence = ''
  let [inList, isSetIn, wasEmpty] = [false, false, false]
  const lines = text.replace(/^([ \t>]*(?:[-*+][ \t]+)?)(`{3,}|~{3,})?.*$/gm, (line: string, before: string, sign: string | undefined, at: number) => {
    const isEmpty = line.trim() === ''
    isSetIn = fence === '' && !inList && /^(?: {4}|\t)/.test(line) && (wasEmpty || isSetIn)
    wasEmpty = isEmpty
    if (!isEmpty && !isSetIn) inList = LIST.test(line) || (inList && /^[ \t]/.test(line))
    if (sign !== undefined && (fence === '' ? isCode(at + before.length) : sign.startsWith(fence))) {
      fence = fence === '' ? sign : ''
      around.push([at, at + line.length])
    } else if (fence === '' && !isSetIn) return line
    return hidden(line)
  })
  const plain = lines
    .replace(/(`+)([^]*?[^`])\1(?!`)/g, (all: string, sign: string, _: string, at: number) => {
      if (!isCode(at)) return all
      around.push([at, at + sign.length], [at + all.length - sign.length, at + all.length])
      return hidden(all)
    })
    .replace(MATHS, hidden)
  return { plain, around }
}
/** As many signs that are neither letters nor marks. */
const hidden = (text: string): string => text.replace(/[^\n]/g, '\uFDD1')

const within = (ranges: readonly Range[], at: number): boolean => ranges.some(([from, to]) => at >= from && at < to)

/** Every remark in a text: from and to, and how many of its first and last signs say that it is one. */
const remarksIn = (text: string, plain: string): [start: number, end: number, begin: number, close: number][] => [
  ...findComments(text).map(([start, end]): [number, number, number, number] => [start, end, 2, 2]),
  ...[...plain.matchAll(HTML_COMMENT)].map(({ 0: all, index }): [number, number, number, number] => [index, index + all.length, 4, 3]),
]
const struckIn = (plain: string): Range[] =>
  [STRUCK, STRUCK_HTML].flatMap((how) => [...plain.matchAll(how)].map(({ 0: all, index }): Range => [index, index + all.length]))

/** The lines of `text` without their marks. Empty ones are left out. */
function linesOf(text: string, from: number, ranges: readonly Range[]): Line[] {
  const gone = new Uint8Array(text.length)
  const drop = (start: number, end: number): void => void gone.fill(1, start, end)
  const { plain, around } = withoutCode(text)
  for (const [start, end] of around) drop(start, end)
  for (const [start, end, begin, close] of remarksIn(text, plain)) {
    // Not for everybody who reads the note, unless the answer rests on it.
    if (ranges.some((range) => range[0] < end && range[1] > start)) {
      drop(start, start + begin)
      drop(end - close, end)
    } else drop(start, end)
  }
  const boxes = new Map<number, string>()
  for (const { 0: all, 1: box, 2: sign, index } of plain.matchAll(BOX)) {
    drop(index + all.length - box!.length, index + all.length)
    boxes.set(index, sign!)
  }
  const struck = struckIn(plain)
  for (const mark of [...MARKS, STRUCK]) {
    for (const { 0: all, 1: left = '', index } of plain.matchAll(mark)) {
      const start = left === '' ? all.length : all.indexOf(left)
      drop(index, index + start)
      drop(index + start + left.length, index + all.length)
    }
  }
  const lines: Line[] = []
  let at = 0
  text.split('\n').forEach((raw, row) => {
    const pieces: Piece[] = []
    const box = boxes.get(at)
    for (let i = 0; i < raw.length; i += 1, at += 1) {
      const isMarked = within(ranges, at)
      if (gone[at] === 1) continue
      const isStruck = within(struck, at)
      const last = pieces.at(-1)
      if (last?.isMarked === isMarked && (last.isStruck === true) === isStruck) last.text += raw[i]
      else pieces.push({ text: raw[i]!, isMarked, ...(isStruck && { isStruck }) })
    }
    at += 1
    if (pieces.some((piece) => piece.text.trim() !== '')) lines.push({ line: from + row, ...(box !== undefined && { box }), pieces })
  })
  return lines
}

/** Where a part of a quote stands: nearest to the place `near`, which is on the line it was found on, or else after the part before it. */
function placeOf(text: string, part: string, near: number | undefined, after: number): number {
  if (near === undefined) {
    const next = text.indexOf(part, after)
    return next === -1 ? text.indexOf(part) : next
  }
  const next = text.indexOf(part, near)
  const last = near === 0 ? -1 : text.lastIndexOf(part, near - 1)
  if (next === -1 || last === -1) return Math.max(next, last)
  const between = (start: number, end: number): number => text.slice(start, end).split('\n').length
  return between(last, near) <= between(near, next) ? last : next
}

/**
 * Where the quote stands in the text: in one piece, or in the parts that were
 * taken from it. Null when it does not. `lines` are those its parts were found
 * on, counted from 1 in this text: the same words can stand on several.
 */
function placesOf(text: string, quote: string, lines: readonly number[]): Range[] | null {
  const starts = [0]
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1)
  const near = (nth: number): number | undefined => (lines[nth] === undefined || lines[nth] < 1 ? undefined : starts[lines[nth] - 1])
  const whole = placeOf(text, quote, near(0), 0)
  if (whole !== -1) return [[whole, whole + quote.length]]
  const places: Range[] = []
  for (const [nth, part] of quote.split(BETWEEN).entries()) {
    if (part.trim() === '') continue
    const at = placeOf(text, part, near(nth), places.at(-1)?.[1] ?? 0)
    if (at === -1) return null
    places.push([at, at + part.length])
  }
  return places.length > 0 ? places : null
}

/** The heading that `line` stands under in a passage that begins at line `from`; undefined when none is in it. */
export function headingOver(text: string, from: number, line: number): string | undefined {
  const over = text.split('\n').slice(0, line - from + 1)
  const heading = over.findLast((one) => /^#{1,6}[ \t]/.test(one))
  return heading && linesOf(heading, 1, [])[0]?.pieces.map(({ text: piece }) => piece).join('').trim()
}

/** The headings of a passage for one of its lines: it can go over several, and one is told the last above what counts. */
export function headingsFor({ text, from, headings }: Pick<FoundPassage, 'text' | 'from' | 'headings'>, line: number): string[] {
  const over = headingOver(text, from, line)
  return over === undefined || headings.includes(over) ? headings : [...headings, over]
}

/** So many characters of the pieces, at a word: the last of them, or the first. */
function cutAt(pieces: readonly Piece[], room: number, isEnd: boolean): Piece[] {
  if (pieces.reduce((sum, { text }) => sum + text.length, 0) <= room) return [...pieces]
  const kept: Piece[] = []
  let left = room
  for (const { text, ...how } of isEnd ? [...pieces].reverse() : pieces) {
    const isLong = text.length > left
    const words = !isLong ? text : isEnd ? `… ${text.slice(-left).replace(/^\S*\s+/, '')}` : `${text.slice(0, left).replace(/\s+\S*$/, '')} …`
    kept.push({ text: words, ...how })
    left -= text.length
    if (left <= 0) break
  }
  return isEnd ? kept.reverse() : kept
}

/** A long line begins and ends near what is marked in it. */
function shorten({ pieces, ...line }: Line): Line {
  const first = pieces.findIndex(({ isMarked }) => isMarked)
  const last = pieces.findLastIndex(({ isMarked }) => isMarked)
  if (first === -1) return { ...line, pieces }
  const before = cutAt(pieces.slice(0, first), AROUND, true)
  const after = cutAt(pieces.slice(last + 1), AROUND, false)
  return { ...line, pieces: [...before, ...pieces.slice(first, last + 1), ...after] }
}

/** As the server reads a note, whose lines and letters a quote is told in. */
const asRead = (text: string): string => text.normalize('NFC').replace(/\r/g, '')

/**
 * The lines `from` and after, with the quote marked in them: whole lines, but
 * for very long ones. Null when it is not there. `on`: the lines of the note
 * its parts were found on.
 */
export function quotedLines(text: string, from: number, quote: string, on: readonly number[] = []): Line[] | null {
  const plain = asRead(text)
  const places = placesOf(plain, asRead(quote), on.map((line) => line - from + 1))
  if (!places) return null
  return linesOf(plain, from, places)
    .filter(({ pieces }) => pieces.some(({ isMarked }) => isMarked))
    .map(shorten)
}

/** What a sign in the box of a task says of it, where it does not say that it is done. */
const NOT_DONE: Readonly<Record<string, PartIs>> = { ' ': 'open', '/': 'open', '-': 'cancelled' }

/** Where a task ends that begins at `start`: what is set in below it goes on from it, unless it begins something of its own. */
function endOfTask(text: string, start: number): number {
  for (let end = text.indexOf('\n', start); ; end = text.indexOf('\n', end + 1)) {
    if (end === -1) return text.length
    if (!/^[ \t]+(?![-*+][ \t]|\d{1,9}[.)][ \t])[^\s>|#]/.test(text.slice(end + 1, end + 200))) return end
  }
}

/** What is to be known of the parts of a quote besides their words: the lines they were found `on`, and what the note does with them. */
export function partsOf(text: string, from: number, quote: string, on: readonly number[]): NonNullable<KeptSource['parts']> {
  const read = asRead(text)
  const places = placesOf(read, asRead(quote), on.map((line) => line - from + 1)) ?? []
  const { plain } = withoutCode(read)
  const [remarks, struck] = [remarksIn(read, plain), struckIn(plain)]
  const tasks = [...plain.matchAll(BOX)].map(({ 2: sign, index }) => ({ is: NOT_DONE[sign!], start: index, end: endOfTask(read, index) }))
  const partIs = ([from, to]: Range): { is?: PartIs; some?: true } => {
    type Ranges = readonly (readonly [number, number, ...number[]])[]
    const isIn = (ranges: Ranges): boolean => ranges.some(([start, end]) => start <= from && to <= end)
    const holds = (ranges: Ranges): boolean => ranges.some(([start, end]) => start < to && end > from)
    if (isIn(remarks)) return { is: 'remark' }
    if (isIn(struck)) return { is: 'struck' }
    if (holds(remarks)) return { is: 'remark', some: true }
    const its = tasks.flatMap(({ is, start, end }) => (is !== undefined && start < to && end > from ? [is] : []))
    if (its.length > 0) return { is: its.find((is) => is === 'open') ?? its[0]! }
    return holds(struck) ? { is: 'struck', some: true } : {}
  }
  return on.map((line, nth) => ({ line, ...(places[nth] && partIs(places[nth])) }))
}

/** The part of a passage that fits what is asked best, with the words that do marked. */
export function fittingLines(text: string, from: number, wants: readonly string[]): Line[] {
  const plain = asRead(text)
  const fits = (word: string): boolean => wants.some((want) => alike(want, fold(word)) >= 0.7)
  const places = [...plain.matchAll(/[\p{L}\p{N}]+/gu)].flatMap(({ 0: word, index }): Range[] => (fits(word) ? [[index, index + word.length]] : []))
  const lines = linesOf(plain, from, places)
  const hits = lines.map(({ pieces }) => pieces.filter(({ isMarked }) => isMarked).length)
  const best = hits.indexOf(Math.max(...hits))
  const shown: Line[] = []
  let room = SHOWN
  // With the line before it, which often says what it is about.
  for (const { pieces, ...line } of lines.slice(Math.max(0, best - 1))) {
    if (room <= 0) break
    const kept: Piece[] = []
    for (const { text: piece, ...how } of pieces) {
      if (room <= 0) break
      kept.push({ text: piece.length > room ? `${piece.slice(0, room).replace(/\s+\S*$/, '')} …` : piece, ...how })
      room -= piece.length
    }
    shown.push({ ...line, pieces: kept })
  }
  return shown
}
