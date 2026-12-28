// @vitest-environment node
/**
 * What only shows from inside: a disk that knows no links or breaks off half
 * way, what another PC put there, and what the history keeps for it. How it
 * looks to an app is in `proposals.test.mjs`.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createHistory } from './history.mjs'
import { ERASED } from './proposals.mjs'
import { MAX_KEPT_BYTES, VaultStore, hashOf } from './vaultStore.mjs'

/** What the disk is made to do: called before every use of `node:fs/promises`, it may throw, or wait. */
const disk = vi.hoisted(() => ({
  /** @type {((what: string, path: string, other?: unknown) => unknown) | null} */
  before: null,
}))
vi.mock('node:fs/promises', async (original) => {
  const real = /** @type {Record<string, any>} */ (await original())
  const names = ['link', 'writeFile', 'mkdir', 'rename', 'unlink', 'rm', 'readFile', 'readdir', 'open', 'stat', 'lstat']
  const faked = Object.fromEntries(
    names.map((name) => [
      name,
      async (/** @type {any[]} */ ...args) => {
        await disk.before?.(name, String(args[0]), args[1])
        return real[name](...args)
      },
    ]),
  )
  return { ...real, ...faked }
})

const DAY = 24 * 60 * 60 * 1000
const EVERY = () => true
const OWNER = /** @type {const} */ ({ kind: 'person', id: 'owner', name: 'You', via: 'token' })
const HELPER = /** @type {const} */ ({ kind: 'ai', id: 'helper', name: 'Helper', via: 'app' })
const OTHER = { ...HELPER, id: 'other', name: 'Other' }
const ME = { actor: OWNER, client: 'window-1' }
const AI = { actor: HELPER, session: 'one', suggests: true }
const REJECTED = /** @type {const} */ ({ result: 'rejected', by: OWNER })

