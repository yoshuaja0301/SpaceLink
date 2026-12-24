import { describe, expect, it } from 'vitest'

import { makeNote } from '../../state/store'
import type { Note } from '../../types'
import { writeCanvas } from './canvasFile'
import { knownBefore, relinkCards, relinker } from './relink'
import type { Known } from './relink'
import { bigCanvas, card, modelOf } from './testing'
import type { CanvasModel } from './types'

type Moves = [from: string, to: string][]

const notesOf = (paths: readonly string[], text = ''): Map<string, Note> =>
  new Map(paths.map((path) => [path, makeNote(path, text, 0)]))

/** What there is now, by the paths of the notes and the files, and before the moves. */
function known(
  paths: readonly string[],
  moves: Moves,
): { moves: { from: string; to: string }[]; before: Known; after: Known } {
  const notes = notesOf(paths.filter((path) => path.endsWith('.md')))
  const files = paths.filter((path) => !path.endsWith('.md')).map((path) => ({ path }))
  const made = moves.map(([from, to]) => ({ from, to }))
  return { moves: made, before: knownBefore(notes, files, made), after: knownBefore(notes, files, []) }
}

const one = (text: string): CanvasModel => ({ nodes: [card('a', 0, 0, { text })], edges: [] })

/** The text of a card on `canvas` after the moves; `paths` is what there is by then. */
function relinked(text: string, paths: readonly string[], moves: Moves, canvas = 'Plan.canvas'): unknown {
  const now = known(paths, moves)
  return relinkCards(one(text), canvas, now.moves, now.before, now.after).nodes[0]!.text
}

