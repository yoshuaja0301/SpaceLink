// @vitest-environment node
/**
 * What the store tells the history, and when: before a change is made, with the
 * file held. The history here only writes down what it hears.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { hashOf, MAX_KEPT_BYTES, VaultStore } from './vaultStore.mjs'

/** @type {import('./history.mjs').By} */
const PERSON = { actor: { kind: 'person', id: 'owner', name: 'Owner', via: 'token' } }
/** @type {import('./history.mjs').By} */
const AI = { actor: { kind: 'ai', id: 'claude-code', name: 'Claude Code', via: 'app' }, session: 'none' }

/** @type {string} */
let vault
/** @type {VaultStore} */
let store
/** @type {any} */
let history

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'spacelink-store-'))
  store = new VaultStore(vault)
  history = {
    prepare: vi.fn(async (change) => ({ entry: { id: 'one', action: change.action } })),
    failed: vi.fn(async () => {}),
    outside: vi.fn(async () => {}),
    forget: vi.fn(async () => 3),
  }
  store.history = history
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(vault, { recursive: true, force: true })
})

const inVault = (/** @type {string} */ path) => join(vault, path)
/** @param {string} text */
const version = (text) => ({ hash: hashOf(text), body: Buffer.from(text), size: Buffer.byteLength(text) })
const save = (/** @type {string} */ path, /** @type {string} */ text, /** @type {any} */ by = PERSON, /** @type {string | undefined} */ base = undefined) =>
  store.write(path, Buffer.from(text), base, by)

describe('a change on its way to the disk', () => {
  it('is told with both texts and who made it, and answered with its entry', async () => {
    expect(await save('Work/Plan.md', 'one')).toMatchObject({ changed: true, entry: { id: 'one', action: 'create' } })
    expect(await save('Work/Plan.md', 'two', AI)).toMatchObject({ entry: { action: 'edit' } })
    expect(await store.rename('Work/Plan.md', 'Plan.md', PERSON)).toMatchObject({ entry: { action: 'rename' } })
    expect(await store.remove('Plan.md', undefined, AI)).toEqual({ path: 'Plan.md', changed: true, entry: { id: 'one', action: 'remove' } })
    expect(history.prepare.mock.calls).toEqual([
      [{ action: 'create', path: 'Work/Plan.md', after: version('one') }, PERSON],
      [{ action: 'edit', path: 'Work/Plan.md', before: version('one'), after: version('two') }, AI],
      [{ action: 'rename', path: 'Plan.md', from: 'Work/Plan.md', after: { ...version('two'), body: null } }, PERSON],
      [{ action: 'remove', path: 'Plan.md', before: version('two') }, AI],
    ])
    expect(history.failed).not.toHaveBeenCalled()
  })

  it('is told before it is made, but once the new text has its place on the disk', async () => {
    await writeFile(inVault('Plan.md'), 'one')
    /** @type {any} */
    let seen
    history.prepare = async () => {
      const [scratch] = (await readdir(vault)).filter((name) => name.startsWith('.spacelink-tmp-'))
      seen = { note: await readFile(inVault('Plan.md'), 'utf8'), scratch: await readFile(inVault(scratch), 'utf8') }
      return { entry: null }
    }
    await save('Plan.md', 'two')
    // The other way round a full disk went to the history, and the save failed for it.
    expect(seen).toEqual({ note: 'one', scratch: 'two' })
  })

  it('is told with the file held, so the next one finds what this one left', async () => {
    history.prepare = vi.fn(async () => {
      await new Promise((done) => setTimeout(done, 20))
      return { entry: null }
    })
    await Promise.all(['one', 'two', 'three'].map((text) => save('Plan.md', text)))
    const told = history.prepare.mock.calls.map(([change]) => [change.before?.body.toString() ?? null, change.after.body.toString()])
    // Whichever came first: each begins with what the one before it left.
    expect(told.map(([before]) => before)).toEqual([null, ...told.slice(0, 2).map(([, after]) => after)])
    expect(told.map(([, after]) => after).sort()).toEqual(['one', 'three', 'two'])
  })

  it('is not told when it changes nothing or is refused', async () => {
    await writeFile(inVault('Plan.md'), 'one')
    await writeFile(inVault('Other.md'), 'other')
    expect(await save('Plan.md', 'one')).toMatchObject({ changed: false })
    await expect(save('Plan.md', 'two', PERSON, hashOf('older'))).rejects.toMatchObject({ status: 409 })
    await expect(save('Plan.md', 'two', PERSON, '*')).rejects.toMatchObject({ status: 409 })
    await expect(store.remove('Plan.md', hashOf('older'), PERSON)).rejects.toMatchObject({ status: 409 })
    await expect(store.rename('Plan.md', 'Other.md', PERSON)).rejects.toMatchObject({ status: 409 })
    await expect(save('Plan.md/Sub.md', 'two')).rejects.toMatchObject({ status: 400 })
    expect(history.prepare).not.toHaveBeenCalled()
  })

  it('is taken back when it could not be made after all', async () => {
    await writeFile(inVault('Plan.md'), 'one')
    const token = { entry: { id: 'gone' } }
    // Another program puts a folder there at the last moment.
    history.prepare = async (/** @type {any} */ change) => {
      await rm(inVault(change.path), { force: true })
      await mkdir(join(inVault(change.path), 'full'), { recursive: true })
      return token
    }
    await expect(save('Plan.md', 'two')).rejects.toMatchObject({ status: 400 })
    await writeFile(inVault('Other.md'), 'other')
    await expect(store.rename('Other.md', 'New.md', PERSON)).rejects.toBeInstanceOf(Error)
    expect(history.failed.mock.calls).toEqual([[token], [token]])
    expect((await readdir(vault)).filter((name) => name.startsWith('.spacelink-tmp-'))).toEqual([])
    expect(await readFile(inVault('Other.md'), 'utf8')).toBe('other')
  })
})

