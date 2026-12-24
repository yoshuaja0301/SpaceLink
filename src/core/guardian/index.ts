/**
 * The guardian: what in the notes is worth a second look.
 *
 * Its rules say only what can be told without understanding the text: a value
 * that is given twice, a day that has passed, a link whose heading is gone.
 * Whether two sentences contradict each other is for a connected AI app, which
 * files what it finds in `Review.md` (`reviewNote.ts`).
 *
 * The test for a rule is that nine of ten findings are worth the look. Finding
 * less is better than being wrong: nobody reads a list that cries wolf.
 * `testing/notes.ts` has notes to measure that by.
 *
 * What is read from one note is kept with that note, so a change costs one note.
 */
import type { Note, NotePath, VaultIndex } from '../../types'
import { dueIn, edits, memoryFolder, readTasks, type Due, type TextEdit } from '../tasks'
import { comparePaths } from '../vault/paths'
import { blocksOf, quoteOf, type Block } from './blocks'
import { alike, conflictCopies, isSameText, namesOf, printOf, type Print } from './copies'
import { dayAt, dayNumber, dayText, isoDay, mayHoldDate, type Day } from './dates'
import { clashesIn, factsOf, type Clash, type Fact } from './facts'
import { pairId, ruleId } from './ids'
import { brokenIn, mended, nearMisses, telling, type BrokenLink, type HasFile } from './links'
import { copyOf, isArchived, isLogHeading, isOver, isReview, isTaskNote, isTemplate, within } from './notes'
import { saidBy, stillOpen, talkOf, type Said, type StillOpen, type Talk } from './open'
import { promisesOf, propertyPromises, type Promised, type PromiseKind } from './past'
import { filed, pathsOf, readReview, reviewNote } from './reviewNote'
import { stuckTasks, type Stuck } from './stuck'
import type { Finding } from './types'

export { pairId } from './ids'
export type { HasFile } from './links'
export { dismiss, NEW_REVIEW, readReview, reviewNote, reviewPath, showAgain } from './reviewNote'
export type { Finding, Fix, Place, Rule, Verdict } from './types'

export interface Input {
  notes: ReadonlyMap<NotePath, Note>
  /** Of these very notes. */
  index: VaultIndex
  now: number
  /** Left out while the list of files is not there yet: then no file is called missing. */
  hasFile?: HasFile
}

/** What an AI app judged fine. It can be shown again, so that none of them hides a finding unseen. */
export interface Judged {
  id: string
  by: string
  /** Why, in its own words. */
  why: string
  /** What a rule says of it, when one found it as well. */
  finding: Finding | null
  /** The notes it is about, by the names it gives them. */
  notes: string[]
  paths: NotePath[]
}

export interface Report {
  /** What is not settled, in the order of the groups. */
  findings: Finding[]
  judgedFine: Judged[]
  /** How many notes were looked at. */
  checked: number
  /** The review note, or null when there is none yet: then `reviewPath(folder)` with `NEW_REVIEW`. */
  review: NotePath | null
  folder: string
}

/* ------------------------------------------------------------------ *
 * What one note says
 * ------------------------------------------------------------------ */

interface OverdueBox {
  line: number
  /** As `extractTasks` reads it, which is what `edits.tick` looks for. */
  text: string
  due: Due
}

interface Seen {
  /** The memory folder it was read for. */
  folder: string
  promises: Promised[]
  boxes: OverdueBox[]
  facts: Fact[]
  talk: Talk | null
  /** What it says on a day, for what a conversation left open. */
  said: Said[]
  print: Print | null
  links: ReturnType<typeof telling>
}

const seen = new WeakMap<Note, Seen>()

const REMEMBERED = /^(\d{4}-\d\d-\d\d)(?: \([^()]+\))?: /
/** The most boxes and memories taken from one note. */
const MOST = 500

function look(note: Note, folder: string): Seen {
  const known = seen.get(note)
  if (known?.folder === folder) return known
  const next = read(note, folder)
  seen.set(note, next)
  return next
}

