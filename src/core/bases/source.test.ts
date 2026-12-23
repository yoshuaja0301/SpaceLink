import { describe, expect, it } from 'vitest'

import { makeNote, resolveFileTarget } from '../../state/store'
import type { Note, NotePath, VaultFile } from '../../types'
import { buildIndex } from '../graph'
import { toVaultFile } from '../vault/paths'
import { factsOf, propertyId, queryInput } from './source'

function vault(entries: Record<string, string>, files: VaultFile[] = []) {
  const notes = new Map<NotePath, Note>()
  for (const [path, text] of Object.entries(entries)) notes.set(path, makeNote(path, text, 5))
  return { notes, files, index: buildIndex(notes), resolveFile: resolveFileTarget }
}

describe('the facts of a file', () => {
  it('says what a note is called, where it is and what it holds', () => {
    const { notes, index } = vault({
      'Books/Dune.md': '---\ntags: [book]\nprice: 9\n---\nSee [[Herbert]] and #read. ![[Map]]\n',
      'People/Herbert.md': '',
    })
    expect(factsOf(notes.get('Books/Dune.md')!, index)).toMatchObject({
      path: 'Books/Dune.md',
      name: 'Dune.md',
      basename: 'Dune',
      folder: 'Books',
      ext: 'md',
      mtime: 5,
      ctime: null,
      tags: ['read', 'book'],
      links: ['People/Herbert.md'],
      embeds: ['Map'],
      properties: { tags: ['book'], price: 9 },
    })
  })

  it('counts the bytes of the file, also of other scripts and of lines that end as on Windows', () => {
    const text = 'é日😀\nend'
    const note = makeNote('A.md', text, 0)
    const { index } = vault({})
    expect(factsOf(note, index).size).toBe(new TextEncoder().encode(text).length)
    expect(factsOf(makeNote('A.md', text, 0, '\r\n'), index).size).toBe(new TextEncoder().encode(text).length + 1)
  })

  it('takes the time a note was made from its property `created`, and from nowhere else', () => {
    const { notes, index } = vault({
      'A.md': '---\ncreated: 2026-01-02\n---\n',
      'B.md': '---\ncreated: long ago\n---\n',
    })
    expect(factsOf(notes.get('A.md')!, index).ctime).toBe(new Date(2026, 0, 2).getTime())
    expect(factsOf(notes.get('B.md')!, index).ctime).toBeNull()
  })

  it('finds the links in the properties and the Markdown links, each once', () => {
    const { notes, index } = vault({
      'A.md': '---\nup: "[[Home|the start]]"\npeople:\n  - "[[Ann]]"\n---\n[[Home]] [plan](My%20plan.md#Next) [web](https://a.example)',
      'Home.md': '',
      'My plan.md': '',
    })
    expect(factsOf(notes.get('A.md')!, index).links).toEqual(['Home.md', 'Ann', 'My plan.md'])
  })

  it('knows of another file what the vault knows', () => {
    const file = toVaultFile('Docs/Report.pdf', 1200, 7)
    expect(factsOf(file, vault({}).index)).toMatchObject({
      name: 'Report.pdf',
      basename: 'Report',
      ext: 'pdf',
      folder: 'Docs',
      size: 1200,
      mtime: 7,
      tags: [],
      properties: {},
    })
  })

  it('stays the same object until the note or the place of a link changes', () => {
    const before = vault({ 'A.md': '[[B]]' })
    const note = before.notes.get('A.md')!
    const facts = factsOf(note, before.index)
    expect(facts.links).toEqual(['B'])

    const same = new Map(before.notes).set('C.md', makeNote('C.md', '', 0))
    expect(factsOf(note, buildIndex(same))).toBe(facts)

    // B is made: A is the note it was, and its link leads somewhere now.
    const more = new Map(before.notes).set('Notes/B.md', makeNote('Notes/B.md', '', 0))
    expect(factsOf(note, buildIndex(more)).links).toEqual(['Notes/B.md'])
  })
})

