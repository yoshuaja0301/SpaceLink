/** What becomes a light, and what does not. */
import { describe, expect, it } from 'vitest'

import type { Actor, HistoryNews, Proposal } from '../../types'
import type { Task } from '../tasks'
import { YOU, happeningsOf, whoOf, whoTook } from './lights'
import type { BrainNews, BrainWorld, Happening } from './lights'

const AT = 1_800_000_000_000
const me: Actor = { kind: 'person', id: 'owner', name: 'Owner', via: 'token' }
const ana: Actor = { kind: 'person', id: 'a-1', name: 'Ana', via: 'account' }
const app: Actor = { kind: 'ai', id: 'claude-code', name: 'Claude Code', via: 'app' }
const outside: Actor = { kind: 'outside', id: 'outside', name: 'Outside SpaceLink' }

const world = (shown: Happening[] = [], notes: string[] = ['A.md', 'B.md', 'C.md', 'Task.md']): BrainWorld => ({
  knows: (path) => notes.includes(path),
  isYou: (actor) => actor.id === 'owner',
  isYourName: (name) => name === 'Budi',
  shown,
})
const entry = (action: HistoryNews['action'], path: string, more: Partial<HistoryNews> = {}): BrainNews => ({ kind: 'entry', at: AT, entry: { id: 'e', action, path, actor: app, ...more } })
const proposal = (more: Partial<Proposal> = {}, at = AT): BrainNews => ({ kind: 'proposal', at, proposal: { id: 'p', path: 'A.md', state: 'waiting', ...more } })
const task = (more: Partial<Task> = {}): Task => ({
  path: 'Task.md', title: 'Task', status: 'todo', owner: null, project: null, priority: 'normal', due: null, needs: [], partOf: null, created: null,
  by: null, claimedBy: null, claimedUntil: null, steps: { done: 0, all: 0 }, question: null, done: null, ...more,
})
const change = (before: Task | null, after: Task | null): BrainNews => ({ kind: 'task', at: AT, path: 'Task.md', before, after })

const claude = { key: 'ai:claude-code', kind: 'ai', name: 'Claude Code' }

describe('an entry of the history', () => {
  it('is what was done, by whoever did it', () => {
    expect(happeningsOf(entry('create', 'A.md'), world())).toEqual([{ word: 'made', at: AT, who: claude, note: 'A.md' }])
    expect(happeningsOf(entry('edit', 'A.md'), world())).toEqual([{ word: 'changed', at: AT, who: claude, note: 'A.md' }])
    expect(happeningsOf(entry('remove', 'A.md'), world())).toEqual([{ word: 'removed', at: AT, who: claude, note: 'A.md' }])
    expect(happeningsOf(entry('rename', 'B.md', { from: 'A.md' }), world())).toEqual([{ word: 'renamed', at: AT, who: claude, note: 'A.md', to: 'B.md' }])
  })

  it('is of the reader when the reader did it, and of a program outside', () => {
    expect(happeningsOf(entry('edit', 'A.md', { actor: me }), world())[0]?.who).toEqual({ key: YOU, kind: 'person', name: 'You' })
    expect(happeningsOf(entry('edit', 'A.md', { actor: outside }), world())[0]?.who).toEqual({ key: 'outside', kind: 'outside', name: 'Outside SpaceLink' })
  })

  it('that was only found later says so', () => {
    const [found] = happeningsOf({ kind: 'entry', at: AT, entry: { id: 'e', action: 'edit', path: 'A.md', actor: outside, late: true } }, world())
    expect(found?.late).toBe(true)
  })
})

