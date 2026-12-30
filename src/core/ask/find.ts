/**
 * What the notes hold about a question: the passages that fit it best. It
 * finds, and never answers: no score tells whether the notes say it.
 *
 * Nothing is kept between two questions. What it takes to look anew is less
 * than what it takes to keep an index of ten thousand notes.
 */
import type { Found, FoundPassage, MeaningHit, Note, NotePath, PassagePair, VaultIndex } from '../../types'
import type { Finding, Place, Report } from '../guardian'
import { isoDay, type Day } from '../guardian/dates'
import { isReview, within } from '../guardian/notes'
import { memoryFolderIn } from './memory'
import { cutPassages, PASSAGE, type Passage } from './passages'
import { isAnswer } from './saved'
import { alike, asked, COMMON, fold, wordsOf } from './words'

export interface FindInput {
  question: string
  /** The question before it in the conversation: one with fewer than three words of its own is found together with that, and its own words count more. */
  before?: string
  notes: ReadonlyMap<NotePath, Note>
  /** Of these very notes. */
  index: VaultIndex
  /** Only notes in this folder; null or left out: all. */
  folder?: NotePath | null
  /** The folder of the templates, as the settings have it: what is in there is said of nothing. */
  templates?: NotePath
  /** ms since 1970: what was changed lately counts for a little more. */
  now: number
  /**
   * What search by meaning says about the question: to each of `searchesFor`,
   * joined with `bestOf`. Left out while it has not answered, or is off: then
   * words alone find. For a list that is shown at once, look without it first,
   * and once more when it has come.
   */
  meaning?: readonly MeaningHit[]
  /** Whether a text is the version of a note with that hash; see `VaultMeaning.holds`. A line of another version is not used. */
  holds?: (text: string, hash: string) => boolean
  /** What the guardian found last: it knows what replaced what. */
  report?: Report | null
}

/** The most passages, and the most of one note. */
export const MOST_PASSAGES = 12
export const MOST_OF_A_NOTE = 3
/** How many of them may be of notes that are linked with the best ones. */
const LINKED = 2
/** How many of the best notes count for that. */
const BEST_NOTES = 3

/** How much the words add to the meaning: `0.1 * words / (words + 6)`. */
const WORDS_WEIGHT = 0.1
const WORDS_HALF = 6
/** What the other passages of a note get less than the one the meaning is in. */
const BESIDE = 0.05
/** What a word of the question before counts, beside those of the one that is asked now. */
const BEFORE = 0.5
/**
 * Nothing comes close while no meaning is above the first and no passage has
 * more than that part of what was asked. Whoever is told so looks no further,
 * and no model is asked, so it is better said too seldom than wrongly: of 156
 * questions a note answers it is said of 2, and of 47 without an answer only of
 * 2. A model says itself that the notes do not say. Words alone cover less of
 * what they find, above all in another language, so for them less has to do.
 */
const FAR_MEANING = 0.18
const FAR_WORDS = 0.5
const FAR_WORDS_ALONE = 0.15

/** The longest text that is looked through in one go, and the longest whose words are counted. */
const LONG = 200_000
const COUNTED = 40_000
const DAY = 86_400_000

/** The words of a question that say what it is about; none in *And when?* */
const ownWords = (question: string): string[] => asked(question).filter((word) => !COMMON.has(word))

/**
 * What is looked for: the question, and the one before it when it says too
 * little by itself, like *And when?*
 */
export const searchedFor = (question: string, before?: string): string =>
  before && ownWords(question).length < 3 ? `${question}\n${before}` : question

/**
 * The texts search by meaning is asked for. A short question may go on from the
 * one before it or be about something else, and nobody can tell which: so it is
 * looked for both ways, unless it has no word of its own.
 */
export function searchesFor(question: string, before?: string): string[] {
  const whole = searchedFor(question, before)
  return whole === question || ownWords(question).length === 0 ? [whole] : [question, whole]
}

/** What search by meaning said to several texts, as one: each note where it fits best. */
export function bestOf(answers: readonly (readonly MeaningHit[])[]): MeaningHit[] {
  const best = new Map<NotePath, MeaningHit>()
  for (const hit of answers.flat()) if (hit.score > (best.get(hit.path)?.score ?? -Infinity)) best.set(hit.path, hit)
  return [...best.values()].sort((a, b) => b.score - a.score)
}

/* ------------------------------------------------------------------ *
 * Which notes
 * ------------------------------------------------------------------ */

/** Which notes a question is about; see `FindInput`. `memory`: where the AI apps keep theirs. */
export interface Asked {
  folder?: NotePath | null
  templates?: NotePath
  memory?: string
}

