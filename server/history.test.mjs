// @vitest-environment node
/**
 * The history, seen from outside: over HTTP, and in the files it leaves.
 *
 * Written from the specification and from neither server. What a vault
 * remembers is a contract between two programs, since it may be opened by
 * either in turn; so these run against the one `SPACELINK_SERVER_CMD` names
 * (`npm run test:server-black-box`), or this repository's Node server, always
 * as a program. Some of them open the vault with both.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { chmod, cp, mkdir, readdir, readFile, rename, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

import { as, keyFor, writeKeys } from './testing/accessUnderTest.mjs'
import {
  AI, AS_A_USER, HELPER, KEYS, NODE_SERVER, OUTSIDE, OWNER, PERSON, TOKEN,
  because, canBeRefused, hashOf, idAt, rawStream, sleep, until, vaultWith,
} from './testing/historyUnderTest.mjs'
import { EXTERNAL, runCli, serverCommand } from './testing/serverUnderTest.mjs'

const MIB = 1024 * 1024
const DAY = 86_400_000
const FIXTURE = fileURLToPath(new URL('./testing/fixtures/history-log/', import.meta.url))
const NOT_KEPT = 'The change was not saved, because its history could not be kept.'

/** @typedef {import('./testing/historyUnderTest.mjs').Vault} Vault */
/** @typedef {import('./testing/historyUnderTest.mjs').Opened} Opened */

/** @type {Vault[]} */
const made = []
afterEach(async () => {
  for (const vault of made.splice(0)) await vault.close()
})

/** A vault of its own for one test. @param {Record<string, string | Buffer>} [files] */
async function newVault(files = {}) {
  const vault = await vaultWith(files)
  made.push(vault)
  return vault
}

/** The answer to a refused request. @param {Promise<Response> | Response} answer */
async function refusal(answer) {
  const response = await answer
  return { status: response.status, error: (await response.json()).error }
}

/** @param {Opened} server @param {string} id @param {'before' | 'after'} side */
async function textOf(server, id, side) {
  const response = await server.text(id, side)
  expect(response.status, `${side} of ${id}`).toBe(200)
  return Buffer.from(await response.arrayBuffer()).toString('utf8')
}

/** Save, and be sure that it was saved. @param {Promise<Response>} answer */
async function fine(answer) {
  const response = await answer
  if (response.status !== 200) throw new Error(`answered ${response.status}: ${await response.text()}`)
  return response
}

/** What an entry says was done, for comparing whole lists at a glance. @param {any} entry */
const inShort = ({ action, path, actor }) => `${actor.kind} ${action} ${path}`

describe('what is remembered of a change', { timeout: 60_000 }, () => {
  /** @type {Vault} */
  let vault
  /** @type {Opened} */
  let server
  beforeAll(async () => {
    vault = await vaultWith({ 'Work/Plan.md': '# Plan\n', 'Home.md': '# Home\r\n\r\nAna wrote café\r\n' })
    server = await vault.open()
    await vault.copied()
  })
  afterAll(() => vault.close())

  it('says so in /api/vault, and who is asking', async () => {
    const about = await server.about()
    expect(about).toMatchObject({ name: 'Notes', writable: true, features: ['history', 'proposals', 'access', 'meaning', 'models'], history: { working: true, days: 90 } })
    expect(about.history).not.toHaveProperty('problem')
    expect(about.you).toEqual({ kind: 'person', id: 'owner', name: 'Owner', via: 'token' })
    const asked = await (await server.call('/api/vault', { headers: AI })).json()
    expect(asked.you).toEqual(HELPER)
  })

  it('has nothing to say of notes that were there before it', async () => {
    expect(await server.list()).toEqual([])
  })

  it('keeps an edit with the bytes from before and after, exactly', async () => {
    const before = await vault.read('Home.md')
    const after = '\ufeff# Home\r\n\r\nno line break at the end — 茶'
    const saved = await fine(server.put('Home.md', after, AI))
    const [entry, ...others] = await server.list({ path: 'Home.md' })
    expect(others).toEqual([])
    expect(entry).toEqual({
      v: 1,
      id: expect.stringMatching(/^[0-9a-z]{9}-[0-9a-f]{8}$/),
      time: expect.any(Number),
      action: 'edit',
      path: 'Home.md',
      before: hashOf(before),
      after: hashOf(after),
      size: Buffer.byteLength(after),
      actor: HELPER,
      session: 'talk-1',
      undone: false,
      textKept: true,
    })
    expect(parseInt(entry.id.slice(0, 9), 36)).toBe(entry.time)
    expect(Math.abs(Date.now() - entry.time)).toBeLessThan(10_000)
    expect(saved.headers.get('etag')).toBe(`"${entry.after}"`)

    for (const [side, bytes] of /** @type {const} */ ([['before', before], ['after', Buffer.from(after)]])) {
      const text = await server.text(entry.id, side)
      expect(text.status).toBe(200)
      expect(text.headers.get('etag')).toBe(`"${hashOf(bytes)}"`)
      expect(text.headers.get('content-type')).toBe((await server.call('/api/file?path=Home.md')).headers.get('content-type'))
      expect(Buffer.from(await text.arrayBuffer()).equals(bytes), side).toBe(true)
    }
  })

  it('keeps a note that was made, renamed and deleted, each as what it was', async () => {
    await fine(server.put('Ideas/New.md', 'one\n', AI))
    await fine(server.rename('Ideas/New.md', 'Ideas/Newer.md', AI))
    await fine(server.remove('Ideas/Newer.md', AI))
    const [removed, renamed, created] = await server.list({ path: 'Ideas/Newer.md' })
    const hash = hashOf('one\n')
    expect(created).toMatchObject({ action: 'create', path: 'Ideas/New.md', after: hash, size: 4, actor: HELPER })
    expect(created).not.toHaveProperty('before')
    expect(renamed).toMatchObject({ action: 'rename', path: 'Ideas/Newer.md', from: 'Ideas/New.md', after: hash })
    expect(renamed).not.toHaveProperty('before')
    expect(removed).toMatchObject({ action: 'remove', path: 'Ideas/Newer.md', before: hash })
    expect(removed).not.toHaveProperty('after')
    for (const entry of [created, renamed, removed]) {
      expect(entry).not.toHaveProperty('noBefore')
      expect(entry).not.toHaveProperty('noAfter')
      expect(entry).not.toHaveProperty('late')
    }
    expect(await textOf(server, created.id, 'after')).toBe('one\n')
    expect(await textOf(server, removed.id, 'before')).toBe('one\n')
  })

  it('has no entry for a save that changes nothing, whatever it was made on, nor for one that is refused', async () => {
    const before = await server.list()
    const text = (await vault.read('Work/Plan.md')).toString()
    await fine(server.put('Work/Plan.md', text, AI))
    await fine(server.put('Work/Plan.md', text, { ...AI, 'if-match': `"${hashOf('something else')}"` }))
    expect((await server.put('Work/Plan.md', 'other\n', { ...AI, 'if-match': `"${hashOf('something else')}"` })).status).toBe(409)
    expect((await server.remove('Work/Plan.md', { ...AI, 'if-match': `"${hashOf('something else')}"` })).status).toBe(409)
    expect((await server.remove('Work/Nowhere.md', AI)).status).toBe(404)
    expect((await server.rename('Work/Nowhere.md', 'Work/There.md', AI)).status).toBe(404)
    expect(await server.list()).toEqual(before)
    expect((await vault.read('Work/Plan.md')).toString()).toBe(text)
  })

  it('stands on disk as it was answered, and nobody else may read it', async () => {
    const listed = (await server.list()).map(({ undone: _undone, textKept: _kept, ...entry }) => entry)
    const lines = await vault.lines()
    expect(listed.length).toBeGreaterThan(3)
    expect([...lines].sort((a, b) => (a.id < b.id ? 1 : -1))).toEqual(listed)
    for (const line of lines) expect(Object.keys(line)).toEqual(KEYS.filter((key) => key in line))

    const device = (await readFile(join(vault.home, 'pc', 'device'), 'utf8')).trim()
    expect(device).toMatch(/^[0-9a-f]{8}$/)
    const months = new Set(lines.map(({ time }) => `${new Date(time).toISOString().slice(0, 7)}.${device}.ndjson`))
    const logs = await vault.logs()
    expect(logs.map(({ name }) => name)).toEqual([...months].sort())
    // Each line is one write that begins and ends a line, so that a torn one
    // costs only itself.
    for (const { text } of logs) expect(text).toMatch(/^(\n\{[^\n]*\}\n)+$/)
    expect(await readFile(join(vault.history, '.gitignore'), 'utf8')).toBe('*\n')

    for (const [hash, text] of await vault.texts()) expect(hashOf(text)).toBe(hash)
    if (process.platform === 'win32') return
    expect((await stat(vault.history)).mode & 0o777).toBe(0o700)
    for (const name of await readdir(vault.history, { recursive: true })) {
      const { mode } = await stat(join(vault.history, name)).catch(() => ({ mode: 0 }))
      if (mode) expect((mode & 0o777).toString(8), name).toBe((mode & 0o170000) === 0o040000 ? '700' : '600')
    }
  })

  it('is kept from git again when another program took away the file that says so', async () => {
    const other = await newVault({})
    await mkdir(other.history, { recursive: true })
    const one = await other.open()
    await fine(one.put('A.md', 'one\n'))
    expect(await readFile(join(other.history, '.gitignore'), 'utf8')).toBe('*\n')
  })

  it('is no part of the notes', async () => {
    const { files } = await (await server.call('/api/files')).json()
    expect(files.filter((/** @type {any} */ file) => file.path.includes('.spacelink'))).toEqual([])
    expect(await (await server.call('/api/bundle')).text()).not.toContain('.spacelink')
    const [{ name }] = await vault.logs()
    for (const path of [`.spacelink/history/${name}`, '.spacelink/history/.gitignore']) {
      expect((await server.call(`/api/file?path=${path}`)).status).toBe(400)
      expect((await server.put(path, 'x')).status).toBe(400)
      expect((await server.remove(path)).status).toBe(400)
    }
  })

  it('is told to nobody without a credential', async () => {
    const [{ id }] = await server.list()
    for (const [path, method] of [['/api/history', 'GET'], [`/api/history/text?id=${id}&side=after`, 'GET'], ['/api/history/forget', 'POST']]) {
      expect((await fetch(`${server.base}${path}`, { method })).status, path).toBe(401)
      // Only the change stream takes the token from the address.
      expect((await fetch(`${server.base}${path}${path.includes('?') ? '&' : '?'}token=${TOKEN}`, { method })).status, path).toBe(401)
    }
  })

  it('lets an app of another origin send what the history needs', async () => {
    const answer = await fetch(`${server.base}/api/file?path=Home.md`, { method: 'OPTIONS', headers: { origin: 'https://notes.example' } })
    const allowed = String(answer.headers.get('access-control-allow-headers')).split(/,\s*/)
    expect(allowed).toEqual(expect.arrayContaining([
      'authorization', 'content-type', 'if-match', 'x-spacelink-client', 'x-spacelink-device',
      'x-spacelink-actor', 'x-spacelink-actor-name', 'x-spacelink-session',
      'x-spacelink-undo', 'x-spacelink-restore', 'x-spacelink-proposal', 'x-spacelink-why', 'x-spacelink-task',
    ]))
  })
})

