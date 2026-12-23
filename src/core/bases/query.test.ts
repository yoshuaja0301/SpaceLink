import { afterEach, describe, expect, it, vi } from 'vitest'

import { makeNote, resolveFileTarget } from '../../state/store'
import type { Note, NotePath } from '../../types'
import { buildIndex } from '../graph'
import { compile, propertyValue, STEPS } from './evaluate'
import { runView, searchResult, type QueryInput } from './query'
import { queryInput } from './source'
import type { BaseFilter, BaseModel, BaseResult, BaseViewModel } from './types'
import { textOf } from './values'

const NOW = new Date(2026, 0, 10, 12)

function input(entries: Record<string, string>, self: string | null = null): QueryInput {
  const notes = new Map<NotePath, Note>()
  for (const [name, text] of Object.entries(entries)) {
    const path = name.endsWith('.md') ? name : `${name}.md`
    // Most need only properties, written here as they are between the fences.
    notes.set(path, makeNote(path, text.startsWith('=') ? text.slice(1) : `---\n${text}\n---\n`, 0))
  }
  return queryInput({ notes, files: [], index: buildIndex(notes), resolveFile: resolveFileTarget }, self, NOW)
}

function base(view: Partial<BaseViewModel>, more: Partial<BaseModel> = {}): BaseModel {
  const whole = { type: 'table', name: 'Table', order: [], sort: [], summaries: {}, columnSize: {}, extra: {}, ...view }
  return { formulas: {}, properties: {}, summaries: {}, views: [whole], ...more }
}

const names = (result: BaseResult): string[] => result.groups.flatMap((group) => group.rows.map((row) => row.facts.basename))
/** The groups as `label: names`. */
const drawn = (result: BaseResult): string[] =>
  result.groups.map((group) => `${group.label}: ${group.rows.map((row) => row.facts.basename).join(' ')}`.trim())

const BOOKS = input({
  Dune: 'status: Done\nprice: 9\npages: 600\nread: 2026-01-02\ntags: [book, sf]',
  Emma: 'status: Reading\nprice: 5\npages: 400\ntags: [book]',
  Hobbit: 'status: Done\nprice: 7\npages: 0\ntags: [book]',
  Plan: 'status: Planned',
  Notes: 'price: unknown',
})

describe('which files a view shows', () => {
  const kept = (all?: BaseFilter, own?: BaseFilter): string[] =>
    names(runView(base({ filters: own }, { filters: all }), 0, BOOKS))

  it('shows every file without a filter, by path', () => {
    expect(kept()).toEqual(['Dune', 'Emma', 'Hobbit', 'Notes', 'Plan'])
  })

  it('takes the filter of the base and that of the view together', () => {
    expect(kept('file.hasTag("book")')).toEqual(['Dune', 'Emma', 'Hobbit'])
    expect(kept('file.hasTag("book")', 'price > 5')).toEqual(['Dune', 'Hobbit'])
  })

  it('knows all of, any of and none of, in each other', () => {
    expect(kept({ and: ['file.hasTag("book")', { or: ['price == 9', 'price == 5'] }] })).toEqual(['Dune', 'Emma'])
    expect(kept({ not: ['file.hasTag("sf")', 'status == "Planned"', 'price == "unknown"'] })).toEqual(['Emma', 'Hobbit'])
  })

  it('keeps no file out for a group with nothing in it, as one just added is', () => {
    const all = ['Dune', 'Emma', 'Hobbit', 'Notes', 'Plan']
    for (const filter of [{ and: [] }, { or: [] }, { not: [] }, '', { or: [{ and: [] }] }, { not: [' '] }]) {
      expect(kept(filter)).toEqual(all)
    }
    expect(kept({ or: ['price == 9', { and: [] }] })).toEqual(['Dune'])
  })

  it('shows nothing, and says why, when a filter cannot be read', () => {
    const own = runView(base({ filters: { and: ['price > 5', { or: ['foo(price)'] }] } }), 0, BOOKS)
    expect(own).toEqual({
      groups: [],
      total: 0,
      shown: 0,
      summaries: {},
      problems: ['The filter of this view cannot be read: Unknown function "foo".'],
    })
    const all = runView(base({}, { filters: 'foo(price)' }), 0, BOOKS)
    expect(all.groups).toEqual([])
    expect(all.problems).toEqual(['The filter of all views cannot be read: Unknown function "foo".'])
  })

  it('leaves out the files a filter fails for, and counts them', () => {
    const failing = 'if(price == "unknown", "a".repeat(20000), true)'
    const one = runView(base({ filters: failing }), 0, BOOKS)
    expect(names(one)).toEqual(['Dune', 'Emma', 'Hobbit', 'Plan'])
    expect(one.problems).toEqual(['1 file was left out because the filter failed for it.'])
    const more = runView(base({ filters: 'if(file.hasTag("book"), "a".repeat(20000), true)' }), 0, BOOKS)
    expect(more.problems).toEqual(['3 files were left out because the filter failed for them.'])
  })

  it('does not let the order of the parts decide what a failure means', () => {
    const fails = '"a".repeat(20000)'
    const run = (filters: BaseFilter): [number, number] => {
      const result = runView(base({ filters }), 0, BOOKS)
      return [result.total, result.problems.length]
    }
    for (const parts of [[fails, 'false'], ['false', fails]]) expect(run({ and: parts })).toEqual([0, 0])
    for (const parts of [[fails, 'true'], ['true', fails]]) expect(run({ or: parts })).toEqual([5, 0])
    for (const parts of [[fails, 'true'], ['true', fails]]) expect(run({ not: parts })).toEqual([0, 0])
    expect(run({ not: [fails, 'false'] })).toEqual([0, 1])
  })

  it('gives a view that is not there as nothing', () => {
    expect(runView(base({}), 7, BOOKS)).toEqual({ groups: [], total: 0, shown: 0, summaries: {}, problems: [] })
  })
})

