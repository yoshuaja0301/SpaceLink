/** Who changed something today. */
import { expect, it } from 'vitest'

import type { Happening, Who } from '../../core/brain/lights'
import { rowsOf } from './HereNow'
import { noteOf } from './useBrain'

const NOW = new Date(2026, 4, 12, 18).getTime()
const hour = (h: number, day = 12): number => new Date(2026, 4, day, h).getTime()
const claude: Who = { key: 'ai:claude-code', kind: 'ai', name: 'Claude Code' }
const anna: Who = { key: 'person:anna', kind: 'person', name: 'Anna' }
const outside: Who = { key: 'outside', kind: 'outside', name: 'Outside SpaceLink' }
const one = (who: Who | null, at: number, more: Partial<Happening> = {}): Happening => ({ word: 'changed', at, who, note: 'Work/Plan.md', ...more })

it('each has one row with the last they did, whoever was last first', () => {
  const rows = rowsOf({ lately: [one(claude, hour(15), { note: 'Home.md' }), one(claude, hour(14))], earlier: [one(anna, hour(16)), one(claude, hour(9))] }, NOW)
  expect(rows.map(({ who, did, one: { at } }) => [who.name, did, new Date(at).getHours()])).toEqual([
    ['Anna', 'changed "Plan"', 16],
    ['Claude Code', 'changed "Home"', 15],
  ])
})

it('says once that it was outside SpaceLink', () => {
  expect(rowsOf({ lately: [], earlier: [one(outside, hour(9))] }, NOW).map(({ did }) => did)).toEqual(['"Plan" was changed'])
})

it('has nobody of another day, and nobody where nobody knows who it was', () => {
  expect(rowsOf({ lately: [one(null, hour(12))], earlier: [one(anna, hour(12, 11))] }, NOW)).toEqual([])
})

it('leads to where the note is now', () => {
  expect(noteOf(one(anna, NOW, { word: 'renamed', to: 'Work/Idea.md' }))).toBe('Work/Idea.md')
  expect(noteOf(one(anna, NOW, { word: 'link', to: 'Home.md' }))).toBe('Work/Plan.md')
})
