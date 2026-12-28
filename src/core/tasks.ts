/**
 * SpaceLink — the task box that the user and their AI apps share.
 *
 * ## One note is one task
 *
 * A task is an ordinary note with `type: task` in its properties. Nothing here
 * reads or writes a file: notes come in, and what goes out is a `TextEdit` for
 * `changeNote`, which applies it to the text as it is at that moment. The memory
 * the AI apps use has the same rules in Rust, and the notes in
 * `crates/spacelink-memory/tests/tasks` hold the two together.
 *
 * ## An edit looks before it writes
 *
 * Between the click and the save somebody else may have taken the task,
 * finished it or asked something. So every edit reads the note again and says no
 * when it is no longer about what the person saw. The rest of the note stays as
 * it was, byte for byte: properties go through `editProperty`, and the body is
 * only added to, apart from the one place that is changed.
 */
import type { Note, NoteFrontmatter, NotePath, ParsedNote, TaskRef } from '../types'
import { spellLink } from './graph/index'
import { folderOf, staysRight } from './graph/paths'
import { editProperty, serializeFrontmatter, type PropertyValue } from './markdown/frontmatter'
import { extractHeadings, extractTasks, parseFrontmatter, splitBlockId } from './markdown/parse'
import { named, otherName } from './names'
import { baseName, comparePaths, dirName, displayName } from './vault/paths'

/* ------------------------------------------------------------------ *
 * What a task is
 * ------------------------------------------------------------------ */

export type TaskStatus = 'todo' | 'doing' | 'waiting' | 'done' | 'cancelled'
export type TaskPriority = 'high' | 'normal' | 'low'
/** The properties a person sets in the form. Status and claims change by the other edits. */
export type TaskField = 'owner' | 'project' | 'priority' | 'due' | 'needs' | 'part_of'

/** As `TextEdit` of the store: null is "nothing to change", `refused` the sentence to show. */
export type TextEdit = (text: string) => string | null | { refused: string }

/** The note a link leads to, written in the note `from`: `resolveLinkTarget` with its index. */
export type Resolve = (target: string, from: NotePath) => NotePath | null

export interface Due {
  /** `YYYY-MM-DD` */
  date: string
  /** `HH:MM`, or null for the whole day. */
  time: string | null
  /** When it has passed, on this device's clock: for a day, when that day is over. */
  at: number
}

export interface Task {
  path: NotePath
  /** The first `# ` heading, else the name of the file. */
  title: string
  status: TaskStatus
  /** Who it is meant for; null: anyone. */
  owner: string | null
  project: string | null
  priority: TaskPriority
  due: Due | null
  /** Targets of links, without brackets, alias or heading. */
  needs: string[]
  partOf: string | null
  created: string | null
  by: string | null
  /** Who is at it, or did it. Null with `doing`: the person, as nobody else can be without a name. */
  claimedBy: string | null
  /** When an AI's claim ends. Null with `doing`: a person is at it, and that does not end by time. */
  claimedUntil: number | null
  steps: { done: number; all: number }
  /** What an AI has asked, while it waits for the answer. */
  question: { by: string; text: string } | null
  /** The day it was done or cancelled (`YYYY-MM-DD`): that of the last line of its log. */
  done: string | null
}

/** Another task that stands in the way of one. */
export interface Blocker {
  title: string
  path: NotePath
  status: TaskStatus
}

export type ColumnId = 'needsYou' | 'todo' | 'doing' | 'done'

export interface Card {
  task: Task
  column: ColumnId
  overdue: boolean
  /** An AI took it and its time is over, so another may take it. */
  claimEnded: boolean
  /** What it needs that is not done. One that was cancelled blocks as well. */
  blockedBy: Blocker[]
  /** Needs that lead to no note, or to one that is no task. They do not block. */
  lostNeeds: string[]
  /** Its parts that are neither done nor cancelled: it cannot be done before they are. */
  openParts: Blocker[]
  /** The titles from this task back to itself, when it waits for itself. */
  cycle: string[] | null
}

export interface Board {
  /** In the order to show. `done` holds all of them, the newest first. */
  columns: Record<ColumnId, Card[]>
  byPath: ReadonlyMap<NotePath, Card>
  /** For the badge: all of "Needs you", and what of mine is overdue in the other columns. */
  attention: number
  /** Everyone named in a task but the person, for the filter "For". */
  owners: string[]
}

export interface Checkbox {
  path: NotePath
  /** The line in the note, from 1. */
  line: number
  text: string
  due: Due | null
}

/** Longest title a task keeps in its heading, in characters. */
export const TITLE_LIMIT = 200
/** Longest description or report, in characters. */
export const TEXT_LIMIT = 8_000
const NEEDS_LIMIT = 20
/** How far `needs` and `part_of` are followed; anything longer counts as a cycle. */
const DEPTH_LIMIT = 50

const STATUSES: readonly string[] = ['todo', 'doing', 'waiting', 'done', 'cancelled']
const PRIORITIES: readonly string[] = ['high', 'normal', 'low']

const isOpen = (status: TaskStatus): boolean => status !== 'done' && status !== 'cancelled'

/* ------------------------------------------------------------------ *
 * Dates
 * ------------------------------------------------------------------ */

const two = (value: number): string => String(value).padStart(2, '0')

