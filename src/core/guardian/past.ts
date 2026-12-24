/**
 * What was promised for a day that has passed.
 *
 * A date in the past is the most ordinary thing in a note: most of them tell
 * what happened. So a date alone is never enough. There has to be a word that
 * makes a promise of it, and nothing around it may say that it was kept, moved,
 * or a story about the past to begin with. When in doubt nothing is said: a
 * missed one costs little, a list full of nonsense is not opened a second time.
 */
import type { Note } from '../../types'
import { dueIn, readDue } from '../tasks'
import { plain, quoteOf, wordsOf, type Block } from './blocks'
import { datesIn, dayNumber, isoDay, mayHoldDate, type Day, type Written } from './dates'
import { hasDateInName, isLogHeading } from './notes'
import { meaning } from './words'

export type PromiseKind = 'due' | 'valid' | 'planned' | 'review'

export interface Promised {
  kind: PromiseKind
  day: Day
  line: number
  quote: string
}

/** A phrase as whole words in a string that begins and ends with a space. */
const anyOf = (phrases: string): RegExp => new RegExp(` (?:${phrases.replaceAll(', ', '|')}) `)

/** Words that promise something by themselves, up to three words before the date. */
const PROMISES: readonly (readonly [PromiseKind, RegExp])[] = [
  ['review', anyOf('review on, review by, review again on, revisit on, tinjau lagi, tinjau ulang, ditinjau lagi, ditinjau ulang')],
  ['valid', anyOf(
    'expires, expire, expiring, valid until, valid till, valid through, valid to, berlaku sampai, berlaku hingga, ' +
      'berlaku s d, registered until, is paid until, terdaftar sampai, masa berlaku habis, masa berlakunya habis, habis masa berlaku, ' +
      'habis masa berlakunya, kedaluwarsa, kadaluwarsa, kadaluarsa, kedaluarsa')],
  ['due', anyOf(
    'due, deadline, no later than, renew by, tenggat, tenggatnya, batas waktu, batas waktunya, batas akhir, ' +
      'paling lambat, paling lambatnya, selambat lambatnya, jatuh tempo')],
  ['planned', anyOf('planned for, scheduled for, dijadwalkan, direncanakan')],
]

/** Words that do so only right before the date, and only when something is still to be done or holds until then. */
const LIMITS: Readonly<Record<string, PromiseKind>> = {
  until: 'valid', till: 'valid', sampai: 'valid', hingga: 'valid',
  by: 'due', before: 'due', sebelum: 'due',
}
const AHEAD =
  'must, need, needs, should, shall, will, please, remember, to be, has to, have to, send, pay, submit, finish, renew, reply, return, ' +
  'cancel, register, book, call, ask, check, confirm, order, give, decide, prepare, deliver, sign, apply, collect, hand in, make sure, ' +
  'eat, use, valid, free, offer, promo, discount, trial, open, available, on leave, away, ' +
  'harus, perlu, wajib, mohon, harap, tolong, akan, jangan lupa, kirim, kirimkan, bayar, dibayar, kumpulkan, dikumpulkan, selesaikan, ' +
  'diselesaikan, perpanjang, diperpanjang, daftar, balas, berlaku, diskon, gratis, garansi, buka, dibuka, cuti, tersedia'
/** An AI app goes on saying that the shop is closed. A person who wrote it down knows that it is open again. */
const CLOSED = 'closed, tutup'
const IS_AHEAD = anyOf(AHEAD)
const IS_AHEAD_IN_MEMORY = anyOf(`${AHEAD}, ${CLOSED}`)

/** Between such a word and the date these say nothing. */
const IS = new Set(['is', 'adalah', 'ialah', 'yaitu', 'on', 'pada'])
const FILLERS = new Set([
  ...IS,
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun',
  'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu', 'ahad', 'the', 'tanggal', 'tgl', 'hari',
])
/** `The marks of last term`: told of a time that is over. */
const LAST = / (?:last (?:week|month|quarter|term|semester|season|year)|(?:minggu|bulan|kuartal|triwulan|semester|musim|tahun) lalu) /
/** `due to` is a reason, `due diligence` a kind of work. */
const NO_PROMISE = anyOf('due to, due diligence, for example, e g, example, contoh, contohnya, misalnya')

