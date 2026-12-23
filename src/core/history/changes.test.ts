import { describe, expect, it } from 'vitest'

import type { Actor, ChangeEntry } from '../../types'
import { countFiles, groupChanges, newestFirst } from './changes'

const MINUTE = 60_000
const CLAUDE: Actor = { kind: 'ai', id: 'claude-code', name: 'Claude Code', via: 'app' }
const OWNER: Actor = { kind: 'person', id: 'owner', name: 'Owner', via: 'token' }

let made = 0
const entry = (minute: number, actor: Actor, more: Partial<ChangeEntry> = {}): ChangeEntry => ({
  id: `${String(minute).padStart(9, '0')}-${String((made += 1)).padStart(8, '0')}`,
  time: minute * MINUTE,
  action: 'edit',
  path: 'Plan.md',
  actor,
  undone: false,
  textKept: true,
  ...more,
})

describe('groupChanges', () => {
  it('makes one group of what an AI did in one session, whatever happened in between', () => {
    const entries = [
      entry(0, CLAUDE, { session: 'one' }),
      entry(5, OWNER),
      entry(90, CLAUDE, { session: 'one', path: 'Budget.md' }),
      entry(91, CLAUDE, { session: 'two' }),
    ]
    const groups = groupChanges(entries)
    expect(groups.map(({ actor, session, notes, from, to }) => [actor.id, session, notes, from / MINUTE, to / MINUTE])).toEqual([
      ['claude-code', 'two', 1, 91, 91],
      ['claude-code', 'one', 2, 0, 90],
      ['owner', undefined, 1, 5, 5],
    ])
    expect(groups[1]!.entries.map(({ path }) => path)).toEqual(['Budget.md', 'Plan.md'])
  })

  it('begins a new group after half an hour without a session, counted from the last save', () => {
    const entries = [
      entry(0, OWNER, { until: 50 * MINUTE, saves: 38 }),
      entry(80, OWNER),
      entry(111, OWNER),
      entry(112, CLAUDE, { session: 'none' }),
      entry(143, CLAUDE, { session: 'none' }),
    ]
    expect(groupChanges(entries).map(({ actor, entries: some }) => [actor.id, some.length])).toEqual([
      ['claude-code', 1],
      ['claude-code', 1],
      ['owner', 1],
      ['owner', 2],
    ])
  })

  it('tells an AI with a key from an app of the same name', () => {
    expect(groupChanges([entry(0, CLAUDE), entry(1, { ...CLAUDE, via: 'key' })])).toHaveLength(2)
  })

  it('keeps the key of a group while newer changes join it', () => {
    const first = [entry(0, OWNER), entry(1, OWNER)]
    expect(groupChanges([...first, entry(2, OWNER)])[0]!.key).toBe(groupChanges(first)[0]!.key)
  })
})

describe('countFiles', () => {
  it('counts a renamed file once, and another one under its old name as another', () => {
    const entries = [
      entry(0, CLAUDE, { path: 'A.md' }),
      entry(1, CLAUDE, { action: 'rename', from: 'A.md', path: 'B.md' }),
      entry(2, CLAUDE, { path: 'B.md' }),
    ]
    expect(countFiles(entries)).toBe(1)
    expect(countFiles([...entries, entry(3, CLAUDE, { action: 'create', path: 'A.md' })])).toBe(2)
  })
})

describe('newestFirst', () => {
  it('sorts by id, and takes an entry that came twice for one', () => {
    const [a, b] = [entry(0, CLAUDE), entry(1, CLAUDE)]
    expect(newestFirst([a, b, a]).map(({ id }) => id)).toEqual([b.id, a.id])
  })
})
