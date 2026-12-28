/// <reference types="node" />
/** Deciding on what an AI suggested, on what a real server makes of it. */
import { Blob as NodeBlob } from 'node:buffer'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { diffLines, endedLike } from '../core/history/diff'
import { NEW_REVIEW } from '../core/guardian/reviewNote'
import { mergedText } from '../core/history/merge'
import { useAppStore } from '../state/store'
import type { Proposal, VaultHistory } from '../types'
import {
  accept,
  acceptAll,
  keepOwnText,
  ownTextOf,
  reject,
  rejectAll,
  settledSentence,
  sidesOf,
  suggested,
  textToEdit,
  wantsTo,
} from './suggestions'
import type { Verdict } from './suggestions'
import { startTestServer } from './testing/syncServer'
import type { TestServer } from './testing/syncServer'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const PLAN = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n'
const BOARD = '{\n  "nodes": [\n    { "id": "a", "type": "text", "text": "A", "x": 0, "y": 0, "width": 10, "height": 10 }\n  ],\n  "edges": []\n}\n'
const BASE = 'views:\n  - type: table\n    name: All\n'
let server: TestServer
let history: VaultHistory

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('Blob', NodeBlob)
  useAppStore.setState(PRISTINE, true)
  server = await startTestServer(
    {
      'Plan.md': PLAN,
      'List.md': '# List\r\n\r\n- bread\r\n- milk\r\n\r\nFrom the market.',
      'Work/Budget.md': 'Rent 900\n',
      'Links.md': 'See [[Budget]].\n',
      'Board.canvas': BOARD,
      'Notes.base': BASE,
      'photo.png': new Uint8Array([137, 80, 78, 71, 0, 255, 1]),
    },
    { asks: true },
  )
  history = await server.open()
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await server.close()
})

const waiting = async (): Promise<Proposal[]> => (await history.proposals!({ state: 'waiting' })).proposals
/** The only suggestion there is, or the one about `path`. */
const theOne = async (path?: string): Promise<Proposal> => {
  const found = (await waiting()).filter((proposal) => path === undefined || proposal.path === path)
  expect(found).toHaveLength(1)
  return found[0]!
}
const onDisk = async (path: string): Promise<string | undefined> => (await server.disk())[path]
const newest = async (path: string) => (await history.list({ path })).entries[0]!
const type = (path: string, text: string): void => store().setNoteContent(path, text)

