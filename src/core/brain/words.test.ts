/** What happened, in words. */
import { describe, expect, it } from 'vitest'

import { YOU } from './lights'
import type { Happening, Who, Word } from './lights'
import { nameOf, said, saidEarlier, saidOfMany, saidOfToday } from './words'

const you: Who = { key: YOU, kind: 'person', name: 'You' }
const ana: Who = { key: 'person:account:a', kind: 'person', name: 'Ana' }
const app: Who = { key: 'ai:claude-code', kind: 'ai', name: 'Claude Code' }
const outside: Who = { key: 'outside', kind: 'outside', name: 'Outside SpaceLink' }

const at = new Date(2026, 11, 24, 14, 2).getTime()
const one = (word: Word, more: Partial<Happening> = {}): Happening => ({ word, at, who: you, note: 'Work/Plan.md', ...more })

describe('one, as a sentence', () => {
  it('says who did what', () => {
    expect(said(one('changed'))).toBe('You changed "Plan".')
    expect(said(one('made', { who: app }))).toBe('Claude Code created "Plan".')
    expect(said(one('removed', { who: ana }))).toBe('Ana deleted "Plan".')
    expect(said(one('suggested', { who: app }))).toBe('Claude Code suggested a change to "Plan".')
    expect(said(one('link', { to: 'Ideas.md' }))).toBe('You linked "Plan" to "Ideas".')
    expect(said(one('took', { who: app }))).toBe('Claude Code took the task "Plan".')
    expect(said(one('finished', { who: app }))).toBe('Claude Code finished the task "Plan".')
    expect(said(one('read', { who: app }))).toBe('Claude Code read "Plan".')
    expect(said(one('found', { who: app }))).toBe('Claude Code found "Plan".')
  })

  it('tells a new name from another folder', () => {
    expect(said(one('renamed', { to: 'Work/Big plan.md' }))).toBe('You renamed "Plan" to "Big plan".')
    expect(said(one('renamed', { to: 'Old/2025/Plan.md' }))).toBe('You moved "Plan" to "Old/2025".')
    expect(said(one('renamed', { to: 'Plan.md' }))).toBe('You moved "Plan" to the top folder.')
    expect(said(one('renamed', { to: 'Old/Big plan.md' }))).toBe('You renamed "Plan" to "Big plan".')
    // The old name was not for this reader.
    expect(said(one('renamed', { to: 'Work/Plan.md' }))).toBe('You renamed "Plan".')
  })

  it('names nobody where nobody said who it was', () => {
    expect(said(one('changed', { who: null }))).toBe('"Plan" was changed.')
    expect(said(one('suggested', { who: null }))).toBe('A change to "Plan" was suggested.')
    expect(said(one('finished', { who: null }))).toBe('The task "Plan" was finished.')
    expect(said(one('link', { who: null, to: 'Ideas.md' }))).toBe('"Plan" was linked to "Ideas".')
    expect(said(one('renamed', { who: null, to: 'Work/B.md' }))).toBe('"Plan" was renamed to "B".')
  })

  it('says of a program outside that it was outside', () => {
    expect(said(one('changed', { who: outside }))).toBe('"Plan" was changed outside SpaceLink.')
    expect(said(one('made', { who: outside }))).toBe('"Plan" was created outside SpaceLink.')
  })

  it('has words for another server and for an answer', () => {
    expect(said(one('crossed', { server: 'Home', way: 'in' }))).toBe('"Plan" came from Home.')
    expect(said(one('crossed', { server: 'Home', way: 'out' }))).toBe('"Plan" went to Home.')
    expect(said(one('source'))).toBe('The answer uses "Plan".')
  })

  it('keeps names in every script, and cuts very long ones between two characters', () => {
    for (const name of ['계획', 'योजना', 'План', '計画 🧠', 'Kế hoạch']) expect(said(one('changed', { note: `Work/${name}.md` }))).toBe(`You changed "${name}".`)
    const long = said(one('changed', { note: `${'🧠'.repeat(300)}.md` }))
    expect([...long].length).toBeLessThan(80)
    expect(long).toContain('🧠…"')
    // No half of a character.
    expect(long).not.toMatch(/[\ud800-\udfff]/u)
    // A picture and other files are called with their ending.
    expect(said(one('changed', { note: 'Files/map.png' }))).toBe('You changed "map.png".')
  })
})

