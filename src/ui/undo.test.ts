/// <reference types="node" />
/** Taking changes back, on a real server: what is on its disk afterwards is what counts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Blob as NodeBlob } from 'node:buffer'

import { undoPlan } from '../core/history/undo'
import { useAppStore } from '../state/store'
import type { ChangeEntry, VaultHistory } from '../types'
import { carriedSentence, carryOut, listAll, putVersionBack, sayUndone, undoChange, undoFromAfar, undoLastByAi } from './undo'
import { startTestServer } from './testing/syncServer'
import type { TestServer } from './testing/syncServer'

const PRISTINE = useAppStore.getState()
const LINES = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`)
const PLAN = `${LINES.join('\n')}\n`
/** `PLAN` with some lines replaced. */
const plan = (changes: Record<number, string>): string => `${LINES.map((line, index) => changes[index + 1] ?? line).join('\n')}\n`

let server: TestServer
let history: VaultHistory

const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const newest = async (path?: string): Promise<ChangeEntry> => (await history.list(path ? { path } : {})).entries[0]!
/** The change feed tells the store of a note, which jsdom has none of. */
async function shows(path: string, text: string | undefined): Promise<void> {
  await store().applyVaultChange({ type: 'upsert', path })
  expect(store().notes.get(path)?.content).toBe(text)
}

beforeEach(async () => {
  localStorage.clear()
  // The one of jsdom has no bytes for `fetch` to send.
  vi.stubGlobal('Blob', NodeBlob)
  useAppStore.setState(PRISTINE, true)
  server = await startTestServer({ 'Plan.md': PLAN, 'Home.md': 'See [[Plan]].\n' })
  history = await server.open()
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await server.close()
})