describe('why something was changed, and for which task', { timeout: 60_000 }, () => {
  const WHY = 'The contract runs until June — “at the latest”, says Ana 茶.'
  const TASK = 'Memory/Tasks/Rent, 2nd floor.md'

  it('is kept with every kind of change, by an AI and by a person', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const server = await vault.open()
    await vault.copied()
    for (const [who, headers] of /** @type {const} */ ([['ai', AI], ['person', PERSON]])) {
      const said = { ...headers, ...because(WHY, TASK) }
      await fine(server.put('Home.md', `by ${who}\n`, said))
      await fine(server.put(`${who}.md`, 'new\n', said))
      await fine(server.rename(`${who}.md`, `${who} 2.md`, said))
      await fine(server.remove(`${who} 2.md`, said))
      const entries = (await server.list()).slice(0, 4)
      expect(entries.map(inShort)).toEqual([`${who} remove ${who} 2.md`, `${who} rename ${who} 2.md`, `${who} create ${who}.md`, `${who} edit Home.md`])
      for (const entry of entries) expect(entry, entry.action).toMatchObject({ why: WHY, task: TASK })
    }
    // On disk as it was answered, for whoever opens the folder next.
    for (const line of await vault.lines()) {
      expect(line).toMatchObject({ why: WHY, task: TASK })
      expect(Object.keys(line)).toEqual(KEYS.filter((key) => key in line))
    }
    const before = await server.list()
    await server.stop()
    expect(await (await vault.open()).list()).toEqual(before)
  })

  it('may be one of the two, or neither, and nothing is made up', async () => {
    const vault = await newVault()
    const server = await vault.open()
    await fine(server.put('Why.md', 'x\n', { ...AI, ...because('Only this.') }))
    await fine(server.put('Task.md', 'x\n', { ...AI, ...because(undefined, TASK) }))
    await fine(server.put('None.md', 'x\n', AI))
    await fine(server.put('Blank.md', 'x\n', { ...AI, ...because(' \n ', '') }))
    const [blank, none, task, why] = await server.list()
    expect(why).toMatchObject({ why: 'Only this.' })
    expect(why).not.toHaveProperty('task')
    expect(task).toMatchObject({ task: TASK })
    expect(task).not.toHaveProperty('why')
    for (const entry of [blank, none]) {
      expect(entry).not.toHaveProperty('why')
      expect(entry).not.toHaveProperty('task')
    }
  })

  it('is one line of at most 300 characters', async () => {
    const vault = await newVault()
    const server = await vault.open()
    let count = 0
    const kept = async (/** @type {string} */ why) => {
      const path = `${(count += 1)}.md`
      await fine(server.put(path, 'x\n', { ...AI, ...because(why) }))
      return (await server.list({ path }))[0].why
    }
    expect(await kept('one\ntwo\tthree\u0007four')).toBe('one two three four')
    expect(await kept('  at both ends \n')).toBe('at both ends')
    expect(await kept('x'.repeat(300))).toBe('x'.repeat(300))
    expect(await kept('x'.repeat(301))).toBe('x'.repeat(300))
    // Characters, and not halves of them.
    expect([...(await kept('🍵'.repeat(400)))]).toEqual(Array(300).fill('🍵'))
    expect(await kept('<b>not **markup**</b>')).toBe('<b>not **markup**</b>')
    // With nothing in it that a person does not see and an AI does.
    expect(await kept('As\u200bked \u{e0041}\u{e0042}for.\u202e')).toBe('Asked for.')
    for (const blank of ['\u200b\u200b', '\u200d', ' \u2060\ufeff ', '\u2800']) expect(await kept(blank)).toBeUndefined()
  })

  it('never stops a save, whatever is sent', async () => {
    const vault = await newVault()
    const server = await vault.open()
    const long = `${'a/'.repeat(500)}b.md`
    for (const [index, [sent, why, task]] of /** @type {[string, string?, string?][]} */ ([
      ['%'], ['%FF'], ['%E0%A4%A'], ['%00'], ['%20%20'],
      // Half a path would name another note, so one that is too long names none.
      ['x'.repeat(4_000), 'x'.repeat(300)],
      [encodeURIComponent(long), long.slice(0, 300)],
      ['..%2F..%2Fx.md', '../../x.md'],
      ['.spacelink%2Fx.md', '.spacelink/x.md'],
      ['two%0Alines.md', 'two lines.md'],
      // Nobody would see which of two notes it is.
      ['Work%2FTa%E2%80%8Bsk.md', 'Work/Task.md'],
      ['%E2%80%AEdm.ksaT', 'dm.ksaT'],
      // Written as a rule for its folder would find it.
      ['.%2FWork%2F%2FTask.md', './Work//Task.md', 'Work/Task.md'],
      ['Not%20there.md', 'Not there.md', 'Not there.md'],
      ['%F0%9F%91%A9%E2%80%8D%F0%9F%92%BB.md', '👩\u200d💻.md', '👩\u200d💻.md'],
    ]).entries()) {
      const path = `${index}.md`
      await fine(server.put(path, 'x\n', { ...AI, 'x-spacelink-why': sent, 'x-spacelink-task': sent }))
      const [entry] = await server.list({ path })
      expect(entry, sent.slice(0, 20)).toMatchObject({ action: 'create', path, actor: HELPER })
      expect([entry.why, entry.task], sent.slice(0, 20)).toEqual([why, task])
    }
  })

  it('keeps a save by itself, which would have been joined with the ones around it', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const server = await vault.open()
    await vault.copied()
    await fine(server.put('Home.md', 'typed 1\n'))
    await fine(server.put('Home.md', 'typed 2\n'))
    await fine(server.put('Home.md', 'brought back\n', { ...PERSON, ...because('Brought back from 3 December 2026.') }))
    await fine(server.put('Home.md', 'typed 3\n'))
    await fine(server.put('Home.md', 'typed 4\n'))
    await fine(server.put('Home.md', 'for a task\n', { ...PERSON, ...because(undefined, TASK) }))
    await fine(server.put('Home.md', 'typed 5\n'))
    expect((await server.list()).map(({ after, saves, why, task }) => [after, saves ?? 1, why ?? task])).toEqual([
      [hashOf('typed 5\n'), 1, undefined],
      [hashOf('for a task\n'), 1, TASK],
      [hashOf('typed 4\n'), 2, undefined],
      [hashOf('brought back\n'), 1, 'Brought back from 3 December 2026.'],
      [hashOf('typed 2\n'), 2, undefined],
    ])
  })

  it('no longer names a task whose history was erased, and still says why', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const server = await vault.open()
    await vault.copied()
    await fine(server.put('Secret task.md', 'x\n', AI))
    await fine(server.put('Home.md', 'one\n', { ...AI, ...because('Asked for.', 'Secret task.md') }))
    await fine(server.put('Home.md', 'two\n', { ...AI, ...because('Asked for too.', TASK) }))
    // Not a line of this PC, so it stays on the disk, and is not told either.
    const time = Date.now() - 60_000
    await vault.fromAnotherPc('0badcafe', { v: 1, id: idAt(time, '00000001'), time, action: 'create', path: 'Theirs.md', after: hashOf('t'), size: 1, actor: OWNER, why: 'Theirs.', task: 'Secret task.md' }, ['t'])
    expect((await server.list({ path: 'Theirs.md' }))[0]).toMatchObject({ why: 'Theirs.', task: 'Secret task.md' })
    await fine(server.forget('Secret task.md', { ...PERSON, ...because('Not in the line of an erasing.', TASK) }))
    const [two, one, ...others] = await server.list({ path: 'Home.md' })
    expect(others).toEqual([])
    expect(two).toMatchObject({ why: 'Asked for too.', task: TASK })
    expect(one).toMatchObject({ why: 'Asked for.', before: hashOf('home\n'), after: hashOf('one\n') })
    expect(one).not.toHaveProperty('task')
    const [theirs] = await server.list({ path: 'Theirs.md' })
    expect(theirs).toMatchObject({ why: 'Theirs.' })
    expect(theirs).not.toHaveProperty('task')
    const [erasing] = (await vault.lines()).filter(({ action }) => action === 'forget')
    expect(erasing).not.toHaveProperty('why')
    expect(erasing).not.toHaveProperty('task')
    expect((await vault.logs()).filter(({ name, text }) => !name.includes('0badcafe') && text.includes('"task":"Secret task.md"'))).toEqual([])
    await server.stop()
    expect((await (await vault.open()).list({ path: 'Home.md' })).map(({ task }) => task)).toEqual([TASK, undefined])
  })

  it.skipIf(!EXTERNAL)('is made the same of by both servers, also where nobody would send it', async () => {
    const sent = ['', '%', '%FF', 'plain words', '%20%20', '%0A', '%0D%0Atwo%0D%0A%0D%0Alines', '%00', '%1B%5B31mred', '%C2%85%E2%80%A8%E2%80%A9', '%E2%80%AEturned%20round', '%EF%BB%BFmark', '%F0%9F%8D%B5'.repeat(302), 'a'.repeat(299) + '%20b', 'a'.repeat(1_001),
      `${'a/'.repeat(500)}b.md`, '../x.md', '/x.md', 'x', '.spacelink/x.md', '.%2FHome.md', 'A%2F%2FB.md', 'C%3A%5Cx.md', 'cafe%CC%81.md', '%22', '%5C', '+']
    const said = []
    for (const command of [NODE_SERVER, serverCommand()]) {
      const vault = await newVault()
      const server = await vault.open({ command })
      /** @type {Record<string, any>} */
      const kept = {}
      for (const [index, value] of sent.entries()) {
        await fine(server.put(`${index}.md`, 'x\n', { ...AI, 'x-spacelink-why': value, 'x-spacelink-task': value }))
        const [{ why, task }] = await server.list({ path: `${index}.md` })
        kept[`${index} ${value.slice(0, 40)}`] = { why, task }
      }
      said.push(kept)
      await server.stop()
    }
    expect(said[0]).toEqual(said[1])
  })
})

describe('who made a change', { timeout: 60_000 }, () => {
  /** @type {Vault} */
  let vault
  /** @type {Opened} */
  let server
  beforeAll(async () => {
    vault = await vaultWith({})
    server = await vault.open()
  })
  afterAll(() => vault.close())

  let count = 0
  /** Who a change with these headers is said to be by. @param {Record<string, string>} headers */
  async function madeBy(headers) {
    const path = `Who ${(count += 1)}.md`
    await fine(server.put(path, 'x\n', headers))
    const [entry] = await server.list({ path })
    return entry
  }

  it('is the owner for the access token, with the device it says it is', async () => {
    expect((await madeBy(PERSON)).actor).toEqual(OWNER)
    const { actor, ...entry } = await madeBy({})
    expect(actor).toEqual({ kind: 'person', id: 'owner', name: 'Owner', via: 'token' })
    expect(entry).not.toHaveProperty('session')
  })

  it('is an AI when it says so, however badly', async () => {
    const nobody = { kind: 'ai', id: 'ai-app', name: 'An AI app', via: 'app' }
    expect((await madeBy(AI)).actor).toEqual(HELPER)
    expect((await madeBy({ ...PERSON, 'x-spacelink-actor': 'my-helper' })).actor).toMatchObject({ kind: 'ai', id: 'my-helper', via: 'app' })
    // A mistake must not turn an AI into the owner.
    for (const wrong of ['My Helper', 'MY-HELPER', 'a'.repeat(41), 'x/y', '']) {
      const { actor } = await madeBy({ 'x-spacelink-actor': wrong })
      expect(actor, JSON.stringify(wrong)).toEqual(nobody)
    }
    expect((await madeBy({ 'x-spacelink-actor': 'a'.repeat(40) })).actor.id).toBe('a'.repeat(40))
  })

  it('is an AI for every memory command from before there was a history', async () => {
    const { actor, session } = await madeBy({ 'x-spacelink-client': 'assistant' })
    expect(actor).toEqual({ kind: 'ai', id: 'ai-app', name: 'An AI app', via: 'app' })
    expect(session).toBe('none')
  })

  it('has the name an AI gives itself, as one line of at most 64 characters', async () => {
    const named = async (/** @type {string} */ name) =>
      (await madeBy({ 'x-spacelink-actor': 'my-helper', 'x-spacelink-actor-name': name })).actor.name
    expect(await named(encodeURIComponent('Café 茶'))).toBe('Café 茶')
    expect(await named(encodeURIComponent('one\ntwo\u202e\u001b[31m'))).toBe('onetwo[31m')
    // Two that look the same are the same, and one that nobody sees is none.
    expect(await named(encodeURIComponent('My\u200b Helper\u2060\ufeff'))).toBe('My Helper')
    expect(await named(encodeURIComponent('\u{1f469}\u200d\u{1f52c}'))).toBe('\u{1f469}\u200d\u{1f52c}')
    expect(await named(encodeURIComponent('\u200b\u3164'))).toBe('my-helper')
    // An emoji stays whole, and none of them carries a text.
    const emoji = JSON.parse(await readFile(new URL('./testing/fixtures/emoji-cases.json', import.meta.url), 'utf8'))
    for (const { about, sent, kept = sent, longest } of emoji) {
      if (longest === undefined) expect(await named(encodeURIComponent(sent)), about).toBe(kept)
    }
    expect([...(await named(encodeURIComponent('茶'.repeat(70))))]).toHaveLength(64)
    expect([...(await named(encodeURIComponent('🍵'.repeat(70))))]).toEqual(Array(64).fill('🍵'))
  })

  it('groups what an AI does by the session it names, and by none when that is no name', async () => {
    const session = async (/** @type {Record<string, string>} */ headers) => (await madeBy({ 'x-spacelink-actor': 'my-helper', ...headers })).session
    expect(await session({ 'x-spacelink-session': 'aB3_-'.padEnd(64, 'x') })).toBe('aB3_-'.padEnd(64, 'x'))
    expect(await session({})).toBe('none')
    expect(await session({ 'x-spacelink-session': 'two words' })).toBe('none')
    expect(await session({ 'x-spacelink-session': 'x'.repeat(65) })).toBe('none')
  })

  it('is told apart by the filters', async () => {
    const all = await server.list()
    const ais = await server.list({ kind: 'ai' })
    const people = await server.list({ kind: 'person' })
    expect(ais.length).toBeGreaterThan(5)
    expect(people.length).toBeGreaterThan(1)
    expect(ais).toEqual(all.filter(({ actor }) => actor.kind === 'ai'))
    expect(people).toEqual(all.filter(({ actor }) => actor.kind === 'person'))
    expect(await server.list({ kind: 'outside' })).toEqual([])
    expect(await server.list({ actor: 'ai-app' })).toEqual(all.filter(({ actor }) => actor.id === 'ai-app'))
    expect(await server.list({ session: 'talk-1' })).toEqual(all.filter(({ session }) => session === 'talk-1'))
    const [{ time }] = all.slice(3)
    expect(await server.list({ since: time })).toEqual(all.filter((entry) => entry.time >= time))
    expect(await server.list({ until: time })).toEqual(all.filter((entry) => entry.time <= time))
  })

  it('comes in pages, newest first', async () => {
    const all = await server.list()
    const seen = []
    let before
    for (let page = 0; page < 40; page += 1) {
      const answer = await (await server.call(`/api/history?limit=3${before ? `&before=${before}` : ''}`)).json()
      expect(answer.entries.length).toBeLessThanOrEqual(3)
      seen.push(...answer.entries)
      if (!answer.next) break
      expect(answer.next).toBe(answer.entries.at(-1).id)
      before = answer.next
    }
    expect(seen).toEqual(all)
    expect(all.map(({ id }) => id)).toEqual(all.map(({ id }) => id).sort().reverse())
  })

  it('refuses a number of entries that is none', async () => {
    for (const limit of ['0', '501', 'abc', '-1']) {
      expect(await refusal(server.call(`/api/history?limit=${limit}`)), limit).toEqual({
        status: 400,
        error: 'limit must be a number from 1 to 500.',
      })
    }
    for (const limit of [1, 500]) expect((await server.call(`/api/history?limit=${limit}`)).status).toBe(200)
  })

  it('has no text for a change that is not there', async () => {
    for (const id of [idAt(Date.now(), '00000000'), 'nonsense', '../../Home.md', '']) {
      expect(await refusal(server.text(id, 'before')), id).toEqual({ status: 404, error: 'There is no such change.' })
    }
  })
})