/** Words that tell of something over, or of a day that was given up. */
const OVER = new Set([
  'was', 'were', 'did', 'done', 'had', 'went', 'ago', 'became', 'got',
  'sent', 'paid', 'finished', 'completed', 'submitted', 'delivered', 'signed', 'renewed', 'filed', 'returned', 'shipped',
  'extended', 'cancelled', 'canceled', 'missed', 'passed', 'met', 'moved', 'postponed', 'delayed', 'handed', 'kept', 'expired', 'accepted', 'serviced',
  'rejected', 'declined', 'resolved', 'fixed', 'reached', 'dropped', 'replaced', 'previously', 'formerly', 'originally', 'late',
  'sudah', 'telah', 'selesai', 'lunas', 'beres', 'terbayar', 'terkirim', 'tercapai', 'terpenuhi', 'terlewat', 'lewat', 'pernah',
  'batal', 'dibatalkan', 'ditunda', 'diundur', 'dimundurkan', 'dimajukan', 'semula', 'tadinya', 'awalnya', 'dulu', 'dulunya', 'dahulu',
  'sempat', 'kemarin', 'terlambat', 'lolos', 'ditolak',
])
/** `must be sent`, `belum selesai`, `harus sudah lunas`: what follows these has still to happen. */
const NOT_YET = new Set([
  'be', 'get', 'not', 'never', 'no', 'until', 'unless', 'when', 'once', 'if', 'must', 'should', 'cannot', 'yet',
  'belum', 'harus', 'wajib', 'perlu', 'akan', 'bila', 'kalau', 'jika', 'sampai', 'hingga', 'tidak', 'blm',
])
/** What ends a time something holds. That it was bought or paid does not. */
const VOID = new Set([
  'renewed', 'renews', 'extended', 'accepted', 'cancelled', 'canceled', 'expired', 'replaced', 'ended', 'moved', 'switched', 'previously', 'formerly', 'originally', 'ago',
  'batal', 'dibatalkan', 'diganti', 'pindah', 'dipindah', 'dipindahkan', 'semula', 'tadinya', 'awalnya', 'dulu', 'dulunya', 'dahulu', 'lewat', 'pernah',
])
/** `The old contract`, `kontrak lama`, `the first contract`: there is a new one. */
const OLD = new Set(['old', 'former', 'previous', 'first', 'lama', 'pertama', 'terdahulu', 'sebelumnya'])
const RENEWED = / (?:(?:sudah|telah|udah|sdh) (?:(?:saya|aku|kami|kita) )?(?:di)?(?:perpanjang|perbarui)|(?:di)?(?:perpanjang|perbarui) (?:secara )?otomatis|otomatis (?:di)?(?:perpanjang|perbarui)|new one|yang baru) /
const PAST_BE = new Set(['was', 'were', 'had', 'been'])
const TICKS = /[✅✔☑✓]/u

/** Whether words say that a thing is over: done, moved or told as past. */
export function saysOver(words: readonly string[]): boolean {
  return words.some((word, at) => OVER.has(word) && !words.slice(Math.max(0, at - 3), at).some((before) => NOT_YET.has(before)))
}

/** `agreed until`, `used by`: an English verb in the past. Those that also say how something is now are left out. */
const PAST_VERB = /^\p{L}{2,}ed$/u
const NOW = new Set([
  'need', 'closed', 'scheduled', 'planned', 'expected', 'required', 'limited', 'allowed', 'discounted', 'reserved', 'booked',
  'supposed', 'blocked', 'unsigned', 'unlimited', 'feed', 'speed', 'indeed', 'seed', 'proceed',
])
const isPastVerb = (word: string, before: string | undefined): boolean =>
  PAST_VERB.test(word) && !NOW.has(word) && !(before !== undefined && NOT_YET.has(before))

/** How far a sentence is looked at on either side of its date. */
const REACH = 300
/** Not after `Jan.` or `No.`: that is no end of a sentence. */
const END = /(?<!\b(?:\p{L}|jl|no|dr|mr|mrs|ms|pt|tgl|jan|feb|mar|apr|jun|jul|agu|aug|sep|sept|okt|oct|nov|des|dec))[.!?]\s/giu

interface Sentence {
  /** What it says before the date and after it. */
  before: string
  after: string
  /** The sentence after it: `Expires 1 May 2026. Renewed.` */
  next: string
  start: number
  end: number
}

function sentenceOf(text: string, date: Written): Sentence {
  const head = text.slice(Math.max(0, date.start - REACH), date.start)
  const tail = text.slice(date.end, date.end + REACH)
  let from = 0
  for (const end of head.matchAll(END)) from = end.index + end[0].length
  const [first, second] = [...tail.matchAll(END)]
  const stop = first === undefined ? tail.length : first.index
  return {
    before: head.slice(from), after: tail.slice(0, stop), next: tail.slice(stop, second?.index),
    start: date.start - head.length + from, end: date.end + stop,
  }
}

const spaced = (words: readonly string[]): string => ` ${words.join(' ')} `

/** Whether words say that what held for a time does so no more, or for longer. */
const isVoid = (words: readonly string[]): boolean => words.some((word) => VOID.has(word)) || RENEWED.test(spaced(words))