describe('undo of an edit', () => {
  it('puts the old text back, says so, and is a change of its own', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    const outcome = await undoChange(history, entry)
    expect(outcome).toEqual({ is: 'undone', path: 'Plan.md', kept: false })
    sayUndone(entry, outcome)
    expect(toasts()).toEqual([`Undid Claude Code's change to "Plan".`])
    expect((await server.disk())['Plan.md']).toBe(PLAN)
    expect(store().notes.get('Plan.md')?.content).toBe(PLAN)
    expect(store().dirty.size).toBe(0)

    const { entries } = await history.list()
    expect(entries[0]).toMatchObject({ actor: { kind: 'person' }, undoes: [entry.id] })
    expect(entries[1]).toMatchObject({ id: entry.id, undone: true })
    // Undone once is undone.
    expect(await undoChange(history, entry)).toEqual({ is: 'nothing' })
  })

  it('keeps what was written since, also what is typed and not saved yet', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    await shows('Plan.md', plan({ 3: 'by the AI' }))
    store().setNoteContent('Plan.md', plan({ 3: 'by the AI', 9: 'typed by me' }))

    const outcome = await undoChange(history, entry)
    expect(outcome).toEqual({ is: 'undone', path: 'Plan.md', kept: true })
    sayUndone(entry, outcome)
    expect(toasts().at(-1)).toBe(`Undid Claude Code's change to "Plan". Later changes were kept.`)
    const disk = await server.disk()
    expect(disk['Plan.md']).toBe(plan({ 9: 'typed by me' }))
    expect(Object.keys(disk).sort()).toEqual(['Home.md', 'Plan.md'])
  })

  it('keeps what is typed while the undo is on its way', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    await shows('Plan.md', plan({ 3: 'by the AI' }))
    const { adapter } = store()
    const change = adapter!.change!
    adapter!.change = async (...args) => {
      store().setNoteContent('Plan.md', plan({ 3: 'by the AI', 9: 'typed just now' }))
      // The autosave of it, long before the undo has its answer.
      void store().saveNote('Plan.md')
      return change(...args)
    }
    expect((await undoChange(history, entry)).is).toBe('undone')
    adapter!.change = change
    expect(store().notes.get('Plan.md')?.content).toBe(plan({ 9: 'typed just now' }))
    await store().saveAll()
    await vi.waitFor(() => expect(store().dirty.size).toBe(0))
    const disk = await server.disk()
    expect(disk['Plan.md']).toBe(plan({ 9: 'typed just now' }))
    expect(Object.keys(disk).sort()).toEqual(['Home.md', 'Plan.md'])
  })

  it('keeps what is typed meanwhile in the very line it takes back, in a copy', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    await shows('Plan.md', plan({ 3: 'by the AI' }))
    const { adapter } = store()
    const change = adapter!.change!
    adapter!.change = async (...args) => {
      store().setNoteContent('Plan.md', plan({ 3: 'by the AI and me' }))
      return change(...args)
    }
    expect((await undoChange(history, entry)).is).toBe('undone')
    adapter!.change = change
    await store().saveAll()
    await vi.waitFor(() => expect(store().dirty.size).toBe(0))
    const { 'Plan.md': note, 'Home.md': _home, ...copies } = await server.disk()
    expect(note).toBe(PLAN)
    expect(Object.values(copies)).toEqual([plan({ 3: 'by the AI and me' })])
  })

  it('asks about the lines that were changed again, and writes nothing before the answer', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI', 8: 'also by the AI', 11: 'and this' }))
    const entry = await newest()
    const now = plan({ 3: 'mine now', 8: 'also mine', 11: 'and this' })
    await server.ai.write('Plan.md', now, 'Codex')

    const outcome = await undoChange(history, entry)
    if (outcome.is !== 'places') throw new Error(outcome.is)
    expect(outcome.merge.conflicts).toBe(2)
    expect((await server.disk())['Plan.md']).toBe(now)

    const answered = await undoChange(history, entry, { to: 'places', merge: outcome.merge, theirs: new Set([1]) })
    expect(answered).toMatchObject({ is: 'undone' })
    // The first place stays as it is now, the second is as before; what nobody touched since is undone.
    expect((await server.disk())['Plan.md']).toBe(plan({ 3: 'mine now' }))
  })

  it('asks anew when the places are others by the time it is answered', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    await server.ai.write('Plan.md', plan({ 3: 'mine now' }), 'Codex')
    const outcome = await undoChange(history, entry)
    if (outcome.is !== 'places') throw new Error(outcome.is)
    await server.ai.write('Plan.md', plan({ 3: 'something else' }), 'Codex')
    const again = await undoChange(history, entry, { to: 'places', merge: outcome.merge, theirs: new Set([0]) })
    expect(again.is).toBe('places')
    expect((await server.disk())['Plan.md']).toBe(plan({ 3: 'something else' }))
  })

  it('works on the newest text when the note changes under it, and gives up after three times', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    const { adapter } = store()
    const change = adapter!.change!
    let times = 0
    let most = 1
    adapter!.change = async (...args) => {
      times += 1
      if (times <= most) await server.ai.write('Plan.md', plan({ 3: 'by the AI', 9: `change ${times}` }), 'Codex')
      return change(...args)
    }
    expect(await undoChange(history, entry)).toMatchObject({ is: 'undone', kept: true })
    expect((await server.disk())['Plan.md']).toBe(plan({ 9: 'change 1' }))

    await server.ai.write('Plan.md', plan({ 3: 'by the AI again', 9: 'change 1' }))
    const again = await newest()
    times = 0
    most = 100
    adapter!.change = async (...args) => {
      times += 1
      await server.ai.write('Plan.md', plan({ 3: 'by the AI again', 9: 'change 1', 12: `later ${times}` }), 'Codex')
      return change(...args)
    }
    expect(await undoChange(history, again)).toEqual({
      is: 'stuck',
      message: '"Plan" keeps changing. Nothing was undone. Try again in a moment.',
    })
    expect(times).toBe(3)
  })

  it('does nothing while something typed cannot be saved', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    await shows('Plan.md', plan({ 3: 'by the AI' }))
    store().adapter!.write = async () => {
      throw new Error('no room')
    }
    store().setNoteContent('Plan.md', plan({ 3: 'by the AI', 9: 'typed by me' }))
    expect(await undoChange(history, entry)).toEqual({
      is: 'stuck',
      message: '"Plan" has unsaved changes that could not be saved yet. Nothing was undone.',
    })
    expect(store().notes.get('Plan.md')?.content).toBe(plan({ 3: 'by the AI', 9: 'typed by me' }))
    expect((await server.disk())['Plan.md']).toBe(plan({ 3: 'by the AI' }))
  })

  it('puts a picture back only whole, and asks when it was changed again', async () => {
    const [first, second, third] = [1, 2, 3].map((part) => new Uint8Array([0x89, 0x50, 0xff, 0xfe, 0, part]))
    await server.ai.write('photo.png', first!)
    await server.ai.write('photo.png', second!)
    const entry = await newest()
    await server.ai.write('photo.png', third!, 'Codex')
    const outcome = await undoChange(history, entry)
    if (outcome.is !== 'later') throw new Error(outcome.is)
    expect((await undoChange(history, entry, { to: 'later', hash: outcome.hash })).is).toBe('undone')
    expect(new Uint8Array(await (await history.present('photo.png'))!.data.arrayBuffer())).toEqual(first)
  })

  it('is told for what an outside editor did when the text before is known, and why not when it is not', async () => {
    await writeFile(join(server.folder, 'Plan.md'), plan({ 5: 'by another program' }))
    await vi.waitFor(async () => expect((await newest()).actor.kind).toBe('outside'), { timeout: 20_000 })
    const entry = await newest()
    const outcome = await undoChange(history, entry)
    if (entry.textKept) {
      expect(outcome.is).toBe('undone')
      sayUndone(entry, outcome)
      expect(toasts()).toEqual(['Undid the change made to "Plan" outside SpaceLink.'])
    } else expect(outcome).toEqual({ is: 'stuck', message: 'The text from before this change is not known.' })
  }, 30_000)
})

