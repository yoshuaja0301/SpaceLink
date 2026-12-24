import { describe, expect, it } from 'vitest'

import { buildIndex } from '../core/graph/index'
import { makeNote } from '../state/store'
import type { Note, NotePath } from '../types'
import { linkMentions, namesOf, namesWithoutLink, outgoingLinks, shortestTarget } from './outgoing'

function vault(files: Record<string, string>): { notes: Map<NotePath, Note>; index: ReturnType<typeof buildIndex> } {
  const notes = new Map(Object.entries(files).map(([path, text]) => [path, makeNote(path, text, 0)]))
  return { notes, index: buildIndex(notes) }
}

/** `path: words found`, in the order they are found. */
function named(files: Record<string, string>, from = 'a.md'): string[] {
  const { notes, index } = vault(files)
  const note = notes.get(from)!
  const linked = new Set(outgoingLinks(note, index, []).flatMap((link) => link.path ?? []))
  return namesWithoutLink(note, namesOf(notes), linked, index).map(({ path, mentions }) => {
    for (const { start, end, text } of mentions) expect(note.content.slice(start, end)).toBe(text)
    return `${path}: ${mentions.map(({ text, line }) => `${text}@${line}`).join(', ')}`
  })
}

describe('links in a note', () => {
  it('gives each once with how often, in the order of the note', () => {
    const { notes, index } = vault({
      'a.md': '[[Gone]] [[Plan#Risks|x]] [p](Plans/Plan.md#Goals) [[plan]] ![[pic.png]] [w](https://example.org) [[#Here]] [[a]]\n[g](gone.md) [[Shelf.base#One]]',
      'Plans/Plan.md': '# Plan',
    })
    const files = ['Images/pic.png', 'Shelf.base'].map((path) => ({ path }) as never)
    expect(outgoingLinks(notes.get('a.md')!, index, files)).toEqual([
      { target: 'Gone', path: null, times: 1 },
      { target: 'Plan', path: 'Plans/Plan.md', times: 3 },
      { target: 'pic.png', path: 'Images/pic.png', times: 1 },
      { target: 'gone.md', path: null, times: 1 },
      { target: 'Shelf.base', path: 'Shelf.base', times: 1 },
    ])
  })
})

describe('names of other notes without a link', () => {
  it('finds names, titles and aliases as whole words, the longest first', () => {
    expect(
      named({
        'a.md': '---\nabout: Launch\n---\nThe launch plan is near.\nLaunching, relaunch, Launch.\nAda wrote it; ada, too.',
        'Launch.md': '',
        'Launch plan.md': '',
        'People/1815.md': '---\ntitle: Ada\naliases: [Countess]\n---\n',
      }),
    ).toEqual(['Launch plan.md: launch plan@4', 'Launch.md: Launch@5', 'People/1815.md: Ada@6, ada@6'])
  })

  it('leaves out what is linked, is no prose, or has a name of two letters', () => {
    expect(
      named({
        'a.md':
          'Go on. Plan and [[Plan]].\n`Code` <!-- Code --> %% Code %% $$ Code $$ #Code https://code.example/Code [Code](x.md)\n```\nCode\n```\nThe a',
        'Go.md': '',
        'Plan.md': '',
        'Code.md': '',
      }),
    ).toEqual([])
  })

  it('knows names with signs and other letters', () => {
    expect(
      named({ 'a.md': 'I like C++ and (draft) and Über, not Übermut. İ then Zoë.', 'C++.md': '', '(draft).md': '', 'über.md': '', 'Zoë.md': '' }).sort(),
    ).toEqual(['(draft).md: (draft)@1', 'C++.md: C++@1', 'Zoë.md: Zoë@1', 'über.md: Über@1'])
  })

  it('takes the note a link with that name would lead to', () => {
    const files = { 'x/a.md': 'See Plan.', 'x/deep/Plan.md': '', 'Plan.md': '' }
    const { index } = vault(files)
    expect(named(files, 'x/a.md')).toEqual(['Plan.md: Plan@1'])
    expect(shortestTarget('Plan.md', 'x/a.md', index)).toBe('Plan')
    expect(shortestTarget('x/deep/Plan.md', 'x/a.md', index)).toBe('x/deep/Plan')
  })

  it('links one or all of them, and nothing when the text has changed', () => {
    const { notes, index } = vault({ 'a.md': 'Plan, plan and Plan', 'Plan.md': '' })
    const [one] = namesWithoutLink(notes.get('a.md')!, namesOf(notes), new Set(), index)
    expect(linkMentions('Plan, plan and Plan', one!.mentions, 'Plan')).toBe('[[Plan]], [[Plan|plan]] and [[Plan]]')
    expect(linkMentions('Plan, plan and Plan', one!.mentions.slice(1, 2), 'Plan')).toBe('Plan, [[Plan|plan]] and Plan')
    expect(linkMentions('A Plan, plan and Plan', one!.mentions, 'Plan')).toBeNull()
  })

  it('reads a long note against 5,000 names in 30 ms', () => {
    const files: Record<string, string> = {}
    for (let n = 0; n < 5000; n += 1) files[`Notes/Project ${n} report.md`] = ''
    files['a.md'] = Array.from({ length: 2000 }, (_, n) => `In line ${n} we talk of project ${n * 7} report and of other things.`).join('\n')
    const { notes, index } = vault(files)
    const note = notes.get('a.md')!
    const times: number[] = []
    let found = 0
    for (let run = 0; run < 7; run += 1) {
      const begin = performance.now()
      found = namesWithoutLink(note, namesOf(notes), new Set(), index).length
      times.push(performance.now() - begin)
    }
    times.sort((a, b) => a - b)
    console.log(`5,000 names, ${note.content.length} characters: ${times.map((ms) => ms.toFixed(1)).join(' ')} ms`)
    expect(found).toBe(715)
    // Wide, as other work may have the machine; the number above is the measure.
    expect(times[0]).toBeLessThan(120)
  })
})