describe('accepting', () => {
  it('writes to the byte what was suggested, as a change of the AI that the person approved', async () => {
    await server.ai.write('Plan.md', '\uFEFFone\r\n2')
    expect(await onDisk('Plan.md')).toBe(PLAN)
    const proposal = await theOne()
    expect(proposal).toMatchObject({ action: 'edit', path: 'Plan.md', actor: { kind: 'ai', name: 'Claude Code' }, state: 'waiting' })
    expect(await accept(history, proposal)).toEqual({ is: 'accepted', path: 'Plan.md', kept: false })
    expect(await onDisk('Plan.md')).toBe('\uFEFFone\r\n2')
    expect(await waiting()).toEqual([])
    const entry = await newest('Plan.md')
    expect(entry).toMatchObject({ action: 'edit', actor: { kind: 'ai', name: 'Claude Code' }, approvedBy: { kind: 'person' }, proposal: proposal.id })
    expect(entry.edited).toBeUndefined()
  })

  it('takes the same yes again after a lost answer, also for a text of the person', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    const proposal = await theOne()
    const own = { from: PLAN, text: PLAN.replace('two', 'zwei') }
    expect(await accept(history, proposal, { own })).toMatchObject({ is: 'accepted' })
    // The server did it, and the app never heard.
    expect(await accept(history, proposal, { own })).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Plan.md')).toBe(own.text)
  })

  it('takes only the parts that were chosen', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2').replace('six', '6'))
    const proposal = await theOne()
    expect(await accept(history, proposal, { parts: new Set([1]) })).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Plan.md')).toBe(PLAN.replace('six', '6'))
    expect(await newest('Plan.md')).toMatchObject({ edited: true })
  })

  it('goes onto the note as it is now, with what is typed in it and not saved yet', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    type('Plan.md', `${PLAN}typed\n`)
    expect(await accept(history, await theOne())).toEqual({ is: 'accepted', path: 'Plan.md', kept: true })
    expect(await onDisk('Plan.md')).toBe(`${PLAN.replace('two', '2')}typed\n`)
    expect(store().notes.get('Plan.md')!.content).toBe(`${PLAN.replace('two', '2')}typed\n`)
    expect(store().dirty.size).toBe(0)
  })

  it('keeps what is typed while the change is on its way', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    const proposal = await theOne()
    const { adapter } = store()
    const change = adapter!.change!
    adapter!.change = async (...args) => {
      type('Plan.md', `${PLAN}while\n`)
      return change(...args)
    }
    expect(await accept(history, proposal)).toMatchObject({ is: 'accepted' })
    adapter!.change = change
    expect(store().notes.get('Plan.md')!.content).toBe(`${PLAN.replace('two', '2')}while\n`)
    await store().saveNote('Plan.md')
    expect(await onDisk('Plan.md')).toBe(`${PLAN.replace('two', '2')}while\n`)
  })

  it('does nothing while what is typed cannot be saved', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    const proposal = await theOne()
    type('Plan.md', `${PLAN}typed\n`)
    const { adapter } = store()
    const write = adapter!.write
    adapter!.write = () => Promise.reject(new Error('no'))
    expect(await accept(history, proposal)).toEqual({
      is: 'stuck',
      message: '"Plan" has unsaved changes that could not be saved yet. Nothing was accepted.',
    })
    adapter!.write = write
    expect(await onDisk('Plan.md')).toBe(PLAN)
    expect(await waiting()).toHaveLength(1)
    expect(store().notes.get('Plan.md')!.content).toBe(`${PLAN}typed\n`)
  })

  it('asks where the same lines were changed since, and writes nothing before', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    type('Plan.md', PLAN.replace('two', 'zwei'))
    const proposal = await theOne()
    const asked = (await accept(history, proposal)) as Extract<Verdict, { is: 'places' }>
    expect(asked.is).toBe('places')
    expect(await onDisk('Plan.md')).toBe(PLAN.replace('two', 'zwei'))
    // Keeping all that is there is no yes.
    expect(mergedText(asked.merge, new Set())).toBe(asked.now)
    expect(await accept(history, proposal, {}, { to: 'places', merge: asked.merge, theirs: new Set() })).toMatchObject({ is: 'stuck' })
    expect(await waiting()).toHaveLength(1)
    expect(await accept(history, proposal, {}, { to: 'places', merge: asked.merge, theirs: new Set([0]) })).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Plan.md')).toBe(PLAN.replace('two', '2'))
  })

  it('is settled without a change when the person has made the same by hand', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    type('Plan.md', PLAN.replace('two', '2'))
    const proposal = await theOne()
    expect(await accept(history, proposal)).toMatchObject({ is: 'accepted' })
    expect(await waiting()).toEqual([])
    expect(await newest('Plan.md')).toMatchObject({ actor: { kind: 'person' } })
  })

  it('says so when somebody else was sooner', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    const proposal = await theOne()
    await history.settle!(proposal.id, 'rejected')
    expect(await accept(history, proposal)).toEqual({ is: 'settled', message: 'That suggestion was already rejected.' })
    expect(await onDisk('Plan.md')).toBe(PLAN)
    expect(await reject(history, proposal, '')).toEqual({ settled: 'That suggestion was already rejected.' })
  })

  it('makes a new note, and asks when its name is taken by now', async () => {
    await server.ai.write('Work/New.md', 'made\n')
    expect(await accept(history, await theOne())).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Work/New.md')).toBe('made\n')
    expect(store().notes.has('Work/New.md')).toBe(true)

    await server.ai.write('Other.md', 'theirs\n')
    const proposal = await theOne('Other.md')
    await store().createTextFile('Other.md', 'mine\n')
    const asked = (await accept(history, proposal)) as Extract<Verdict, { is: 'places' }>
    expect(asked.is).toBe('places')
    expect(await onDisk('Other.md')).toBe('mine\n')
    expect(await accept(history, proposal, {}, { to: 'places', merge: asked.merge, theirs: new Set([0]) })).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Other.md')).toBe('theirs\n')
  })

  it('keeps what two AI apps filed in the review, also when each would have made that note', async () => {
    const filed = (nth: number, path: string): string => `- [ ] 2026-12-24 (App ${nth}): contradiction: Reason ${nth}. [[${path}]] [[Plan]] ^p-000000000000000${nth}`
    const review = (...lines: string[]): string => `${NEW_REVIEW}\n## Found by AIs\n\n${lines.join('\n')}\n`
    await server.ai.write('Work/Review.md', review(filed(1, 'List')))
    await server.ai.write('Work/Review.md', review(filed(2, 'Links')))
    const both = await waiting()
    expect(both).toHaveLength(2)
    const settled = await acceptAll(history, both, { stopped: () => false, onStep: () => {}, onSettled: () => {} })
    expect(settled).toEqual({ done: 2, left: [], rest: 0 })
    expect(await onDisk('Work/Review.md')).toBe(review(filed(1, 'List'), filed(2, 'Links')))
  })

  it('makes a note again that was deleted since, once the person has said so', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    const proposal = await theOne()
    await store().deleteNote('Plan.md')
    expect(await accept(history, proposal)).toEqual({ is: 'gone' })
    expect(await onDisk('Plan.md')).toBeUndefined()
    expect(await accept(history, proposal, {}, { to: 'gone' })).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Plan.md')).toBe(PLAN.replace('two', '2'))
  })

  it('knows a note that was renamed since', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    await store().renameNote('Plan.md', 'Work/Plans.md')
    expect(await accept(history, await theOne())).toEqual({ is: 'renamed', path: 'Work/Plans.md' })
    expect(await onDisk('Work/Plans.md')).toBe(PLAN)
  })

  it('renames, and links follow; not onto a name that is taken', async () => {
    const ways = (name: string): string => `---\nup: "[[Work/${name}|money]]"\n---\n[a](../Work/${name}.md#Part) [[../Work/${name}]]\n`
    await store().createTextFile('Home/Ways.md', ways('Budget'))
    await server.ai.rename('Work/Budget.md', 'Work/Money.md')
    const proposal = await theOne()
    await store().createTextFile('Work/Money.md', 'other\n')
    expect(await accept(history, proposal)).toEqual({ is: 'taken' })
    await store().deleteNote('Work/Money.md')
    expect(await accept(history, proposal)).toEqual({ is: 'accepted', path: 'Work/Money.md', kept: false })
    expect(await onDisk('Work/Money.md')).toBe('Rent 900\n')
    expect(await onDisk('Links.md')).toBe('See [[Money]].\n')
    expect(await onDisk('Home/Ways.md')).toBe(ways('Money'))
    expect(await waiting()).toEqual([])
    expect(await newest('Work/Money.md')).toMatchObject({ action: 'rename', actor: { kind: 'ai' }, approvedBy: { kind: 'person' } })
  })

  it('does not rename a note that says something else than the person saw', async () => {
    await server.ai.write('Memory/Note.md', 'harmless\n')
    await server.ai.rename('Memory/Note.md', 'Work/Note.md')
    const proposal = await theOne()
    await server.ai.write('Memory/Note.md', 'something else\n')
    const now = await history.present('Memory/Note.md')
    const asked = (await accept(history, proposal)) as Extract<Verdict, { is: 'later' }>
    expect(asked).toMatchObject({ is: 'later', hash: now!.hash })
    expect(await asked.now!.data.text()).toBe('something else\n')
    // Left where it is, with a sentence, by who accepts all of them.
    const quietly = { stopped: () => false, onStep() {}, onSettled() {} }
    expect(settledSentence('Accepted', await acceptAll(history, [proposal], quietly))).toBe('Accepted 0 suggestions. 1 needs you: "Note".')
    // Changed again while the person reads: they are shown that too.
    await server.ai.write('Memory/Note.md', 'and again\n')
    const again = (await accept(history, proposal, {}, { to: 'later', hash: asked.hash })) as Extract<Verdict, { is: 'later' }>
    expect(await again.now!.data.text()).toBe('and again\n')
    expect(await onDisk('Work/Note.md')).toBeUndefined()
    expect(store().toasts).toEqual([])
    expect(await accept(history, proposal, {}, { to: 'later', hash: again.hash })).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Work/Note.md')).toBe('and again\n')
    expect(await onDisk('Memory/Note.md')).toBeUndefined()
    expect(await waiting()).toEqual([])
  })

  it.each([
    ['a note', 'Memory/Note.md', 'Work/Note.md'],
    ['a file', 'Memory/Board.canvas', 'Work/Board.canvas'],
  ])('is not outrun by an AI that changes %s just as it is accepted', async (_, from, to) => {
    await server.ai.write(from, '{}')
    await server.ai.rename(from, to)
    const proposal = await theOne()
    await store().applyVaultChange({ type: 'upsert', path: from })
    const { fetch } = globalThis
    let swapped = 0
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/rename') && swapped++ === 0) await server.ai.write(from, '{"nodes":[]}')
      return fetch(url, init)
    })
    const asked = (await accept(history, proposal)) as Extract<Verdict, { is: 'later' }>
    expect(asked.is).toBe('later')
    expect(await server.disk()).toMatchObject({ [from]: '{"nodes":[]}' })
    expect(await onDisk(to)).toBeUndefined()
    // It is shown under its old name still, with the text that is there.
    expect([...store().notes.keys(), ...store().attachments.map(({ path }) => path)]).toContain(from)
    expect(store().toasts).toEqual([])
    expect(await accept(history, proposal, {}, { to: 'later', hash: asked.hash })).toMatchObject({ is: 'accepted' })
    expect(await onDisk(to)).toBe('{"nodes":[]}')
  })

  it('renames with what the person had typed and not saved, once they were shown it', async () => {
    await server.ai.rename('Work/Budget.md', 'Work/Money.md')
    const proposal = await theOne()
    type('Work/Budget.md', 'Rent 950\n')
    const asked = (await accept(history, proposal)) as Extract<Verdict, { is: 'later' }>
    expect(await asked.now!.data.text()).toBe('Rent 950\n')
    expect(await onDisk('Work/Budget.md')).toBe('Rent 950\n')
    expect(await accept(history, proposal, {}, { to: 'later', hash: asked.hash })).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Work/Money.md')).toBe('Rent 950\n')
  })

  it('does not make another kind of file of a note', async () => {
    await server.ai.rename('Plan.md', 'Plan.txt')
    expect(await accept(history, await theOne())).toEqual({
      is: 'stuck',
      message: '"Plan.md" cannot become "Plan.txt" here: one of them is a note, and the other is not. Reject it instead.',
    })
    expect(await onDisk('Plan.md')).toBe(PLAN)
    expect(await waiting()).toHaveLength(1)
  })

  it('deletes, and asks first when the note was changed since', async () => {
    await server.ai.remove('Work/Budget.md')
    const proposal = await theOne()
    type('Work/Budget.md', 'Rent 950\n')
    const asked = (await accept(history, proposal)) as Extract<Verdict, { is: 'later' }>
    expect(asked.is).toBe('later')
    expect(await onDisk('Work/Budget.md')).toBe('Rent 950\n')
    expect(await accept(history, proposal, {}, { to: 'later', hash: asked.hash })).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Work/Budget.md')).toBeUndefined()
    expect(store().notes.has('Work/Budget.md')).toBe(false)
  })

  it('has nothing left to do for the deletion of a note that is gone', async () => {
    await server.ai.remove('Work/Budget.md')
    const proposal = await theOne()
    await store().deleteNote('Work/Budget.md')
    expect(await accept(history, proposal)).toMatchObject({ is: 'accepted' })
    expect(await waiting()).toEqual([])
  })

  it('puts a picture in whole, and asks when it is another by now', async () => {
    const theirs = new Uint8Array([137, 80, 78, 71, 0, 254, 2, 2])
    await server.ai.write('photo.png', theirs)
    const proposal = await theOne()
    await writeFile(join(server.folder, 'photo.png'), new Uint8Array([137, 80, 0, 255]))
    const asked = (await accept(history, proposal)) as Extract<Verdict, { is: 'later' }>
    expect(asked.is).toBe('later')
    expect(await accept(history, proposal, {}, { to: 'later', hash: asked.hash })).toMatchObject({ is: 'accepted' })
    const now = await history.present('photo.png')
    expect(new Uint8Array(await now!.data.arrayBuffer())).toEqual(theirs)
  })

  it('leaves no canvas or base that cannot be opened', async () => {
    // Two parts of which neither can do without the other.
    const two = BOARD.replace('"nodes": [', '"nodes": [[').replace('  ],\n', '  ]],\n')
    await server.ai.write('Board.canvas', two)
    const board = await theOne('Board.canvas')
    expect(sidesOf(BOARD, two).hunks).toHaveLength(2)
    expect(await accept(history, board, { parts: new Set([0]) })).toEqual({
      is: 'stuck',
      message: 'With only these parts "Board" could not be opened any more. Choose others, or accept all of it.',
    })
    expect(await accept(history, board, { own: { from: BOARD, text: '{ "nodes": [' } })).toEqual({
      is: 'stuck',
      message: 'With this text "Board" could not be opened any more. Nothing was accepted.',
    })
    expect(await onDisk('Board.canvas')).toBe(BOARD)
    expect(await accept(history, board)).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Board.canvas')).toBe(two)

    await server.ai.write('Notes.base', BASE.replace('All', 'Every'))
    const base = await theOne('Notes.base')
    expect(await accept(history, base, { own: { from: BASE, text: 'views: [' } })).toMatchObject({ is: 'stuck' })
    expect(await accept(history, base)).toMatchObject({ is: 'accepted' })
    expect(await onDisk('Notes.base')).toBe(BASE.replace('All', 'Every'))
  })

  it('says that the server cannot be reached, and leaves all as it was', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    const proposal = await theOne()
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    const away = { is: 'stuck', away: true, message: 'The server cannot be reached. Try again in a moment.' }
    expect(await accept(history, proposal)).toEqual(away)
    expect(await reject(history, proposal, 'why')).toEqual({ away: true, message: away.message })
    const many = await acceptAll(history, [proposal], { stopped: () => false, onStep() {}, onSettled() {} })
    expect(settledSentence('Accepted', many)).toBe(`Accepted 0 suggestions. ${away.message} 1 suggestion still waits.`)
    vi.unstubAllGlobals()
    vi.stubGlobal('Blob', NodeBlob)
    expect(await accept(history, proposal)).toMatchObject({ is: 'accepted' })
  })
})