describe('undo of a new, a deleted and a renamed note', () => {
  it('deletes a note as it was made, and asks when it was changed since', async () => {
    await server.ai.write('New.md', 'made by the AI\n')
    const entry = await newest()
    await shows('New.md', 'made by the AI\n')
    store().openPath('New.md')
    await server.ai.write('New.md', 'made by the AI\nand more\n', 'Codex')

    const outcome = await undoChange(history, entry)
    if (outcome.is !== 'later') throw new Error(outcome.is)
    expect(Object.keys(await server.disk())).toContain('New.md')
    // An answer to another version than the one there now is no answer.
    expect((await undoChange(history, entry, { to: 'later', hash: 'x' })).is).toBe('later')

    expect((await undoChange(history, entry, { to: 'later', hash: outcome.hash })).is).toBe('undone')
    expect(Object.keys(await server.disk())).not.toContain('New.md')
    expect(store().notes.has('New.md')).toBe(false)
    expect(store().activeTab()?.path).not.toBe('New.md')
  })

  it('brings a deleted note back, under another name when its own is taken', async () => {
    await server.ai.remove('Plan.md')
    const entry = await newest()
    await shows('Plan.md', undefined)
    expect(await undoChange(history, entry)).toEqual({ is: 'undone', path: 'Plan.md', kept: false })
    expect((await server.disk())['Plan.md']).toBe(PLAN)
    expect(store().notes.get('Plan.md')?.content).toBe(PLAN)

    await server.ai.remove('Plan.md')
    const again = await newest()
    await server.ai.write('Plan.md', 'another plan\n', 'Codex')
    // In the way too, and nobody has told this window yet.
    await writeFile(join(server.folder, 'Plan (restored).md'), 'mine')
    const outcome = await undoChange(history, again)
    expect(outcome).toEqual({ is: 'taken', path: 'Plan.md' })
    expect(await undoChange(history, again, { to: 'taken' })).toMatchObject({ is: 'undone', path: 'Plan (restored 2).md' })
    const disk = await server.disk()
    expect(disk).toMatchObject({ 'Plan.md': 'another plan\n', 'Plan (restored).md': 'mine', 'Plan (restored 2).md': PLAN })
  })

  it('gives a note its old name back, with the links to it', async () => {
    await shows('Plan.md', PLAN)
    await server.ai.rename('Plan.md', 'Archive/Old plan.md')
    const entry = await newest()
    expect(await undoChange(history, entry)).toEqual({ is: 'undone', path: 'Plan.md', kept: false })
    expect(await server.disk()).toEqual({ 'Plan.md': PLAN, 'Home.md': 'See [[Plan]].\n' })
    expect((await history.list({ path: 'Plan.md' })).entries[0]).toMatchObject({ action: 'rename', undoes: [entry.id] })
  })

  it('writes every kind of link as it was', async () => {
    const ways = '---\nup: "[[../Plan|p]]"\n---\n[a](../Plan.md#Part) [[../Plan]] [r]\n\n[r]: ../Plan.md\n'
    await store().createTextFile('Home/Ways.md', ways)
    await shows('Plan.md', PLAN)
    expect(await store().renameNote('Plan.md', 'Archive/Old plan.md')).toBeTruthy()
    expect((await server.disk())['Home/Ways.md']).toBe(
      '---\nup: "[[../Archive/Old plan|p]]"\n---\n[a](../Archive/Old%20plan.md#Part) [[../Archive/Old plan]] [r]\n\n[r]: ../Archive/Old%20plan.md\n',
    )
    expect(await undoChange(history, await newest('Archive/Old plan.md'))).toMatchObject({ is: 'undone', path: 'Plan.md' })
    expect(await server.disk()).toEqual({ 'Plan.md': PLAN, 'Home.md': 'See [[Plan]].\n', 'Home/Ways.md': ways })
  })

  it('leaves the name alone when another note has it', async () => {
    await server.ai.rename('Plan.md', 'Old plan.md')
    const entry = await newest()
    await server.ai.write('Plan.md', 'another plan\n', 'Codex')
    expect(await undoChange(history, entry)).toEqual({ is: 'name', path: 'Plan.md' })
    expect((await server.disk())['Old plan.md']).toBe(PLAN)
  })

  it('finds a note that was renamed after the change', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    await server.ai.rename('Plan.md', 'Other.md', 'Codex')
    expect(await undoChange(history, entry)).toEqual({ is: 'undone', path: 'Other.md', kept: false })
    expect((await server.disk())['Other.md']).toBe(PLAN)
  })

  it('says that there is nothing to undo in a note that is gone', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    await server.ai.remove('Plan.md', 'Codex')
    const outcome = await undoChange(history, entry)
    sayUndone(entry, outcome)
    expect(toasts()).toEqual(['Nothing to undo: "Plan" is not there any more.'])
  })
})