describe('the order of the rows', () => {
  const MIXED = input({
    a: 'x: 10',
    b: 'x: 9',
    c: 'x: 2026-01-02',
    d: 'x: Part 10',
    e: 'x: part 9',
    f: 'x: true',
    g: 'y: 1',
    h: 'x: ""',
    i: 'x: 2025-12-31',
    j: 'x: []',
  })
  const sorted = (direction: 'ASC' | 'DESC'): string =>
    names(runView(base({ sort: [{ property: 'note.x', direction }] }), 0, MIXED)).join('')

  it('goes by kind, then by value, with nothing last both ways', () => {
    expect(sorted('ASC')).toBe('baicedfghj')
    expect(sorted('DESC')).toBe('fdeciabghj')
  })

  it('goes by each sort in turn, and by path at last', () => {
    const sort = [
      { property: 'note.status', direction: 'DESC' as const },
      { property: 'note.price', direction: 'ASC' as const },
    ]
    expect(names(runView(base({ sort }), 0, BOOKS))).toEqual(['Emma', 'Plan', 'Hobbit', 'Dune', 'Notes'])
    const ties = input({ 'b/2': 'x: a', 'b/10': 'x: A', 'a/3': 'x: a' })
    expect(names(runView(base({ sort: [{ property: 'note.x', direction: 'DESC' }] }), 0, ties))).toEqual(['3', '2', '10'])
  })

  it('sorts by a formula and by the file', () => {
    const formulas = { ppu: 'price / pages' }
    const sort = [{ property: 'formula.ppu', direction: 'ASC' as const }]
    expect(names(runView(base({ sort, filters: 'file.hasTag("book")' }, { formulas }), 0, BOOKS))).toEqual(['Emma', 'Dune', 'Hobbit'])
    expect(names(runView(base({ sort: [{ property: 'file.name', direction: 'DESC' }] }), 0, BOOKS))[0]).toBe('Plan')
  })
})