function read(note: Note, folder: string): Seen {
  const nothing: Seen = { folder, promises: [], boxes: [], facts: [], talk: null, said: [], print: null, links: [] }
  const { path } = note
  if (copyOf(path) !== null || isTemplate(path) || isArchived(path) || isReview(note, folder)) return nothing
  const found: Seen = { ...nothing, print: printOf(note), links: telling(note) }

  const inside = within(path, folder)
  const isTalk = /^conversations\//i.test(inside ?? '')
  const isTask = isTaskNote(note) || /^tasks\//i.test(inside ?? '')
  const isMemory = inside !== null && !isTalk && !isTask && !/^review/i.test(inside)
  const mayPromise = !isOver(note) && !isTask && !isTalk
  if (!isTalk && !isMemory && !mayHoldDate(note.content)) return found

  const blocks = blocksOf(note)
  if (isTalk && note.parsed.allTags.some((tag) => tag.toLowerCase() === 'conversation')) found.talk = talkOf(note, blocks)
  if (isMemory) {
    found.facts = factsOf(note, blocks)
    for (const { text } of blocks) {
      const day = REMEMBERED.exec(text)
      if (day && found.said.length < MOST) found.said.push(saidBy(isoDay(text), text.slice(day[0].length)))
    }
  }
  if (mayPromise) found.promises = [...propertyPromises(note), ...promisesOf(note, blocks, isMemory)]
  if (!isTask && !isOver(note)) found.boxes = boxesIn(note, blocks)
  return found
}

function boxesIn(note: Note, blocks: readonly Block[]): OverdueBox[] {
  const texts = new Map(note.parsed.tasks.map((box) => [box.line, box.text]))
  const found: OverdueBox[] = []
  for (const block of blocks) {
    if (block.box !== 'open' || block.settled || found.length >= MOST || isLogHeading(block)) continue
    const due = dueIn(block.text)
    const text = texts.get(block.line)
    if (due && text !== undefined) found.push({ line: block.line, text, due })
  }
  return found
}

/* ------------------------------------------------------------------ *
 * Findings, each as a sentence
 * ------------------------------------------------------------------ */

const clashFinding = ({ now, before, isOutdated }: Clash, today: Day): Finding => ({
  id: pairId(before.statement, now.statement),
  rule: 'same-key',
  by: null,
  text: isOutdated
    ? `"${now.key}" was ${before.value} on ${dayText(before.day!, today)}; the later line says ${now.value}.`
    : `"${now.key}" is ${before.value} in one place and ${now.value} in another.`,
  places: [before, now].map(({ path, line, quote }) => ({ path, line, quote })),
})

const openFinding = ({ talk, item }: StillOpen, today: Day): Finding => ({
  id: ruleId('still-open', item.quote, talk.note.path),
  rule: 'still-open',
  by: null,
  text: `Still open since ${dayText(talk.day, today)}: ${item.text}`,
  places: [{ path: talk.note.path, line: item.line, quote: item.quote }],
})

const SAID_OF_A_DAY: Readonly<Record<PromiseKind, string>> = {
  due: 'This was due on',
  valid: 'This held until',
  planned: 'This was planned for',
  review: 'This was to be looked at again on',
}

const pastFinding = (path: NotePath, { kind, day, line, quote }: Promised, today: Day): Finding => ({
  id: ruleId('past-date', quote, path),
  rule: 'past-date',
  by: null,
  text: `${SAID_OF_A_DAY[kind]} ${dayText(day, today)}: ${quote}`,
  places: [{ path, line, quote }],
})

const boxFinding = (path: NotePath, { line, text, due }: OverdueBox, today: Day): Finding => ({
  id: ruleId('overdue-box', text, path),
  rule: 'overdue-box',
  by: null,
  text: `This was due on ${dayText(isoDay(due.date)!, today)} and is not ticked: ${quoteOf(text)}`,
  places: [{ path, line, quote: quoteOf(text) }],
  fix: { label: 'Tick it', edit: edits.tick(line, text) },
})

function linkFinding(broken: BrokenLink, notes: ReadonlyMap<NotePath, Note>): Finding {
  const { path, link, why, to, instead } = broken
  const note = notes.get(path)!
  const quote = quoteOf(note.content.slice(lineStart(note.content, link.start), lineEnd(note.content, link.end)))
  const target = to === null ? '' : (notes.get(to)?.name ?? to)
  const next = mended(broken)
  const heading = quoteOf(link.heading ?? '')
  const near = instead === null ? '' : ` Did you mean "${why === 'name' ? target : instead.slice(instead.indexOf('#') + 1)}"?`
  const text = {
    file: `${quoteOf(link.raw)} shows a file that is not there.`,
    heading: `"${target}" has no heading "${heading}".${near}`,
    name: `${quoteOf(link.raw)} leads nowhere.${near || ` Did you mean "${target}"?`}`,
  }[why]
  const finding: Finding = { id: ruleId('broken-link', link.raw, path), rule: 'broken-link', by: null, text, places: [{ path, line: link.line, quote }] }
  if (to !== null && to !== path) finding.names = [to]
  if (next !== null) finding.fix = { label: `Link to "${why === 'name' ? target : instead!}"`, edit: replaceLink(link.line, link.raw, next) }
  return finding
}