describe('a name that is hard to read in a sentence', () => {
  it('cannot turn around the words after it', () => {
    expect(said(one('changed', { note: 'Rtl/\u202egpj.exe.md' }))).toBe('You changed "gpj.exe".')
    expect(said(one('renamed', { to: 'A\u2067b/Plan.md' }))).toBe('You moved "Plan" to "Ab".')
    expect(said(one('changed', { who: { ...ana, name: 'A\u202ena' } }))).toBe('Ana changed "Plan".')
  })

  it('that is written from the right stands for itself', () => {
    expect(said(one('changed', { note: 'خطة!.md' }))).toBe('You changed \u2068"خطة!"\u2069.')
    expect(said(one('link', { note: 'خطة.md', to: 'תוכנית 2.md' }))).toBe('You linked \u2068"خطة"\u2069 to \u2068"תוכנית 2"\u2069.')
  })

  it('that has quotes in it stands between other ones', () => {
    expect(said(one('changed', { note: 'Say "hi".md' }))).toBe('You changed “Say "hi"”.')
    expect(said(one('changed'))).toBe('You changed "Plan".')
  })
})

describe('several at once', () => {
  const changes = (...whose: (Who | null)[]): Happening[] => whose.map((who, i) => one('changed', { who, note: `N${i}.md` }))

  it('is nothing for none, and the same sentence for one', () => {
    expect(saidOfMany([])).toBe('')
    expect(saidOfMany([one('changed')])).toBe('You changed "Plan".')
    expect(saidOfMany([one('changed'), one('changed', { at: at + 9000 })])).toBe('You changed "Plan".')
  })

  it('counts people and notes', () => {
    expect(saidOfMany(changes(ana, ana))).toBe('Ana changed 2 notes.')
    expect(saidOfMany(changes(ana, you))).toBe('Ana and you changed 2 notes.')
    expect(saidOfMany(changes(ana, you, app, ana, ana))).toBe('Ana and 2 others changed 5 notes.')
    expect(saidOfMany([one('changed', { who: ana }), one('changed', { who: app })])).toBe('Ana and Claude Code changed "Plan".')
    expect(saidOfMany(changes(...Array.from({ length: 1214 }, () => app)))).toBe('Claude Code changed 1,214 notes.')
  })

  it('has the right word when all did the same, and one word for all else', () => {
    expect(saidOfMany([one('made'), one('made', { note: 'B.md' })])).toBe('You created 2 notes.')
    expect(saidOfMany([one('removed'), one('removed', { note: 'B.md' })])).toBe('You deleted 2 notes.')
    expect(saidOfMany([one('made'), one('removed', { note: 'B.md' })])).toBe('You changed 2 notes.')
    // Made and then given its name is one note.
    expect(saidOfMany([one('made', { note: 'Work/B.md' }), one('renamed', { to: 'Work/B.md' })])).toBe('You changed "B".')
  })

  it('has the reader in small letters but at the beginning', () => {
    expect(saidOfMany(changes(you, ana))).toBe('You and Ana changed 2 notes.')
    expect(saidOfMany([one('changed', { who: ana }), one('changed')])).toBe('Ana and you changed "Plan".')
  })

  it('counts a note once, and links on their own', () => {
    const made = Array.from({ length: 5 }, (_, i) => one('made', { note: `${i}.md`, who: app }))
    const links = made.map(({ note }) => one('link', { note, to: 'Work/Plan.md', who: app }))
    expect(saidOfMany([...made, ...links])).toBe('Claude Code created 5 notes. Claude Code made 5 links.')
    // The links may come after the notes were said: nobody hears of 10 notes.
    expect(saidOfMany(links)).toBe('Claude Code made 5 links.')
    expect(saidOfMany([links[0]!, links[0]!])).toBe('Claude Code linked "0" to "Plan".')
    expect(saidOfMany(links.map((link) => ({ ...link, who: null })))).toBe('5 links were made.')
    expect(saidOfMany(links.map((link) => ({ ...link, who: outside })))).toBe('5 links were made outside SpaceLink.')
  })

  it('has a right sentence where nobody is named', () => {
    const two = (word: Word, who: Who | null): string => saidOfMany([one(word, { who }), one(word, { who, note: 'B.md' })])
    expect(two('took', null)).toBe('2 tasks were taken.')
    expect(two('finished', null)).toBe('2 tasks were finished.')
    expect(two('suggested', outside)).toBe('Changes to 2 notes were suggested outside SpaceLink.')
    expect(two('took', outside)).toBe('2 tasks were taken outside SpaceLink.')
    expect(two('crossed', null)).toBe('2 notes were moved between the servers.')
  })

  it('has a sentence for each kind of thing', () => {
    expect(saidOfMany([one('changed'), one('suggested', { who: app }), one('suggested', { who: app, note: 'B.md' }), one('took', { who: app, note: 'T.md' })])).toBe(
      'You changed "Plan". Claude Code suggested changes to 2 notes. Claude Code took the task "T".',
    )
  })

  it('does not say somebody did what nobody is known to have done', () => {
    expect(saidOfMany(changes(null, null))).toBe('2 notes were changed.')
    expect(saidOfMany(changes(ana, null))).toBe('2 notes were changed.')
    expect(saidOfMany(changes(outside, outside, outside))).toBe('3 notes were changed outside SpaceLink.')
    expect(saidOfMany(changes(outside, ana))).toBe('Ana and a program outside SpaceLink changed 2 notes.')
    expect(saidOfMany([one('suggested', { who: null }), one('suggested', { who: null, note: 'B.md' })])).toBe('Changes to 2 notes were suggested.')
  })
})