describe('what happens while an undo is on its way', () => {
  const NAMES = ['Home.md', 'Plan.md']
  /** Do this as the change goes out, or as its answer comes in. */
  function meanwhile(when: string, act: () => unknown): void {
    const { adapter } = store()
    const change = adapter!.change!
    adapter!.change = async (...args) => {
      adapter!.change = change
      if (when === 'before') void act()
      const done = await change(...args)
      if (when === 'after') void act()
      return done
    }
  }
  async function allSaved(): Promise<Record<string, string>> {
    await vi.waitFor(async () => {
      await store().saveAll()
      expect(store().dirty.size).toBe(0)
      // What the window shows is what there is.
      expect([...store().notes.keys()].sort()).toEqual(Object.keys(await server.disk()).sort())
    })
    return server.disk()
  }

  it.each(['before', 'after'])('a rename wins, and leaves no note behind that is not there (%s)', async (when) => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    await shows('Plan.md', plan({ 3: 'by the AI' }))
    let renamed: Promise<unknown> | undefined
    meanwhile(when, () => (renamed = store().renameNote('Plan.md', 'Plot.md')))
    expect((await undoChange(history, await newest())).is).toBe('undone')
    await renamed
    const disk = await allSaved()
    expect(Object.keys(disk).sort()).toEqual(['Home.md', 'Plot.md'])
    expect(disk['Plot.md']).toBe(PLAN)
    expect(store().notes.get('Plot.md')?.content).toBe(PLAN)
  })

  it.each(['before', 'after'])('nothing typed goes when the note is renamed as well (%s)', async (when) => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    await shows('Plan.md', plan({ 3: 'by the AI' }))
    let renamed: Promise<unknown> | undefined
    meanwhile(when, () => {
      renamed = store().renameNote('Plan.md', 'Plot.md')
      store().setNoteContent('Plot.md', plan({ 3: 'by the AI', 9: 'typed' }))
    })
    await undoChange(history, await newest())
    await renamed
    expect(Object.values(await allSaved()).join()).toContain('typed')
  })

  it.each(['before', 'after'])('nothing typed goes in a new note that is taken away (%s)', async (when) => {
    await server.ai.write('New.md', 'made\n')
    await shows('New.md', 'made\n')
    meanwhile(when, () => store().setNoteContent('New.md', 'made\ntyped\n'))
    await undoChange(history, await newest())
    expect(Object.values(await allSaved()).join()).toContain('typed')
  })

  it('gives the line endings back, and the links, although something is typed', async () => {
    const before = `[[Home]]\n${PLAN}`
    const crlf = (text: string): string => text.replace(/\n/g, '\r\n')
    await server.ai.write('Win.md', crlf(before))
    await server.ai.write('Win.md', PLAN)
    await shows('Win.md', PLAN)
    meanwhile('before', () => store().setNoteContent('Win.md', plan({ 9: 'typed' })))
    expect((await undoChange(history, await newest())).is).toBe('undone')
    await vi.waitFor(() => expect(store().index.incoming.get('Home.md')?.map(({ from }) => from)).toEqual(['Win.md']))
    const disk = await allSaved()
    expect(Object.keys(disk).sort()).toEqual([...NAMES, 'Win.md'])
    expect(disk['Win.md']).toBe(crlf(`[[Home]]\n${plan({ 9: 'typed' })}`))
  })
})

