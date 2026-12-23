import { describe, expect, it } from 'vitest'

import type { PropertyValue } from '../markdown/frontmatter'
import { editRow, groupChange, movedTo, newRowProperties } from './edits'
import type { BaseFilter, BaseGroup, BaseModel, BaseRow, BaseViewModel, FileFacts, Value } from './types'

const view = (more: Partial<BaseViewModel> = {}): BaseViewModel => ({
  type: 'kanban',
  name: 'Board',
  order: [],
  sort: [],
  summaries: {},
  columnSize: {},
  extra: {},
  ...more,
})
const by = (property: string): BaseViewModel => view({ groupBy: { property, direction: 'ASC' } })
const base = (filters?: BaseFilter): BaseModel => ({ filters, formulas: {}, properties: {}, summaries: {}, views: [] })

/** A group with, when `properties` is given, one note in it. */
function group(key: string | null, value: Value, properties?: Record<string, unknown>): BaseGroup {
  const row = { path: 'A.md', facts: { properties } as unknown as FileFacts, values: {} } satisfies BaseRow
  return { key, label: key ?? 'None', value, rows: properties ? [row] : [], summaries: {} }
}

describe('a property changed from a base', () => {
  const source = '---\n# mine\nDue date: 2026-01-02\nstatus: open\ngeo:\n  lat: 1.5\n---\nText\n'

  it('changes one line of the note', () => {
    expect(editRow(source, 'note.status', 'done')).toEqual({ source: source.replace('open', 'done') })
    expect(editRow(source, 'note.Due date', undefined).source).toBe(
      source.replace('# mine\nDue date: 2026-01-02\n', ''),
    )
  })

  it('refuses what is not a property, and what has several levels', () => {
    const refused = 'This is worked out from the file and cannot be changed here.'
    for (const id of ['file.name', 'file.folder', 'formula.price']) {
      expect(editRow(source, id, 'x')).toEqual({ source, refused })
    }
    expect(editRow(source, 'note.geo', 'x')).toMatchObject({ source, refused: expect.stringContaining('several levels') as string })
  })
})

describe('a card dropped in a column', () => {
  it('takes the value as a note in that column has it', () => {
    expect(groupChange(by('note.n'), group('3', 3, { n: 3 }))).toEqual({ property: 'note.n', value: 3 })
    const link: Value = { t: 'link', target: 'People/Ann', display: 'Ann' }
    expect(groupChange(by('note.who'), group('Ann', link, { who: '[[People/Ann#Work|Ann]]' }))?.value).toBe('[[People/Ann#Work|Ann]]')
    expect(groupChange(by('note.tags'), group('a, b', { t: 'list', items: ['a', 'b'] }, { tags: ['a', 'b'] }))?.value).toEqual(['a', 'b'])
  })

  it.each<[Value, PropertyValue]>([
    ['Done', 'Done'],
    [3, 3],
    [false, false],
    [{ t: 'date', at: new Date(2026, 0, 2), time: false }, '2026-01-02'],
    [{ t: 'date', at: new Date(2026, 0, 2, 9, 5), time: true }, '2026-01-02T09:05'],
    [{ t: 'date', at: new Date(2026, 0, 2, 9, 5, 7), time: true }, '2026-01-02T09:05:07'],
    [{ t: 'link', target: 'Ann' }, '[[Ann]]'],
    [{ t: 'link', target: 'Ann', display: 'A.' }, '[[Ann|A.]]'],
    [{ t: 'list', items: ['a', { t: 'link', target: 'b' }] }, ['a', '[[b]]']],
  ])('writes the value of an empty column', (value, wanted) => {
    expect(groupChange(by('note.x'), group('shown', value))).toEqual({ property: 'note.x', value: wanted })
  })

  it('takes the property out for None', () => {
    expect(groupChange(by('note.x'), group(null, null))).toEqual({ property: 'note.x', value: undefined })
  })

  it('does nothing where the columns are worked out, or hold what no property can', () => {
    expect(groupChange(view(), group('a', 'a'))).toBeUndefined()
    expect(groupChange(by('formula.x'), group('a', 'a'))).toBeUndefined()
    expect(groupChange(by('file.ext'), group('md', 'md'))).toBeUndefined()
    expect(groupChange(by('note.x'), group('a: 1', { t: 'object', entries: { a: 1 } }, { x: { a: 1 } }))).toBeUndefined()
    expect(groupChange(by('note.x'), group('Error', { t: 'error', message: '' }))).toBeUndefined()
  })

  it('moves the file for a folder, the top of the vault too', () => {
    expect(groupChange(by('file.folder'), group('A/B', 'A/B'))).toEqual({ property: 'file.folder', value: 'A/B' })
    expect(groupChange(by('file.folder'), group(null, null))).toEqual({ property: 'file.folder', value: '' })
    expect(movedTo('Old/Note.md', 'A/B')).toBe('A/B/Note.md')
    expect(movedTo('Old/Note.md', '')).toBe('Note.md')
  })
})

describe('what a new note needs to be shown', () => {
  it('is what the filters of the base and of the view say outright', () => {
    const filters: BaseFilter = { and: ['file.inFolder("Work")', 'file.ext == "md"', { and: ['file.hasTag("task")', 'done == false'] }] }
    const here = view({ filters: 'status == "open"' })
    expect(newRowProperties(base(filters), here)).toEqual({ folder: 'Work', properties: { done: false, status: 'open', tags: ['task'] } })
  })

  it('takes numbers, ticks, days and tags', () => {
    const filters: BaseFilter = {
      and: ['note["Due date"] == date("2026-01-02")', 'n == 3', 'done == true', 'tags.contains("a")', 'file.hasTag("a")', 'file.hasTag("#b")'],
    }
    expect(newRowProperties(base(filters), view()).properties).toEqual({ 'Due date': '2026-01-02', n: 3, done: true, tags: ['a', 'b'] })
  })

  it('does not guess at the rest', () => {
    const filters: BaseFilter = {
      and: [
        { or: ['a == "1"', 'b == "2"'] },
        { not: ['c == "3"'] },
        'd != "4"',
        '!file.hasTag("x")',
        'e == "5" || f == "6"',
        'g > 7',
        'h == today()',
        'file.name == "Plan.md"',
      ],
    }
    expect(newRowProperties(base(filters), view())).toEqual({ properties: {} })
    expect(newRowProperties(base({ or: ['a == "1"'] }), view()).properties).toEqual({ a: '1' })
  })

  it('takes the inner one of two folders', () => {
    const inner = { folder: 'A/B', properties: {} }
    expect(newRowProperties(base({ and: ['file.inFolder("A")', 'file.inFolder("A/B/")'] }), view())).toEqual(inner)
    expect(newRowProperties(base({ and: ['file.inFolder("A/B")', 'file.inFolder("A")'] }), view())).toEqual(inner)
  })

  it('puts it in the group it was made in', () => {
    const filters: BaseFilter = { and: ['status == "open"', 'file.inFolder("A")'] }
    expect(newRowProperties(base(filters), by('note.status'), group('done', 'done'))).toEqual({ folder: 'A', properties: { status: 'done' } })
    expect(newRowProperties(base(filters), by('note.status'), group(null, null)).properties).toEqual({})
    expect(newRowProperties(base(filters), by('file.folder'), group('A/C', 'A/C'))).toEqual({ folder: 'A/C', properties: { status: 'open' } })
    expect(newRowProperties(base(filters), by('formula.x'), group('1', 1)).properties).toEqual({ status: 'open' })
  })
})
