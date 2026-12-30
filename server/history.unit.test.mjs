// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setImmediate as nextTurn, setTimeout as pause } from 'node:timers/promises'
import { gunzipSync, gzipSync } from 'node:zlib'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createHistory } from './history.mjs'
import { MAX_KEPT_BYTES, hashOf } from './vaultStore.mjs'

/**
 * What the disk is made to do: called before every use of `node:fs/promises`,
 * it may throw, or wait. These tests also run as root, who may write anywhere.
 */
const disk = vi.hoisted(() => ({
  /** @type {((what: string, path: string, other?: unknown, options?: any) => unknown) | null} */
  before: null,
}))
vi.mock('node:fs/promises', async (original) => {
  const real = /** @type {Record<string, any>} */ (await original())
  const names = ['appendFile', 'writeFile', 'mkdir', 'rename', 'utimes', 'unlink', 'readFile', 'readdir', 'stat', 'lstat', 'open']
  const faked = Object.fromEntries(
    names.map((name) => [
      name,
      async (/** @type {any[]} */ ...args) => {
        await disk.before?.(name, String(args[0]), args[1], args[2])
        return real[name](...args)
      },
    ]),
  )
  return { ...real, ...faked }
})

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * 60 * MINUTE
const EVERY = () => true

const OWNER = { actor: { kind: 'person', id: 'owner', name: 'You', via: 'token' }, client: 'window-1' }
const OTHER_WINDOW = { ...OWNER, client: 'window-2' }
const ANNA = { actor: { kind: 'person', id: 'anna', name: 'Anna', via: 'account' }, client: 'window-1' }
const AI = { actor: { kind: 'ai', id: 'helper', name: 'Helper', via: 'key' }, session: 'one' }

/** @type {string} */
let root
/** @type {any[]} */
let opened = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'spacelink-history-'))
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
})

afterEach(async () => {
  disk.before = null
  vi.useRealTimers()
  await Promise.all(opened.map((history) => history.close()))
  opened = []
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

const kept = (/** @type {string[]} */ ...parts) => join(root, '.spacelink', 'history', ...parts)

/** @param {any} [options] @returns {any} */
function open(options = {}) {
  const history = createHistory(root, { device: 'aaaaaaaa', ...options })
  opened.push(history)
  return history
}

/** One that looks after the folder, which it has gone through. @param {any} [options] */
async function watching(options) {
  const history = open(options)
  await history.catchUp()
  return history
}

/** @param {string} path @param {string | Buffer} text */
async function put(path, text) {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}

const versionOf = (/** @type {string | Buffer} */ text) => {
  const body = Buffer.from(text)
  return { hash: hashOf(body), body, size: body.length }
}
const versionAt = (/** @type {string} */ path) => readFile(join(root, path)).then(versionOf, () => undefined)

/** A save, as the store makes it. @param {any} history @param {string} path @param {string} text @param {any} [by] */
async function save(history, path, text, by = OWNER) {
  const before = await versionAt(path)
  const token = await history.prepare({ action: before ? 'edit' : 'create', path, before, after: versionOf(text) }, by)
  await put(path, text)
  return token
}

/** @param {any} history @param {string} path @param {any} [by] */
async function remove(history, path, by = OWNER) {
  const token = await history.prepare({ action: 'remove', path, before: await versionAt(path) }, by)
  await unlink(join(root, path))
  return token
}

/** @param {any} history @param {string} from @param {string} path @param {any} [by] */
async function move(history, from, path, by = OWNER) {
  const { hash, size } = /** @type {any} */ (await versionAt(from))
  const token = await history.prepare({ action: 'rename', path, from, after: { hash, body: null, size } }, by)
  await rename(join(root, from), join(root, path))
  return token
}

/** Something done outside, and the watch that tells of it. @param {any} history @param {string} path @param {string | null} text */
async function outside(history, path, text) {
  if (text === null) await unlink(join(root, path))
  else await put(path, text)
  await history.outside({ path, after: text === null ? null : versionOf(text) })
}

/** @param {any} history @param {any} [query] */
const list = async (history, query = {}) => (await history.list(query, EVERY)).entries
const inShort = (/** @type {any} */ { actor, action, path, late, from }) =>
  `${late ? 'late ' : ''}${actor.id} ${action} ${from ? `${from} -> ` : ''}${path}`
/** Oldest first. @param {any} history @param {any} [query] */
const told = async (history, query) => (await list(history, query)).map(inShort).reverse()

/** @param {any} history @param {string} id @param {'before' | 'after'} side */
const textOf = async (history, id, side) => (await history.text(id, side))?.body?.toString() ?? null

const month = () => new Date().toISOString().slice(0, 7)

/** What the logs say, line by line. */
async function lines(device = 'aaaaaaaa') {
  const names = (await readdir(kept())).filter((name) => name.endsWith(`${device}.ndjson`)).sort()
  const all = await Promise.all(names.map((name) => readFile(kept(name), 'utf8')))
  return all.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

/** What was known when that was last written down. */
const known = async () => JSON.parse(await readFile(kept('known.aaaaaaaa.json'), 'utf8'))

/** The texts there are, unpacked. @returns {Promise<string[]>} */
async function texts() {
  const files = await readdir(kept('texts'), { recursive: true }).catch(() => [])
  const bodies = await Promise.all(files.filter((name) => name.endsWith('.gz')).map((name) => readFile(kept('texts', name))))
  return bodies.map((body) => gunzipSync(body).toString()).sort()
}

const placeOf = (/** @type {string} */ hash) => kept('texts', hash.slice(0, 2), `${hash}.gz`)

/** @param {() => unknown} condition */
async function until(condition) {
  for (let tries = 0; tries < 2000; tries += 1) {
    if (await condition()) return
    await nextTurn()
    if (tries > 200) await pause(2)
  }
  throw new Error('it never came to that')
}

/** The clocks stand still, and go when they are told to. */
function stopClocks() {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
}

/** Lets time pass, and waits until whatever is done then is done. */
function passing() {
  let ticks = 0
  disk.before = (what, path) => void (what === 'utimes' && path === kept('watch.aaaaaaaa.lock') && (ticks += 1))
  return async (/** @type {number} */ time) => {
    await vi.advanceTimersByTimeAsync(time)
    const from = ticks
    await until(async () => {
      await vi.advanceTimersByTimeAsync(5000)
      return ticks >= from + 3
    })
  }
}

/** An entry, as another program would have written it. @param {number} time @param {any} said */
const entry = (time, said) => ({
  v: 1,
  id: `${time.toString(36).padStart(9, '0')}-${(said.suffix ?? '00000001')}`,
  time,
  action: 'edit',
  path: 'A.md',
  actor: OWNER.actor,
  ...said,
  suffix: undefined,
})

const idOf = (/** @type {number} */ time) => entry(time, {}).id

/** @param {any[]} entries @param {string} [device] */
async function logged(entries, device = 'bbbbbbbb') {
  await mkdir(kept(), { recursive: true })
  for (const one of entries) {
    await appendFile(kept(`${new Date(one.time).toISOString().slice(0, 7)}.${device}.ndjson`), `\n${JSON.stringify(one)}\n`)
  }
}

/** @param {string} text @param {number} [age] */
async function textThere(text, age = 0) {
  const hash = hashOf(Buffer.from(text))
  await mkdir(dirname(placeOf(hash)), { recursive: true })
  await writeFile(placeOf(hash), gzipSync(text))
  const then = new Date(Date.now() - age)
  await utimes(placeOf(hash), then, then)
  return hash
}

describe('the files', () => {
  it('are not touched before something is asked', async () => {
    open()
    await nextTurn()
    expect(await readdir(root)).toEqual([])
  })

  it('are kept from others, and from git', async () => {
    const history = await watching()
    await save(history, 'A.md', 'a')
    expect((await stat(kept())).mode & 0o777).toBe(0o700)
    expect(await readFile(kept('.gitignore'), 'utf8')).toBe('*\n')
    for (const file of [`${month()}.aaaaaaaa.ndjson`, 'watch.aaaaaaaa.lock', 'known.aaaaaaaa.json']) {
      expect((await stat(kept(file))).mode & 0o777, file).toBe(0o600)
    }
    expect(await readFile(kept('watch.aaaaaaaa.lock'), 'utf8')).toMatch(/^[0-9a-f]{16}$/)
  })

  it('are kept from git also where another made the folder, or took that away', async () => {
    await mkdir(kept(), { recursive: true })
    const history = await watching()
    expect(await readFile(kept('.gitignore'), 'utf8')).toBe('*\n')
    await history.close()
    await writeFile(kept('.gitignore'), 'texts\n')
    await watching()
    expect(await readFile(kept('.gitignore'), 'utf8'), 'what somebody wrote there').toBe('texts\n')
  })

  it('are never written through a link', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'spacelink-elsewhere-'))
    await symlink(elsewhere, join(root, '.spacelink'))
    const history = await watching()
    expect((await save(history, 'A.md', 'a')).entry).toBeNull()
    await expect(save(history, 'A.md', 'b', AI)).rejects.toMatchObject({ status: 503, message: expect.stringContaining('(ENOTDIR)') })
    expect(await list(history)).toEqual([])
    expect(await readdir(elsewhere)).toEqual([])
    expect(history.working()).toMatchObject({ working: false, problem: expect.stringContaining('(ENOTDIR)') })
    await rm(elsewhere, { recursive: true })
  })

  it('take ids that sort by time also when the clock is put back', async () => {
    stopClocks()
    vi.setSystemTime(1_796_000_000_000)
    const history = open()
    for (let count = 0; count < 20; count += 1) {
      if (count === 10) vi.setSystemTime(1_795_990_000_000)
      await save(history, `${count}.md`, 'x', AI)
    }
    const ids = (await lines()).map(({ id }) => id)
    expect(ids).toEqual([...new Set(ids)].sort())
    for (const id of ids) expect(id).toMatch(/^[0-9a-z]{9}-[0-9a-f]{8}$/)
  })

  it('are found again when the clock was put back into the month before', async () => {
    stopClocks()
    vi.setSystemTime(Date.UTC(2026, 11, 1, 0, 5))
    const history = await watching()
    await save(history, 'A.md', 'one', AI)
    const { entry: typed } = await save(history, 'B.md', 'new')
    vi.setSystemTime(Date.UTC(2026, 10, 30, 23, 50))
    const { entry: second } = await save(history, 'A.md', 'two', AI)
    const { entry: third } = await save(history, 'A.md', 'one', { ...AI, undoes: [second.id] })
    expect(await textOf(history, second.id, 'after')).toBe('two')
    expect(await told(history)).toEqual(['helper create A.md', 'owner create B.md', 'helper edit A.md', 'helper edit A.md'])
    expect((await list(history)).map(({ undone }) => undone)).toEqual([false, true, false, false])
    // An entry stands in the month its id says, or it is looked for in the wrong one.
    for (const { id, time } of [typed, second, third]) expect(parseInt(id.slice(0, 9), 36)).toBe(time)
    // Whoever types goes on in one entry all the same.
    await save(history, 'B.md', 'new 1')
    await save(history, 'B.md', 'new 12')
    expect((await list(history, { path: 'B.md' })).map(({ saves }) => saves)).toEqual([2, undefined])
    expect(await history.forget('A.md', OWNER)).toBe(3)
    expect(await list(history, { path: 'A.md' })).toEqual([])
  })

  it('erase what a PC with a clock that is ahead wrote down in the next month', async () => {
    stopClocks()
    vi.setSystemTime(Date.UTC(2026, 10, 30, 23, 50))
    await put('A.md', 'theirs')
    const after = await textThere('theirs')
    await logged([entry(Date.UTC(2026, 11, 1, 0, 5), { after })])
    const history = await watching()
    expect(await list(history, { path: 'A.md' })).toHaveLength(1)
    expect(await history.forget('A.md', OWNER)).toBe(1)
    expect(await list(history, { path: 'A.md' })).toEqual([])
  })

  it('are read by both servers as the fixture says', async () => {
    const fixture = new URL('./testing/fixtures/history-log/', import.meta.url).pathname
    const expected = JSON.parse(await readFile(join(fixture, 'expected.json'), 'utf8'))
    for (const [path, text] of Object.entries(expected.files)) await put(path, text)
    await cp(join(fixture, 'history'), kept(), { recursive: true })
    const history = await watching({ days: 3650, device: expected.device })
    for (const { about, query, rules, ids } of expected.lists) {
      if (rules) continue // from step 4 on
      expect((await list(history, query)).map(({ id }) => id), about).toEqual(ids)
    }
    const undone = (await list(history)).filter((one) => one.undone).map(({ id }) => id)
    expect(undone.sort()).toEqual([...expected.undone].sort())
    for (const { about, id, side, text } of expected.texts) expect(await textOf(history, id, side), about).toBe(text)
  })
})

