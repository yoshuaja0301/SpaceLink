import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Note, NotePath } from '../types'
import { buildIndex, resolveLinkTarget } from './graph'
import { editProperty, type PropertyValue } from './markdown/frontmatter'
import { parseNote } from './markdown/parse'
import {
  boardOf,
  checkboxes,
  compareCards,
  descriptionOf,
  dueIn,
  edits,
  finishRefusal,
  isForPerson,
  isMeantFor,
  memoryFolder,
  newTask,
  readDue,
  readTask,
  readTasks,
  renameInTask,
  taskPath,
  waitsForItself,
  type Resolve,
  type Task,
  type TaskPriority,
  type TextEdit,
} from './tasks'

/** The cases the memory of the AI apps is tested with too, so that both read and write the same notes. */
const SHARED = join(process.cwd(), 'crates/spacelink-memory/tests/tasks')
const shared = <T>(name: string): T => JSON.parse(readFileSync(join(SHARED, name), 'utf8')) as T

type Lines = string[]
const textOf = (lines: Lines, crlf = false): string => lines.join(crlf ? '\r\n' : '\n')

function note(path: NotePath, content: string): Note {
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')
  return { path, name, content, lineEnding: '\n', mtime: 0, parsed: parseNote(content, `${name}.md`) }
}

const vault = (files: Record<string, string>): Map<NotePath, Note> =>
  new Map(Object.entries(files).map(([path, content]) => [path, note(path, content)]))

function resolverOf(notes: Map<NotePath, Note>): Resolve {
  const index = buildIndex(notes)
  return (target, from) => resolveLinkTarget(target, from, index)
}

const task = (properties: string, body = ''): string =>
  `---\ntype: task\n${properties}${properties && '\n'}---\n${body}`