function dayOf(now: number): string {
  const at = new Date(now)
  return `${String(at.getFullYear()).padStart(4, '0')}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}

function clockOf(now: number): string {
  const at = new Date(now)
  return `${two(at.getHours())}:${two(at.getMinutes())}`
}

/** `18:05`, with the day when that is not today. */
const momentOf = (at: number, now: number): string =>
  dayOf(at) === dayOf(now) ? clockOf(at) : `${dayOf(at)} ${clockOf(at)}`

/** Seconds and a space for the `T` are what other apps write; they are read too. */
const DUE = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::\d\d(?:\.\d+)?)?)?$/

/** A due date as it is written in the property, or null when it is none. */
export function readDue(value: string): Due | null {
  const found = DUE.exec(value.trim())
  if (!found) return null
  const [year, month, day, hour, minute] = found.slice(1).map((part) => Number(part ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
  ]
  // 30 February would silently become 2 March.
  const check = new Date(Date.UTC(year, month - 1, day))
  if (year < 1000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59) {
    return null
  }
  const date = `${found[1]}-${found[2]}-${found[3]}`
  if (found[4] === undefined) return { date, time: null, at: new Date(year, month - 1, day + 1).getTime() }
  return { date, time: `${found[4]}:${found[5]}`, at: new Date(year, month - 1, day, hour, minute).getTime() }
}

/** After every date there is. Not Infinity, as that less itself is no number. */
const NEVER = Number.MAX_VALUE

/** How a due date is written in a property. */
const dueText = (due: Due): string => (due.time === null ? due.date : `${due.date}T${due.time}`)

const WHEN = String.raw`(\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d)?)`
/** The spellings of a due date in the text of a checkbox, the first of them first. */
const DUE_IN_TEXT: readonly RegExp[] = [
  // The calendar sign of the Tasks plugin of Obsidian, with or without the mark that makes it a picture.
  new RegExp(String.raw`\u{1F4C5}\uFE0F?\s*${WHEN}(?!\d)`, 'u'),
  new RegExp(String.raw`\[due::\s*${WHEN}\s*\]`, 'i'),
  new RegExp(String.raw`\(due:?\s+${WHEN}\s*\)`, 'i'),
  new RegExp(String.raw`@due\(\s*${WHEN}\s*\)`, 'i'),
]

/** The due date in the text of a checkbox. A bare date is none. */
export function dueIn(text: string): Due | null {
  for (const spelling of DUE_IN_TEXT) {
    const found = spelling.exec(text)
    const due = found && readDue(found[1]!)
    if (due) return due
  }
  return null
}

/** The end of a claim. One nobody can read is long over, or the task would never be free again. */
function readUntil(value: string | null): number {
  if (value === null || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return 0
  return Date.parse(value) || 0
}

/* ------------------------------------------------------------------ *
 * Names
 * ------------------------------------------------------------------ */

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

const PERSON: readonly string[] = ['user', 'me', 'human', 'the user']

/** Words for nobody in particular. An AI fills in every field it is shown, and no app is called "anyone". */
const ANYONE: readonly string[] = [
  'anyone', 'anybody', 'any', 'any ai', 'any ai app', 'none', 'nobody', 'null', 'unassigned',
]

const isAnyone = (owner: string): boolean => ANYONE.includes(owner.toLowerCase())

/** Whether an owner means the person at this device. `me` is what they are called in the notes. */
export function isForPerson(owner: string | null, me = 'User'): boolean {
  return owner !== null && (PERSON.includes(owner.toLowerCase()) || sameName(owner, me))
}

const wordsOf = (name: string): string => ` ${(name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `

/**
 * Whether an owner means the AI app `name`: its words stand together in that
 * name. `Claude` is also `Claude Code`, and not `Claudette`.
 */
export function isMeantFor(owner: string, name: string): boolean {
  const words = wordsOf(owner)
  return words.trim() !== '' && !PERSON.includes(owner.toLowerCase()) && wordsOf(name).includes(words)
}

/** One line, without what no property and no log line can hold. */
const oneLine = (text: string): string => text.replace(/[\0-\x1f\x7f\s]+/g, ' ').trim()

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

/** The text of a property, or null when it is empty or no text. */
function textOf(values: NoteFrontmatter, key: string): string | null {
  const value = Object.hasOwn(values, key) ? values[key] : undefined
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

const isText = (value: unknown): boolean => value === null || typeof value !== 'object'

/**
 * The links in a property, each as it is written there.
 *
 * A link without quotes is a list in a list to YAML, and one with a comma in its
 * name a list of two. Both are put together again.
 */
function linksIn(value: unknown): string[] {
  const written = (one: unknown): string[] => {
    if (typeof one === 'string') return one.trim() === '' ? [] : [one]
    if (typeof one === 'number' || typeof one === 'boolean') return [String(one)]
    if (!Array.isArray(one)) return []
    if (one.length === 1 && Array.isArray(one[0]) && one[0].every(isText)) return [`[[${one[0].join(', ')}]]`]
    return one.flatMap(written)
  }
  return written(value)
}

/** The name in a link: without brackets, alias, heading and block. */
function targetOf(link: string): string {
  const inside = /^\s*!?\[\[([^\]]*)\]\]\s*$/.exec(link)?.[1] ?? link
  return inside.split(/[|#^]/, 1)[0]!.trim()
}

const targetsIn = (value: unknown): string[] => [...new Set(linksIn(value).map(targetOf))].filter((one) => one !== '')

interface Parsed {
  frontmatter: NoteFrontmatter
  body: string
  /** Of the body, as everything found in it is counted from the start of the note. */
  bodyOffset: number
  headings: ParsedNote['headings']
  tasks: readonly TaskRef[]
}

function parse(text: string): Parsed {
  const { frontmatter, body, bodyOffset } = parseFrontmatter(text)
  let first = 0
  for (let i = 0; i < bodyOffset; i += 1) if (text[i] === '\n') first += 1
  return {
    frontmatter,
    body,
    bodyOffset,
    headings: extractHeadings(body, bodyOffset),
    tasks: extractTasks(body, bodyOffset).map((task) => ({ ...task, line: task.line + first })),
  }
}

const isTask = (values: NoteFrontmatter): boolean => textOf(values, 'type')?.toLowerCase() === 'task'

interface Heading {
  /** In the body. */
  start: number
  level: number
  text: string
}

interface Section {
  /** Where its heading begins, in the body. */
  start: number
  /** Where its last text ends: a new line goes here. */
  textEnd: number
  end: number
}

/** `body` with what begins and ends a comment or a formula made plain text, and everything else in its place. */
const withoutHiding = (body: string): string => body.replace(/%%|\$\$|<!--|-->/g, (mark) => 'x'.repeat(mark.length))

/** Headings that begin their line. What a log entry says is indented, so no heading in it is one. */
function* sections(body: string, headings: ParsedNote['headings'], from: number): Generator<Heading> {
  for (const { start, level, text } of headings) {
    const at = start - from
    if (body[at] === '#' && (at === 0 || body[at - 1] === '\n')) yield { start: at, level, text }
  }
}

/** Where the text of `body` ends before `end`: without the blank lines there. */
function textEndIn(body: string, end: number): number {
  let at = end
  for (;;) {
    let from = at
    while (body[from - 1] === ' ' || body[from - 1] === '\t') from -= 1
    if (body[from - 1] !== '\n') return from === 0 ? 0 : at
    at = from - (body[from - 2] === '\r' ? 2 : 1)
  }
}

/**
 * The log is the last section of that name: a description may have one as well.
 *
 * Only a code block can hide it. An odd `%%` or `$$` in the description finds its
 * pair in the first report that has one too, and the question asked in between
 * would never be seen.
 */
function logSection(note: Parsed): Section | null {
  const plain = withoutHiding(note.body)
  const same = plain === note.body
  const headings = sections(plain, same ? note.headings : extractHeadings(plain, 0), same ? note.bodyOffset : 0)
  let found: Omit<Section, 'textEnd'> | null = null
  for (const { start, level, text } of headings) {
    if (level === 2 && text.toLowerCase() === 'log') found = { start, end: note.body.length }
    else if (level <= 2 && found?.end === note.body.length) found.end = start
  }
  return found && { ...found, textEnd: textEndIn(note.body, found.end) }
}

interface LogEntry {
  date: string
  by: string
  text: string
}

const ENTRY = /^- (\d{4}-\d\d-\d\d) \d\d:\d\d \((.+?)\):(?: (.*))?$/

function logOf(note: Parsed): LogEntry[] {
  const section = logSection(note)
  if (!section) return []
  const entries: LogEntry[] = []
  for (const line of note.body.slice(section.start, section.textEnd).split(/\r?\n/).slice(1)) {
    const found = ENTRY.exec(line)
    const last = entries.at(-1)
    if (found) entries.push({ date: found[1]!, by: found[2]!, text: found[3] ?? '' })
    // Not indented: a line somebody wrote by hand, and no part of the entry.
    else if (last && /^(?: {2}|\s*$)/.test(line)) last.text += `\n${line.replace(/^ {1,2}/, '')}`
  }
  return entries.map((entry) => ({ ...entry, text: entry.text.trim() }))
}

const QUESTION = 'Question:'
const ANSWER = 'Answer:'

/** The last question that nobody has answered since. */
function openQuestion(log: readonly LogEntry[]): Task['question'] {
  for (const entry of [...log].reverse()) {
    if (entry.text.startsWith(ANSWER)) return null
    if (entry.text.startsWith(QUESTION)) return { by: entry.by, text: entry.text.slice(QUESTION.length).trim() }
  }
  return null
}

/** The heading that is the title, in the body. */
function titleHeading(note: Parsed): { start: number; text: string } | null {
  for (const heading of sections(note.body, note.headings, note.bodyOffset)) {
    if (heading.level === 1 && heading.text !== '') return heading
  }
  return null
}

function taskFrom(path: NotePath, note: Parsed): Task | null {
  const { frontmatter: values } = note
  if (!isTask(values)) return null
  const oneOf = <T extends string>(key: string, words: readonly string[], otherwise: T): T => {
    const word = textOf(values, key)?.toLowerCase()
    return word !== undefined && words.includes(word) ? (word as T) : otherwise
  }
  const status = oneOf<TaskStatus>('status', STATUSES, 'todo')
  const isClaimed = status === 'doing' && textOf(values, 'claim') !== null
  const log = logOf(note)
  return {
    path,
    title: titleHeading(note)?.text ?? displayName(path),
    status,
    owner: isAnyone(textOf(values, 'owner') ?? '') ? null : textOf(values, 'owner'),
    project: targetOf(textOf(values, 'project') ?? '') || null,
    priority: oneOf<TaskPriority>('priority', PRIORITIES, 'normal'),
    due: readDue(textOf(values, 'due') ?? ''),
    needs: targetsIn(values.needs),
    partOf: targetsIn(values.part_of)[0] ?? null,
    created: readDue(textOf(values, 'created') ?? '')?.date ?? null,
    by: textOf(values, 'by'),
    // A board of another kind changes the status and leaves the claim behind: that counts for nothing.
    claimedBy: status === 'doing' || status === 'done' ? textOf(values, 'claimed_by') : null,
    claimedUntil: isClaimed ? readUntil(textOf(values, 'claimed_until')) : null,
    steps: { done: note.tasks.filter((step) => step.checked).length, all: note.tasks.length },
    question: status === 'waiting' ? openQuestion(log) : null,
    done: isOpen(status) ? null : (log.at(-1)?.date ?? null),
  }
}

/** A copy a conflict left behind is no second task, and neither is a template. */
function isAside(path: NotePath): boolean {
  return / \(conflict \d{4}-\d\d-\d\d \d\d-\d\d-\d\d /.test(baseName(path)) || /^templates\//i.test(path)
}

const typeOf = (note: Note): string => textOf(note.parsed.frontmatter, 'type')?.toLowerCase() ?? ''

/** A line that was filed or settled there (`guardian/reviewNote.ts`), or the heading of such lines when all were taken back. */
const FILED = /^[ \t]*[-*+] \[[ xX]\] .*\^[rp]-[0-9a-f]{16}[ \t\r]*$|^## (?:Found by AIs|Dismissed|Judged fine by AIs)[ \t\r]*$/im

/**
 * Whether a note holds what is to be looked at again. Its name and its type are
 * no proof of that, and it is `empty` then: people write reviews of books, too.
 */
function reviewIn(note: Note): 'filed' | 'empty' | null {
  const isNamed = sameName(baseName(note.path), 'Review.md')
  const isTyped = typeOf(note) === 'review'
  if ((isNamed || isTyped) && FILED.test(note.content)) return 'filed'
  return isNamed && isTyped ? 'empty' : null
}

/** Kept with the note, which is a new one whenever its text or path changes. */
const known = new WeakMap<Note, { task: Task | null; boxes?: Checkbox[] }>()

function look(note: Note): { task: Task | null; boxes?: Checkbox[] } {
  let seen = known.get(note)
  if (!seen) {
    seen = { task: isAside(note.path) || reviewIn(note) ? null : taskFrom(note.path, note.parsed) }
    known.set(note, seen)
  }
  return seen
}

/** The task a note is, or null. */
export const readTask = (note: Note): Task | null => look(note).task

/** Every task of the vault, by path. */
export function readTasks(notes: ReadonlyMap<NotePath, Note>): Task[] {
  const tasks: Task[] = []
  for (const note of notes.values()) {
    const task = readTask(note)
    if (task) tasks.push(task)
  }
  return tasks.sort((a, b) => comparePaths(a.path, b.path))
}

/**
 * The open checkboxes of the notes that are no tasks: those with a due date
 * first, then by note. Left out are copies of a conflict, templates, and the
 * review note, whose boxes are ticked in the review.
 */
export function checkboxes(notes: ReadonlyMap<NotePath, Note>): Checkbox[] {
  const found: Checkbox[] = []
  for (const note of notes.values()) {
    const seen = look(note)
    seen.boxes ??=
      isAside(note.path) || typeOf(note) === 'task' || reviewIn(note)
        ? []
        : note.parsed.tasks
            .filter((box) => !box.checked && box.text !== '')
            .map(({ line, text }) => ({ path: note.path, line, text, due: dueIn(text) }))
    found.push(...seen.boxes)
  }
  return found.sort(
    (a, b) => (a.due?.at ?? NEVER) - (b.due?.at ?? NEVER) || comparePaths(a.path, b.path) || a.line - b.line,
  )
}

/**
 * The folder the AI apps keep their notes in. A browser is not told, so it is
 * found by what is there: the review note, the conversations, a folder with the
 * usual name, and only then an empty review note and the most tasks: most AI apps may write nowhere else,
 * so a task put in the reader's own `Tasks` is one that none of them could take.
 * Of equals the shortest path.
 */
export function memoryFolder(notes: ReadonlyMap<NotePath, Note>): string {
  const best = (folders: ReadonlyMap<string, number>): string | undefined =>
    [...folders].sort(([a, x], [b, y]) => y - x || a.length - b.length || comparePaths(a, b))[0]?.[0]
  /** The folder that holds the folder `name` this note is in, however deep. */
  const holder = (path: NotePath, name: string): string | null => {
    const parts = dirName(path).split('/')
    const at = parts.findLastIndex((part) => sameName(part, name))
    return at === -1 ? null : parts.slice(0, at).join('/')
  }
  const reviews = new Map<string, number>()
  const empty = new Map<string, number>()
  const tasks = new Map<string, number>()
  const talks = new Map<string, number>()
  let usual: string | undefined
  const count = (folders: Map<string, number>, folder: string | null, by = 1): void => {
    if (folder !== null) folders.set(folder, (folders.get(folder) ?? 0) + by)
  }
  for (const note of notes.values()) {
    if (isAside(note.path)) continue
    const top = note.path.split('/', 1)[0]!
    if (top !== note.path && sameName(top, 'Memory')) usual ??= top
    const review = reviewIn(note)
    if (review) count(review === 'filed' ? reviews : empty, dirName(note.path), 0)
    if (readTask(note)) count(tasks, holder(note.path, 'Tasks') || null)
    if (note.parsed.allTags.some((tag) => sameName(tag, 'conversation'))) {
      count(talks, holder(note.path, 'Conversations') || null, 0)
    }
  }
  return best(reviews) ?? best(talks) ?? usual ?? best(empty) ?? best(tasks) ?? 'Memory'
}

/* ------------------------------------------------------------------ *
 * What waits for what
 * ------------------------------------------------------------------ */

const asBlocker = ({ title, path, status }: Task): Blocker => ({ title, path, status })

interface Waits {
  /** The tasks each one needs that are not done. */
  needs: Map<NotePath, Task[]>
  /** The parts of each one that are neither done nor cancelled. */
  parts: Map<NotePath, Task[]>
  lost: Map<NotePath, string[]>
}

function waitsOf(tasks: readonly Task[], byPath: ReadonlyMap<NotePath, Task>, resolve: Resolve): Waits {
  const waits: Waits = { needs: new Map(), parts: new Map(), lost: new Map() }
  const led = (target: string, from: NotePath): Task | undefined => {
    const path = resolve(target, from)
    return path === null ? undefined : byPath.get(path)
  }
  for (const task of tasks) {
    const needs = new Map<NotePath, Task>()
    const lost: string[] = []
    for (const target of task.needs) {
      const other = led(target, task.path)
      if (!other) lost.push(target)
      else if (other.status !== 'done') needs.set(other.path, other)
    }
    waits.needs.set(task.path, [...needs.values()])
    waits.lost.set(task.path, lost)
    const whole = task.partOf === null ? undefined : led(task.partOf, task.path)
    if (whole && isOpen(task.status)) {
      const parts = waits.parts.get(whole.path)
      if (parts) parts.push(task)
      else waits.parts.set(whole.path, [task])
    }
  }
  return waits
}

/**
 * The shortest way from a task back to itself, both ends included; null when
 * there is none, and `far` when that cannot be told within the depth followed.
 */
function wayBack(from: NotePath, next: (path: NotePath) => readonly Task[]): NotePath[] | 'far' | null {
  const cameFrom = new Map<NotePath, NotePath>()
  let edge: NotePath[] = [from]
  for (let depth = 0; edge.length > 0; depth += 1) {
    if (depth > DEPTH_LIMIT) return 'far'
    const beyond: NotePath[] = []
    for (const at of edge) {
      for (const { path } of next(at)) {
        if (path === from) {
          const way = [from]
          for (let step = at; step !== from; step = cameFrom.get(step)!) way.unshift(step)
          return [from, ...way]
        }
        if (cameFrom.has(path)) continue
        cameFrom.set(path, at)
        beyond.push(path)
      }
    }
    edge = beyond
  }
  return null
}

/** The tasks that may be in a cycle: all that neither wait for nothing nor are waited for by nothing. */
function tangled(tasks: readonly Task[], next: (path: NotePath) => readonly Task[]): Set<NotePath> {
  const left = new Set(tasks.map((task) => task.path))
  const ahead = new Map(tasks.map((task) => [task.path, next(task.path).map((other) => other.path)]))
  const behind = new Map<NotePath, NotePath[]>(tasks.map((task) => [task.path, []]))
  for (const [path, others] of ahead) for (const other of others) behind.get(other)!.push(path)
  for (const [out, back] of [
    [ahead, behind],
    [behind, ahead],
  ] as const) {
    const count = new Map([...left].map((path) => [path, out.get(path)!.filter((other) => left.has(other)).length]))
    const free = [...left].filter((path) => count.get(path) === 0)
    for (let path = free.pop(); path !== undefined; path = free.pop()) {
      left.delete(path)
      for (const other of back.get(path)!) {
        if (!left.has(other)) continue
        count.set(other, count.get(other)! - 1)
        if (count.get(other) === 0) free.push(other)
      }
    }
  }
  return left
}

/**
 * Why a task may not need `wanted.needs` or be part of `wanted.partOf`: the
 * sentence to show, or null when it may. `path` is null for a task that is
 * still to be made.
 */
export function waitsForItself(
  tasks: readonly Task[],
  path: NotePath | null,
  wanted: { title: string; needs?: readonly string[]; partOf?: string | null },
  resolve: Resolve,
): string | null {
  const here = path ?? ''
  const old = tasks.find((task) => task.path === here)
  const needs = (wanted.needs ?? old?.needs ?? []).map(targetOf)
  const partOf = wanted.partOf === undefined ? (old?.partOf ?? null) : wanted.partOf && targetOf(wanted.partOf)
  // It is about what it will wait for, so it counts as open even if it is done now.
  const it = { ...old, path: here, title: wanted.title, status: 'todo', needs, partOf: partOf || null } as Task
  const all = [...tasks.filter((task) => task !== old), it]
  const byPath = new Map(all.map((task) => [task.path, task]))
  const waits = waitsOf(all, byPath, resolve)
  const way = wayBack(here, (at) => [...(waits.needs.get(at) ?? []), ...(waits.parts.get(at) ?? [])])
  if (way === null) return null
  const makes = `That would make "${wanted.title}" wait for`
  if (way === 'far') return `${makes} more than ${DEPTH_LIMIT} tasks, one after the other.`
  return `${makes} itself: ${way.map((at) => byPath.get(at)!.title).join(', ')}.`
}

/** Why a task cannot be marked as done yet, or null. */
export function finishRefusal(card: Card): string | null {
  if (card.openParts.length === 0) return null
  const parts = card.openParts.map((part) => `"${part.title}"`).join(', ')
  return `"${card.task.title}" has parts that are not done: ${parts}.`
}

/* ------------------------------------------------------------------ *
 * The board
 * ------------------------------------------------------------------ */

const byText = (a: string, b: string): number => comparePaths(a.toLowerCase(), b.toLowerCase())
/** Nothing comes after everything. */
const byDate = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : comparePaths(a, b)

/** The order of the board: overdue, priority, due, created, title. */
export function compareCards(a: Card, b: Card): number {
  return (
    Number(b.overdue) - Number(a.overdue) ||
    PRIORITIES.indexOf(a.task.priority) - PRIORITIES.indexOf(b.task.priority) ||
    (a.task.due?.at ?? NEVER) - (b.task.due?.at ?? NEVER) ||
    byDate(a.task.created, b.task.created) ||
    byText(a.task.title, b.task.title) ||
    comparePaths(a.task.path, b.task.path)
  )
}

const isBlocked = (card: Card): boolean => card.blockedBy.length > 0 || card.cycle !== null

function columnOf(task: Task, me: string | undefined): ColumnId {
  if (!isOpen(task.status)) return 'done'
  if (task.status === 'waiting') return 'needsYou'
  // What the person has taken is being done, though it was meant for them.
  if (task.status === 'doing') return 'doing'
  return isForPerson(task.owner, me) ? 'needsYou' : 'todo'
}

/** `me` is what the person is called in the notes, when that is not `User`. */
export function boardOf(tasks: readonly Task[], now: number, resolve: Resolve, me?: string): Board {
  const all = new Map(tasks.map((task) => [task.path, task]))
  const waits = waitsOf(tasks, all, resolve)
  const next = (path: NotePath): Task[] => [...(waits.needs.get(path) ?? []), ...(waits.parts.get(path) ?? [])]
  const unclear = tangled(tasks, next)

  const columns: Record<ColumnId, Card[]> = { needsYou: [], todo: [], doing: [], done: [] }
  const byPath = new Map<NotePath, Card>()
  const owners = new Map<string, string>()
  let attention = 0
  for (const task of tasks) {
    const open = isOpen(task.status)
    const way = open && unclear.has(task.path) ? wayBack(task.path, next) : null
    const column = columnOf(task, me)
    const card: Card = {
      task,
      column,
      overdue: open && task.due !== null && task.due.at <= now,
      claimEnded: task.claimedUntil !== null && task.claimedUntil <= now,
      blockedBy: open ? waits.needs.get(task.path)!.map(asBlocker) : [],
      lostNeeds: open ? waits.lost.get(task.path)! : [],
      openParts: open ? (waits.parts.get(task.path) ?? []).map(asBlocker) : [],
      cycle: Array.isArray(way) ? way.map((path) => all.get(path)!.title) : null,
    }
    columns[column].push(card)
    byPath.set(task.path, card)
    const { claimedBy } = task
    const byPerson = task.status === 'doing' && task.claimedUntil === null
    const mine = isForPerson(task.owner, me) || (byPerson && (claimedBy === null || isForPerson(claimedBy, me)))
    if (column === 'needsYou' || (card.overdue && mine)) attention += 1
    for (const name of [task.owner, task.claimedBy, task.by]) {
      if (name && !isForPerson(name, me) && !owners.has(name.toLowerCase())) owners.set(name.toLowerCase(), name)
    }
  }
  const open = (a: Card, b: Card): number => Number(isBlocked(a)) - Number(isBlocked(b)) || compareCards(a, b)
  columns.needsYou.sort(open)
  columns.todo.sort(open)
  columns.doing.sort(compareCards)
  columns.done.sort(
    (a, b) =>
      byDate(b.task.done ?? '', a.task.done ?? '') ||
      byText(a.task.title, b.task.title) ||
      comparePaths(a.task.path, b.task.path),
  )
  return { columns, byPath, attention, owners: [...owners.values()].sort(byText) }
}

/* ------------------------------------------------------------------ *
 * Writing text into a note
 * ------------------------------------------------------------------ */

const endingIn = (text: string): string => (/^[^\n]*\r\n/.test(text) ? '\r\n' : '\n')

const PROBE = 'end of the text'
/** Whether a heading after `text` is one, and not part of a code block that was left open. */
const isClosed = (text: string): boolean =>
  extractHeadings(`${withoutHiding(text)}\n\n## ${PROBE}\n`, 0).some((heading) => heading.text === PROBE)

/**
 * The fence that ends a code block `text` leaves open, or ''. Without it
 * whatever comes after would be part of that, the log included.
 */
function closing(text: string): string {
  if (isClosed(text)) return ''
  const fences = [...text.matchAll(/^[ \t>\-+*\d.)]*(`{3,}|~{3,})/gm)].map((found) => found[1]!)
  return fences.reverse().find((fence) => isClosed(`${text}\n${fence}`)) ?? ''
}

/** What a person or an AI wrote, whole: with `\n`, and nothing left open. */
function whole(text: string): string {
  const plain = text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd()
  const end = closing(plain)
  return end === '' ? plain : `${plain}\n${end}`
}

/** A line of the log. The further lines of its text are indented, so that they stay in it. */
function logEntry(name: string, text: string, now: number): string {
  // A list it begins with is that of the log line.
  const said = whole(text).replace(/^[ \t]*- /, '')
  // What would end the name for whoever reads the line.
  const by = oneLine(name.replace(/[()[\]{}:]/g, ' '))
  const head = `- ${dayOf(now)} ${clockOf(now)} (${by || 'User'}):`
  const [first = '', ...rest] = said.split('\n')
  const lines = rest.map((line) => (line.trim() === '' ? '' : `  ${line.trimEnd()}`))
  // A code block begins on a line of its own: behind the name it would be none.
  if (/^\s*(?:`{3}|~{3})/.test(first)) return [head, `  ${first.trimEnd()}`, ...lines].join('\n')
  return [`${head} ${first.trim()}`, ...lines].join('\n')
}

/** `text` with a line at the end of its log, and with a log if it had none. */
function withLog(text: string, entry: string): string {
  const ending = endingIn(text)
  const written = entry.replaceAll('\n', ending)
  const note = parse(text)
  const log = logSection(note)
  if (log) {
    const at = note.bodyOffset + log.textEnd
    const gap = note.body.slice(log.start, log.textEnd).includes('\n') ? ending : ending + ending
    return text.slice(0, at) + gap + written + (text.slice(at) || ending)
  }
  const above = text.endsWith('\n') ? text : text + ending
  const open = closing(note.body)
  const closed = open === '' ? above : above + open + ending
  // Blank lines that are there will do.
  const gap = /\n[ \t]*\r?\n$/.test(closed) ? '' : ending
  return `${closed}${gap}## Log${ending}${ending}${written}${ending}`
}

/* ------------------------------------------------------------------ *
 * Writing properties
 * ------------------------------------------------------------------ */

type Edited = { source: string; refused?: string }

/**
 * `editProperty` without a property, but with the comments above it.
 *
 * `editProperty` takes those along, as they are about the property as a rule.
 * Claims are put at the end of the block, below whatever a person had written
 * last there, so a comment above one is somebody's text about something else.
 */
function withoutProperty(source: string, key: string): Edited {
  const edited = editProperty(source, key, undefined)
  const gone = source.length - edited.source.length
  if (edited.refused !== undefined || gone === 0) return edited
  let from = 0
  while (from < edited.source.length && source[from] === edited.source[from]) from += 1
  // The same text can be left by a cut in more places than one: then it is the one that holds a comment.
  for (let at = from; at > 0; at = source.lastIndexOf('\n', at - 2) + 1) {
    if (source[at - 1] !== '\n' || source.slice(0, at) + source.slice(at + gone) !== edited.source) continue
    const above = /^(?:[ \t]*(?:#[^\n]*)?\r?\n)*/.exec(source.slice(at, at + gone))![0]
    if (above.includes('#')) return { source: source.slice(0, at) + above + source.slice(at + gone) }
  }
  return edited
}

type Change = readonly [key: string, value: PropertyValue | undefined]

/** Several properties set or, with undefined, removed. All of them, or the reason why not. */
function withProperties(source: string, changes: readonly Change[]): Edited {
  let text = source
  for (const [key, value] of changes) {
    const edited = value === undefined ? withoutProperty(text, key) : editProperty(text, key, value)
    if (edited.refused !== undefined) return { source, refused: edited.refused }
    text = edited.source
  }
  return { source: text }
}

/** `text` without what a claim left behind, once the task is no longer being done. */
function withoutOldClaim(text: string): string {
  const status = taskFrom('', parse(text))?.status
  if (status === undefined || status === 'doing') return text
  const old = ['claimed_until', 'claim', ...(status === 'done' ? [] : ['claimed_by'])]
  // One that cannot be removed safely is ignored by every reader: no reason to refuse the rest.
  return old.reduce((left, key) => withoutProperty(left, key).source, text)
}

/* ------------------------------------------------------------------ *
 * The edits
 * ------------------------------------------------------------------ */

const NO_TASK = 'This note is not a task any more. Open it to see what it says.'

/** An edit of a task: what `change` makes of the text as it is now. */
function onTask(change: (task: Task, text: string) => ReturnType<TextEdit> | Edited): TextEdit {
  return (text) => {
    const task = taskFrom('This task', parse(text))
    if (!task) return { refused: NO_TASK }
    const result = change(task, text)
    if (result === null) return null
    if (typeof result !== 'string' && result.refused !== undefined) return { refused: result.refused }
    const next = withoutOldClaim(typeof result === 'string' ? result : (result as Edited).source)
    return next === text ? null : next
  }
}

/** The properties and the log line of one step, together or not at all. */
function step(text: string, changes: readonly Change[], entry: string | null): Edited {
  const edited = withProperties(text, changes)
  if (edited.refused !== undefined || entry === null) return edited
  return { source: withLog(edited.source, entry) }
}

const doneAlready = (task: Task): { refused: string } => {
  const who = [otherName(task.claimedBy ?? ''), task.done].filter(Boolean).join(', ')
  return { refused: `"${task.title}" is done already${who && ` (${who})`}.` }
}

/** The refusal when somebody is at a task whom the person was not shown there. */
function heldByAnother(task: Task, seen: string | null | undefined, now: number): { refused: string } | null {
  const by = task.claimedBy
  if (seen === undefined || by === null || (seen !== null && sameName(by, seen))) return null
  const until = task.claimedUntil === null ? '' : ` until ${momentOf(task.claimedUntil, now)}`
  return { refused: `"${task.title}" is being done by ${task.claimedUntil === null ? otherName(by) : named(by, 'ai')}${until}.` }
}

const link = (target: string): string => `[[${target}]]`

/** The person has one name as an owner, so that every AI app knows it; anyone has none. */
const ownerText = (owner: string): string =>
  PERSON.includes(owner.toLowerCase()) ? 'user' : isAnyone(owner) ? '' : owner

/** What a field is written as; undefined removes it. */
function fieldValue(text: string, key: TaskField, value: string | readonly string[] | null): PropertyValue | undefined {
  const given = (Array.isArray(value) ? (value as readonly string[]) : [value as string | null]).flatMap((one) => {
    const line = oneLine(one ?? '')
    return line === '' ? [] : [line]
  })
  if (given.length === 0) return undefined
  if (key === 'due') return dueText(readDue(given[0]!)!)
  if (key === 'owner') return ownerText(given[0]!) || undefined
  if (key !== 'needs' && key !== 'part_of') return given[0]!
  // One that is there already keeps its spelling, its alias included.
  const there = linksIn(parseFrontmatter(text).frontmatter[key])
  const links = [...new Set(given.map(targetOf))]
    .filter((target) => target !== '')
    .map((target) => there.find((one) => targetOf(one) === target) ?? link(target))
  return key === 'needs' ? links : links[0]
}

/** The checkbox a person saw at `line`: there, or wherever its text is now, if that is one place. */
function boxOf(text: string, line: number, said: string): TaskRef | 'done' | null {
  const same = parse(text).tasks.filter((box) => box.text === said)
  const there = same.find((box) => box.line === line)
  if (there) return there.checked ? 'done' : there
  const open = same.filter((box) => !box.checked)
  if (open.length === 1) return open[0]!
  return open.length === 0 && same.length === 1 ? 'done' : null
}

const MOVED = 'That line has changed. Open the note to see it.'

/** Each gives a `TextEdit` for `changeNote`. `name` is what the person is called in the notes. */
export const edits = {
  /**
   * The person does it themselves, whoever else is at it. `seen` is who they were
   * shown to be (`task.claimedBy`): when an AI has taken it since, its claim is
   * not ended by somebody who does not know of it.
   */
  take: (name: string, now: number, seen?: string | null): TextEdit =>
    onTask((task, text) => {
      if (task.status === 'done') return doneAlready(task)
      if (task.status === 'cancelled') return { refused: `"${task.title}" was cancelled. Reopen it first.` }
      const { claimedBy, claimedUntil } = task
      const ended = claimedUntil !== null && claimedUntil <= now
      if (task.status === 'doing' && !ended) {
        if (claimedUntil === null && claimedBy !== null && sameName(claimedBy, name)) return null
        const unseen = heldByAnother(task, seen, now)
        if (unseen) return unseen
      }
      const known = ended && claimedUntil > 0 && claimedBy !== null
      const over = known ? ` The claim of ${claimedBy} ended at ${momentOf(claimedUntil, now)}.` : ''
      const mine: Change[] = [
        ['status', 'doing'],
        ['claimed_by', oneLine(name)],
        ['claimed_until', undefined],
        ['claim', undefined],
      ]
      return step(text, mine, logEntry(name, `Claimed.${over}`, now))
    }),

  /** Done, with what came of it. Whoever was at it stays named as the one who did it. */
  finish: (name: string, result: string, now: number): TextEdit =>
    onTask((task, text) => {
      const said = result.trim() === '' ? null : logEntry(name, result, now)
      // Finished by somebody else meanwhile: what was typed is still kept.
      if (task.status === 'done') return step(text, [], said)
      const by = (task.status === 'doing' ? task.claimedBy : null) ?? oneLine(name)
      const changes: Change[] = [
        ['status', 'done'],
        ['claimed_by', by],
      ]
      return step(text, changes, said ?? logEntry(name, 'Done.', now))
    }),

  /** The answer to a question. It is kept even when somebody else has answered or moved the task meanwhile. */
  answer: (name: string, answer: string, now: number): TextEdit =>
    onTask((task, text) => {
      if (answer.trim() === '') return null
      const changes: Change[] = task.status === 'waiting' ? [['status', 'todo']] : []
      // A code block stays one, on lines of its own.
      const gap = /^\s*(?:`{3}|~{3})/.test(answer) ? '\n' : ' '
      return step(text, changes, logEntry(name, `${ANSWER}${gap}${answer.trim()}`, now))
    }),

  reopen: (name: string, now: number): TextEdit =>
    onTask((task, text) =>
      isOpen(task.status) ? null : step(text, [['status', 'todo']], logEntry(name, 'Reopened.', now)),
    ),

  /** "Hand back", and "Take back from …". `seen` as with `take`. */
  release: (name: string, now: number, seen?: string | null): TextEdit =>
    onTask((task, text) => {
      if (task.status !== 'doing') return null
      const unseen = heldByAnother(task, seen, now)
      if (unseen) return unseen
      const by = task.claimedBy
      const said = by === null || isForPerson(by, name) ? 'Handed back.' : `Taken back from ${by}.`
      return step(text, [['status', 'todo']], logEntry(name, said, now))
    }),

  cancel: (name: string, now: number): TextEdit =>
    onTask((task, text) => {
      if (task.status === 'cancelled') return null
      if (task.status === 'done') return doneAlready(task)
      return step(text, [['status', 'cancelled']], logEntry(name, 'Cancelled.', now))
    }),

  addLog: (name: string, said: string, now: number): TextEdit =>
    onTask((_task, text) => (said.trim() === '' ? null : withLog(text, logEntry(name, said, now)))),

  /** One field of the form. Null or nothing removes it; links are given without brackets. */
  setField: (key: TaskField, value: string | readonly string[] | null): TextEdit =>
    onTask((task, text) => {
      if (key === 'due' && typeof value === 'string' && value.trim() !== '' && !readDue(value)) {
        return { refused: '`due` must look like 2026-12-30 or 2026-12-30T14:00.' }
      }
      const written = fieldValue(text, key, value)
      if (Array.isArray(written)) {
        if (written.length > NEEDS_LIMIT) return { refused: `A task can need at most ${NEEDS_LIMIT} others.` }
        if (written.map(targetOf).join('\n') === task.needs.join('\n')) return null
      }
      // Reads the same already, whatever it looks like.
      if (key === 'priority' && (written ?? 'normal') === task.priority) return null
      if (key === 'due' && task.due && written === dueText(task.due)) return null
      if (key === 'part_of' && written !== undefined && targetOf(written as string) === task.partOf) return null
      return step(text, [[key, written]], null)
    }),

  /** The heading. The file keeps its name; renaming that is for `renameNote`. */
  setTitle: (title: string): TextEdit =>
    onTask((_task, text) => {
      const wanted = [...oneLine(title)].slice(0, TITLE_LIMIT).join('').trimEnd()
      if (wanted === '') return null
      const note = parse(text)
      const heading = titleHeading(note)
      if (heading?.text === wanted) return null
      if (heading) {
        const start = note.bodyOffset + heading.start
        return text.slice(0, start) + `# ${wanted}` + text.slice(start + /^[^\r\n]*/.exec(text.slice(start))![0].length)
      }
      const ending = endingIn(text)
      const gap = /^\r?\n/.test(note.body) || note.body === '' ? ending : ending + ending
      return `${text.slice(0, note.bodyOffset)}# ${wanted}${gap}${note.body}`
    }),

  /** The text between the title and the log. `before` is what `descriptionOf` gave when it was opened. */
  setDescription: (before: string, description: string): TextEdit =>
    onTask((_task, text) => {
      const note = parse(text)
      const { from, to } = descriptionIn(note)
      const now = plainText(note.body.slice(from, to))
      const wanted = whole(description)
      if (now === wanted) return null
      if (now !== before) {
        return { refused: 'The description has changed meanwhile. Open the note to see it; nothing was saved.' }
      }
      const ending = endingIn(text)
      const above = text.slice(0, note.bodyOffset + from).replace(/\r?\n$/, '')
      const below = note.body.slice(to)
      const blank = ending + ending
      const body = wanted.replaceAll('\n', ending)
      const parts = [above, body, below].filter((part) => part !== '')
      return parts.join(blank) + (below === '' ? ending : '')
    }),

  /** Several edits as one save: all of them, or none when one is refused. */
  together:
    (...all: TextEdit[]): TextEdit =>
    (text) => {
      let next = text
      for (const edit of all) {
        const result = edit(next)
        if (result !== null && typeof result !== 'string') return result
        next = result ?? next
      }
      return next === text ? null : next
    },

  /** Ticks a checkbox in any note, found by its text (`Checkbox`). */
  tick:
    (line: number, said: string): TextEdit =>
    (text) => {
      const box = boxOf(text, line, said)
      if (box === null) return { refused: MOVED }
      return box === 'done' ? null : `${text.slice(0, box.start)}[x]${text.slice(box.start + 3)}`
    },

  /** The text of a checkbox becomes a link to the task made of it; the box stays. */
  linkBox:
    (line: number, said: string, target: string): TextEdit =>
    (text) => {
      const box = boxOf(text, line, said)
      if (box === null || box === 'done') return { refused: MOVED }
      const written = /^[^\r\n]*/.exec(text.slice(box.start + 3))![0]
      // Not shown to the person, so not in the task either: it stays on its line.
      const hidden = written.match(/%%.*?%%/g) ?? []
      const { id } = splitBlockId(written.trimEnd())
      const kept = [link(target), ...hidden, ...(id === '' ? [] : [`^${id}`])].join(' ')
      return `${text.slice(0, box.start + 3)} ${kept}${text.slice(box.start + 3 + written.length)}`
    },
}

const plainText = (text: string): string => text.replaceAll('\r\n', '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd()

/** Where the description stands in the body: below the title, above the log. */
function descriptionIn(note: Parsed): { from: number; to: number } {
  const title = titleHeading(note)
  const log = logSection(note)
  const from = title === null ? 0 : title.start + /^[^\r\n]*/.exec(note.body.slice(title.start))![0].length
  return { from, to: Math.max(from, log?.start ?? note.body.length) }
}

/** What a task says between its title and its log, for the form. */
export function descriptionOf(content: string): string {
  const note = parse(content)
  const { from, to } = descriptionIn(note)
  return plainText(note.body.slice(from, to))
}

/* ------------------------------------------------------------------ *
 * New tasks
 * ------------------------------------------------------------------ */

export interface NewTask {
  title: string
  description?: string
  owner?: string | null
  project?: string | null
  priority?: TaskPriority
  due?: string | null
  /** Targets of links, with or without brackets. */
  needs?: readonly string[]
  partOf?: string | null
  by: string
  now: number
}

/** The text of a new task. A title that is too long for a heading is kept whole in the text. */
export function newTask(input: NewTask): string {
  const full = oneLine(input.title)
  const title = [...full].slice(0, TITLE_LIMIT).join('').trimEnd()
  const values: Record<string, unknown> = { type: 'task', status: 'todo' }
  const set = (key: string, value: string | null | undefined): void => {
    const line = oneLine(value ?? '')
    if (line !== '') values[key] = line
  }
  set('owner', ownerText(oneLine(input.owner ?? '')))
  set('project', input.project)
  if (input.priority !== 'normal') set('priority', input.priority)
  const due = readDue(input.due ?? '')
  set('due', due ? dueText(due) : input.due)
  const needs = targetsIn(input.needs)
  if (needs.length > 0) values.needs = needs.map(link)
  const partOf = targetsIn(input.partOf)[0]
  if (partOf !== undefined) values.part_of = link(partOf)
  values.created = dayOf(input.now)
  set('by', input.by)

  const said = whole([...(title === full ? [] : [full]), input.description ?? ''].join('\n\n'))
  return `---\n${serializeFrontmatter(values)}\n---\n# ${title}\n${said === '' ? '' : `\n${said}\n`}`
}

/** Names Windows gives to devices, whatever follows the dot. */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i

/** A title as the name of a file that every system and a `[[link]]` can hold. As `file_name` in the memory. */
function fileNameOf(title: string): string {
  const words = title.trim().replace(/\.md$/i, '').replace(/[\0-\x1f\x7f-\x9f\\/:*?"<>|#^[\]]/g, ' ')
  const name = words.replace(/\s+/g, ' ').replace(/^[. ]+/, '')
  const short = [...name].slice(0, 80).join('').replace(/[. ]+$/, '')
  // Before the dot, for `aux. cable_` is a device still.
  return DEVICE.test(short) ? short.replace(/ *(?:\.|$)/, '_$&') : short || 'Task'
}

/**
 * Where a new task goes in `folder`: under its title, or that with ` 2`, ` 3`
 * up to ` 99`. Null when all of them are taken.
 */
export function taskPath(folder: string, title: string, taken: (path: NotePath) => boolean): NotePath | null {
  const name = fileNameOf(title)
  for (let nth = 1; nth < 100; nth += 1) {
    const path = `${folder === '' ? '' : `${folder}/`}${name}${nth === 1 ? '' : ` ${nth}`}.md`
    if (!taken(path)) return path
  }
  return null
}

/* ------------------------------------------------------------------ *
 * Renames
 * ------------------------------------------------------------------ */

const withoutMd = (path: string): string => path.replace(/\.md$/i, '')

/**
 * The text of a task after the note `from` became `to`, with its links in
 * `needs` and `part_of` leading where they did. Links in properties are not in
 * the index, so nothing else moves them along.
 *
 * `path` is where the task itself was before the rename. As with the links in
 * the text, a bare name stays one while it still finds the note.
 */
export function renameInTask(
  content: string,
  path: NotePath,
  from: NotePath,
  to: NotePath,
  before: Resolve,
  after: Resolve,
): string {
  return from === to ? content : moveInTask(content, path, (one) => (one === from ? to : one), before, after)
}

/** `renameInTask` for any number of notes: `ends` gives where each is now. */
export function moveInTask(
  content: string,
  path: NotePath,
  ends: (path: NotePath) => NotePath,
  before: Resolve,
  after: Resolve,
): string {
  const { frontmatter } = parseFrontmatter(content)
  if (!isTask(frontmatter)) return content
  const here = ends(path)

  const renamed = (written: string): string => {
    const target = targetOf(written)
    const was = target === '' ? null : before(target, path)
    if (was === null) return written
    const wanted = ends(was)
    const last = target.slice(target.search(/[^\\/]*$/))
    // An alias is no name of the file: renaming that does not change it.
    const named = was !== wanted && sameName(withoutMd(last), withoutMd(baseName(was)))
    if (after(target, here) === wanted && (!named || staysRight(target, here, was, wanted))) return written
    const find = (name: string): NotePath | null => (/[[\]|\n]/.test(name) ? null : after(name, here))
    const whole = /\.md$/i.test(last) ? wanted : withoutMd(wanted)
    // A name with a `#` in it would lead elsewhere, or nowhere for good.
    const replacement = spellLink(wanted, target, find, folderOf(here)) ?? (/[#^[\]|\n]/.test(whole) || find(whole) !== null ? target : whole)
    const at = written.indexOf(target)
    return written.slice(0, at) + replacement + written.slice(at + target.length)
  }

  let text = content
  for (const key of ['needs', 'part_of']) {
    const value = Object.hasOwn(frontmatter, key) ? frontmatter[key] : undefined
    const next = Array.isArray(value)
      ? value.map((one: unknown) => (typeof one === 'string' ? renamed(one) : one))
      : typeof value === 'string'
        ? renamed(value)
        : value
    // What cannot be changed safely stays as it is, and is then shown as a need that was not found.
    if (next !== undefined) text = editProperty(text, key, next as PropertyValue).source
  }
  return text
}

/** A task without `needs` and `part_of` that lead to itself, as two that were joined can have: it would wait for ever. */
export function needsWithoutItself(content: string, path: NotePath, resolve: Resolve): string {
  const { frontmatter } = parseFrontmatter(content)
  if (!isTask(frontmatter)) return content
  let text = content
  for (const key of ['needs', 'part_of']) {
    const links = Object.hasOwn(frontmatter, key) ? linksIn(frontmatter[key]) : []
    const left = links.filter((link) => resolve(targetOf(link), path) !== path)
    if (left.length < links.length) text = editProperty(text, key, left.length === 0 ? undefined : left).source
  }
  return text
}
