/** The note about a week: which week, what is in it, and nothing in it that is a link or a mark by accident. */
import { describe, expect, it } from 'vitest'

import { buildIndex } from '../graph/index'
import { parseNote } from '../markdown/parse'
import { boardOf, readTasks } from '../tasks'
import type { Finding } from './types'
import { notesOf } from './testing/notes'
import { weekAt, weekNote, weekPath } from './week'

const at = (text: string): number => new Date(`${text}T09:30:00`).getTime()
const NOW = at('2026-12-28')
const WEEK = weekAt(NOW, -1)

const task = (title: string, values: string, log = ''): string => `---\ntype: task\n${values}\n---\n# ${title}\n${log}`
const boardOn = (texts: Record<string, string>) => {
  const notes = notesOf(texts)
  void buildIndex(notes)
  return boardOf(readTasks(notes), NOW, () => null)
}
const finding = (text: string, ...paths: string[]): Finding => ({
  id: 'r-0000000000000000',
  rule: 'past-date',
  by: null,
  text,
  places: paths.map((path) => ({ path, line: 1, quote: '' })),
})

describe('weekAt', () => {
  it.each([
    ['2026-12-27', 0, '2026-W52', '2026-12-21', '2026-12-27'],
    ['2026-12-28', 0, '2026-W53', '2026-12-28', '2027-01-03'],
    ['2026-12-28', -1, '2026-W52', '2026-12-21', '2026-12-27'],
    ['2027-01-03', 0, '2026-W53', '2026-12-28', '2027-01-03'],
    ['2027-01-04', -1, '2026-W53', '2026-12-28', '2027-01-03'],
    ['2024-12-30', 0, '2025-W01', '2024-12-30', '2025-01-05'],
    // The clocks change in these weeks in most of Europe and America.
    ['2026-03-30', -1, '2026-W13', '2026-03-23', '2026-03-29'],
    ['2026-11-02', -1, '2026-W44', '2026-10-26', '2026-11-01'],
  ])('%s, %i weeks on', (day, further, name, first, last) => {
    expect(weekAt(at(day), further)).toEqual({ name, first, last })
  })

  it('has its note in the folder of the memory', () => {
    expect(weekPath('Memory', WEEK)).toBe('Memory/Review/2026-W52.md')
    expect(weekPath('', WEEK)).toBe('Review/2026-W52.md')
  })
})

describe('weekNote', () => {
  it('says what was done, what waits and what is worth a look', () => {
    const board = boardOn({
      'Memory/Tasks/Buy the domain.md': task('Buy the domain', 'status: done\nclaimed_by: Claude Code', '\n## Log\n- 2026-12-22 14:00 (Claude Code): done.\n'),
      'Memory/Tasks/Old.md': task('Old', 'status: done', '\n## Log\n- 2026-12-20 14:00 (Claude Code): done.\n'),
      'Memory/Tasks/Late.md': task('Late', 'status: todo\nowner: Claude Code\ndue: 2026-12-20'),
      'Memory/Tasks/Soon.md': task('Soon', 'status: todo\nowner: Claude Code\ndue: 2027-01-20'),
    })
    const findings = [finding('The website is said to run on two servers.', 'Memory/Website.md', 'Memory/Servers.md')]
    const text = weekNote({ week: WEEK, board, findings, now: NOW })!
    expect(text).toBe(`---
type: review-week
week: 2026-W52
created: 2026-12-28
---
# Review of week 52, 2026

## Done
- [[Memory/Tasks/Buy the domain]] (Claude Code, 2026-12-22)

## Overdue
- [[Memory/Tasks/Late]], due 2026-12-20

## Worth a look
- [[Memory/Website]] and [[Memory/Servers]]: The website is said to run on two servers.
`)
  })

  it('does not call somebody else like the reader', () => {
    const done = (name: string): string => task(name, `status: done\nclaimed_by: ${name}`, `\n## Log\n- 2026-12-22 14:00 (${name}): done.\n`)
    const text = weekNote({ week: WEEK, board: boardOn({ 'T/A.md': done('You'), 'T/B.md': done('User') }), findings: [], now: NOW })!
    expect(text).toContain('- [[T/A]] (You (somebody else), 2026-12-22)\n')
    // Who has no account signs so, and it may be the reader.
    expect(text).toContain('- [[T/B]] (User, 2026-12-22)\n')
  })

  it('is no note when there is nothing to say', () => {
    expect(weekNote({ week: WEEK, board: boardOn({}), findings: [], now: NOW })).toBeNull()
  })

  it('takes no more than 20 lines a section, and says how many there are', () => {
    const many = (number: number) =>
      weekNote({ week: WEEK, board: boardOn({}), findings: Array.from({ length: number }, () => finding('Look.', 'A.md')), now: NOW })!
    expect(many(20).match(/^- /gm)).toHaveLength(20)
    expect(many(20)).not.toContain('more')
    expect(many(57).match(/^- /gm)).toHaveLength(20)
    expect(many(57)).toContain('- … and 38 more\n')
  })

  it('makes no link, tag or comment of what it quotes', () => {
    const texts = ['[[Hom]] leads nowhere.', 'Due: #urgent %%hidden [a](b.md) <b>x', 'a `b $$c ==d ~~e __f **g', '![[gone.png]] shows a file that is not there.']
    const text = weekNote({ week: WEEK, board: boardOn({}), findings: texts.map((one) => finding(one, 'A [1].md')), now: NOW })!
    const { links, allTags, tasks, markdownLinks } = parseNote(text, 'Memory/Review/2026-W52.md')
    expect([links, allTags, tasks, markdownLinks]).toEqual([[], [], [], []])
    expect(text).toContain('- "A  1 ": \\[\\[Hom\\]\\] leads nowhere.')
  })
})