const at = (time: string): number => new Date(time).getTime()
const NOW = at('2026-12-23T14:05')
const utc = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`

function changed(edit: TextEdit, text: string): string {
  const result = edit(text)
  if (typeof result !== 'string') throw new Error(`Not changed: ${JSON.stringify(result)}`)
  return result
}

/* ------------------------------------------------------------------ *
 * The cases both languages share
 * ------------------------------------------------------------------ */

describe('the shared cases', () => {
  interface PropertyCase {
    name: string
    text: Lines
    key: string
    value: PropertyValue | null
    want?: Lines
    refused?: string
    crlf?: boolean
  }
  it.each(shared<PropertyCase[]>('properties.json').map((one) => [one.name, one] as const))(
    'property: %s',
    (_name, one) => {
      const text = textOf(one.text, one.crlf)
      const edited = editProperty(text, one.key, one.value ?? undefined)
      expect(edited.refused).toBe(one.refused)
      expect(edited.source).toBe(one.want ? textOf(one.want, one.crlf) : text)
    },
  )

  interface ReadCase {
    name: string
    path: string
    text?: Lines
    note?: string
    crlf?: boolean
    task:
      | (Omit<Task, 'path' | 'due' | 'claimedUntil'> & {
          due: { date: string; time: string | null } | null
          claimedUntil: string | null
        })
      | null
  }
  it.each(shared<ReadCase[]>('read.json').map((one) => [one.name, one] as const))('read: %s', (_name, one) => {
    const text = one.note ? readFileSync(join(SHARED, one.note), 'utf8') : textOf(one.text!, one.crlf)
    const read = readTask(note(one.path, text))
    if (one.task === null || read === null) return expect(read).toBe(one.task)
    const { path, due, claimedUntil, ...rest } = read
    expect(path).toBe(one.path)
    expect({
      ...rest,
      due: due && { date: due.date, time: due.time },
      claimedUntil: claimedUntil === null ? null : utc(claimedUntil),
    }).toEqual(one.task)
  })

  interface LogCase {
    name: string
    text: Lines
    at: string
    by: string
    says: string
    want: Lines
    crlf?: boolean
  }
  it.each(shared<LogCase[]>('log.json').map((one) => [one.name, one] as const))('log: %s', (_name, one) => {
    const next = changed(edits.addLog(one.by, one.says, at(one.at)), textOf(one.text, one.crlf))
    expect(next).toBe(textOf(one.want, one.crlf))
  })

  interface NewCase {
    name: string
    on: string
    by: string
    title: string
    description?: string
    owner?: string
    project?: string
    priority?: TaskPriority
    due?: string
    needs?: string[]
    partOf?: string
    want: Lines
  }
  it.each(shared<NewCase[]>('new.json').map((one) => [one.name, one] as const))('new: %s', (_name, one) => {
    expect(newTask({ ...one, now: at(`${one.on}T12:00`) })).toBe(textOf(one.want))
  })

  interface Move {
    name: string
    who: string
    does: string
    at: string
    by: string
    says?: string
    text: Lines
    want: Lines
  }
  const person: Record<string, (one: Move) => TextEdit> = {
    take: (one) => edits.take(one.by, at(one.at)),
    finish: (one) => edits.finish(one.by, one.says ?? '', at(one.at)),
    answer: (one) => edits.answer(one.by, one.says ?? '', at(one.at)),
    reopen: (one) => edits.reopen(one.by, at(one.at)),
    release: (one) => edits.release(one.by, at(one.at)),
    cancel: (one) => edits.cancel(one.by, at(one.at)),
  }
  const moves = shared<Move[]>('moves.json')
  it.each(moves.filter((one) => one.who === 'person').map((one) => [one.name, one] as const))(
    'move: %s',
    (_name, one) => expect(changed(person[one.does]!(one), textOf(one.text))).toBe(textOf(one.want)),
  )
  it('reads what every move wrote', () => {
    const status: Record<string, string> = {
      claim: 'doing',
      report: 'doing',
      take: 'doing',
      finish: 'done',
      answer: 'todo',
      reopen: 'todo',
      release: 'todo',
      cancel: 'cancelled',
    }
    for (const one of moves) {
      const read = readTask(note('Memory/Tasks/A.md', textOf(one.want)))!
      expect(read.status, one.name).toBe(status[one.does] ?? one.does)
      if (read.status === 'doing' || read.status === 'done') expect(read.claimedBy, one.name).toBe(one.by)
      expect(read.claimedUntil !== null, one.name).toBe(one.who === 'ai' && read.status === 'doing')
    }
  })

  // The id of the app is only known to the memory.
  const owners = shared<{ name: string; owner: string; app: string; id?: string; fits: boolean }[]>('owners.json')
  it.each(owners.filter((one) => one.id === undefined).map((one) => [one.name, one] as const))(
    'owner: %s',
    (_name, one) => expect(isMeantFor(one.owner, one.app)).toBe(one.fits),
  )

  it('orders, blocks and finds cycles in the same way', () => {
    const one = shared<{
      now: string
      notes: Record<string, Lines>
      order: string[]
      overdue: string[]
      blockedBy: Record<string, string[]>
      lostNeeds: Record<string, string[]>
      openParts: Record<string, string[]>
      cycles: Record<string, string[]>
    }>('order.json')
    const notes = vault(Object.fromEntries(Object.entries(one.notes).map(([path, lines]) => [path, textOf(lines)])))
    const board = boardOf(readTasks(notes), at(one.now), resolverOf(notes))
    const cards = [...board.byPath.values()].filter((card) => card.column !== 'done').sort(compareCards)
    expect(cards.map((card) => card.task.title)).toEqual(one.order)
    expect(cards.filter((card) => card.overdue).map((card) => card.task.title)).toEqual(one.overdue)
    const said = (what: (card: (typeof cards)[number]) => string[] | null): Record<string, string[]> =>
      Object.fromEntries(
        cards.map((card) => [card.task.title, what(card) ?? []] as const).filter(([, all]) => all.length > 0),
      )
    expect(said((card) => card.blockedBy.map((other) => other.title))).toEqual(one.blockedBy)
    expect(said((card) => card.lostNeeds)).toEqual(one.lostNeeds)
    expect(said((card) => card.openParts.map((other) => other.title))).toEqual(one.openParts)
    expect(said((card) => card.cycle)).toEqual(one.cycles)
  })
})

/* ------------------------------------------------------------------ *
 * Dates
 * ------------------------------------------------------------------ */

describe('due dates', () => {
  it('passes at the end of the day, or at its time', () => {
    expect(readDue('2026-12-30')!.at).toBe(at('2026-12-31T00:00'))
    expect(readDue('2026-12-31')!.at).toBe(at('2027-01-01T00:00'))
    expect(readDue('2026-12-30T14:00')!.at).toBe(at('2026-12-30T14:00'))
  })

  it.each([
    ['\u{1F4C5} 2026-12-30', '2026-12-30', null],
    ['Pay \u{1F4C5}\uFE0F2026-12-30 now', '2026-12-30', null],
    ['Pay [due:: 2026-12-30]', '2026-12-30', null],
    ['Pay (due 2026-12-30)', '2026-12-30', null],
    ['Pay (Due: 2026-12-30 09:15)', '2026-12-30', '09:15'],
    ['Pay @due(2026-12-30T09:15)', '2026-12-30', '09:15'],
    // The first spelling of the list, wherever it stands.
    ['(due 2026-01-01) \u{1F4C5} 2026-12-30', '2026-12-30', null],
    // One that is no date does not hide the next.
    ['\u{1F4C5} 2026-02-30 (due 2026-12-30)', '2026-12-30', null],
  ])('finds the one in %s', (text, date, time) => {
    expect(dueIn(text)).toMatchObject({ date, time })
  })

  it.each([
    'Pay 2026-12-30',
    'Pay (2026-12-30)',
    'due 2026-12-30',
    '(overdue 2026-12-30)',
    '(due 2026-13-30)',
    '(due 2026-12-300)',
    '\u{1F4C5} 2026-12-301',
    '[due: 2026-12-30]',
    '\u{1F6EB} 2026-12-30',
  ])('finds none in %s', (text) => {
    expect(dueIn(text)).toBeNull()
  })
})

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

describe('reading', () => {
  it('knows a task again as long as its note is the same one', () => {
    const one = note('A.md', task(''))
    expect(readTask(one)).toBe(readTask(one))
  })

  it('puts a link without quotes and with a comma in its name together again', () => {
    expect(readTask(note('A.md', task('needs:\n  - [[Buy, then sell]]')))!.needs).toEqual(['Buy, then sell'])
  })

  it('says who the person is', () => {
    for (const owner of ['user', 'User', 'me', 'human', 'The user', 'ann']) expect(isForPerson(owner, 'Ann')).toBe(true)
    for (const owner of [null, 'Claude', 'Annie', 'a user']) expect(isForPerson(owner, 'Ann')).toBe(false)
  })

  it('lists the open checkboxes of notes that are no tasks', () => {
    const notes = vault({
      'B.md': '---\na: 1\n---\n- [ ] later (due 2026-12-31)\n- [x] done\n- [ ] \n- [ ] plain\n```\n- [ ] code\n```',
      'A.md': 'text\n- [ ] first\n- [ ] soon \u{1F4C5} 2026-12-24',
      'Tasks/T.md': task('', '- [ ] a step'),
      'Tasks/T (conflict 2026-12-23 14-05-11 3f9a).md': task('', '- [ ] a step'),
      'A (conflict 2026-12-23 14-05-11 3f9a).md': '- [ ] first',
      'Templates/Day.md': '- [ ] water the plants',
      'Memory/Review.md': '---\ntype: review\n---\n- [ ] a finding',
    })
    expect(checkboxes(notes).map(({ path, line, text }) => [path, line, text])).toEqual([
      ['A.md', 3, 'soon \u{1F4C5} 2026-12-24'],
      ['B.md', 4, 'later (due 2026-12-31)'],
      ['A.md', 2, 'first'],
      ['B.md', 7, 'plain'],
    ])
  })

  it('finds the folder the AI apps write in', () => {
    const talk = '---\ntags: [conversation]\n---\n'
    expect(memoryFolder(vault({ 'A.md': 'x' }))).toBe('Memory')
    expect(memoryFolder(vault({ 'AI/Conversations/2026/C.md': talk, 'Home.md': talk }))).toBe('AI')
    expect(memoryFolder(vault({ 'AI/Conversations/C.md': talk, 'Brain/Tasks/T.md': task('') }))).toBe('AI')
    // Where the AI apps write comes before where the reader keeps tasks of their own.
    expect(memoryFolder(vault({ 'memory/About me.md': 'x', 'Work/Tasks/T.md': task('') }))).toBe('memory')
    expect(memoryFolder(vault({ 'Memory.md': 'x', 'Work/Tasks/T.md': task('') }))).toBe('Work')
    const more = { 'Long name/Tasks/A.md': task(''), 'Long name/Tasks/B.md': task(''), 'X/Tasks/A.md': task('') }
    expect(memoryFolder(vault(more))).toBe('Long name')
    expect(memoryFolder(vault({ 'B/Tasks/A.md': task(''), 'A/Tasks/A.md': task('') }))).toBe('A')
    expect(memoryFolder(vault({ ...more, 'Z/Review.md': '---\ntype: review\n---\n' }))).toBe('Z')
    expect(memoryFolder(vault({ 'Tasks/A.md': task('') }))).toBe('Memory')
    // What somebody wrote about a book is no list of what to look at again.
    const review = '---\ntype: review\n---\n'
    expect(memoryFolder(vault({ 'Books/Dune.md': review, 'Memory/Review.md': review }))).toBe('Memory')
    expect(memoryFolder(vault({ 'Books/Dune.md': review, 'AI/Conversations/C.md': talk }))).toBe('AI')
  })

  it('takes a review for the list of findings only when something was filed in it', () => {
    // Of a book that is called `Review`, or of a year: the folder is not where the AI apps write.
    const stray = '---\ntype: review\n---\nA good read.\n- [ ] lend it to Ana'
    const list = '---\ntype: review\n---\n# Review\n\n- [x] 2026-12-23: past-date in [[Offers]] ^r-90ab3344cc1d2e5f\n'
    const talk = '---\ntags: [conversation]\n---\n'
    expect(memoryFolder(vault({ 'A/Review.md': stray, 'Memory/About me.md': 'x' }))).toBe('Memory')
    expect(memoryFolder(vault({ 'A/Review.md': stray, 'Brain/Conversations/C.md': talk }))).toBe('Brain')
    expect(memoryFolder(vault({ 'A/Review.md': stray, 'Memory/Review.md': list }))).toBe('Memory')
    expect(memoryFolder(vault({ 'A/Review.md': stray, 'Brain/Review.md': list, 'Memory/x.md': 'x' }))).toBe('Brain')
    // Everything in it was shown again: the headings are left, and say what it is.
    expect(memoryFolder(vault({ 'Brain/Review.md': '---\ntype: review\n---\n## Dismissed\n', 'Memory/x.md': 'x' }))).toBe('Brain')
  })

  it('takes the list of findings for no task, and its lines for no checkboxes', () => {
    const line = '- [ ] 2026-12-23 (Claude): contradiction: Two servers. [[A]] ^p-3f9a1c2b7d4e5061'
    const notes = vault({
      // `type: review` was taken out, or made something else.
      'Memory/Review.md': `# Review\n\n${line}\n- [ ] ask Ana`,
      'Brain/Review.md': `---\ntype: task\n---\n# Review\n\n${line}`,
      'Books/Dune.md': '---\ntype: review\n---\n- [ ] lend it to Ana',
      'Tasks/Review.md': '---\ntype: task\n---\n# Review\n\nLook at the plan.',
    })
    expect(checkboxes(notes).map(({ text }) => text)).toEqual(['lend it to Ana'])
    expect(readTasks(notes).map(({ path }) => path)).toEqual(['Tasks/Review.md'])
  })
})