/** @type {string} */
let root
/** @type {ReturnType<typeof createHistory>} */
let history
/** @type {VaultStore} */
let store
/** @type {any[]} */
let settledUnasked

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'spacelink-proposals-'))
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  settledUnasked = []
  store = new VaultStore(root)
  history = createHistory(root, { device: 'aaaaaaaa', store, onSettled: (one) => void settledUnasked.push(one) })
  store.history = history
})
afterEach(async () => {
  disk.before = null
  vi.useRealTimers()
  await history.close()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

const own = (/** @type {string[]} */ ...parts) => join(root, '.spacelink', ...parts)
const textFile = (/** @type {string | Buffer} */ text) => own('history', 'texts', hashOf(text).slice(0, 2), `${hashOf(text)}.gz`)
/** @param {string} path @param {string | Buffer} text */
async function put(path, text) {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const save = (/** @type {string} */ path, /** @type {string | Buffer} */ text, /** @type {any} */ by = ME, /** @type {string | undefined} */ base = undefined) =>
  store.write(path, Buffer.from(text), base === undefined ? undefined : hashOf(base), by)
/** Suggest a text for a note. @param {string} path @param {string} text @param {any} [by] */
async function suggest(path, text, by = AI) {
  const { suggested } = await save(path, text, by)
  if (!suggested) throw new Error('nothing was suggested')
  return suggested.proposal
}
/** @param {string} id @param {boolean} [edited] */
const accepting = (id, edited = false) => ({ actor: HELPER, session: 'one', accepts: { proposal: id, by: OWNER, edited } })
const list = async (/** @type {any} */ query = {}) => (await history.proposals.list(query, EVERY)).proposals
const entries = async () => (await history.list({}, EVERY)).entries
/** The files of the suggestions. */
const files = async () => (await readdir(own('proposals')).catch(() => [])).filter((name) => name !== '.gitignore').sort()

/** Put a suggestion there as another PC does. @param {any} said @param {any} [settled] @param {string[]} [texts] */
async function fromAnotherPc(said, settled, texts = []) {
  await mkdir(own('proposals'), { recursive: true })
  for (const text of texts) {
    await mkdir(dirname(textFile(text)), { recursive: true })
    await writeFile(textFile(text), gzipSync(text))
  }
  await writeFile(own('proposals', `${said.id}.json`), JSON.stringify(said))
  if (settled !== undefined) await writeFile(own('proposals', `${said.id}.settled.json`), typeof settled === 'string' ? settled : JSON.stringify(settled))
}
const idAt = (/** @type {number} */ time, random = '0000abcd') => `${time.toString(36).padStart(9, '0')}-${random}`
/** @param {any} [more] @param {number} [time] */
const said = (more = {}, time = Date.now() - 1000) => ({
  id: idAt(time), time, action: 'create', path: 'New.md', after: hashOf('theirs'), actor: OTHER, session: 'none', ...more,
})

describe('a change that is only suggested', () => {
  it('is kept with both texts, and nothing else is made', async () => {
    await put('Work/Plan.md', 'one')
    const edit = await suggest('Work/Plan.md', 'two')
    const create = await suggest('Fresh/Deep/New.md', 'new')
    const { suggested: remove } = await store.remove('Work/Plan.md', undefined, AI)
    const { suggested: move } = await store.rename('Work/Plan.md', 'Else/Plan.md', AI)
    expect([edit, create, remove?.proposal, move?.proposal]).toMatchObject([
      { action: 'edit', path: 'Work/Plan.md', base: hashOf('one'), after: hashOf('two'), actor: HELPER, session: 'one', state: 'waiting' },
      { action: 'create', path: 'Fresh/Deep/New.md', after: hashOf('new') },
      { action: 'remove', path: 'Work/Plan.md', base: hashOf('one') },
      { action: 'rename', path: 'Else/Plan.md', from: 'Work/Plan.md', base: hashOf('one') },
    ])
    expect(Object.keys(JSON.parse(await readFile(own('proposals', `${edit.id}.json`), 'utf8')))).toEqual([
      'id', 'time', 'action', 'path', 'base', 'after', 'actor', 'session',
    ])
    expect([create.base, remove?.proposal.after, move?.proposal.after]).toEqual([undefined, undefined, undefined])
    expect([(await readdir(root)).sort(), await readdir(join(root, 'Work')), await readFile(join(root, 'Work/Plan.md'), 'utf8')]).toEqual([
      ['.spacelink', 'Work'], ['Plan.md'], 'one',
    ])
    expect(await entries()).toEqual([])
    expect((await history.proposals.text(edit.id, 'base'))?.body?.toString()).toBe('one')
    expect((await history.proposals.text(edit.id, 'after'))?.body?.toString()).toBe('two')
    if (process.platform !== 'win32') {
      const modes = [own('proposals'), own('proposals', `${edit.id}.json`)].map(async (file) => (await stat(file)).mode & 0o777)
      expect(await Promise.all(modes)).toEqual([0o700, 0o600])
    }
    expect(await readFile(own('proposals', '.gitignore'), 'utf8')).toBe('*\n')
  })

  it('is one however often it is sent, also ten times at once, until it is settled', async () => {
    await put('Plan.md', 'one')
    const sent = await Promise.all(Array.from({ length: 10 }, (_, at) => save(at % 2 ? 'Plan.md' : 'New.md', 'two', AI)))
    expect(sent.filter(({ suggested }) => suggested?.isNew)).toHaveLength(2)
    expect(await list()).toHaveLength(2)
    const again = await suggest('Plan.md', 'two')
    expect(sent.map(({ suggested }) => suggested?.proposal.id)).toContain(again.id)
    // Somebody else's is another one, and so is one on another text.
    expect((await suggest('Plan.md', 'two', { ...AI, actor: OTHER })).id).not.toBe(again.id)
    await history.proposals.settle(again.id, REJECTED)
    expect((await suggest('Plan.md', 'two')).id).not.toBe(again.id)
  })

  it('may wait 200 times for one AI, and not once more', async () => {
    const now = Date.now()
    for (let at = 0; at < 199; at += 1) await fromAnotherPc(said({ path: `${at}.md`, actor: HELPER }, now - 5000 + at))
    const names = ['A.md', 'B.md']
    const sent = await Promise.allSettled(names.map((name) => suggest(name, name)))
    const kept = sent.findIndex(({ status }) => status === 'fulfilled')
    expect(sent[1 - kept]).toMatchObject({
      status: 'rejected',
      reason: { status: 423, message: 'Helper has 200 changes waiting for approval already. Nothing was kept. Ask the user to look at them first.' },
    })
    // The same again is no new one, and another AI has its own.
    expect((await suggest(names[kept], names[kept])).path).toBe(names[kept])
    expect(existsSync(textFile(names[1 - kept]))).toBe(false)
    await suggest(names[1 - kept], names[1 - kept], { ...AI, actor: OTHER })
  })

  it('is refused as the change itself would be', async () => {
    await put('Plan.md', 'one')
    await put('Film.mp4', Buffer.alloc(MAX_KEPT_BYTES + 1))
    await expect(save('Plan.md', 'two', AI, 'older')).rejects.toMatchObject({ status: 409, currentHash: hashOf('one') })
    await expect(save('Plan.md/New.md', 'two', AI)).rejects.toMatchObject({
      status: 400, message: '"Plan.md/New.md" cannot be created: a file sits where one of its folders would be.',
    })
    await expect(store.rename('Plan.md', 'Film.mp4/Plan.md', AI)).rejects.toMatchObject({ status: 400 })
    await expect(store.rename('Plan.md', 'Film.mp4', AI)).rejects.toMatchObject({ status: 409 })
    await expect(store.remove('Gone.md', undefined, AI)).rejects.toMatchObject({ status: 404 })
    expect(await save('Plan.md', 'one', AI)).not.toHaveProperty('suggested')
    const tooBig = { status: 413, message: '"Film.mp4" is too big to keep a copy of, so an AI cannot change it.' }
    await expect(save('Film.mp4', 'short', AI)).rejects.toMatchObject(tooBig)
    await expect(store.remove('Film.mp4', undefined, AI)).rejects.toMatchObject(tooBig)
    expect(await list()).toEqual([])
    // A rename keeps no text, and says of any file which it was.
    const { suggested } = await store.rename('Film.mp4', 'Old film.mp4', AI)
    expect(suggested).toMatchObject({ isNew: true, proposal: { base: hashOf(Buffer.alloc(MAX_KEPT_BYTES + 1)) } })
    expect(existsSync(textFile(Buffer.alloc(MAX_KEPT_BYTES + 1)))).toBe(false)
  })

  it.each([
    ['its text', (/** @type {string} */ what, /** @type {string} */ path) => what === 'writeFile' && path.includes('texts')],
    ['the suggestion', (/** @type {string} */ what, /** @type {string} */ path) => what === 'rename' && path.includes('proposals')],
  ])('is refused when the disk does not take %s, and nothing is left of it', async (_name, fails) => {
    disk.before = (what, path) => {
      if (fails(what, path)) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    }
    await expect(suggest('New.md', 'new')).rejects.toMatchObject({
      status: 503, message: 'The suggestion could not be kept, and nothing was changed.',
    })
    disk.before = null
    expect(await files()).toEqual([])
    expect((await suggest('New.md', 'new')).state).toBe('waiting')
  })

  it('is refused in a folder that is a link, as the change would be', async () => {
    await mkdir(join(root, 'Work'))
    await symlink(join(root, 'Work'), join(root, 'Linked'), 'junction')
    await symlink(join(root, 'Nowhere'), join(root, 'Broken'), 'junction')
    for (const by of [AI, ME]) await expect(save('Linked/Note.md', 'text', by)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/goes through a link/) })
    await expect(save('Broken/Note.md', 'text', AI)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/a file sits where/) })
  })

  it('is not written through a link', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'spacelink-elsewhere-'))
    await mkdir(own())
    await symlink(elsewhere, own('proposals'))
    await expect(suggest('New.md', 'new')).rejects.toMatchObject({ status: 503 })
    expect(await readdir(elsewhere)).toEqual([])
    expect(await list()).toEqual([])
    await rm(elsewhere, { recursive: true })
  })

  it('is taken back when it was kept after its AI had been told that it was not', async () => {
    await suggest('First.md', 'first')
    /** @type {() => void} */
    let go = () => {}
    const answers = new Promise((done) => (go = () => done(undefined)))
    let asked = false
    disk.before = (what, path) => {
      if (what !== 'rename' || !path.includes('proposals')) return
      asked = true
      return answers
    }
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const refused = expect(save('New.md', 'new', AI)).rejects.toMatchObject({ status: 503 })
    while (!asked) await new Promise((done) => setImmediate(done))
    vi.advanceTimersByTime(10_000)
    await refused
    vi.useRealTimers()
    go()
    await vi.waitFor(async () => expect((await list()).find(({ path }) => path === 'New.md')).toMatchObject({ result: 'withdrawn', by: HELPER }))
  })
})

