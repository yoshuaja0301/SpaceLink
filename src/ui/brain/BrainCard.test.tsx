/** What is said of the note that is chosen. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ChangeEntry } from '../../types'
import { asSpoken, lastWords, placeOf } from './BrainCard'
import { brainWith } from './testing'
import { CLAUDE } from './testVault'

const NOW = new Date(2026, 4, 12, 18)
beforeEach(() => void vi.useFakeTimers({ now: NOW }))
afterEach(() => void vi.useRealTimers())

const entry = (more: Partial<ChangeEntry>): ChangeEntry => ({
  id: 'a',
  time: new Date(2026, 4, 12, 14, 2).getTime(),
  action: 'edit',
  path: 'Work/Plan.md',
  actor: CLAUDE,
  undone: false,
  textKept: true,
  ...more,
})

it('its links are counted from both ends, and its region is the folder', () => {
  const brain = brainWith(['Work/Plan.md', 'Work/Budget.md', 'Home.md'], [['Work/Plan.md', 'Work/Budget.md'], ['Home.md', 'Work/Plan.md']])
  expect(placeOf(brain, 'Work/Plan.md')).toEqual({ links: 2, region: 'Work' })
  expect(asSpoken(brain, 'Work/Plan.md')).toBe('Plan, Work, 2 links.')
  expect(asSpoken(brain, 'Work/Budget.md')).toBe('Budget, Work, 1 link.')
  // Before it has a place there is only its name to say.
  expect(asSpoken(brain, 'Work/New.md')).toBe('New, 0 links.')
  expect(asSpoken(null, 'Work/Plan.md')).toBe('Plan, 0 links.')
})

it('who last changed it and when, with the time only while it still says something', () => {
  expect(lastWords(entry({}))).toBe('Last changed by Claude Code, today 14:02')
  expect(lastWords(entry({ actor: { kind: 'ai', id: 'x', name: 'User' } }))).toBe('Last changed by User (an AI), today 14:02')
  expect(lastWords(entry({ action: 'create' }))).toBe('Created by Claude Code, today 14:02')
  expect(lastWords(entry({ action: 'rename' }))).toBe('Last renamed by Claude Code, today 14:02')
  expect(lastWords(entry({ actor: { kind: 'outside', id: 'outside', name: 'Outside SpaceLink' } }))).toBe('Last changed outside SpaceLink, today 14:02')
  expect(lastWords(entry({ time: new Date(2026, 4, 11, 9, 5).getTime() }))).toBe('Last changed by Claude Code, yesterday 09:05')
  expect(lastWords(entry({ time: new Date(2026, 3, 2, 9, 5).getTime() }))).not.toContain('09:05')
  // Many small edits in one go are one change: the last of them counts.
  expect(lastWords(entry({ until: new Date(2026, 4, 12, 15, 30).getTime() }))).toBe('Last changed by Claude Code, today 15:30')
})