describe('an undo whose answer is lost', () => {
  it.each([
    ['of an edit', 'PUT', () => server.ai.write('Plan.md', 'by the AI\n')],
    ['of a new note', 'DELETE', () => server.ai.write('New.md', 'made\n')],
    ['of a deleted note', 'PUT', () => server.ai.remove('Home.md')],
  ])('%s was made once, and is known to be', async (_, method, change) => {
    const before = await server.disk()
    await change()
    const entry = await newest()
    const real = globalThis.fetch
    let lost = 0
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const answer = await real(url, init)
      if (init?.method !== method || lost > 0) return answer
      lost += 1
      throw new TypeError('Failed to fetch')
    })
    expect((await undoChange(history, entry)).is).toBe('undone')
    expect(lost).toBe(1)
    expect(await server.disk()).toEqual(before)
  })
})

describe('undo of an undo', () => {
  it('goes back and forth without end', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'x' }))
    await server.ai.write('New.md', 'n\n')
    for (const [text, made] of [[PLAN, undefined], [plan({ 3: 'x' }), 'n\n'], [PLAN, undefined], [plan({ 3: 'x' }), 'n\n']] as const) {
      expect((await undoChange(history, await newest('Plan.md'))).is).toBe('undone')
      expect((await undoChange(history, await newest('New.md'))).is).toBe('undone')
      const disk = await server.disk()
      expect([disk['Plan.md'], disk['New.md']]).toEqual([text, made])
    }
  })
})

describe('an old version', () => {
  it('comes back of a note that is gone', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'x' }))
    const entry = await newest()
    await server.ai.remove('Plan.md')
    expect((await putVersionBack(history, entry)).is).toBe('undone')
    expect((await server.disk())['Plan.md']).toBe(plan({ 3: 'x' }))
  })


  it('comes back whole, over what was written since, and that is in the history', async () => {
    await server.ai.write('Plan.md', 'version 2\n')
    const second = await newest()
    await server.ai.write('Plan.md', 'version 3\n', 'Codex')
    expect((await putVersionBack(history, second)).is).toBe('undone')
    expect((await server.disk())['Plan.md']).toBe('version 2\n')
    expect(await newest()).toMatchObject({ restores: second.id })
    expect((await putVersionBack(history, second)).is).toBe('nothing')
    // Also of a note that is deleted by now.
    await server.ai.remove('Plan.md')
    expect((await putVersionBack(history, second)).is).toBe('undone')
    expect((await server.disk())['Plan.md']).toBe('version 2\n')
  })
})