describe('accepting one', () => {
  it('makes one entry, of the AI and approved by the person', async () => {
    await put('Plan.md', 'one')
    const [first, second] = [await suggest('Plan.md', 'two'), await suggest('Plan.md', 'three')]
    const made = await save('Plan.md', 'two', accepting(first.id), 'one')
    expect(made).toMatchObject({ changed: true, accepted: { id: first.id, state: 'settled', result: 'accepted', by: OWNER, entry: made.entry?.id } })
    await save('Plan.md', 'three, by hand', accepting(second.id, true), 'two')
    expect(await entries()).toMatchObject([
      { action: 'edit', actor: HELPER, session: 'one', proposal: second.id, approvedBy: OWNER, edited: true },
      { action: 'edit', actor: HELPER, proposal: first.id, approvedBy: OWNER, after: hashOf('two') },
    ])
    expect((await entries())[1]).not.toHaveProperty('edited')
    // The answer was lost, and the app asks again: it is as it would be.
    expect(await save('Plan.md', 'three, by hand', accepting(second.id, true), 'two')).toMatchObject({ changed: false })
    await expect(save('Plan.md', 'two', accepting(first.id), 'three, by hand')).rejects.toMatchObject({
      status: 409, message: 'That suggestion was already accepted.',
    })
    expect(await entries()).toHaveLength(2)
  })

  it('leaves it waiting when the note was changed since', async () => {
    await put('Plan.md', 'one')
    const { id } = await suggest('Plan.md', 'two')
    await save('Plan.md', 'by hand')
    await expect(save('Plan.md', 'two', accepting(id), 'one')).rejects.toMatchObject({ status: 409, currentHash: hashOf('by hand') })
    expect(await list({ state: 'waiting' })).toMatchObject([{ id }])
  })

  it('settles it without an entry when the note says so already', async () => {
    await put('Plan.md', 'one')
    const [edit, remove] = [await suggest('Plan.md', 'two'), (await store.remove('Plan.md', undefined, AI)).suggested?.proposal]
    await put('Plan.md', 'two')
    expect(await save('Plan.md', 'two', accepting(edit.id), 'one')).toMatchObject({ changed: false, accepted: { id: edit.id, result: 'accepted' } })
    await rm(join(root, 'Plan.md'))
    expect(await store.remove('Plan.md', hashOf('one'), accepting(remove?.id ?? ''))).toMatchObject({ changed: false, accepted: { id: remove?.id } })
    expect((await list()).map(({ result, entry }) => [result, entry])).toEqual([['accepted', undefined], ['accepted', undefined]])
    expect((await entries()).filter(({ proposal }) => proposal)).toEqual([])
  })

  it('may be asked again for a deletion and a rename whose answer was lost, and no more once the file is back', async () => {
    await put('A.md', 'a')
    await put('B.md', 'b')
    const remove = (await store.remove('A.md', undefined, AI)).suggested?.proposal.id ?? ''
    const move = (await store.rename('B.md', 'C.md', AI)).suggested?.proposal.id ?? ''
    for (const changed of [true, false]) {
      expect(await store.remove('A.md', hashOf('a'), accepting(remove))).toMatchObject({ changed })
      expect(await store.rename('B.md', 'C.md', accepting(move))).toMatchObject({ changed })
    }
    expect(await entries()).toHaveLength(2)
    await put('A.md', 'a')
    await put('B.md', 'b')
    const already = { status: 409, message: 'That suggestion was already accepted.' }
    await expect(store.remove('A.md', hashOf('a'), accepting(remove))).rejects.toMatchObject(already)
    await expect(store.rename('B.md', 'C.md', accepting(move))).rejects.toMatchObject(already)
  })

  it.each([
    ['save', () => save('Plan.md', 'two', accepting(waiting.edit), 'one'), 'edit'],
    ['deletion', () => store.remove('Plan.md', undefined, accepting(waiting.remove)), 'remove'],
    ['rename', () => store.rename('Plan.md', 'New.md', accepting(waiting.rename)), 'rename'],
  ])('leaves it waiting when the %s cannot be made', async (_name, accept, action) => {
    await put('Plan.md', 'one')
    waiting = {
      edit: (await suggest('Plan.md', 'two')).id,
      remove: (await store.remove('Plan.md', undefined, AI)).suggested?.proposal.id ?? '',
      rename: (await store.rename('Plan.md', 'New.md', AI)).suggested?.proposal.id ?? '',
    }
    let settled = 0
    disk.before = async (what, path, other) => {
      const isNote = [path, String(other)].includes(join(root, 'Plan.md'))
      if (!isNote || !['rename', 'rm'].includes(what)) return
      settled = (await files()).filter((name) => name.endsWith('.settled.json')).length
      throw Object.assign(new Error('no'), { code: 'EACCES' })
    }
    await expect(accept()).rejects.toBeInstanceOf(Error)
    disk.before = null
    expect(settled, 'settled before the note is touched').toBe(1)
    expect(await list({ state: 'waiting' })).toHaveLength(3)
    expect((await entries()).filter(({ proposal }) => proposal)).toEqual([])
    expect(await accept()).toMatchObject({ changed: true, accepted: { action } })
  })
  let waiting = { edit: '', remove: '', rename: '' }

  it('takes a note that cannot be seen just now for no note that is gone', async () => {
    await put('Work/Plan.md', 'one')
    const id = (await store.remove('Work/Plan.md', undefined, AI)).suggested?.proposal.id ?? ''
    disk.before = (what, path) => {
      if (what === 'stat' && path.endsWith('Plan.md')) throw Object.assign(new Error('no'), { code: 'EACCES' })
    }
    await expect(store.remove('Work/Plan.md', undefined, accepting(id))).rejects.toMatchObject({ status: 404 })
    disk.before = null
    expect(await list({ state: 'waiting' })).toMatchObject([{ id }])
  })

  it('leaves it waiting too when the save cannot be made and the history cannot be written', async () => {
    await put('Plan.md', 'one')
    const { id } = await suggest('Plan.md', 'two')
    disk.before = (what, path, other) => {
      const isLog = what === 'open' && path.endsWith('.ndjson')
      if (isLog || (what === 'rename' && String(other) === join(root, 'Plan.md'))) throw Object.assign(new Error('no'), { code: 'EACCES' })
    }
    await expect(save('Plan.md', 'two', accepting(id), 'one')).rejects.toBeInstanceOf(Error)
    disk.before = null
    expect(await list({ state: 'waiting' })).toMatchObject([{ id }])
  })

  it('changes nothing when it cannot be settled', async () => {
    await put('Plan.md', 'one')
    const { id } = await suggest('Plan.md', 'two')
    disk.before = (_what, path) => {
      if (/proposals[\\/]\.tmp-/.test(path)) throw Object.assign(new Error('no'), { code: 'EROFS' })
    }
    await expect(save('Plan.md', 'two', accepting(id), 'one')).rejects.toMatchObject({
      status: 503, message: 'The suggestion could not be settled, and nothing was changed. (EROFS)',
    })
    disk.before = null
    expect(await readFile(join(root, 'Plan.md'), 'utf8')).toBe('one')
    expect((await entries()).filter(({ proposal }) => proposal)).toEqual([])
    expect(await list({ state: 'waiting' })).toHaveLength(1)
  })
})