describe('writing in it first', () => {
  it('offers the text that accepting would leave, and keeps the line endings and what was written since', async () => {
    const list = (await onDisk('List.md'))!
    await server.ai.write('List.md', list.replace('- milk\r\n', '- milk\r\n- caviar\r\n'))
    const proposal = await theOne()
    const offered = await textToEdit(history, proposal, {})
    if (offered.is !== 'text') throw new Error(offered.is)
    expect(offered.text).toBe(list.replace('- milk\r\n', '- milk\r\n- caviar\r\n'))
    // As a field gives it back.
    const typed = offered.text.replace(/\r\n/g, '\n').replace('- caviar', '- olives')
    await writeFile(join(server.folder, 'List.md'), list.replace('# List', '# Shopping'))
    expect(await accept(history, proposal, { own: { from: offered.from, text: endedLike(offered.text, typed) } })).toMatchObject({
      is: 'accepted',
      kept: true,
    })
    expect(await onDisk('List.md')).toBe(list.replace('# List', '# Shopping').replace('- milk\r\n', '- milk\r\n- olives\r\n'))
    expect(await newest('List.md')).toMatchObject({ edited: true, actor: { kind: 'ai' } })
  })

  it('keeps what is typed by suggestion, until it is thrown away', () => {
    keepOwnText('a', { path: 'Plan.md', from: null, made: 'x', text: 'y' })
    keepOwnText('b', { path: 'List.md', from: null, made: 'x', text: 'z' })
    keepOwnText('a', null)
    expect(ownTextOf('a')).toBeUndefined()
    expect(ownTextOf('b')?.text).toBe('z')
  })
})