const sameFinding = (group: readonly Note[]): Finding => {
  const names = namesOf(group).map((name) => `"${name}"`)
  return {
    id: ruleId('duplicate', group.map(({ path }) => path).join('\n'), group[0]!.path),
    rule: 'duplicate',
    by: null,
    text: `${names.slice(0, -1).join(', ')} and ${names.at(-1)!} have the same text.`,
    places: group.map(({ path }) => ({ path, line: 1, quote: '' })),
  }
}

const copyFinding = ({ copy, of }: { copy: Note; of: Note | null }): Finding => ({
  id: ruleId('conflict-copy', copy.name, copy.path),
  rule: 'conflict-copy',
  by: null,
  text: of
    ? `"${of.name}" has a copy from another device that was never merged.`
    : `"${copy.name}" is a copy from another device, and the note it is of is not there any more.`,
  places: (of ? [of, copy] : [copy]).map(({ path }) => ({ path, line: 1, quote: '' })),
})

const stuckFinding = ({ task, text, about, names }: Stuck): Finding => ({
  id: ruleId('stuck-task', about, task.path),
  rule: 'stuck-task',
  by: null,
  text,
  places: [{ path: task.path, line: 1, quote: '' }],
  names,
})

/** At most this much of a line on either side: a note may be one line of a million letters. */
const AROUND = 200
const lineStart = (text: string, at: number): number => Math.max(text.lastIndexOf('\n', at - 1) + 1, at - AROUND)
const lineEnd = (text: string, at: number): number => {
  const end = text.indexOf('\n', at)
  return Math.min(end === -1 ? text.length : end, at + AROUND)
}

/** Changes a link where it was seen, or wherever it is now, if that is one place. */
function replaceLink(line: number, raw: string, next: string): TextEdit {
  return (text) => {
    let start = 0
    for (let nth = 1; nth < line && start !== -1; nth += 1) start = text.indexOf('\n', start) + 1 || -1
    const end = start === -1 ? -1 : text.indexOf('\n', start)
    let at = start === -1 ? -1 : text.indexOf(raw, start)
    if (at === -1 || (end !== -1 && at > end)) {
      at = text.indexOf(raw)
      if (at === -1 || text.includes(raw, at + 1)) return { refused: 'That line has changed. Open the note to see it.' }
    }
    return text.slice(0, at) + next + text.slice(at + raw.length)
  }
}

/* ------------------------------------------------------------------ *
 * All notes
 * ------------------------------------------------------------------ */

/** After this many days nobody is waiting for it any more. */
const YEAR = 365
/** The most findings of one rule that are kept. The panel shows fifty. */
const KEPT = 1_000

/** The findings made of what a rule found, some at a time. */
function* findingsOf<T>(found: readonly T[], make: (one: T) => Finding): Generator<undefined, Finding[]> {
  const findings: Finding[] = []
  for (const one of found.slice(0, KEPT)) {
    findings.push(make(one))
    if (findings.length % 50 === 0) yield
  }
  yield
  return findings
}

/**
 * Looks at the notes in steps: call `next` until it is done, and pause between
 * whenever the page needs the time. A step is one note, or a part of a comparison.
 */
export function* inspect({ notes, index, now, hasFile }: Input): Generator<undefined, Report> {
  const folder = memoryFolder(notes)
  yield
  const today = dayAt(now)
  const day = dayNumber(today)
  const read: [Note, Seen][] = []
  for (const note of notes.values()) {
    read.push([note, look(note, folder)])
    yield
  }
  read.sort(([a], [b]) => comparePaths(a.path, b.path))
  yield

  const clashes = yield* clashesIn(read.map(([, one]) => one.facts))
  const twice = yield* findingsOf(clashes, (clash) => clashFinding(clash, today))

  const tasks = readTasks(notes).map((task) => saidBy(null, task.title))
  yield
  const talks = read.flatMap(([, one]) => one.talk ?? [])
  const left = yield* stillOpen(talks, [...tasks, ...read.flatMap(([, one]) => one.said)], now)
  const open = yield* findingsOf(left, (one) => openFinding(one, today))

  const promised = read
    .flatMap(([{ path }, one]) => one.promises.map((promise) => ({ path, promise, ago: day - dayNumber(promise.day) })))
    .filter(({ ago }) => ago >= 1 && ago <= YEAR)
    .sort((a, b) => a.ago - b.ago)
  yield
  const passed = yield* findingsOf(promised, ({ path, promise }) => pastFinding(path, promise, today))
  const boxes = read
    .flatMap(([{ path }, one]) => one.boxes.map((box) => ({ path, box })))
    .filter(({ box }) => box.due.at <= now)
    .sort((a, b) => b.box.due.at - a.box.due.at)
  yield
  const overdue = yield* findingsOf(boxes, ({ path, box }) => boxFinding(path, box, today))

  const links = yield* findingsOf(yield* brokenLinks(read, { notes, index, now, hasFile }, folder), (one) => linkFinding(one, notes))

  const same: Note[][] = []
  for (const group of alike(read.map(([note, one]) => [note, one.print] as const)).slice(0, KEPT)) {
    if (isSameText(group)) same.push(group)
    yield
  }
  const copies = yield* findingsOf(conflictCopies(notes), copyFinding)
  const equal = yield* findingsOf(same, sameFinding)
  const stuck = yield* findingsOf(stuckTasks(notes, index, now), stuckFinding)

  const all = [twice, open, passed, overdue, links, copies, equal, stuck].flat()
  return settle(all, reviewNote(notes, folder), { notes, index, folder })
}