describe('everything an AI did', () => {
  const none = { stopped: () => false, onStep() {} }

  it('is taken back, and what somebody else wrote since stays', async () => {
    const before = await server.disk()
    await server.ai.write('Plan.md', plan({ 3: 'AI 1' }))
    await server.ai.write('Plan.md', plan({ 3: 'AI 1', 6: 'Codex' }), 'Codex')
    await server.ai.write('Plan.md', plan({ 3: 'AI 2', 6: 'Codex', 11: 'AI 2' }))
    await server.ai.write('New.md', 'new\n')
    await server.ai.rename('Home.md', 'Start.md')
    await server.ai.remove('Start.md')

    const all = await listAll(history, {})
    const steps = undoPlan(all.filter((entry) => entry.actor.id === 'claude-code'), all)
    const seen: number[] = []
    const carried = await carryOut(history, steps, { stopped: () => false, onStep: (done) => seen.push(done) })
    expect(carried).toEqual({ undone: 5, left: [], rest: 0 })
    expect(carriedSentence(carried)).toBe('Undid 5 changes.')
    expect(seen).toEqual(steps.map((_, index) => index + 1))
    expect(await server.disk()).toEqual({ ...before, 'Plan.md': plan({ 6: 'Codex' }) })
  })

  it.each([
    ['', null],
    [', also beside a folder that is there before the undo is over', 60],
    [', also beside a folder that is on its way for longer', 1_500],
  ])('is taken back too where only the links in it have followed a name%s', async (_, ms) => {
    const pause = (time: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, time))
    const before = await server.disk()
    await server.ai.write('Home.md', 'See [[Plan]].\nBy the AI: [[Plan]].\n')
    await server.ai.write('New.md', 'By the AI: [[Plan]].\n')
    await server.ai.rename('Plan.md', 'Project.md')
    // Its links followed in the window of somebody else.
    await server.ai.write('Home.md', 'See [[Project]].\nBy the AI: [[Project]].\n', 'Codex')
    await server.ai.write('New.md', 'By the AI: [[Project]].\n', 'Codex')
    for (const path of ['Home.md', 'New.md', 'Project.md']) await store().applyVaultChange({ type: 'upsert', path })
    await store().applyVaultChange({ type: 'remove', path: 'Plan.md' })

    const all = await listAll(history, {})
    const steps = undoPlan(all.filter((entry) => entry.actor.id === 'claude-code'), all)
    if (ms !== null) {
      const present = history.present.bind(history)
      history.present = async (path) => (await pause(100), present(path))
    }
    const other = ms === null ? null : store().moveTogether(() => pause(ms))
    const seen: number[] = []
    const carried = await carryOut(history, steps, { stopped: () => false, onStep: (done) => seen.push(done) })
    await other
    expect(carried).toEqual({ undone: 3, left: [], rest: 0 })
    expect(seen).toEqual([1, 2, 3])
    expect(await server.disk()).toEqual(before)
  })

  it('leaves out what has to be asked, and tells it', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'AI' }))
    await server.ai.write('Home.md', 'AI\n')
    await server.ai.write('Plan.md', plan({ 3: 'Codex' }), 'Codex')
    const all = await listAll(history, {})
    const steps = undoPlan(all.filter((entry) => entry.actor.id === 'claude-code'), all)
    const carried = await carryOut(history, steps, none)
    expect(carriedSentence(carried)).toBe('Undid 1 change. 1 needs you: "Plan".')
    expect(carried.left[0]).toMatchObject({ path: 'Plan.md', why: 'The same lines were changed again after this.' })
    expect(await server.disk()).toMatchObject({ 'Plan.md': plan({ 3: 'Codex' }), 'Home.md': 'See [[Plan]].\n' })
  })

  it('stops where the reader says so', async () => {
    for (const name of ['A', 'B', 'C']) await server.ai.write(`${name}.md`, `${name}\n`)
    const all = await listAll(history, {})
    let done = 0
    const carried = await carryOut(history, undoPlan(all, all), { stopped: () => done === 1, onStep: (step) => (done = step) })
    expect(carried).toMatchObject({ undone: 1, rest: 2 })
    expect(carriedSentence(carried)).toBe('Undid 1 change. 2 changes were left as they are.')
    expect(Object.keys(await server.disk()).sort()).toEqual(['A.md', 'B.md', 'Home.md', 'Plan.md'])
  })

  it('stops when the server goes away', async () => {
    for (const name of ['A', 'B']) await server.ai.write(`${name}.md`, `${name}\n`)
    const all = await listAll(history, {})
    const steps = undoPlan(all, all)
    history.present = async () => {
      throw new Error('Could not reach http://x. The connection was lost before everything had arrived.')
    }
    const carried = await carryOut(history, steps, none)
    expect(carriedSentence(carried)).toBe(
      'Undid 0 changes. The server cannot be reached. Try again in a moment. 2 changes were left as they are.',
    )
  })
})