/* ------------------------------------------------------------------ *
 * The board
 * ------------------------------------------------------------------ */

describe('the board', () => {
  const claim = 'status: doing\nclaimed_by: Claude Code\nclaimed_until: 2026-12-23T18:05:00Z\nclaim: c1a2b3c4d'
  const on = (files: Record<string, string>, me?: string, now = NOW) => {
    const notes = vault(files)
    return boardOf(readTasks(notes), now, resolverOf(notes), me)
  }
  const titles = (cards: readonly { task: Task }[]): string[] => cards.map((card) => card.task.title)

  it('puts each task in its column', () => {
    const { columns } = on({
      'Asked.md': task('status: waiting'),
      'Mine.md': task('owner: user'),
      'Named.md': task('owner: Ann'),
      'Taken by me.md': task('status: doing\nowner: user'),
      'Free.md': task(''),
      'Blocked.md': task('priority: high\nneeds: "[[Free]]"'),
      'Claimed.md': task(claim),
      'Old.md': task('status: done', '## Log\n- 2026-12-01 10:00 (Ann): Done.'),
      'Fresh.md': task('status: cancelled', '## Log\n- 2026-12-22 10:00 (Ann): Cancelled.'),
      'Some day.md': task('status: done'),
    }, 'ann')
    expect(titles(columns.needsYou)).toEqual(['Asked', 'Mine', 'Named'])
    expect(titles(columns.todo)).toEqual(['Free', 'Blocked'])
    expect(titles(columns.doing)).toEqual(['Claimed', 'Taken by me'])
    expect(titles(columns.done)).toEqual(['Fresh', 'Old', 'Some day'])
  })

  it('counts what needs the person, and what of theirs is overdue', () => {
    const late = 'due: 2026-12-01'
    const board = on({
      'Asked.md': task('status: waiting\nowner: Claude'),
      'Mine and late.md': task(`owner: user\n${late}`),
      'I am at it.md': task(`status: doing\nclaimed_by: User\n${late}`),
      'Somebody else is.md': task(`status: doing\nclaimed_by: Ann\n${late}`),
      'An AI is.md': task(`${claim}\n${late}`),
      'Anyone.md': task(late),
      'Done.md': task(`status: done\nowner: user\n${late}`),
    })
    expect(board.attention).toBe(3)
    expect(board.byPath.get('Done.md')!.overdue).toBe(false)
  })

  it('says when a claim has ended', () => {
    const until = at('2026-12-23T18:05:00Z')
    expect(on({ 'A.md': task(claim) }, undefined, until - 1).columns.doing[0]!.claimEnded).toBe(false)
    expect(on({ 'A.md': task(claim) }, undefined, until).columns.doing[0]!.claimEnded).toBe(true)
    expect(on({ 'A.md': task('status: doing\nclaimed_by: Ann') }).columns.doing[0]!.claimEnded).toBe(false)
  })

  it('names everyone but the person, once', () => {
    const board = on({
      'A.md': task(claim),
      'B.md': task('owner: codex\nby: User'),
      'C.md': task('by: Codex\nowner: me'),
    })
    expect(board.owners).toEqual(['Claude Code', 'codex'])
  })

  it('refuses to make a task wait for itself', () => {
    const notes = vault({
      'X.md': task(''),
      'Y.md': task('needs: "[[X]]"', '# The second'),
      'Whole.md': task('needs: "[[Z]]"'),
      'Z.md': task(''),
      'Over.md': task('status: done\nneeds: "[[X]]"'),
    })
    const ask = (path: string | null, title: string, needs?: string[], partOf?: string) =>
      waitsForItself(readTasks(notes), path, { title, needs, partOf }, resolverOf(notes))
    expect(ask('X.md', 'X', ['Y'])).toBe('That would make "X" wait for itself: X, The second, X.')
    expect(ask('X.md', 'X', ['X'])).toBe('That would make "X" wait for itself: X, X.')
    expect(ask('Z.md', 'Z', undefined, 'Whole')).toBeNull()
    expect(ask('Z.md', 'Z', ['Whole'])).toBe('That would make "Z" wait for itself: Z, Whole, Z.')
    // A task that is still to be made: it needs its whole, which waits for its parts.
    expect(ask(null, 'New', ['Whole'], 'Whole')).toBe('That would make "New" wait for itself: New, Whole, New.')
    expect(ask(null, 'New', ['X', 'Y', 'No such note'])).toBeNull()
    // Nothing waits for what is done.
    expect(ask('X.md', 'X', ['Over'])).toBeNull()
  })

  it('follows a row of tasks for 50 steps', () => {
    const row = (length: number): Record<string, string> =>
      Object.fromEntries(
        Array.from({ length }, (_, n) => [`T${n}.md`, task(n + 1 < length ? `needs: "[[T${n + 1}]]"` : '')]),
      )
    const ask = (length: number) => {
      const notes = vault(row(length))
      return waitsForItself(readTasks(notes), null, { title: 'New', needs: ['T0'] }, resolverOf(notes))
    }
    expect(ask(50)).toBeNull()
    expect(ask(52)).toMatch(/^That would make "New" wait for more than 50 tasks/)
  })

  it('says which parts are open before a task is finished', () => {
    const board = on({
      'A.md': task(''),
      'B.md': task('part_of: "[[A]]"'),
      'C.md': task('part_of: "[[A]]"\nstatus: waiting'),
    })
    expect(finishRefusal(board.byPath.get('A.md')!)).toBe('"A" has parts that are not done: "B", "C".')
    expect(finishRefusal(board.byPath.get('B.md')!)).toBeNull()
  })

  it('is quick with 5,000 tasks, those in a round included', () => {
    const files = Object.fromEntries(
      Array.from({ length: 5_000 }, (_, n) => [
        `Tasks/T${n}.md`,
        task(`needs: "[[T${n < 200 ? (n + 1) % 200 : n - 1}]]"\ndue: 2026-12-${10 + (n % 20)}`, `# Task ${n}\n`),
      ]),
    )
    const notes = vault(files)
    const resolve = resolverOf(notes)
    const start = performance.now()
    const board = boardOf(readTasks(notes), NOW, resolve)
    // Measured: about 90 ms. The bound is only there to catch what grows with the square.
    expect(performance.now() - start).toBeLessThan(2_000)
    expect(board.columns.todo).toHaveLength(5_000)
  })
})

