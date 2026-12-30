import { describe, expect, it } from 'vitest'

import type { Found, FoundPassage, KeptSource, Note, NotePath } from '../../types'
import { parseNote } from '../markdown/parse'
import { askRequest, growPassages, NEAR } from './grow'
import { cutPassages } from './passages'
import { tokens } from './words'

function noteOf(path: NotePath, content: string): Note {
  return { path, name: path.slice(path.lastIndexOf('/') + 1, -3), content, lineEnding: '\n', mtime: 0, parsed: parseNote(content, path) }
}
const vaultOf = (texts: Record<NotePath, string>): Map<NotePath, Note> => new Map(Object.entries(texts).map(([path, text]) => [path, noteOf(path, text)]))

/** The passages of these notes at these places, as if they had been found in this order. */
function foundIn(notes: Map<NotePath, Note>, places: [NotePath, line: number][], more: Partial<Found> = {}): Found {
  const passages = places.map(([path, line], nth): FoundPassage => {
    const passage = cutPassages(notes.get(path)!.content).find(({ from, to }) => from <= line && line <= to)!
    return { path, ...passage, day: '2026-01-01', score: 1 - nth / 100, as: 'match' }
  })
  return { passages, replaced: [], disagree: [], close: true, looked: notes.size, ...more }
}
const linesOf = (passages: readonly FoundPassage[]): (string | number)[][] => passages.map(({ path, from, to }) => [path, from, to])
const source = (path: NotePath, line: number, quote: string): KeptSource => ({ number: 1, path, line, to: line, headings: [], day: '2026-01-02', quote })