describe('groups', () => {
  const grouped = (view: Partial<BaseViewModel>, files = BOOKS): BaseResult =>
    runView(base({ groupBy: { property: 'note.status', direction: 'ASC' }, ...view }), 0, files)

  it('is one group without a name when the view has none', () => {
    const result = runView(base({}), 0, BOOKS)
    expect(result.groups).toHaveLength(1)
    expect(result.groups[0]).toMatchObject({ key: null, label: '', value: null })
  })

  it('goes by the value as shown, with None last both ways', () => {
    expect(drawn(grouped({}))).toEqual(['Done: Dune Hobbit', 'Planned: Plan', 'Reading: Emma', 'None: Notes'])
    const down = grouped({ groupBy: { property: 'note.status', direction: 'DESC' } })
    expect(drawn(down)).toEqual(['Reading: Emma', 'Planned: Plan', 'Done: Dune Hobbit', 'None: Notes'])
  })

  it('shows the groups of groupOrder and no others, in that order', () => {
    const result = grouped({ groupOrder: ['Planned', null, 'Later', 'Done', 'Planned'] })
    expect(drawn(result)).toEqual(['Planned: Plan', 'None: Notes', 'Later:', 'Done: Dune Hobbit'])
    expect(result.total).toBe(5)
    expect(result.shown).toBe(4)
    expect(grouped({ groupOrder: [] }).groups).toEqual([])
  })

  it('knows a group that the file spells as a note would, and keeps that spelling', () => {
    const files = input({ a: 'who: "[[People/Ann|Ann]]"', b: 'who: "[[Bob]]"', c: 'who: "[[Bob]]"' })
    const by = (groupOrder: (string | null)[]): BaseResult =>
      grouped({ groupBy: { property: 'note.who', direction: 'ASC' }, groupOrder }, files)
    const result = by(['[[Bob]]', '[[People/Ann|Ann]]', '[[Eve]]'])
    expect(drawn(result)).toEqual(['Bob: b c', 'Ann: a', 'Eve:'])
    expect(result.groups.map((group) => group.key)).toEqual(['[[Bob]]', '[[People/Ann|Ann]]', '[[Eve]]'])
    expect(result.groups[2]!.value).toEqual({ t: 'link', target: 'Eve' })
    // Named both ways, its files are shown once.
    expect(drawn(by(['Bob', '[[Bob]]']))).toEqual(['Bob: b c'])
    expect(drawn(by(['[[Bob]]', '[[Bob|Bob]]']))).toEqual(['Bob: b c'])
  })

  it('takes a list as one group, and sorts numbers as numbers', () => {
    const files = input({ a: 'tags: [x, y]', b: 'tags: [x]', c: 'tags: [x, y]', d: 'tags: []' })
    const result = grouped({ groupBy: { property: 'note.tags', direction: 'ASC' } }, files)
    expect(result.groups.map((group) => group.rows.length)).toEqual([1, 2, 1])
    expect(result.groups[2]!.label).toBe('None')
    const numbers = input({ a: 'n: 10', b: 'n: 9', c: 'n: 0' })
    expect(drawn(grouped({ groupBy: { property: 'note.n', direction: 'ASC' } }, numbers))).toEqual(['0: c', '9: b', '10: a'])
  })

  it('gives an empty group the kind of the others', () => {
    const value = (properties: string, key: string, filters?: string): unknown =>
      grouped({ groupBy: { property: 'note.x', direction: 'ASC' }, groupOrder: [key], filters }, input({ a: properties })).groups[0]!.value
    expect(value('x: 1', '3')).toBe(3)
    expect(value('x: a', '3')).toBe('3')
    expect(value('x: true', 'false')).toBe(false)
    expect(value('x: "[[Ann]]"', 'Bob')).toEqual({ t: 'link', target: 'Bob' })
    expect(value('x: [a]', 'b, c')).toEqual({ t: 'list', items: ['b', 'c'] })
    expect(value('y: 1', '2026-01-02')).toMatchObject({ t: 'date', time: false })
    // Every column is empty: the kind is that of the files the filter keeps out.
    expect(value('x: 1', '3', 'false')).toBe(3)
  })
})

describe('the limit', () => {
  it('counts over the groups in the order they are shown, and leaves no empty heading', () => {
    const limited = (view: Partial<BaseViewModel>): BaseResult =>
      runView(base({ limit: 3, groupBy: { property: 'note.status', direction: 'ASC' }, ...view }), 0, BOOKS)
    expect(drawn(limited({}))).toEqual(['Done: Dune Hobbit', 'Planned: Plan'])
    expect(limited({})).toMatchObject({ total: 5, shown: 3 })
    expect(drawn(limited({ limit: 1, groupOrder: ['Done', 'Planned'] }))).toEqual(['Done: Dune', 'Planned:'])
  })
})

describe('summaries', () => {
  const summaries = { 'note.price': 'Sum', 'note.pages': 'pagesMean' }
  const more = { summaries: { pagesMean: 'values.mean().round(1)' } }

  it('are of all files the filters let through, before the limit, and of each group', () => {
    const view = { summaries, limit: 1, groupBy: { property: 'note.status', direction: 'ASC' as const } }
    const result = runView(base(view, more), 0, BOOKS)
    expect(result.summaries).toEqual({ 'note.price': 21, 'note.pages': 333.3 })
    expect(result.groups[0]!.rows).toHaveLength(1)
    expect(result.groups[0]!.summaries).toEqual({ 'note.price': 16, 'note.pages': 300 })
  })

  it('go over the values of every file, which is more than a cell may take', () => {
    const files = input(Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`N${i}`, `n: ${i}`])))
    const own = { summaries: { high: 'values.filter(value > 10 && value % 2 == 0).length' } }
    expect(runView(base({ summaries: { 'note.n': 'high' } }, own), 0, files).summaries).toEqual({ 'note.n': 2494 })
  })

  it('say so when there is none of that name, or it cannot be read', () => {
    const wrong = { 'note.price': 'Total', 'note.pages': 'broken' }
    const result = runView(base({ summaries: wrong }, { summaries: { broken: 'values.' } }), 0, BOOKS)
    expect(result.summaries['note.price']).toEqual({ t: 'error', message: 'This base has no summary called "Total".' })
    expect(result.summaries['note.pages']).toMatchObject({ t: 'error' })
  })
})