describe('the vault as a base sees it', () => {
  const report = toVaultFile('Docs/Report.pdf', 1200, 7)
  const entries = { 'A.md': '[[Report.pdf]] ![[Report.pdf]] [[B]]', 'B.md': '[[B]] [[A]] [[A]]' }

  it('holds the notes and the other files, and follows links to both', () => {
    const input = queryInput(vault(entries, [report]), 'A.md')
    expect(input.files.map((file) => file.path)).toEqual(['A.md', 'B.md', 'Docs/Report.pdf'])
    expect(input.self?.path).toBe('A.md')
    expect(input.self?.links).toEqual(['Docs/Report.pdf', 'B.md'])
    expect(input.self?.embeds).toEqual(['Docs/Report.pdf'])
    expect(input.resolve('report.pdf', 'B.md')).toBe('Docs/Report.pdf')
    expect(input.resolve('Nowhere', 'B.md')).toBeNull()
    expect(input.facts('Docs/Report.pdf')?.size).toBe(1200)
    expect(input.facts('Gone.md')).toBeNull()
  })

  it('names each note that links here once, and never the note itself', () => {
    const input = queryInput(vault(entries), null)
    expect(input.self).toBeNull()
    expect(input.backlinks('A.md')).toEqual(['B.md'])
    expect(input.backlinks('B.md')).toEqual(['A.md'])
  })

  it('counts what a property links to and what a note shows inside itself among the backlinks', () => {
    const input = queryInput(
      vault({
        'Plan.md': '',
        'Task.md': '---\nproject: "[[Plan]]"\nhours: 2\n---\n',
        'Page.md': '![[Plan]] ![[Report.pdf]]',
        'Web.md': '[p](Plan.md) [[Plan]]',
      }, [report]),
      null,
    )
    expect([...input.backlinks('Plan.md')].sort()).toEqual(['Page.md', 'Task.md', 'Web.md'])
    expect(input.backlinks('Docs/Report.pdf')).toEqual(['Page.md'])
    expect(input.backlinks('Task.md')).toEqual([])
  })

  it('follows a link anew when a note, an alias or a file comes to be there, also when the index is late', () => {
    const linksOfA = (here: ReturnType<typeof vault>): string[] => queryInput(here, 'A.md').self!.links
    const one = vault({ 'A.md': '[[Ann]] [[x.pdf]]', 'P.md': '' })
    expect(linksOfA(one)).toEqual(['Ann', 'x.pdf'])

    const alias = new Map(one.notes).set('P.md', makeNote('P.md', '---\naliases: [Ann]\n---\n', 0))
    // The store builds the index a moment after the notes.
    expect(linksOfA({ ...one, notes: alias })).toEqual(['Ann', 'x.pdf'])
    const two = { ...one, notes: alias, index: buildIndex(alias) }
    expect(linksOfA(two)).toEqual(['P.md', 'x.pdf'])
    expect(linksOfA({ ...two, files: [toVaultFile('x.pdf', 1, 1)] })).toEqual(['P.md', 'x.pdf'])
    expect(linksOfA({ ...two, files: [toVaultFile('Docs/x.pdf', 1, 1)] })).toEqual(['P.md', 'Docs/x.pdf'])

    const typed = new Map(alias).set('A.md', makeNote('A.md', '[[P]] and more', 1))
    const three = queryInput({ ...two, notes: typed, index: buildIndex(typed) }, 'A.md')
    expect(three.self!.links).toEqual(['P.md'])
    expect(three.facts('P.md')).toBe(queryInput(two, null).facts('P.md'))
  })

  it('gives the same list of files while the vault is the same', () => {
    const here = vault(entries, [report])
    const files = queryInput(here, null).files
    expect(queryInput({ ...here }, 'A.md').files).toBe(files)
    expect(queryInput({ ...here, notes: new Map(here.notes) }, null).files).not.toBe(files)
  })
})

it('gives a name without a prefix the one of a note', () => {
  expect(propertyId('cover')).toBe('note.cover')
  expect(propertyId('formula.picture')).toBe('formula.picture')
  expect(propertyId('file.mtime')).toBe('file.mtime')
  expect(propertyId('')).toBeNull()
  expect(propertyId(3)).toBeNull()
})