describe('a history that cannot be kept', () => {
  beforeEach(async () => {
    history.prepare = async () => {
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    await writeFile(inVault('Plan.md'), 'one')
  })

  it('never stops a person', async () => {
    const said = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    expect(await save('Plan.md', 'two')).toMatchObject({ changed: true, hash: hashOf('two') })
    expect(await readFile(inVault('Plan.md'), 'utf8')).toBe('two')
    await store.rename('Plan.md', 'Later.md', PERSON)
    await store.remove('Later.md', undefined, PERSON)
    expect(await readdir(vault)).toEqual([])
    expect(said).toHaveBeenCalledTimes(1)
  })

  it('stops an AI, and leaves the note as it was', async () => {
    const refused = { status: 503, message: 'The change was not saved, because its history could not be kept. (ENOSPC)' }
    await expect(save('Plan.md', 'two', AI)).rejects.toMatchObject(refused)
    await expect(store.remove('Plan.md', undefined, AI)).rejects.toMatchObject(refused)
    await expect(store.rename('Plan.md', 'Later.md', AI)).rejects.toMatchObject(refused)
    expect(await readdir(vault)).toEqual(['Plan.md'])
    expect(await readFile(inVault('Plan.md'), 'utf8')).toBe('one')
    // Nothing was written down, so there is nothing to take back.
    expect(history.failed).not.toHaveBeenCalled()
  })

  it('has its own words when it refuses for a reason', async () => {
    history.prepare = async () => {
      throw Object.assign(new Error('"film.mp4" is too big.'), { status: 413 })
    }
    await expect(save('Plan.md', 'two', AI)).rejects.toMatchObject({ status: 413, message: '"film.mp4" is too big.' })
  })
})

describe('a history that does not answer', () => {
  /** @type {(token: any) => void} */
  let answer
  beforeEach(async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    history.prepare = vi.fn(() => new Promise((done) => (answer = done)))
    await writeFile(inVault('Plan.md'), 'one')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  /** @param {number} ms */
  async function passes(ms) {
    await vi.waitFor(() => expect(history.prepare).toHaveBeenCalled(), { interval: 5 })
    await vi.advanceTimersByTimeAsync(ms)
  }

  it('holds a person up for a moment, once, and is asked again when it does', async () => {
    const saving = save('Plan.md', 'two')
    await passes(3_000)
    expect(await saving).toMatchObject({ changed: true })
    // It is not told of the next one, which would wait as long.
    expect(await save('Plan.md', 'three')).toMatchObject({ changed: true })
    expect(await readFile(inVault('Plan.md'), 'utf8')).toBe('three')
    expect(history.prepare).toHaveBeenCalledTimes(1)
    history.working = () => ({ working: true, days: 90 })
    expect(store.historyWorking()).toMatchObject({ working: false, days: 90, problem: expect.stringContaining('(ETIMEDOUT)') })
    answer({ entry: null })
    await vi.waitFor(() => expect(store.historyWorking()).toEqual({ working: true, days: 90 }))
    history.prepare = vi.fn(async () => ({ entry: { id: 'two' } }))
    expect(await save('Plan.md', 'four')).toMatchObject({ entry: { id: 'two' } })
    expect(history.failed).not.toHaveBeenCalled()
  })

  it('stops an AI, whose entry is taken back when it comes', async () => {
    const saving = save('Plan.md', 'two', AI).catch((error) => error)
    await passes(10_000)
    const refused = { status: 503, message: 'The change was not saved, because its history could not be kept. (ETIMEDOUT)' }
    expect(await saving).toMatchObject(refused)
    await expect(save('Plan.md', 'three', AI)).rejects.toMatchObject(refused)
    expect(await readFile(inVault('Plan.md'), 'utf8')).toBe('one')
    const token = { entry: { id: 'late' } }
    answer(token)
    await vi.waitFor(() => expect(history.failed).toHaveBeenCalledWith(token))
  })
})

describe('a file too big for its text to be kept', () => {
  it('is told by its size, and is not read to be deleted or renamed', async () => {
    await writeFile(inVault('film.mp4'), '')
    await truncate(inVault('film.mp4'), MAX_KEPT_BYTES + 1)
    const big = { hash: '', body: null, size: MAX_KEPT_BYTES + 1 }
    await store.rename('film.mp4', 'Film.mp4', PERSON)
    await store.noteOutside('Film.mp4')
    await store.remove('Film.mp4', undefined, PERSON)
    expect(history.prepare.mock.calls.map(([change]) => change)).toEqual([
      { action: 'rename', path: 'Film.mp4', from: 'film.mp4', after: big },
      { action: 'remove', path: 'Film.mp4', before: big },
    ])
    expect(history.outside.mock.calls).toEqual([[{ path: 'Film.mp4', after: big }]])
  })

  it('is one byte more than what is kept', async () => {
    await store.write('a.bin', Buffer.alloc(MAX_KEPT_BYTES), undefined, PERSON)
    await store.write('a.bin', Buffer.alloc(MAX_KEPT_BYTES + 1), undefined, PERSON)
    const [first, second] = history.prepare.mock.calls.map(([change]) => change)
    expect(first.after.body).toHaveLength(MAX_KEPT_BYTES)
    expect(second.before.body).toHaveLength(MAX_KEPT_BYTES)
    expect(second.after).toEqual({ hash: hashOf(Buffer.alloc(MAX_KEPT_BYTES + 1)), body: null, size: MAX_KEPT_BYTES + 1 })
  })
})

describe('a change made by another program', () => {
  it('is what the file holds once the save under way is done', async () => {
    history.prepare = async () => {
      await new Promise((done) => setTimeout(done, 50))
      return { entry: null }
    }
    await writeFile(inVault('Plan.md'), 'outside')
    const saving = save('Plan.md', 'saved')
    await new Promise((done) => setTimeout(done, 10))
    await store.noteOutside('Plan.md')
    await saving
    // Told of the text the watcher had read, the save would have been undone in the history.
    expect(history.outside.mock.calls).toEqual([[{ path: 'Plan.md', after: version('saved') }]])
  })

  it('is one of a file that is gone, and none of a folder', async () => {
    await mkdir(inVault('Work'))
    await store.noteOutside('Work')
    await store.noteOutside('Plan.md')
    expect(history.outside.mock.calls).toEqual([[{ path: 'Plan.md', after: null }]])
  })
})

it('erases the history of a file that is there no more', async () => {
  const can = () => true
  expect(await store.forget('Work\\Plan.md', PERSON, can, true)).toEqual({ path: 'Work/Plan.md', forgotten: 3 })
  expect(history.forget).toHaveBeenCalledWith('Work/Plan.md', PERSON, can, true)
})

it('says that a PC has an older program, and nothing when that cannot be told', async () => {
  history.older = vi.fn(async () => true)
  expect(await store.historyOlder()).toBe(true)
  history.older = vi.fn(async () => { throw new Error('a drive that is away') })
  expect(await store.historyOlder()).toBe(false)
  vi.useFakeTimers()
  history.older = vi.fn(() => new Promise(() => {}))
  const asked = store.historyOlder()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(await asked).toBe(false)
  vi.useRealTimers()
  store.history = null
  expect(await store.historyOlder()).toBe(false)
})

it('lists what somebody may see, and does not even look at the rest', async () => {
  await mkdir(inVault('Hidden/Open'), { recursive: true })
  await mkdir(inVault('Away/Deep'), { recursive: true })
  for (const path of ['Home.md', 'Hidden.md', 'Hidden/A.md', 'Hidden/Open/B.md', 'Away/Deep/C.md']) await writeFile(inVault(path), path)
  const looked = vi.spyOn(store, 'hashFor')
  /** @type {string[]} */
  const folders = []
  const listed = await store.list({
    file: (path) => path === 'Home.md' || path.startsWith('Hidden/Open/'),
    folder: (path) => (folders.push(path), !path.startsWith('Away')),
  })
  expect(listed.map(({ path }) => path)).toEqual(['Hidden/Open/B.md', 'Home.md'])
  expect(looked).toHaveBeenCalledTimes(2)
  expect(folders.sort()).toEqual(['Away', 'Hidden', 'Hidden/Open'])
})