describe('settling one', () => {
  it.each([['with links', false], ['on a disk that knows none', true]])('is done by exactly one of many, %s', async (_name, noLinks) => {
    if (noLinks) {
      disk.before = (what) => {
        if (what === 'link') throw Object.assign(new Error('not supported'), { code: 'EPERM' })
      }
    }
    for (let turn = 0; turn < 10; turn += 1) {
      const { id } = await suggest(`${turn}.md`, 'text')
      const answers = await Promise.all(
        Array.from({ length: 8 }, (_, at) => history.proposals.settle(id, at % 2 ? { result: 'withdrawn', by: HELPER } : { ...REJECTED, reason: `${at}` })),
      )
      const winners = answers.filter((answer) => answer && !answer.already)
      expect(winners).toHaveLength(1)
      for (const answer of answers) expect(answer?.proposal).toEqual(winners[0]?.proposal)
      expect(await history.proposals.find(id)).toEqual(winners[0]?.proposal)
    }
    expect((await files()).filter((name) => name.startsWith('.tmp-'))).toEqual([])
  })

  it('knows of somebody who was sooner by a moment', async () => {
    const { id } = await suggest('Plan.md', 'two')
    const file = own('proposals', `${id}.settled.json`)
    let uses = 0
    disk.before = async (what, path, other) => {
      if (path !== file && other !== file) return
      uses += 1
      if (uses !== 2) return
      await writeFile(file, JSON.stringify({ result: 'withdrawn', time: Date.now(), by: HELPER }))
    }
    expect(await history.proposals.settle(id, REJECTED)).toMatchObject({ already: true, proposal: { result: 'withdrawn' } })
  })

  it('says why, and by whom', async () => {
    const { id } = await suggest('New.md', 'new')
    await history.proposals.settle(id, { ...REJECTED, reason: 'Keep the old dates.' })
    expect(Object.keys(JSON.parse(await readFile(own('proposals', `${id}.settled.json`), 'utf8')))).toEqual(['result', 'time', 'by', 'reason'])
    expect(await list({ state: 'settled' })).toMatchObject([{ id, result: 'rejected', reason: 'Keep the old dates.', by: OWNER, state: 'settled' }])
    expect(await history.proposals.settle('0mk3x9r00-11ffab09', REJECTED)).toBeNull()
  })
})