describe('the values of a row', () => {
  it('has everything the view shows, sorts, groups or draws by', () => {
    const view: Partial<BaseViewModel> = {
      order: ['note.price', 'formula.double'],
      sort: [{ property: 'note.pages', direction: 'ASC' }],
      groupBy: { property: 'note.status', direction: 'ASC' },
      summaries: { 'note.read': 'Earliest' },
      extra: { image: 'cover', dateProperty: 'file.mtime', cardSize: 200 },
    }
    const [row] = runView(base(view, { formulas: { double: 'price * 2' } }), 0, BOOKS).groups[0]!.rows
    expect(Object.keys(row!.values).sort()).toEqual([
      'file.mtime', 'file.name', 'formula.double', 'note.cover', 'note.pages', 'note.price', 'note.read', 'note.status',
    ])
    expect({ ...row!.values }).toEqual(row!.values)
    expect(Object.hasOwn(row!.values, 'note.cover')).toBe(true)
    expect(Object.hasOwn(row!.values, 'note.tags') || 'note.tags' in row!.values).toBe(false)
    expect(row!.values['note.tags']).toBeUndefined()
    expect(row!.values['formula.double']).toBe(14)
    expect(row!.values['note.cover']).toBeNull()
  })

  it('is what the language gives for the same name', () => {
    const file = BOOKS.files[0]!
    const context = { ...BOOKS, file, formulas: {}, steps: { left: STEPS } }
    const order = ['note.price', 'note.read', 'note.tags', 'note.none', 'file.name', 'file.tags', 'file.size']
    const { values } = runView(base({ order }), 0, BOOKS).groups[0]!.rows[0]!
    for (const id of order) {
      const answer = compile(id)
      if (!answer.ok) throw new Error(answer.message)
      expect(values[id]).toEqual(answer.compiled.run(context))
      expect(values[id]).toEqual(propertyValue(id, context))
    }
  })

  it('says in the cell what is wrong with a formula, and shows the rest', () => {
    const formulas = { a: 'formula.b', b: 'formula.a', bad: 'foo()', good: '1 + 1' }
    const order = ['formula.a', 'formula.bad', 'formula.good', 'formula.none']
    const result = runView(base({ order }, { formulas }), 0, BOOKS)
    expect(result.shown).toBe(5)
    const { values } = result.groups[0]!.rows[0]!
    expect(values['formula.a']).toMatchObject({ t: 'error', message: expect.stringContaining('circle') as string })
    expect(values['formula.bad']).toEqual({ t: 'error', message: 'Unknown function "foo".' })
    expect(values['formula.good']).toBe(2)
  })

  it('knows the time it is given, and the file the base is shown in', () => {
    const files = input({ A: '=[[Home]]', B: '=no link', Home: 'due: 2026-01-10' }, 'Home.md')
    expect(names(runView(base({ filters: 'file.hasLink(this.file)' }), 0, files))).toEqual(['A'])
    expect(names(runView(base({ filters: 'due == today()' }), 0, files))).toEqual(['Home'])
    expect(files.backlinks('Home.md')).toEqual(['A.md'])
  })
})

describe('the search field', () => {
  const order = ['file.name', 'note.status', 'note.price']
  const result = runView(base({ order, groupBy: { property: 'note.status', direction: 'ASC' } }), 0, BOOKS)

  it('keeps the rows whose shown text has it, in any case', () => {
    expect(drawn(searchResult(result, order, ' done '))).toEqual(['Done: Dune Hobbit'])
    expect(drawn(searchResult(result, order, 'UNKN'))).toEqual(['None: Notes'])
    expect(searchResult(result, order, '9')).toMatchObject({ shown: 1, total: 5 })
    expect(searchResult(result, order, '600').shown).toBe(0)
    expect(searchResult(result, order, ' ')).toBe(result)
  })

  it('looks for a note by its name, and not by the end of the name of its file', () => {
    expect(searchResult(result, order, '.md').shown).toBe(0)
    expect(searchResult(result, order, 'dune').shown).toBe(1)
  })

  it('keeps the columns of a board', () => {
    expect(drawn(searchResult(result, order, 'emma', true))).toEqual(['Done:', 'Planned:', 'Reading: Emma', 'None:'])
  })

  it('does not find what goes from one cell into the next', () => {
    expect(searchResult(result, order, 'done9').shown).toBe(0)
  })
})