/** The kind of promise the last words make, with at most `gap` words after the ones that make it. */
function strongIn(words: readonly string[], gap: number): PromiseKind | null {
  const near = spaced(words.slice(-gap - 3))
  const found = PROMISES.find(([, phrase]) => {
    const at = phrase.exec(near)
    return at !== null && wordsOf(near.slice(at.index + at[0].length)).length <= gap
  })
  return found?.[0] ?? null
}

function kindOf({ before, after, next }: Sentence, isOpenBox: boolean, isMemory: boolean): PromiseKind | null {
  const ahead = wordsOf(before)
  const behind = wordsOf(after)
  const said = [...ahead, ...behind]
  // Each side by itself: in `must be in by 1 May (sent 3 April)` the `must` is not of what was sent.
  const isOver = saysOver(ahead) || saysOver(behind) || saysOver(wordsOf(next)) || TICKS.test(after)
  if (NO_PROMISE.test(spaced(ahead))) return null
  // `The deadline for the report is 1 May 2026` says it of the date, however long the name.
  const strong = strongIn(ahead, IS.has(ahead.at(-1) ?? '') ? 6 : 3)
  while (ahead.length > 0 && FILLERS.has(ahead.at(-1)!)) ahead.pop()
  if (strong === 'valid') {
    const isPast = ahead.slice(-6).some((word) => PAST_BE.has(word) || OLD.has(word))
    return isPast || isVoid([...said, ...wordsOf(next)]) ? null : 'valid'
  }
  if (isOver || LAST.test(spaced(said))) return null
  if (strong) return strong
  const limit = ahead.at(-1)
  if (limit === undefined || !Object.hasOwn(LIMITS, limit)) return null
  const rest = [...ahead.slice(0, -1), ...behind]
  if (!isOpenBox && !(isMemory ? IS_AHEAD_IN_MEMORY : IS_AHEAD).test(spaced(rest))) return null
  // From a day until another: a time that is over, not one that was promised.
  if (/\b(?:from|since|between|after|dari|sejak|mulai|setelah|sesudah)\b/i.test(before)) return null
  return rest.some((word, at) => isPastVerb(word, rest[at - 1])) ? null : LIMITS[limit]!
}

/** What a promise is about: its words without the dates, numbers and what marks a new one. */
const ABOUT_NEW = new Set(['new', 'newer', 'now', 'baru', 'sekarang', 'extended', 'moved', 'postponed', 'diperpanjang', 'diundur', 'menjadi', 'latest', 'terbaru', 'updated', 'extension', 'perpanjangan'])
const aboutOf = (text: string): string =>
  wordsOf(text).filter((word) => !/\d/.test(word) && !ABOUT_NEW.has(word)).slice(0, 8).join(' ')

const isNewDay = (text: string): boolean => wordsOf(text).some((word) => ABOUT_NEW.has(word))

/** All that makes a promise of a line, and says nothing of what it is about. */
const PROMISING = new RegExp(
  ` (?:${[...PROMISES.map(([, { source }]) => source.slice(4, -2)), ...Object.keys(LIMITS), ...FILLERS, AHEAD.replaceAll(', ', '|')].join('|')})(?= )`, 'g')
const subjectOf = (text: string): string[] => meaning(wordsOf(spaced(wordsOf(text)).replace(PROMISING, '')))

/** A line that tells of something over. */
interface Told {
  nth: number
  heading: Block | null
  isOver: boolean
  isVoid: boolean
  words: readonly string[]
}

/** The most lines that are looked at for a word that something is done, and the most that are kept. */
const LOOKED_AT = 2_000
const TOLD = 200

function toldAfter(blocks: readonly Block[], first: number): Told[] {
  const found: Told[] = []
  for (let nth = first; nth < Math.min(blocks.length, first + LOOKED_AT) && found.length < TOLD; nth += 1) {
    const { kind, text, heading } = blocks[nth]!
    if (kind === 'heading' || text.length > REACH) continue
    const words = wordsOf(plain(text.replace(REMEMBERED, '')))
    const [over, ended] = [saysOver(words), isVoid(words)]
    if (over || ended) found.push({ nth, heading, isOver: over, isVoid: ended, words: meaning(words) })
  }
  return found
}

/** Code, and what somebody else said in quotation marks: no promise of the note. */
const CODE = /(`+)[^`]*\1/g
const SAID = /"[^"]{0,300}"|“[^”]{0,300}”/g
/** `- 2026-12-23 (Claude): `, as the AI apps begin what they remember. */
const REMEMBERED = /^\d{4}-\d\d-\d\d \([^()]+\): /

/** The most that is taken from one note: a list of ten thousand lines is no list of promises. */
const MOST = 200

/**
 * What the lines of a note promise by a day, whether it has passed or not.
 * `isMemory`: an AI app will go on saying that a launch is planned for last week.
 * In a person's own notes a day that was planned has mostly just taken place.
 */