/* ------------------------------------------------------------------ *
 * The edits
 * ------------------------------------------------------------------ */

describe('edits', () => {
  const held =
    'status: doing\nclaimed_by: Claude Code\nclaimed_until: 2099-12-23T18:05:00Z\nclaim: c1a2b3c4d'

  it('does not end a claim the person did not see', () => {
    const text = task(held, '# X\n')
    const until = readTask(note('X.md', text))!.claimedUntil!
    const clock = new Date(until)
    const two = (n: number): string => String(n).padStart(2, '0')
    const day = `${clock.getFullYear()}-${two(clock.getMonth() + 1)}-${two(clock.getDate())}`
    const refused = `"X" is being done by Claude Code until ${day} ${two(clock.getHours())}:${two(clock.getMinutes())}.`
    expect(edits.take('User', NOW, null)(text)).toEqual({ refused })
    expect(edits.take('User', NOW, null)(text.replace('claimed_by: Claude Code', 'claimed_by: You'))).toEqual({ refused: refused.replace('Claude Code', 'You (an AI)') })
    // One that does not end is that of a person.
    const theirs = (name: string) => edits.release('Ana', NOW, null)(task(`status: doing\nclaimed_by: ${name}`, '# X\n'))
    expect(theirs('You')).toEqual({ refused: '"X" is being done by You (somebody else).' })
    expect(theirs('User')).toEqual({ refused: '"X" is being done by User.' })
    expect(edits.release('User', NOW, 'Gemini')(text)).toEqual({ refused })
    // The time alone while it is still that day.
    expect(edits.release('User', until, null)(text)).toEqual({ refused: refused.replace(`${day} `, '') })
    expect(changed(edits.take('User', NOW, 'claude code'), text)).toContain('claimed_by: User\n---')
    expect(changed(edits.release('User', NOW, 'Claude Code'), text)).toContain('Taken back from Claude Code.')
  })

  it('takes over a claim that has ended, seen or not', () => {
    const next = changed(edits.take('User', at('2099-12-24T18:05:00Z'), null), task(held, '# X\n'))
    expect(next).toContain('claimed_by: User\n---')
    expect(next).toMatch(/\(User\): Claimed\. The claim of Claude Code ended at 2099-12-2\d \d\d:\d\d\.\n$/)
  })

  it('changes nothing when it is so already', () => {
    const mine = task('status: doing\nclaimed_by: user', '# X\n')
    expect(edits.take('User', NOW)(mine)).toBeNull()
    expect(edits.release('User', NOW)(task(''))).toBeNull()
    expect(edits.reopen('User', NOW)(task(''))).toBeNull()
    expect(edits.cancel('User', NOW)(task('status: cancelled'))).toBeNull()
    expect(edits.finish('User', ' ', NOW)(task('status: done'))).toBeNull()
    expect(edits.answer('User', ' \n', NOW)(task('status: waiting'))).toBeNull()
    expect(edits.addLog('User', '', NOW)(task(''))).toBeNull()
  })

  it('says no to what makes no sense any more', () => {
    const done = task('status: done\nclaimed_by: Gemini', '# X\n\n## Log\n\n- 2026-12-22 10:00 (Gemini): Done.\n')
    expect(edits.take('User', NOW)(done)).toEqual({ refused: '"X" is done already (Gemini, 2026-12-22).' })
    expect(edits.cancel('User', NOW)(done)).toEqual({ refused: '"X" is done already (Gemini, 2026-12-22).' })
    expect(edits.take('User', NOW)(done.replace('claimed_by: Gemini', 'claimed_by: You'))).toEqual({ refused: '"X" is done already (You (somebody else), 2026-12-22).' })
    expect(edits.take('User', NOW)(task('status: cancelled', '# X'))).toEqual({
      refused: '"X" was cancelled. Reopen it first.',
    })
    expect(edits.finish('User', 'x', NOW)('---\ntype: note\n---\n')).toEqual({
      refused: 'This note is not a task any more. Open it to see what it says.',
    })
  })

  it('keeps what was typed when the task has moved on meanwhile', () => {
    const answered = changed(edits.answer('Ann', 'Blue.', NOW), task(held, '# X\n'))
    expect(answered).toContain(held)
    expect(answered).toContain('- 2026-12-23 14:05 (Ann): Answer: Blue.')
    const finished = changed(edits.finish('Ann', 'It is in the box.', NOW), task('status: done\nclaimed_by: Gemini'))
    expect(finished).toContain('claimed_by: Gemini')
    expect(finished).toContain('(Ann): It is in the box.')
  })

  it('names who was at it as the one who did it', () => {
    expect(changed(edits.finish('Ann', '', NOW), task(held))).toContain('status: done\nclaimed_by: Claude Code\n---')
    expect(changed(edits.finish('Ann', '', NOW), task('status: doing'))).toContain('claimed_by: Ann')
    // Left behind by a board that changed only the status.
    expect(changed(edits.finish('Ann', '', NOW), task(held.replace('doing', 'todo')))).toContain('claimed_by: Ann')
  })

  it('answers a question so that it is no longer open', () => {
    const asked = task('status: waiting', '# X\n\n## Log\n\n- 2026-12-22 10:00 (Gemini): Question: Which?\n')
    const next = changed(edits.answer('User', '```\nthis\n```', NOW), asked)
    expect(next).toContain('(User): Answer:\n  ```\n  this\n  ```\n')
    const waiting = next.replace('status: todo', 'status: waiting')
    expect(readTask(note('X.md', asked))!.question).toEqual({ by: 'Gemini', text: 'Which?' })
    expect(readTask(note('X.md', waiting))!.question).toBeNull()
  })

  it('leaves the comment somebody wrote above a claim', () => {
    const text = '---\ntype: task\nstatus: todo\n\n# Ask Ann before this is changed.\n---\n# X\n'
    const taken = changed(edits.take('User', NOW), text)
    expect(taken).toContain('\n# Ask Ann before this is changed.\nclaimed_by: User\n---')
    const back = changed(edits.release('User', NOW), taken)
    expect(back).toContain('status: todo\n\n# Ask Ann before this is changed.\n---\n')
    expect(back).not.toContain('claimed_by')
    // The same words above and below.
    const twice = '---\ntype: task\n# one\nclaim: c1\n# one\n---\n'
    expect(edits.addLog('User', 'x', NOW)(twice)).toMatch(/^---\ntype: task\n# one\n# one\n---\n/)
  })

  it('refuses the whole step when one property cannot be changed safely', () => {
    const text = task('status: todo\nstatus: doing', '# X\n')
    expect(edits.cancel('User', NOW)(text)).toEqual({
      refused: '"status" is there twice. Edit the properties in the text of the note.',
    })
  })

  it('leaves everything else of the note as it was', () => {
    const properties = '# mine\ntype: task\ndue time: "x"\nwhere:\n  a: 1 # deep\nstatus:  todo # now'
    const odd = `---\n${properties}\n---\n# X\n\n  text  \n`
    const next = changed(edits.take('User', NOW), odd)
    expect(next).toBe(
      odd.replace('todo', 'doing').replace('now\n---', 'now\nclaimed_by: User\n---') +
        '\n## Log\n\n- 2026-12-23 14:05 (User): Claimed.\n',
    )
  })

  it('sets the fields of the form', () => {
    const text = task('owner: Claude\ndue: 2026-12-30 14:00\nneeds:\n  - "[[B|the b]]" # why', '# X\n')
    const set = (...args: Parameters<typeof edits.setField>) => edits.setField(...args)(text)
    expect(set('owner', ' Me ')).toContain('owner: user\n')
    expect(set('owner', null)).not.toContain('owner')
    expect(set('owner', 'Anyone')).not.toContain('owner')
    expect(set('due', '2026-12-31T09:00')).toContain('due: 2026-12-31T09:00\n')
    expect(set('due', '2026-12-30T14:00')).toBeNull()
    expect(set('due', '31 December')).toEqual({ refused: '`due` must look like 2026-12-30 or 2026-12-30T14:00.' })
    expect(set('priority', 'normal')).toBeNull()
    expect(set('priority', 'high')).toContain('priority: high\n')
    expect(set('needs', ['B'])).toBeNull()
    expect(set('needs', ['B', '[[C]]', 'C'])).toContain('needs:\n  - "[[B|the b]]" # why\n  - "[[C]]"\n---')
    expect(set('needs', [])).not.toContain('needs')
    expect(set('part_of', 'Whole')).toContain('part_of: "[[Whole]]"\n')
    expect(set('needs', Array.from({ length: 21 }, (_, n) => `T${n}`))).toEqual({
      refused: 'A task can need at most 20 others.',
    })
  })

  it('changes the title and the description, and nothing around them', () => {
    const text = task('', '# X #\n\nOld text.\n\n- [ ] step\n\n## Log\n\n- 2026-12-22 10:00 (User): Made.\n')
    expect(descriptionOf(text)).toBe('Old text.\n\n- [ ] step')
    const before = descriptionOf(text)
    expect(edits.setTitle('New name')(text)).toBe(text.replace('# X #', '# New name'))
    expect(edits.setTitle('X')(text)).toBeNull()
    expect(edits.setTitle('A')(task('', 'Text\n'))).toBe(task('', '# A\n\nText\n'))
    expect(edits.setDescription(before, 'New\ntext')(text)).toBe(text.replace(before, 'New\ntext'))
    expect(edits.setDescription(before, `${before}\n`)(text)).toBeNull()
    expect(edits.setDescription(before, '')(text)).toBe(text.replace(`${before}\n\n`, ''))
    expect(edits.setDescription('', 'First')(task('', '# X\n'))).toBe(task('', '# X\n\nFirst\n'))
    expect(edits.setDescription('Old', 'New')(task('', 'Old\n'))).toBe(task('', '\nNew\n'))
    expect(edits.setDescription('what it was', 'New')(text)).toEqual({
      refused: 'The description has changed meanwhile. Open the note to see it; nothing was saved.',
    })
    // A code block left open would take the log with it.
    const open = changed(edits.setDescription(before, '```\nls'), text)
    expect(open).toContain('```\nls\n```\n\n## Log\n')
    expect(descriptionOf(open)).toBe('```\nls\n```')
  })

  it('keeps the line ends of Windows', () => {
    const text = task('', '# X\n\nOld\n\n## Log\n').replaceAll('\n', '\r\n')
    const all = [edits.setTitle('Y'), edits.setDescription('Old', 'a\nb'), edits.take('User', NOW)]
    const next = changed(edits.together(...all), text)
    expect(next.replaceAll('\r\n', '')).not.toContain('\n')
    expect(next).toContain('# Y\r\n\r\na\r\nb\r\n\r\n## Log\r\n\r\n- 2026-12-23 14:05')
  })

  it('makes several edits as one, or none', () => {
    const text = task('', '# X\n')
    const both = edits.together(edits.setField('owner', 'Codex'), edits.setField('project', 'P'), edits.setTitle('X'))
    expect(both(text)).toBe(task('owner: Codex\nproject: P', '# X\n'))
    expect(edits.together(edits.setField('owner', 'Codex'), edits.setField('due', 'x'))(text)).toHaveProperty('refused')
    expect(edits.together(edits.setTitle('X'))(text)).toBeNull()
  })

  it('finds the question though the marks of a comment stand before and after it', () => {
    for (const mark of ['%%', '$$', '<!--', '-->']) {
      const asked = `- 2026-12-22 10:00 (Gemini): Question: 5 ${mark} or 6?\n- 2026-12-22 11:00 (Codex): ${mark}\n`
      const text = task('status: waiting', `# T\n\n${mark}\n\n## Log\n\n${asked}`)
      expect(readTask(note('T.md', text))!.question, mark).toEqual({ by: 'Gemini', text: `5 ${mark} or 6?` })
      expect(edits.addLog('A', 'x', NOW)(text)).toBe(`${text}- 2026-12-23 14:05 (A): x\n`)
    }
  })

  it('always finds the log again, whatever was written into the note', () => {
    const code = ['```', '~~~~\nx', '> ```', '- ```\n  x', '`', '<!-- a', '<!-- a\n\n```', '%% a', '$$']
    for (const text of [...code, '## Log', '# X\n## Y', '---', '- a\n\n\n- b', '\\']) {
      let content = newTask({ title: text, description: text, by: text, now: NOW })
      content = changed(edits.addLog('A', text, NOW), content)
      content = changed(edits.addLog('Gemini', `Question: ${text}`, NOW), content)
      content = changed(edits.setField('project', 'P'), content.replace('status: todo', 'status: waiting'))
      expect(content.match(/^- 2026-12-23 14:05 \(/gm), text).toHaveLength(2)
      const question = readTask(note('T.md', content))!.question
      expect(question?.by, text).toBe('Gemini')
      expect(question?.text.startsWith(text.trim().split('\n')[0]!), text).toBe(true)
      // Opened by hand in the description, too.
      const byHand = changed(edits.addLog('A', 'x', NOW), task('', `# T\n\n${text}`))
      const asked = changed(edits.addLog('B', 'Question: y', NOW), byHand)
      const waiting = asked.replace('type: task', 'type: task\nstatus: waiting')
      expect(readTask(note('T.md', waiting))!.question, text).toEqual({ by: 'B', text: 'y' })
    }
  })
})

describe('checkboxes in ordinary notes', () => {
  const text = '---\na: 1\n---\n- [ ] one\n- [ ] two %%secret%% ^id\n- [x] three\n- [ ] one\n'

  it('ticks the line the person saw', () => {
    expect(edits.tick(7, 'one')(text)).toBe(text.replace(/one\n$/, 'one\n').replace(/- \[ \] one\n$/, '- [x] one\n'))
    // Moved by a line above it.
    expect(edits.tick(5, 'two ^id')(text)).toBe(text.replace('[ ] two', '[x] two'))
    expect(edits.tick(4, 'two ^id')(text)).toBe(text.replace('[ ] two', '[x] two'))
  })

  it('does nothing to one that is ticked, and says no when it cannot tell which', () => {
    const refused = 'That line has changed. Open the note to see it.'
    expect(edits.tick(6, 'three')(text)).toBeNull()
    expect(edits.tick(5, 'one')(text)).toEqual({ refused })
    expect(edits.tick(4, 'gone')(text)).toEqual({ refused })
  })

  it('puts a link to its task in the place of the text', () => {
    const linked = text.replace('two %%secret%% ^id', '[[Tasks/Two]] %%secret%% ^id')
    expect(edits.linkBox(5, 'two ^id', 'Tasks/Two')(text)).toBe(linked)
    expect(edits.linkBox(6, 'three', 'T')(text)).toHaveProperty('refused')
    expect(edits.linkBox(1, 'a', 'T')('- [ ] a\r\nb')).toBe('- [ ] [[T]]\r\nb')
  })
})

/* ------------------------------------------------------------------ *
 * New tasks and renames
 * ------------------------------------------------------------------ */

describe('a new task', () => {
  it('keeps a title that is too long whole in the text', () => {
    const title = `${'word '.repeat(60)}end`
    const content = newTask({ title, by: 'User', now: NOW })
    expect([...readTask(note('A.md', content))!.title].length).toBeLessThanOrEqual(200)
    expect(descriptionOf(content)).toBe(title)
  })

  it('goes under a name every system can hold', () => {
    const free = (): boolean => false
    expect(taskPath('Memory/Tasks', 'Sort the photos', free)).toBe('Memory/Tasks/Sort the photos.md')
    expect(taskPath('', '  .A/b: [[c]]? ', free)).toBe('A b c.md')
    expect(taskPath('T', 'con', free)).toBe('T/con_.md')
    expect(taskPath('T', 'Aux. cable', free)).toBe('T/Aux_. cable.md')
    expect(taskPath('T', 'COM1 .x', free)).toBe('T/COM1_ .x.md')
    expect(taskPath('T', '???', free)).toBe('T/Task.md')
    expect(taskPath('T', '\u{1F600}'.repeat(100), free)).toBe(`T/${'\u{1F600}'.repeat(80)}.md`)
    const taken = new Set(['T/A.md', 'T/A 2.md'])
    expect(taskPath('T', 'A', (path) => taken.has(path))).toBe('T/A 3.md')
    expect(taskPath('T', 'A', () => true)).toBeNull()
  })
})

describe('renames', () => {
  const rename = (files: Record<string, string>, path: string, from: string, to: string): string => {
    const before = vault(files)
    const after = new Map(before)
    after.delete(from)
    after.set(to, note(to, files[from]!))
    return renameInTask(files[path]!, path, from, to, resolverOf(before), resolverOf(after))
  }

  it('moves the links in needs and part_of along', () => {
    const files = {
      'Tasks/A.md': task(
        'needs:\n  - "[[Old|the old one]]" # why\n  - "[[Tasks/Old.md#Log]]"\n  - "[[B]]"\npart_of: Old',
      ),
      'Tasks/Old.md': task(''),
      'Tasks/B.md': task(''),
    }
    expect(rename(files, 'Tasks/A.md', 'Tasks/Old.md', 'Tasks/New.md')).toBe(
      task('needs:\n  - "[[New|the old one]]" # why\n  - "[[Tasks/New.md#Log]]"\n  - "[[B]]"\npart_of: New'),
    )
  })

  it('writes a path where the bare name would lead to another note', () => {
    const files = { 'Tasks/A.md': task('needs: "[[Old]]"'), 'Old.md': 'x', 'Tasks/New.md': 'x' }
    expect(rename(files, 'Tasks/A.md', 'Old.md', 'Work/New.md')).toBe(task('needs: "[[Work/New]]"'))
  })

  it('keeps the links of a task that is moved itself', () => {
    const files = {
      'Tasks/A.md': task('needs:\n  - "[[B]]"\n  - "[[C]]"\npart_of: "[[A]]"'),
      'Tasks/B.md': 'near',
      'B.md': 'top',
      'C.md': 'x',
    }
    expect(rename(files, 'Tasks/A.md', 'Tasks/A.md', 'Later/D.md')).toBe(
      task('needs:\n  - "[[Tasks/B]]"\n  - "[[C]]"\npart_of: "[[D]]"'),
    )
  })

  it('leaves aliases, other notes and links to elsewhere alone', () => {
    const files = {
      'A.md': task('needs: "[[Nick]]"'),
      'B.md': '---\nneeds: "[[Old]]"\n---\n',
      'C.md': task('needs:\n  - "[[Nowhere]]"\nx: "[[Old]]"'),
      'Old.md': '---\naliases: [Nick]\n---\n',
    }
    for (const path of ['A.md', 'B.md', 'C.md'] as const) {
      expect(rename(files, path, 'Old.md', 'New.md')).toBe(files[path])
    }
  })
})