describe('the account a change was made with', { timeout: 60_000 }, () => {
  it('is named, with the device it signed in on, and has a history of its own', async () => {
    const vault = await newVault({ 'Mine.md': 'the owner’s\n' })
    const theirs = join(vault.home, 'Theirs')
    await mkdir(theirs)
    await mkdir(join(vault.home, 'pc'))
    const email = 'rina@example.com'
    const password = 'a long enough password'
    const added = await runCli(['--vault', theirs, '--accounts', join(vault.home, 'pc', 'accounts.json'), '--add-account', email, '--password', password])
    expect(added.code, added.err).toBe(0)
    const { accounts } = JSON.parse(await readFile(join(vault.home, 'pc', 'accounts.json'), 'utf8'))

    const server = await vault.open()
    const signedIn = await fetch(`${server.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'x-spacelink-device': 'a phone' },
      body: JSON.stringify({ email, password }),
    })
    const { token } = await signedIn.json()
    const theirHeaders = { authorization: `Bearer ${token}` }
    await fine(server.put('Note.md', 'one\n', { ...theirHeaders, 'x-spacelink-device': 'something else' }))
    await fine(server.put('Note.md', 'two\n', { ...theirHeaders, ...AI }))
    await fine(server.put('Mine.md', 'mine\n'))

    const [byAi, byRina, ...others] = await server.list({}, theirHeaders)
    expect(others).toEqual([])
    expect(byRina.actor).toEqual({ kind: 'person', id: accounts[0].id, name: email, via: 'account', device: 'a phone' })
    expect(byAi.actor).toEqual(HELPER)
    expect((await server.list()).map(inShort)).toEqual(['person edit Mine.md'])
    // Neither the entry nor its text can be asked for from the other vault.
    expect((await server.text(byRina.id, 'after')).status).toBe(404)
    expect(await readdir(join(theirs, '.spacelink'))).toContain('history')
  })
})

describe('the saves of a person', { timeout: 60_000 }, () => {
  it('are one entry while they type, and an AI’s one each', async () => {
    const vault = await newVault({ 'Diary.md': 'start\n', 'Log.md': 'start\n' })
    const server = await vault.open()
    await vault.copied()
    for (let save = 1; save <= 20; save += 1) {
      await fine(server.put('Diary.md', `start\n${'word '.repeat(save)}\n`))
      await fine(server.put('Log.md', `start\n${'word '.repeat(save)}\n`, AI))
    }
    const last = `start\n${'word '.repeat(20)}\n`
    const people = await server.list({ kind: 'person' })
    expect(people).toHaveLength(1)
    expect(people[0]).toMatchObject({ action: 'edit', before: hashOf('start\n'), after: hashOf(last), saves: 20, actor: OWNER, textKept: true })
    expect(people[0].until).toBeGreaterThanOrEqual(people[0].time)
    expect(await textOf(server, people[0].id, 'before')).toBe('start\n')
    expect(await textOf(server, people[0].id, 'after')).toBe(last)

    const ais = await server.list({ path: 'Log.md' })
    expect(ais).toHaveLength(20)
    ais.forEach((entry, index) => {
      expect(entry).not.toHaveProperty('saves')
      expect(entry.before).toBe(ais[index + 1]?.after ?? hashOf('start\n'))
    })

    // And it is all on disk once the server has stopped.
    await server.stop()
    const written = (await vault.lines()).filter(({ id }) => id === people[0].id).at(-1)
    const { undone: _undone, textKept: _kept, ...listed } = people[0]
    expect(written).toEqual(listed)
    expect((await vault.texts()).get(hashOf(last))?.toString()).toBe(last)
  })

  it('are not joined across the change of anybody else, whose own before is what was typed last', async () => {
    const vault = await newVault({ 'Shared.md': '0\n' })
    const server = await vault.open()
    await vault.copied()
    await fine(server.put('Shared.md', '1\n'))
    await fine(server.put('Shared.md', '2\n'))
    await fine(server.put('Shared.md', '3\n', AI))
    await fine(server.put('Shared.md', '4\n'))
    await fine(server.put('Shared.md', '5\n'))
    await fine(server.put('Shared.md', '6\n', { ...PERSON, 'x-spacelink-client': 'window-2' }))
    await vault.write('Shared.md', '7\n')
    expect(await until(async () => (await server.list({ kind: 'outside' })).length > 0), 'the edit outside was not seen').toBe(true)
    await fine(server.put('Shared.md', '8\n'))
    await fine(server.rename('Shared.md', 'Moved.md'))
    await fine(server.put('Moved.md', '9\n'))

    const entries = (await server.list({ path: 'Moved.md' })).reverse()
    expect(entries.map(inShort)).toEqual([
      'person edit Shared.md', 'ai edit Shared.md', 'person edit Shared.md', 'person edit Shared.md',
      'outside edit Shared.md', 'person edit Shared.md', 'person rename Moved.md', 'person edit Moved.md',
    ])
    const texts = []
    for (const { id, action } of entries.filter(({ action }) => action !== 'rename')) {
      expect(action).toBe('edit')
      texts.push((await textOf(server, id, 'before')).trim() + (await textOf(server, id, 'after')).trim())
    }
    expect(texts).toEqual(['02', '23', '35', '56', '67', '78', '89'])
  })

  it('begin after the one that made the note', async () => {
    const vault = await newVault()
    const server = await vault.open()
    for (const text of ['a', 'ab', 'abc']) await fine(server.put('New.md', text))
    const [edits, created, ...others] = await server.list()
    expect(others).toEqual([])
    expect(created).toMatchObject({ action: 'create', after: hashOf('a') })
    expect(edits).toMatchObject({ action: 'edit', before: hashOf('a'), after: hashOf('abc'), saves: 2 })
  })
})

describe('taking a change back', { timeout: 60_000 }, () => {
  /** @type {Vault} */
  let vault
  /** @type {Opened} */
  let server
  beforeAll(async () => {
    vault = await vaultWith({ 'Plan.md': 'old\n', 'Gone.md': 'gone\n', 'Name.md': 'name\n' })
    server = await vault.open()
    await vault.copied()
  })
  afterAll(() => vault.close())

  const undoing = (/** @type {string[]} */ ...ids) => ({ ...PERSON, 'x-spacelink-undo': ids.join(',') })

  it('is a change of its own, which can be taken back too', async () => {
    await fine(server.put('Plan.md', 'new\n', AI))
    const [change] = await server.list({ path: 'Plan.md' })
    expect(change.undone).toBe(false)

    await fine(server.put('Plan.md', 'old\n', undoing(change.id)))
    const [undo] = await server.list({ path: 'Plan.md' })
    expect(undo).toMatchObject({ action: 'edit', actor: OWNER, undoes: [change.id], after: change.before, undone: false })
    const undone = async () => Object.fromEntries((await server.list({ path: 'Plan.md' })).map((entry) => [entry.id, entry.undone]))
    expect(await undone()).toEqual({ [change.id]: true, [undo.id]: false })

    await fine(server.put('Plan.md', 'new\n', undoing(undo.id)))
    const [redo] = await server.list({ path: 'Plan.md' })
    expect(await undone()).toEqual({ [change.id]: false, [undo.id]: true, [redo.id]: false })

    await server.stop()
    server = await vault.open()
    expect(await undone(), 'after a restart').toEqual({ [change.id]: false, [undo.id]: true, [redo.id]: false })
  })

  it('works for a deletion, a new note and a rename, and for several at once', async () => {
    await fine(server.put('Made.md', 'made\n', AI))
    await fine(server.remove('Gone.md', AI))
    await fine(server.rename('Name.md', 'Other name.md', AI))
    const [renamed, removed, created] = await server.list({ limit: 3 })
    await fine(server.remove('Made.md', undoing(created.id)))
    await fine(server.put('Gone.md', await textOf(server, removed.id, 'before'), undoing(removed.id)))
    await fine(server.rename('Other name.md', 'Name.md', undoing(renamed.id)))
    const [back, again, away] = await server.list({ limit: 3 })
    expect(away).toMatchObject({ action: 'remove', path: 'Made.md', undoes: [created.id] })
    expect(again).toMatchObject({ action: 'create', path: 'Gone.md', undoes: [removed.id] })
    expect(back).toMatchObject({ action: 'rename', path: 'Name.md', from: 'Other name.md', undoes: [renamed.id] })
    const of = async (/** @type {string[]} */ ids) => (await server.list()).filter(({ id }) => ids.includes(id)).map(({ undone }) => undone)
    expect(await of([created.id, removed.id, renamed.id])).toEqual([true, true, true])

    await fine(server.put('Several.md', '1', AI))
    await fine(server.put('Several.md', '2', AI))
    await fine(server.put('Several.md', '3', AI))
    const [third, second] = await server.list({ path: 'Several.md' })
    await fine(server.put('Several.md', '1', undoing(third.id, second.id)))
    expect((await server.list({ path: 'Several.md' })).map(({ undone }) => undone)).toEqual([false, true, true, false])
    expect((await server.list({ path: 'Several.md' }))[0].undoes).toEqual([third.id, second.id])
  })

  it('and putting an old version back are never joined with the saves around them', async () => {
    await fine(server.put('Typed.md', '1'))
    await fine(server.put('Typed.md', '12'))
    await fine(server.put('Typed.md', '123'))
    const [typed, first] = await server.list({ path: 'Typed.md' })
    await fine(server.put('Typed.md', '1', undoing(typed.id)))
    await fine(server.put('Typed.md', '14'))
    await fine(server.put('Typed.md', '12', { ...PERSON, 'x-spacelink-restore': first.id }))
    await fine(server.put('Typed.md', '125'))
    const entries = (await server.list({ path: 'Typed.md' })).reverse()
    expect(entries).toHaveLength(6)
    expect(entries.map(({ undoes, restores }) => undoes?.[0] ?? restores ?? null)).toEqual([null, null, typed.id, null, first.id, null])
    expect(entries[4]).not.toHaveProperty('undoes')
    expect(entries[4].undone).toBe(false)
    expect(entries.map(({ saves }) => saves ?? 1)).toEqual([1, 2, 1, 1, 1, 1])
  })

  it('refuses a mark that names no change, and leaves the note as it is', async () => {
    const id = idAt(Date.now(), '0a1b2c3d')
    const before = await server.list()
    for (const undo of ['nonsense', '', ',', `${id},`, `${id},nonsense`, Array(101).fill(id).join(',')]) {
      const answer = refusal(server.put('Plan.md', 'must not land\n', { ...PERSON, 'x-spacelink-undo': undo }))
      expect(await answer, undo.slice(0, 40)).toEqual({ status: 400, error: 'X-SpaceLink-Undo does not name a change.' })
    }
    for (const restore of ['nonsense', `${id},${id}`]) {
      expect(await refusal(server.put('Plan.md', 'must not land\n', { ...PERSON, 'x-spacelink-restore': restore }))).toEqual({
        status: 400,
        error: 'X-SpaceLink-Restore does not name a change.',
      })
    }
    expect((await server.remove('Plan.md', { ...PERSON, 'x-spacelink-undo': 'nonsense' })).status).toBe(400)
    expect((await server.rename('Plan.md', 'Elsewhere.md', { ...PERSON, 'x-spacelink-undo': 'nonsense' })).status).toBe(400)
    expect((await vault.read('Plan.md')).toString()).toBe('new\n')
    expect(await server.list()).toEqual(before)
    await fine(server.put('Hundred.md', 'x', { ...PERSON, 'x-spacelink-undo': Array(100).fill(id).join(',') }))
  })

  it('is for people: from an AI the marks count for nothing', async () => {
    const [{ id }] = await server.list({ path: 'Plan.md' })
    for (const mark of [id, 'nonsense']) {
      await fine(server.put('Plan.md', `by an AI ${mark}\n`, { ...AI, 'x-spacelink-undo': mark, 'x-spacelink-restore': mark, 'x-spacelink-proposal': mark }))
      const [entry] = await server.list({ path: 'Plan.md' })
      expect(entry.actor).toEqual(HELPER)
      for (const key of ['undoes', 'restores', 'proposal', 'approvedBy']) expect(entry).not.toHaveProperty(key)
    }
    expect((await server.list({ path: 'Plan.md' })).find((entry) => entry.id === id)?.undone).toBe(false)
  })
})

describe('a note that was renamed', { timeout: 60_000 }, () => {
  it('has the history of its earlier names', async () => {
    const vault = await newVault({ 'A.md': 'a\n', 'Other.md': 'other\n' })
    const server = await vault.open()
    await vault.copied()
    await fine(server.put('A.md', 'a1\n', AI))
    await fine(server.rename('A.md', 'Folder/B.md', AI))
    await fine(server.put('Folder/B.md', 'b1\n', AI))
    await fine(server.rename('Folder/B.md', 'C.md'))
    await fine(server.put('C.md', 'c1\n', AI))
    await fine(server.put('Other.md', 'other 1\n', AI))
    // Another note under the first name, which is none of its business.
    await fine(server.put('A.md', 'somebody else\n', AI))

    expect((await server.list({ path: 'C.md' })).map(inShort)).toEqual([
      'ai edit C.md', 'person rename C.md', 'ai edit Folder/B.md', 'ai rename Folder/B.md', 'ai edit A.md',
    ])
    await server.stop()
    const again = await vault.open()
    expect((await again.list({ path: 'C.md' })).map(inShort)).toHaveLength(5)
    // In pages too, where the rename may be on an earlier page than what it explains.
    const seen = []
    let before = ''
    do {
      const page = await (await again.call(`/api/history?path=C.md&limit=1${before && `&before=${before}`}`)).json()
      seen.push(...page.entries.map(inShort))
      before = page.next ?? ''
    } while (before && seen.length < 10)
    expect(seen).toHaveLength(5)
  })
})

describe('what is changed outside SpaceLink', { timeout: 90_000 }, () => {
  it('is found while it happens, with the text from before', async () => {
    const files = { 'Work/Plan.md': 'plan\n', 'Board.canvas': '{"nodes":[]}', 'List.base': 'views: []\n', 'Old.md': 'old\n', 'Moves.md': 'it moves\n', 'photo.png': Buffer.from([1, 2, 3]) }
    const vault = await newVault(files)
    const server = await vault.open()
    await vault.copied()
    const outside = () => server.list({ kind: 'outside' })
    await vault.write('Work/Plan.md', 'plan, by hand\n')
    await vault.write('Board.canvas', '{"nodes":[1]}')
    await vault.write('List.base', 'views: [1]\n')
    await vault.write('Fresh.md', 'fresh\n')
    await vault.write('photo.png', Buffer.from([4, 5, 6]))
    await unlink(join(vault.root, 'Old.md'))
    await rename(join(vault.root, 'Moves.md'), join(vault.root, 'Work/Moved.md'))
    await until(async () => (await outside()).length >= 7)
    // A rename is known only once nothing more comes of the two halves of it.
    await sleep(2_500)

    const entries = await outside()
    const of = (/** @type {string} */ path) => entries.find((entry) => entry.path === path)
    expect(entries.map(inShort).sort()).toEqual([
      'outside create Fresh.md', 'outside edit Board.canvas', 'outside edit List.base', 'outside edit Work/Plan.md',
      'outside edit photo.png', 'outside remove Old.md', 'outside rename Work/Moved.md',
    ])
    for (const entry of entries) {
      expect(entry.actor).toEqual(OUTSIDE)
      expect(entry.session).toMatch(/^out-./)
      expect(entry).not.toHaveProperty('late')
    }
    expect(new Set(entries.map(({ session }) => session)).size, 'made in one go, and one group').toBe(1)
    expect(of('Work/Moved.md')).toMatchObject({ from: 'Moves.md', after: hashOf('it moves\n') })
    for (const [path, before, after] of [['Work/Plan.md', 'plan\n', 'plan, by hand\n'], ['Board.canvas', '{"nodes":[]}', '{"nodes":[1]}'], ['List.base', 'views: []\n', 'views: [1]\n']]) {
      expect(await textOf(server, of(path).id, 'before')).toBe(before)
      expect(await textOf(server, of(path).id, 'after')).toBe(after)
      expect(of(path).textKept).toBe(true)
    }
    expect(await textOf(server, of('Old.md').id, 'before')).toBe('old\n')
    // Nobody kept what an attachment was before it is changed for the first time.
    expect(of('photo.png')).toMatchObject({ noBefore: 'unknown', textKept: false })
    expect(of('photo.png')).not.toHaveProperty('before')

    await sleep(3_000)
    await vault.write('Work/Plan.md', 'plan, much later\n')
    await until(async () => (await outside()).length > 7)
    const [later] = await outside()
    expect(later).toMatchObject({ path: 'Work/Plan.md', before: hashOf('plan, by hand\n') })
    expect(later.session).not.toBe(of('Work/Plan.md').session)
  })

  it('is a rename for every note moved to another folder, whichever half of it is looked at first', async () => {
    const names = Array.from({ length: 60 }, (_, index) => `Note ${index}.md`)
    const vault = await newVault({
      ...Object.fromEntries(names.map((name) => [`From/${name}`, `text of ${name}\n`])), 'To/There.md': 'there\n',
    })
    const server = await vault.open()
    await vault.copied()
    for (const name of names) {
      await rename(join(vault.root, 'From', name), join(vault.root, 'To', name))
      await sleep(20)
    }
    await until(async () => (await server.list({ kind: 'outside' })).length >= names.length)
    await sleep(2_500)
    const entries = await server.list({ kind: 'outside' })
    expect(entries.map(inShort).filter((line) => !line.startsWith('outside rename To/'))).toEqual([])
    expect(entries).toHaveLength(names.length)
  })

  it('is a rename also for a note moved into a folder that was made for it', async () => {
    const names = Array.from({ length: 10 }, (_, index) => `Note ${index}.md`)
    const vault = await newVault(Object.fromEntries(names.map((name) => [name, `text of ${name}\n`])))
    const server = await vault.open()
    await vault.copied()
    for (const [index, name] of names.entries()) {
      await mkdir(join(vault.root, `Made ${index}`))
      await rename(join(vault.root, name), join(vault.root, `Made ${index}`, name))
      await sleep(100)
    }
    await until(async () => (await server.list({ kind: 'outside' })).length >= names.length)
    await sleep(2_500)
    expect((await server.list({ kind: 'outside' })).map(inShort).reverse()).toEqual(names.map((name, index) => `outside rename Made ${index}/${name}`))
  })

  it('does not count what SpaceLink itself writes', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const server = await vault.open()
    await vault.copied()
    for (let round = 0; round < 10; round += 1) {
      await fine(server.put('Home.md', `person ${round}\n`))
      await fine(server.put('Home.md', `AI ${round}\n`, AI))
      await fine(server.put(`Folder ${round}/Note.md`, `${round}\n`, AI))
      await fine(server.rename(`Folder ${round}/Note.md`, `Folder ${round}/Moved.md`, AI))
    }
    await fine(server.remove('Folder 1/Moved.md'))
    await sleep(3_000)
    expect(await server.list({ kind: 'outside' })).toEqual([])
    expect(await server.list({ path: 'Home.md' })).toHaveLength(20)
  })

  it('is not hidden inside the change of an AI that comes right after it', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const server = await vault.open()
    await vault.copied()
    await vault.write('Home.md', 'by hand\n')
    await fine(server.put('Home.md', 'by an AI\n', AI))
    await sleep(2_000)
    const entries = await server.list({ path: 'Home.md' })
    expect(entries.map(inShort)).toEqual(['ai edit Home.md', 'outside edit Home.md'])
    expect(entries[1]).toMatchObject({ before: hashOf('home\n'), after: hashOf('by hand\n') })
    expect(entries[0]).toMatchObject({ before: hashOf('by hand\n'), after: hashOf('by an AI\n') })
    expect(await textOf(server, entries[1].id, 'before')).toBe('home\n')
  })

  it('is found at the next start when no server was running', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Gone.md': 'gone\n', 'Same.md': 'same\n', 'Board.canvas': '{}' })
    const first = await vault.open()
    await vault.copied()
    await fine(first.put('Saved.md', 'saved\n'))
    await fine(first.put('Saved.md', 'saved twice\n'))
    const before = await first.list()
    await first.stop()

    const closed = Date.now()
    await vault.write('Home.md', 'by hand\n')
    await vault.write('Saved.md', 'saved by hand\n')
    await vault.write('Board.canvas', '{ }')
    await vault.write('New.md', 'new\n')
    await unlink(join(vault.root, 'Gone.md'))

    const second = await vault.open()
    const late = () => second.list({ kind: 'outside' })
    await until(async () => (await late()).length >= 5, 30_000)
    await sleep(500)
    const entries = await late()
    expect(entries.map(inShort).sort()).toEqual([
      'outside create New.md', 'outside edit Board.canvas', 'outside edit Home.md', 'outside edit Saved.md', 'outside remove Gone.md',
    ])
    for (const entry of entries) {
      expect(entry).toMatchObject({ late: true, actor: OUTSIDE })
      expect(entry.time).toBeGreaterThanOrEqual(closed)
    }
    const of = (/** @type {string} */ path) => entries.find((entry) => entry.path === path)
    expect(await textOf(second, of('Home.md').id, 'before')).toBe('home\n')
    expect(await textOf(second, of('Saved.md').id, 'before')).toBe('saved twice\n')
    expect(await textOf(second, of('Gone.md').id, 'before')).toBe('gone\n')
    expect(await textOf(second, of('Board.canvas').id, 'before')).toBe('{}')
    expect((await second.list()).filter(({ actor }) => actor.kind !== 'outside')).toEqual(before)

    // Once is enough.
    await second.stop()
    const third = await vault.open()
    await sleep(2_000)
    expect(await third.list({ kind: 'outside' })).toHaveLength(5)
  })

  it('is found there also when somebody made the same change a moment before', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const first = await vault.open()
    await vault.copied()
    // Gone and back, and changed and back: what is found next has been before.
    await fine(first.remove('Home.md'))
    await fine(first.put('Home.md', 'home again\n', AI))
    await fine(first.put('Other.md', 'one\n', AI))
    await fine(first.put('Other.md', 'two\n', AI))
    await first.stop()
    await unlink(join(vault.root, 'Home.md'))
    await vault.write('Other.md', 'one\n')
    const second = await vault.open()
    const outside = () => second.list({ kind: 'outside' })
    await until(async () => (await outside()).length >= 2, 10_000)
    expect((await outside()).map(inShort).sort()).toEqual(['outside edit Other.md', 'outside remove Home.md'])
  })

  it('is no change there that another PC wrote down and whose note is still on its way', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Mark.md': '1\n' })
    const first = await vault.open()
    await vault.copied()
    await first.stop()
    const time = Date.now() + 1_000 // after what this PC knew
    await vault.fromAnotherPc('deadbeef', {
      v: 1, id: idAt(time, '00000001'), time, action: 'edit', path: 'Home.md', before: hashOf('home\n'), after: hashOf('theirs\n'), size: 7, actor: OWNER,
    }, ['theirs\n'])
    await vault.write('Mark.md', '2\n')
    const second = await vault.open()
    const outside = async () => (await second.list({ kind: 'outside' })).map(inShort)
    await until(async () => (await outside()).length > 0)
    await sleep(500)
    expect(await outside()).toEqual(['outside edit Mark.md'])
    await vault.write('Home.md', 'theirs\n')
    await sleep(1_000)
    expect(await outside()).toEqual(['outside edit Mark.md'])
  })
})

describe('the first time a folder is opened', { timeout: 60_000 }, () => {
  it('nobody waits for its notes to be copied, and nothing done meanwhile is missed', async () => {
    const files = Object.fromEntries(Array.from({ length: 2_000 }, (_, index) => [`Folder ${index % 20}/${index}.md`, `note ${index}\n`.repeat(50)]))
    const vault = await newVault(files)
    const server = await vault.open()
    for (const [index, headers] of [PERSON, AI, PERSON, AI].entries()) {
      const path = `Folder ${19 - index}/${1_999 - index}.md`
      const asked = performance.now()
      await fine(server.put(path, `changed ${index}\n`, headers))
      expect(performance.now() - asked, `save ${index}`).toBeLessThan(2_000)
      const [entry, ...others] = await server.list({ path })
      expect(others).toEqual([])
      expect(await textOf(server, entry.id, 'before')).toBe(files[path])
    }
    await until(async () => (await vault.texts()).size >= 2_000, 30_000)
    expect(await server.list()).toHaveLength(4)
  })
})

describe('a folder that goes away', { timeout: 60_000 }, () => {
  it('leaves no trace of a change, neither gone, nor empty in its place, nor back again', async () => {
    const vault = await newVault({ 'A.md': 'a\n', 'Sub/B.md': 'b\n' })
    const server = await vault.open()
    await vault.copied()
    await fine(server.put('A.md', 'a1\n', AI))
    const before = await server.list()
    const aside = join(vault.home, 'Unmounted')

    // The watch looks at the folder every five seconds.
    await rename(vault.root, aside)
    await sleep(7_000)
    expect(await readdir(vault.home), 'made anew by the history').not.toContain('Notes')
    // An empty mount point, as Linux leaves it.
    await mkdir(vault.root)
    await sleep(7_000)
    expect(await server.list()).toEqual([])
    await rm(vault.root, { recursive: true })
    await rename(aside, vault.root)
    await sleep(7_000)

    expect(await until(async () => (await server.list()).length > 0)).toBe(true)
    expect(await server.list()).toEqual(before)
    await fine(server.put('Sub/B.md', 'b1\n', AI))
    const [entry] = await server.list()
    expect(await textOf(server, entry.id, 'before')).toBe('b\n')
  })
})

describe('a server that was killed', { timeout: 120_000 }, () => {
  it('leaves a history that goes on without a gap, and loses nobody’s turn', async () => {
    const vault = await newVault({ 'Diary.md': '0\n' })
    const first = await vault.open()
    await vault.copied()
    for (const text of ['1\n', '2\n', '3\n']) await fine(first.put('Diary.md', text))
    await first.kill()

    const second = await vault.open()
    // The lock of the one before is good for 15 seconds.
    await until(async () => (await second.list({ path: 'Diary.md' }))[0]?.after === hashOf('3\n'), 40_000)
    const entries = (await second.list({ path: 'Diary.md' })).reverse()
    expect(entries[0]).toMatchObject({ before: hashOf('0\n'), actor: OWNER })
    entries.forEach((entry, index) => {
      if (index > 0) expect(entry.before).toBe(entries[index - 1].after)
    })
    expect(entries.at(-1).after).toBe(hashOf('3\n'))
    if (entries.length > 1) expect(entries.at(-1)).toMatchObject({ actor: OUTSIDE, late: true })

    await vault.write('Diary.md', '4\n')
    await until(async () => (await second.list({ path: 'Diary.md' }))[0]?.after === hashOf('4\n'))
    expect((await second.list({ path: 'Diary.md' }))[0]).toMatchObject({ actor: OUTSIDE, before: hashOf('3\n') })
  })
})

describe('two servers on one folder', { timeout: 120_000 }, () => {
  /** @param {Opened} server @param {string} folder @param {number} count */
  const busy = async (server, folder, count) => {
    let next = 0
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (next < count) {
        const mine = (next += 1)
        await fine(server.put(`${folder}/${mine % 10}.md`, `${folder} ${mine}\n`, AI))
      }
    }))
  }

  // The other build of the server may be the second one, on the same lock.
  const pairs = EXTERNAL ? [[serverCommand(), serverCommand(), ''], [NODE_SERVER, serverCommand(), ', one of them Node’s,']] : [[serverCommand(), serverCommand(), '']]
  for (const [first, second, which] of /** @type {[string[], string[], string][]} */ (pairs)) for (const [name, pcs] of /** @type {const} */ ([['of the same PC', ['pc', 'pc']], ['of two PCs', ['pc', 'laptop']]])) {
    it(`${name}${which} lose no entry, tear none, and take none for a change made outside`, async () => {
      const vault = await newVault({ 'Home.md': 'home\n' })
      const one = await vault.open({ pc: pcs[0], command: first })
      await vault.copied()
      const other = await vault.open({ pc: pcs[1], command: second })
      await Promise.all([busy(one, 'One', 200), busy(other, 'Other', 200)])
      await sleep(5_000)
      const entries = await one.list()
      expect(entries.filter(({ actor }) => actor.kind === 'outside').map(inShort)).toEqual([])
      expect(entries).toHaveLength(400)
      expect(await other.list()).toEqual(entries)
      const lines = await vault.lines()
      expect(new Set(lines.map(({ id }) => id)).size).toBeGreaterThanOrEqual(400)
      expect(await vault.logs()).toHaveLength(new Set(pcs).size * new Set(lines.map(({ time }) => new Date(time).getUTCMonth())).size)
    })
  }

  for (const [first, second, which] of /** @type {[string[], string[], string][]} */ (pairs)) it(`join a person’s saves only in one of them${which} and the other takes over when that one is gone`, async () => {
    const vault = await newVault({ 'Home.md': '0\n', 'Work.md': '0\n' })
    const one = await vault.open({ command: first })
    await vault.copied()
    const other = await vault.open({ command: second })
    for (const text of ['1\n', '2\n', '3\n']) {
      await fine(one.put('Home.md', text))
      await fine(other.put('Work.md', text))
    }
    await sleep(2_000)
    expect((await other.list({ path: 'Work.md' })).map(({ saves }) => saves ?? 1)).toEqual([1, 1, 1])
    expect(await one.list({ path: 'Home.md' })).toMatchObject([{ saves: 3 }])

    await one.kill()
    await vault.write('Work.md', 'by hand\n')
    const found = await until(async () => (await other.list({ kind: 'outside', path: 'Work.md' })).length > 0, 45_000)
    expect(found, 'nobody looks at the folder any more').toBe(true)
    expect(await other.list({ kind: 'outside', path: 'Work.md' })).toMatchObject([{ before: hashOf('3\n'), after: hashOf('by hand\n') }])
  })
})

describe('erasing the history of a note', { timeout: 60_000 }, () => {
  const SECRET = 'the password is correct horse battery staple'
  /** Whether it stands anywhere in what the history keeps. @param {Vault} vault */
  const kept = async (vault) => [...(await vault.texts()).values()].some((text) => text.includes(SECRET))

  it('takes its old texts away under every name it had, whoever wrote them down, and nothing else', async () => {
    // What another PC wrote about it a while ago.
    const theirs = `${SECRET}, seen from the laptop\n`
    const vault = await newVault({ 'Bystander.md': 'shared text\n', 'Login.md': theirs })
    const time = Date.now() - 3_600_000
    await vault.fromAnotherPc('deadbeef', {
      v: 1, id: idAt(time, '00000001'), time, action: 'create', path: 'Login.md', after: hashOf(theirs), size: theirs.length, actor: OWNER,
    }, [theirs])
    const server = await vault.open()
    await vault.copied()

    await fine(server.put('Login.md', `${SECRET}\n`, AI))
    await fine(server.rename('Login.md', 'Accounts/Login.md', AI))
    await fine(server.put('Accounts/Login.md', 'shared text\n', AI))
    await fine(server.put('Accounts/Login.md', `${SECRET}, once more\n`))
    await fine(server.put('Accounts/Login.md', 'clean\n'))
    const listed = await server.list({ path: 'Accounts/Login.md' })
    expect(listed).toHaveLength(5)
    expect(await kept(vault)).toBe(true)

    const erased = await fine(server.forget('Accounts/Login.md'))
    expect(await erased.json()).toEqual({ path: 'Accounts/Login.md', forgotten: listed.length })
    expect(await kept(vault), 'the old text is still there').toBe(false)
    expect((await vault.logs()).some(({ text }) => text.includes('correct horse'))).toBe(false)
    expect(await server.list({ path: 'Accounts/Login.md' })).toEqual([])
    expect(await server.list({ path: 'Login.md' })).toEqual([])
    for (const { id } of listed) expect((await server.text(id, 'after')).status).toBe(404)
    expect((await vault.read('Accounts/Login.md')).toString(), 'the note itself stays').toBe('clean\n')

    const line = (await vault.lines()).find(({ action }) => action === 'forget')
    expect(line).toEqual({
      v: 1, id: expect.any(String), time: expect.any(Number), action: 'forget', path: 'Accounts/Login.md',
      names: expect.arrayContaining(['Accounts/Login.md', 'Login.md']), actor: OWNER,
    })
    expect(line.names).toHaveLength(2)

    // The same text in another note is that note's, and is still known.
    await fine(server.put('Bystander.md', 'changed\n', AI))
    const [bystander] = await server.list({ path: 'Bystander.md' })
    expect(await textOf(server, bystander.id, 'before')).toBe('shared text\n')

    // What comes after is remembered like anything else, also after a restart.
    await fine(server.put('Accounts/Login.md', 'clean, and more\n', AI))
    await fine(server.put('Login.md', 'a new note of that name\n', AI))
    await server.stop()
    const again = await vault.open()
    const [since, ...others] = await again.list({ path: 'Accounts/Login.md' })
    expect(others).toEqual([])
    expect(await textOf(again, since.id, 'before')).toBe('clean\n')
    expect((await again.list({ path: 'Login.md' })).map(inShort)).toEqual(['ai create Login.md'])
    expect(await kept(vault)).toBe(false)
  })

  it('leaves the text the note has now, also when it was only just typed', async () => {
    const vault = await newVault({ 'Note.md': 'first\n' })
    const server = await vault.open()
    await vault.copied()
    await fine(server.put('Note.md', 'typed\n'))
    await fine(server.put('Note.md', 'typed more\n'))
    await fine(server.forget('Note.md'))
    await vault.write('Note.md', 'overwritten by a sync program\n')
    await until(async () => (await server.list({ path: 'Note.md' })).length > 0)
    const [outside, ...others] = await server.list({ path: 'Note.md' })
    expect(others).toEqual([])
    expect(outside).toMatchObject({ actor: OUTSIDE, action: 'edit', textKept: true })
    expect(await textOf(server, outside.id, 'before')).toBe('typed more\n')
  })

  it('is for people only', async () => {
    const vault = await newVault()
    const server = await vault.open()
    await fine(server.put('Note.md', 'x\n', AI))
    for (const headers of [AI, { 'x-spacelink-client': 'assistant' }, { 'x-spacelink-actor': 'NOT A NAME' }]) {
      expect(await refusal(server.forget('Note.md', headers))).toEqual({ status: 403, error: 'Only a person can erase history.' })
    }
    expect(await server.list()).toHaveLength(1)
    const nothing = await fine(server.forget('Never there.md'))
    expect(await nothing.json()).toEqual({ path: 'Never there.md', forgotten: 0 })
  })
})

describe('a text too big to keep', { timeout: 60_000 }, () => {
  const tooBig = (/** @type {string} */ path) => `"${path}" is too big to keep a copy of, so an AI cannot change or delete it.`
  const film = Buffer.alloc(9 * MIB, 'film')

  it('stops an AI, which may only rename it, and never a person', async () => {
    const vault = await newVault({ 'film.mp4': film })
    const server = await vault.open()
    expect(await refusal(server.put('film.mp4', 'small', AI))).toEqual({ status: 413, error: tooBig('film.mp4') })
    expect(await refusal(server.remove('film.mp4', AI))).toEqual({ status: 413, error: tooBig('film.mp4') })
    expect(await refusal(server.put('new.mp4', film, AI))).toEqual({ status: 413, error: tooBig('new.mp4') })
    expect((await vault.read('film.mp4')).equals(film)).toBe(true)
    expect((await server.call('/api/file?path=new.mp4')).status).toBe(404)
    expect(await server.list()).toEqual([])

    await fine(server.rename('film.mp4', 'Films/film.mp4', AI))
    await fine(server.put('Films/film.mp4', Buffer.concat([film, Buffer.from('!')])))
    await fine(server.remove('Films/film.mp4'))
    const [removed, edited, renamed, ...others] = await server.list()
    expect(others).toEqual([])
    expect(renamed).toMatchObject({ action: 'rename', from: 'film.mp4', noAfter: 'too-big' })
    expect(edited).toMatchObject({ action: 'edit', noBefore: 'too-big', noAfter: 'too-big', size: 9 * MIB + 1, textKept: false })
    expect(removed).toMatchObject({ action: 'remove', noBefore: 'too-big', textKept: false })
    expect(await refusal(server.text(removed.id, 'before'))).toEqual({ status: 410, error: 'That version is no longer kept.' })
    expect((await vault.texts()).size).toBe(0)
  })

  it('is one of more than 8 MiB', async () => {
    const vault = await newVault()
    const server = await vault.open()
    const most = Buffer.alloc(8 * MIB, 'x')
    await fine(server.put('most.txt', most, AI))
    await fine(server.remove('most.txt', AI))
    const [{ id }] = await server.list()
    expect(Buffer.from(await (await server.text(id, 'before')).arrayBuffer()).equals(most)).toBe(true)
  })

  it('is not the end of a history that has room for it', async () => {
    const vault = await newVault({ 'Mine.md': 'mine\n' })
    const server = await vault.open({ args: ['--history-size', '10'] })
    await vault.copied()
    const mine = Array.from({ length: 4 }, (_, index) => `${index} ${randomBytes(200_000).toString('base64')}`)
    for (const [index, text] of mine.entries()) await fine(server.put('Mine.md', text, { ...PERSON, 'x-spacelink-client': `window-${index}` }))

    // Random, so that it is as big packed as it is said to be.
    let written = 0
    /** @type {{ status: number, error: string } | null} */
    let refused = null
    let last = ''
    while (written < 24 && !refused) {
      const text = randomBytes(750_000).toString('base64')
      const answer = await server.put('Flood.md', text, AI)
      if (answer.status === 200) [last, written] = [text, written + 1]
      else refused = await refusal(answer)
    }
    expect(refused).toEqual({
      status: 503,
      error: 'The change was not saved, because its history is full. The user can give it more room in the settings of SpaceLink.',
    })
    expect((await vault.read('Flood.md')).toString() === last, 'the note as it was').toBe(true)
    const { history } = await server.about()
    expect(history).toEqual({
      working: false,
      days: 90,
      problem: 'History is full. Notes are saved as usual; AI changes are refused until it is given more room in the settings of SpaceLink.',
    })

    const people = await server.list({ kind: 'person' })
    expect(people).toHaveLength(4)
    for (const [index, { id }] of people.reverse().entries()) expect((await textOf(server, id, 'after')) === mine[index]).toBe(true)
    await fine(server.put('Mine.md', 'still mine\n'))
    expect((await server.list({ kind: 'person' }))[0].after).toBe(hashOf('still mine\n'))
  })
})

describe('a log that is damaged', { timeout: 60_000 }, () => {
  it('costs the lines that are, and nothing around them, also while the server runs', async () => {
    const vault = await newVault()
    const server = await vault.open()
    await fine(server.put('A.md', 'a\n', AI))
    const [{ name, text }] = await vault.logs()
    const half = text.trim().slice(0, 60)
    await writeFile(join(vault.history, name), `${text}\nnot JSON at all\n\n[]\n\n"text"\n\nnull\n\n${half}`)
    await fine(server.put('B.md', 'b\n', AI))
    expect((await server.list()).map(inShort)).toEqual(['ai create B.md', 'ai create A.md'])
    // Another PC's, which came with a sync program while this one ran.
    const time = Date.now()
    await vault.fromAnotherPc('0badcafe', { v: 1, id: idAt(time, '00000001'), time, action: 'create', path: 'Theirs.md', after: hashOf('t'), size: 1, actor: OWNER, mood: 'newer' }, ['t'])
    expect((await server.list()).map(({ path }) => path)).toContain('Theirs.md')
    await server.stop()
    const again = await vault.open()
    expect((await again.list({ kind: 'ai' })).map(inShort)).toEqual(['ai create B.md', 'ai create A.md'])
    expect(await textOf(again, (await again.list({ path: 'Theirs.md' }))[0].id, 'after')).toBe('t')
  })

  it('has only the lines and logs that both servers can tell are theirs', async () => {
    const vault = await newVault()
    const time = Date.now() - 60_000
    await mkdir(vault.history, { recursive: true })
    const line = { v: 1, time, action: 'edit', path: 'Note.md', actor: OWNER, before: hashOf('0'), after: hashOf('2') }
    const said = (/** @type {number} */ after, /** @type {any} */ more = {}) => ({ ...line, id: idAt(time + after, '0000000a'), time: time + after, ...more })
    // Somebody typed on; what the line said before they did is said no longer.
    await vault.fromAnotherPc('deadbeef', said(1, { after: hashOf('1') }))
    await vault.fromAnotherPc('deadbeef', said(1, { until: time + 9, saves: 2 }))
    await vault.fromAnotherPc('0badcafe', said(2, { after: hashOf('1'), actor: OUTSIDE, session: 'out-1' }))
    // This one is theirs, seen before their log came.
    await vault.fromAnotherPc('0badcafe', said(3, { actor: OUTSIDE, session: 'out-1' }))
    for (const id of ['one', '', idAt(time, '0000000A'), `${idAt(time, '0000000a')}0`]) await vault.fromAnotherPc('0badcafe', { ...line, id })
    const [{ name }] = await vault.logs()
    for (const other of [name.replace('0badcafe', '0BADCAFE'), '2025-13.0badcafe.ndjson', '2025-00.0badcafe.ndjson', `${name}.bak`]) {
      await writeFile(join(vault.history, other), `\n${JSON.stringify(said(4, { path: 'Not a log.md' }))}\n`)
    }
    const server = await vault.open()
    expect((await server.list()).map(({ id }) => id)).toEqual([idAt(time + 2, '0000000a'), idAt(time + 1, '0000000a')])
  })

  it('is read no further back than the days that are asked for', async () => {
    const vault = await newVault()
    await mkdir(vault.history, { recursive: true })
    for (const [days, name] of [[3, 'Older.md'], [0.5, 'Newer.md']]) {
      const time = Date.now() - Math.round(Number(days) * 86_400_000)
      await vault.fromAnotherPc('0badcafe', { v: 1, id: idAt(time, '00000001'), time, action: 'create', path: name, after: hashOf('t'), size: 1, actor: OWNER }, ['t'])
    }
    const long = await vault.open()
    expect((await long.list()).map(({ path }) => path)).toEqual(['Newer.md', 'Older.md'])
    await long.stop()
    const short = await vault.open({ args: ['--history-days', '1'] })
    expect((await short.list()).map(({ path }) => path)).toEqual(['Newer.md'])
    expect((await short.about()).history).toEqual({ working: true, days: 1 })
  })

  it('says when a text is gone', async () => {
    const vault = await newVault({ 'A.md': 'before\n' })
    const server = await vault.open()
    await vault.copied()
    await fine(server.put('A.md', 'after\n', AI))
    const [{ id, before, after }] = await server.list()
    for (const hash of [before, after]) await unlink(join(vault.history, 'texts', hash.slice(0, 2), `${hash}.gz`))
    await server.stop()
    const again = await vault.open()
    expect(await refusal(again.text(id, 'before'))).toEqual({ status: 410, error: 'That version is no longer kept.' })
    // The note still says it, so it is not lost.
    expect(await textOf(again, id, 'after')).toBe('after\n')
    expect((await again.list({ path: 'A.md' })).at(-1).textKept).toBe(false)
  })
})

/** A vault with the log both servers are held to, on the PC that wrote it. */
async function sharedLog() {
  const expected = JSON.parse(await readFile(join(FIXTURE, 'expected.json'), 'utf8'))
  const vault = await newVault(expected.files)
  await cp(join(FIXTURE, 'history'), vault.history, { recursive: true })
  await mkdir(join(vault.home, 'pc'))
  await writeFile(join(vault.home, 'pc', 'device'), expected.device)
  return { vault, expected }
}

describe('the log of two PCs that both servers are held to', { timeout: 60_000 }, () => {
  it('is read as it is meant', async () => {
    const { vault, expected } = await sharedLog()
    const server = await vault.open({ args: ['--history-days', '3650'] })
    await sleep(2_000)

    for (const { about, query, rules, ids } of expected.lists) {
      if (rules) continue // from step 4 on
      const answer = await (await server.call(`/api/history?${new URLSearchParams(query)}`)).json()
      expect(answer.entries.map(({ id }) => id), about).toEqual(ids)
    }
    const all = await server.list()
    expect(all.filter(({ undone }) => undone).map(({ id }) => id).sort()).toEqual([...expected.undone].sort())
    expect(all.find(({ id }) => id === expected.joined.id)).toMatchObject(expected.joined)
    for (const [id, why] of Object.entries(expected.leftOut)) {
      // What is only told twice may still be asked for by whoever heard of it.
      if (!why.startsWith('outside')) expect((await server.text(id, 'after')).status, `${id}, ${why}`).toBe(404)
    }
    for (const { about, id, side, text } of expected.texts) {
      if (text === null) expect(await refusal(server.text(id, side)), about).toEqual({ status: 410, error: 'That version is no longer kept.' })
      else expect(await textOf(server, id, side), about).toBe(text)
    }
    expect((await server.about()).history.days).toBe(3650)
  })
})

/**
 * One folder on several PCs, each of which keeps old versions for as long as it
 * was told. What goes is found out by letting each of them clear up, which it
 * does a minute after it has looked through the folder; so all of it runs at
 * once, and what came of it is looked at afterwards.
 */
describe('old versions in a folder that several PCs keep', () => {
  const SHORT = 'aaaaaaa1'
  const LONG = 'bbbbbbb2'
  const GONE = '00000bad'
  const now = Date.now()
  const daysAgo = (/** @type {number} */ days) => now - Math.round(days * DAY)
  const textAt = (/** @type {string} */ device, /** @type {number} */ days) => `${days} days ago on ${device}\n`

  /** Texts that no line names, one in each folder there can be: when they are gone, all was gone through. */
  const UNNAMED = (() => {
    /** @type {Map<string, string>} */
    const found = new Map()
    for (let index = 0; found.size < 256; index += 1) {
      const text = `nobody names this ${index}\n`
      const folder = hashOf(text).slice(0, 2)
      if (!found.has(folder)) found.set(folder, text)
    }
    return [...found.values()]
  })()

  const fileOf = (/** @type {string} */ text) => join('texts', hashOf(text).slice(0, 2), `${hashOf(text)}.gz`)

  /** @param {Vault} vault @param {string} file @param {number} days */
  const lastTouched = (vault, file, days) => utimes(join(vault.history, file), daysAgo(days) / 1000, daysAgo(days) / 1000)

  /** Put a text there as it would be after so many days. @param {Vault} vault @param {string} text @param {number} days */
  async function keepText(vault, text, days) {
    const file = fileOf(text)
    await mkdir(dirname(join(vault.history, file)), { recursive: true })
    await writeFile(join(vault.history, file), gzipSync(text))
    await lastTouched(vault, file, days)
  }

  /**
   * @typedef {object} Pc
   * @property {number[]} ages of what it wrote down, in days
   * @property {number} [days] how many it says it keeps; one of before 0.6 says nothing
   * @property {number} [seen] how many days ago it last looked
   * @property {string | null} [list] what stands in place of the list of what it knew; null when there is none
   */

  /** A folder with what these PCs wrote down in it, and things that go in any case. @param {Record<string, Pc>} pcs */
  async function shared(pcs) {
    const vault = await vaultWith({ 'Home.md': 'home\n' })
    await mkdir(vault.history, { recursive: true })
    for (const [device, { ages, days, seen = 0, list }] of Object.entries(pcs)) {
      for (const age of ages) {
        const time = daysAgo(age)
        await vault.fromAnotherPc(device, { v: 1, id: idAt(time, device), time, action: 'remove', path: `${age} on ${device}.md`, before: hashOf(textAt(device, age)), actor: OWNER })
        await keepText(vault, textAt(device, age), age)
      }
      if (list === null) continue
      const known = `known.${device}.json`
      await writeFile(join(vault.history, known), list ?? JSON.stringify({ v: 1, time: daysAgo(seen), files: { 'Home.md': hashOf('home\n') }, ...(days === undefined ? {} : { days, keeps: 1 }) }))
      await lastTouched(vault, known, seen)
    }
    // Older than anybody may keep it.
    const time = daysAgo(3_800)
    await vault.fromAnotherPc(GONE, { v: 1, id: idAt(time, GONE), time, action: 'remove', path: 'Ancient.md', actor: OWNER })
    await writeFile(join(vault.history, `since.${GONE}.json`), JSON.stringify({ v: 1, time }))
    await lastTouched(vault, `since.${GONE}.json`, 3_800)
    for (const text of UNNAMED) await keepText(vault, text, 100)
    return vault
  }

  /** Whose months are there, and how old they are. @param {Vault} vault @param {Record<string, Pc>} pcs */
  async function left(vault, pcs) {
    const lines = new Set((await vault.lines()).map(({ id }) => id))
    const texts = await vault.texts()
    const of = (/** @type {(device: string, age: number) => boolean} */ there) =>
      Object.fromEntries(Object.entries(pcs).map(([device, { ages }]) => [device, ages.filter((age) => there(device, age))]))
    return {
      lines: of((device, age) => lines.has(idAt(daysAgo(age), device))),
      texts: of((device, age) => texts.has(hashOf(textAt(device, age)))),
    }
  }

  /**
   * Let one PC clear up, and stop it.
   *
   * @param {Vault} vault @param {string} device @param {number} days
   * @param {{ command?: string[], args?: string[], onlyLines?: boolean }} [options]
   *   `onlyLines` where no text goes: then it is done once the logs are
   */
  async function clearedBy(vault, device, days, { command, args = [], onlyLines = false } = {}) {
    await mkdir(join(vault.home, device), { recursive: true })
    await writeFile(join(vault.home, device, 'device'), device)
    for (const text of UNNAMED) await keepText(vault, text, 100)
    const server = await vault.open({ pc: device, args: ['--history-days', String(days), ...args], ...(command ? { command } : {}) })
    const said = (await server.about()).history
    const isOver = () => (onlyLines ? !existsSync(join(vault.history, `since.${GONE}.json`)) : !UNNAMED.some((text) => existsSync(join(vault.history, fileOf(text)))))
    const cleared = await until(isOver, 180_000)
    if (!cleared) throw new Error(`${device} did not clear up: ${server.stderr()}`)
    const listed = (await server.list()).map(({ path }) => path)
    await server.stop()
    const { time: since } = JSON.parse(await readFile(join(vault.history, `since.${device}.json`), 'utf8'))
    return { said, listed, since }
  }

  /** @type {[string, string[] | undefined][]} */
  const SERVERS = EXTERNAL ? [['this server', serverCommand()], ['the Node server', NODE_SERVER]] : [['this server', undefined]]
  /** One keeps 90 days and the other three years; both wrote down the same days. @type {Record<string, Pc>} */
  const TWO = { [SHORT]: { ages: [10, 100, 160, 1_000], days: 90 }, [LONG]: { ages: [10, 100, 160, 1_000, 1_200], days: 1_095 } }

  for (const [name, command] of SERVERS) {
    describe.concurrent(`with ${name}`, { timeout: 420_000 }, () => {
      /** @type {Vault[]} */
      const vaults = []
      afterAll(async () => {
        for (const vault of vaults) await vault.close()
      })
      const folder = async (/** @type {Record<string, Pc>} */ pcs) => {
        const vault = await shared(pcs)
        vaults.push(vault)
        return vault
      }

      it('keeps what the PC that keeps them longest still wants, whichever clears up first', async () => {
        const [one, two] = [await folder(TWO), await folder(TWO)]
        const other = SERVERS.at(-1)?.[1]
        const [first, second] = await Promise.all([
          (async () => {
            const short = await clearedBy(one, SHORT, 90, { command })
            const between = await left(one, TWO)
            const long = await clearedBy(one, LONG, 1_095, { command: other })
            return { short, between, long, after: await left(one, TWO) }
          })(),
          (async () => {
            const long = await clearedBy(two, LONG, 1_095, { command })
            const between = await left(two, TWO)
            const short = await clearedBy(two, SHORT, 90, { command: other })
            return { short, between, long, after: await left(two, TWO) }
          })(),
        ])
        // Also what was changed on the one that keeps them for less: the other has no copy of it.
        const wanted = [10, 100, 160, 1_000]
        const all = { [SHORT]: wanted, [LONG]: wanted }
        for (const { between, after } of [first, second]) {
          expect(between).toEqual({ lines: all, texts: all })
          expect(after).toEqual({ lines: all, texts: all })
        }
        // Each lists as far back as it was told, whoever wrote it down.
        const paths = (/** @type {number[]} */ ages) => ages.flatMap((age) => [`${age} on ${SHORT}.md`, `${age} on ${LONG}.md`])
        for (const { short, long } of [first, second]) {
          expect(short.listed).toEqual(expect.arrayContaining(paths([10])))
          for (const path of paths([100, 160, 1_000])) expect(short.listed).not.toContain(path)
          expect(long.listed).toEqual(expect.arrayContaining(paths(wanted)))
          expect(short.since, 'nothing went for its age').toBeLessThanOrEqual(Date.now() - 90 * DAY)
          expect(short.said).toEqual({ working: true, days: 90 })
          expect(long.said).toEqual({ working: true, days: 1_095 })
        }
      })

      it('goes by a PC that has been off for long, and by one of before that says nothing of its days', async () => {
        /** @type {Record<string, Pc>} */
        const away = { [SHORT]: { ages: [10], days: 90 }, [LONG]: { ages: [210, 1_000], days: 1_095, seen: 200 } }
        // Off for longer than what it keeps, and the month in which it might come back.
        /** @type {Record<string, Pc>} */
        const lost = { [SHORT]: { ages: [10, 100], days: 90 }, [LONG]: { ages: [170, 400], days: 100, seen: 150 } }
        /** @type {Record<string, Pc>} */
        const older = { [SHORT]: { ages: [5, 45], days: 10 }, [LONG]: { ages: [5, 75, 160], seen: 1 } }
        /** @type {Record<string, Pc>} */
        const olderThere = { [SHORT]: { ages: [5, 1_000], days: 1_095 }, [LONG]: { ages: [5, 75, 160, 1_000], seen: 1 } }
        const vaultsOf = await Promise.all([away, lost, older, olderThere].map(folder))
        const said = await Promise.all([90, 90, 10, 1_095].map((days, index) => clearedBy(vaultsOf[index], SHORT, days, { command })))

        const [ofAway, ofLost, ofOlder, ofOlderThere] = await Promise.all([away, lost, older, olderThere].map((pcs, index) => left(vaultsOf[index], pcs)))
        expect(ofAway).toEqual({ lines: { [SHORT]: [10], [LONG]: [210, 1_000] }, texts: { [SHORT]: [10], [LONG]: [210, 1_000] } })
        expect(await readdir(vaultsOf[0].history)).toContain(`known.${LONG}.json`)
        expect(ofLost).toEqual({ lines: { [SHORT]: [10], [LONG]: [] }, texts: { [SHORT]: [10], [LONG]: [] } })
        expect(await readdir(vaultsOf[1].history)).not.toContain(`known.${LONG}.json`)
        // It counts as one that keeps 90, however few this one does.
        const young = { [SHORT]: [5, 45], [LONG]: [5, 75] }
        expect(ofOlder).toEqual({ lines: young, texts: young })
        // And as one that keeps as many as this one, when those are more.
        const all = Object.fromEntries(Object.entries(olderThere).map(([device, { ages }]) => [device, ages]))
        expect(ofOlderThere).toEqual({ lines: all, texts: all })

        // What went for its age is no longer in it, and what is told to go back that far has to know.
        expect(said[1].since).toBeGreaterThan(daysAgo(100))
        expect(said[1].since).toBeLessThanOrEqual(daysAgo(10))
        expect(said[2].since, 'nothing went').toBe(daysAgo(45))

        expect(said[0].said, 'nobody here is older').toEqual({ working: true, days: 90 })
        expect(said[2].said).toEqual({ working: true, days: 10, older: true })
        expect(said[3].said).toEqual({ working: true, days: 1_095, older: true })
      })

      it('takes nothing away that a PC may want whose list is not there, or cannot be read', async () => {
        const ages = [10, 100, 1_000]
        const lists = { 'not there': null, empty: '', torn: '{"v":1,"time":1782200000000,"days":1095,"ke' }
        await Promise.all(Object.entries(lists).map(async ([how, list]) => {
          /** @type {Record<string, Pc>} */
          const pcs = { [SHORT]: { ages, days: 90 }, [LONG]: { ages, list } }
          const vault = await folder(pcs)
          await clearedBy(vault, SHORT, 90, { command, onlyLines: true })
          const all = { [SHORT]: ages, [LONG]: ages }
          expect(await left(vault, pcs), how).toEqual({ lines: all, texts: all })
        }))
      })

      it('hides what somebody erased for as long as any PC still has it', async () => {
        /** @type {Record<string, Pc>} */
        const pcs = { [SHORT]: { ages: [10], days: 90 }, [LONG]: { ages: [10, 300], days: 1_095 } }
        const erased = `300 on ${LONG}.md`
        const erase = async (/** @type {Vault} */ vault, /** @type {number} */ days) => {
          const time = daysAgo(days)
          await vault.fromAnotherPc(SHORT, { v: 1, id: idAt(time, SHORT), time, action: 'forget', path: erased, names: [erased], actor: OWNER })
        }
        const [one, two] = [await folder(pcs), await folder(pcs)]
        // Long over for the PC on which it was erased, and not for the other.
        await erase(one, 200)
        await erase(two, 200)
        const said = await Promise.all([
          (async () => {
            await clearedBy(one, SHORT, 90, { command })
            return clearedBy(one, LONG, 1_095, { command: SERVERS.at(-1)?.[1] })
          })(),
          clearedBy(two, LONG, 1_095, { command }),
        ])
        for (const { listed } of said) {
          expect(listed).toContain(`10 on ${LONG}.md`)
          expect(listed).not.toContain(erased)
        }
        for (const vault of [one, two]) {
          expect((await vault.lines()).filter(({ action }) => action === 'forget')).toHaveLength(1)
          expect((await vault.texts()).has(hashOf(textAt(LONG, 300)))).toBe(false)
        }
      })

      it('still makes room by what this PC was given, and leaves the last week alone', async () => {
        /** @type {Record<string, Pc>} */
        const pcs = { [SHORT]: { ages: [3], days: 90 }, [LONG]: { ages: [], days: 1_095 } }
        const vault = await folder(pcs)
        /** About 1.3 MB each, and as big packed. */
        const big = Array.from({ length: 12 }, () => randomBytes(1_000_000).toString('base64'))
        for (const [index, text] of big.entries()) {
          const age = index < 2 ? 1 : 100 + index * 50
          const time = daysAgo(age)
          await vault.fromAnotherPc(LONG, { v: 1, id: idAt(time, LONG), time, action: 'remove', path: `Big ${index}.md`, before: hashOf(text), actor: OWNER })
          await keepText(vault, text, age)
        }
        await clearedBy(vault, SHORT, 90, { command, args: ['--history-size', '10'] })
        const texts = await vault.texts()
        const kept = big.map((text) => texts.has(hashOf(text)))
        expect(kept.slice(0, 2), 'those of the last week').toEqual([true, true])
        expect(kept.lastIndexOf(true), 'the oldest first').toBe(kept.filter(Boolean).length - 1)
        expect(kept.filter(Boolean).length).toBeLessThan(12)
        expect(kept.filter(Boolean).length).toBeGreaterThan(5)
        expect((await vault.lines()).filter(({ path }) => path.startsWith('Big ')), 'who changed what stays').toHaveLength(12)
      })
    })
  }
})

describe('how long each PC keeps old versions', { timeout: 120_000 }, () => {
  it('is written down beside what it knows, and anew when that has changed', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const said = async () => {
      const names = (await readdir(vault.history).catch(() => /** @type {string[]} */ ([]))).filter((name) => /^known\.[0-9a-f]{8}\.json$/.test(name))
      return names.length === 1 ? JSON.parse(await readFile(join(vault.history, names[0]), 'utf8')) : null
    }
    for (const days of [1_095, 30]) {
      const server = await vault.open({ args: ['--history-days', String(days)] })
      await vault.copied()
      await fine(server.put('Home.md', `kept for ${days}\n`))
      await server.stop()
      expect(await said()).toEqual({ v: 1, time: expect.any(Number), days, keeps: 1, files: { 'Home.md': hashOf(`kept for ${days}\n`) } })
      expect(Object.keys(await said()), 'the long one last').toEqual(['v', 'time', 'days', 'keeps', 'files'])
    }
  })

  it('is not known of a PC with an older program, of which whoever has no rules is told, and no AI', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const [free, ruled, claude] = [keyFor(vault, 'person', 'free', undefined), keyFor(vault, 'person', 'ruled', { '': 'write', Private: 'none' }), keyFor(vault, 'ai', 'claude', { '': 'write' })]
    await writeKeys(vault, [free.entry, ruled.entry, claude.entry])
    const [NEW, OLD] = ['bbbbbbb2', 'aaaaaaa1']
    const know = async (/** @type {string} */ device, /** @type {any} */ more, /** @type {number} */ days) => {
      const [file, time] = [join(vault.history, `known.${device}.json`), Date.now() - days * DAY]
      await mkdir(vault.history, { recursive: true })
      await writeFile(file, JSON.stringify({ v: 1, time, files: {}, ...more }))
      await utimes(file, time / 1000, time / 1000)
    }
    const told = async () => {
      const server = await vault.open()
      const mine = await server.about()
      const theirs = await Promise.all([free, ruled, claude].map(({ token }) => as(server, token).about()))
      const app = await (await server.call('/api/vault', { headers: AI })).json()
      await server.stop()
      return [mine, ...theirs, app].map((about) => about.history?.older)
    }
    const nobody = [undefined, undefined, undefined, undefined, undefined]
    expect(await told(), 'alone').toEqual(nobody)
    await know(NEW, { days: 90, keeps: 1 }, 1)
    expect(await told(), 'beside one as new').toEqual(nobody)
    await know(OLD, {}, 40)
    expect(await told(), 'not seen for 40 days').toEqual(nobody)
    await know(OLD, {}, 20)
    expect(await told(), 'seen 20 days ago').toEqual([true, true, undefined, undefined, undefined])
  })
})

describe('how far back a history goes', { timeout: 120_000 }, () => {
  const MINE = '1a2b3c4d'
  const now = Date.now()
  const daysAgo = (/** @type {number} */ days) => now - days * DAY

  /**
   * What this PC writes down of it once it has looked through the folder.
   *
   * @param {{ known?: Record<string, unknown>, since?: number | Record<string, unknown>, entries?: number[], other?: Record<string, unknown> }} there what an earlier start left, with times in days before now
   * @param {number} [wanted] what it has to become; unless given, the first that is there and was not
   */
  async function begins({ known, since, entries = [], other }, wanted) {
    // One note it did not know: once that is written down, it has looked through the folder.
    const vault = await newVault({ 'Home.md': 'home\n', ...(known && { 'New.md': 'new\n' }) })
    await mkdir(join(vault.home, 'pc'), { recursive: true })
    await mkdir(vault.history, { recursive: true })
    await writeFile(join(vault.home, 'pc', 'device'), MINE)
    const file = join(vault.history, `since.${MINE}.json`)
    const files = { 'Home.md': hashOf('home\n') }
    if (since !== undefined) await writeFile(file, JSON.stringify(typeof since === 'number' ? { v: 1, time: since } : since))
    if (known) await writeFile(join(vault.history, `known.${MINE}.json`), JSON.stringify({ v: 1, ...known, files }))
    if (other) await writeFile(join(vault.history, 'known.0badcafe.json'), JSON.stringify({ v: 1, ...other, files }))
    for (const time of entries) await vault.fromAnotherPc(MINE, { v: 1, id: idAt(time, '0000000a'), time, action: 'create', path: 'Home.md', after: hashOf('home\n'), size: 5, actor: OWNER }, ['home\n'])
    const server = await vault.open()
    if (known) expect(await until(async () => (await vault.lines()).some(({ path }) => path === 'New.md'), 20_000), 'it looked through the folder').toBe(true)
    else await vault.copied()
    const said = async () => JSON.parse(await readFile(file, 'utf8').catch(() => 'null'))
    const before = typeof since === 'number' ? since : since?.time
    await until(async () => {
      const time = (await said())?.time
      return wanted === undefined ? time !== undefined && time !== before : time === wanted
    }, 20_000)
    await server.stop()
    const left = await said()
    expect(left).toEqual({ v: 1, time: expect.any(Number) })
    if (since === undefined && process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
    return left.time
  }

  it('is from the first look through a folder on', async () => {
    const before = Date.now()
    const time = await begins({})
    expect(time).toBeGreaterThanOrEqual(before)
    expect(time).toBeLessThanOrEqual(Date.now())
  })

  it('is as far as the entries of a history from before go, and no further than 90 days', async () => {
    const kept = { days: 90, keeps: 1 }
    expect(await begins({ known: { time: daysAgo(1), ...kept }, entries: [daysAgo(20), daysAgo(5)] }, daysAgo(20))).toBe(daysAgo(20))
    expect(await begins({ known: { time: daysAgo(3), ...kept } }, daysAgo(3)), 'nothing has changed in it yet').toBe(daysAgo(3))
    const time = await begins({ known: { time: daysAgo(1), days: 1_095, keeps: 1 }, entries: [daysAgo(200)] })
    expect(time).toBeGreaterThanOrEqual(daysAgo(90))
    expect(time).toBeLessThanOrEqual(Date.now() - 90 * DAY)
  })

  it('stays what it was while nothing goes, and is later once an older program was here', async () => {
    const [long, kept] = [daysAgo(200), { days: 1_095, keeps: 1 }]
    expect(await begins({ since: long, known: { time: daysAgo(1), ...kept } }, long)).toBe(long)
    expect(await begins({ since: long, known: { time: daysAgo(1), ...kept }, other: { time: daysAgo(1), ...kept } }, long), 'beside one as new').toBe(long)
    // It wrote what it knows without a word of what it keeps, and took away what was older than 90 days.
    expect(await begins({ since: long, known: { time: daysAgo(3) } }, daysAgo(93)), 'on this PC').toBe(daysAgo(93))
    expect(await begins({ since: long, known: { time: daysAgo(1), ...kept }, other: { time: daysAgo(5) } }, daysAgo(95)), 'on another').toBe(daysAgo(95))
    expect(await begins({ since: daysAgo(10), known: { time: daysAgo(3) } }, daysAgo(10)), 'never earlier').toBe(daysAgo(10))
  })

  it('is never later than now, whatever a clock said that was ahead', async () => {
    const kept = { time: daysAgo(1), days: 1_095, keeps: 1 }
    const before = Date.now()
    const time = await begins({ since: daysAgo(-300), known: kept })
    expect(time).toBeGreaterThanOrEqual(before)
    expect(time).toBeLessThanOrEqual(Date.now())
    // Nor did an older program take away what is younger than its days.
    const after = await begins({ since: daysAgo(200), known: kept, other: { time: daysAgo(-300) } })
    expect(after).toBeGreaterThanOrEqual(before - 90 * DAY)
    expect(after).toBeLessThanOrEqual(Date.now() - 90 * DAY)
  })

  it('begins anew when nobody knows any more what was there', async () => {
    const before = Date.now()
    const time = await begins({ since: daysAgo(200) })
    expect(time).toBeGreaterThanOrEqual(before)
    expect(time).toBeLessThanOrEqual(Date.now())
  })

  it('goes by nothing that no program wrote', async () => {
    const known = { time: daysAgo(3), days: 90, keeps: 1 }
    for (const since of [{ time: daysAgo(10) }, { v: 1, time: -5 }, { v: 1, time: '5' }, {}]) {
      expect(await begins({ since, known }, daysAgo(3)), JSON.stringify(since)).toBe(daysAgo(3))
    }
  })
})

describe.skipIf(!canBeRefused)('a history that cannot be kept', { timeout: 60_000 }, () => {
  /** Take or give back the right to write, everywhere under a folder. @param {string} folder @param {boolean} writable */
  async function allow(folder, writable) {
    await chmod(folder, 0o700)
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) await allow(join(folder, entry.name), writable)
      else await chmod(join(folder, entry.name), writable ? 0o600 : 0o400)
    }
    if (!writable) await chmod(folder, 0o500)
  }

  /** What holds whatever is wrong with it. @param {Vault} vault @param {Opened} server */
  async function peopleOnly(vault, server) {
    const before = await vault.read('Home.md')
    for (const refused of [server.put('Home.md', 'by an AI\n', AI), server.remove('Home.md', AI), server.put('New.md', 'by an AI\n', AI), server.rename('Home.md', 'Elsewhere.md', AI)]) {
      const { status, error } = await refusal(refused)
      expect(status).toBe(503)
      expect(error).toMatch(/^The change was not saved, because its history could not be kept\. \([^()]+\)$/)
    }
    expect((await vault.read('Home.md')).equals(before), 'byte for byte as it was').toBe(true)
    expect((await readdir(vault.root)).filter((name) => name !== '.spacelink')).toEqual(['Home.md', 'Other.md'])

    await fine(server.put('Home.md', 'by a person\n'))
    expect((await vault.read('Home.md')).toString()).toBe('by a person\n')
    await fine(server.put('Made.md', 'made\n'))
    await fine(server.rename('Made.md', 'Moved.md'))
    await fine(server.remove('Moved.md'))
    const about = await server.about()
    expect(about.features).toContain('history')
    expect(about.history).toMatchObject({ working: false, problem: expect.stringMatching(/^History cannot be kept \([^()]+\)\. Notes are saved as usual; AI changes are refused\.$/) })
    expect((await server.call('/api/history')).status).toBe(200)
  }

  it('lets people save, refuses an AI, and says so once', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Other.md': 'other\n' })
    await mkdir(vault.history, { recursive: true })
    await chmod(vault.history, 0o500)
    const server = await vault.open({ wrap: AS_A_USER })
    await peopleOnly(vault, server)
    expect(await refusal(server.put('Home.md', 'by an AI\n', AI))).toEqual({ status: 503, error: `${NOT_KEPT} (EACCES)` })
    const said = `SpaceLink: history cannot be kept for ${vault.root} (EACCES). Notes are saved as usual; AI changes are refused.`
    expect(server.stderr().split('\n').filter((line) => line.includes('history cannot be kept'))).toEqual([said])
    expect(await readdir(vault.history)).toEqual([])
  })

  it('that stops being kept while the server runs is kept again once it can be', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Other.md': 'other\n' })
    const server = await vault.open({ wrap: AS_A_USER })
    await vault.copied()
    await fine(server.put('Home.md', 'first\n', AI))
    await allow(vault.history, false)
    await peopleOnly(vault, server)
    await allow(vault.history, true)
    await fine(server.put('Home.md', 'by an AI again\n', AI))
    expect((await server.about()).history).toEqual({ working: true, days: 90 })
    const [entry] = await server.list({ kind: 'ai' })
    expect(await textOf(server, entry.id, 'before'), 'what the person wrote meanwhile').toBe('by a person\n')
  })

  for (const [name, spoil] of /** @type {[string, (vault: Vault) => Promise<unknown>][]} */ ([
    ['.spacelink is a symbolic link', async (vault) => {
      await mkdir(join(vault.home, 'elsewhere'))
      await symlink(join(vault.home, 'elsewhere'), join(vault.root, '.spacelink'))
    }],
    ['.spacelink/history is a symbolic link', async (vault) => {
      await mkdir(join(vault.home, 'elsewhere'))
      await mkdir(join(vault.root, '.spacelink'))
      await symlink(join(vault.home, 'elsewhere'), vault.history)
    }],
    ['.spacelink/history is a file', async (vault) => {
      await mkdir(join(vault.home, 'elsewhere'))
      await mkdir(join(vault.root, '.spacelink'))
      await writeFile(vault.history, 'mine\n')
    }],
  ])) {
    it(`does not write through it when ${name}`, async () => {
      const vault = await newVault({ 'Home.md': 'home\n', 'Other.md': 'other\n' })
      await spoil(vault)
      const server = await vault.open()
      await peopleOnly(vault, server)
      await server.stop()
      expect(await readdir(join(vault.home, 'elsewhere'))).toEqual([])
      if (name.endsWith('a file')) expect(await readFile(vault.history, 'utf8')).toBe('mine\n')
    })
  }

  it('has a note that cannot be read keep an AI away, and no person', async () => {
    const vault = await newVault({ 'Locked.md': 'nobody has this\n', 'Locked too.md': 'nor this\n' })
    for (const name of ['Locked.md', 'Locked too.md']) await chmod(join(vault.root, name), 0o000)
    const server = await vault.open({ wrap: AS_A_USER })
    const refused = { status: 503, error: `${NOT_KEPT} (EACCES)` }
    expect(await refusal(server.put('Locked.md', 'by an AI\n', AI))).toEqual(refused)
    expect(await refusal(server.remove('Locked.md', AI))).toEqual(refused)
    await fine(server.put('Locked.md', 'by a person\n'))
    await fine(server.remove('Locked too.md'))
    const [removed, edited, ...others] = await server.list()
    expect(others).toEqual([])
    expect(edited).toMatchObject({ action: 'edit', path: 'Locked.md', noBefore: 'unknown', after: hashOf('by a person\n'), textKept: false })
    expect(removed).toMatchObject({ action: 'remove', path: 'Locked too.md', noBefore: 'unknown' })
    expect((await server.about()).history.working, 'one note is not the history').toBe(true)
  })

  it('does not list a change that did not happen after all', async () => {
    const vault = await newVault({ 'Fixed/Note.md': 'fixed\n', 'Home.md': 'home\n' })
    const server = await vault.open({ wrap: AS_A_USER })
    await vault.copied()
    await chmod(join(vault.root, 'Fixed'), 0o500)
    for (const headers of [AI, PERSON]) {
      expect((await server.put('Fixed/Note.md', 'changed\n', headers)).ok).toBe(false)
      expect((await server.remove('Fixed/Note.md', headers)).ok).toBe(false)
      expect((await server.rename('Fixed/Note.md', 'Free.md', headers)).ok).toBe(false)
    }
    expect((await vault.read('Fixed/Note.md')).toString()).toBe('fixed\n')
    expect(await server.list()).toEqual([])
    await chmod(join(vault.root, 'Fixed'), 0o700)
    await fine(server.put('Fixed/Note.md', 'changed\n'))
    expect(await server.list()).toMatchObject([{ action: 'edit', before: hashOf('fixed\n'), after: hashOf('changed\n') }])
  })
})

describe('the change stream', { timeout: 60_000 }, () => {
  it('names each new entry in an event of its own, which an old app does not see', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const server = await vault.open()
    await vault.copied()
    const stream = await rawStream(server)
    for (const text of ['1\n', '2\n', '3\n']) await fine(server.put('Home.md', text))
    await fine(server.put('Home.md', '4\n', AI))
    await fine(server.rename('Home.md', 'House.md', AI))
    await fine(server.remove('House.md', AI))
    await until(() => stream.history().length >= 4 && stream.unnamed().length >= 6)
    await sleep(500)

    const entries = (await server.list()).reverse()
    expect(entries).toHaveLength(4)
    // Once for the three saves that were joined.
    expect(stream.history()).toEqual(entries.map(({ id, action, path, from, actor }) => ({ id, action, path, ...(from ? { from } : {}), actor })))
    // Byte for byte what was sent before there was a history.
    const upsert = (/** @type {string} */ text, /** @type {string} */ origin) =>
      `data: ${JSON.stringify({ type: 'upsert', path: 'Home.md', hash: hashOf(text), origin })}`
    expect(stream.unnamed()).toEqual([
      ...['1\n', '2\n', '3\n'].map((text) => upsert(text, 'window-1')),
      upsert('4\n', 'assistant'),
      `data: ${JSON.stringify({ type: 'rename', from: 'Home.md', to: 'House.md', origin: 'assistant' })}`,
      `data: ${JSON.stringify({ type: 'remove', path: 'House.md', origin: 'assistant' })}`,
    ])

    await vault.write('Found.md', 'found\n')
    await until(() => stream.history().length >= 5)
    const [found] = await server.list()
    expect(stream.history().at(-1)).toEqual({ id: found.id, action: 'create', path: 'Found.md', actor: OUTSIDE })
    await stream.close()
  })
})

describe('a vault opened by one server and then by another', { timeout: 120_000 }, () => {
  it('has one history, which each reads as the other wrote it', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Board.canvas': '{}' })
    /** @type {any[]} */
    let known = []
    let round = 0
    for (const command of [NODE_SERVER, serverCommand(), NODE_SERVER, serverCommand()]) {
      round += 1
      const server = await vault.open({ command })
      await vault.copied()
      const late = round > 1 ? 1 : 0
      expect(await until(async () => (await server.list()).length >= known.length + late, 30_000)).toBe(true)
      await sleep(1_500)
      const found = await server.list()
      expect(found.slice(late), `round ${round}: what was there`).toEqual(known)
      if (late) {
        expect(found[0]).toMatchObject({ action: 'edit', path: 'Work/Plan.md', late: true, actor: OUTSIDE })
        expect(await textOf(server, found[0].id, 'after')).toBe(`by hand after round ${round - 1}\n`)
      }

      await fine(server.put('Home.md', `person ${round}\n`))
      await fine(server.put('Home.md', `person ${round}, more\n`))
      await fine(server.put('Home.md', `AI ${round}\n`, AI))
      const [change] = await server.list({ path: 'Home.md' })
      await fine(server.put('Home.md', `person ${round}, more\n`, { ...PERSON, 'x-spacelink-undo': change.id }))
      await fine(server.put(`Round ${round}.md`, `${round}\n`, AI))
      await fine(server.rename(`Round ${round}.md`, `Rounds/${round}.md`))
      if (round === 2) await fine(server.forget('Rounds/1.md'))
      await vault.write('Board.canvas', `{"round":${round}}`)
      await until(async () => (await server.list({ path: 'Board.canvas' })).length >= round)
      known = await server.list()
      await server.stop()
      await vault.write('Work/Plan.md', `by hand after round ${round}\n`)
    }
    expect(known.filter(({ path }) => path === 'Rounds/1.md')).toEqual([])
    for (const line of await vault.lines()) expect(Object.keys(line)).toEqual(KEYS.filter((key) => key in line))
    expect(await vault.logs(), 'the same PC, whichever server').toHaveLength(new Set(known.map(({ time }) => new Date(time).getUTCMonth())).size)
  })

  it.skipIf(!EXTERNAL)('gets the same answer to everything, also where the specification has no words', async () => {
    const vault = await newVault({ 'A.md': 'a\n', 'film.mp4': Buffer.alloc(9 * MIB), 'photo.png': Buffer.from([1]) })
    const server = await vault.open({ command: NODE_SERVER })
    await vault.copied()
    await fine(server.put('A.md', 'a1\n'))
    await fine(server.put('A.md', 'a2\n'))
    await fine(server.rename('A.md', 'B.md', AI))
    await fine(server.put('A.md', 'another\n', AI))
    await fine(server.put('photo.png', Buffer.from([2]), AI))
    await fine(server.remove('photo.png'))
    await fine(server.rename('film.mp4', 'Film.mp4'))
    await fine(server.remove('Film.mp4'))
    await fine(server.put('B.md', 'a1\n', { ...PERSON, 'x-spacelink-undo': (await server.list({ path: 'B.md' }))[0].id }))
    const entries = await server.list()
    await server.stop()

    /** @type {[string, RequestInit?][]} */
    const questions = [
      ['/api/history'], ['/api/history?limit=2'], ['/api/history?path=A.md'], ['/api/history?path=B.md'], ['/api/history?path=.%2FB.md'],
      ['/api/history?path=b.md'], ['/api/history?path=../B.md'], ['/api/history?path='], ['/api/history?path=.spacelink/x'],
      ['/api/history?limit='], ['/api/history?limit=1.5'], ['/api/history?limit=%201'], ['/api/history?limit=1e2'], ['/api/history?limit=0x10'],
      ['/api/history?since=abc'], ['/api/history?until=abc'], ['/api/history?since='], ['/api/history?since=-1'], ['/api/history?before=abc'],
      ['/api/history?before='], ['/api/history?kind=robot'], ['/api/history?kind='], ['/api/history?actor='], ['/api/history?session='],
      ['/api/history?actor=owner&limit=1&limit=2'], ['/api/history/'], ['/api/history', { method: 'POST' }], ['/api/history/text'],
      ['/api/history/text?id=x'], ['/api/history/forget'], ['/api/vault'], ['/api/vault', { headers: AI }], ['/api/vault', { headers: PERSON }],
      ...entries.flatMap(({ id }) => ['before', 'after', 'middle', ''].map((side) => /** @type {[string]} */ ([`/api/history/text?id=${id}&side=${side}`]))),
      [`/api/history/text?id=${entries[0].id}`],
      ...['', 'null', '[]', '{', '{}', '{"path":5}', '{"path":""}', '{"path":"../x.md"}', '{"path":".spacelink/x"}'].map(
        (body) => /** @type {[string, RequestInit]} */ (['/api/history/forget', { method: 'POST', body }]),
      ),
      ...['x-spacelink-undo', 'x-spacelink-restore', 'x-spacelink-proposal', 'x-spacelink-why', 'x-spacelink-task'].flatMap((mark) => ['', 'nonsense', ' '].map(
        (value) => /** @type {[string, RequestInit]} */ (['/api/file?path=B.md', { method: 'PUT', body: 'a1\n', headers: { [mark]: value } }]),
      )),
      ['/api/file?path=B.md', { method: 'OPTIONS', headers: { origin: 'https://notes.example' } }],
      ...['', '%', '%FF', 'plain name', '%20%20', 'a'.repeat(300)].map(
        (name) => /** @type {[string, RequestInit]} */ (['/api/vault', { headers: { 'x-spacelink-actor': 'my-helper', 'x-spacelink-actor-name': name } }]),
      ),
      ['/api/vault', { headers: { 'x-spacelink-actor': 'my-helper' } }],
    ]
    expect(await differences(vault, questions)).toEqual([])
  })

  it.skipIf(!EXTERNAL)('makes the same of the log of two PCs, down to the byte', async () => {
    const { vault, expected } = await sharedLog()
    const ids = [...expected.lists[0].ids, ...Object.keys(expected.leftOut)]
    const paths = ['Work/Plan 2.md', 'Work/Plan.md', 'Home.md', 'Ideas/Seed.md', 'Accounts/Login.md', 'Accounts/Old login.md', 'Ideas/Idea.md', 'Private/Idea.md', 'film.mp4', 'photo.png']
    const questions = [
      ...expected.lists.map(({ query }) => `/api/history?${new URLSearchParams(query)}`),
      ...paths.map((path) => `/api/history?path=${encodeURIComponent(path)}`),
      ...ids.map((id) => `/api/history?limit=3&before=${id}`),
      ...ids.flatMap((id) => [`/api/history/text?id=${id}&side=before`, `/api/history/text?id=${id}&side=after`]),
    ].map((path) => /** @type {[string]} */ ([path]))
    expect(await differences(vault, questions, ['--history-days', '3650'])).toEqual([])
  })

  /**
   * What the two servers do not answer alike, one after the other on one vault.
   *
   * @param {Vault} vault
   * @param {[string, RequestInit?][]} questions
   * @param {string[]} [args]
   */
  async function differences(vault, questions, args = []) {
    const HEADERS = ['content-type', 'etag', 'access-control-allow-headers', 'cache-control']
    const answers = []
    for (const command of [NODE_SERVER, serverCommand()]) {
      const asked = await vault.open({ command, args })
      const given = []
      for (const [path, init] of questions) {
        const answer = await asked.call(path, init)
        given.push({
          asked: `${init?.method ?? 'GET'} ${path} ${init?.body ?? ''} ${JSON.stringify(init?.headers ?? {})}`,
          status: answer.status,
          headers: HEADERS.map((name) => answer.headers.get(name)),
          body: (await answer.text()).replace(/"mtime":[\d.]+/, '"mtime":0'),
        })
      }
      answers.push(given)
      await asked.stop()
    }
    return answers[0].flatMap((node, index) =>
      JSON.stringify(node) === JSON.stringify(answers[1][index]) ? [] : [{ node, other: answers[1][index] }],
    )
  }

  it.skipIf(!EXTERNAL)('refuses the same limits of the history in the same words', async () => {
    for (const args of [['--history-days', '0'], ['--history-days', '3651'], ['--history-days', 'x'], ['--history-size', '9'], ['--history-size', '100001'], ['--history-size', '1.5'], ['--history-days']]) {
      const { spawnSync } = await import('node:child_process')
      const [node, other] = [NODE_SERVER, serverCommand()].map((command) => {
        const { status, stderr } = spawnSync(command[0], [...command.slice(1), '--vault', join(FIXTURE, 'nowhere'), ...args], { input: '', encoding: 'utf8', timeout: 20_000 })
        // The help that follows names the program, which is not the same.
        return { status, said: stderr.trim().split('\n')[0] }
      })
      expect(node.status, args.join(' ')).toBe(1)
      expect(other, args.join(' ')).toEqual(node)
    }
  })
})