describe('what is played again', () => {
  const now = new Date(2026, 11, 24, 20, 0).getTime()

  it('always says when it was', () => {
    expect(saidEarlier(one('changed'), now)).toBe('Earlier today, 14:02. You changed "Plan".')
    expect(saidEarlier(one('changed', { at: new Date(2026, 11, 23, 9, 5).getTime() }), now)).toBe('On 23 December, 09:05. You changed "Plan".')
    expect(saidEarlier(one('changed', { at: new Date(2025, 11, 30, 0, 0).getTime() }), new Date(2026, 0, 2).getTime())).toBe('On 30 December 2025, 00:00. You changed "Plan".')
  })

  it('says it was only noticed then, when SpaceLink was not running', () => {
    expect(saidEarlier(one('changed', { who: outside, late: true }), now)).toBe('Noticed today, 14:02. "Plan" was changed outside SpaceLink.')
    expect(saidEarlier(one('changed', { who: outside, late: true, at: new Date(2026, 11, 23, 9, 5).getTime() }), now)).toBe('Noticed on 23 December, 09:05. "Plan" was changed outside SpaceLink.')
  })

  it('tells a screen reader once what is coming', () => {
    const all = (...whose: Who[]): Happening[] => whose.map((who, i) => one('changed', { who, note: `N${i}.md`, earlier: true }))
    expect(saidOfToday(all(app, ...Array.from({ length: 12 }, () => you), ana), now)).toBe('Earlier today: 14 changes by Claude Code, you and 1 other. Press l for the list.')
    expect(saidOfToday(all(you), now)).toBe('Earlier today: 1 change by you. Press l for the list.')
    expect(saidOfToday(all(you, app), now)).toBe('Earlier today: 2 changes by you and Claude Code. Press l for the list.')
    expect(saidOfToday(all(outside, app), now)).toBe('Earlier today: 2 changes by Claude Code and a program outside SpaceLink. Press l for the list.')
    expect(saidOfToday(all(you), new Date(2026, 11, 27).getTime())).toBe('On 24 December: 1 change by you. Press l for the list.')
    expect(saidOfToday([], now)).toBe('')
  })
})

describe('the name of the picture', () => {
  const brain = (paths: string[], links: number): Parameters<typeof nameOf>[0] => ({ paths, regions: [], links: new Uint32Array(links * 2) })

  it('counts notes, folders and links', () => {
    expect(nameOf(brain(['A/1.md', 'A/2.md', 'B/c/3.md'], 974))).toBe('Living brain: 3 notes in 2 folders, 974 links. Press l for a list.')
    expect(nameOf(brain(['A/1.md'], 1))).toBe('Living brain: 1 note in 1 folder, 1 link. Press l for a list.')
    expect(nameOf(brain(['1.md', '2.md'], 0))).toBe('Living brain: 2 notes, 0 links. Press l for a list.')
    expect(nameOf(brain(Array.from({ length: 1200 }, (_, i) => `F${i % 60}/${i}.md`), 16_183))).toBe('Living brain: 1,200 notes in 60 folders, 16,183 links. Press l for a list.')
    expect(nameOf(brain([], 0))).toBe('Living brain. There are no notes yet.')
  })
})