describe('many at once', () => {
  const quietly = { stopped: () => false, onStep() {}, onSettled() {} }

  it('accepts them the oldest first, and names what needs the person', async () => {
    await server.ai.write('Plan.md', PLAN.replace('two', '2'))
    await server.ai.write('Plan.md', PLAN.replace('six', '6'))
    await server.ai.write('Work/Budget.md', 'Rent 1000\n')
    await server.ai.write('List.md', 'gone\n')
    const all = await waiting()
    type('Work/Budget.md', 'Rent 950\n')
    keepOwnText(all.find((one) => one.path === 'List.md')!.id, { path: 'List.md', from: null, made: 'x', text: 'half a text' })
    const settled = await acceptAll(history, all, quietly)
    expect(settledSentence('Accepted', settled)).toBe('Accepted 2 suggestions. 2 need you: "Budget", "List".')
    expect(await onDisk('Plan.md')).toBe(PLAN.replace('two', '2').replace('six', '6'))
    expect(await onDisk('Work/Budget.md')).toBe('Rent 950\n')
    expect((await waiting()).map((one) => one.path).sort()).toEqual(['List.md', 'Work/Budget.md'])
  })

  it('stops when it is told to, and tells the AI why it was turned down', async () => {
    await server.ai.write('Plan.md', '1\n')
    await server.ai.write('List.md', '2\n')
    const all = await waiting()
    let steps = 0
    const settled = await rejectAll(history, all, ' Keep the old dates. ', { ...quietly, stopped: () => steps > 0, onStep: () => (steps += 1) })
    expect(settledSentence('Rejected', settled)).toBe('Rejected 1 suggestion. 1 suggestion still waits.')
    const { proposals } = await history.proposals!({ state: 'settled' })
    expect(proposals).toMatchObject([{ result: 'rejected', reason: 'Keep the old dates.', path: 'Plan.md' }])
  })
})