describe('what another PC put there', () => {
  it('is what the list says from then on, also in the place of what this one was told', async () => {
    const { id } = await suggest('Plan.md', 'two')
    await history.proposals.settle(id, { ...REJECTED, reason: 'No' })
    expect(await list()).toMatchObject([{ id, result: 'rejected', reason: 'No' }])
    // Decided on two PCs at once: the sync program keeps one of the files.
    const theirs = { result: 'withdrawn', time: Date.now(), by: HELPER }
    await writeFile(own('proposals', `${id}.settled.json`), JSON.stringify(theirs))
    const [listed] = await list()
    expect(listed).toMatchObject({ id, result: 'withdrawn', by: HELPER })
    expect(listed).toEqual(await history.proposals.find(id))
  })

  it('is listed when it can be read, and costs only itself when not', async () => {
    const good = said({}, Date.now() - 9000)
    await fromAnotherPc(good, undefined, ['theirs'])
    const bad = [
      said({ action: 'erase' }), said({ path: '../Out.md' }), said({ path: '/etc/passwd' }), said({ path: 'a//b.md' }), said({ after: 'x' }), said({ after: undefined }),
      said({ base: hashOf('b') }), said({ action: 'rename', after: undefined }), said({ action: 'rename', from: 'Old.md', after: undefined }), said({ from: 'Old.md' }), said({ actor: 'me' }), said({ time: 'now' }),
    ]
    for (const [at, one] of bad.entries()) await fromAnotherPc({ ...one, id: idAt(Date.now() - 8000 + at) })
    await writeFile(own('proposals', `${idAt(5)}.json`), JSON.stringify(said()))
    await writeFile(own('proposals', `${idAt(6)}.json`), '')
    await writeFile(own('proposals', `${good.id} (conflict).json`), JSON.stringify(good))
    await mkdir(own('proposals', `${idAt(7)}.json`))
    expect(await list()).toEqual([{ ...good, state: 'waiting' }])
    // Seen at the next question, whoever settled it.
    await writeFile(own('proposals', `${good.id}.settled.json`), JSON.stringify({ result: 'rejected', time: Date.now(), by: OWNER, more: 1 }))
    expect(await list()).toMatchObject([{ id: good.id, state: 'settled', result: 'rejected', by: OWNER }])
  })

  it('does not wait any more when somebody settled it and nobody can read how', async () => {
    const one = said()
    await fromAnotherPc(one, '{"result":"acc', ['theirs'])
    expect(await list()).toEqual([])
    expect(await history.proposals.settle(one.id, REJECTED)).toBeNull()
    await expect(save('New.md', 'theirs', accepting(one.id))).rejects.toMatchObject({ status: 404, message: 'There is no such suggestion.' })
    expect((await history.proposals.texts()).waiting).toEqual(new Set([hashOf('theirs')]))
  })
})