describe('links in text cards', () => {
  it('follow a note in the form they had', () => {
    const paths = ['Work/Offer.md', 'Other.md']
    const text = 'See [[Old]], [[Old.md#Risks|the offer]], ![[ Notes/Old ]], [[Other]] and `[[Old]]`. **[[old|x]]**'
    expect(relinked(text, paths, [['Notes/Old.md', 'Work/Offer.md']])).toBe(
      'See [[Offer]], [[Offer.md#Risks|the offer]], ![[ Work/Offer ]], [[Other]] and `[[Old]]`. **[[Offer|x]]**',
    )
  })

  it('are written out where the name alone would find another note', () => {
    expect(relinked('[[Old]]', ['A/Same.md', 'Same.md'], [['A/Old.md', 'A/Same.md']])).toBe('[[A/Same]]')
  })

  it('say `.md` where only that finds a note at the top, and not the one of its name beside the canvas', () => {
    const text = '[[Work#Today|now]] ![[F/Work]]'
    expect(relinked(text, ['F/Plan.md', 'Plan.md'], [['F/Work.md', 'Plan.md']], 'F/Board.canvas')).toBe(
      '[[Plan.md#Today|now]] ![[Plan.md]]',
    )
  })

  it('follow a file', () => {
    const moves: Moves = [['Hall.png', 'Pictures/Room.png']]
    expect(relinked('![[Hall.png|300]] [[Hall]]', ['Pictures/Room.png'], moves)).toBe('![[Room.png|300]] [[Hall]]')
    const twice = ['Pictures/Room.png', 'Room.png']
    expect(relinked('![[hall.PNG]]', twice, moves)).toBe('![[Pictures/Room.png]]')
  })

  it('follow a note that was put into another', () => {
    expect(relinked('[[A]] [[B]] [[A#Part]]', ['B.md'], [['A.md', 'B.md']])).toBe('[[B]] [[B]] [[B#Part]]')
    // And that one got another name later in the same round.
    const moves: Moves = [['A.md', 'B.md'], ['B.md', 'C.md']]
    expect(relinked('[[A]] [[B]]', ['C.md'], moves)).toBe('[[C]] [[C]]')
  })

  it('follow through several moves, and notes that change places', () => {
    const there: Moves = [['A.md', 'B.md'], ['B.md', 'X/C.md'], ['X/C.md', 'D.md']]
    expect(relinked('[[A]]', ['D.md'], there)).toBe('[[D]]')
    const swap: Moves = [['A.md', 'T.md'], ['B.md', 'A.md'], ['T.md', 'B.md']]
    expect(relinked('[[A]] [[B|a]] [[A]]', ['A.md', 'B.md'], swap)).toBe('[[B]] [[A|a]] [[B]]')
    const back: Moves = [['A.md', 'B.md'], ['B.md', 'A.md']]
    // The second was written while the note had that name.
    expect(relinked('[[A]] [[B]]', ['A.md'], back)).toBe('[[A]] [[A]]')
    // A new note took the old name and went on: the links meant the first one.
    const again: Moves = [['A.md', 'B.md'], ['A.md', 'C.md']]
    expect(relinked('[[A]]', ['B.md', 'C.md'], again)).toBe('[[B]]')
  })

  it('still lead to the same notes when the canvas itself moves', () => {
    const paths = ['Old/Note.md', 'New/Note.md', 'Old/Only.md', 'Old/x.png', 'New/x.png']
    const text = '[[Note]] [[Note.md#A|b]] [[Only]] ![[x.png]] [[Gone]] [[New/Note]]'
    const moves: Moves = [['Old/Plan.canvas', 'New/Plan.canvas']]
    expect(relinked(text, [...paths, 'New/Plan.canvas'], moves, 'New/Plan.canvas')).toBe(
      '[[Old/Note]] [[Old/Note.md#A|b]] [[Only]] ![[Old/x.png]] [[Gone]] [[New/Note]]',
    )
    // The whole folder went: what was beside it still is.
    const folder: Moves = [['Old/Plan.canvas', 'New/Plan.canvas'], ['Old/Note.md', 'New/Note.md']]
    const now = ['Note.md', 'New/Note.md', 'New/Plan.canvas']
    expect(relinked('[[Note]] [[Old/Note]]', now, folder, 'New/Plan.canvas')).toBe('[[Note]] [[New/Note]]')
    const all: Moves = [['Old/Plan.canvas', 'New/Plan.canvas'], ['Old/a.png', 'New/b.png'], ['Old/A.md', 'New/B.md']]
    const files = ['B.md', 'New/B.md', 'New/b.png']
    expect(relinked('[[A]] ![[a.png]]', files, all, 'New/Plan.canvas')).toBe('[[B]] ![[b.png]]')
  })

  it('leave the rest of the text and of the file as it was', () => {
    const text = '---\r\nup: "[[Old]]"\r\n---\r\n# [[Old]]\r\n\r\n```\r\n[[Old]]\r\n```\r[[Old]]\n'
    expect(relinked(text, ['New.md'], [['Old.md', 'New.md']])).toBe(
      '---\r\nup: "[[Old]]"\r\n---\r\n# [[New]]\r\n\r\n```\r\n[[Old]]\r\n```\r[[New]]\n',
    )
    const before =
      '{ "nodes": [ {"id":"a", "x":0,"y":0,"width":1e2,"height":9,"type":"text","text":"\\u005b[Old]]","k":1.0} ] }'
    const now = known(['New.md'], [['Old.md', 'New.md']])
    const next = relinkCards(modelOf(before), 'c.canvas', now.moves, now.before, now.after)
    expect(writeCanvas(next, before)).toBe(before.replace('\\u005b[Old]]', '[[New]]'))
  })

  it('give back the same model when nothing has to be changed', () => {
    const now = known(['New.md', 'Else.md'], [['Old.md', 'New.md']])
    for (const model of [one('No link'), one('[[Else]] [[New]] [[Gone]]'), bigCanvas(200)])
      expect(relinkCards(model, 'Plan.canvas', now.moves, now.before, now.after)).toBe(model)
    const none = known(['Old.md'], [])
    const model = one('[[Old]]')
    expect(relinkCards(model, 'Plan.canvas', none.moves, none.before, none.after)).toBe(model)
  })

  it('follow a folder of 200 notes in one round, quickly', () => {
    const rest = Array.from({ length: 10_000 }, (_, at) => `Rest/${at % 100}/Note ${at}.md`)
    const files = Array.from({ length: 5_000 }, (_, at) => `Files/${at}.png`)
    const moves = Array.from({ length: 200 }, (_, at): [string, string] => [`Old/N${at}.md`, `New/N${at}.md`])
    const text = moves.map(([from]) => `- [[${from.slice(0, -3)}]] and [[Note 7]]`).join('\n')
    const model = { nodes: Array.from({ length: 1000 }, (_, at) => card(`c${at}`, 0, 0, { text })), edges: [] }
    const now = known([...rest, ...files, ...moves.map(([, to]) => to)], moves)
    const start = performance.now()
    const next = relinker(now.moves, now.before, now.after)(model, 'Plan.canvas')
    expect(performance.now() - start).toBeLessThan(6_000)
    expect(next.nodes[999]!.text).toBe(text.replaceAll('Old/', 'New/'))
  })

  it('cost little in a file made to be slow', () => {
    const now = known(
      ['New.md', 'New/x.png', 'Plans/Plan.canvas'],
      [['Old.md', 'New.md'], ['x.png', 'New/x.png'], ['Plan.canvas', 'Plans/Plan.canvas']],
    )
    const different = Array.from({ length: 150_000 }, (_, at) => `[[Old|${at}]] ![[x.png|${at}]]`).join('')
    for (const text of ['[[Old]]'.repeat(600_000), different, '[['.repeat(2_400_000)]) {
      const start = performance.now()
      relinkCards(one(text), 'Plans/Plan.canvas', now.moves, now.before, now.after)
      expect(performance.now() - start).toBeLessThan(30_000)
    }
    const chain = Array.from({ length: 10_000 }, (_, at): [string, string] => [`${at}.md`, `${at + 1}.md`])
    const start = performance.now()
    expect(relinked('[[0]] [[5000]]', ['10000.md'], chain)).toBe('[[10000]] [[10000]]')
    expect(performance.now() - start).toBeLessThan(6_000)
  }, 60_000)
})