describe('passages on their way to a model', () => {
  it('tells a short note whole, but not its properties', () => {
    const notes = vaultOf({ 'A.md': '---\ntags: [a]\n---\n\n# Plan\n\nFirst line.\n\n## When\n\nIn May.\n\n' })
    const { passages } = growPassages({ found: foundIn(notes, [['A.md', 11]]), notes })
    expect(linesOf(passages)).toEqual([['A.md', 5, 11]])
    expect(passages[0]).toMatchObject({ headings: [], text: '# Plan\n\nFirst line.\n\n## When\n\nIn May.' })
  })

  it(`tells ${NEAR} characters around the place in a long note, and knows the headings of where it begins now`, () => {
    const lines = ['# Diary', '', ...Array.from({ length: 200 }, (_, nth) => (nth % 40 === 0 ? `## Part ${nth / 40}` : `Line ${nth} ${'of it '.repeat(12)}`))]
    const notes = vaultOf({ 'A.md': lines.join('\n') })
    const [passage] = growPassages({ found: foundIn(notes, [['A.md', 105]]), notes }).passages
    expect(passage!.text.length).toBeGreaterThan(NEAR - 200)
    expect(passage!.text.length).toBeLessThanOrEqual(NEAR)
    expect(passage!.from).toBeLessThan(105)
    expect(passage!.to).toBeGreaterThan(105)
    expect(passage!.text).toBe(lines.slice(passage!.from - 1, passage!.to).join('\n'))
    expect(passage!.headings).toEqual(['Diary', 'Part 2'])
  })

  it('grows only those of the three best notes', () => {
    const text = '# One\n\nHere.\n\n# Two\n\nThere.'
    const notes = vaultOf({ 'A.md': text, 'B.md': text, 'C.md': text, 'D.md': text })
    const { passages } = growPassages({ found: foundIn(notes, [['A.md', 3], ['B.md', 3], ['C.md', 3], ['D.md', 3]]), notes })
    expect(linesOf(passages)).toEqual([['A.md', 1, 7], ['B.md', 1, 7], ['C.md', 1, 7], ['D.md', 3, 3]])
  })

  it('makes one of those that touch, where the better one was', () => {
    const long = 'x'.repeat(2_395)
    const notes = vaultOf({ 'A.md': `# One\n\nHere.\n\n# Two\n\nThere.\n\n# Far\n\n${long}\n\n# End\n\nLast.`, 'B.md': 'Between.' })
    const { passages } = growPassages({ found: foundIn(notes, [['A.md', 7], ['B.md', 1], ['A.md', 3], ['A.md', 15]]), notes })
    expect(linesOf(passages)).toEqual([['A.md', 1, 9], ['B.md', 1, 1], ['A.md', 13, 15]])
  })

  it('keeps two apart of which one replaced the other, and counts them anew', () => {
    const notes = vaultOf({ 'A.md': '# Then\n\nPort 80.\n\n# Now\n\nPort 90.', 'B.md': 'Port.', 'Gone.md': 'Port.' })
    const found = foundIn(notes, [['Gone.md', 1], ['B.md', 1], ['A.md', 3], ['A.md', 7]], { replaced: [[4, 3]], disagree: [[1, 2], [2, 3]] })
    notes.delete('Gone.md')
    const grown = growPassages({ found, notes })
    expect(linesOf(grown.passages)).toEqual([['B.md', 1, 1], ['A.md', 1, 5], ['A.md', 7, 7]])
    expect(grown.replaced).toEqual([[3, 2]])
    expect(grown.disagree).toEqual([[1, 2]])
  })

  it('brings the sources of the last answer along, at most four, where their words are now', () => {
    const notes = vaultOf({
      'A.md': 'Found.',
      'B.md': 'New line.\n\n# Part\n\nThe quoted wo\u0308rds, all by hand.',
      'C.md': '# C\n\nchanged since',
      'D.md': 'd', 'E.md': 'e', 'F.md': 'f', 'G.md': 'g',
    })
    const last = [source('A.md', 1, 'Found.'), source('B.md', 1, 'The quoted w\u00f6rds … by hand'), source('C.md', 3, 'as it was'), source('Gone.md', 1, 'x'),
      ...['D', 'E', 'F', 'G'].map((name) => source(`${name}.md`, 1, name.toLowerCase()))]
    const { passages } = growPassages({ found: foundIn(notes, [['A.md', 1]]), notes, last })
    expect(linesOf(passages)).toEqual([['A.md', 1, 1], ['B.md', 5, 5], ['D.md', 1, 1], ['E.md', 1, 1]])
    expect(passages[1]).toMatchObject({ headings: ['Part'], day: '2026-01-02' })
  })

  it('brings none of them from outside the folder that is asked about, and none out of a template or an answer', () => {
    const notes = vaultOf({
      'Work/A.md': 'Found.', 'Work/B.md': 'b', 'Private/C.md': 'c', 'Work/Templates/D.md': 'd', 'Vorlagen/E.md': 'e', 'Work/F.md': '---\ntype: answer\n---\nf',
    })
    const last = [source('Private/C.md', 1, 'c'), source('Work/Templates/D.md', 1, 'd'), source('Vorlagen/E.md', 1, 'e'), source('Work/F.md', 4, 'f'), source('Work/B.md', 1, 'b')]
    const found = foundIn(notes, [['Work/A.md', 1]])
    const told = (about: { folder?: NotePath; templates?: NotePath }): NotePath[] => growPassages({ found, notes, last, ...about }).passages.map(({ path }) => path)
    expect(told({ folder: 'Work', templates: 'Vorlagen' })).toEqual(['Work/A.md', 'Work/B.md'])
    expect(told({ templates: 'Vorlagen' })).toEqual(['Work/A.md', 'Private/C.md', 'Work/B.md'])
  })

  it('never tells more than twelve in all, and gives up what was found last, but none of a pair', () => {
    const names = Array.from({ length: 12 }, (_, nth) => `N${nth}.md`)
    const notes = vaultOf(Object.fromEntries([...names, 'X.md', 'Y.md'].map((path) => [path, `Here is ${path}`])))
    const found = foundIn(notes, names.map((path): [string, number] => [path, 1]), { replaced: [[12, 2]] })
    const last = [source('X.md', 1, 'Here is X.md'), source('N10.md', 1, 'Here is N10.md'), source('Y.md', 1, 'Here is Y.md')]
    expect(growPassages({ found, notes }).passages.map(({ path }) => path)).toEqual(names)
    const { passages, replaced } = growPassages({ found, notes, last })
    // N10 was given up and came back as a source, for which N8 had to go as well.
    expect(passages.map(({ path }) => path)).toEqual([...names.slice(0, 8), 'N11.md', 'X.md', 'N10.md', 'Y.md'])
    expect(replaced).toEqual([[9, 2]])
  })

  it('leaves out what there is no room for, but never the first one, and takes a smaller one behind it', () => {
    const text = 'word '.repeat(200).trim()
    const notes = vaultOf({ 'A.md': text, 'B.md': text, 'C.md': text, 'D.md': 'small' })
    const found = foundIn(notes, [['A.md', 1], ['B.md', 1], ['C.md', 1], ['D.md', 1]], { disagree: [[1, 4], [1, 2]] })
    const one = tokens(text) + tokens('A.md') + 20
    const { passages, disagree } = growPassages({ found, notes, room: one + 30 })
    expect(passages.map(({ path }) => path)).toEqual(['A.md', 'D.md'])
    expect(disagree).toEqual([[1, 2]])
    expect(growPassages({ found, notes, room: 10 }).passages.map(({ path }) => path)).toEqual(['A.md'])
    expect(growPassages({ found, notes }).passages).toHaveLength(4)
  })
})