/** Whether something in a note is a source: it is where was asked, and is no template, no answer a model gave, nothing that only quotes other notes. */
export function isSource(note: Note, { folder = null, templates = 'Templates', memory = 'Memory' }: Asked): boolean {
  if (folder && within(note.path, folder) === null) return false
  if (/(?:^|\/)templates?\//i.test(note.path)) return false
  if (templates !== '' && within(note.path, templates) !== null) return false
  return !isAnswer(note) && !isReview(note, memory)
}

/**
 * Any word of a note that answers one of the question holds one of these. More
 * do as well, so it only tells which notes are worth cutting. For a text
 * without hyphens: a word may be there in two parts.
 */
function beginningsOf(words: readonly string[]): RegExp {
  const parts = new Set<string>()
  for (const word of words) {
    const signs = [...word]
    const { length } = signs
    if (/^\p{N}*$/u.test(word) || length < 5) {
      parts.add(word)
    } else {
      if (word === 'chatgpt') parts.add('gpt')
      // A shorter word that this one begins with, or a longer one that begins like it.
      parts.add(signs.slice(0, Math.min(5, Math.max(4, length - 4))).join(''))
      // And one that stands inside of it: `sepakat` in `kesepakatan`.
      const least = Math.max(5, length - 5)
      for (let at = 1; at + least <= length; at += 1) parts.add(signs.slice(at, at + least).join(''))
    }
  }
  return new RegExp([...parts].map((part) => part.replace(/[^\p{L}\p{M}\p{N}]/gu, '\\$&')).join('|'), 'u')
}

/** Where a part of a text ends that is about to end at `end`: not within a word, but for one without an end. */
function endOfPart(text: string, end: number): number {
  let at = end
  while (at < text.length && at < end + 200 && !/\s/.test(text[at]!)) at += 1
  return at
}

const plain = (text: string): string => fold(text).replace(/[-\u2010\u2011]/g, '')

/* ------------------------------------------------------------------ *
 * What each passage is worth
 * ------------------------------------------------------------------ */

interface Hit {
  note: Note
  passage: Passage
  /** For each word asked, and last for the whole name of the note: how often it is there, and how well the name says it. */
  times: number[]
  named: number[]
  words: number
  meaning: number
  score: number
}

const isBetter = (a: Hit, b: Hit): number =>
  b.score - a.score || (a.note.path < b.note.path ? -1 : a.note.path > b.note.path ? 1 : a.passage.from - b.passage.from)

/** Puts a hit among the best, of which there are at most `most`. */
function place(best: Hit[], hit: Hit, most: number): void {
  let at = best.length
  while (at > 0 && isBetter(hit, best[at - 1]!) < 0) at -= 1
  if (at < most) best.splice(at, 0, hit)
  if (best.length > most) best.pop()
}

/** A name in the words it is made of; a hyphen only parts them, so that `To-do` is there in `to do list`. */
const nameWords = (name: string): string[] => wordsOf(name.replace(/[-\u2010\u2011]/g, ' '))

const msOf = ({ year, month, day }: Day): number => Date.UTC(year, month - 1, day)
const MEMORY = /^- (\d{4}-\d\d-\d\d)[: ]/

/** The day a passage was written, as far as it says, for what is new to count for a little more. Never one to come. */
function writtenOn({ note, passage }: Hit, isMemory: boolean, now: number): number {
  const line = isMemory ? passage.text.split('\n').findLast((one) => MEMORY.test(one)) : undefined
  const said = (line === undefined ? null : isoDay(line.slice(2))) ?? isoDay(note.name)
  const at = said ? msOf(said) : note.mtime
  return at <= now ? at : note.mtime
}

/** The day a note is from, as `YYYY-MM-DD`: what it says in its properties or its name, or else when it was changed. A model is told the same. */
export function dayOf(note: Note): string {
  const { date, updated, created } = note.parsed.frontmatter
  for (const said of [date, updated, created]) {
    if (typeof said === 'string' && isoDay(said)) return said.slice(0, 10)
  }
  for (const { index } of note.name.matchAll(/(?<!\d)\d{4}-\d\d-\d\d(?!\d)/g)) {
    if (isoDay(note.name.slice(index))) return note.name.slice(index, index + 10)
  }
  return new Date(note.mtime).toISOString().slice(0, 10)
}

/**
 * Looks through the notes. Step it for a few milliseconds at a time, so that
 * the page can draw in between, and drop it when the question is another one.
 * Saved answers are never among what is found: a model must not become its own
 * source. Nor are templates, weekly reviews and the guardian's own note.
 */
export function* findPassages(input: FindInput): Generator<undefined, Found> {
  const { notes, index, now, meaning = [], holds, report = null } = input
  const question = searchedFor(input.question, input.before)
  const memory = report?.folder ?? (yield* memoryFolderIn(notes))
  const about: Asked = { ...input, memory }
  yield
  const want = asked(question)
  /** How many of them are of the question itself, and not of the one before it. They come first. */
  const mine = question === input.question ? want.length : ownWords(input.question).length
  /** One place more than there are words: for the whole name of a note. */
  const places = want.length + 1
  const none = (): number[] => new Array<number>(places).fill(0)

  /** How well a word answers each of the question; null for not at all. */
  const known = new Map<string, [nth: number, worth: number][] | null>()
  const worthOf = (word: string): [number, number][] | null => {
    let worth = known.get(word)
    if (worth === undefined) {
      const answers = want.flatMap((one, nth): [number, number][] => {
        const well = alike(one, word)
        return well > 0 ? [[nth, well]] : []
      })
      worth = answers.length > 0 ? answers : null
      known.set(word, worth)
    }
    return worth
  }
  const count = (words: readonly string[], each: number, into: number[]): void => {
    for (const word of words) for (const [nth, well] of worthOf(word) ?? []) into[nth]! += well * each
  }

  const may = beginningsOf(want)
  const said = ` ${nameWords(question).join(' ')} `
  const closest = new Map(meaning.map((hit) => [hit.path, hit]))

  /* ---- all notes: which are worth cutting, and what is in those ---- */

  const hits = new Map<NotePath, Hit[]>()
  const holding = none()
  let passages = 0
  let length = 0
  let looked = 0

  for (const note of notes.values()) {
    if (!isSource(note, about)) continue
    looked += 1
    const { parsed, content } = note
    const names = [note.name, ...parsed.allTags, ...(Array.isArray(parsed.frontmatter.aliases) ? parsed.frontmatter.aliases : [])].map(String)
    const title = nameWords(note.name)
    // `to do list` means the note `To do`, though none of its words is looked for.
    const isNamed = title.some((word) => COMMON.has(word)) && said.includes(` ${title.join(' ')} `)
    const called = `${names.join('\n')}\n${note.path}`

    let isWorth = isNamed || closest.has(note.path) || (want.length > 0 && may.test(plain(called)))
    for (let at = 0; !isWorth && want.length > 0 && at < content.length; ) {
      if (at > 0) yield
      const end = endOfPart(content, at + LONG)
      isWorth = may.test(plain(content.slice(at, end)))
      at = end
    }
    if (!isWorth) {
      const size = content.length - parsed.bodyOffset
      passages += Math.max(1, parsed.headings.length, Math.ceil(size / PASSAGE))
      length += size
      yield
      continue
    }

    const byName = none()
    byName[want.length] = isNamed ? 1 : 0
    for (const word of [...names.flatMap(wordsOf), ...wordsOf(note.path.slice(0, -note.name.length - 3))]) {
      for (const [nth, well] of worthOf(word) ?? []) byName[nth] = Math.max(byName[nth]!, well)
    }
    const own: Hit[] = []
    let under: string[] | null = null
    let byHeading = none()
    let headingSize = 0
    for (const passage of cutPassages(content, parsed)) {
      // Those of one long section have the very same.
      if (passage.headings !== under) {
        under = passage.headings
        byHeading = none()
        // A heading says what is under it.
        count(under.flatMap(wordsOf), 2, byHeading)
        headingSize = 2 * under.join(' ').length
      }
      const times = [...byHeading]
      // Nearly always once. A line may be as long as a book.
      for (let at = 0; want.length > 0 && at < passage.text.length; ) {
        if (at > 0) yield
        const end = endOfPart(passage.text, at + COUNTED)
        const text = fold(passage.text.slice(at, end))
        if (may.test(text.replace(/[-\u2010\u2011]/g, ''))) count(wordsOf(text), 1, times)
        at = end
      }
      passages += 1
      length += passage.text.length + headingSize
      byName.forEach((well, nth) => {
        if (times[nth]! > 0 || well > 0) holding[nth]! += 1
      })
      own.push({ note, passage, times, named: byName, words: 0, meaning: 0, score: 0 })
      if (own.length % 20 === 0) yield
    }
    if (own.length > 0) hits.set(note.path, own)
    yield
  }

  /* ---- what each is worth ---- */

  const average = Math.max(1, length / Math.max(1, passages))
  const rare = holding.map((n) => Math.max(0.05, Math.log(1 + (passages - n + 0.5) / (n + 0.5))))
  if (holding[want.length] === 0) rare[want.length] = 0
  /** What the first of the words are worth together: all of them, or those of the question itself. */
  const worthOfFirst = (many: number): number => rare.slice(0, many).reduce((sum, one) => sum + one, 0)
  const alone = worthOfFirst(mine)
  if (mine > 0) for (let nth = mine; nth < want.length; nth += 1) rare[nth]! *= BEFORE
  const whole = worthOfFirst(places) || 1
  let covers = 0
  let means = 0
  const best: Hit[] = []
  let steps = 0

  for (const own of hits.values()) {
    const { note } = own[0]!
    const isMemory = memory !== '' && within(note.path, memory) !== null
    const close = closest.get(note.path)
    const at = close?.line !== undefined && (close.hash === undefined || !holds || holds(note.content, close.hash)) ? close.line : null
    const nearest = at === null ? null : (own.find(({ passage }) => passage.to >= at) ?? own.at(-1)!)
    let said = false
    for (const hit of own) {
      const size = hit.passage.text.length + 2 * hit.passage.headings.join(' ').length
      let covered = 0
      let coveredAlone = 0
      rare.forEach((worth, nth) => {
        const n = hit.times[nth]!
        const name = hit.named[nth]!
        if (n === 0 && name === 0) return
        hit.words += worth * ((n * 2.2) / (n + 1.2 * (0.25 + (0.75 * size) / average)) + 0.8 * name)
        covered += worth
        if (nth < mine) coveredAlone += worth
      })
      if (covered > 0) {
        said = true
        covers = Math.max(covers, covered / whole, alone > 0 ? coveredAlone / alone : 0)
        // All of what was asked beats much of one part of it.
        hit.words *= 0.4 + (0.6 * covered) / whole
        if (isMemory) hit.words *= 1.15
        hit.words *= 1 + 0.15 * Math.exp(-Math.max(0, now - writtenOn(hit, isMemory, now)) / DAY / 30)
      }
      if (close) hit.meaning = hit === nearest ? close.score : covered > 0 ? Math.max(0, close.score - BESIDE) : 0
    }
    // Which line is meant is not known, and no word tells either.
    if (close && nearest === null && !said) own[0]!.meaning = Math.max(0, close.score - BESIDE)
    if (close) means = Math.max(means, close.score)
    const first: Hit[] = []
    for (const hit of own) {
      hit.score = hit.meaning + (WORDS_WEIGHT * hit.words) / (hit.words + WORDS_HALF)
      if (hit.score > 0) place(first, hit, MOST_OF_A_NOTE)
    }
    for (const hit of first) place(best, hit, MOST_PASSAGES)
    if ((steps += own.length) > 200) {
      steps = 0
      yield
    }
  }
  yield

  const picked = best.map((hit) => passageOf(hit, 'match'))
  addLinked(picked, best, hits, index)
  yield
  const pairs = yield* addOtherSides(picked, input, about)
  return { passages: picked, ...pairs, close: picked.length > 0 && (means >= FAR_MEANING || covers >= (meaning.length > 0 ? FAR_WORDS : FAR_WORDS_ALONE)), looked }
}

const passageOf = ({ note, passage, score }: Pick<Hit, 'note' | 'passage' | 'score'>, as: FoundPassage['as']): FoundPassage => ({
  path: note.path,
  from: passage.from,
  to: passage.to,
  headings: [...passage.headings],
  text: passage.text,
  day: dayOf(note),
  score,
  as,
})

/* ------------------------------------------------------------------ *
 * What goes with it
 * ------------------------------------------------------------------ */

/** Two places go to passages of notes that are linked with the best ones and hold a word of the question. */
function addLinked(picked: FoundPassage[], best: readonly Hit[], hits: ReadonlyMap<NotePath, Hit[]>, index: VaultIndex): void {
  const near = new Set<NotePath>()
  for (const path of [...new Set(best.map(({ note }) => note.path))].slice(0, BEST_NOTES)) {
    for (const { to } of index.outgoing.get(path) ?? []) if (to !== null) near.add(to)
    for (const { from } of index.incoming.get(path) ?? []) near.add(from)
  }
  const linked: Hit[] = []
  for (const path of near) {
    // One of these that was found shows the way by itself.
    if (picked.some((one) => one.path === path)) continue
    for (const hit of hits.get(path) ?? []) if (hit.times.some((n) => n > 0)) place(linked, hit, LINKED)
  }
  picked.splice(Math.min(picked.length, MOST_PASSAGES - linked.length))
  picked.push(...linked.map((hit) => passageOf(hit, 'linked')))
}

const PAIRS: readonly Finding['rule'][] = ['same-key', 'contradiction', 'outdated']

/**
 * Which of two places holds now: the one with the later day in its line, as a
 * memory has one. Null when nobody can tell.
 */
function isNewer(rule: Finding['rule'], [a, b]: readonly [Place, Place], [x, y]: readonly [string, string]): boolean | null {
  if (rule === 'contradiction') return null
  const [one, other] = [isoDay(a.quote), isoDay(b.quote)]
  if (one && other) return msOf(one) === msOf(other) ? null : msOf(one) > msOf(other)
  // A rule goes by the lines alone. An AI app has read both, and says that one is out of date.
  return rule !== 'outdated' || x === y ? null : x > y
}

/** Brings the other side of what the guardian found along, right behind the passage it goes with. */
function* addOtherSides(
  picked: FoundPassage[],
  { notes, report }: FindInput,
  about: Asked,
): Generator<undefined, { replaced: PassagePair[]; disagree: PassagePair[] }> {
  const cuts = new Map<NotePath, Passage[]>()
  const passagesIn = (note: Note): Passage[] => {
    const passages = cuts.get(note.path) ?? cutPassages(note.content, note.parsed)
    cuts.set(note.path, passages)
    return passages
  }
  /** The passage of a place. Null in a note that is not asked about, and when the line is not known: an app that filed it names only the note. */
  const passageAt = ({ path, line, quote }: Place): Passage | null => {
    const note = notes.get(path)
    if (!note || !isSource(note, about)) return null
    const passages = passagesIn(note)
    if (quote === '') return passages.length === 1 ? passages[0]! : null
    return passages.find(({ from, to }) => from <= line && line <= to) ?? null
  }
  const at = ({ path }: Place, { from }: Passage): number => picked.findIndex((one) => one.path === path && one.from === from)

  const pairs: { sides: [FoundPassage, FoundPassage]; isFirstNewer: boolean | null }[] = []
  for (const { rule, places } of report?.findings ?? []) {
    if (!PAIRS.includes(rule) || places.length !== 2) continue
    const [a, b] = places as [Place, Place]
    if (!picked.some(({ path }) => path === a.path || path === b.path)) continue
    yield
    const [one, other] = [passageAt(a), passageAt(b)]
    if (!one || !other || (a.path === b.path && one.from === other.from)) continue
    const [first, second] = [at(a, one), at(b, other)]
    if (first === -1 && second === -1) continue
    if (first === -1 || second === -1) {
      const [place, passage] = first === -1 ? [a, one] : [b, other]
      const beside = first === -1 ? second : first
      const isPaired = (found: FoundPassage): boolean => found === picked[beside] || pairs.some(({ sides }) => sides.includes(found))
      // It takes the place of the least of its note, or of all, that no pair needs.
      const mine = picked.filter(({ path }) => path === place.path)
      if (mine.length >= MOST_OF_A_NOTE || picked.length >= MOST_PASSAGES) {
        const least = (mine.length >= MOST_OF_A_NOTE ? mine : picked).findLast((found) => !isPaired(found))
        if (!least) continue
        picked.splice(picked.indexOf(least), 1)
      }
      const partner = picked.findIndex((found) =>
        first === -1 ? found.path === b.path && found.from === other.from : found.path === a.path && found.from === one.from,
      )
      const note = notes.get(place.path)!
      picked.splice(partner + 1, 0, passageOf({ note, passage, score: picked[partner]!.score }, 'other-side'))
    }
    const sides: [FoundPassage, FoundPassage] = [picked[at(a, one)]!, picked[at(b, other)]!]
    pairs.push({ sides, isFirstNewer: isNewer(rule, [a, b], [sides[0].day, sides[1].day]) })
  }

  const replaced: PassagePair[] = []
  const disagree: PassagePair[] = []
  for (const { sides, isFirstNewer } of pairs) {
    const [one, other] = sides.map((side) => picked.indexOf(side) + 1) as PassagePair
    const pair: PassagePair = isFirstNewer === null ? [Math.min(one, other), Math.max(one, other)] : isFirstNewer ? [one, other] : [other, one]
    const list = isFirstNewer === null ? disagree : replaced
    if (![...replaced, ...disagree].some(([x, y]) => x + y === one + other && (x === one || y === one))) list.push(pair)
  }
  return { replaced, disagree }
}