describe('the texts', () => {
  const old = async (/** @type {string} */ text) => {
    const then = new Date(Date.now() - 10 * DAY)
    await utimes(textFile(text), then, then)
  }

  it('stay for as long as a suggestion waits, on whichever PC it was made, and with one that was settled', async () => {
    await history.catchUp()
    await suggest('New.md', 'ours')
    await fromAnotherPc(said({}, Date.now() - 400 * DAY), undefined, ['theirs'])
    await fromAnotherPc(
      said({ after: hashOf('settled'), path: 'S.md', id: idAt(Date.now() - 20 * DAY) }),
      { result: 'rejected', time: Date.now() - 20 * DAY, by: OWNER },
      ['settled', 'nobody names this'],
    )
    for (const text of ['ours', 'theirs', 'settled', 'nobody names this']) await old(text)
    await history.sweep()
    expect(['ours', 'theirs', 'settled', 'nobody names this'].map((text) => existsSync(textFile(text)))).toEqual([true, true, true, false])
    expect(await list()).toHaveLength(3)
  })

  it('stay, all of them, while one suggestion cannot be read, and its note is not erased', async () => {
    await history.catchUp()
    const one = said()
    await fromAnotherPc(one, undefined, ['theirs', 'nobody names this'])
    for (const text of ['theirs', 'nobody names this']) await old(text)
    disk.before = (what, path) => {
      if (what === 'readFile' && path.includes(one.id)) throw Object.assign(new Error('busy'), { code: 'EMFILE' })
    }
    await suggest('Plan.md', 'ours')
    await history.sweep()
    expect(['theirs', 'nobody names this'].map((text) => existsSync(textFile(text)))).toEqual([true, true])
    expect(await list(), 'it costs only itself').toMatchObject([{ path: 'Plan.md' }])
    await expect(history.proposals.find(one.id)).rejects.toMatchObject({ status: 503, message: 'The suggestions could not be read. (EMFILE)' })
    await expect(store.forget('New.md', ME)).rejects.toMatchObject({ status: 503 })
    expect(await entries()).toEqual([])
    disk.before = null
    expect((await list()).map(({ id }) => id)).toContain(one.id)
    await history.sweep()
    expect(['theirs', 'nobody names this'].map((text) => existsSync(textFile(text)))).toEqual([true, false])
  })

  it('of one that waits do not make room for others, however little there is; of a settled one they do', async () => {
    await history.close()
    history = createHistory(root, { device: 'aaaaaaaa', store, megabytes: 0.1 })
    store.history = history
    await history.catchUp()
    const long = () => Array.from({ length: 40_000 }, () => Math.random().toString(36)).join('').slice(0, 300_000)
    const [waits, settled] = [long(), long()]
    const time = Date.now() - 20 * DAY
    await fromAnotherPc(said({ after: hashOf(waits) }, time), undefined, [waits])
    await fromAnotherPc(said({ after: hashOf(settled), path: 'S.md' }, time + 1), { result: 'rejected', time: time + 2, by: OWNER }, [settled])
    for (const text of [waits, settled]) await old(text)
    await history.sweep()
    expect([waits, settled].map((text) => existsSync(textFile(text)))).toEqual([true, false])
    expect(await list()).toHaveLength(2)
  })

  it('go with a suggestion 30 days after it was settled', async () => {
    await history.catchUp()
    const one = said({}, Date.now() - 50 * DAY)
    await fromAnotherPc(one, { result: 'rejected', time: Date.now() - 31 * DAY, by: OWNER }, ['theirs'])
    // Nobody can read this one, so the time of its file counts.
    await fromAnotherPc(said({ path: 'X.md', after: hashOf('x') }, Date.now() - 49 * DAY), '{')
    await fromAnotherPc(said({ path: 'Y.md', after: hashOf('y') }, Date.now() - 48 * DAY), '{')
    const then = new Date(Date.now() - 31 * DAY)
    const [, unread] = (await files()).filter((name) => name.endsWith('.settled.json'))
    await utimes(own('proposals', unread), then, then)
    await writeFile(own('proposals', '.tmp-left'), '')
    await utimes(own('proposals', '.tmp-left'), then, then)
    await old('theirs')
    /** @type {string[]} */
    const gone = []
    disk.before = (what, path) => void (what === 'unlink' && path.includes(one.id) && gone.push(path))
    await history.sweep()
    disk.before = null
    expect(gone.map((path) => path.endsWith('.settled.json')), 'or it would wait again after a crash').toEqual([false, true])
    expect(await files()).toHaveLength(2)
    expect(existsSync(textFile('theirs'))).toBe(false)
  })
})

