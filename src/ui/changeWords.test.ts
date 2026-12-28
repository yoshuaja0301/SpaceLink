import { describe, expect, it } from 'vitest'

import type { Actor, ChangeEntry } from '../types'
import { count, dayOf, lostBefore, lostInRow, madeIt, mayBeText, stretchOf, undidIt, whatOf, whenOf, whoIn, whoOf } from './changeWords'

const AI: Actor = { kind: 'ai', id: 'claude-code', name: 'Claude Code', via: 'app' }
const OUTSIDE: Actor = { kind: 'outside', id: 'outside', name: 'Outside SpaceLink' }
const NOW = new Date(2026, 5, 15, 15, 0).getTime()
const at = (day: number, hour: number, minute = 0): number => new Date(2026, 5, day, hour, minute).getTime()
const entry = (more: Partial<ChangeEntry>): ChangeEntry =>
  ({ id: '1', time: at(15, 14, 2), action: 'edit', path: 'Work/Plan.md', actor: AI, before: 'a', after: 'b', textKept: true, ...more }) as ChangeEntry

describe('when', () => {
  it('is the time alone today, and names the day before that', () => {
    expect(whenOf(entry({}), NOW)).toBe('14:02')
    expect(whenOf(entry({ time: at(15, 13, 10), until: at(15, 13, 41) }), NOW)).toBe('13:10–13:41')
    expect(whenOf(entry({ time: at(14, 9, 5) }), NOW)).toBe('yesterday 09:05')
    expect(whenOf(entry({ time: at(2, 9, 5) }), NOW)).toBe('2 Jun 09:05')
    expect(dayOf(new Date(2025, 11, 31).getTime(), NOW)).toBe('31 Dec 2025')
  })

  it('names both days of a stretch over midnight', () => {
    expect(stretchOf(at(14, 23, 50), at(15, 0, 10), NOW)).toBe('yesterday 23:50 – today 00:10')
    expect(stretchOf(at(15, 13, 40), at(15, 14, 2), NOW)).toBe('today 13:40–14:02')
  })
})

describe('what', () => {
  it('is said in a few words', () => {
    expect(whatOf(entry({}))).toBe('Edited')
    expect(whatOf(entry({ saves: 38 }))).toBe('Edited, 38 saves')
    expect(whatOf(entry({ actor: OUTSIDE }))).toBe('Changed')
    expect(whatOf(entry({ action: 'create' }))).toBe('Created')
    expect(whatOf(entry({ action: 'remove' }))).toBe('Deleted')
    expect(whatOf(entry({ action: 'rename', from: 'Work/Old.md' }))).toBe('Renamed from "Old"')
    expect(whatOf(entry({ action: 'rename', from: 'Plan.md' }))).toBe('Moved from the top folder')
    expect(whatOf(entry({ undoes: ['a', 'b'] }))).toBe('Undid 2 changes')
    expect(whatOf(entry({ restores: 'a' }))).toBe('Put an old version back')
  })

  it('tells why the text before is not there', () => {
    expect(lostBefore(entry({}))).toBeUndefined()
    expect(lostInRow(entry({}))).toBe('')
    const unknown = entry({ textKept: false, before: undefined })
    expect(lostBefore(unknown)).toBe('The text from before this change is not known.')
    expect(lostInRow(unknown)).toBe(' · the text before is not known')
    expect(lostBefore(entry({ textKept: false }))).toBe('That version is no longer kept.')
    expect(lostInRow(entry({ textKept: false, noBefore: 'too-big' }))).toBe(' · too big to keep the text before')
    // A new file had no text before, and a renamed one kept its own.
    expect(lostBefore(entry({ textKept: false, action: 'create' }))).toBeUndefined()
  })

  it('counts, and names who it was', () => {
    expect([count(1, 'note'), count(7, 'note'), count(4001, 'change')]).toEqual(['1 note', '7 notes', '4,001 changes'])
    expect(undidIt(AI, 'Plan')).toBe('Undid Claude Code\'s change to "Plan".')
    expect(undidIt(OUTSIDE, 'Plan')).toBe('Undid the change made to "Plan" outside SpaceLink.')
    expect([mayBeText('a.md'), mayBeText('a.canvas'), mayBeText('a.PNG')]).toEqual([true, true, false])
  })

  it('does not call somebody else like the reader', () => {
    const user = { ...AI, name: 'User' }
    expect([whoOf(AI), whoOf(user), whoOf(OUTSIDE)]).toEqual(['Claude Code', 'User (an AI)', 'Outside SpaceLink'])
    expect(whoOf({ kind: 'person', id: 'k', name: 'You', via: 'key' })).toBe('You (another person)')
    expect([whoIn(user), madeIt(user)]).toEqual(['User (an AI)', 'User (an AI) made it'])
    expect(undidIt(user, 'Plan')).toBe('Undid User (an AI)\'s change to "Plan".')
  })
})
