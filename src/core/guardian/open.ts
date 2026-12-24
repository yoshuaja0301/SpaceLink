/**
 * What the last talk about something left open.
 *
 * The AI apps end what they save of a conversation with what is still to do, and
 * nobody ticks that off when it is done later. So only the last list of the
 * newest note of a title counts, and nothing is said about what a later note, or
 * a task, speaks of: whoever knows more about it is there already.
 */
import type { Note } from '../../types'
import { comparePaths } from '../vault/paths'
import { plain, quoteOf, trimmedOf, wordsOf, type Block } from './blocks'
import { datesIn, dayAt, dayNumber, isoDay, type Day } from './dates'
import { saysOver } from './past'
import { meaning } from './words'

const LABELS =
  'still open|open|open (?:points|items|issues|questions|tasks)|not done(?: yet)?|not yet done|unfinished|remaining|left to do|next|next steps?|' +
  'to ?dos?|follow[- ]ups?|masih terbuka|belum selesai|belum dikerjakan|yang belum(?: selesai| dikerjakan)?|yang masih terbuka|sisa(?: pekerjaan)?|' +
  'langkah (?:berikutnya|selanjutnya)|selanjutnya|berikutnya|tindak lanjut|perlu ditindaklanjuti'
const LABEL = new RegExp(`^(?:${LABELS})$`, 'i')
const LABELLED = new RegExp(String.raw`^(?:${LABELS})\s*[:：]\s*(.*)$`, 'isu')
const FOR_NOW = String.raw`for (?:now|today|tonight|the moment)|at the moment|right now|so far|yet|(?:untuk )?(?:hari ini|sekarang|sementara|saat ini)`
const NOTHING = new RegExp(
  String.raw`^(?:nothing(?: (?:left|open|else|more|urgent|new|pending|special|to (?:do|report)|${FOR_NOW}))*|none(?: (?:left|needed|${FOR_NOW}))*|no|` +
    String.raw`no open (?:items|points|issues|questions|tasks)|n\/?a|all done|everything (?:is )?done|-+|–|—|` +
    String.raw`(?:tidak|tak|belum|ga|gak|nggak|enggak) ada(?: (?:lagi|apa[- ]apa|yang \p{L}+|${FOR_NOW}))*|nihil|kosong|` +
    String.raw`semua(?:nya)? (?:sudah )?(?:selesai|beres)|selesai|sudah selesai semua|see you(?: \p{L}+){0,3}|sampai (?:jumpa|ketemu|bertemu)(?: \p{L}+){0,3})[.!]*$`,
  'iu',
)