describe('a note the reader has not', () => {
  const secret = 'Private/x.md'

  it('never gives anything, whatever is told of it', () => {
    const news: BrainNews[] = [
      entry('create', secret), entry('edit', secret), entry('remove', secret), entry('rename', secret, { from: 'A.md' }),
      proposal({ path: secret }), proposal({ path: 'A.md', from: secret }),
      { ...change(null, task({ status: 'doing', claimedBy: 'Claude Code', claimedUntil: AT + 1e6 })), path: secret } as BrainNews,
      { kind: 'links', at: AT, path: secret, before: [], after: ['A.md'], who: null },
      { kind: 'links', at: AT, path: 'A.md', before: [], after: [secret], who: null },
      { kind: 'touched', at: AT, path: secret, what: 'changed', who: null },
      { kind: 'touched', at: AT, path: secret, from: 'A.md', what: 'renamed', who: null },
    ]
    for (const one of news) expect(happeningsOf(one, world())).toEqual([])
  })

  it('is not named when it came from there', () => {
    const all = happeningsOf(entry('rename', 'B.md', { from: secret }), world())
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ word: 'renamed', note: 'B.md', to: 'B.md' })
    expect(JSON.stringify(all)).not.toContain('Private')
  })
})

describe('a suggestion', () => {
  it('is lit while it waits, first without a name and again when the name is known', () => {
    const [first] = happeningsOf(proposal(), world())
    expect(first).toEqual({ word: 'suggested', at: AT, who: null, note: 'A.md' })
    expect(happeningsOf(proposal({ actor: app }, AT + 300), world([first!]))).toEqual([{ word: 'suggested', at: AT + 300, who: claude, note: 'A.md' }])
    expect(happeningsOf(proposal({}, AT + 300), world([first!]))).toEqual([])
  })

  it('to rename is at the note as it is called now', () => {
    expect(happeningsOf(proposal({ path: 'New.md', from: 'A.md', actor: app }), world())[0]).toMatchObject({ word: 'suggested', note: 'A.md' })
  })

  it('that is settled is nothing: what comes of it is in the history', () => {
    expect(happeningsOf(proposal({ state: 'settled', actor: app }), world())).toEqual([])
  })
})

describe('a task', () => {
  const taken = task({ status: 'doing', claimedBy: 'Claude Code', claimedUntil: AT + 1e6 })

  it('is taken when there is a claim that was not there', () => {
    expect(happeningsOf(change(task(), taken), world())).toEqual([{ word: 'took', at: AT, who: claude, note: 'Task.md' }])
    expect(happeningsOf(change(null, taken), world())).toHaveLength(1)
    expect(happeningsOf(change({ ...taken, claimedBy: 'Gemini' }, taken), world())).toHaveLength(1)
    // The one before was over.
    expect(happeningsOf(change({ ...taken, claimedUntil: AT - 1 }, taken), world())).toHaveLength(1)
  })

  it('is not taken again when the claim is only longer, or over already', () => {
    expect(happeningsOf(change(taken, { ...taken, claimedUntil: AT + 2e6 }), world())).toEqual([])
    expect(happeningsOf(change(task(), { ...taken, claimedUntil: AT - 1 }), world())).toEqual([])
    expect(happeningsOf(change(taken, task()), world())).toEqual([])
    expect(happeningsOf(change(taken, null), world())).toEqual([])
    expect(happeningsOf(change(task(), task({ priority: 'high' })), world())).toEqual([])
  })

  it('is finished when it was there and was not done', () => {
    const done = task({ status: 'done', claimedBy: 'Claude Code' })
    expect(happeningsOf(change(taken, done), world())).toEqual([{ word: 'finished', at: AT, who: claude, note: 'Task.md' }])
    expect(happeningsOf(change(task(), task({ status: 'done' })), world())[0]).toMatchObject({ word: 'finished', who: null })
    expect(happeningsOf(change(done, done), world())).toEqual([])
    // Seen for the first time: it was done long ago.
    expect(happeningsOf(change(null, done), world())).toEqual([])
    expect(happeningsOf(change(taken, task({ status: 'cancelled' })), world())).toEqual([])
  })

  it('knows an app from a person, and the reader by name', () => {
    expect(whoTook({ claimedBy: 'ChatGPT', claimedUntil: null })?.key).toBe('ai:codex')
    expect(whoTook({ claimedBy: 'Some Helper', claimedUntil: AT })).toEqual({ key: 'ai:some-helper', kind: 'ai', name: 'Some Helper' })
    expect(whoTook({ claimedBy: 'Ana', claimedUntil: null })?.kind).toBe('person')
    expect(whoTook({ claimedBy: 'Budi', claimedUntil: null }, world().isYourName)?.key).toBe(YOU)
    expect(whoTook({ claimedBy: ' ', claimedUntil: null })).toBeNull()
    expect(whoTook({ claimedBy: null, claimedUntil: null })).toBeNull()
    // The same as in the history, so it has the same colour.
    expect(whoTook({ claimedBy: 'Claude Code', claimedUntil: AT })?.key).toBe(whoOf(app, () => false).key)
  })
})

