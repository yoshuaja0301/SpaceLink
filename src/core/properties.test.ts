import { describe, expect, it } from 'vitest'

import { makeNote } from '../state/store'
import type { Note, NotePath } from '../types'
import {
  askingRename,
  kindOf,
  leftOf,
  listProperties,
  planRename,
  propertyNameProblem,
  renameIn,
  saidRename,
  sortProperties,
} from './properties'

const vault = (files: Record<NotePath, string>): Map<NotePath, Note> =>
  new Map(Object.entries(files).map(([path, yaml]) => [path, makeNote(path, `---\n${yaml}\n---\nText\n`, 0)]))

describe('the list', () => {
  const notes = vault({
    'a.md': 'status: done\nrating: 3\ndue: 2026-01-01\ntags: [x]\ndone: true',
    'b.md': 'status: 4\nrating:\nStatus: x\ntags: y',
    'c.md': 'status: open\nrating: high\n"due date": 2026-01-01 10:30',
  })
  const list = listProperties(notes)
  const of = (name: string) => list.find((one) => one.name === name)!

  it('has every name with its kind and how many notes have it', () => {
    expect(of('status')).toEqual({ name: 'status', count: 3, kind: 'text', others: ['b.md'] })
    expect(of('rating')).toMatchObject({ count: 3, kind: 'number', others: ['c.md'] })
    expect(of('due')).toMatchObject({ kind: 'date', others: [] })
    expect(of('due date')).toMatchObject({ kind: 'date' })
    expect(of('done')).toMatchObject({ kind: 'checkbox' })
    expect(of('tags')).toMatchObject({ kind: 'list' })
    expect(of('Status')).toMatchObject({ count: 1 })
  })

  it('goes by name or by count', () => {
    expect(sortProperties(list, 'name').map((one) => one.name)[0]).toBe('done')
    expect(sortProperties(list, 'count').map((one) => one.name).slice(0, 3)).toEqual(['rating', 'status', 'tags'])
  })

  it('knows what is empty', () => {
    expect([null, '', []].map(kindOf)).toEqual([null, null, null])
  })

  it('is quick over many notes', () => {
    const many = new Map([...Array(10_000).keys()].map((n) => [`${n}.md`, { ...notes.get('a.md')!, path: `${n}.md` }]))
    const start = performance.now()
    listProperties(many)
    expect(performance.now() - start).toBeLessThan(200)
  })
})

describe('another name', () => {
  const notes = vault({
    'a.md': 'state: open # soon\nother: 1',
    'b.md': 'state: open\nstatus: x',
    'c.md': 'type: task\nstatus: todo',
    'd.md': 'state: open',
    'e.md': 'state: &a open\nother: *a',
    'f.md': 'type: note\nstatus: new',
  })

  it('counts who gets it and who is left', () => {
    const plan = planRename(notes, 'state', 'status', (path) => path !== 'd.md')
    expect(plan).toMatchObject({ rename: ['a.md'], both: ['b.md'], tasks: [], denied: ['d.md'], unsafe: ['e.md'] })
    expect(leftOf(plan)).toHaveLength(3)
    expect(askingRename(plan, 1)).toEqual({
      title: 'Rename "state" to "status" in 4 notes?',
      message:
        '1 note already has "status". It is left as it is. You can read 1 of them but not change it. ' +
        '1 note is written in a way SpaceLink cannot change safely. It is left as it is. ' +
        '1 base uses the name and is changed as well.',
    })
  })

  it('leaves a task the names it needs, and only a task', () => {
    const plan = planRename(notes, 'status', 'state', () => true)
    expect(plan).toMatchObject({ rename: ['f.md'], both: ['b.md'], tasks: ['c.md'] })
    expect(askingRename(plan, 0).message).toContain('1 of them is a task, where SpaceLink needs this name.')
  })

  it('changes that one line', () => {
    expect(renameIn(notes.get('a.md')!.content, 'state', 'my status')).toBe('---\nmy status: open # soon\nother: 1\n---\nText\n')
    expect(renameIn('no properties', 'state', 'x')).toBeNull()
  })

  it('says what is no name, and what was done', () => {
    expect(propertyNameProblem('a', '')).not.toBeNull()
    expect(propertyNameProblem('a', 'a')).not.toBeNull()
    expect(propertyNameProblem('a', 'A')).toBeNull()
    expect(saidRename(203, 9, 2)).toBe('Renamed in 203 notes. 9 were left as they are, 2 could not be saved.')
    expect(saidRename(1, 0, 0)).toBe('Renamed in 1 note.')
  })
})