function* brokenLinks(read: readonly [Note, Seen][], input: Input, folder: string): Generator<undefined, BrokenLink[]> {
  const { notes, index, hasFile } = input
  const found: BrokenLink[] = []
  for (const [note, { links }] of read) {
    if (links.length === 0 || found.length >= KEPT) continue
    found.push(...brokenIn(note, links, notes, index, hasFile))
    yield
  }
  const isAside = (path: NotePath): boolean =>
    copyOf(path) !== null || isTemplate(path) || isArchived(path) || isReview(notes.get(path)!, folder)
  const near = yield* nearMisses(notes, index)
  found.push(...near.filter(({ path, to }) => !isAside(path) && copyOf(to!) === null))
  return found.sort((a, b) => comparePaths(a.path, b.path) || a.link.start - b.link.start)
}

/** All steps at once, for whoever need not pause. */
export function inspectNow(input: Input): Report {
  const steps = inspect(input)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** The findings that were not settled, with those the AI apps filed. */
function settle(
  byRules: readonly Finding[],
  note: Note | null,
  { notes, index, folder }: Pick<Input, 'notes' | 'index'> & { folder: string },
): Report {
  const review = readReview(note?.content ?? '')
  const rules = new Map<string, Finding>()
  // The same line twice in one note is one finding.
  for (const finding of byRules) if (!rules.has(finding.id)) rules.set(finding.id, finding)

  const byAIs = note ? filed(review, note.path, index) : []
  for (const finding of byAIs) {
    // A rule found the same pair, and knows the lines.
    const same = rules.get(finding.id)
    if (same) finding.places = same.places
    rules.delete(finding.id)
  }
  const judgedFine = review.entries.flatMap(({ id, why, links }): Judged[] => {
    const by = review.fine.get(id)
    const paths = pathsOf(links, note!.path, index)
    return by === undefined || paths === null ? [] : [{ id, by, why, finding: rules.get(id) ?? null, notes: links, paths }]
  })
  return {
    findings: [...byAIs, ...rules.values()].filter(({ id }) => !review.settled.has(id)),
    judgedFine,
    checked: notes.size,
    review: note?.path ?? null,
    folder,
  }
}

/* ------------------------------------------------------------------ *
 * For the panel
 * ------------------------------------------------------------------ */

const GROUPS: readonly (readonly [title: string, rules: readonly Finding['rule'][]])[] = [
  ['Found by your AIs', ['contradiction', 'outdated']],
  ['Two values for the same thing', ['same-key']],
  ['Still open', ['still-open']],
  ['Dates that have passed', ['past-date', 'overdue-box']],
  ['Broken links', ['broken-link']],
  ['Duplicates and conflict copies', ['conflict-copy', 'duplicate']],
  ['Stuck tasks', ['stuck-task']],
]

export interface Group {
  title: string
  /** All there are, shown or not. */
  count: number
  findings: Finding[]
  /** `… and 12 more of these.`, for each rule that has more than is shown. */
  more: { rule: Finding['rule']; count: number }[]
}

/** The findings as the panel shows them; a group without any is left out. */
export function groupsOf(findings: readonly Finding[], most = 50): Group[] {
  const groups = GROUPS.map(([title, rules]) => {
    const byRule = rules.map((rule) => ({ rule, all: findings.filter((finding) => finding.rule === rule) }))
    return {
      title,
      count: byRule.reduce((sum, { all }) => sum + all.length, 0),
      findings: byRule.flatMap(({ all }) => all.slice(0, most)),
      more: byRule.filter(({ all }) => all.length > most).map(({ rule, all }) => ({ rule, count: all.length - most })),
    }
  })
  return groups.filter(({ count }) => count > 0)
}