export function promisesOf(note: Note, blocks: readonly Block[], isMemory: boolean): Promised[] {
  // The notes of one day tell what was so on that day.
  if (hasDateInName(note.name)) return []
  const found: (Promised & { about: string; subject: string[]; nth: number; heading: Block | null })[] = []
  for (const [place, block] of blocks.entries()) {
    if (found.length >= MOST) break
    if (block.kind === 'heading' || block.settled || !mayHoldDate(block.text) || isLogHeading(block)) continue
    // A box with a due date has a rule of its own.
    if (block.box === 'open' && dueIn(block.text)) continue
    // The same length, so that every place in it stays.
    const blank = (part: string): string => (mayHoldDate(part) ? ' '.repeat(part.length) : part)
    const whole = block.text.replace(CODE, blank).replace(SAID, blank)
    const text = whole.replace(REMEMBERED, (head) => ' '.repeat(head.length))
    // A line that begins with a date is an entry of a log.
    if (isoDay(text) || datesIn(text.slice(0, 40))[0]?.start === 0) continue
    const dates = datesIn(text)
    let from = 0
    for (const [nth, date] of dates.entries()) {
      // One finding for a sentence.
      if (date.start < from || found.length >= MOST) continue
      const sentence = sentenceOf(text, date)
      const kind = kindOf(sentence, block.box === 'open', isMemory)
      if (kind === null || (kind === 'planned' && !isMemory)) continue
      // `Due 1 October, extended to 5 January`, in one sentence or two.
      const reach = isNewDay(sentence.next) ? date.end + REACH : sentence.end
      let isMoved = false
      for (let at = nth + 1; at < dates.length && dates[at]!.start < reach && !isMoved; at += 1) isMoved = dayNumber(dates[at]!) > dayNumber(date)
      if (isMoved) continue
      from = sentence.end
      const quote = quoteOf(block.text.slice(sentence.start, sentence.end).replace(REMEMBERED, ''))
      const about = aboutOf(text.slice(sentence.start, date.start))
      const subject = subjectOf(text.slice(Math.max(sentence.start, 0), date.start))
      const day = { year: date.year, month: date.month, day: date.day }
      found.push({ kind, day, line: lineOf(block, date), quote, about, subject, nth: place, heading: block.heading })
    }
  }
  // One that has a later day under the same heading is settled by that.
  const last = new Map<Block | null, Map<string, number>>()
  for (const { about, day, heading } of found) {
    const days = last.get(heading) ?? new Map<string, number>()
    last.set(heading, days.set(about, Math.max(days.get(about) ?? 0, dayNumber(day))))
  }
  // An AI app adds a line for what was done, and leaves the one that asked for it.
  const told = found.length > 0 ? toldAfter(blocks, found[0]!.nth + 1) : []
  const isDone = ({ kind, subject, nth, heading }: (typeof found)[number]): boolean =>
    told.some((one) =>
      one.nth > nth && one.heading === heading && (kind === 'valid' ? one.isVoid : one.isOver) &&
      (subject.length > 1 || subject[0] === one.words[0]) && subject.length > 0 && subject.every((word) => one.words.includes(word)))
  return found.filter((one) => last.get(one.heading)!.get(one.about) === dayNumber(one.day) && !isDone(one))
}

/** The line of a block a date begins on. */
function lineOf(block: Block, date: Written): number {
  let left = date.start
  let nth = 0
  while (nth < block.lines.length - 1 && left > block.lines[nth]!.length) {
    left -= block.lines[nth]!.length + 1
    nth += 1
  }
  return block.line + nth
}

const KEYS: Readonly<Record<string, PromiseKind>> = {
  expires: 'valid', valid_until: 'valid', berlaku_sampai: 'valid', kedaluwarsa: 'valid',
  deadline: 'due', tenggat: 'due', jatuh_tempo: 'due', review: 'review',
}

/** The same in the properties. */
export function propertyPromises(note: Note): Promised[] {
  const { frontmatter, frontmatterRaw } = note.parsed
  if (frontmatterRaw === '') return []
  const found: Promised[] = []
  for (const [name, value] of Object.entries(frontmatter)) {
    const key = name.toLowerCase().replace(/[\s-]+/g, '_')
    if (!Object.hasOwn(KEYS, key) || typeof value !== 'string') continue
    const date = readDue(value)
    if (!date) continue
    const lines = frontmatterRaw.split('\n')
    const at = lines.findIndex((line) => line.replace(/^["']/, '').startsWith(name))
    found.push({ kind: KEYS[key]!, day: isoDay(date.date)!, line: Math.max(at, 0) + 2, quote: quoteOf(`${name}: ${value}`) })
  }
  return found
}