/** `nothing, all booked`. Not `no, ask first`, and not `nothing but the DNS`. */
function isNothing(text: string): boolean {
  // `Me: nothing` in a list of who does what.
  if (NOTHING.test(text.replace(/^\p{L}{1,20}(?: \p{L}{1,20})?: /u, ''))) return true
  const [first, ...rest] = text.split(/\s*[,;(]\s*|\s+[–—-]\s+/)
  return first!.length > 2 && rest.length > 0 && NOTHING.test(first!) && !/\b(?:but|except|only|tapi|tetapi|kecuali|hanya|cuma|tinggal)\b/i.test(text)
}

/** A part of a saved conversation: `## 14:05, Claude`. */
const PART = /^\d\d:\d\d(?:\D|$)/

export interface OpenItem {
  line: number
  text: string
  quote: string
  /** Its words that carry a meaning, shortened to compare. */
  words: string[]
}

export interface Talk {
  note: Note
  day: Day
  /** The name without its date, in small letters. */
  title: string
  items: OpenItem[]
  /** What each of its lines is about, apart from the open ones. */
  said: ReadonlySet<string>[]
}

/** The most that is taken from one conversation. */
const MOST = 10
/** Lines of one note that are looked at for a later word on something. */
const LINES = 400

export function talkOf(note: Note, blocks: readonly Block[]): Talk {
  const day = isoDay(note.name) ?? isoDay(String(note.parsed.frontmatter.date ?? '')) ?? dayAt(note.mtime)
  const title = note.name.replace(/^\d{4}-\d\d-\d\d\s*/, '').toLowerCase()
  const open = lastOpen(blocks)
  const items: OpenItem[] = []
  for (const [nth, block] of open.entries()) {
    const text = trimmedOf(plain(block.said), '.; ')
    const words = wordsOf(text)
    if (nth >= LINES || items.length >= MOST || words.length === 0 || isNothing(text) || saysDone(text)) continue
    items.push({ line: block.line, text: quoteOf(text), quote: quoteOf(block.said), words: meaning(words) })
  }
  const listed = new Set(open.map(({ line }) => line))
  const others = blocks.filter(({ line, settled }) => settled || !listed.has(line)).slice(0, LINES)
  const said = others.map((block) => new Set(meaning(wordsOf(block.text.slice(0, 1000)))))
  // What a later part of the same note tells of is not open either.
  const last = open.at(-1)?.line ?? 0
  const later = said.filter((_words, nth) => others[nth]!.line > last)
  return { note, day, title, items: items.filter(({ words }) => !later.some((line) => isAbout(line, words))), said }
}

/** How many of the words of an item a line has to hold to be about it. */
const enoughOf = (words: readonly string[]): number => Math.max(2, Math.ceil(words.length * 0.75))
const isAbout = (line: ReadonlySet<string>, words: readonly string[]): boolean =>
  words.length > 1 && words.filter((word) => line.has(word)).length >= enoughOf(words)

/** The open lines of the last part that says anything about it, be it that there are none. */
function lastOpen(blocks: readonly Block[]): { line: number; said: string }[] {
  let end = blocks.length
  for (let start = end - 1; start >= 0; start -= 1) {
    if (start > 0 && !isPart(blocks[start]!)) continue
    const open = openIn(blocks.slice(start, end))
    if (open.length > 0) return open
    end = start
  }
  return []
}

const isPart = (block: Block): boolean => block.level === 2 && PART.test(block.text)

/** `Change the DNS (done)`. In the middle of a text the word says nothing. */
function saysDone(text: string): boolean {
  if (/[✅✔☑✓]/u.test(text)) return true
  return saysOver(wordsOf(/(?:[(,;–—-]\s*|\s)([^(),;–—-]{1,40})\)?$/u.exec(text)?.[1] ?? '').slice(-2))
}

/** What stands behind, or below, each word for "still open". */
function openIn(blocks: readonly Block[]): { line: number; said: string }[] {
  const found: { line: number; said: string }[] = []
  /** The heading, the label or the item that says so; what stands below it is open. */
  let under: Block | null = null
  for (const block of blocks) {
    const said = plain(block.text)
    const labelled = LABELLED.exec(said)
    if (block.kind === 'heading') {
      if (under?.kind === 'heading' && block.level > under.level) continue
      under = LABEL.test(said.replace(/\s*[:：]$/, '')) ? block : null
      continue
    }
    if (labelled || (LABEL.test(said) && /^(?:\*\*|__)/.test(block.text))) {
      under = block
      const rest = labelled?.[1]?.trim() ?? ''
      if (rest !== '' && !block.settled) found.push({ line: block.line, said: rest })
      continue
    }
    if (under === null) continue
    if (!isBelow(block, under)) {
      if (under.kind !== 'heading') under = null
      continue
    }
    // What is below an open item belongs to it.
    if (!block.settled && (block.parent === null || block.parent === under)) found.push({ line: block.line, said: block.text })
  }
  return found
}

function isBelow(block: Block, under: Block): boolean {
  if (under.kind === 'heading') return true
  for (let at: Block | null = block; at !== null; at = at.parent) if (at === under || at.label === under) return true
  return false
}

export interface StillOpen {
  talk: Talk
  item: OpenItem
}

/** A line another note says on a day, or a task: `day` null is a task, which counts whenever it was made. */
export interface Said {
  day: Day | null
  words: ReadonlySet<string>
}

export const saidBy = (day: Day | null, text: string): Said => ({ day, words: new Set(meaning(wordsOf(text.slice(0, 1000)))) })

/** From 3 days, so that nobody is told of yesterday, to half a year: then it was given up. */
const FROM = 3
const TO = 180
/** Of thousands of open lines the newest: more than these nobody looks at, and each is held against the others. */
const ITEMS = 300
const LINES_WITH_WORD = 2000

/** What is still open, the newest first, in steps. `others` is what else is known: memories, and the tasks there are. */
export function* stillOpen(talks: readonly Talk[], others: readonly Said[], now: number): Generator<undefined, StillOpen[]> {
  const today = dayNumber(dayAt(now))
  const newestFirst = [...talks].sort((a, b) => dayNumber(b.day) - dayNumber(a.day) || comparePaths(b.note.path, a.note.path))
  const newest = new Map<string, Talk>()
  for (const talk of newestFirst) if (!newest.has(talk.title)) newest.set(talk.title, talk)
  /** `Publish on 5 January 2027`: it is open because its day has not come. */
  const isForLater = (item: OpenItem): boolean => datesIn(item.text).some((date) => dayNumber(date) >= today)
  const wanted = [...newest.values()]
    .flatMap((talk) => {
      const age = today - dayNumber(talk.day)
      return age < FROM || age > TO ? [] : talk.items.map((item) => ({ talk, item }))
    })
    .filter(({ item }) => !isForLater(item))
    .slice(0, ITEMS)
  if (wanted.length === 0) return []

  // By word, or every item would be held against every line there is.
  yield
  const byWord = new Map<string, Said[]>()
  const asked = new Set(wanted.flatMap(({ item }) => item.words))
  const know = (said: Said): void => {
    for (const word of said.words) {
      if (!asked.has(word)) continue
      const lines = byWord.get(word)
      if (lines && lines.length < LINES_WITH_WORD) lines.push(said)
      else if (!lines) byWord.set(word, [said])
    }
  }
  for (const [nth, said] of others.entries()) {
    know(said)
    if (nth % 200 === 0) yield
  }
  for (const { day, said, items } of newestFirst) {
    yield
    for (const words of said) know({ day, words })
    // Said to be open once more: then the later one is shown.
    for (const { words } of items) know({ day, words: new Set(words) })
  }

  const isSettled = ({ talk, item }: StillOpen): boolean => {
    if (item.words.length < 2) return false
    const enough = enoughOf(item.words)
    const hits = new Map<Said, number>()
    for (const word of item.words) {
      for (const said of byWord.get(word) ?? []) {
        if (said.day !== null && dayNumber(said.day) <= dayNumber(talk.day)) continue
        const count = (hits.get(said) ?? 0) + 1
        if (count >= enough) return true
        hits.set(said, count)
      }
    }
    return false
  }

  const open: StillOpen[] = []
  for (const one of wanted) {
    if (!isSettled(one)) open.push(one)
    yield
  }
  return open
}