describe('a task somebody wrote another name into', () => {
  const bot = { key: 'ai:key:bot', kind: 'ai', name: 'Bot' } as const
  const you = { key: YOU, kind: 'person', name: 'You' } as const
  const taken = (claimedBy: string, claimedUntil: number | null = AT + 1e6): Task => task({ status: 'doing', claimedBy, claimedUntil })
  const by = (before: Task | null, after: Task, who: Happening['who']): Happening | undefined => happeningsOf({ ...change(before, after), who } as BrainNews, world())[0]

  it('was taken by whoever wrote it, and never by the reader', () => {
    for (const name of ['Budi', 'You', 'Ana', 'Claude Code']) expect(by(task(), taken(name), bot)?.who).toEqual(bot)
    expect(by(taken('Budi'), task({ status: 'done', claimedBy: 'Budi' }), bot)?.who).toEqual(bot)
    expect(by(task(), taken('Budi', null), you)?.who).toEqual(you)
  })

  it('is by the name in it only where nobody knows who wrote it', () => {
    expect(by(task(), taken('Claude Code'), null)?.who).toEqual(claude)
    expect(happeningsOf(change(task(), taken('Claude Code')), world())[0]?.who).toEqual(claude)
  })

  it('is not of the reader when only an app could have taken it', () => {
    // Only what an app takes ends by itself.
    expect(whoTook(taken('Budi'), world().isYourName)).toEqual({ key: 'ai:budi', kind: 'ai', name: 'Budi' })
    expect(whoTook(taken('You'), world().isYourName)).toEqual({ key: 'ai:you', kind: 'ai', name: 'You (an AI)' })
    expect(whoTook(taken('Budi', null), world().isYourName)?.key).toBe(YOU)
  })
})

describe('the links of a note', () => {
  const links = (before: string[], after: string[]): BrainNews => ({ kind: 'links', at: AT, path: 'A.md', before, after, who: null })

  it('are lit when they are new, each once', () => {
    expect(happeningsOf(links(['B.md'], ['B.md', 'C.md', 'C.md']), world())).toEqual([{ word: 'link', at: AT, who: null, note: 'A.md', to: 'C.md' }])
    expect(happeningsOf(links(['B.md'], []), world())).toEqual([])
    expect(happeningsOf(links([], ['A.md', 'Nowhere.md']), world())).toEqual([])
  })
})

describe('a change without a history', () => {
  it('is what was seen, by nobody or by the reader', () => {
    expect(happeningsOf({ kind: 'touched', at: AT, path: 'A.md', what: 'changed', who: null }, world())).toEqual([{ word: 'changed', at: AT, who: null, note: 'A.md' }])
    expect(happeningsOf({ kind: 'touched', at: AT, path: 'B.md', from: 'A.md', what: 'renamed', who: null }, world())[0]).toMatchObject({ note: 'A.md', to: 'B.md' })
  })

  it('has no word for reading: nobody can see that in a file', () => {
    for (const what of ['made', 'changed', 'renamed', 'removed'] as const)
      for (const one of happeningsOf({ kind: 'touched', at: AT, path: 'A.md', what, who: null }, world())) expect(['read', 'found']).not.toContain(one.word)
  })
})

