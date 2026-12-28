/** What happened today, played in a few seconds. */
import { describe, expect, it } from 'vitest'

import type { Actor, ChangeEntry } from '../../types'
import { MOST, lastDay, paceOf, played } from './today'

const app: Actor = { kind: 'ai', id: 'claude-code', name: 'Claude Code', via: 'app' }
const NOW = new Date(2026, 11, 24, 20, 0).getTime()
const midnight = new Date(2026, 11, 24).getTime()
const MINUTE = 60_000

let made = 0
const entry = (time: number, path = 'A.md', more: Partial<ChangeEntry> = {}): ChangeEntry => ({
  id: `${String(time).padStart(15, '0')}-${String(made++).padStart(6, '0')}`,
  time,
  action: 'edit',
  path,
  actor: app,
  undone: false,
  textKept: true,
  ...more,
})
const all = { knows: () => true, isYou: () => false }

describe('what is played', () => {
  it('is nothing when nothing happened', () => {
    expect(played([], NOW, all)).toEqual([])
  })

  it('is all of it, in its order, and said to be earlier', () => {
    const some = [entry(midnight + 3 * MINUTE, 'C.md'), entry(midnight + MINUTE, 'A.md'), entry(midnight + 2 * MINUTE, 'B.md')]
    expect(played(some, NOW, all).map(({ note }) => note)).toEqual(['A.md', 'B.md', 'C.md'])
    expect(played(some, NOW, all).every(({ earlier, many }) => earlier && !many)).toBe(true)
    expect(played([...some, ...some], NOW, all)).toHaveLength(3)
  })

  it('is only of today, from midnight on', () => {
    const some = [entry(midnight - 1, 'Yesterday.md'), entry(midnight, 'First.md'), entry(NOW, 'Now.md'), entry(NOW + 86_400_000, 'Tomorrow.md')]
    expect(played(some, NOW, all).map(({ note }) => note)).toEqual(['First.md', 'Now.md'])
  })

  it('is thinned out evenly when it was a lot, with the first and the last', () => {
    for (const many of [60, 61, 100, 2000]) {
      const some = Array.from({ length: many }, (_, i) => entry(midnight + i * 5000, `N${i}.md`))
      const shown = played(some, NOW, all)
      expect(shown).toHaveLength(MOST)
      const places = shown.map(({ note }) => Number(note.slice(1, -3)))
      expect(places[0]).toBe(0)
      expect(places.at(-1)).toBe(many - 1)
      const steps = places.slice(1).map((place, i) => place - places[i]!)
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(1)
      expect(Math.max(...steps) - Math.min(...steps)).toBeLessThanOrEqual(1)
      expect(lastDay(some, NOW, all)).toHaveLength(many)
    }
  })

  it('is of the last day that had something, when today had nothing', () => {
    const day = (back: number, hour: number): number => new Date(2026, 11, 24 - back, hour).getTime()
    const some = [entry(day(3, 9), 'A.md'), entry(day(3, 22), 'B.md'), entry(day(4, 23), 'Before.md')]
    expect(played(some, NOW, all).map(({ note }) => note)).toEqual(['A.md', 'B.md'])
    expect(played([entry(day(30, 9))], NOW, all)).toHaveLength(1)
    expect(played([entry(day(31, 9))], NOW, all)).toEqual([])
  })

  it('looks further back when the reader has none of the notes of that day', () => {
    const some = [entry(midnight, 'Private/x.md'), entry(midnight - 86_400_000, 'A.md')]
    const shown = played(some, NOW, { ...all, knows: (path) => path === 'A.md' })
    expect(shown.map(({ note }) => note)).toEqual(['A.md'])
    expect(played(some, NOW, { ...all, knows: () => false })).toEqual([])
  })

  it('counts a sitting where it ended', () => {
    const sitting = entry(midnight - 10 * MINUTE, 'A.md', { until: midnight + 5 * MINUTE, saves: 40 })
    expect(played([sitting], NOW, all)).toMatchObject([{ at: midnight + 5 * MINUTE }])
  })

  it('lights the note as it is called now, and still says its old names', () => {
    const some = [entry(midnight, 'Untitled.md', { action: 'create' }), entry(midnight + MINUTE, 'Plan.md', { action: 'rename', from: 'Untitled.md' }), entry(midnight + 2 * MINUTE, 'Plan.md')]
    expect(played(some, NOW, { ...all, knows: (path) => path === 'Plan.md' })).toMatchObject([
      { word: 'made', note: 'Plan.md' },
      { word: 'renamed', note: 'Untitled.md', to: 'Plan.md' },
      { word: 'changed', note: 'Plan.md' },
    ])
  })

  it('leaves out a name it had only for a while', () => {
    const some = [entry(midnight, 'B.md', { action: 'rename', from: 'A.md' }), entry(midnight + MINUTE, 'C.md', { action: 'rename', from: 'B.md' })]
    expect(played(some, NOW, { ...all, knows: (path) => path === 'C.md' })).toMatchObject([{ word: 'renamed', note: 'B.md', to: 'C.md' }])
  })

  it('leaves out what is not there any more: there is no neuron to light', () => {
    const some = [entry(midnight, 'Gone.md', { action: 'create' }), entry(midnight + MINUTE, 'Gone.md', { action: 'remove' }), entry(midnight + 2 * MINUTE, 'A.md')]
    expect(played(some, NOW, { ...all, knows: (path) => path === 'A.md' }).map(({ note }) => note)).toEqual(['A.md'])
  })

  it('marks what was only noticed that day', () => {
    expect(played([entry(midnight, 'A.md', { late: true })], NOW, all)).toMatchObject([{ late: true, earlier: true }])
  })
})

describe('the pace', () => {
  it('is unhurried for a few, and is over in twenty seconds for the most there are', () => {
    expect(paceOf(1)).toBe(600)
    expect(paceOf(10)).toBe(600)
    expect(paceOf(MOST) * MOST).toBeLessThanOrEqual(20_000)
    expect(paceOf(MOST)).toBeGreaterThan(300)
    expect(paceOf(0)).toBe(0)
  })
})