describe('why something is suggested', () => {
  const WHY = { why: 'It is due in June.', task: 'Tasks/Rent.md' }

  it('is kept with it, after the session, and is that of the first when it is made again', async () => {
    const { id } = await suggest('Plan.md', 'one', { ...AI, ...WHY })
    expect(await suggest('Plan.md', 'one', { ...AI, why: 'Another.' })).toMatchObject({ id, ...WHY })
    const [name] = await files()
    const kept = JSON.parse(await readFile(own('proposals', name), 'utf8'))
    expect(Object.keys(kept).slice(-3)).toEqual(['session', 'why', 'task'])
    expect(await list()).toMatchObject([WHY])
  })

  it('names no task whose history was erased, in the files as well', async () => {
    const { id } = await suggest('Plan.md', 'one', { ...AI, ...WHY })
    const other = await suggest('Other.md', 'one', { ...AI, ...WHY, task: 'Tasks/Other.md' })
    await history.proposals.settle(other.id, REJECTED)
    const before = JSON.stringify(await list())
    const size = (await stat(own('proposals', `${id}.json`))).size
    await store.forget('Tasks/Rent.md', ME)
    expect(await list()).toEqual(JSON.parse(before, (_, value) => (value?.task === WHY.task ? { ...value, task: undefined } : value)))
    const file = await readFile(own('proposals', `${id}.json`), 'utf8')
    expect(file).not.toContain(WHY.task)
    expect(JSON.parse(file)).toMatchObject({ id, why: WHY.why })
    expect(file).toHaveLength(size)
    expect(await list({ state: 'waiting' })).toMatchObject([{ id }])
    // Made since, for a new task of that name.
    expect(await suggest('Third.md', 'one', { ...AI, ...WHY })).toMatchObject(WHY)
    expect((await list()).filter(({ task }) => task === WHY.task)).toHaveLength(1)
  })

  it('names none either when it comes from another PC afterwards', async () => {
    const time = Date.now() - 1000
    await store.forget('Tasks/Rent.md', ME)
    await fromAnotherPc(said({ ...WHY }, time), undefined, ['theirs'])
    const [one] = await list()
    expect(one).toMatchObject({ state: 'waiting', why: WHY.why })
    expect(one).not.toHaveProperty('task')
    expect(await history.proposals.find(idAt(time))).not.toHaveProperty('task')
  })
})