describe('the same, again', () => {
  const changed = (at: number, actor = app, path = 'A.md'): BrainNews => ({ kind: 'entry', at, entry: { id: 'e', action: 'edit', path, actor } })
  const first = happeningsOf(changed(AT), world())

  it('is one light within four seconds', () => {
    expect(happeningsOf(changed(AT + 3999), world(first))).toEqual([])
    expect(happeningsOf(changed(AT + 4000), world(first))).toHaveLength(1)
  })

  it('is another one by somebody else, at another note, or of another kind', () => {
    expect(happeningsOf(changed(AT + 10, ana), world(first))).toHaveLength(1)
    expect(happeningsOf(changed(AT + 10, app, 'B.md'), world(first))).toHaveLength(1)
    expect(happeningsOf(entry('remove', 'A.md'), world(first))).toHaveLength(1)
  })

  it('has nothing to do with what is played again', () => {
    expect(happeningsOf({ ...changed(AT), earlier: true }, world(first))).toHaveLength(1)
    expect(happeningsOf(changed(AT), world([{ ...first[0]!, earlier: true }]))).toHaveLength(1)
  })
})

describe('many at once', () => {
  const notes = Array.from({ length: 100 }, (_, i) => `N${i}.md`)
  const all = (from: number, apart: number, earlier = false): Happening[] => {
    const shown: Happening[] = []
    notes.forEach((path, i) => {
      const news: BrainNews = { kind: 'entry', at: from + i * apart, entry: { id: `${i}`, action: 'edit', path, actor: app }, ...(earlier ? { earlier } : {}) }
      shown.push(...happeningsOf(news, world(shown, notes)))
    })
    return shown
  }

  it('glow without sparks from the forty-first in a second on', () => {
    const shown = all(AT, 5)
    expect(shown).toHaveLength(100)
    expect(shown.filter(({ many }) => !many)).toHaveLength(40)
    expect(shown.findIndex(({ many }) => many)).toBe(40)
    expect(all(AT, 30).some(({ many }) => many)).toBe(false)
  })

  it('are counted within one piece of news as well', () => {
    const [first] = happeningsOf({ kind: 'links', at: AT, path: 'N0.md', before: [], after: notes, who: null }, world([], notes))
    expect(first?.many).toBeUndefined()
    expect(happeningsOf({ kind: 'links', at: AT, path: 'N0.md', before: [], after: notes, who: null }, world([], notes)).filter(({ many }) => many)).toHaveLength(59)
  })

  it('are never many when they are played again, one after the other', () => {
    expect(all(AT, 1, true).some(({ many }) => many)).toBe(false)
    expect(all(AT, 1, true).every(({ earlier }) => earlier)).toBe(true)
  })
})

describe('who it was', () => {
  it('is never written like the reader when it is somebody else', () => {
    const no = (): boolean => false
    // With a letter nobody sees, in another script, wide, or with room around it.
    for (const name of ['You', 'User', 'Me', 'Yo\u03c5', 'you', 'YOU ', '\u200bYou', 'Y\u043eu', '\u03a5\u03bfu', '\uff39\uff4f\uff55', 'Yo\u00adu', 'Y\u202eou', 'Yo\u0301u']) {
      expect(whoOf({ ...app, name }, no).name).toMatch(/ \(an AI\)$/)
      expect(whoOf({ ...ana, name }, no).name).toMatch(/ \(another person\)$/)
    }
    expect(whoOf(me, (actor) => actor === me).name).toBe('You')
    for (const name of ['Young', 'Youssef', 'Yo', 'Ana You']) expect(whoOf({ ...ana, name }, no).name).toBe(name)
  })

  it('has no letters in its name that turn around what comes after it', () => {
    expect(whoOf({ ...app, name: 'a\u202eb\u2066c\u2069' }, () => false).name).toBe('abc')
    expect(whoTook({ claimedBy: 'a\u202eb', claimedUntil: AT })?.name).toBe('ab')
  })

  it('is the same person or app by its id and not by its name', () => {
    const no = (): boolean => false
    expect(whoOf(ana, no)).toEqual({ key: 'person:account:a-1', kind: 'person', name: 'Ana' })
    expect(whoOf({ ...ana, name: 'Ana B.' }, no).key).toBe(whoOf(ana, no).key)
    expect(whoOf({ ...app, via: 'key' }, no).key).not.toBe(whoOf(app, no).key)
    // Somebody at another server is somebody else.
    expect(whoOf({ ...ana, at: 'n-0123456789ab' }, no).key).not.toBe(whoOf(ana, no).key)
  })
})