/** 5,000 notes with 20 properties, and a view of all of them: what step 8 is measured by. */
describe('a view that would hold the page up', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })
  /** Every look at the clock is `ms` later than the one before it. */
  const slow = (ms: number): void => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (now += ms))
  }
  const refused = { groups: [], total: 0, shown: 0, summaries: {}, problems: ['This view takes too long to work out, so it is not shown.'] }

  it.each<[string, Partial<BaseViewModel>, Partial<BaseModel>]>([
    ['a filter', { filters: { and: Array.from({ length: 50 }, () => 'price != 1') } }, {}],
    ['a formula it is sorted by', { order: ['formula.x'], sort: [{ property: 'formula.x', direction: 'ASC' }] }, { formulas: { x: 'price' } }],
    ['a summary', { order: ['note.price'], summaries: { 'note.price': 'mine' }, groupBy: { property: 'note.status', direction: 'ASC' } }, { summaries: { mine: 'values.length' } }],
  ])('gives up on %s, and says so', (_, view, more) => {
    slow(700)
    expect(runView(base(view, more), 0, BOOKS)).toEqual(refused)
  })

  it('takes no notice of the time once it is worked out', () => {
    const result = runView(base({ order: ['formula.x'] }, { formulas: { x: 'price + 1' } }), 0, BOOKS)
    slow(1e6)
    expect(result.groups[0]!.rows[0]!.values['formula.x']).toBe(10)
  })
})

describe('a large vault', () => {
  const columns = Array.from({ length: 16 }, (_, i) => `p${i}`)
  const entries: Record<string, string> = {}
  for (let i = 0; i < 5000; i += 1) {
    const day = String((i % 28) + 1).padStart(2, '0')
    const lines = columns.map((name, at) => `${name}: ${at % 2 === 0 ? (i * (at + 7)) % 1000 : `Word ${(i * 31) % 997} of ${at}`}`)
    entries[`Folder ${i % 40}/Note ${i}.md`] =
      `=---\nstatus: ${['Open', 'Done', 'Later'][i % 3]}\ndue: 2026-01-${day}\nup: "[[Note ${(i * 7) % 5000}]]"\ntags: [a, b${i % 9}]\n${lines.join('\n')}\n---\nSee [[Note ${(i * 13) % 5000}]] and [[Note ${(i * 17) % 5000}]].\n`
  }
  const order = ['status', 'due', 'up', 'tags', ...columns].map((name) => `note.${name}`)
  const view: Partial<BaseViewModel> = {
    order,
    sort: [{ property: 'note.p1', direction: 'ASC' }],
    groupBy: { property: 'note.status', direction: 'ASC' },
    summaries: { 'note.p0': 'Sum', 'note.p2': 'Median' },
  }
  const TYPED = 'word 12'

  it('is worked out quickly, first and on every key', () => {
    const files = input(entries)
    const took: Record<string, number> = {}
    const time = <T,>(name: string, work: () => T): T => {
      const start = performance.now()
      const answer = work()
      took[name] = performance.now() - start
      return answer
    }
    const first = time('first', () => runView(base({ ...view, filters: 'file.ext == "md"' }), 0, files))
    expect(first.shown).toBe(5000)
    for (let i = 1; i <= TYPED.length; i += 1) {
      const text = TYPED.slice(0, i)
      const filters = { and: ['file.ext == "md"', `p1.lower().contains("${text}")`] }
      const result = time(`filter "${text}"`, () => runView(base({ ...view, filters }), 0, files))
      expect(result.total).toBeGreaterThan(0)
      time(`search "${text}"`, () => searchResult(first, order, text))
    }
    const plain = first.groups.flatMap((group) => group.rows).filter((row) => order.some((id) => textOf(row.values[id]!).toLowerCase().includes(TYPED)))
    expect(searchResult(first, order, TYPED).shown).toBe(plain.length)
    if (process.env.BASES_TIMES) console.info(took)
    // Far above what it takes, for a machine busy with other work: see the figures with BASES_TIMES=1.
    expect(took.first).toBeLessThan(1500)
    expect(Math.max(...Object.entries(took).filter(([name]) => name !== 'first').map(([, ms]) => ms))).toBeLessThan(500)
  })
})