describe('the saves of a person', () => {
  it('are one entry, of which a crash costs at most a minute', async () => {
    stopClocks()
    await put('A.md', '0')
    const history = await watching()
    const first = await save(history, 'A.md', '1')
    expect(first.entry).toMatchObject({ action: 'edit', before: hashOf(Buffer.from('0')), after: hashOf(Buffer.from('1')) })
    /** @type {string[]} */
    const done = []
    disk.before = (what, path) => void (path.includes('.spacelink') && done.push(what))
    expect((await save(history, 'A.md', '2')).entry).toBeNull()
    expect((await save(history, 'A.md', '3')).entry).toBeNull()
    expect(done).toEqual([]) // typing costs nothing more
    disk.before = null

    const [now] = await list(history)
    expect(now).toMatchObject({ id: first.entry.id, saves: 3, after: hashOf(Buffer.from('3')) })
    expect(await textOf(history, now.id, 'after')).toBe('3')
    expect(await lines()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(MINUTE)
    await until(async () => (await lines()).length === 2)
    expect((await lines())[1]).toMatchObject({ id: first.entry.id, saves: 3, until: expect.any(Number) })
    expect(await texts()).toEqual(['0', '3'])
  })

  it.each([
    ['another window', OTHER_WINDOW, 0],
    ['another person', ANNA, 0],
    ['an AI', AI, 0],
    ['an undo', { ...OWNER, undoes: ['0mx4guqo0-40093ead'] }, 0],
    ['putting back a version', { ...OWNER, restores: '0mx4guqo0-40093ead' }, 0],
    ['the same after ten minutes', OWNER, 10 * MINUTE],
  ])('are not joined by %s', async (_name, by, wait) => {
    stopClocks()
    await put('A.md', '0')
    const history = await watching()
    await save(history, 'A.md', '1')
    await save(history, 'A.md', '2')
    vi.setSystemTime(Date.now() + wait)
    expect((await save(history, 'A.md', '3', by)).entry).toMatchObject({ before: hashOf(Buffer.from('2')) })
    // What the run had got to is on disk before what came after it.
    expect(await lines()).toMatchObject([{ action: 'edit' }, { saves: 2 }, { after: hashOf(Buffer.from('3')) }])
    expect(await texts()).toContain('2')
  })

  it('are a new entry after an hour without a pause', async () => {
    stopClocks()
    await put('A.md', '0')
    const history = await watching()
    for (let count = 1; count <= 14; count += 1) {
      await save(history, 'A.md', String(count))
      vi.setSystemTime(Date.now() + 5 * MINUTE)
    }
    expect((await list(history)).map(({ saves }) => saves ?? 1)).toEqual([2, 12])
  })

  it('are not joined to the making of the note', async () => {
    const history = await watching()
    await save(history, 'A.md', '1')
    await save(history, 'A.md', '2')
    await save(history, 'A.md', '3')
    expect(await told(history)).toEqual(['owner create A.md', 'owner edit A.md'])
  })

  it('are each written down where another process looks after the folder', async () => {
    await put('A.md', '0')
    await watching()
    const second = open()
    await save(second, 'A.md', '1')
    await save(second, 'A.md', '2')
    expect(await told(second)).toEqual(['owner edit A.md', 'owner edit A.md'])
  })

  it('that did not happen are no part of it', async () => {
    await put('A.md', '0')
    const history = await watching()
    await save(history, 'A.md', '1')
    const token = await history.prepare(
      { action: 'edit', path: 'A.md', before: versionOf('1'), after: versionOf('lost') }, OWNER)
    await history.failed(token)
    await save(history, 'A.md', '2')
    expect(await list(history)).toMatchObject([{ saves: 2, after: hashOf(Buffer.from('2')) }])
  })

  it('that did not happen are taken out also when they were just being written down', async () => {
    await put('A.md', '0')
    const history = await watching()
    await save(history, 'A.md', '1')
    const token = await history.prepare(
      { action: 'edit', path: 'A.md', before: versionOf('1'), after: versionOf('lost') }, OWNER)
    /** @type {Promise<void> | undefined} */
    let refused
    disk.before = (what) => {
      if (what === 'appendFile') refused ??= history.failed(token)
    }
    await history.flush()
    await refused
    disk.before = null
    await history.close()
    expect((await lines()).at(-1)).toMatchObject({ after: hashOf(Buffer.from('1')) })
  })

  it('are all on disk once it is closed, and what comes later is kept too', async () => {
    await put('A.md', '0')
    const history = await watching()
    await save(history, 'A.md', '1')
    await save(history, 'A.md', '2')
    await history.close()
    await history.close()
    expect((await lines()).at(-1)).toMatchObject({ saves: 2 })
    expect(existsSync(kept('watch.aaaaaaaa.lock'))).toBe(false)
    expect((await save(history, 'A.md', '3')).entry).toMatchObject({ action: 'edit' })
  })
})

describe('a change', () => {
  it('of an AI is its own entry, with its session', async () => {
    const history = await watching()
    await save(history, 'A.md', '1', AI)
    await save(history, 'A.md', '2', AI)
    await save(history, 'A.md', '3', { actor: AI.actor })
    expect((await list(history)).map(({ session }) => session)).toEqual(['none', 'one', 'one'])
  })

  it('that did not happen is not told, and the next is held against what was there', async () => {
    await put('A.md', '0')
    const history = await watching()
    const token = await history.prepare({ action: 'edit', path: 'A.md', before: versionOf('0'), after: versionOf('1') }, AI)
    await history.failed(token)
    expect(await list(history)).toEqual([])
    expect(await history.text(token.entry.id, 'before')).toBeNull()
    await save(history, 'A.md', '2', AI)
    expect(await told(history)).toEqual(['helper edit A.md'])
  })

  it('follows a note through its names', async () => {
    const history = await watching()
    await save(history, 'A.md', '1')
    await move(history, 'A.md', 'B.md')
    await save(history, 'A.md', 'another')
    await save(history, 'B.md', '2')
    expect(await told(history, { path: 'B.md' })).toEqual(['owner create A.md', 'owner rename A.md -> B.md', 'owner edit B.md'])
  })

  it('of an AI that could not be undone is refused', async () => {
    const history = await watching()
    const film = { hash: '', body: null, size: MAX_KEPT_BYTES + 1 }
    const tooBig = { status: 413, message: '"film.mp4" is too big to keep a copy of, so an AI cannot change or delete it.' }
    await expect(history.prepare({ action: 'remove', path: 'film.mp4', before: film }, AI)).rejects.toMatchObject(tooBig)
    await expect(history.prepare({ action: 'create', path: 'film.mp4', after: film }, AI)).rejects.toMatchObject(tooBig)
    await expect(
      history.prepare({ action: 'edit', path: 'A.md', before: { unreadable: 'EACCES' }, after: versionOf('1') }, AI),
    ).rejects.toMatchObject({ status: 503, message: 'The change was not saved, because its history could not be kept. (EACCES)' })
    // It keeps its name for what it is, so nothing is lost by that.
    await history.prepare({ action: 'rename', path: 'B.mp4', from: 'film.mp4', after: film }, AI)
    expect(await list(history)).toMatchObject([{ action: 'rename', noAfter: 'too-big', textKept: true }])
  })

  it('of a person to such a file is written down without its text', async () => {
    const history = await watching()
    const film = { hash: '', body: null, size: MAX_KEPT_BYTES + 1 }
    expect((await history.prepare({ action: 'remove', path: 'film.mp4', before: film }, OWNER)).entry)
      .toMatchObject({ noBefore: 'too-big', size: film.size })
    expect((await history.prepare({ action: 'edit', path: 'A.md', before: { unreadable: 'EACCES' }, after: versionOf('1') }, OWNER)).entry)
      .toMatchObject({ noBefore: 'unknown' })
    expect((await list(history)).map(({ textKept }) => textKept)).toEqual([false, false])
  })
})

describe('a power cut', () => {
  it('leaves an AI’s change with its entry and its texts, which are on the disk before the note is', async () => {
    await put('A.md', '0')
    const history = open()
    /** @type {string[]} */
    const loose = []
    /** By name: a write is made again when its folder was not there. @type {Set<string>} */
    const flushed = new Set()
    disk.before = (what, path, _, options) => {
      if (!['appendFile', 'writeFile'].includes(what) || !/texts|ndjson/.test(path)) return
      if (options?.flush) flushed.add(path)
      else loose.push(path)
    }
    await save(history, 'A.md', '1', AI)
    expect([flushed.size, loose]).toEqual([3, []])
    // Nobody waits for the disk while they type.
    await save(history, 'A.md', '2')
    expect(flushed.size).toBe(3)
  })
})

describe('a picture', () => {
  it('is kept as it is, since packing it again takes long and wins nothing', async () => {
    const history = open()
    const picture = randomBytes(200_000)
    const text = Buffer.from('a line of a long note\n'.repeat(10_000))
    for (const [path, body] of /** @type {[string, Buffer][]} */ ([['A.png', picture], ['A.md', text]])) {
      const { entry } = await history.prepare({ action: 'create', path, after: versionOf(body) }, AI)
      expect((await history.text(entry.id, 'after')).body.equals(body)).toBe(true)
    }
    expect(await readFile(placeOf(hashOf(picture)))).toEqual(gzipSync(picture, { level: 0 }))
    expect((await stat(placeOf(hashOf(text)))).size).toBeLessThan(text.length / 20)
  })
})

describe('a disk that refuses', () => {
  const refuse = (/** @type {string} */ code) => (/** @type {string} */ what, /** @type {string} */ path) => {
    if (path.includes('.spacelink') && ['appendFile', 'writeFile', 'mkdir', 'rename', 'utimes'].includes(what)) {
      throw Object.assign(new Error(code), { code })
    }
  }

  it('costs a person nothing, and an AI the change', async () => {
    await put('A.md', '0')
    const history = await watching()
    disk.before = refuse('ENOSPC')
    expect((await save(history, 'A.md', '1')).entry).toBeNull()
    expect((await save(history, 'New.md', 'n')).entry).toBeNull()
    expect((await remove(history, 'New.md')).entry).toBeNull()
    await expect(save(history, 'A.md', '2', AI)).rejects.toMatchObject({
      status: 503,
      message: 'The change was not saved, because its history could not be kept. (ENOSPC)',
    })
    expect(history.working()).toEqual({
      working: false,
      days: 90,
      problem: 'History cannot be kept (ENOSPC). Notes are saved as usual; AI changes are refused.',
    })
    expect(process.stderr.write).toHaveBeenCalledExactlyOnceWith(
      `SpaceLink: history cannot be kept for ${root} (ENOSPC). Notes are saved as usual; AI changes are refused.\n`,
    )

    // Room again: the gap is told, and everything goes on.
    disk.before = null
    await save(history, 'A.md', '2', AI)
    expect(history.working()).toEqual({ working: true, days: 90 })
    expect(await told(history)).toEqual(['late outside edit A.md', 'helper edit A.md'])
    expect((await list(history)).at(-1)).toMatchObject({ before: hashOf(Buffer.from('0')), after: hashOf(Buffer.from('1')) })
  })

  it('is asked again without a change, or a start', async () => {
    const history = await watching()
    disk.before = refuse('EROFS')
    await save(history, 'A.md', '1')
    expect(history.working().working).toBe(false)
    disk.before = null
    await until(() => history.working().working)
  })

  it('in the middle of a run loses only what the run had not written', async () => {
    await put('A.md', '0')
    const history = await watching()
    await save(history, 'A.md', '1')
    disk.before = refuse('EIO')
    for (const text of ['2', '3']) await save(history, 'A.md', text)
    await history.flush()
    disk.before = null
    await history.flush()
    expect((await lines()).at(-1)).toMatchObject({ saves: 3 })
    expect(await texts()).toEqual(['0', '3'])
  })

  it('leaves no gap in what a person typed when an AI was refused meanwhile', async () => {
    await put('A.md', '0')
    const history = await watching()
    for (const text of ['1', '2', '3']) await save(history, 'A.md', text)
    disk.before = refuse('EROFS')
    await expect(save(history, 'A.md', 'refused', AI)).rejects.toMatchObject({ status: 503 })
    disk.before = null
    await save(history, 'A.md', 'ai', AI)
    const [ai, typed] = await list(history)
    expect(typed).toMatchObject({ saves: 3, after: hashOf(Buffer.from('3')) })
    expect(ai).toMatchObject({ actor: AI.actor, before: hashOf(Buffer.from('3')) })
  })

  it('does not stop the notes when it does not answer at all', async () => {
    await put('A.md', '0')
    const history = open()
    /** @type {() => void} */
    let answer = () => {}
    const answered = new Promise((done) => (answer = () => done(undefined)))
    disk.before = (what, path) => (what === 'readFile' && path.includes('known.') ? answered : undefined)
    const began = performance.now()
    await save(history, 'A.md', '1')
    expect(performance.now() - began).toBeLessThan(3000)
    answer()
  })
})

describe('a change made outside', () => {
  it('is told once, with the text from before', async () => {
    await put('A.md', '0')
    /** @type {string[]} */
    const heard = []
    const history = await watching({ onEntry: (/** @type {any} */ one) => heard.push(inShort(one)) })
    await outside(history, 'A.md', '1')
    await outside(history, 'A.md', '1')
    await outside(history, 'New.md', 'n')
    expect(await told(history)).toEqual(['outside edit A.md', 'outside create New.md'])
    expect(heard).toEqual(await told(history))
    const [made, edited] = await list(history)
    expect(await textOf(history, edited.id, 'before')).toBe('0')
    expect(made.session).toMatch(/^out-[0-9a-f]{8}$/)
    expect(edited.session).toBe(made.session)
  })

  it('is not made of one that was saved here', async () => {
    const history = await watching()
    await save(history, 'A.md', '1')
    await history.outside({ path: 'A.md', after: versionOf('1') })
    expect(await told(history)).toEqual(['owner create A.md'])
  })

  it('is not made of one another process wrote down, though it is a change ahead', async () => {
    await put('A.md', '0')
    const history = await watching()
    const other = open()
    await save(other, 'A.md', '1', AI)
    // The next entry is there before the text it is about.
    await other.prepare({ action: 'edit', path: 'A.md', before: versionOf('1'), after: versionOf('2') }, AI)
    await history.outside({ path: 'A.md', after: versionOf('1') })
    await history.outside({ path: 'A.md', after: versionOf('2') })
    // Not only hidden from the list: nobody is told of it either.
    expect((await lines()).map(inShort)).toEqual(['helper edit A.md', 'helper edit A.md'])
  })

  it('is one when it puts back what a moment ago was there', async () => {
    const history = await watching()
    await save(history, 'A.md', '1', AI)
    await save(history, 'A.md', '2', AI)
    await outside(history, 'A.md', '1')
    expect(await told(history)).toEqual(['helper create A.md', 'helper edit A.md', 'outside edit A.md'])
  })

  it('is found by a save that comes before the watch', async () => {
    await put('A.md', '0')
    /** @type {string[]} */
    const heard = []
    const history = await watching({ onEntry: (/** @type {any} */ one) => heard.push(inShort(one)) })
    await put('A.md', 'typed elsewhere')
    await save(history, 'A.md', '2', AI)
    expect(await told(history)).toEqual(['late outside edit A.md', 'helper edit A.md'])
    expect(heard).toEqual(['late outside edit A.md'])
    expect(await texts()).toEqual(['0', '2', 'typed elsewhere'])
  })

  it('to another name is a rename', async () => {
    await put('A.md', 'a')
    const history = await watching()
    await outside(history, 'A.md', null)
    await outside(history, 'B.md', 'a')
    expect(await told(history)).toEqual(['outside rename A.md -> B.md'])
  })

  it('that takes a file away is told once it stays away', async () => {
    stopClocks()
    await put('A.md', 'a')
    await put('B.md', 'b')
    const history = await watching()
    await outside(history, 'A.md', null)
    await outside(history, 'B.md', null)
    await outside(history, 'B.md', 'b')
    expect(await list(history)).toEqual([])
    await vi.advanceTimersByTimeAsync(2100)
    await until(async () => (await lines().catch(() => [])).length > 0)
    expect(await told(history)).toEqual(['outside remove A.md'])
    expect(await textOf(history, (await list(history))[0].id, 'before')).toBe('a')
  })

  it('that empties a file a moment before it is written is not told apart', async () => {
    await put('A.md', '0')
    const history = await watching()
    await outside(history, 'A.md', '')
    await outside(history, 'A.md', '1')
    expect(await list(history)).toMatchObject([{ before: hashOf(Buffer.from('0')), after: hashOf(Buffer.from('1')) }])
    await outside(history, 'A.md', '')
    await history.flush()
    expect(await told(history)).toEqual(['outside edit A.md', 'outside edit A.md'])
  })

  it('to an attachment is told once it is whole', async () => {
    const history = await watching()
    for (const part of ['h', 'ha', 'half']) await outside(history, 'a.png', part)
    await history.flush()
    expect(await list(history)).toMatchObject([{ action: 'create', after: hashOf(Buffer.from('half')) }])
  })

  it('to an attachment that was there says that its text is not known', async () => {
    await put('a.png', 'old')
    const history = await watching()
    await outside(history, 'a.png', 'new')
    await history.flush()
    expect(await list(history)).toMatchObject([{ action: 'edit', noBefore: 'unknown', textKept: false }])
    expect((await list(history))[0]).not.toHaveProperty('before')
  })

  it('to a file too big to read is told every time', async () => {
    const history = await watching()
    const film = { hash: '', body: null, size: MAX_KEPT_BYTES + 1 }
    for (let count = 0; count < 2; count += 1) {
      await writeFile(join(root, 'film.mp4'), Buffer.alloc(film.size + count))
      await history.outside({ path: 'film.mp4', after: { ...film, size: film.size + count } })
      await history.flush()
    }
    expect(await told(history)).toEqual(['outside create film.mp4', 'outside edit film.mp4'])
    expect((await list(history))[0]).toMatchObject({ noAfter: 'too-big', size: film.size + 1 })
  })

  it('that comes and goes is not told', async () => {
    const history = await watching()
    await history.outside({ path: 'A.md.tmp', after: null })
    await history.flush()
    expect(await list(history)).toEqual([])
  })
})

describe('what changed while nobody looked', () => {
  it('is found at the next start', async () => {
    for (const name of ['Edited', 'Gone', 'Moved', 'Same']) await put(`${name}.md`, name)
    await (await watching()).close()
    expect(await texts()).toEqual(['Edited', 'Gone', 'Moved', 'Same'])
    await put('Edited.md', 'changed')
    await put('New.md', 'new')
    await unlink(join(root, 'Gone.md'))
    await rename(join(root, 'Moved.md'), join(root, 'Elsewhere.md'))

    const history = await watching()
    const found = ['late outside create New.md', 'late outside edit Edited.md', 'late outside remove Gone.md', 'late outside rename Moved.md -> Elsewhere.md']
    expect((await told(history)).sort()).toEqual(found)
    await history.close()
    expect((await told(await watching())).sort()).toEqual(found)
  })

  it('is told once of a note too big to keep', async () => {
    await put('Big.md', Buffer.alloc(MAX_KEPT_BYTES + 1, 'a'))
    await (await watching()).close()
    await put('Big.md', Buffer.alloc(MAX_KEPT_BYTES + 2, 'b'))
    for (let start = 0; start < 2; start += 1) {
      const history = await watching()
      expect(await told(history)).toEqual(['late outside edit Big.md'])
      await history.close()
    }
  })

  it('is nothing at the first', async () => {
    await put('A.md', 'a')
    const history = await watching()
    expect(await list(history)).toEqual([])
    expect(JSON.parse(await readFile(kept('known.aaaaaaaa.json'), 'utf8'))).toMatchObject({ v: 1, files: { 'A.md': hashOf(Buffer.from('a')) } })
  })

  it('is not what was saved after the last look', async () => {
    await put('A.md', '0')
    const first = await watching()
    await save(first, 'A.md', '1', AI)
    // Killed: nothing of it gets to write what it knew.
    disk.before = (what, path) => {
      if (path.includes('.spacelink') && what !== 'readFile') throw Object.assign(new Error('killed'), { code: 'EIO' })
    }
    await first.close()
    disk.before = null
    await rm(kept('watch.aaaaaaaa.lock'), { force: true })
    expect(await told(await watching())).toEqual(['helper edit A.md'])
  })

  it('is not that everything went when a drive is away', async () => {
    const vault = root
    await put('A.md', 'a')
    const history = await watching()
    await rename(vault, `${vault}-away`)
    await mkdir(vault)
    await history.catchUp({ replaced: true })
    expect(await readdir(vault)).toEqual([])
    await rm(vault, { recursive: true })
    await rename(`${vault}-away`, vault)
    await history.catchUp({ replaced: true })
    expect(await list(history)).toEqual([])
    await outside(history, 'A.md', 'b')
    expect(await list(history)).toMatchObject([{ before: hashOf(Buffer.from('a')) }])
  })

  it('never makes the folder of the vault', async () => {
    await rm(root, { recursive: true })
    const history = await watching()
    await history.outside({ path: 'A.md', after: versionOf('a') })
    await history.prepare({ action: 'create', path: 'A.md', after: versionOf('a') }, OWNER)
    expect(existsSync(root)).toBe(false)
  })

  it('leaves out what cannot be read, and what changes during the first copy', async () => {
    await put('A.md', 'a')
    await put('Bad.md', 'bad')
    const history = open()
    disk.before = async (what, path) => {
      if (what === 'readFile' && path.endsWith('Bad.md')) throw Object.assign(new Error('no'), { code: 'EACCES' })
    }
    const copied = history.catchUp()
    await save(history, 'A.md', 'b', AI)
    await copied
    disk.before = null
    await save(history, 'A.md', 'c', AI)
    expect(await told(history)).toEqual(['helper edit A.md', 'helper edit A.md'])
  })
})

describe('a drive that does not answer', () => {
  const AWAY = Object.assign(new Error('The vault cannot be reached.'), { name: 'VaultUnreachableError', status: 503 })

  it('is asked nothing by the history itself, which goes on where it was', async () => {
    stopClocks()
    for (let count = 0; count < 5; count += 1) await put(`${count}.md`, `text ${count}`)
    let asked = 0
    let answers = true
    const history = open({
      answering: async () => {
        asked += 1
        if (asked > 4) answers = false // in the middle of the first copy
        if (!answers && asked < 100) throw AWAY
      },
    })
    await history.catchUp()
    await pause(20) // for what it had begun
    /** @type {string[]} */
    const done = []
    disk.before = (what, path) => void (path.startsWith(root) && done.push(`${what} ${path}`))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(done).toEqual([])
    disk.before = null
    // It is no trouble of the history's own, which would refuse the changes of AIs.
    expect(history.working()).toEqual({ working: true, days: 90 })
    expect(existsSync(kept('known.aaaaaaaa.json'))).toBe(false)

    asked = 100
    await until(async () => {
      await vi.advanceTimersByTimeAsync(5000)
      return existsSync(kept('known.aaaaaaaa.json'))
    })
    expect(await texts()).toHaveLength(5)
    expect(await list(history)).toEqual([])
  })

  it('is let go of when another is in its place', async () => {
    await put('A.md', 'a')
    const history = open()
    // The first look at the old one never comes back.
    disk.before = (what) => (what === 'lstat' ? new Promise(() => {}) : undefined)
    void history.catchUp()
    await pause(20)
    disk.before = null
    await history.catchUp({ replaced: true })
    await outside(history, 'A.md', 'b')
    expect(await list(history)).toMatchObject([{ action: 'edit', before: hashOf(Buffer.from('a')) }])
  })
})

describe('two processes on one PC', () => {
  it('look after the folder in turn', async () => {
    stopClocks()
    await put('A.md', '0')
    const first = await watching()
    const second = await watching()
    await put('A.md', '1')
    for (const one of [first, second]) await one.outside({ path: 'A.md', after: versionOf('1') })
    expect(await told(first)).toEqual(['outside edit A.md'])

    await first.close()
    await put('A.md', '2')
    await vi.advanceTimersByTimeAsync(5000)
    await until(async () => (await lines()).length === 2)
    expect(await told(second)).toEqual(['outside edit A.md', 'late outside edit A.md'])
  })

  it('take over from one that died', async () => {
    await mkdir(kept(), { recursive: true })
    await writeFile(kept('watch.aaaaaaaa.lock'), '0123456789abcdef')
    const then = new Date(Date.now() - 16_000)
    await utimes(kept('watch.aaaaaaaa.lock'), then, then)
    await watching()
    expect(await readFile(kept('watch.aaaaaaaa.lock'), 'utf8')).not.toBe('0123456789abcdef')
  })

  it('leave it alone while the other lives, or when told not to', async () => {
    await mkdir(kept(), { recursive: true })
    await writeFile(kept('watch.aaaaaaaa.lock'), '0123456789abcdef')
    const history = await watching()
    await outside(history, 'A.md', 'a')
    expect(await list(history)).toEqual([])
    await history.close()
    expect(await readFile(kept('watch.aaaaaaaa.lock'), 'utf8')).toBe('0123456789abcdef')
    await unlink(kept('watch.aaaaaaaa.lock'))
    await watching({ recordOutside: false })
    expect(existsSync(kept('watch.aaaaaaaa.lock'))).toBe(false)
  })

  it('do not take what a person types through one for a change made outside, when an AI writes through the other', async () => {
    await put('A.md', '0')
    const first = await watching()
    await first.flush()
    const second = open({ recordOutside: false })
    await second.list({}, EVERY)
    // Entries two processes make in one millisecond stand in any order.
    const turn = () => pause(3)
    for (const text of ['1', '2', '3']) await save(first, 'A.md', text)
    await turn()
    await save(second, 'A.md', 'ai', AI)
    await turn()
    for (const text of ['4', '5']) await save(first, 'A.md', text)
    await turn()
    await save(second, 'A.md', 'ai again', AI)
    const expected = ['owner edit A.md', 'helper edit A.md', 'owner edit A.md', 'helper edit A.md']
    expect(await told(first)).toEqual(expected)
    const [last] = await list(second)
    expect(await textOf(second, last.id, 'before')).toBe('5')

    // Nobody types into the note any more: then it was somebody else.
    await put('A.md', 'elsewhere')
    await save(second, 'A.md', 'ai once more', AI)
    expect(await told(first)).toEqual([...expected, 'late outside edit A.md', 'helper edit A.md'])

    // Nor does anybody whose server was killed.
    await turn()
    await save(first, 'A.md', 'typed')
    await save(first, 'A.md', 'typed on')
    const then = new Date(Date.now() - 16_000)
    await utimes(kept('watch.aaaaaaaa.lock'), then, then)
    await put('A.md', 'elsewhere again')
    await save(second, 'A.md', 'the last', AI)
    expect((await told(second)).slice(-2)).toEqual(['late outside edit A.md', 'helper edit A.md'])
  })

  it('stop at once when a laptop slept and the other took it', async () => {
    await put('A.md', '0')
    const history = await watching()
    await save(history, 'A.md', '1')
    await save(history, 'A.md', '2')
    await writeFile(kept('watch.aaaaaaaa.lock'), 'fedcba9876543210')
    await outside(history, 'A.md', '3')
    expect(await told(history)).toEqual(['owner edit A.md'])
    expect((await lines()).at(-1)).toMatchObject({ saves: 2 })
    await history.close()
    expect(await readFile(kept('watch.aaaaaaaa.lock'), 'utf8')).toBe('fedcba9876543210')
  })
})

describe('the log', () => {
  it('loses only the lines that are damaged', async () => {
    const history = await watching()
    await save(history, 'A.md', '1', AI)
    await appendFile(kept(`${month()}.aaaaaaaa.ndjson`), '\n{"v":1,"id":"0mx4guqo0-40\n[]\nnull\n{"v":1}\n\0\0\0{"torn":')
    await save(history, 'A.md', '2', AI)
    expect(await told(history)).toEqual(['helper create A.md', 'helper edit A.md'])
    expect(await told(open())).toEqual(['helper create A.md', 'helper edit A.md'])
  })

  it('takes a line without its end for one still being written', async () => {
    const now = Date.now()
    const whole = JSON.stringify(entry(now, { after: hashOf(Buffer.from('é')) }))
    await mkdir(kept(), { recursive: true })
    await writeFile(kept(`${month()}.bbbbbbbb.ndjson`), `\n${whole.slice(0, 80)}`)
    const history = open()
    expect(await list(history)).toEqual([])
    await appendFile(kept(`${month()}.bbbbbbbb.ndjson`), `${whole.slice(80)}\n`)
    expect(await list(history)).toHaveLength(1)
  })

  it('of another PC names no file outside the texts', async () => {
    await writeFile(join(root, 'secret.gz'), gzipSync('secret'))
    await logged([entry(Date.now(), { before: '../../../../secret', after: 'zz' })])
    const history = open()
    const [{ id, textKept }] = await list(history)
    expect(textKept).toBe(false)
    expect(await textOf(history, id, 'before')).toBeNull()
  })

  it('shows one change once when another PC tells of it later', async () => {
    const now = Date.now()
    const [before, after] = [hashOf(Buffer.from('0')), hashOf(Buffer.from('1'))]
    const seen = entry(now, { before, after, actor: { kind: 'outside', id: 'outside', name: 'Outside SpaceLink' } })
    await logged([seen], 'aaaaaaaa')
    const history = open()
    expect(await told(history)).toEqual(['outside edit A.md'])
    await logged([entry(now - 2 * 60 * MINUTE, { before, after })])
    expect(await told(history)).toEqual(['owner edit A.md'])
    // Whoever was told of it may still ask.
    expect(await history.text(seen.id, 'after')).toMatchObject({ entry: { id: seen.id } })
  })

  it('is read a page at a time, and only as far as one may see', async () => {
    const history = await watching()
    for (const path of ['a.md', 'Private/b.md', 'c.md', 'd.md']) await save(history, path, path)
    const can = (/** @type {string} */ path) => !path.startsWith('Private/')
    const first = await history.list({ limit: 2 }, can)
    expect(first.entries.map(inShort)).toEqual(['owner create d.md', 'owner create c.md'])
    expect(first.next).toBe(first.entries[1].id)
    const second = await history.list({ limit: 2, before: first.next }, can)
    expect(second.entries.map(inShort)).toEqual(['owner create a.md'])
    expect(second.next).toBeNull()
  })

  it('knows what was taken back, and what of that was taken back again', async () => {
    const history = await watching()
    const { entry: first } = await save(history, 'A.md', '1', AI)
    const { entry: undo } = await save(history, 'A.md', '0', { ...OWNER, undoes: [first.id] })
    expect((await list(history)).map(({ undone }) => undone)).toEqual([false, true])
    await save(history, 'A.md', '1', { ...OWNER, undoes: [undo.id] })
    expect((await list(history)).map(({ undone }) => undone)).toEqual([false, true, false])
  })

  it('gives the text of now from the note when it kept none', async () => {
    await put('A.md', 'now')
    const one = entry(Date.now(), { after: hashOf(Buffer.from('now')) })
    await logged([one])
    const history = open()
    expect(await textOf(history, one.id, 'after')).toBe('now')
    await put('A.md', 'later')
    expect(await history.text(one.id, 'after')).toMatchObject({ entry: { id: one.id }, body: null })
    expect(await history.text('nonsense', 'after')).toBeNull()
  })

  it('does not give a text that is not what its name says', async () => {
    const hash = await textThere('right')
    await writeFile(placeOf(hash), gzipSync('wrong'))
    const one = entry(Date.now(), { before: hash })
    await logged([one])
    expect(await textOf(open(), one.id, 'before')).toBeNull()
  })
})

describe('somebody from whom a folder is hidden', () => {
  const visible = (/** @type {string} */ path) => !path.startsWith('Hidden/')
  /** @param {any} history @param {any} [query] */
  const page = (history, query = {}) => history.list(query, visible, true)

  it('is not told that something there was taken back, or by what', async () => {
    const history = await watching()
    const one = (await save(history, 'A.md', '1', AI)).entry
    const secret = (await save(history, 'Hidden/B.md', '1', AI)).entry
    // Both were taken back: one by what they may see, one by what they may not.
    const undo = (await save(history, 'A.md', '2', { ...OTHER_WINDOW, undoes: [one.id, secret.id], restores: secret.id })).entry
    await save(history, 'Hidden/C.md', '1', { ...ANNA, undoes: [undo.id] })

    const [seen, first] = (await page(history)).entries
    expect(seen).toMatchObject({ id: undo.id, undoes: [one.id], undone: false })
    expect(seen).not.toHaveProperty('restores')
    expect(first).toMatchObject({ id: one.id, undone: true })
    // The owner is told all of it.
    const all = (await history.list({}, EVERY)).entries
    expect(all.find((/** @type {any} */ { id }) => id === undo.id)).toMatchObject({ undoes: [one.id, secret.id], restores: secret.id, undone: true })
  })

  it('is told of no undo that took back only what is hidden, nor of one of nothing', async () => {
    const history = await watching()
    const secret = (await save(history, 'Hidden/B.md', '1', AI)).entry
    await save(history, 'A.md', '1', { ...OWNER, undoes: [secret.id] })
    await save(history, 'B.md', '1', { ...OWNER, undoes: ['0abcdefgh-01234567'] })
    for (const entry of (await page(history)).entries) expect(entry).not.toHaveProperty('undoes')
  })

  it('is not led to an earlier name there, nor given a text', async () => {
    const history = await watching()
    await save(history, 'Hidden/A.md', '1')
    const moved = (await move(history, 'Hidden/A.md', 'A.md')).entry
    await save(history, 'A.md', '2')
    expect((await page(history, { path: 'A.md' })).entries.map(inShort)).toEqual(['owner edit A.md'])
    expect((await page(history, { path: 'Hidden/A.md' }))).toEqual({ entries: [], next: null })
    expect(await history.text(moved.id, 'after', visible)).toBeNull()
    expect(await history.text(moved.id, 'after')).toMatchObject({ entry: { id: moved.id } })
  })

  it('erases nothing there, and is told of no more than they saw', async () => {
    const history = await watching()
    await save(history, 'Hidden/A.md', 'secret', AI)
    await move(history, 'Hidden/A.md', 'A.md')
    await save(history, 'A.md', 'open', AI)
    expect(await history.forget('A.md', OWNER, visible)).toBe(1)
    expect((await lines()).at(-1)).toMatchObject({ action: 'forget', names: ['A.md'] })
    const [moved, made] = await list(history, { path: 'Hidden/A.md' })
    expect([moved, made].map(inShort)).toEqual(['owner rename Hidden/A.md -> A.md', 'helper create Hidden/A.md'])
    expect(await textOf(history, made.id, 'after')).toBe('secret')
  })
})

describe('a note that is hidden now', () => {
  const visible = (/** @type {string} */ path) => !path.startsWith('Hidden/')
  const OUTSIDE = { kind: 'outside', id: 'outside', name: 'Outside SpaceLink' }
  const [FROM, TO] = [{ path: 'Hidden/A.md', from: 'A.md', action: 'rename' }, { path: 'A.md', from: 'Hidden/A.md', action: 'rename' }]
  const [CREATE, EDIT, REMOVE] = ['create', 'edit', 'remove'].map((action) => ({ action, path: 'A.md' }))

  /**
   * Which of these somebody is told of from whom `Hidden` is, by their place, in the list and one by one.
   * @param {any[]} said one a minute, or at the `time` it says; `by` another PC
   */
  async function seenOf(said) {
    const start = Date.now() - 5 * DAY
    const entries = said.map(({ by: _, ...one }, index) => entry(one.time ?? start + index * MINUTE, { suffix: String(index).padStart(8, '0'), ...one }))
    for (const [index, one] of entries.entries()) await logged([one], said[index].by ?? 'bbbbbbbb')
    const history = open()
    const listed = (await history.list({}, visible, true)).entries.map((/** @type {any} */ { id }) => id)
    const alone = []
    for (const { id } of entries) if (await history.text(id, 'after', visible, true)) alone.push(id)
    expect(alone, 'one by one').toEqual([...listed].reverse())
    return entries.flatMap(({ id }, index) => (listed.includes(id) ? [index] : []))
  }

  it.each([
    ['is hidden under its older name', [CREATE, EDIT, FROM], []],
    ['and stays so when it comes back', [CREATE, FROM, TO, EDIT], [3]],
    ['unlike an older one of that name, which went', [CREATE, REMOVE, CREATE, FROM], [0, 1]],
    ['but not one that was brought back: it is the same note', [CREATE, REMOVE, { ...CREATE, undoes: ['0abcdefgh-01234567'] }, FROM], []],
    ['nor one that was brought back in another way', [CREATE, REMOVE, { ...CREATE, restores: '0abcdefgh-01234567' }, FROM], []],
    ['nor when another PC tells of the same coming back', [CREATE, REMOVE, { ...CREATE, undoes: ['0abcdefgh-01234567'] }, { ...CREATE, actor: OUTSIDE, by: 'cccccccc' }, FROM], []],
    ['also when that PC did so by a clock that is behind', [CREATE, REMOVE, { ...CREATE, actor: OUTSIDE, by: 'cccccccc' }, { ...CREATE, undoes: ['0abcdefgh-01234567'] }, FROM], []],
    // It came to another PC days later, with another text: no double of the first, and no other note.
    ['also where two PCs wrote down that it came', [CREATE, EDIT, { ...CREATE, actor: OUTSIDE, by: 'cccccccc', after: 'other' }, FROM], []],
    // The other PC sees it go, by a clock that is behind.
    ['and where another PC says that it went', [CREATE, EDIT, { ...REMOVE, actor: OUTSIDE, by: 'cccccccc' }, FROM], []],
    ['and where a change that did not happen says so', [CREATE, { ...REMOVE, void: true }, FROM], []],
    ['whoever moved it', [CREATE, { ...FROM, actor: OUTSIDE }], []],
    ['unless it was not moved after all', [CREATE, { ...FROM, void: true }, EDIT], [0, 2]],
    ['and what it was called before that', [{ ...CREATE, path: 'B.md' }, { action: 'rename', from: 'B.md', path: 'A.md' }, FROM], []],
    ['and what is new under its name is not', [CREATE, FROM, CREATE, EDIT], [2, 3]],
  ])('%s', async (_name, said, seen) => {
    expect(await seenOf(said)).toEqual(seen)
  })

  it('is so across months, and by a line that is too old to be listed', async () => {
    // The day 90 days ago is in one month with those before it: a month that is too old whole is not looked at.
    stopClocks()
    const now = Date.UTC(2026, 11, 10)
    vi.setSystemTime(now)
    await logged([
      entry(now - 95 * DAY, { action: 'create', until: now - 80 * DAY }),
      entry(now - 92 * DAY, FROM),
      entry(now - 70 * DAY, { path: 'B.md', action: 'create' }),
      entry(now - 40 * DAY, { path: 'B.md' }),
      entry(now - DAY, { path: 'Hidden/B.md', from: 'B.md', action: 'rename' }),
    ])
    expect((await open().list({}, visible, true)).entries).toEqual([])
    expect(await told(open())).toHaveLength(4)
  })

  it('hides no other, and shows what two PCs tell of once, also at the end of a month', async () => {
    stopClocks()
    vi.setSystemTime(Date.UTC(2026, 11, 10))
    const [before, after] = [hashOf(Buffer.from('0')), hashOf(Buffer.from('1'))]
    await logged([entry(Date.UTC(2026, 10, 30, 23, 50), { before, after })])
    await logged([entry(Date.UTC(2026, 11, 1, 0, 10), { before, after, actor: OUTSIDE })], 'cccccccc')
    expect((await open().list({}, visible, true)).entries.map(inShort)).toEqual(['owner edit A.md'])
  })

  it('leads to no earlier name, undoes nothing for them, and is not counted', async () => {
    const history = await watching()
    const made = (await save(history, 'A.md', '1', AI)).entry
    const other = (await save(history, 'B.md', '1', AI)).entry
    const undo = (await save(history, 'A.md', '2', { ...OWNER, undoes: [other.id] })).entry
    const seen = (await save(history, 'B.md', '3', { ...OWNER, undoes: [made.id] })).entry
    const page = async (/** @type {any} */ query = {}) => (await history.list(query, visible, true)).entries
    expect(await page()).toMatchObject([
      { id: seen.id, undoes: [made.id] }, { id: undo.id, undone: false }, { id: other.id, undone: true }, { id: made.id, undone: true },
    ])
    await mkdir(join(root, 'Hidden'))
    await move(history, 'A.md', 'Hidden/A.md')
    expect(await page()).toMatchObject([{ id: seen.id }, { id: other.id, undone: false }])
    expect((await page())[0]).not.toHaveProperty('undoes')
    expect(await page({ path: 'A.md' })).toEqual([])
    expect(await history.text(made.id, 'after', visible, true)).toBeNull()
    expect((await history.text(made.id, 'after'))?.body?.toString()).toBe('1')
    await save(history, 'A.md', 'another')
    expect(await history.forget('A.md', OWNER, visible, true)).toBe(1)
  })

  it('keeps its past when somebody else erases what is new under its name', async () => {
    const history = await watching()
    await save(history, 'A.md', 'gone', AI)
    await remove(history, 'A.md', AI)
    const secrets = ['secret one', 'secret two']
    for (const text of secrets) await save(history, 'A.md', text, AI)
    await mkdir(join(root, 'Hidden'))
    await move(history, 'A.md', 'Hidden/A.md')
    await save(history, 'A.md', 'another', AI)
    const all = await told(history)
    expect(all).toHaveLength(6)
    expect(await history.forget('A.md', OWNER, visible, true)).toBe(3)
    const left = async (/** @type {any} */ one) => (await list(one)).map(inShort).reverse()
    expect(await left(history)).toEqual(all.slice(2, 5))
    expect((await texts()).filter((text) => text !== 'another')).toEqual(secrets)
    expect(Object.keys((await lines()).at(-1))).toEqual(['v', 'id', 'time', 'action', 'path', 'names', 'spares', 'actor'])
    // By a clearing, and for a server that reads it all anew.
    await history.sweep()
    await history.close()
    const other = await watching({ device: 'bbbbbbbb' })
    expect(await left(other)).toEqual(all.slice(2, 5))
    // Whoever may see it can.
    expect(await other.forget('Hidden/A.md', OWNER)).toBe(3)
    expect(await left(other)).toEqual([])
    expect(await texts(), 'and what it holds now').toEqual(['another', 'secret two'])
  })

  it('is not called undone by whom it is hidden from', async () => {
    const history = await watching()
    const [mine, other] = [(await save(history, 'A.md', '1', AI)).entry.id, (await save(history, 'B.md', '1', AI)).entry.id]
    expect(await history.mayTakeBack([mine, other], visible, true)).toEqual([mine, other])
    await mkdir(join(root, 'Hidden'))
    await move(history, 'A.md', 'Hidden/A.md')
    expect(await history.mayTakeBack([mine, other], visible, true)).toEqual([other])
    expect(await history.mayTakeBack([mine, other], EVERY)).toEqual([mine, other])
  })

  it('is found out with one question for each name, and without holding up everybody else', async () => {
    const start = Date.now() - 2 * DAY
    const said = Array.from({ length: 5000 }, (_, at) => entry(start + at, { path: `${at % 3}.md`, task: `Tasks/${at}.md` }))
    await mkdir(kept(), { recursive: true })
    for (const one of [...new Set(said.map(({ time }) => new Date(time).toISOString().slice(0, 7)))]) {
      const lines = said.filter(({ time }) => new Date(time).toISOString().startsWith(one))
      await appendFile(kept(`${one}.bbbbbbbb.ndjson`), lines.map((line) => `\n${JSON.stringify(line)}\n`).join(''))
    }
    const history = open()
    await list(history, { limit: 1 })
    /** @type {string[]} */
    const asked = []
    let turns = 0
    let done = false
    const count = () => {
      turns += 1
      if (!done) setImmediate(count)
    }
    setImmediate(count)
    const page = await history.list({ limit: 1 }, (/** @type {string} */ path) => asked.push(path) > 0, true)
    done = true
    expect(page.entries).toMatchObject([{ path: '1.md', task: 'Tasks/4999.md' }])
    expect(asked.sort()).toEqual(['0.md', '1.md', '2.md', 'Tasks/4999.md'])
    expect(turns).toBeGreaterThanOrEqual(5)
  })
})

describe('why something was changed', () => {
  const WHY = { why: 'It is due in June.', task: 'Tasks/Rent.md' }
  const visible = (/** @type {string} */ path) => !path.startsWith('Hidden/')

  it('is written down after the session, and never joined with a save beside it', async () => {
    const history = await watching()
    await save(history, 'A.md', '1', { ...AI, ...WHY })
    expect(Object.keys((await lines())[0])).toEqual(['v', 'id', 'time', 'action', 'path', 'after', 'size', 'actor', 'session', 'why', 'task'])
    await save(history, 'A.md', '2')
    for (const by of [{ ...OWNER, why: WHY.why }, { ...OWNER, task: WHY.task }]) {
      await save(history, 'A.md', `for ${by.why ?? by.task}`, by)
      await save(history, 'A.md', `${by.why ?? by.task}, and on`)
      await save(history, 'A.md', `${by.why ?? by.task}, and on and on`)
    }
    expect((await list(history)).map(({ saves, why, task }) => why ?? task ?? saves ?? 1).reverse()).toEqual([WHY.why, 1, WHY.why, 2, WHY.task, 2])
  })

  it('names no task somebody may not read, also under a name it had when they could', async () => {
    const history = await watching()
    await save(history, 'Task.md', 'x', AI)
    await save(history, 'A.md', '1', { ...AI, ...WHY })
    await save(history, 'A.md', '2', { ...AI, why: 'One.', task: 'Hidden/Task.md' })
    await save(history, 'A.md', '3', { ...AI, why: 'Two.', task: 'Task.md' })
    await mkdir(join(root, 'Hidden'))
    await move(history, 'Task.md', 'Hidden/Task.md')
    const told = async (/** @type {any[]} */ ...how) => (await history.list({ path: 'A.md' }, ...how)).entries.map((/** @type {any} */ { why, task }) => [why, task])
    expect(await told(visible, true)).toEqual([['Two.', undefined], ['One.', undefined], [WHY.why, WHY.task]])
    expect(await told(EVERY)).toEqual([['Two.', 'Task.md'], ['One.', 'Hidden/Task.md'], [WHY.why, WHY.task]])
  })

  it('goes without the task once the history of that was erased, on the disk as well', async () => {
    const now = Date.now()
    const old = entry(now - 40 * DAY, { ...WHY, path: 'Old.md', suffix: '0000000a' })
    // As it stands in a text, and in a line nobody can read, which costs only itself.
    const odd = [`{"v":1,"id":"${idOf(now - 39 * DAY)}","time":${now - 39 * DAY},"action":"edit","path":"Odd.md","why":",\\"task\\":\\"Tasks/Rent.md\\"","task":"Tasks/Rent.md","actor":${JSON.stringify(OWNER.actor)}}`, '{"torn","task":"Tasks/Rent.md"']
    await logged([old], 'aaaaaaaa')
    const file = kept(`${new Date(now - 39 * DAY).toISOString().slice(0, 7)}.aaaaaaaa.ndjson`)
    await appendFile(file, odd.map((line) => `\n${line}\n`).join(''))
    await logged([entry(now - 1000, { ...WHY, path: 'Theirs.md' })], 'bbbbbbbb')
    const history = open()
    await save(history, 'A.md', '1', { ...AI, ...WHY })
    await save(history, 'A.md', '2', { ...AI, ...WHY, task: 'Tasks/Other.md' })
    const [size, read] = [(await stat(file)).size, await list(history)]
    expect(read).toHaveLength(5)

    await history.forget('Tasks/Rent.md', OWNER)
    const without = read.map(({ task, ...one }) => (task === 'Tasks/Other.md' ? { ...one, task } : one))
    expect(await list(history)).toEqual(without)
    const [said, torn] = (await readFile(file, 'utf8')).split('\n').filter((line) => /Odd|torn/.test(line))
    expect(JSON.parse(said)).toEqual({ ...JSON.parse(odd[0]), task: undefined })
    expect(torn).toBe(odd[1])
    expect((await stat(file)).size, 'nothing moves for whoever writes at that moment').toBe(size)
    expect(await readFile(kept(`${month()}.aaaaaaaa.ndjson`), 'utf8')).not.toContain('"task":"Tasks/Rent.md"')
    expect(await readFile(kept(`${month()}.aaaaaaaa.ndjson`), 'utf8')).toContain('"task":"Tasks/Other.md"')
    // Another PC's own log is not written in here. It is told of without, all the same.
    expect((await lines('bbbbbbbb'))[0]).toMatchObject(WHY)
    await history.close()
    expect(await list(open())).toEqual(without)
    // One that is given anew is a new one.
    await save(history, 'A.md', '3', { ...AI, ...WHY })
    expect((await list(open()))[0]).toMatchObject(WHY)
  })

  it('goes without it at the next clearing when another PC erased it', async () => {
    const history = await watching()
    await save(history, 'A.md', '1', { ...AI, ...WHY })
    await logged([entry(Date.now() + 1000, { action: 'forget', path: 'Tasks/Rent.md', names: ['Tasks/Rent.md'] })])
    expect((await list(history))[0]).not.toHaveProperty('task')
    expect((await lines())[0]).toMatchObject(WHY)
    await history.sweep()
    expect((await lines())[0]).toMatchObject({ why: WHY.why })
    expect((await lines())[0]).not.toHaveProperty('task')
  })
})

describe('erasing', () => {
  it('leaves nothing of a note, under any of its names or in any log', async () => {
    const history = await watching()
    await save(history, 'A.md', 'one')
    for (const text of ['two', 'three']) await save(history, 'A.md', text)
    await move(history, 'A.md', 'B.md')
    await save(history, 'B.md', 'now')
    await save(history, 'Other.md', 'one')
    await logged([entry(Date.now() - 1000, { path: 'A.md', before: await textThere('from the laptop') })])

    expect(await history.forget('B.md', OWNER)).toBe(5)
    expect(await told(history)).toEqual(['owner create Other.md'])
    // What another note has, too, stays.
    expect((await texts()).filter((text) => text !== 'now')).toEqual(['one'])
    expect((await lines()).at(-1)).toMatchObject({ action: 'forget', path: 'B.md', names: ['B.md', 'A.md'] })

    await save(history, 'B.md', 'again')
    expect(await told(history, { path: 'B.md' })).toEqual(['owner edit B.md'])
  })

  it('leaves a text that another note takes up at the last moment', async () => {
    const history = await watching()
    await save(history, 'A.md', 'shared', AI)
    await save(history, 'A.md', 'own', AI)
    let used = false
    disk.before = async (what, path) => {
      if (what !== 'rename' || path !== placeOf(hashOf(Buffer.from('shared'))) || used) return
      used = true
      await save(history, 'B.md', 'shared', AI)
      await remove(history, 'B.md', AI)
    }
    expect(await history.forget('A.md', OWNER)).toBe(2)
    disk.before = null
    expect(used).toBe(true)
    const [gone] = await list(history, { path: 'B.md' })
    expect(await textOf(history, gone.id, 'before')).toBe('shared')
    expect(await list(history, { path: 'A.md' })).toEqual([])
  })

  it('is refused to an AI, and said when it does not work', async () => {
    const history = await watching()
    await save(history, 'A.md', '1')
    await expect(history.forget('A.md', AI)).rejects.toMatchObject({ status: 403 })
    disk.before = (what) => {
      if (what === 'appendFile') throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    }
    await expect(history.forget('A.md', OWNER)).rejects.toMatchObject({
      status: 503,
      message: 'The history of this note could not be erased. (ENOSPC)',
    })
    disk.before = null
    expect(await told(history)).toEqual(['owner create A.md'])
  })
})

describe('clearing', () => {
  const old = 100 * DAY

  it('takes out what is too old, and leaves the logs of others', async () => {
    const now = Date.now()
    await put('A.md', 'now')
    const was = await textThere('long ago', old)
    await logged([entry(now - old, { before: was })], 'aaaaaaaa')
    await logged([entry(now - old, { before: was })], 'bbbbbbbb')
    await writeFile(kept('known.bbbbbbbb.json'), JSON.stringify({ v: 1, time: now, days: 90, keeps: 1, files: {} }))
    await textThere('half a synced folder', DAY)
    await textThere('nobody names it', 3 * DAY)
    await writeFile(kept('texts', 'aa.tmp'), '')
    const history = await watching()
    expect(await list(history)).toEqual([])
    await history.sweep()
    expect(await texts()).toEqual(['half a synced folder', 'now'])
    const names = await readdir(kept())
    expect(names.filter((name) => name.endsWith('bbbbbbbb.ndjson'))).toHaveLength(1)
  })

  it('writes a month that is over without what nobody sees', async () => {
    stopClocks()
    const start = Date.UTC(2026, 4, 10)
    vi.setSystemTime(start + 40 * DAY)
    const run = entry(start + DAY, { path: 'A.md', suffix: '0000000a' })
    await logged([
      run,
      { ...run, saves: 2 },
      entry(start + 2 * DAY, { path: 'Void.md' }),
      entry(start + 2 * DAY, { path: 'Void.md', void: true }),
      entry(start + 3 * DAY, { path: 'Gone.md' }),
      entry(start + 4 * DAY, { action: 'forget', path: 'Gone.md', names: ['Gone.md'] }),
      { v: 2, kind: 'something new', time: start + DAY },
    ], 'aaaaaaaa')
    await appendFile(kept('2026-05.aaaaaaaa.ndjson'), '\n{"torn')
    const history = await watching()
    const before = await told(history)
    await history.sweep()
    expect(await lines()).toMatchObject([{ saves: 2 }, { action: 'forget' }, { v: 2 }])
    expect(await told(history)).toEqual(before)
  })

  it('does not take a text that is used again while it runs', async () => {
    const history = await watching()
    const hash = await textThere('back again', 3 * DAY)
    let used = false
    disk.before = async (what, path, other) => {
      // The last moment: it is about to be moved out of the way.
      if (what !== 'rename' || path !== placeOf(hash) || !String(other).includes('.tmp-') || used) return
      used = true
      await save(history, 'A.md', 'back again', AI)
    }
    await history.sweep()
    disk.before = null
    expect(used).toBe(true)
    expect(await texts()).toEqual(['back again'])
  })

  it('takes the oldest texts when there is too much, but none of this week', async () => {
    const now = Date.now()
    const random = (/** @type {number} */ age) => ({ age, text: Array.from({ length: 40_000 }, () => Math.random().toString(36)).join('').slice(0, 400_000) })
    const [oldest, older, recent] = [random(30), random(20), random(3)]
    for (const { age, text } of [oldest, older, recent]) {
      await logged([entry(now - age * DAY, { path: `${age}.md`, before: await textThere(text, age * DAY) })], 'aaaaaaaa')
    }
    const history = await watching({ megabytes: 0.6 })
    await history.sweep()
    const there = await texts()
    expect([oldest, older, recent].map(({ text }) => there.includes(text))).toEqual([false, true, true])
    expect((await list(history)).map(({ textKept }) => textKept)).toEqual([true, true, false])
    expect(history.working().working).toBe(true)
  })

  /**
   * Nothing more fits on the disk until a text went. What is there already can
   * be written over, and the lock was taken before it was full.
   */
  function fill() {
    let isFull = true
    /** @type {string | null} */
    let aside = null
    disk.before = (what, path, other, options) => {
      if (what === 'rename' && path.endsWith('.gz')) aside = String(other)
      if (what === 'unlink' && path === aside) isFull = false
      const isNew = what === 'appendFile' || (what === 'writeFile' && options?.flag !== 'r+' && !path.endsWith('.lock'))
      if (!isFull || !isNew) return
      // The file is there by then, cut short.
      if (what === 'writeFile') writeFileSync(path, String(other).slice(0, 10))
      throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    }
    return () => isFull
  }

  it.each([['with', true], ['without', false]])('makes room on a full disk, %s a file that says how far back it goes', async (_how, isThere) => {
    stopClocks()
    const now = Date.UTC(2026, 10, 20)
    vi.setSystemTime(now)
    const [aged, young] = [now - 95 * DAY, now - 85 * DAY]
    const history = await watching()
    await logged([entry(aged, { before: await textThere('too old', 95 * DAY) }), entry(young, { before: await textThere('young', 85 * DAY) })], 'aaaaaaaa')
    if (isThere) await writeFile(kept('since.aaaaaaaa.json'), JSON.stringify({ v: 1, time: 1_700_000_000_000 }))
    else await unlink(kept('since.aaaaaaaa.json'))
    const isFull = fill()
    await history.sweep()
    disk.before = null
    expect(isFull()).toBe(false)
    expect(await texts()).toEqual(['young'])
    expect((await lines()).map(({ time }) => time)).toEqual([young])
    expect((await readdir(kept())).filter((name) => name.startsWith('.tmp-'))).toEqual([])
    const since = JSON.parse(await readFile(kept('since.aaaaaaaa.json'), 'utf8')).time
    expect(since).toBe(aged + 1)
  })

  it.each([['first look', false], ['look', true]])('makes room on a disk that was full before the %s at the folder was done', async (_which, isKnown) => {
    stopClocks()
    const now = Date.UTC(2026, 10, 20)
    vi.setSystemTime(now)
    await put('A.md', 'one')
    if (isKnown) await (await watching()).close()
    await logged([entry(now - 95 * DAY, { before: await textThere('too old', 95 * DAY) })], 'aaaaaaaa')
    if (isKnown) await put('New.md', 'new')
    const isFull = fill()
    const history = await watching()
    expect(history.working().problem).toContain('ENOSPC')
    expect(JSON.parse(await readFile(kept('known.aaaaaaaa.json'), 'utf8').catch(() => '{}')).files?.['New.md']).toBeUndefined()
    await until(async () => {
      await vi.advanceTimersByTimeAsync(5000)
      return existsSync(kept('known.aaaaaaaa.json')) && Object.keys(JSON.parse(await readFile(kept('known.aaaaaaaa.json'), 'utf8')).files).length === (isKnown ? 2 : 1)
    })
    expect(isFull()).toBe(false)
    expect((await texts()).sort()).toEqual(isKnown ? ['new', 'one'] : ['one'])
    expect(history.working()).toMatchObject({ working: true })
    expect((await list(history)).map(inShort)).toEqual(isKnown ? ['late outside create New.md'] : [])
  })

  it('takes nothing away at once when the clock is far ahead of when this PC was last here, but a day later', async () => {
    stopClocks()
    const now = Date.UTC(2026, 10, 20)
    vi.setSystemTime(now)
    await (await watching()).close()
    await logged([entry(now - DAY, {})], 'aaaaaaaa')
    vi.setSystemTime(now + 400 * DAY)
    const pass = passing()
    await watching()
    await pass(2 * MINUTE)
    expect(await lines()).toHaveLength(1)
    await pass(DAY / 2)
    expect(await lines()).toHaveLength(1)
    await pass(DAY / 2)
    await until(async () => !(await readdir(kept())).some((name) => name.endsWith('.ndjson')))
  })

  it('goes by the clock again once that is right', async () => {
    stopClocks()
    const now = Date.UTC(2026, 10, 20)
    vi.setSystemTime(now)
    await (await watching()).close()
    await logged([entry(now - DAY, {}), entry(now - 100 * DAY, {})], 'aaaaaaaa')
    vi.setSystemTime(now + 400 * DAY)
    await watching()
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    vi.setSystemTime(now + MINUTE)
    await until(async () => {
      await vi.advanceTimersByTimeAsync(60 * MINUTE)
      return (await lines()).length < 2
    })
    expect((await lines()).map(({ time }) => time)).toEqual([now - DAY])
  })

  it('waits for that day too when it is started again meanwhile, and for no other one', async () => {
    stopClocks()
    const now = Date.UTC(2026, 10, 20)
    vi.setSystemTime(now)
    await (await watching()).close()
    await logged([entry(now - DAY, {})], 'aaaaaaaa')
    const pass = passing()
    /** Starts at that time, and stops a little later. @param {number} time */
    const startedAt = async (time) => {
      vi.setSystemTime(time)
      const history = await watching()
      await pass(2 * MINUTE)
      await history.close()
      return (await lines()).length
    }
    const ahead = now + 400 * DAY
    expect(await startedAt(ahead)).toBe(1)
    expect(await known()).toMatchObject({ doubted: { seen: expect.any(Number), since: expect.any(Number) } })
    expect(await startedAt(ahead + DAY / 2)).toBe(1)
    // A clock that is put right by a little says no more than before.
    expect(await startedAt(ahead - DAY / 24)).toBe(1)
    expect(await startedAt(ahead + DAY / 2)).toBe(1)
    expect(await startedAt(ahead + DAY)).toBe(0)
    expect(await known()).not.toHaveProperty('doubted')
  })

  it.each([
    ['is so still', false],
    ['is right again', true],
  ])('does not go by a clock that was ahead when it stopped, and %s when it starts', async (_, isRight) => {
    stopClocks()
    const now = Date.UTC(2026, 10, 20)
    vi.setSystemTime(now)
    await (await watching()).close()
    const pass = passing()
    const history = await watching()
    await logged([entry(now - DAY, {}), entry(now - 100 * DAY, {})], 'aaaaaaaa')
    const ahead = now + 400 * DAY
    vi.setSystemTime(ahead)
    await save(history, 'A.md', 'one')
    await history.close()
    expect(await known()).toMatchObject({ time: ahead, doubted: { seen: now, since: ahead } })
    vi.setSystemTime(isRight ? now : ahead)
    await watching()
    const there = async () => (await lines()).map(({ time }) => time).filter((time) => time < now)
    if (isRight) {
      await until(async () => {
        await pass(MINUTE)
        return (await there()).length < 2
      })
      expect(await there()).toEqual([now - DAY])
    } else {
      await pass(HOUR)
      expect(await there()).toEqual([now - 100 * DAY, now - DAY])
    }
  })

  it('refuses an AI when this week alone is too much, and nobody else', async () => {
    const history = await watching({ megabytes: 0.001 })
    const noise = () => Array.from({ length: 300 }, () => Math.random().toString(36)).join('')
    let refused = null
    for (let count = 0; count < 10 && !refused; count += 1) refused = await save(history, 'A.md', noise(), AI).then(() => null, (error) => error)
    expect(refused).toMatchObject({
      status: 503,
      message: 'The change was not saved, because its history is full. The user can give it more room in the settings of SpaceLink.',
    })
    expect(history.working()).toMatchObject({ working: false, problem: expect.stringMatching(/^History is full\. /) })
    const text = noise()
    expect((await save(history, 'A.md', text)).entry).toMatchObject({ action: 'edit' })
    await history.flush()
    expect(await texts()).toContain(text)
  })
})

describe('several PCs on one folder', () => {
  /** What another PC says of itself. @param {string} device @param {any} [says] nothing: it is of before that @param {number} [age] how long ago */
  async function known(device, says, age = 0) {
    await mkdir(kept(), { recursive: true })
    const at = Date.now() - age
    await writeFile(kept(`known.${device}.json`), JSON.stringify({ v: 1, time: at, files: {}, ...says }))
    await utimes(kept(`known.${device}.json`), at / 1000, at / 1000)
  }
  /** An entry so many days old, with its text. @param {string} device @param {number} days */
  async function changed(device, days) {
    const text = `${days} on ${device}`
    await logged([entry(Date.now() - days * DAY, { path: `${text}.md`, before: await textThere(text, days * DAY) })], device)
  }
  const [A, B, C] = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc']
  const daysIn = async (/** @type {string} */ device) => (await lines(device)).map(({ path }) => parseInt(path, 10)).sort((a, b) => a - b)
  const textsOf = async (/** @type {string} */ device) =>
    (await texts()).filter((text) => text.endsWith(device)).map((text) => parseInt(text, 10)).sort((a, b) => a - b)
  const keeping = (/** @type {number} */ days) => ({ days, keeps: 1 })

  /** @param {number} days what this PC keeps @param {any} [options] */
  async function cleared(days, options) {
    const history = await watching({ days, ...options })
    await history.sweep()
    await history.close()
  }

  it('keep what was changed on any of them for the longest of all', async () => {
    const all = [5, 100, 200, 1000]
    for (const days of all) for (const device of [A, B]) await changed(device, days)
    await writeFile(kept(`since.${A}.json`), '{"v":1,"time":5}')
    await known(A, keeping(90))
    await known(B, keeping(1095))
    await cleared(90)
    expect([await daysIn(A), await daysIn(B), await textsOf(A), await textsOf(B)]).toEqual([all, all, all, all])
    expect(JSON.parse(await readFile(kept(`since.${A}.json`), 'utf8')).time, 'nothing went').toBe(5)
    // The other one has the same view of it from its side.
    await cleared(1095, { device: B })
    expect([await daysIn(A), await daysIn(B), await textsOf(A), await textsOf(B)]).toEqual([all, all, all, all])
    // It wants no more than the others by now.
    await known(B, keeping(90))
    await cleared(90)
    expect([await daysIn(A), await textsOf(A), await textsOf(B)]).toEqual([[5], [5], [5]])
  })

  it('leave what another wrote for that one to clear, until a month after it should have', async () => {
    // The month of the second was over 1115 days ago, and that of the third 1146 days ago.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 20) })
    for (const days of [5, 1130, 1160]) for (const device of [A, B]) await changed(device, days)
    await known(A, keeping(90))
    await cleared(1095, { device: B })
    expect([await daysIn(A), await daysIn(B)]).toEqual([[5, 1130], [5]])
  })

  it.each([
    ['torn', '{"v":1,"time":17'],
    ['empty', ''],
    ['not there', null],
  ])('take one whose list is %s for one that keeps the most, until it can be read', async (_how, content) => {
    const all = [5, 100, 1000]
    for (const days of all) for (const device of [A, B]) await changed(device, days)
    await textThere('only its list names it', 1000 * DAY)
    await writeFile(kept(`since.${B}.json`), '{"v":1,"time":1}')
    if (content !== null) await writeFile(kept(`known.${B}.json`), content)
    await cleared(90)
    expect([await daysIn(A), await daysIn(B), await textsOf(A), await textsOf(B)]).toEqual([all, all, all, all])
    expect(await texts()).toContain('only its list names it')
    await known(B, keeping(1095))
    await cleared(90)
    expect([await daysIn(A), await textsOf(B)]).toEqual([all, all])
    expect(await texts()).not.toContain('only its list names it')
    await known(B, keeping(90))
    await cleared(90)
    expect([await daysIn(A), await textsOf(B)]).toEqual([[5], [5]])
  })

  it('go by what one said last while its list cannot be read', async () => {
    const history = await watching()
    for (const days of [100, 150]) for (const device of [A, B]) await changed(device, days)
    await known(B, keeping(200))
    await history.sweep()
    expect([await daysIn(A), await daysIn(B)]).toEqual([[100, 150], [100, 150]])
    await writeFile(kept(`known.${B}.json`), '')
    for (const days of [250, 300]) for (const device of [A, B]) await changed(device, days)
    await history.sweep()
    expect([await daysIn(A), await daysIn(B)]).toEqual([[100, 150], [100, 150]])
  })

  it('keep what is left of one nobody hears of any more for as long as it may want it, and their own no longer', async () => {
    for (const days of [5, 1000]) await changed(A, days)
    for (const days of [1000, 3600, 3720]) await changed(B, days)
    await cleared(90)
    expect([await daysIn(A), await textsOf(A)]).toEqual([[5], [5]])
    expect([await daysIn(B), await textsOf(B)]).toEqual([[1000, 3600], [1000, 3600]])
  })

  it('take one that says nothing for one of 90 days, or of as many as this keeps', async () => {
    for (const days of [5, 80, 100, 200]) await changed(C, days)
    await known(C)
    await cleared(10)
    expect([await daysIn(C), await textsOf(C)]).toEqual([[5, 80, 100], [5, 80]])
    for (const said of [{ days: 0 }, { days: 4000 }, { days: 1.5 }, { days: '1000' }]) {
      await changed(C, 300)
      await known(C, { ...said, keeps: 1 })
      await cleared(10)
      expect(await daysIn(C), JSON.stringify(said)).toEqual([5, 80, 100])
    }
    await changed(C, 300)
    await known(C)
    await cleared(1095)
    expect(await daysIn(C)).toEqual([5, 80, 100, 300])
  })

  it('forget one that was not here for longer than it keeps anything', async () => {
    await changed(B, 1000)
    await writeFile(kept(`watch.${B}.lock`), 'x')
    await writeFile(kept(`since.${B}.json`), '{"v":1,"time":1}')
    // Files of a PC there is no list of go by their own age.
    for (const name of [`watch.${C}.lock`, `since.${C}.json`]) {
      await writeFile(kept(name), '')
      await utimes(kept(name), 1, 1)
    }
    const theirs = async () => (await readdir(kept())).filter((name) => /^(known|watch|since)\.(b|c)/.test(name)).sort()
    await known(B, keeping(1095), 1124 * DAY)
    await cleared(90)
    expect(await theirs()).toEqual([`known.${B}.json`, `since.${B}.json`, `watch.${B}.lock`])
    expect(await textsOf(B)).toEqual([1000])
    await known(B, keeping(1095), 1126 * DAY)
    await cleared(90)
    expect(await theirs()).toEqual([])
    expect([await daysIn(B), await textsOf(B)]).toEqual([[], []])
  })

  it('leave erased what one of them erased, for as long as another keeps what was before', async () => {
    const now = Date.now()
    const erased = await textThere('erased', 300 * DAY)
    // The one that keeps it for long was off since before.
    await logged([entry(now - 300 * DAY, { path: 'Secret.md', before: erased })], B)
    await logged([entry(now - 201 * DAY, { path: 'Gone.md' }), entry(now - 200 * DAY, { action: 'forget', path: 'Secret.md', names: ['Secret.md'] })], A)
    await known(B, keeping(1095), 250 * DAY)
    await cleared(90)
    expect(await lines(A)).toMatchObject([{ path: 'Gone.md' }, { action: 'forget', path: 'Secret.md' }])
    const other = await watching({ device: B, days: 1095 })
    expect(await told(other)).toEqual(['owner edit Gone.md'])
    await other.sweep()
    expect(await lines(A), 'a line of the other is not for this one to clear').toHaveLength(2)
    expect(await lines(B)).toEqual([])
    expect(await texts()).not.toContain('erased')
    await other.close()
    // When nobody keeps anything from before, it goes too.
    await known(B, keeping(90))
    await cleared(90)
    expect(await lines(A)).toEqual([])
  })

  it('make room by what this one was given, whatever the others keep', async () => {
    const random = randomBytes(300_000)
    const big = random.toString('base64')
    await logged([entry(Date.now() - 500 * DAY, { before: await textThere(big, 500 * DAY) })], B)
    await known(B, keeping(1095))
    await cleared(90, { megabytes: 1 })
    expect(await texts()).toEqual([big])
    await cleared(90, { megabytes: 0.1 })
    expect(await texts()).toEqual([])
  })

  it('say when one of them is of before all this, unless that was long ago', async () => {
    const history = await watching()
    expect(await history.older()).toBe(false)
    await known(B, keeping(30))
    expect(await history.older()).toBe(false)
    await known(C, undefined, 31 * DAY)
    expect(await history.older()).toBe(false)
    await known(C, undefined, 29 * DAY)
    expect(await history.older()).toBe(true)
    // It was updated.
    await known(C, keeping(90))
    expect(await history.older()).toBe(false)
    await writeFile(kept(`known.${C}.json`), '{"v":1,"time"')
    expect(await history.older(), 'nobody can tell').toBe(false)
  })
})

describe('what this PC says of itself', () => {
  const since = async () => JSON.parse(await readFile(kept('since.aaaaaaaa.json'), 'utf8')).time

  it('is for how many days it keeps old versions, anew when that is another number', async () => {
    await put('A.md', 'a')
    for (const days of [90, 1095]) {
      const history = await watching({ days })
      expect(await known()).toEqual({ v: 1, time: expect.any(Number), days, keeps: 1, files: { 'A.md': hashOf(Buffer.from('a')) } })
      expect(Object.keys(await known())).toEqual(['v', 'time', 'days', 'keeps', 'files'])
      await history.close()
    }
    // As a program of before it leaves it.
    await writeFile(kept('known.aaaaaaaa.json'), JSON.stringify({ v: 1, time: Date.now(), files: {} }))
    await watching()
    expect(await known()).toMatchObject({ days: 90, keeps: 1 })
  })

  it('is from when on it looked: from the end of the first look', async () => {
    const before = Date.now()
    const history = await watching()
    expect(await since()).toBeGreaterThanOrEqual(before)
    expect((await stat(kept('since.aaaaaaaa.json'))).mode & 0o777).toBe(0o600)
    const said = await since()
    await save(history, 'A.md', 'a')
    await history.sweep()
    await history.close()
    await (await watching()).sweep()
    expect(await since()).toBe(said)
  })

  it('goes by the log when a program of before kept that, which had no more than 90 days', async () => {
    const now = Date.now()
    const file = kept('known.aaaaaaaa.json')
    const put = async (/** @type {any} */ says) => {
      await rm(kept(), { recursive: true, force: true })
      await mkdir(kept(), { recursive: true })
      await writeFile(file, JSON.stringify({ v: 1, files: {}, ...says }))
    }
    await put({ time: now - 1000 })
    await logged([entry(now - 20 * DAY, {}), entry(now - 40 * DAY, {}), entry(now - 50 * DAY, { void: true })], 'aaaaaaaa')
    await logged([entry(now - 60 * DAY, {})])
    await (await watching()).close()
    expect(await since()).toBe(now - 40 * DAY)

    await put({ time: now - 1000 })
    await logged([entry(now - 100 * DAY, {})], 'aaaaaaaa')
    await (await watching()).close()
    expect(Math.abs((await since()) - (now - 90 * DAY))).toBeLessThan(10 * MINUTE)

    await put({ time: now - 3 * DAY })
    await (await watching()).close()
    expect(await since(), 'nothing but the list').toBe(now - 3 * DAY)

    await put({ time: now - 3 * DAY })
    await logged([entry(now - DAY, {})], 'aaaaaaaa')
    await (await watching()).close()
    expect(await since(), 'written down after the list').toBe(now - 3 * DAY)
  })

  it('is later when a program of before was here since, on this PC or another', async () => {
    const now = Date.now()
    const back = (/** @type {number} */ days) => now - days * DAY
    for (const device of ['aaaaaaaa', 'bbbbbbbb']) {
      await rm(kept(), { recursive: true, force: true })
      await mkdir(kept(), { recursive: true })
      await writeFile(kept('since.aaaaaaaa.json'), JSON.stringify({ v: 1, time: back(700) }))
      await writeFile(kept('known.aaaaaaaa.json'), JSON.stringify({ v: 1, time: now, files: {}, days: 1095, keeps: 1 }))
      await (await watching({ days: 1095 })).close()
      expect(await since()).toBe(back(700))
      await writeFile(kept(`known.${device}.json`), JSON.stringify({ v: 1, time: back(10), files: {} }))
      await (await watching({ days: 1095 })).close()
      expect(await since(), device).toBe(back(100))
    }
    // By its own clock, which may be ahead: later than now is nothing.
    await writeFile(kept('known.bbbbbbbb.json'), JSON.stringify({ v: 1, time: now + 50 * DAY, files: {} }))
    await (await watching({ days: 1095 })).close()
    expect(Math.abs((await since()) - back(90))).toBeLessThan(10 * MINUTE)
  })

  it('is no later than now: the clock may have been ahead when it was written', async () => {
    const later = Date.now() + 1000 * DAY
    await (await watching()).close()
    await writeFile(kept('since.aaaaaaaa.json'), JSON.stringify({ v: 1, time: later }))
    const before = Date.now()
    await (await watching()).close()
    const said = await since()
    expect(said).toBeGreaterThanOrEqual(before)
    expect(said).toBeLessThanOrEqual(Date.now())
  })

  it('counts only where a program that knows this wrote it', async () => {
    await (await watching()).close()
    const own = await since()
    await logged([entry(own - 20 * DAY, {})], 'aaaaaaaa')
    for (const said of [{ time: own }, { v: 1, time: -5 }, { v: 1, time: 1.5 }, { v: '1', time: own }, null]) {
      await writeFile(kept('since.aaaaaaaa.json'), JSON.stringify(said))
      await (await watching()).close()
      expect(await since(), JSON.stringify(said)).toBe(own - 20 * DAY)
    }
  })

  it('begins anew where the list is lost, whatever was said before', async () => {
    await (await watching()).close()
    await writeFile(kept('since.aaaaaaaa.json'), JSON.stringify({ v: 1, time: 1_700_000_000_000 }))
    await rm(kept('known.aaaaaaaa.json'))
    await put('A.md', 'changed when nobody looked')
    const before = Date.now()
    await watching()
    expect(await since()).toBeGreaterThanOrEqual(before)
  })

  it('is asked anew for another folder that takes the place of this one', async () => {
    const time = Date.now() - 20 * DAY
    const history = await watching({ days: 1095 })
    await rename(root, `${root}-before`)
    await mkdir(kept(), { recursive: true })
    await writeFile(kept('known.aaaaaaaa.json'), JSON.stringify({ v: 1, time, days: 1095, keeps: 1, files: {} }))
    await writeFile(kept('since.aaaaaaaa.json'), JSON.stringify({ v: 1, time: 5 }))
    // By a program of before, which this one was told nothing of yet.
    await writeFile(kept('known.bbbbbbbb.json'), JSON.stringify({ v: 1, time, files: {} }))
    await history.catchUp({ replaced: true })
    expect(await since()).toBe(time - 90 * DAY)
    await rm(`${root}-before`, { recursive: true })
  })

  it('is written before the list, which would say no more that an older program was here', async () => {
    const time = Date.now() - 20 * DAY
    await mkdir(kept(), { recursive: true })
    await writeFile(kept('since.aaaaaaaa.json'), JSON.stringify({ v: 1, time: 5 }))
    await writeFile(kept('known.aaaaaaaa.json'), JSON.stringify({ v: 1, time, files: {} }))
    /** @type {string[]} */
    const done = []
    disk.before = (what, _path, other) => void (what === 'rename' && done.push(basename(String(other))))
    await watching()
    disk.before = null
    expect(done).toEqual(['since.aaaaaaaa.json', 'known.aaaaaaaa.json'])
    expect(await since()).toBe(time - 90 * DAY)
  })

  it('is waited for by the list when the disk is full', async () => {
    const time = Date.now() - 20 * DAY
    await mkdir(kept(), { recursive: true })
    const before = JSON.stringify({ v: 1, time, files: {} })
    await writeFile(kept('known.aaaaaaaa.json'), before)
    disk.before = (what, _path, content) => {
      if (what === 'writeFile' && /^\{"v":1,"time":\d+\}$/.test(String(content))) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    }
    const history = await watching()
    expect(await readFile(kept('known.aaaaaaaa.json'), 'utf8')).toBe(before)
    disk.before = null
    await history.catchUp()
    // Since that one was here, and not since now.
    expect(await since()).toBe(time)
    expect(JSON.parse(await readFile(kept('known.aaaaaaaa.json'), 'utf8')).keeps).toBe(1)
  })

  it('is later when what it wrote down goes for its age', async () => {
    stopClocks()
    vi.setSystemTime(Date.UTC(2026, 10, 20))
    const now = Date.now()
    const history = await watching()
    await writeFile(kept('since.aaaaaaaa.json'), JSON.stringify({ v: 1, time: 5 }))
    await logged([entry(Date.UTC(2026, 5, 3), {})], 'aaaaaaaa')
    await history.sweep()
    expect(await since(), 'a whole month').toBe(Date.UTC(2026, 6, 1))
    const [aged, young] = [now - 90 * DAY - MINUTE, now - 90 * DAY + MINUTE]
    await logged([entry(aged - 5 * MINUTE, { until: aged }), entry(young, {})], 'aaaaaaaa')
    await history.sweep()
    expect(await since(), 'a part of one').toBe(aged + 1)
    expect((await lines()).map(({ time }) => time)).toEqual([young])
  })
})
