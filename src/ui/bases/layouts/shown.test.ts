import { describe, expect, it } from 'vitest'

import type { BaseModel, BaseResult } from '../../../core/bases/types'
import { cardSizeIn, linesOf, pictureLook, pictureOf, propertiesIn, titleOf } from './shown'
import { groupOf, propertiesOf } from './testing'

describe('the title and the lines of a card', () => {
  const row = propertiesOf('Work/Plan', { title: 'The plan', status: 'todo', empty: '', cost: 0, tags: ['a', 'b'], who: '[[People/Ann|Ann]]' })
  it('is the first property, and the name of the file when that is empty', () => {
    expect(titleOf(row, ['file.name'])).toBe('Plan')
    expect(titleOf(row, ['note.title', 'file.name'])).toBe('The plan')
    expect(titleOf(row, ['note.empty'])).toBe('Plan')
    expect(titleOf(row, [])).toBe('Plan')
    expect(titleOf(propertiesOf('Pic.png', {}), ['file.name'])).toBe('Pic.png')
  })
  it('leaves out what is empty, but not a nought', () => {
    const lines = linesOf(row, ['file.name', 'note.status', 'note.empty', 'note.missing', 'note.cost', 'note.who'])
    expect(lines.map(({ property, text }) => [property, text])).toEqual([['note.status', 'todo'], ['note.cost', '0'], ['note.who', 'Ann']])
  })
  it('says why a value could not be worked out', () => {
    const wrong = { ...row, values: { 'formula.x': { t: 'error' as const, message: 'No such function.' } } }
    expect(linesOf(wrong, ['file.name', 'formula.x'])).toEqual([{ property: 'formula.x', text: 'Error', wrong: 'No such function.' }])
  })
  it('does not take a name of the language for a property', () => {
    expect(linesOf(row, ['file.name', 'note.constructor', 'note.toString'])).toEqual([])
  })
})

describe('the picture of a card', () => {
  it.each([
    ['[[Pictures/Tree.png]]', { kind: 'file', target: 'Pictures/Tree.png' }],
    ['![[Tree.png|300]]', { kind: 'file', target: 'Tree.png' }],
    ['Pictures/Tree.png', { kind: 'file', target: 'Pictures/Tree.png' }],
    ['https://example.com/a.png', { kind: 'address', url: 'https://example.com/a.png' }],
    ['![Tree](https://example.com/a.png)', { kind: 'address', url: 'https://example.com/a.png' }],
    ['#a1B2c3', { kind: 'color', color: '#a1B2c3' }],
    ['#fff', { kind: 'color', color: '#fff' }],
    ['', null],
    ['javascript:alert(1)', null],
    ['file:///etc/passwd', null],
  ])('reads %s', (written, wanted) => expect(pictureOf(written)).toEqual(wanted))
  it('takes the first of a list, and nothing from a number', () => {
    expect(pictureOf({ t: 'list', items: [null, { t: 'link', target: 'A.png' }] })).toEqual({ kind: 'file', target: 'A.png' })
    expect(pictureOf(3)).toBeNull()
    expect(pictureOf(null)).toBeNull()
  })
  it('is looked at as the file says, and with nonsense in the file as if nothing were said', () => {
    expect(pictureLook({})).toBeNull()
    expect(pictureLook({ image: 'cover' })).toEqual({ property: 'note.cover', whole: false, shape: 1 })
    expect(pictureLook({ image: 'note.cover', imageFit: 'contain', imageAspectRatio: 1.5 })).toEqual({ property: 'note.cover', whole: true, shape: 1.5 })
    expect(pictureLook({ image: 'cover', imageAspectRatio: 'wide' })?.shape).toBe(1)
    expect([cardSizeIn({}), cardSizeIn({ cardSize: 320 }), cardSizeIn({ cardSize: -5 }), cardSizeIn({ cardSize: '20' })]).toEqual([200, 320, 200, 200])
  })
})

it('offers the properties of the notes, the fitting ones first', () => {
  const rows = [propertiesOf('A', { status: 'todo', due: '2026-01-02' }), propertiesOf('B', { status: 'done' })]
  const result = { groups: [groupOf(null, rows)] } as unknown as BaseResult
  const model = { formulas: { late: 'due < now()' } } as unknown as BaseModel
  expect(propertiesIn(model, result)).toEqual(['note.status', 'note.due', 'formula.late'])
  expect(propertiesIn(model, result, (value) => typeof value === 'object')).toEqual(['note.due', 'note.status', 'formula.late'])
})