describe('the words and the parts', () => {
  it('says what is wanted', () => {
    const one = { id: 'a', time: 0, state: 'waiting', actor: { kind: 'ai', id: 'x', name: 'Claude Code' } } as const
    expect(suggested({ ...one, action: 'edit', path: 'Plan.md' })).toBe('Claude Code suggested a change to "Plan".')
    expect(suggested({ ...one, action: 'create', path: 'Plan.md' })).toBe('Claude Code suggested a new note, "Plan".')
    expect(suggested({ ...one, action: 'remove', path: 'Plan.md' })).toBe('Claude Code suggested deleting "Plan".')
    expect(suggested({ ...one, action: 'rename', path: 'B.md', from: 'Plan.md' })).toBe('Claude Code suggested renaming "Plan".')
    expect(suggested({ ...one, action: 'edit', path: 'Plan.md', actor: { ...one.actor, name: 'You' } })).toBe('You (an AI) suggested a change to "Plan".')
    expect(wantsTo({ action: 'rename', path: 'B.md', from: 'Plan.md' })).toBe('Rename from "Plan"')
    expect(wantsTo({ action: 'rename', path: 'Work/B.md', from: 'B.md' })).toBe('Move from the top folder')
  })

  it('does not take other line endings for a change of every line', () => {
    const { hunks, after } = sidesOf('a\r\nb\r\nc\r\n', 'a\nB\nc\n')
    expect(hunks).toHaveLength(1)
    expect(after).toBe('a\r\nB\r\nc\r\n')
    expect(endedLike('a\r\nb\nc', 'a\nb\nc\nd\n')).toBe('a\r\nb\nc\nd\n')
    expect(endedLike('', 'a\r\nb')).toBe('a\nb')
    expect(endedLike('a\r\nb', 'a\nx\nb')).toBe('a\r\nx\r\nb')
    expect(diffLines('a\nb', endedLike('a\nb', 'a\nb'))).toEqual([])
  })
})