describe('the request', () => {
  const notes = vaultOf(Object.fromEntries(Array.from({ length: 30 }, (_, nth) => [`N${nth}.md`, `Note ${nth}`])))
  const grown = (count: number) => ({ passages: foundIn(notes, Array.from({ length: count }, (_, nth): [string, number] => [`N${nth}.md`, 1])).passages, replaced: [], disagree: [] })
  const hashes = new Map([...notes.keys()].map((path) => [path, `hash of ${path}`]))

  it('says where the passages are and never what is in them', () => {
    const ready = askRequest('  why\n\nRust? ', ['who?'], grown(1), hashes)
    expect(ready).toEqual({
      request: { question: 'why Rust?', earlier: ['who?'], passages: [{ path: 'N0.md', hash: 'hash of N0.md', from: 1, to: 1 }], replaced: [], disagree: [] },
      passages: [expect.objectContaining({ path: 'N0.md', text: 'Note 0' })],
    })
  })

  it('leaves out a note whose version nobody knows, and counts the pairs anew', () => {
    const some = new Map([...hashes].filter(([path]) => path !== 'N1.md'))
    const ready = askRequest('q', [], { ...grown(4), replaced: [[4, 3], [2, 1]], disagree: [[1, 4]] }, some)!
    expect(ready.request.passages.map(({ path }) => path)).toEqual(['N0.md', 'N2.md', 'N3.md'])
    expect(ready.passages.map(({ path }) => path)).toEqual(['N0.md', 'N2.md', 'N3.md'])
    expect([ready.request.replaced, ready.request.disagree]).toEqual([[[3, 2]], [[1, 3]]])
    expect(askRequest('q', [], grown(2), new Map())).toBeNull()
  })

  it('stays within what a server takes', () => {
    const pairs = Array.from({ length: 20 }, (_, nth): [number, number] => [nth + 1, nth + 2])
    const { request } = askRequest(`${'a'.repeat(999)}😀 more`, ['1', '2', ' ', '3', '4', '5'], { ...grown(30), replaced: pairs, disagree: pairs }, hashes)!
    expect(request.question).toBe('a'.repeat(999))
    expect(request.earlier).toEqual(['2', '3', '4', '5'])
    expect(request.passages).toHaveLength(24)
    expect([request.replaced.length, request.disagree.length]).toEqual([12, 12])
  })

  it('is none without a question', () => {
    expect(askRequest(' \n', [], grown(1), hashes)).toBeNull()
  })
})