describe('a folder that got another name', () => {
  it('is as it was after one undo, to the letter', async () => {
    const files = {
      'Docs/a.md': '![](img/p.pdf) [b](sub/b.md) [[Docs/sub/b]]\n',
      'Docs/sub/b.md': '[a](../a.md) [top](../../Top.md)\n',
      'Docs/img/p.pdf': 'p',
      'Top.md': '[a](Docs/a.md) [[b]] [[Docs/img/p.pdf]]\n',
    }
    for (const [path, text] of Object.entries(files)) await server.ai.write(path, text)
    for (const path of Object.keys(files)) await store().applyVaultChange({ type: 'upsert', path })
    const [before, since] = [await server.disk(), (await newest()).id]
    await store().moveTogether(async () => {
      for (const path of ['Docs/a.md', 'Docs/sub/b.md']) await store().renameNote(path, path.replace('Docs', 'Guide'))
      await store().renameFile('Docs/img/p.pdf', 'Guide/img/p.pdf')
    })
    expect((await server.disk())['Guide/a.md']).toBe(files['Docs/a.md'].replace('[[Docs', '[[Guide'))
    const all = await listAll(history, {})
    const carried = await carryOut(history, undoPlan(all.filter(({ id }) => id > since), all), { stopped: () => false, onStep() {} })
    expect(carried).toMatchObject({ left: [], rest: 0 })
    expect(await server.disk()).toEqual(before)
  })
})

describe('everything, when the connection goes in the middle', () => {
  it.each([3, 7, 12])('is finished by asking for it again (after %d requests)', async (answered) => {
    const before = await server.disk()
    await server.ai.write('Plan.md', plan({ 3: 'x' }))
    await server.ai.rename('Plan.md', 'Plot.md')
    await server.ai.remove('Home.md')
    await server.ai.rename('Plot.md', 'Home.md')
    await server.ai.write('New.md', 'n\n')
    const undoAll = async () => {
      const all = await listAll(history, {})
      return () => carryOut(history, undoPlan(all.filter(({ actor }) => actor.kind === 'ai'), all), { stopped: () => false, onStep() {} })
    }
    const first = await undoAll()
    const real = globalThis.fetch
    let left = answered
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if ((left -= 1) < 0) throw new TypeError('Failed to fetch')
      return real(url, init)
    })
    await first()
    expect(left).toBeLessThan(0)
    vi.stubGlobal('fetch', real)
    expect((await (await undoAll())()).left).toEqual([])
    expect(await server.disk()).toEqual(before)
    expect([...store().notes.keys()].sort()).toEqual(['Home.md', 'Plan.md'])
  })
})

describe('everything, from two windows at once', () => {
  it('is undone once', async () => {
    const before = await server.disk()
    await server.ai.write('Plan.md', plan({ 3: 'x' }))
    await server.ai.write('New.md', 'n\n')
    await server.ai.remove('Home.md')
    await server.ai.rename('Plan.md', 'Plot.md')
    await server.ai.write('Plot.md', plan({ 3: 'x', 7: 'y' }))
    const all = await listAll(history, {})
    const go = () => carryOut(history, undoPlan(all, all), { stopped: () => false, onStep() {} })
    await Promise.all([go(), go()])
    expect(await server.disk()).toEqual(before)
    // And once more finds nothing to do.
    expect((await go()).undone).toBe(0)
    expect(await server.disk()).toEqual(before)
  })
})

describe('the last change of an AI to a note', () => {
  it('is undone from anywhere, whatever people did after it', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    await shows('Plan.md', plan({ 3: 'by the AI' }))
    store().setNoteContent('Plan.md', plan({ 3: 'by the AI', 9: 'mine' }))
    await store().saveNote('Plan.md')
    await undoLastByAi(history, 'Plan.md')
    expect((await server.disk())['Plan.md']).toBe(plan({ 9: 'mine' }))
    await undoLastByAi(history, 'Plan.md')
    expect(toasts().at(-1)).toBe('No AI has changed "Plan".')
  })

  it('opens the Changes tab for what has to be asked', async () => {
    await server.ai.write('Plan.md', plan({ 3: 'by the AI' }))
    const entry = await newest()
    await server.ai.write('Plan.md', plan({ 3: 'mine' }), 'Codex')
    await undoFromAfar(history, entry)
    expect(store().activeTab()?.kind).toBe('changes')
    expect(store().changesFocus).toMatchObject({ entry: { id: entry.id }, undo: true })
  })
})

it('a note deleted on the disk is brought back', async () => {
  await rm(join(server.folder, 'Plan.md'))
  await vi.waitFor(async () => expect(await newest()).toMatchObject({ action: 'remove' }), { timeout: 20_000 })
  const entry = await newest()
  const outcome = await undoChange(history, entry)
  expect(outcome.is).toBe(entry.textKept ? 'undone' : 'stuck')
}, 30_000)