describe('erasing the history of a note', () => {
  it('turns down what waits about it, with its texts, and tells why', async () => {
    await put('Plan.md', 'one')
    await put('Other.md', 'other')
    const { id } = await suggest('Plan.md', 'secret')
    await suggest('Plan.md', 'shared')
    await suggest('Other.md', 'shared')
    const { suggested } = await store.rename('Other.md', 'Plan 2.md', AI)
    await store.rename('Plan.md', 'Plan 2.md', ME)
    await store.forget('Plan 2.md', ME)
    expect(settledUnasked.map(({ path }) => path).sort()).toEqual(['Plan 2.md', 'Plan.md', 'Plan.md'])
    expect(await history.proposals.find(id)).toMatchObject({ state: 'settled', result: 'rejected', by: OWNER, reason: ERASED })
    expect(await history.proposals.find(suggested?.proposal.id ?? '')).toMatchObject({ reason: ERASED })
    expect((await history.proposals.text(id, 'after'))?.body).toBeNull()
    expect([existsSync(textFile('secret')), existsSync(textFile('shared'))]).toEqual([false, true])
    expect(await list({ state: 'waiting' })).toMatchObject([{ path: 'Other.md' }])
    // One made since is one like any other.
    expect((await history.proposals.text((await suggest('Plan 2.md', 'later')).id, 'after'))?.body?.toString()).toBe('later')
  })

  it('counts for what was settled before, and for what comes from another PC afterwards', async () => {
    await history.catchUp()
    await put('New.md', 'one')
    const { id } = await suggest('New.md', 'before')
    await history.proposals.settle(id, REJECTED)
    await new Promise((done) => setTimeout(done, 5))
    const time = Date.now() - 1000
    await store.forget('New.md', ME)
    expect(await list()).toEqual([])
    expect(await history.proposals.settle(id, REJECTED)).toBeNull()
    await fromAnotherPc(said({}, time), undefined, ['theirs'])
    expect(await list()).toEqual([])
    // Settled at the next sweep: the line that erased it is not kept for ever.
    await history.sweep()
    expect(settledUnasked).toMatchObject([{ id: idAt(time), result: 'rejected', reason: ERASED }])
    expect(await list({ state: 'waiting' })).toEqual([])
  })

  it('leaves what waits about another note alone that once had its name, and is hidden from whoever erases', async () => {
    const may = (/** @type {string} */ path) => !path.startsWith('Hidden/')
    const theirs = async () => (await history.proposals.list({}, EVERY, may)).proposals.map(({ id }) => id)
    await put('Plan.md', 'one')
    const hidden = await suggest('Plan.md', 'secret')
    expect(await history.proposals.isOpen(hidden, may)).toBe(true)
    await store.rename('Plan.md', 'Hidden/Plan.md', ME)
    expect([await theirs(), await history.proposals.isOpen(hidden, may)]).toEqual([[], false])
    await save('Plan.md', 'another')
    const { id } = await suggest('Plan.md', 'better')
    expect(await theirs()).toEqual([id])
    await store.forget('Plan.md', ME, may, true)
    expect(await history.proposals.find(id)).toMatchObject({ state: 'settled', reason: ERASED })
    expect(await history.proposals.find(hidden.id)).toMatchObject({ state: 'waiting' })
    expect((await history.proposals.text(hidden.id, 'after'))?.body?.toString()).toBe('secret')
    expect(existsSync(textFile('better'))).toBe(false)
    expect((await list({ state: 'waiting' })).map((one) => one.id)).toEqual([hidden.id])
  })

  it('reaches one from a PC whose clock is ahead', async () => {
    await fromAnotherPc(said({}, Date.now() + 3 * 60_000), undefined, ['theirs'])
    await store.forget('New.md', ME)
    expect(await list()).toMatchObject([{ state: 'settled', reason: ERASED }])
    expect(existsSync(textFile('theirs'))).toBe(false)
  })
})
