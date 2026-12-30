// @vitest-environment node
/**
 * Keys and rules, seen from outside: what somebody may see and change.
 *
 * Written from the specification and from neither server, and run against the
 * one `SPACELINK_SERVER_CMD` names (`npm run test:server-black-box`) or this
 * repository's Node server, always as a program.
 *
 * A folder somebody may not see is worth as much as the one answer that gives
 * it away. So most of this does not ask whether an answer is right, but whether
 * it is the answer of a vault in which that folder never was: two vaults, one
 * with a `Zebra` and one without, the same work done in both, and every answer
 * held against its twin.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { chmod, mkdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { accessFor } from './access.mjs'
import {
  NOT_ALLOWED, NOT_THERE, PROGRAMS, app, appFor, as, keyFor, keysCommand, keysFileOf, newToken, openSince, owner, readKeys, refusal, rules, slowly, whole, writeKeys,
} from './testing/accessUnderTest.mjs'
import { AI, AS_A_USER, HELPER, OUTSIDE, OWNER, PERSON, TOKEN, because, canBeRefused, hashOf, idAt, sleep, until, vaultWith } from './testing/historyUnderTest.mjs'

/** @typedef {import('./testing/historyUnderTest.mjs').Vault} Vault */
/** @typedef {import('./testing/historyUnderTest.mjs').Opened} Opened */
/** @typedef {import('./testing/accessUnderTest.mjs').Caller} Caller */

/** An open stream is asked about again every 5 s. */
const CUT_OFF_MS = 7_000
const NO_CHANGE = { status: 404, error: 'There is no such change.' }
const PASSWORD = 'a long enough password'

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

/** Be sure that it was done. @param {Promise<Response>} answer */
async function fine(answer) {
  const response = await answer
  if (response.status !== 200) throw new Error(`answered ${response.status}: ${await response.text()}`)
  return response
}

/** An account on the folder of this vault, with a session. @param {Vault} vault @param {string} email */
async function account(vault, email) {
  await mkdir(join(vault.home, 'pc'), { recursive: true })
  const added = await keysCommand(vault, ['--vault', vault.root, '--add-account', email, '--password', PASSWORD])
  expect(added.code, added.err).toBe(0)
}

/** @param {Opened} server @param {string} email @returns {Promise<string>} */
async function signIn(server, email) {
  const answer = await fine(fetch(`${server.base}/api/auth/login`, { method: 'POST', body: JSON.stringify({ email, password: PASSWORD }) }))
  return (await answer.json()).token
}

/** A file made by another program, whole at once, so that nobody sees it half written. @param {Vault} vault @param {string} path @param {string} content */
async function dropIn(vault, path, content) {
  await writeFile(join(vault.home, 'half'), content)
  await rename(join(vault.home, 'half'), join(vault.root, path))
}

/** What an event says, without the words around it. @param {string[]} blocks @returns {any[]} */
const eventsOf = (blocks) => blocks.map((block) => JSON.parse(block.slice('data: '.length)))

const HIDDEN = {
  'Zebra.md': 'quagga itself\n',
  'Zebra/Diary.md': 'quagga one\n',
  'Zebra/Deep/Er.md': 'quagga two\n',
  'Zebra/Old.md': 'quagga three\n',
  'Zebra/Board.canvas': '{"nodes":["quagga"]}',
  'Zebra/photo.png': Buffer.from('quagga in a picture'),
}
const SEEN = {
  'Home.md': '# Home\n',
  'Memory/Tea.md': 'green\n',
  'Work/Plan.md': 'plan\n',
  'Work/Old.md': 'old\n',
  'Work/Gone.md': 'gone\n',
  'Work/photo.png': Buffer.from('a picture'),
}
/** The name of the folder and what stands in its notes, wherever it turns up. */
const TELLTALE = /zebra|quagga/i
/**
 * Everybody the folder is hidden from, by each way a rule can reach somebody.
 *
 * @param {Vault} vault
 */
async function strangers(vault) {
  const keys = {
    rina: keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' }),
    reader: keyFor(vault, 'person', 'reader', { '': 'read', 'zebra/': 'none', Memory: 'write' }),
    claude: keyFor(vault, 'ai', 'claude', { '': 'read', Memory: 'write', 'ZEBRA.': 'none' }),
    // Whatever nobody named: for an AI that is nothing.
    worker: keyFor(vault, 'ai', 'worker', { Work: 'write', Home: 'read', Memory: 'read' }),
    // The key lets it through, and what the app may do does not.
    both: keyFor(vault, 'person', 'both', { '': 'write' }),
    // The app lets it through, and the key does not.
    other: keyFor(vault, 'person', 'other', { '': 'write', Zebra: 'none' }),
  }
  await account(vault, 'dewi@example.com')
  await account(vault, 'free@example.com')
  const ruled = await keysCommand(vault, ['--set-access', 'dewi@example.com', '--access', 'write', '--access', 'Zebra=none'])
  expect(ruled.code, ruled.err).toBe(0)
  await writeKeys(vault, [
    ...Object.values(keys).map(({ entry }) => entry),
    appFor('my-helper', { '': 'write', Zebra: 'none' }),
    appFor('free-app', { '': 'write' }),
    appFor('asks-first', { '': 'propose', Memory: 'write', Zebra: 'none' }),
    appFor('asks-too', { '': 'propose' }),
    appFor('*', { '': 'read', Zebra: 'none' }),
  ])
  /** @param {Opened} server @returns {Promise<Record<string, Caller>>} */
  return async (server) => ({
    'a person with a key': as(server, keys.rina.token, PERSON),
    'a person who may only read': as(server, keys.reader.token, PERSON),
    'an AI with a key': as(server, keys.claude.token, { 'x-spacelink-client': 'assistant' }),
    'an AI that was given one folder': as(server, keys.worker.token, { 'x-spacelink-client': 'assistant' }),
    'an app on this PC': app(server),
    'an app that has to ask first': app(server, { ...AI, 'x-spacelink-actor': 'asks-first' }),
    'an app nobody made rules for': app(server, { ...AI, 'x-spacelink-actor': 'somebody-new' }),
    'an app whose name is no name': app(server, { 'x-spacelink-actor': 'NOT A NAME' }),
    'a memory command from before there were rules': app(server, { 'x-spacelink-client': 'assistant' }),
    'an app that comes with the key of a person': as(server, keys.both.token, AI),
    'an app that may more than the key it comes with': as(server, keys.other.token, { ...AI, 'x-spacelink-actor': 'free-app' }),
    'an account': as(server, await signIn(server, 'dewi@example.com'), PERSON),
    'an app that comes with an account': as(server, await signIn(server, 'free@example.com'), AI),
  })
}

/** One folder, as somebody may write it who hopes that not all of them are looked at. */
const SPELLINGS = [
  'Zebra/Diary.md', 'Zebra/Never.md', 'Zebra.md', 'Zebra', 'Zebra/', 'Zebra/Deep', 'Zebra/Deep/Er.md', 'Zebra/Board.canvas', 'Zebra/photo.png', 'Zebra/Outside.md',
  'zebra/diary.md', 'ZEBRA/Diary.md', 'zebra', 'zebra.md', 'ZEBRA.MD', 'Zebra./Diary.md', 'Zebra /Diary.md', 'Zebra. ./Diary.md', 'Zebra.md.', 'Zebra.md ',
  'Zebra//Diary.md', '/Zebra/Diary.md', '//Zebra//Diary.md', './Zebra/Diary.md', 'Zebra/./Diary.md', 'Work/../Zebra/Diary.md', 'Zebra/../Zebra/Diary.md',
  'Zebra\\Diary.md', '.\\Zebra\\Diary.md', 'Zebra/Diary.md/', 'Zebra/Diary.md/More.md', 'Zebra.md/More.md', 'Zebra/.hidden', 'Zebra/.spacelink/history',
  'Zebra/Diary.md\0', 'Zebra%2FDiary.md', 'Zebra/Diary.md::$DATA', 'ZEBRA~1/Diary.md', 'Zebra/DIARY~1.MD', `${'Zebra/'.repeat(80)}Diary.md`, `Zebra/${'x'.repeat(300)}.md`,
]

/** These name another file where they are not decoded or known to the system. */
const ANOTHER = ['Zebra%2FDiary.md', 'ZEBRA~1/Diary.md']

/**
 * An answer without what is never the same twice: times, and the ids and hashes
 * that are made of them.
 * @param {any} value
 * @returns {any}
 */
function timeless(value) {
  if (typeof value === 'string') return value.replace(/^[0-9a-z]{9}-[0-9a-f]{8}$/, '<id>').replace(/^out-.*/, '<outside>')
  if (Array.isArray(value)) return value.map(timeless)
  if (typeof value !== 'object' || value === null) return value
  const same = Object.fromEntries(Object.entries(value).map(([key, one]) => [key, ['time', 'mtime', 'until', 'settledAt'].includes(key) ? 0 : timeless(one)]))
  // A vault has the id of its folder, and an account one that was drawn for it.
  if (('features' in same && 'id' in same) || same.via === 'account') same.id = '<drawn>'
  // In a listing the hash of a file that is no note is one of its size and time.
  if ('mtime' in same && !String(same.path).endsWith('.md')) same.hash = '<hash>'
  return same
}

/** What can be compared of an answer from two vaults. @param {Awaited<ReturnType<typeof whole>>} answer */
function comparable({ status, headers, body }) {
  const { 'content-length': _length, 'x-spacelink-mtime': _mtime, ...rest } = headers
  // The notes of a bundle come in no order, one on a line.
  const lines = body.split('\n').map((line) => {
    try {
      return JSON.stringify(timeless(JSON.parse(line)))
    } catch {
      return line
    }
  })
  return { status, headers: rest, body: lines.sort() }
}

describe('a folder that somebody may not see', { timeout: 120_000 }, () => {
  /** @typedef {{ vault: Vault, server: Opened, callers: Record<string, Caller>, hidden: any[], suggested: any[], streams: Record<string, Awaited<ReturnType<Caller['stream']>>> }} Twin */
  /** @type {Twin} */
  let there
  /** @type {Twin} */
  let never

  /**
   * One of the two vaults, after a day's work in it.
   * @param {boolean} hides
   * @returns {Promise<Twin>}
   */
  async function twin(hides) {
    const vault = await vaultWith(hides ? { ...SEEN, ...HIDDEN } : SEEN)
    const known = await strangers(vault)
    const { keys } = await readKeys(vault)
    const server = await vault.open()
    await vault.copied()
    // Before the folder was closed to it, one of them had asked for something in there.
    const early = app(server, { ...AI, 'x-spacelink-actor': 'asks-first' })
    await writeKeys(vault, keys.map((/** @type {any} */ key) => (key.id === 'asks-first' ? appFor('asks-first', { '': 'propose' }) : key)))
    if (hides) for (const answer of [early.put('Zebra/Diary.md', 'quagga early\n'), early.rename('Work/Plan.md', 'Zebra/Early.md')]) expect((await answer).status).toBe(423)
    expect((await early.put('Work/Plan.md', 'plan, early\n')).status).toBe(423)
    await writeKeys(vault, keys)
    const callers = await known(server)
    const me = owner(server)
    const ai = app(server, { ...AI, 'x-spacelink-actor': 'free-app' })
    /** What two apps would like to change, and what the owner said to it. @param {string} folder @param {string} text */
    const suggest = async (folder, text) => {
      for (const asking of [app(server, { ...AI, 'x-spacelink-actor': 'asks-too' }), ...(folder === 'Zebra' ? [] : [callers['an app that has to ask first']])]) {
        /** @type {string[]} */
        const ids = []
        // One after the other, so that they stand in one order in both.
        for (const ask of [() => asking.put(`${folder}/Asked.md`, `${text} asked\n`), () => asking.put(`${folder}/Asked too.md`, `${text} asked too\n`), () => asking.rename('Memory/Tea.md', `${folder}/Tea.md`)]) {
          const { proposal } = /** @type {any} */ (await (await ask()).json())
          if (proposal) ids.push(proposal.id)
        }
        expect(ids).toHaveLength(3)
        await fine(me.put(`${folder}/Asked.md`, `${text} asked\n`, { 'x-spacelink-proposal': ids[0] }))
        await fine(me.settle(ids[1], 'rejected', `${text}: no.`))
        await fine(me.remove(`${folder}/Asked.md`))
      }
    }
    /** @type {Twin['streams']} */
    const streams = {}
    for (const [name, caller] of Object.entries(callers)) streams[name] = await caller.stream()
    const secretly = async (/** @type {() => Promise<unknown>} */ work) => (hides ? work() : undefined)

    await fine(me.put('Work/Plan.md', 'plan two\n'))
    await secretly(async () => {
      await fine(me.put('Zebra/Diary.md', 'quagga four\n'))
      await fine(ai.put('Zebra/New.md', 'quagga five\n'))
      await fine(ai.rename('Zebra/New.md', 'Zebra/Newer.md'))
      await fine(me.remove('Zebra/photo.png'))
    })
    await fine(ai.put('Work/Plan.md', 'plan three\n'))
    await secretly(() => fine(me.put('Zebra.md', 'quagga six\n')))
    await fine(me.rename('Work/Old.md', 'Work/New.md'))
    await secretly(() => fine(me.rename('Zebra/Old.md', 'Zebra/Deep/Old.md')))
    await fine(me.remove('Work/Gone.md'))
    await secretly(async () => {
      await dropIn(vault, 'Zebra/Outside.md', 'quagga seven\n')
      await until(async () => (await me.history({ path: 'Zebra/Outside.md' })).length > 0)
    })
    await dropIn(vault, 'Work/Outside.md', 'outside\n')
    await until(async () => (await me.history({ path: 'Work/Outside.md' })).length > 0)
    await secretly(() => suggest('Zebra', 'quagga'))
    await suggest('Work', 'plain')
    await secretly(() => suggest('Zebra', 'quagga again'))
    await secretly(() => fine(me.put('Zebra/Last.md', 'quagga eight\n')))
    await fine(me.put('Work/End.md', 'the end\n'))
    await secretly(() => fine(me.put('Zebra/Last.md', 'quagga nine\n')))
    await fine(me.put('Home.md', '# Home, the last of all\n'))
    for (const stream of Object.values(streams)) {
      await until(() => stream.blocks.some((block) => block.startsWith('event: history') && block.includes('"path":"Home.md"')))
    }
    const hidden = (await me.history()).filter(({ path }) => TELLTALE.test(path))
    expect(hidden.length > 0).toBe(hides)
    const suggested = (await me.suggestions()).proposals.filter(({ path, from }) => TELLTALE.test(`${path} ${from}`))
    expect(suggested.length > 0).toBe(hides)
    return { vault, server, callers, hidden, suggested, streams }
  }

  beforeAll(async () => {
    ;[there, never] = await Promise.all([twin(true), twin(false)])
  })
  afterAll(async () => {
    for (const one of [there, never]) if (one) await one.vault.close()
  })

  const NAMES = [
    'a person with a key', 'a person who may only read', 'an AI with a key', 'an AI that was given one folder', 'an app on this PC', 'an app that has to ask first',
    'an app nobody made rules for', 'an app whose name is no name', 'a memory command from before there were rules',
    'an app that comes with the key of a person', 'an app that may more than the key it comes with', 'an account', 'an app that comes with an account',
  ]
  it('is there for the owner, or none of this would prove anything', async () => {
    const me = owner(there.server)
    expect(await me.paths()).toEqual(expect.arrayContaining(['Zebra.md', 'Zebra/Diary.md', 'Zebra/Deep/Old.md', 'Zebra/Newer.md']))
    expect(await (await fine(me.get('Zebra/Diary.md'))).text()).toBe('quagga four\n')
    expect(Object.keys(there.callers)).toEqual(NAMES)
    // Of each kind one that waits, one that was agreed to and one that was not.
    expect(new Set(there.suggested.map(({ state, result }) => result ?? state))).toEqual(new Set(['waiting', 'accepted', 'rejected']))
    expect(there.suggested.filter(({ actor }) => actor.id === 'asks-first')).toHaveLength(2)
    expect((await never.callers['an app that has to ask first'].suggestions()).proposals).toHaveLength(4)
    expect((await never.callers['a person with a key'].suggestions()).proposals).toHaveLength(7)
  })

  it.each(NAMES)('is in no answer to %s', async (name) => {
    const [one, two] = [there.callers[name], never.callers[name]]
    const now = Date.now()
    const questions = [
      '/api/health', '/api/auth/me', '/api/vault', '/api/files', '/api/bundle', '/api/nothing', '/api/file', '/api/file?path=', '/api/file?path=Home.md',
      '/api/file?path=Work', '/api/file?path=Work/Plan.md', '/api/file?path=Work/Gone.md', '/api/file?path=Memory/Tea.md',
      '/api/history', '/api/history?limit=1', '/api/history?limit=2', '/api/history?limit=3', '/api/history?limit=500', '/api/history?limit=0',
      '/api/history?kind=ai', '/api/history?kind=person', '/api/history?kind=outside', '/api/history?actor=owner', '/api/history?actor=free-app',
      '/api/history?session=talk-1', '/api/history?since=0', `/api/history?until=${now}`, '/api/history?path=Work/New.md', '/api/history?path=Work/Gone.md',
      '/api/history/text', '/api/history/text?side=before', '/api/history/forget', '/api/rename', '/api/proposals', '/api/proposals?state=waiting',
      '/api/proposals?state=settled', '/api/proposals?limit=1', '/api/proposals?limit=2', '/api/proposals?limit=500', '/api/proposals?limit=1&state=waiting', '/api/proposals?limit=1&state=settled',
      '/api/proposals?path=Work/Plan.md', '/api/proposals?path=Memory/Tea.md', '/api/proposals?path=Work/Tea.md', '/api/proposals?state=gone', '/api/proposals/text', '/api/proposals/text?side=base', '/api/proposals/settle',
    ]
    for (const question of questions) {
      const [answer, other] = [await whole(one.call(question)), await whole(two.call(question))]
      expect(JSON.stringify(answer), question).not.toMatch(TELLTALE)
      expect(comparable(answer), question).toEqual(comparable(other))
    }
    for (const method of ['HEAD', 'PATCH', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
      for (const question of ['/api/vault', '/api/files', '/api/bundle', '/api/history', '/api/history/text', '/api/proposals', '/api/proposals/text', '/api/events', '/api/file?path=Zebra/Diary.md&side=before']) {
        if (question.startsWith('/api/file?') && ['PUT', 'DELETE'].includes(method)) continue
        const [answer, other] = [await whole(one.call(question, { method })), await whole(two.call(question, { method }))]
        expect(comparable(answer), `${method} ${question}`).toEqual(comparable(other))
      }
    }
  })

  it.each(NAMES)('is not counted for %s', async (name) => {
    const caller = there.callers[name]
    const { files } = await caller.json('/api/files')
    const [head, ...rest] = (await (await fine(caller.call('/api/bundle'))).text()).trim().split('\n').map((line) => JSON.parse(line))
    expect(head).toEqual({ type: 'head', files: files.length, notes: files.filter((/** @type {any} */ file) => file.isMarkdown).length })
    expect(rest.filter(({ type }) => type === 'note').length).toBe(head.notes)
    expect(rest.filter(({ type }) => type !== 'end').map(({ path }) => path).sort()).toEqual(files.map((/** @type {any} */ file) => file.path).sort())
    expect(files.length).toBeGreaterThan(0)
  })

  it.each(NAMES)('is in nothing that is told to %s while it changes', async (name) => {
    const [told, other] = [there, never].map(({ streams }) => streams[name])
    expect(told.blocks.join('\n')).not.toMatch(TELLTALE)
    // Which of the two kinds comes first is not promised, only the order in each.
    const said = (/** @type {typeof told} */ stream) => [
      timeless(eventsOf(stream.unnamed())),
      timeless(stream.history()),
      timeless(stream.proposals()),
      [...new Set(stream.blocks.map((block) => block.split('\n')[0]).filter((line) => !line.startsWith('data: ')))].sort(),
    ]
    expect(said(told)).toEqual(said(other))
    expect(told.state()).toBe('open')
  })

  it.each(NAMES)('is, for %s who asks for it, a file that is not there', async (name) => {
    const [one, two] = [there.callers[name], never.callers[name]]
    // Somebody whom nothing is hidden from asks for a folder that is not there.
    const nobody = owner(never.server)
    for (const path of SPELLINGS) {
      const answer = await whole(one.get(path))
      expect(answer.body, JSON.stringify(path)).not.toMatch(/quagga/i)
      expect(answer, JSON.stringify(path)).toEqual(await whole(two.get(path)))
      expect(answer, JSON.stringify(path)).toEqual(await whole(nobody.get(path)))
    }
    expect(await refusal(one.get('Zebra/Diary.md'))).toEqual(NOT_THERE('Zebra/Diary.md'))
    expect(await refusal(one.get('Zebra.md'))).toEqual(NOT_THERE('Zebra.md'))
  })

  it.each(NAMES)('is not to be changed by %s, whether or not anything is there', async (name) => {
    const [one, two] = [there.callers[name], never.callers[name]]
    const current = `"${hashOf('quagga four\n')}"`
    const [change] = there.hidden
    const [suggestion] = there.suggested
    const before = await owner(there.server).json('/api/files')
    /** @type {[string, (caller: Caller) => Promise<Response>][]} */
    const attempts = SPELLINGS.filter((path) => !ANOTHER.includes(path)).flatMap((path) => /** @type {[string, (caller: Caller) => Promise<Response>][]} */ ([
      [`PUT ${path}`, (caller) => caller.put(path, 'mine\n')],
      [`PUT ${path} if it is that`, (caller) => caller.put(path, 'mine\n', { 'if-match': current })],
      [`PUT ${path} if it is something else`, (caller) => caller.put(path, 'mine\n', { 'if-match': `"${'0'.repeat(64)}"` })],
      [`PUT ${path} if it is new`, (caller) => caller.put(path, 'mine\n', { 'if-match': '""' })],
      [`PUT ${path} as it is`, (caller) => caller.put(path, 'quagga four\n')],
      [`PUT ${path} to undo`, (caller) => caller.put(path, 'mine\n', { 'x-spacelink-undo': change.id })],
      [`PUT ${path} as suggested`, (caller) => caller.put(path, 'mine\n', { 'x-spacelink-proposal': suggestion.id })],
      [`DELETE ${path}`, (caller) => caller.remove(path)],
      [`DELETE ${path} if it is that`, (caller) => caller.remove(path, { 'if-match': current })],
      [`DELETE ${path} if it is something else`, (caller) => caller.remove(path, { 'if-match': `"${'0'.repeat(64)}"` })],
      [`rename ${path}`, (caller) => caller.rename(path, 'Work/Mine.md')],
      [`rename to ${path}`, (caller) => caller.rename('Work/Plan.md', path)],
      [`rename nothing to ${path}`, (caller) => caller.rename('Work/Never.md', path)],
      [`rename ${path} in it`, (caller) => caller.rename(path, 'Zebra/Mine.md')],
      [`forget ${path}`, (caller) => caller.forget(path)],
    ]))
    for (const [what, attempt] of attempts) {
      const answer = comparable(await whole(attempt(one)))
      expect(answer.status, what).toBeGreaterThanOrEqual(400)
      expect(answer.body.join(), what).not.toMatch(/quagga|currentHash/i)
      expect(answer, what).toEqual(comparable(await whole(attempt(two))))
    }
    const path = 'Zebra/Diary.md'
    for (const answer of [one.put(path, 'x'), one.remove(path), one.rename(path, 'Zebra/x.md')]) expect(await refusal(answer)).toEqual(NOT_ALLOWED(path))
    expect(await owner(there.server).json('/api/files')).toEqual(before)
    expect((await owner(there.server).history()).filter(({ path }) => TELLTALE.test(path))).toEqual(there.hidden)
  })

  it.each(NAMES)('has no suggestion that %s could read, count or decide on', async (name) => {
    const [caller, other] = [there.callers[name], never.callers[name]]
    const nothing = await whole(caller.suggestion('000000000-00000000', 'base'))
    expect(JSON.parse(nothing.body)).toEqual({ error: 'There is no such suggestion.' })
    const { proposals: shown, waiting } = await caller.suggestions()
    expect(waiting).toBe(shown.filter(({ state }) => state === 'waiting').length)
    for (const { id } of there.suggested) {
      for (const side of /** @type {const} */ (['base', 'after'])) expect(await whole(caller.suggestion(id, side)), `${side} of ${id}`).toEqual(nothing)
      expect((await caller.suggestions({ before: id })).proposals).toEqual(shown.filter((one) => one.id < id))
      for (const result of ['rejected', 'withdrawn', 'accepted']) {
        const answer = await whole(caller.settle(id, result, 'Mine.'))
        expect(answer.status, result).toBeGreaterThanOrEqual(400)
        expect(answer, result).toEqual(await whole(other.settle(id, result, 'Mine.')))
        expect(answer, result).toEqual(await whole(caller.settle('000000000-00000000', result, 'Mine.')))
      }
      // Named for another note, it is as little there as one that never was. An AI's word for it counts for nothing.
      if ((await caller.about()).you.kind === 'person') {
        const agree = (/** @type {string} */ one) => whole(caller.put('Work/Never.md', 'x', { 'x-spacelink-proposal': one }))
        expect(await agree(id)).toEqual(await agree('000000000-00000000'))
      }
    }
    for (const path of SPELLINGS.filter((one) => !one.includes('\0'))) {
      const asked = `/api/proposals?path=${encodeURIComponent(path)}`
      const answer = await whole(caller.call(asked))
      expect(comparable(answer), asked).toEqual(comparable(await whole(other.call(asked))))
      if (answer.status === 200) expect(JSON.parse(answer.body), asked).toEqual({ proposals: [], next: null, waiting })
    }
    expect((await owner(there.server).suggestions()).proposals.filter(({ path, from }) => TELLTALE.test(`${path} ${from}`))).toEqual(there.suggested)
  })

  it.each(NAMES)('has no change that %s could read', async (name) => {
    const caller = there.callers[name]
    expect(there.hidden.map(({ action }) => action)).toEqual(expect.arrayContaining(['create', 'edit', 'remove', 'rename']))
    const nothing = await whole(caller.text('000000000-00000000', 'before'))
    expect(JSON.parse(nothing.body)).toEqual({ error: NO_CHANGE.error })
    const shown = await caller.history()
    for (const { id, time } of there.hidden) {
      for (const side of /** @type {const} */ (['before', 'after'])) expect(await whole(caller.text(id, side)), `${side} of ${id}`).toEqual(nothing)
      // Asked for what came before a change, one hears nothing of that change.
      expect(await caller.history({ before: id })).toEqual(shown.filter((entry) => entry.id < id))
      expect((await caller.history({ since: time, until: time })).every((entry) => !TELLTALE.test(entry.path))).toBe(true)
    }
    for (const path of SPELLINGS.filter((one) => !one.includes('\0'))) {
      const asked = `/api/history?path=${encodeURIComponent(path)}`
      const answer = await whole(caller.call(asked))
      expect(comparable(answer), asked).toEqual(comparable(await whole(never.callers[name].call(asked))))
      if (answer.status === 200) expect(JSON.parse(answer.body), asked).toEqual({ entries: [], next: null })
    }
  })

  it('is behind every page of the history, never on it', async () => {
    for (const name of NAMES) {
      const caller = there.callers[name]
      const all = (await caller.history()).map(({ id }) => id)
      for (const limit of [1, 2, 3, all.length]) {
        const paged = []
        /** @type {string | null} */
        let next = null
        do {
          const page = await caller.json(`/api/history?limit=${limit}${next ? `&before=${next}` : ''}`)
          paged.push(...page.entries.map((/** @type {any} */ entry) => entry.id))
          next = page.next
          // The last page says that it is, and not that something is left which is not shown.
          expect(next === null, `${name}, ${limit} on a page`).toBe(paged.length === all.length)
          expect(page.entries.length === limit || next === null).toBe(true)
          if (next) expect(all).toContain(next)
        } while (next)
        expect(paged).toEqual(all)
      }
    }
  })
})

describe('a folder whose name can be written in two ways', { timeout: 60_000 }, () => {
  const COMPOSED = 'Caf\u00e9'
  const APART = 'Cafe\u0301'

  it.each([['composed', COMPOSED, APART], ['apart', APART, COMPOSED]])('is hidden however the rule has it: %s on disk', async (_name, onDisk, inRule) => {
    const vault = await newVault({ [`${onDisk}/Menu.md`]: 'soup\n', 'Cafe/Menu.md': 'no accent\n', 'Home.md': 'home\n' })
    for (const levels of [inRule, onDisk, inRule.toUpperCase(), `${onDisk}. `].map((name) => ({ '': 'write', [name]: 'none' }))) {
      const { token, entry } = keyFor(vault, 'person', 'rina', levels)
      await writeKeys(vault, [entry])
      const server = await vault.open()
      const rina = as(server, token)
      expect(await rina.paths()).toEqual(['Cafe/Menu.md', 'Home.md'])
      for (const name of [COMPOSED, APART, COMPOSED.toUpperCase(), `${APART}.`]) {
        expect((await rina.get(`${name}/Menu.md`)).status).toBe(404)
        expect((await rina.put(`${name}/Menu.md`, 'mine')).status).toBe(403)
        expect((await rina.put(`${name.replace('.', '')}.md`, 'mine')).status).toBe(403)
      }
      expect((await rina.about()).access).toEqual([{ folder: '', access: 'write' }])
      await server.stop()
    }
    expect((await vault.read(`${onDisk}/Menu.md`)).toString()).toBe('soup\n')
  })

  it('is told from a folder whose name only begins like it', async () => {
    const vault = await newVault({ 'Private.md': 'p', 'Private/x.md': 'p', 'Privateer/x.md': 'p', 'Private notes.md': 'p', 'Work/Private/x.md': 'p', 'Private.canvas': '{}' })
    const { token, entry } = keyFor(vault, 'ai', 'claude', { '': 'write', Private: 'none', 'Work/Private/x.md': 'read' })
    await writeKeys(vault, [entry])
    const claude = as(await vault.open(), token)
    expect(await claude.paths()).toEqual(['Private notes.md', 'Private.canvas', 'Privateer/x.md', 'Work/Private/x.md'])
    await fine(claude.put('Privateer/x.md', 'mine'))
    expect(await refusal(claude.put('Work/Private/x.md', 'mine'))).toEqual(NOT_ALLOWED('Work/Private/x.md'))
  })
})

describe.skipIf(!canBeRefused)('a hidden folder on a disk that does not answer as it should', { timeout: 60_000 }, () => {
  it('is not asked for: nobody hears that it could not be read', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Zebra/Diary.md': 'quagga\n', 'Zebra/Locked.md': 'quagga\n', 'Zebra.md': 'quagga\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    const claude = keyFor(vault, 'ai', 'claude', { '': 'write', Zebra: 'none' })
    await writeKeys(vault, [rina.entry, claude.entry])
    const server = await vault.open({ wrap: AS_A_USER })
    await vault.copied()
    await chmod(join(vault.root, 'Zebra', 'Locked.md'), 0o000)
    await chmod(join(vault.root, 'Zebra.md'), 0o000)
    /** @param {string[]} paths */
    const asked = async (...paths) => {
      expect((await owner(server).get(paths[0])).status, 'or it could be read').not.toBe(200)
      for (const { token } of [rina, claude]) {
        const caller = as(server, token)
        for (const path of paths) {
          expect(await refusal(caller.get(path))).toEqual(NOT_THERE(path))
          expect(await refusal(caller.put(path, 'x'))).toEqual(NOT_ALLOWED(path))
          expect(await refusal(caller.remove(path))).toEqual(NOT_ALLOWED(path))
          expect(await refusal(caller.rename(path, 'Home 2.md'))).toEqual(NOT_ALLOWED(path))
          expect(await refusal(caller.rename('Home.md', path))).toEqual(NOT_ALLOWED(path))
        }
        for (const question of ['/api/vault', '/api/files', '/api/bundle', '/api/history']) {
          expect((await whole(caller.call(question))).body, question).not.toMatch(TELLTALE)
        }
      }
    }
    await asked('Zebra/Locked.md')
    await asked('Zebra.md')
    await chmod(join(vault.root, 'Zebra'), 0o000)
    try {
      await asked('Zebra/Diary.md', 'Zebra/Never.md')
    } finally {
      await chmod(join(vault.root, 'Zebra'), 0o700)
    }
  })
})

// The rules go by the name of a file, and a link has another one.
it.skipIf(process.platform === 'win32')('a hidden folder is not reached through a link beside it', async () => {
  const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Zebra/Diary.md': 'quagga\n' })
  await symlink('../Zebra', join(vault.root, 'Work', 'Link'))
  await symlink('../Zebra/Diary.md', join(vault.root, 'Work', 'Linked.md'))
  await symlink('../Work', join(vault.root, 'Zebra', 'Back'))
  const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
  await writeKeys(vault, [rina.entry])
  const caller = as(await vault.open(), rina.token)
  expect(await caller.paths()).toEqual(['Home.md', 'Work/Plan.md'])
  for (const path of ['Work/Link/Diary.md', 'Work/Link/Never.md', 'Work/Linked.md']) {
    for (const answer of [caller.get(path), caller.put(path, 'mine'), caller.remove(path), caller.rename('Home.md', path), caller.rename(path, 'Mine.md')]) {
      const { status, body } = await whole(answer)
      expect([400, 404], `${path}: ${body}`).toContain(status)
      expect(body).not.toMatch(TELLTALE)
    }
  }
  // Nor does a link in there answer in words of its own.
  expect(await refusal(caller.get('Zebra/Back/Plan.md'))).toEqual(NOT_THERE('Zebra/Back/Plan.md'))
  expect(await refusal(caller.put('Zebra/Back/Plan.md', 'mine'))).toEqual(NOT_ALLOWED('Zebra/Back/Plan.md'))
  expect((await vault.read('Zebra/Diary.md')).toString()).toBe('quagga\n')
})

describe('a note that crosses the border of a hidden folder', { timeout: 60_000 }, () => {
  /** What each hears, once the server has said something after it. @param {Opened} server */
  async function listening(server, /** @type {Record<string, Caller>} */ callers) {
    /** @type {Record<string, Awaited<ReturnType<Caller['stream']>>>} */
    const streams = {}
    for (const [name, caller] of Object.entries(callers)) streams[name] = await caller.stream()
    let round = 0
    return {
      /** Everything each of them heard since the last time. */
      since: async () => {
        round += 1
        // In a place all of them see, and not what is asked about.
        await fine(owner(server).put(`Hall/${round}.md`, `${round}\n`))
        /** @type {Record<string, { unnamed: any[], history: any[] }>} */
        const heard = {}
        for (const [name, stream] of Object.entries(streams)) {
          expect(await until(() => stream.history().some(({ path }) => path === `Hall/${round}.md`)), `${name} is told of the end`).toBe(true)
          heard[name] = {
            unnamed: eventsOf(stream.unnamed()).filter(({ path }) => path !== `Hall/${round}.md`),
            history: stream.history().filter(({ path }) => path !== `Hall/${round}.md`).map(({ action, path, from }) => ({ action, path, ...(from ? { from } : {}) })),
          }
          stream.blocks.splice(0)
        }
        return heard
      },
      close: async () => {
        for (const stream of Object.values(streams)) await stream.close()
      },
    }
  }

  it('comes, goes, or was never there, as each may see it', async () => {
    const vault = await newVault({ 'Work/Plan.md': 'plan\n', 'Work/Both.md': 'both\n', 'Zebra/Diary.md': 'quagga\n', 'Zebra/Other.md': 'quagga too\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    const warden = keyFor(vault, 'person', 'warden', { '': 'none', Zebra: 'write', Hall: 'read' })
    await writeKeys(vault, [rina.entry, warden.entry])
    const server = await vault.open()
    await vault.copied()
    const callers = { owner: owner(server), rina: as(server, rina.token), warden: as(server, warden.token) }
    const ears = await listening(server, callers)
    const origin = PERSON['x-spacelink-client']
    const nothing = { unnamed: [], history: [] }

    await fine(callers.owner.rename('Work/Plan.md', 'Zebra/Plan.md'))
    const gone = { type: 'rename', from: 'Work/Plan.md', to: 'Zebra/Plan.md', origin }
    expect(await ears.since()).toEqual({
      owner: { unnamed: [gone], history: [{ action: 'rename', path: 'Zebra/Plan.md', from: 'Work/Plan.md' }] },
      rina: { unnamed: [{ type: 'remove', path: 'Work/Plan.md', origin }], history: [] },
      warden: { unnamed: [{ type: 'upsert', path: 'Zebra/Plan.md', hash: hashOf('plan\n'), origin }], history: [] },
    })
    expect(await callers.rina.paths()).toEqual(['Hall/1.md', 'Work/Both.md'])

    await fine(callers.owner.rename('Zebra/Diary.md', 'Work/Diary.md'))
    expect(await ears.since()).toEqual({
      owner: { unnamed: [{ type: 'rename', from: 'Zebra/Diary.md', to: 'Work/Diary.md', origin }], history: [{ action: 'rename', path: 'Work/Diary.md', from: 'Zebra/Diary.md' }] },
      rina: { unnamed: [{ type: 'upsert', path: 'Work/Diary.md', hash: hashOf('quagga\n'), origin }], history: [] },
      warden: { unnamed: [{ type: 'remove', path: 'Zebra/Diary.md', origin }], history: [] },
    })

    await fine(callers.owner.rename('Zebra/Other.md', 'Zebra/Another.md'))
    const within = { type: 'rename', from: 'Zebra/Other.md', to: 'Zebra/Another.md', origin }
    const listed = { action: 'rename', path: 'Zebra/Another.md', from: 'Zebra/Other.md' }
    expect(await ears.since()).toEqual({ owner: { unnamed: [within], history: [listed] }, rina: nothing, warden: { unnamed: [within], history: [listed] } })

    await fine(callers.owner.rename('Work/Both.md', 'Work/Both 2.md'))
    expect((await ears.since()).warden).toEqual(nothing)

    // The same done by hand in the folder, which each hears of as today.
    await rename(join(vault.root, 'Work', 'Both 2.md'), join(vault.root, 'Zebra', 'Both.md'))
    await until(async () => (await callers.owner.history({ path: 'Zebra/Both.md' })).length > 0)
    const byHand = await ears.since()
    expect(byHand.rina.unnamed).toMatchObject([{ type: 'remove', path: 'Work/Both 2.md' }])
    expect(byHand.warden.unnamed).toMatchObject([{ type: 'upsert', path: 'Zebra/Both.md' }])
    expect(JSON.stringify(byHand.rina)).not.toMatch(/zebra/i)
    expect(JSON.stringify(byHand.warden)).not.toMatch(/Work/)

    // Nor does the list tell what the stream kept back.
    expect(JSON.stringify(await callers.rina.history())).not.toMatch(/zebra/i)
    expect(JSON.stringify(await callers.warden.history())).not.toMatch(/Work/)
    expect((await callers.owner.history({ actor: 'owner' })).filter(({ action }) => action === 'rename')).toHaveLength(4)
    await ears.close()
  })

  it('is only moved by somebody who may write on both sides', async () => {
    const vault = await newVault({ 'Work/Plan.md': 'plan\n', 'Zebra/Diary.md': 'quagga\n', 'Shelf/Book.md': 'book\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none', Shelf: 'read' })
    await writeKeys(vault, [rina.entry])
    const server = await vault.open()
    const caller = as(server, rina.token)
    for (const [from, to, named] of [
      ['Work/Plan.md', 'Zebra/Plan.md', 'Zebra/Plan.md'],
      ['Work/Plan.md', 'Zebra/Diary.md', 'Zebra/Diary.md'],
      ['Work/Plan.md', 'Shelf/Plan.md', 'Shelf/Plan.md'],
      ['Work/Plan.md', 'Shelf/Book.md', 'Shelf/Book.md'],
      ['Zebra/Diary.md', 'Work/Diary.md', 'Zebra/Diary.md'],
      ['Shelf/Book.md', 'Work/Book.md', 'Shelf/Book.md'],
      ['Shelf/Never.md', 'Work/Book.md', 'Shelf/Never.md'],
      ['Zebra/Diary.md', 'Shelf/Diary.md', 'Zebra/Diary.md'],
      ['Shelf/Book.md', 'Zebra/Book.md', 'Shelf/Book.md'],
    ]) {
      expect(await refusal(caller.rename(from, to)), `${from} to ${to}`).toEqual(NOT_ALLOWED(named))
    }
    expect(await owner(server).paths()).toEqual(['Shelf/Book.md', 'Work/Plan.md', 'Zebra/Diary.md'])
    expect(await owner(server).history()).toEqual([])
    await fine(caller.rename('Work/Plan.md', 'Work/Plan 2.md'))
  })

  it('has a history on each side, which names nothing of the other', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    await writeKeys(vault, [rina.entry])
    const server = await vault.open()
    const [me, caller] = [owner(server), as(server, rina.token)]
    const ai = app(server)
    const idOf = async (/** @type {string} */ path) => (await me.history({ path }))[0].id

    await fine(ai.put('Work/Note.md', 'one\n'))
    const first = await idOf('Work/Note.md')
    await fine(ai.put('Work/Note.md', 'two\n'))
    const second = await idOf('Work/Note.md')
    await fine(me.rename('Work/Note.md', 'Zebra/Note.md'))
    const moved = await idOf('Zebra/Note.md')
    await fine(ai.put('Zebra/Note.md', 'quagga\n'))
    const hidden = await idOf('Zebra/Note.md')
    // Taken back where it cannot be seen.
    await fine(me.put('Zebra/Note.md', 'one\n', { 'x-spacelink-undo': `${second},${hidden}` }))
    await fine(me.rename('Zebra/Note.md', 'Work/Back.md'))
    await fine(me.put('Work/Back.md', 'one again\n', { 'x-spacelink-undo': `${hidden},${first}` }))
    const both = await idOf('Work/Back.md')
    await fine(me.put('Work/Back.md', 'two\n', { 'x-spacelink-restore': hidden }))
    const restored = await idOf('Work/Back.md')
    await fine(me.put('Work/Back.md', 'three\n', { 'x-spacelink-undo': moved }))
    const onlyHidden = await idOf('Work/Back.md')

    const mine = await me.history()
    const named = (/** @type {any[]} */ list, /** @type {string} */ id) => list.find((entry) => entry.id === id)
    expect(named(mine, second).undone, 'the owner sees that it was').toBe(true)
    expect(named(mine, both).undoes).toEqual([hidden, first])
    expect(named(mine, restored).restores).toBe(hidden)

    // What it was before it went away is gone with it, also under the name they knew.
    const theirs = await caller.history()
    expect(theirs.map(({ id }) => id)).toEqual([onlyHidden, restored, both])
    for (const entry of theirs) {
      expect(entry).not.toHaveProperty('undoes')
      expect(entry).not.toHaveProperty('restores')
      expect(entry.undone).toBe(false)
    }
    for (const id of mine.map((entry) => entry.id).filter((id) => !theirs.some((entry) => entry.id === id))) {
      expect(JSON.stringify(theirs)).not.toContain(id)
      for (const side of /** @type {const} */ (['before', 'after'])) expect(await refusal(caller.text(id, side))).toEqual(NO_CHANGE)
    }
    // By either of its names, no further than they can see.
    expect((await caller.history({ path: 'Work/Back.md' })).map(({ id }) => id)).toEqual([onlyHidden, restored, both])
    expect(await caller.history({ path: 'Work/Note.md' })).toEqual([])
    expect((await me.history({ path: 'Work/Back.md' })).length).toBe(mine.length)

    // A mark for a change they cannot see is answered like one for none at all.
    const marks = [hidden, '000000001-00000001'].map((id) => caller.put(`Work/Marked ${id === hidden}.md`, 'x\n', { 'x-spacelink-undo': id }))
    const [seen, unseen] = await Promise.all(marks.map(whole))
    expect(seen.status).toBe(unseen.status)
  })

  it('names no task that somebody may not read, and still says why', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Zebra/Task.md': 'quagga\n', 'Work/Task.md': 'task\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    await writeKeys(vault, [rina.entry, appFor('my-helper', { '': 'propose' }), appFor('free', { '': 'write' }), appFor('kept-out', { '': 'read', Zebra: 'none' })])
    const server = await vault.open()
    await vault.copied()
    const free = app(server, { ...AI, 'x-spacelink-actor': 'free' })
    const [me, theirs] = [owner(server), as(server, rina.token, PERSON)]
    const streams = await Promise.all([me.stream(), theirs.stream()])
    await fine(free.put('Home.md', 'one\n', because('Asked for.', 'Zebra/Task.md')))
    await fine(free.put('Home.md', 'two\n', because('Asked for too.', 'Work/Task.md')))
    const asked = await app(server).put('Home.md', 'three\n', because('And this.', 'Zebra/Task.md'))
    expect(asked.status).toBe(423)
    const { id } = (await asked.json()).proposal

    const told = async (/** @type {Caller} */ caller) => [
      ...(await caller.history()).map(({ why, task }) => [why, task]),
      ...(await caller.suggestions()).proposals.map(({ why, task }) => [why, task]),
    ]
    expect(await told(me)).toEqual([['Asked for too.', 'Work/Task.md'], ['Asked for.', 'Zebra/Task.md'], ['And this.', 'Zebra/Task.md']])
    expect(await told(theirs)).toEqual([['Asked for too.', 'Work/Task.md'], ['Asked for.', undefined], ['And this.', undefined]])
    const keptOut = await app(server, { ...AI, 'x-spacelink-actor': 'kept-out' }).history()
    expect(keptOut.map(({ task }) => task)).toEqual(['Work/Task.md', undefined])
    expect(JSON.stringify([await theirs.history(), await theirs.suggestions(), keptOut])).not.toMatch(TELLTALE)

    // Nor by what comes on its own, nor by the change that it becomes.
    await fine(theirs.put('Home.md', 'three\n', { 'x-spacelink-proposal': id }))
    expect((await me.history())[0]).toMatchObject({ why: 'And this.', task: 'Zebra/Task.md', proposal: id })
    expect(await told(theirs)).toEqual([['And this.', undefined], ['Asked for too.', 'Work/Task.md'], ['Asked for.', undefined], ['And this.', undefined]])
    await until(() => streams.every((stream) => stream.history().length >= 3))
    expect(streams[1].blocks.join('\n')).not.toMatch(TELLTALE)
    for (const stream of streams) await stream.close()

    // What a caller sends is asked for by nobody: it is not told whether that task is there.
    const answers = await Promise.all(['Zebra/Task.md', 'Zebra/Never.md'].map((task, at) => whole(theirs.put(`Work/${at}.md`, 'x\n', because('x', task)))))
    expect(answers.map(({ status }) => status)).toEqual([200, 200])
  })

  it('has the past that every name it has had since lets somebody see', async () => {
    const cases = JSON.parse(await readFile(new URL('./testing/fixtures/moved-cases.json', import.meta.url), 'utf8'))
    for (const { about, rules: ruled, lines, seen, tasks = [] } of cases) {
      const vault = await newVault({})
      const rina = keyFor(vault, 'person', 'rina', undefined, ruled ? { access: ruled } : {})
      await writeKeys(vault, [rina.entry])
      const folder = join(vault.root, '.spacelink', 'proposals')
      for (const place of [vault.history, folder]) await mkdir(place, { recursive: true })
      const start = Date.now() - 86_400_000
      /** @type {string[]} */
      const ids = []
      for (const index of lines.keys()) ids.push(idAt(start + index * 60_000, '0000000a'))
      const isSuggested = (/** @type {number} */ index) => lines[index].suggested === true
      for (const [index, { outside, outsideOf, undoes, restores, suggested, ...line }] of lines.entries()) {
        const text = (/** @type {number} */ at) => `quagga ${about} ${at}`
        if (suggested) {
          const base = ['edit', 'remove', 'rename'].includes(line.action) ? { base: hashOf(text(0)) } : {}
          const after = ['create', 'edit'].includes(line.action) ? { after: hashOf(text(0)) } : {}
          const said = { id: ids[index], time: start + index * 60_000, ...line, ...base, ...after, actor: HELPER, session: 'none' }
          await writeFile(join(folder, `${ids[index]}.json`), JSON.stringify(said))
          continue
        }
        const last = outsideOf ?? index
        const sides = { create: { after: last }, edit: { before: last - 1, after: last }, remove: { before: last }, rename: { after: last }, forget: {} }[/** @type {'edit'} */ (line.action)]
        const hashes = Object.fromEntries(Object.entries(sides).map(([side, at]) => [side, hashOf(text(at))]))
        const marks = { ...(undoes ? { undoes: undoes.map((/** @type {number} */ at) => ids[at]) } : {}), ...(restores === undefined ? {} : { restores: ids[restores] }) }
        // What another PC sees done to its folder by a sync program, it writes down as from outside.
        const by = outsideOf === undefined && !outside ? { device: '0badcafe', actor: OWNER } : { device: 'deadbeef', actor: OUTSIDE }
        await vault.fromAnotherPc(by.device, { v: 1, id: ids[index], time: start + index * 60_000, ...line, ...hashes, actor: by.actor, ...marks }, Object.values(sides).map(text))
      }
      const server = await vault.open()
      const caller = as(server, rina.token)
      const wanted = seen.filter((/** @type {number} */ index) => !isSuggested(index)).map((/** @type {number} */ index) => ids[index])
      const theirs = await caller.history()
      expect(theirs.map(({ id }) => id).reverse(), about).toEqual(wanted)
      const open = seen.filter(isSuggested).map((/** @type {number} */ index) => ids[index])
      const { proposals, waiting } = await caller.suggestions()
      expect(proposals.map(({ id }) => id).reverse(), about).toEqual(open)
      expect(waiting, about).toBe(open.length)
      const named = [...theirs, ...proposals].filter(({ task }) => task !== undefined).map(({ id }) => ids.indexOf(id))
      expect(named.sort((a, b) => a - b), about).toEqual(tasks)
      const all = await owner(server).suggestions()
      expect(all.waiting, about).toBe(lines.filter((/** @type {any} */ { suggested }) => suggested).length)
      for (const [index, { action }] of lines.entries()) {
        if (!isSuggested(index) || action === 'rename') continue
        const { status } = await caller.suggestion(ids[index], action === 'create' ? 'after' : 'base')
        expect(status, `${about}: ${index}`).toBe(open.includes(ids[index]) ? 200 : 404)
      }
      // Nor by asking for one name, one page or one text at a time.
      for (const path of new Set(lines.flatMap((/** @type {any} */ line) => [line.path, line.from ?? line.path]))) {
        const known = (await caller.history({ path: String(path) })).map(({ id }) => id)
        expect(known.filter((id) => !wanted.includes(id)), `${about}: ${path}`).toEqual([])
      }
      const pages = []
      for (let before = ''; pages.length < 20; before = pages.at(-1)) {
        const { entries, next } = await caller.json(`/api/history?limit=1${before ? `&before=${before}` : ''}`)
        pages.push(...entries.map((/** @type {any} */ { id }) => id))
        if (!next) break
      }
      expect(pages.reverse(), about).toEqual(wanted)
      for (const [index, id] of ids.entries()) {
        if (isSuggested(index)) continue
        // Asked for by its id it may be there: it is told once, and not hidden.
        if (lines[index].outsideOf !== undefined && wanted.length) continue
        const { status } = await caller.text(id, lines[index].action === 'remove' ? 'before' : 'after')
        expect(status, `${about}: ${index}`).toBe(wanted.includes(id) ? 200 : 404)
      }
      await server.stop()
    }
  })

  it('takes what an AI suggested for it along, and tells nobody of it whom it is hidden from', async () => {
    const vault = await newVault({ 'Work/Plan.md': 'plan\n', 'Work/Other.md': 'other\n', 'Work/Task.md': 'task\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    await writeKeys(vault, [rina.entry, appFor('my-helper', { '': 'propose' })])
    const server = await vault.open()
    await vault.copied()
    const [me, caller, ai] = [owner(server), as(server, rina.token, PERSON), app(server)]
    const suggest = async (/** @type {string} */ path, /** @type {string} */ text, /** @type {string} */ task) => {
      const answer = await ai.put(path, text, because(`For ${text}`, task))
      expect(answer.status).toBe(423)
      return (await answer.json()).proposal.id
    }
    const NONE = { status: 404, error: 'There is no such suggestion.' }
    const first = await suggest('Work/Plan.md', 'quagga\n', 'Work/Task.md')
    const settled = await suggest('Work/Plan.md', 'quagga too\n', 'Work/Task.md')
    const other = await suggest('Work/Other.md', 'other two\n', 'Work/Plan.md')
    expect((await caller.suggestions()).waiting).toBe(3)
    expect((await caller.suggestions()).proposals[0]).toMatchObject({ id: other, task: 'Work/Plan.md' })
    expect((await caller.suggestion(first, 'after')).status).toBe(200)

    await fine(me.rename('Work/Plan.md', 'Zebra/Plan.md'))
    const streams = await Promise.all([me.stream(), caller.stream()])
    const theirs = await caller.suggestions()
    expect(theirs).toMatchObject({ proposals: [{ id: other }], waiting: 1, next: null })
    expect(theirs.proposals).toHaveLength(1)
    expect(theirs.proposals[0]).not.toHaveProperty('task')
    expect((await me.suggestions()).waiting).toBe(3)
    for (const query of [{ path: 'Work/Plan.md' }, { state: 'waiting', limit: 1, before: other }]) {
      expect((await caller.suggestions(query)).proposals).toEqual([])
    }
    for (const id of [first, settled]) {
      for (const side of /** @type {const} */ (['base', 'after'])) expect(await refusal(caller.suggestion(id, side))).toEqual(NONE)
      expect(await refusal(caller.settle(id, 'rejected'))).toEqual(NONE)
    }
    // Nor by agreeing to it, whatever has come to be under that name.
    await fine(me.put('Work/Plan.md', 'plan\n'))
    expect(await refusal(caller.put('Work/Plan.md', 'quagga\n', { 'x-spacelink-proposal': first }))).toEqual(NONE)
    expect(await (await caller.get('Work/Plan.md')).text()).toBe('plan\n')
    const later = await suggest('Work/Plan.md', 'later\n', 'Work/Task.md')
    expect((await caller.suggestions()).proposals.map(({ id }) => id)).toEqual([later, other])

    // What comes on its own says nothing of it either, and still tells of the others in turn.
    await fine(me.settle(settled, 'rejected', 'No.'))
    await fine(caller.settle(later, 'rejected'))
    await fine(me.settle(other, 'rejected'))
    await until(() => streams.every((stream) => stream.proposals().some(({ id, state }) => id === other && state === 'settled')))
    const told = streams.map((stream) => stream.proposals().map(({ id, state }) => `${[first, settled, other, later].indexOf(id)} ${state}`))
    expect(told).toEqual([['3 waiting', '1 settled', '3 settled', '2 settled'], ['3 waiting', '3 settled', '2 settled']])
    expect(streams[1].blocks.join('\n')).not.toMatch(TELLTALE)
    for (const stream of streams) await stream.close()
    expect(JSON.stringify(await caller.suggestions())).not.toContain(settled)
    expect((await me.suggestions()).proposals.map(({ id }) => id)).toEqual([later, other, settled, first])
  })

  it('keeps its past when somebody it is hidden from erases a new one of its name', async () => {
    const vault = await newVault({})
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    await writeKeys(vault, [rina.entry, appFor('my-helper', { '': 'propose' }), appFor('free', { '': 'write' })])
    const server = await vault.open()
    const [me, caller, ai, free] = [owner(server), as(server, rina.token, PERSON), app(server), app(server, { ...AI, 'x-spacelink-actor': 'free' })]
    const texts = ['quagga one\n', 'quagga two\n']
    for (const text of texts) await fine(free.put('Work/Plan.md', text))
    expect((await ai.put('Work/Plan.md', 'quagga three\n')).status).toBe(423)
    await fine(me.rename('Work/Plan.md', 'Zebra/Plan.md'))
    const before = await me.history()
    await fine(free.put('Work/Plan.md', 'new\n'))
    await fine(free.put('Work/Plan.md', 'newer\n'))
    expect((await ai.put('Work/Plan.md', 'newest\n')).status).toBe(423)

    expect(await (await fine(caller.forget('Work/Plan.md'))).json()).toEqual({ path: 'Work/Plan.md', forgotten: 2 })
    expect(await caller.history()).toEqual([])
    expect(await me.history()).toEqual(before)
    expect(before.map(({ action, path }) => [action, path])).toEqual([['rename', 'Zebra/Plan.md'], ['edit', 'Work/Plan.md'], ['create', 'Work/Plan.md']])
    for (const [at, text] of texts.entries()) expect(await (await fine(me.text(before[2 - at].id, 'after'))).text()).toBe(text)
    const suggested = (await me.suggestions()).proposals
    expect(suggested).toMatchObject([{ state: 'settled', reason: 'The history of this note was erased.' }, { state: 'waiting' }])
    expect(await (await fine(me.suggestion(suggested[1].id, 'after'))).text()).toBe('quagga three\n')
    const line = (await vault.lines()).find(({ action }) => action === 'forget')
    expect(Object.keys(line)).toEqual(['v', 'id', 'time', 'action', 'path', 'names', 'spares', 'actor'])
    // What was there first, up to the last of it: how it went.
    expect(line.spares).toEqual(['', before[0].id])

    // A server that starts later reads it the same, whichever it is.
    await server.stop()
    for (const command of PROGRAMS) {
      const again = await vault.open({ command })
      expect(await owner(again).history()).toEqual(before)
      expect(await as(again, rina.token).history()).toEqual([])
      expect((await owner(again).suggestions()).waiting).toBe(1)
      await again.stop()
    }
    // The owner erases all of it.
    const last = await vault.open()
    expect((await (await fine(owner(last).forget('Zebra/Plan.md'))).json()).forgotten).toBe(3)
    expect(await owner(last).history()).toEqual([])
    expect((await vault.lines()).at(-1)).not.toHaveProperty('spares')
  })

  it('is not called undone by somebody it is hidden from now', async () => {
    const vault = await newVault({})
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    await writeKeys(vault, [rina.entry])
    const server = await vault.open()
    const [me, caller, ai] = [owner(server), as(server, rina.token, PERSON), app(server)]
    for (const path of ['Work/Plan.md', 'Work/Other.md']) await fine(ai.put(path, 'one\n'))
    const [other, plan] = (await caller.history()).map(({ id }) => id)
    await fine(me.rename('Work/Plan.md', 'Zebra/Plan.md'))
    await fine(caller.put('Work/Mine.md', 'mine\n', { 'x-spacelink-undo': `${plan},${other}` }))
    const [mine, , ...rest] = await me.history()
    expect(mine).toMatchObject({ path: 'Work/Mine.md', undoes: [other] })
    expect(rest.map(({ id, undone }) => [id, undone])).toEqual([[other, true], [plan, false]])
  })

  it('has nothing undone by somebody who could not have undone it', async () => {
    const vault = await newVault({})
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'read', Hidden: 'none' })
    await writeKeys(vault, [rina.entry])
    const server = await vault.open()
    const [me, caller, ai] = [owner(server), as(server, rina.token, PERSON), app(server)]
    const newest = async () => (await me.history())[0]
    /** @type {Record<string, string>} */
    const ids = {}
    for (const folder of ['Zebra', 'Hidden', 'Work']) {
      await fine(ai.put(`${folder}/Note.md`, 'one\n'))
      ids[folder] = (await newest()).id
    }
    await fine(me.rename('Work/Note.md', 'Zebra/Moved.md'))
    ids.moved = (await newest()).id
    const all = Object.values(ids).join(',')
    /** Which of them are undone, as the owner sees it. */
    const undone = async () => {
      const list = await me.history()
      return Object.keys(ids).filter((name) => list.find((entry) => entry.id === ids[name]).undone)
    }

    // By a save, a deletion and a rename, each of a note of their own.
    const { Work: _theirs, ...others } = ids
    const mark = { 'x-spacelink-undo': Object.values(others).join(',') }
    await fine(caller.put('Mine.md', 'mine\n', mark))
    expect(await newest()).not.toHaveProperty('undoes')
    await fine(caller.rename('Mine.md', 'Mine too.md', mark))
    expect(await newest()).not.toHaveProperty('undoes')
    await fine(caller.remove('Mine too.md', mark))
    expect(await newest()).toMatchObject({ action: 'remove', path: 'Mine too.md' })
    expect(await newest()).not.toHaveProperty('undoes')
    expect(await undone()).toEqual([])

    // What they may change they may undo, whatever else is named with it.
    await fine(caller.put('Work/Note.md', 'none\n', { 'x-spacelink-undo': all }))
    expect((await newest()).undoes).toEqual([ids.Work])
    expect(await undone()).toEqual(['Work'])
    // And the owner everything.
    await fine(me.put('Work/Note.md', 'none at all\n', { 'x-spacelink-undo': all }))
    expect((await undone()).sort()).toEqual(Object.keys(ids).sort())
  })

  it('is forgotten as far as somebody may write', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none', Shelf: 'read' })
    const claude = keyFor(vault, 'ai', 'claude', { '': 'write' })
    await writeKeys(vault, [rina.entry, claude.entry])
    const server = await vault.open()
    const [me, caller] = [owner(server), as(server, rina.token)]
    await fine(app(server).put('Zebra/Note.md', 'quagga\n'))
    await fine(app(server).put('Zebra/Note.md', 'quagga two\n'))
    await fine(me.rename('Zebra/Note.md', 'Work/Note.md'))
    await fine(app(server).put('Work/Note.md', 'three\n'))
    await fine(app(server).put('Work/Note.md', 'four\n'))
    await fine(app(server).put('Shelf/Book.md', 'book\n'))

    expect(await refusal(as(server, claude.token).forget('Work/Note.md'))).toEqual({ status: 403, error: 'Only a person can erase history.' })
    expect(await refusal(caller.forget('Zebra/Note.md'))).toEqual(NOT_ALLOWED('Zebra/Note.md'))
    expect(await refusal(caller.forget('Zebra/Never.md'))).toEqual(NOT_ALLOWED('Zebra/Never.md'))
    expect(await refusal(caller.forget('Shelf/Book.md'))).toEqual(NOT_ALLOWED('Shelf/Book.md'))
    const shown = await caller.history({ path: 'Work/Note.md' })
    expect(shown).toHaveLength(2)
    expect(await (await fine(caller.forget('Work/Note.md'))).json()).toEqual({ path: 'Work/Note.md', forgotten: 2 })
    expect(await caller.history({ path: 'Work/Note.md' })).toEqual([])

    // What was written where they cannot see it is not theirs to erase.
    const kept = (await me.history()).filter(({ path }) => path === 'Zebra/Note.md')
    expect(kept.map(({ action }) => action)).toEqual(['edit', 'create'])
    expect(await (await me.text(kept[1].id, 'after')).text()).toBe('quagga\n')
    expect(await (await me.text(kept[0].id, 'after')).text()).toBe('quagga two\n')
    await server.stop()
    const again = await vault.open()
    expect((await owner(again).history()).filter(({ path }) => path === 'Zebra/Note.md')).toHaveLength(2)
    expect(await as(again, rina.token).history({ path: 'Work/Note.md' })).toEqual([])
  })
})

describe('what each level lets somebody do', { timeout: 60_000 }, () => {
  it('is to read, to suggest, or to write, folder by folder', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Work/Pay/2026.md': 'pay\n', 'Memory/Tea.md': 'tea\n', 'Later/x.md': 'later\n' })
    const levels = { '': 'read', Work: 'write', 'Work/Pay': 'none', Memory: 'write', 'Memory/Fixed.md': 'read', Later: 'comment', Wish: 'propose' }
    const people = keyFor(vault, 'person', 'rina', levels)
    const ais = keyFor(vault, 'ai', 'claude', levels)
    await writeKeys(vault, [people.entry, ais.entry])
    const server = await vault.open()
    for (const { token, entry } of [people, ais]) {
      const caller = as(server, token)
      const paths = await caller.paths()
      expect(paths).toEqual(expect.arrayContaining(['Home.md', 'Memory/Tea.md', 'Work/Plan.md']))
      expect(paths.filter((path) => /^(Work\/Pay|Later)/.test(path))).toEqual([])
      expect(await (await fine(caller.get('Home.md'))).text()).toBe('home\n')
      // A person does not suggest: there they read.
      if (entry.kind === 'ai') {
        const { status, error } = await refusal(caller.put('Wish/New.md', 'mine\n'))
        expect({ status, error }).toEqual({ status: 423, error: `"Wish/New.md" was not changed. The change is waiting for the user's approval.` })
        expect(await refusal(caller.rename('Home.md', 'Wish/Home.md'))).toEqual(NOT_ALLOWED('Home.md'))
      }
      for (const path of ['Home.md', 'Never.md', 'Shelf/New.md', 'Memory/Fixed.md', ...(entry.kind === 'ai' ? [] : ['Wish/New.md']), 'Later/x.md', 'Later/Never.md', 'Work/Pay/2026.md', 'Work/Pay.md']) {
        for (const headers of [{}, { 'if-match': `"${hashOf('home\n')}"` }, { 'if-match': '"nothing"' }]) {
          expect(await refusal(caller.put(path, 'mine\n', headers)), path).toEqual(NOT_ALLOWED(path))
          expect(await refusal(caller.remove(path, headers)), path).toEqual(NOT_ALLOWED(path))
        }
      }
      await fine(caller.put('Work/Plan.md', `by ${entry.id}\n`))
      await fine(caller.put(`Memory/${entry.id}.md`, 'new\n'))
      await fine(caller.rename(`Memory/${entry.id}.md`, `Work/${entry.id}.md`))
      await fine(caller.remove(`Work/${entry.id}.md`))
    }
    expect((await vault.read('Home.md')).toString()).toBe('home\n')
    // The changes are theirs, by the name in the file and not by one they give.
    const [, , , edit] = await as(server, ais.token).history({ actor: 'claude' })
    expect(edit).toMatchObject({ action: 'edit', path: 'Work/Plan.md', actor: { kind: 'ai', id: 'claude', name: 'Claude', via: 'key' } })
    const byRina = await owner(server).history({ actor: 'rina' })
    expect(byRina.length).toBeGreaterThan(0)
    expect(byRina[0].actor).toEqual({ kind: 'person', id: 'rina', name: 'Rina', via: 'key' })
  })

  it('is told to whoever asks, ready to use, and without a name of what is hidden', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const names = ['Home.md', 'Work/Plan.md', 'Work.md', 'Work/Pay/x.md', 'Work/Pay/Mine/x.md', 'Memory/Tea.md', 'Later/x.md', 'Wish/x.md', 'Zebra/x.md', 'Zebra/Open/x.md', 'Else/x.md']
    /** @type {Record<string, string>[]} */
    const lists = [
      { '': 'write' },
      { '': 'read' },
      { '': 'none' },
      {},
      { Work: 'write' },
      { '': 'write', Zebra: 'none' },
      { '': 'read', Work: 'write', 'Work/Pay': 'none', 'Work/Pay/Mine': 'read' },
      { '': 'write', 'work/pay.': 'read', Later: 'comment', Wish: 'propose' },
      { '': 'none', Zebra: 'none', 'Zebra/Open': 'write' },
      { '': 'read', Memory: 'write', 'Work.md': 'none' },
      { '': 'propose', Memory: 'write', Zebra: 'none', 'Zebra/Open': 'propose' },
      { '': 'propose' },
    ]
    const people = lists.map((levels, at) => keyFor(vault, 'person', `p${at}`, levels))
    const ais = lists.map((levels, at) => keyFor(vault, 'ai', `a${at}`, levels))
    await writeKeys(vault, [...people, ...ais].map(({ entry }) => entry).concat(/** @type {any} */ (lists.map((levels, at) => appFor(`app-${at}`, levels)))))
    const server = await vault.open()
    /** What may be done there in truth: it is tried, and taken back. @param {Caller} caller @param {string} path */
    const inTruth = async (caller, path) => {
      const change = await caller.put(path, 'tried\n')
      const { proposal } = /** @type {any} */ (await change.json())
      if (change.status === 423) await fine(caller.settle(proposal.id, 'withdrawn'))
      if (change.status === 423) return 'propose'
      if (change.status === 200) await fine(owner(server).put(path, 'there\n'))
      if (change.status === 200) return 'write'
      expect(change.status).toBe(403)
      return (await caller.get(path)).status === 404 && !(await caller.paths()).includes(path) ? 'none' : 'read'
    }
    for (const path of names) if (path !== 'Home.md') await fine(owner(server).put(path, 'there\n'))

    /** @param {Caller} caller @param {string} about @param {(path: string) => string} expected */
    const check = async (caller, about, expected) => {
      const said = await caller.about()
      expect(said.features, about).toEqual(['history', 'proposals', 'access', 'meaning', 'models'])
      const list = /** @type {{ folder: string, access: string }[]} */ (said.access)
      expect(list.filter(({ folder }) => folder === ''), about).toHaveLength(1)
      expect(list.filter(({ folder, access }) => access === 'none' && folder !== ''), about).toEqual([])
      expect(list.every(({ access }) => ['none', 'read', ...(said.you.kind === 'ai' ? ['propose'] : []), 'write'].includes(access)), about).toBe(true)
      expect(said.writable, about).toBe(list.some(({ access }) => access === 'write'))
      for (const path of names) {
        const truth = await inTruth(caller, path)
        expect(truth, `${about}: ${path}`).toBe(expected(path))
        // The list says of what they can see what is so.
        if (truth !== 'none') expect(accessFor(list, said.you.kind, path), `${about}: ${path} in ${JSON.stringify(list)}`).toBe(truth)
      }
    }
    const LEVELS = ['none', 'read', 'propose', 'write']
    const lower = (/** @type {string} */ a, /** @type {string} */ b) => LEVELS[Math.min(LEVELS.indexOf(a), LEVELS.indexOf(b))]
    for (const [at, levels] of lists.entries()) {
      await check(as(server, people[at].token), `a person with ${JSON.stringify(levels)}`, (path) => accessFor(rules(levels), 'person', path))
      await check(as(server, ais[at].token), `an AI with ${JSON.stringify(levels)}`, (path) => accessFor(rules(levels), 'ai', path))
      // Two lists at once: the lower of what each says.
      const other = (at + 3) % lists.length
      await check(as(server, people[at].token, { ...AI, 'x-spacelink-actor': `app-${other}` }), `an app with ${JSON.stringify(lists[other])} and the key of a person with ${JSON.stringify(levels)}`, (path) =>
        lower(accessFor(rules(levels), 'person', path), accessFor(rules(lists[other]), 'ai', path)))
    }
    const mine = await owner(server).about()
    expect(mine).toMatchObject({ writable: true, features: ['history', 'proposals', 'access', 'meaning', 'models'], access: [{ folder: '', access: 'write' }], you: { kind: 'person', id: 'owner', name: 'Owner', via: 'token' } })
  })
})

describe('who somebody is', { timeout: 60_000 }, () => {
  /** @type {Vault} */
  let vault
  /** @type {Opened} */
  let server
  /** @type {Record<string, ReturnType<typeof keyFor>>} */
  let keys
  beforeAll(async () => {
    vault = await vaultWith({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Zebra/Diary.md': 'quagga\n' })
    await mkdir(join(vault.home, 'Elsewhere'))
    await writeFile(join(vault.home, 'Elsewhere', 'Theirs.md'), 'theirs\n')
    keys = {
      rina: keyFor(vault, 'person', 'rina', { '': 'read', Work: 'write' }),
      claude: keyFor(vault, 'ai', 'claude', { '': 'read', Work: 'write' }),
      elsewhere: keyFor(vault, 'person', 'elsewhere', { '': 'write' }, { vault: join(vault.home, 'Elsewhere') }),
      bare: keyFor(vault, 'person', 'bare', undefined),
      nullish: keyFor(vault, 'person', 'nullish', undefined, { access: null }),
      odd: keyFor(vault, 'person', 'odd', undefined, { access: 'none' }),
      bareAi: keyFor(vault, 'ai', 'bare-ai', undefined),
      nullAi: keyFor(vault, 'ai', 'null-ai', undefined, { access: null }),
      oddAi: keyFor(vault, 'ai', 'odd-ai', undefined, { access: { '': 'write' } }),
      robot: keyFor(vault, 'person', 'robot', { '': 'write' }, { kind: 'robot' }),
      appKey: keyFor(vault, 'person', 'app-key', { '': 'write' }, { kind: 'app' }),
      homeless: keyFor(vault, 'person', 'homeless', { '': 'write' }, { vault: undefined }),
      nowhere: keyFor(vault, 'person', 'nowhere', { '': 'write' }, { vault: 7 }),
      lost: keyFor(vault, 'person', 'lost', { '': 'write' }, { vault: join(vault.home, 'Lost') }),
    }
    await writeKeys(vault, [
      ...Object.values(keys).map(({ entry }) => entry),
      appFor('my-helper', { '': 'read', Zebra: 'none' }),
      { id: 'no-list', kind: 'app', name: 'No list' },
      appFor('all', { '': 'write' }),
      appFor('twice', { '': 'write' }),
      appFor('twice', { '': 'write', Zebra: 'none' }),
      appFor('*', { '': 'none', Home: 'read' }),
      // What no version of this knows.
      null, 'text', 7, { id: 'half' }, { kind: 'person', hash: 7 },
    ])
    server = await vault.open()
  })
  afterAll(() => vault?.close())

  it('is known by the key alone, and only to the letter', async () => {
    const { token } = keys.rina
    expect(token).toMatch(/^slk_[A-Za-z0-9_-]{43}$/)
    expect((await as(server, token).about()).you).toEqual({ kind: 'person', id: 'rina', name: 'Rina', via: 'key' })
    expect(await as(server, token).json('/api/auth/me')).toMatchObject({ signedIn: false })
    const wrong = [newToken(), token.slice(0, -1), `${token}x`, token.slice(4), token.toUpperCase(), 'slk_', 'rina', keys.rina.entry.hash, `slk_${keys.rina.entry.hash}`]
    const nobody = await whole(as(server, 'x'.repeat(43)).call('/api/files'))
    expect(nobody.status).toBe(401)
    for (const one of wrong) expect(await whole(as(server, one).call('/api/files')), one).toEqual(nobody)
  })

  it('is nobody with an entry that is no key', async () => {
    const nobody = await whole(as(server, newToken()).call('/api/vault'))
    for (const name of ['robot', 'appKey']) {
      expect(await whole(as(server, keys[name].token).call('/api/vault')), name).toEqual(nobody)
      expect((await as(server, keys[name].token).put('Home.md', 'x')).status, name).toBe(401)
    }
  })

  it('gets into no folder when the key names none that is there', async () => {
    for (const name of ['homeless', 'nowhere', 'lost']) {
      for (const answer of [as(server, keys[name].token).call('/api/vault'), as(server, keys[name].token).call('/api/files'), as(server, keys[name].token).put('Home.md', 'x')]) {
        const { status, body } = await whole(answer)
        expect(status, name).toBeGreaterThanOrEqual(400)
        expect(body, name).not.toContain(vault.home)
      }
    }
    expect(existsSync(join(vault.home, 'Lost')), 'and none is made for it').toBe(false)
  })

  it('stays who it is when it signs out, since it never signed in', async () => {
    const { token } = keys.rina
    const [mine, owners] = [await whole(as(server, token).call('/api/auth/logout', { method: 'POST' })), await whole(owner(server).call('/api/auth/logout', { method: 'POST' }))]
    expect(mine).toEqual(owners)
    expect((await as(server, token).about()).you.id).toBe('rina')
  })

  it('is one app however often the file names it, with the least it is given', async () => {
    expect(await app(server, { 'x-spacelink-actor': 'twice' }).paths()).toEqual(['Home.md', 'Work/Plan.md'])
  })

  it('may do what the list says, and with none a person all and an AI nothing', async () => {
    for (const name of ['bare', 'nullish']) {
      expect((await as(server, keys[name].token).about()).access, name).toEqual([{ folder: '', access: 'write' }])
      expect(await as(server, keys[name].token).paths()).toEqual(['Home.md', 'Work/Plan.md', 'Zebra/Diary.md'])
    }
    for (const name of ['odd', 'bareAi', 'nullAi', 'oddAi']) {
      const caller = as(server, keys[name].token)
      expect(await caller.about(), name).toMatchObject({ writable: false, access: [{ folder: '', access: 'none' }] })
      expect(await caller.paths(), name).toEqual([])
      expect(await caller.history(), name).toEqual([])
      expect(await refusal(caller.get('Home.md')), name).toEqual(NOT_THERE('Home.md'))
      expect(await refusal(caller.put('Home.md', 'x')), name).toEqual(NOT_ALLOWED('Home.md'))
    }
    expect((await app(server, { 'x-spacelink-actor': 'no-list' }).about()).access).toEqual([{ folder: '', access: 'none' }])
  })

  it('opens the folder of the key, and no other', async () => {
    const caller = as(server, keys.elsewhere.token)
    expect(await caller.paths()).toEqual(['Theirs.md'])
    expect((await caller.about()).name).toBe('Elsewhere')
    expect((await caller.get('Home.md')).status).toBe(404)
    await fine(caller.put('New.md', 'new\n'))
    expect(await owner(server).paths()).not.toContain('New.md')
    expect(await readFile(join(vault.home, 'Elsewhere', 'New.md'), 'utf8')).toBe('new\n')
    expect((await owner(server).history()).filter(({ path }) => path === 'New.md')).toEqual([])
  })

  it('is an AI for whoever says so, with rules that only take away', async () => {
    const visible = async (/** @type {Caller} */ caller) => ({ you: (await caller.about()).you, paths: await caller.paths(), change: (await caller.put('Work/Plan.md', 'plan\n')).status })
    const says = (/** @type {string} */ id) => ({ 'x-spacelink-actor': id })
    const all = ['Home.md', 'Work/Plan.md', 'Zebra/Diary.md']
    expect(await visible(app(server))).toEqual({ you: HELPER, paths: ['Home.md', 'Work/Plan.md'], change: 403 })
    expect(await visible(app(server, says('all')))).toEqual({ you: { kind: 'ai', id: 'all', name: 'all', via: 'app' }, paths: all, change: 200 })
    // An app no rules were made for, one that spoils its name, and one from before there were names.
    for (const headers of [says('somebody'), says('MY-HELPER'), says('my-helper '.repeat(9)), says('my_helper'), { 'x-spacelink-client': 'assistant' }, { ...says(''), 'x-spacelink-client': 'assistant' }]) {
      expect(await visible(app(server, headers)), JSON.stringify(headers)).toMatchObject({ you: { kind: 'ai', via: 'app' }, paths: ['Home.md'], change: 403 })
    }
    // Neither does an app widen the key it comes with, nor the key the app.
    expect(await visible(as(server, keys.rina.token))).toMatchObject({ paths: all, change: 200 })
    expect(await visible(as(server, keys.rina.token, says('my-helper')))).toMatchObject({ you: { id: 'my-helper', via: 'app' }, paths: ['Home.md', 'Work/Plan.md'], change: 403 })
    expect(await refusal(as(server, keys.rina.token, says('all')).put('Home.md', 'x'))).toEqual(NOT_ALLOWED('Home.md'))
    // The key of an AI is that AI, whatever it says.
    for (const headers of [says('all'), says('my-helper'), says('NOT A NAME'), { 'x-spacelink-client': 'assistant' }]) {
      expect(await visible(as(server, keys.claude.token, headers))).toEqual({ you: { kind: 'ai', id: 'claude', name: 'Claude', via: 'key' }, paths: all, change: 200 })
    }
    expect(await refusal(as(server, keys.claude.token, says('all')).put('Home.md', 'x'))).toEqual(NOT_ALLOWED('Home.md'))
    // An app that calls itself by the name of a key is not that key.
    expect(await visible(app(server, says('claude')))).toMatchObject({ you: { id: 'claude', via: 'app' }, paths: ['Home.md'], change: 403 })
  })

  it('says it on the change stream too', async () => {
    const [mine, theirs, fromOutside] = [await app(server).stream(), await as(server, keys.rina.token).stream(), await owner(server).stream()]
    await fine(owner(server).put('Zebra/Diary.md', 'quagga again\n'))
    await fine(owner(server).put('Home.md', 'home again\n'))
    for (const stream of [mine, theirs, fromOutside]) await until(() => stream.unnamed().some((block) => block.includes('Home.md')))
    const paths = (/** @type {typeof mine} */ stream) => eventsOf(stream.unnamed()).map(({ path }) => path)
    expect(paths(mine)).toEqual(['Home.md'])
    expect(paths(theirs)).toEqual(['Zebra/Diary.md', 'Home.md'])
    expect(paths(fromOutside)).toEqual(['Zebra/Diary.md', 'Home.md'])
    for (const stream of [mine, theirs, fromOutside]) await stream.close()
  })

  it('is nobody at a server whose keys are turned off', async () => {
    for (const args of [['--keys', ''], ['--accounts', '']]) {
      const without = await vault.open({ args })
      expect((await as(without, keys.rina.token).call('/api/vault')).status, args.join(' ')).toBe(401)
      expect((await owner(without).about()).access).toEqual([{ folder: '', access: 'write' }])
      expect(await app(without).paths()).toContain('Zebra/Diary.md')
      await without.stop()
    }
  })

  it('is somebody at a server that has keys and no accounts, as the desktop app is', async () => {
    const without = await vault.open({ args: ['--accounts', '', '--keys', keysFileOf(vault)] })
    expect((await as(without, keys.rina.token).about()).you.id).toBe('rina')
    expect(await app(without).paths()).toEqual(['Home.md', 'Work/Plan.md'])
    await without.stop()
  })
})

describe('an account with rules', { timeout: 60_000 }, () => {
  it('is held to them wherever it is signed in, and keeps them', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Zebra/Diary.md': 'quagga\n' })
    const email = 'rina@example.com'
    await account(vault, email)
    const server = await vault.open()
    const rina = as(server, await signIn(server, email), PERSON)
    expect(await rina.paths()).toEqual(['Home.md', 'Work/Plan.md', 'Zebra/Diary.md'])
    expect((await rina.about()).access).toEqual([{ folder: '', access: 'write' }])
    const stream = await rina.stream()

    const ruled = await keysCommand(vault, ['--set-access', email, '--access', 'read', '--access', 'Work=write', '--access', 'Zebra=none'])
    expect(ruled.code, ruled.err).toBe(0)
    // At once for what is asked, and within seconds for what is only listened to.
    expect(await rina.paths()).toEqual(['Home.md', 'Work/Plan.md'])
    expect(await refusal(rina.put('Home.md', 'x'))).toEqual(NOT_ALLOWED('Home.md'))
    await fine(rina.put('Work/Plan.md', 'by rina\n'))
    expect((await rina.about()).access).toEqual([{ folder: '', access: 'read' }, { folder: 'Work', access: 'write' }])
    expect((await rina.about()).you).toMatchObject({ kind: 'person', name: email, via: 'account' })
    expect(await until(() => stream.state() !== 'open', CUT_OFF_MS)).toBe(true)
    expect(stream.state(), 'it was told so, not cut off').toBe('ended')

    // Another sign-in rewrites the file, and what stands in it stays.
    const again = as(server, await signIn(server, email), PERSON)
    expect(await again.paths()).toEqual(['Home.md', 'Work/Plan.md'])
    const { accounts } = JSON.parse(await readFile(join(vault.home, 'pc', 'accounts.json'), 'utf8'))
    expect(accounts[0].access).toEqual(rules({ '': 'read', Work: 'write', Zebra: 'none' }))
    const changed = await keysCommand(vault, ['--set-password', email, '--password', `${PASSWORD} two`])
    expect(changed.code, changed.err).toBe(0)
    expect(JSON.parse(await readFile(join(vault.home, 'pc', 'accounts.json'), 'utf8')).accounts[0].access).toEqual(accounts[0].access)
  })

  it('has nothing left when nobody can tell what they are', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Zebra/Diary.md': 'quagga\n' })
    const email = 'rina@example.com'
    await account(vault, email)
    const file = join(vault.home, 'pc', 'accounts.json')
    const server = await vault.open()
    const rina = as(server, await signIn(server, email), PERSON)
    const store = JSON.parse(await readFile(file, 'utf8'))
    for (const [access, paths] of /** @type {[any, string[]][]} */ ([
      ['none', []],
      [{ folder: 'Zebra', access: 'none' }, []],
      [[{ folder: '', access: 'write' }, { folder: 'Zebra', access: 'hide' }], ['Home.md']],
      [[{ folder: 'Zebra', access: 'none' }], ['Home.md']],
      [null, ['Home.md', 'Zebra/Diary.md']],
      [[], ['Home.md', 'Zebra/Diary.md']],
    ])) {
      store.accounts[0].access = access
      await writeFile(`${file}.new`, JSON.stringify(store))
      await rename(`${file}.new`, file)
      expect(await rina.paths(), JSON.stringify(access)).toEqual(paths)
    }
  })
})

describe('a right that is taken away', { timeout: 60_000 }, () => {
  it('ends the streams of whoever had it, and of nobody else', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n' })
    const removed = keyFor(vault, 'person', 'removed', { '': 'write' })
    const lowered = keyFor(vault, 'ai', 'lowered', { '': 'write' })
    const raised = keyFor(vault, 'ai', 'raised', { '': 'read', Work: 'none' })
    const same = keyFor(vault, 'person', 'same', { '': 'read' })
    const all = [removed, lowered, raised, same].map(({ entry }) => entry)
    await writeKeys(vault, [...all, appFor('my-helper', { '': 'write' }), appFor('other-app', { '': 'read' })])
    const server = await vault.open()
    const callers = {
      removed: as(server, removed.token),
      lowered: as(server, lowered.token),
      raised: as(server, raised.token),
      same: as(server, same.token),
      app: app(server),
      'other app': app(server, { 'x-spacelink-actor': 'other-app' }),
      owner: owner(server),
    }
    /** @type {Record<string, Awaited<ReturnType<Caller['stream']>>>} */
    const streams = {}
    for (const [name, caller] of Object.entries(callers)) streams[name] = await caller.stream()

    const started = Date.now()
    await writeKeys(vault, [
      { ...lowered.entry, access: rules({ '': 'write', Work: 'none' }) },
      { ...raised.entry, access: rules({ '': 'read' }) },
      // Another name for it is no other right.
      { ...same.entry, name: 'The same', createdAt: 1 },
      appFor('my-helper', { '': 'write', Work: 'none' }),
      appFor('other-app', { '': 'read' }),
    ])
    // At once for whatever is asked now.
    expect((await callers.removed.call('/api/files')).status).toBe(401)
    expect((await callers.removed.put('Home.md', 'x')).status).toBe(401)
    expect(await refusal(callers.lowered.put('Work/Plan.md', 'x'))).toEqual(NOT_ALLOWED('Work/Plan.md'))
    expect(await callers.lowered.paths()).toEqual(['Home.md'])
    expect(await callers.raised.paths()).toEqual(['Home.md', 'Work/Plan.md'])
    expect(await callers.app.paths()).toEqual(['Home.md'])

    const cut = ['removed', 'lowered', 'raised', 'app']
    await until(() => cut.every((name) => streams[name].state() !== 'open'), CUT_OFF_MS)
    expect(Object.fromEntries(Object.entries(streams).map(([name, stream]) => [name, stream.state()]))).toEqual({
      removed: 'ended', lowered: 'ended', raised: 'ended', app: 'ended', same: 'open', 'other app': 'open', owner: 'open',
    })
    await sleep(Math.max(0, started + CUT_OFF_MS + 5_000 - Date.now()))
    expect(['same', 'other app', 'owner'].map((name) => streams[name].state())).toEqual(['open', 'open', 'open'])
    await expect(callers.removed.stream()).rejects.toThrow('401')
    const again = await callers.lowered.stream()
    await fine(callers.owner.put('Work/Plan.md', 'plan two\n'))
    await fine(callers.owner.put('Home.md', 'home two\n'))
    await until(() => again.unnamed().length > 0)
    expect(again.blocks.join()).not.toContain('Work')
    for (const stream of [again, ...Object.values(streams)]) await stream.close()
  })

  it('is gone with the next question, however fast the file is written again', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Zebra/Diary.md': 'quagga\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    const open = { ...rina.entry, access: rules({ '': 'write', Zebra: 'read' }) }
    const server = await vault.open()
    const [caller, helper] = [as(server, rina.token), app(server)]
    for (let turn = 0; turn < 60; turn += 1) {
      const hidden = turn % 2 === 0
      await writeKeys(vault, [hidden ? rina.entry : open, appFor('my-helper', { '': 'write', Zebra: hidden ? 'none' : 'read' })])
      const status = hidden ? 404 : 200
      expect([(await caller.get('Zebra/Diary.md')).status, (await helper.get('Zebra/Diary.md')).status], `turn ${turn}`).toEqual([status, status])
    }
  })

  it('counts for a change that is on its way', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Work/Pay.md': 'pay\n' })
    const gone = keyFor(vault, 'person', 'gone', { '': 'write' })
    const less = keyFor(vault, 'ai', 'less', { '': 'write' })
    const kept = keyFor(vault, 'ai', 'kept', { '': 'write' })
    await writeKeys(vault, [gone.entry, less.entry, kept.entry, appFor('my-helper', { '': 'write' })])
    const server = await vault.open()
    const json = { 'content-type': 'application/json' }
    /** @param {string} token @param {Record<string, string>} [headers] */
    const three = (token, headers = {}) => [
      slowly(server, token, { method: 'PUT', path: '/api/file?path=Work/Plan.md', body: 'by somebody who may not\n', headers }),
      slowly(server, token, { method: 'PUT', path: '/api/file?path=Work/New.md', body: 'by somebody who may not\n', headers }),
      slowly(server, token, { method: 'POST', path: '/api/rename', body: JSON.stringify({ from: 'Work/Pay.md', to: 'Home 2.md' }), headers: { ...json, ...headers } }),
      slowly(server, token, { method: 'POST', path: '/api/rename', body: JSON.stringify({ from: 'Home.md', to: 'Work/Home.md' }), headers: { ...json, ...headers } }),
    ]
    const [byGone, byLess, byApp] = [three(gone.token), three(less.token), three(TOKEN, AI)]
    const forgets = [gone, less].map(({ token }) => slowly(server, token, { method: 'POST', path: '/api/history/forget', body: JSON.stringify({ path: 'Work/Plan.md' }), headers: json }))
    const fineOne = slowly(server, kept.token, { method: 'PUT', path: '/api/file?path=Home.md', body: 'by one who may\n' })
    // Each has reached the server and waits there for the rest.
    await sleep(500)
    await writeKeys(vault, [{ ...less.entry, access: rules({ '': 'write', Work: 'none' }) }, kept.entry, appFor('my-helper', { '': 'write', Work: 'read' })])
    for (const change of [...byGone, ...byLess, ...byApp, ...forgets, fineOne]) change.finish()

    const nobody = await refusal(as(server, newToken()).put('Home.md', 'x'))
    expect(nobody.status).toBe(401)
    expect(await Promise.all([...byGone, forgets[0]].map(({ answer }) => answer))).toEqual([nobody, nobody, nobody, nobody, nobody])
    const refused = ['Work/Plan.md', 'Work/New.md', 'Work/Pay.md', 'Work/Home.md'].map(NOT_ALLOWED)
    expect(await Promise.all(byLess.map(({ answer }) => answer))).toEqual(refused)
    expect(await Promise.all(byApp.map(({ answer }) => answer))).toEqual(refused)
    expect((await fineOne.answer).status).toBe(200)

    expect(await owner(server).paths()).toEqual(['Home.md', 'Work/Pay.md', 'Work/Plan.md'])
    expect((await vault.read('Work/Plan.md')).toString()).toBe('plan\n')
    expect((await owner(server).history()).map(({ path, actor }) => [path, actor.id])).toEqual([['Home.md', 'kept']])
  })

  it('is asked for before the text is sent, so nobody waits to hear no', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Zebra/Diary.md': 'quagga\n' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'read', Zebra: 'none' })
    await writeKeys(vault, [rina.entry])
    const server = await vault.open()
    for (const path of ['Home.md', 'Never.md', 'Zebra/Diary.md', 'Zebra/Never.md']) {
      const change = slowly(server, rina.token, { method: 'PUT', path: `/api/file?path=${path}`, body: 'x'.repeat(1000) })
      expect(await Promise.race([change.answer, sleep(3_000)]), path).toEqual(NOT_ALLOWED(path))
      change.giveUp()
    }
  })

  it('breaks off a vault that is being read', async () => {
    const files = Object.fromEntries(Array.from({ length: 400 }, (_, at) => [`Work/${at}.md`, `${at} ${'x'.repeat(100_000)}\n`]))
    const vault = await newVault(files)
    const rina = keyFor(vault, 'person', 'rina', { '': 'write' })
    await writeKeys(vault, [rina.entry])
    const server = await vault.open()
    const answer = await as(server, rina.token).call('/api/bundle')
    const reader = /** @type {ReadableStream<Uint8Array>} */ (answer.body).getReader()
    const decoder = new TextDecoder()
    let read = decoder.decode((await reader.read()).value, { stream: true })
    await writeKeys(vault, [{ ...rina.entry, access: rules({ '': 'write', Work: 'none' }) }])
    await sleep(6_000)
    let broken = false
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        read += decoder.decode(value, { stream: true })
      }
    } catch {
      broken = true
    }
    expect(broken, 'an end would tell the device that this was all').toBe(true)
    expect(read).not.toContain('"type":"end"')
    expect(read.split('\n').length, 'what was on its way may still arrive, and no more').toBeLessThan(300)
  })
})

describe('a keys file that cannot be read', { timeout: 60_000 }, () => {
  it('stops whoever depends on it, and nobody else', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Zebra/Diary.md': 'quagga\n' })
    const email = 'dewi@example.com'
    await account(vault, email)
    const rina = keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' })
    const claude = keyFor(vault, 'ai', 'claude', { '': 'write', Zebra: 'none' })
    const good = [rina.entry, claude.entry, appFor('my-helper', { '': 'write', Zebra: 'none' })]
    await writeKeys(vault, good)
    const server = await vault.open()
    const dewi = await signIn(server, email)
    const stopped = { rina: as(server, rina.token), claude: as(server, claude.token), app: app(server), 'an old command': app(server, { 'x-spacelink-client': 'assistant' }), 'an app with an account': as(server, dewi, AI) }
    const streams = [await stopped.rina.stream(), await stopped.app.stream()]

    for (const spoiled of ['{ not JSON', '', '[]', '"text"', 'null', '{"version":1}', '{"version":1,"keys":{}}']) {
      await writeKeys(vault, spoiled)
      for (const [name, caller] of Object.entries(stopped)) {
        for (const answer of [await whole(caller.call('/api/vault')), await whole(caller.get('Home.md')), await whole(caller.get('Zebra/Diary.md')), await whole(caller.put('Home.md', 'x')), await whole(caller.call('/api/events'))]) {
          expect(answer.status, `${name}, ${spoiled}`).toBe(500)
          expect(JSON.parse(answer.body).error, spoiled).toMatch(/\.$/)
          expect(answer.body).not.toMatch(TELLTALE)
        }
      }
      expect((await as(server, dewi).call('/api/files')).status, spoiled).toBe(200)
      expect((await owner(server).call('/api/files')).status, spoiled).toBe(200)
      expect((await as(server, 'x'.repeat(43)).call('/api/files')).status, spoiled).toBe(401)
    }
    await sleep(CUT_OFF_MS)
    await fine(owner(server).put('Zebra/Diary.md', 'quagga two\n'))
    await fine(owner(server).put('Home.md', 'home two\n'))
    for (const stream of streams) {
      // Not being able to look is not a no; and what was hidden stays so.
      expect(await until(() => stream.unnamed().some((block) => block.includes('Home.md')))).toBe(true)
      expect(stream.state()).toBe('open')
      expect(stream.blocks.join()).not.toMatch(TELLTALE)
      await stream.close()
    }
    await writeKeys(vault, good)
    expect(await stopped.rina.paths()).toEqual(['Home.md'])
    expect(await stopped.app.paths()).toEqual(['Home.md'])
    // Taken away altogether it is one in which nobody stands.
    await rm(keysFileOf(vault))
    expect((await stopped.rina.call('/api/vault')).status).toBe(401)
    expect((await stopped.app.call('/api/vault')).status).toBe(200)
    await server.stop()

    // A server that starts beside it says so, and works for the owner.
    await writeKeys(vault, '{ not JSON')
    const later = await vault.open()
    expect((await owner(later).call('/api/files')).status).toBe(200)
    expect((await as(later, rina.token).call('/api/files')).status).toBe(500)
    expect(await until(() => later.stderr().includes(keysFileOf(vault)))).toBe(true)
  })

  it('is left as it is by the commands', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    for (const spoiled of ['{ not JSON', '[]', '{"version":1,"keys":{}}']) {
      await writeKeys(vault, spoiled)
      for (const args of [['--add-ai', 'Claude', '--vault', vault.root], ['--set-access', 'Claude', '--access', 'read'], ['--remove-key', 'Claude'], ['--list-keys']]) {
        const { code, err } = await keysCommand(vault, args)
        expect(code, args.join(' ')).toBe(1)
        expect(err, args.join(' ')).toContain(keysFileOf(vault))
      }
      expect(await readFile(keysFileOf(vault), 'utf8')).toBe(spoiled)
    }
  })
})

describe('the commands for keys', { timeout: 120_000 }, () => {
  const LAST = '\n  The key is shown only now. Give it to the AI as its access token.\n\n'

  /** The key in what a command said. @param {string} said */
  const keyIn = (said) => /^ {4}key {4}(\S+)$/m.exec(said)?.[1] ?? ''

  /**
   * Run it, and be sure the other server says the same of a vault just like it.
   * Every line of a story is run in both, so they stand where they would.
   *
   * @param {Record<string, string>} [files]
   */
  async function stage(files = { 'Home.md': 'home\n', 'Private/x.md': 'x\n', 'Memory/Tea.md': 'tea\n' }) {
    const vaults = []
    for (const _program of PROGRAMS) vaults.push(await newVault(files))
    const [vault] = vaults
    /** @param {(string | ((vault: Vault) => string))[]} args */
    const run = async (...args) => {
      const said = []
      for (const [at, program] of PROGRAMS.entries()) {
        const here = vaults[at]
        said.push({ here, ...(await keysCommand(here, args.map((arg) => (typeof arg === 'string' ? arg : arg(here))), program)) })
      }
      const same = said.map(({ here, code, out, err }) => ({
        code,
        // The help begins with how this very program is started.
        out: out.replaceAll(here.home, '<home>').replace(/slk_\S+/g, '<key>').replace(/^ {2}\S.* --vault ~\/Notes \[options\]$/m, '  <program>'),
        // Under a sentence may come help, which names the program.
        err: err.replaceAll(here.home, '<home>').trim().split('\n')[0],
      }))
      for (const one of same) expect(one, args.join(' ')).toEqual(same[0])
      return said[0]
    }
    return { vault, run, root: (/** @type {Vault} */ here) => here.root }
  }

  it('make a key for an AI, that is shown once and kept as a hash', async () => {
    const { vault, run, root } = await stage()
    const { code, out, err } = await run('--add-ai', 'Claude on the server', '--vault', root)
    expect({ code, err }).toEqual({ code: 0, err: '' })
    const token = keyIn(out)
    expect(token).toMatch(/^slk_[A-Za-z0-9_-]{43}$/)
    expect(out).toBe(
      `\n  Made a key for Claude on the server (AI)\n    notes  ${vault.root}\n    may    suggest changes everywhere else\n           change Memory\n    key    ${token}\n${LAST}`,
    )
    const file = await readFile(keysFileOf(vault), 'utf8')
    expect(file).not.toContain(token)
    expect(file).not.toContain(token.slice(4))
    expect(JSON.parse(file)).toEqual({
      version: 1,
      keys: [{
        id: 'claude-on-the-server', kind: 'ai', name: 'Claude on the server', hash: hashOf(token), vault: vault.root,
        access: rules({ '': 'propose', Memory: 'write' }), createdAt: expect.any(Number),
      }],
    })
    if (process.platform !== 'win32') expect((await stat(keysFileOf(vault))).mode & 0o777).toBe(0o600)

    const server = await vault.open()
    const claude = as(server, token)
    expect(await claude.paths()).toEqual(['Home.md', 'Memory/Tea.md', 'Private/x.md'])
    await fine(claude.put('Memory/Tea.md', 'black\n'))
    expect((await claude.put('Home.md', 'x')).status).toBe(423)
    expect((await claude.about()).access).toEqual([{ folder: '', access: 'propose' }, { folder: 'Memory', access: 'write' }])
    expect((await vault.read('Home.md')).toString()).toBe('home\n')
  })

  it('let an AI suggest, and nobody else', async () => {
    const { vault, run, root } = await stage()
    const said = [
      await run('--add-ai', 'Claude', '--vault', root, '--access', 'propose'),
      await run('--add-ai', 'Codex', '--vault', root, '--access', 'read', '--access', 'Work=propose', '--access', 'Private=none'),
      await run('--set-access', 'claude-code', '--access', 'propose', '--access', 'Memory=write'),
      await run('--set-access', '*', '--access', 'Memory=propose', '--access', 'read'),
    ]
    for (const { code, err } of said) expect({ code, err }).toEqual({ code: 0, err: '' })
    const words = said.map(({ out }) => out)
    expect(words[0]).toContain('may    suggest changes everywhere\n')
    expect(words[1]).toContain('read everywhere else\n')
    expect(words[1]).toContain('suggest changes in Work\n')
    expect(words[2]).toContain('suggest changes everywhere else\n')
    expect(words[3]).toContain('suggest changes in Memory\n')
    const list = await run('--list-keys')
    for (const part of ['suggest changes everywhere\n', 'suggest changes in Work\n', 'suggest changes everywhere else\n', 'suggest changes in Memory\n']) expect(list.out).toContain(part)

    // Nothing of what is there changes by itself, neither when it is read nor when it is written again.
    const server = await vault.open()
    expect((await app(server, { 'x-spacelink-actor': 'claude-code' }).put('Home.md', 'x')).status).toBe(423)
    const before = (await readKeys(vault)).keys
    expect((await run('--add-person', 'Rina', '--vault', root)).code).toBe(0)
    expect((await readKeys(vault)).keys.slice(0, before.length)).toEqual(before)
  })

  it('change what a server that is running does, within seconds', async () => {
    const { vault, run, root } = await stage()
    const server = await vault.open()
    const made = await run('--add-person', 'Rina', '--vault', root, '--access', 'Private=none', '--access', 'write')
    expect(made.code, made.err).toBe(0)
    expect(made.out).toContain(`  Made a key for Rina (person)\n    notes  ${vault.root}\n    may    change everywhere else\n           not see Private\n    key    slk_`)
    const rina = as(server, keyIn(made.out))
    expect(await rina.paths()).toEqual(['Home.md', 'Memory/Tea.md'])
    await fine(rina.put('Home.md', 'by rina\n'))
    const stream = await rina.stream()

    const ruled = await run('--set-access', 'Rina', '--access', 'read')
    expect(ruled.code, ruled.err).toBe(0)
    expect(ruled.out).toContain('read everywhere\n')
    expect(await rina.paths()).toEqual(['Home.md', 'Memory/Tea.md', 'Private/x.md'])
    expect(await refusal(rina.put('Home.md', 'x'))).toEqual(NOT_ALLOWED('Home.md'))
    expect(await until(() => stream.state() === 'ended', CUT_OFF_MS)).toBe(true)

    expect((await run('--list-keys')).out).toMatch(/Rina[^]*rina[^]*read everywhere/)
    const removed = await run('--remove-key', 'rina')
    expect(removed.code, removed.err).toBe(0)
    expect((await rina.call('/api/files')).status).toBe(401)
    expect((await run('--list-keys')).out).not.toContain('Rina')
    expect((await run('--remove-key', 'rina')).err).toContain('There is no key, account or app called "rina".')
  })

  it('give every key a name of its own', async () => {
    const { vault, run, root } = await stage()
    for (const name of ['Claude', 'Claude!', '  claude -- ', 'Клод', '鍵', 'Rina & Ana', 'Café']) {
      const { code, err } = await run('--add-ai', name, '--vault', root)
      if (code !== 0) expect(err).toMatch(/already has a key/)
    }
    const { keys } = await readKeys(vault)
    const ids = keys.map((/** @type {any} */ key) => key.id)
    expect(ids.slice(0, 2)).toEqual(['claude', 'claude-2'])
    expect(ids).toEqual(expect.arrayContaining(['key-1', 'key-2', 'rina-ana', 'caf']))
    expect(new Set(ids).size).toBe(ids.length)
    const twice = await run('--add-person', 'Claude', '--vault', root)
    expect({ code: twice.code, err: twice.err.trim(), out: twice.out }).toEqual({
      code: 1, err: '"Claude" already has a key. Remove it first, or choose another name.', out: '',
    })
    expect((await readKeys(vault)).keys).toHaveLength(ids.length)
  })

  it('refuse what they cannot do, in one line, and change nothing', async () => {
    const { vault, run, root } = await stage()
    expect((await run('--add-ai', 'Claude', '--vault', root)).code).toBe(0)
    expect((await run('--add-person', 'Rina', '--vault', root)).code).toBe(0)
    const onlyAis = (/** @type {string} */ name) => `Only an AI can suggest changes. Give ${name} read or write.`
    const before = await readFile(keysFileOf(vault), 'utf8')
    const notARule = (/** @type {string} */ rule) => `"${rule}" is not a rule. Use none, read, propose or write, for example Private=none.`
    /** @type {[(string | ((vault: Vault) => string))[], string | null][]} */
    const refused = [
      [['--add-ai', 'Bob'], '--add-ai needs --vault, so the key has a folder of notes.'],
      [['--add-person', 'Bob'], '--add-person needs --vault, so the key has a folder of notes.'],
      [['--add-ai', 'Claude', '--vault', root], '"Claude" already has a key. Remove it first, or choose another name.'],
      [['--add-ai', 'Bob', '--vault', root, '--access', 'Private=hide'], notARule('Private=hide')],
      [['--add-ai', 'Bob', '--vault', root, '--access', 'Work=suggest'], notARule('Work=suggest')],
      [['--add-ai', 'Bob', '--vault', root, '--access', 'Propose'], notARule('Propose')],
      [['--add-person', 'Bob', '--vault', root, '--access', 'propose'], onlyAis('Bob')],
      [['--add-person', 'Bob', '--vault', root, '--access', 'read', '--access', 'Work=propose'], onlyAis('Bob')],
      [['--set-access', 'Rina', '--access', 'Work=propose'], onlyAis('Rina')],
      [['--set-access', 'rina', '--access', 'propose'], onlyAis('Rina')],
      [['--add-ai', 'Bob', '--vault', root, '--access', 'Private'], notARule('Private')],
      [['--add-ai', 'Bob', '--vault', root, '--access', 'Private=None'], notARule('Private=None')],
      [['--add-ai', 'Bob', '--vault', root, '--access', 'Private='], notARule('Private=')],
      [['--set-access', 'Claude', '--access', 'read', '--access', 'x=y'], notARule('x=y')],
      [['--set-access', 'Bob', '--access', 'read'], 'There is no key, account or app called "Bob".'],
      [['--remove-key', 'Bob'], 'There is no key, account or app called "Bob".'],
      [['--set-access', 'Claude'], '--set-access needs at least one --access.'],
      [['--add-ai', 'Bob', '--vault', root, '--keys', ''], '--keys "" turns keys off, so there is nowhere to keep one.'],
      // Where the specification has no words both servers use the same.
      [['--add-ai', ' ', '--vault', root], null],
      [['--add-ai', '', '--vault', root], null],
      [['--add-ai'], null],
      [['--add-ai', 'Bob', '--vault', root, '--access'], null],
      [['--add-ai', 'Bob', '--vault', root, '--access', ''], null],
      [['--add-ai', 'Bob', '--vault', root, '--access', '../Other=none'], null],
      [['--add-ai', 'Bob', '--vault', root, '--access', 'Work/../..=none'], null],
      [['--add-ai', 'Bob', '--vault', (here) => join(here.root, 'Home.md')], null],
      [['--access', 'read', '--list-keys'], null],
      [['--add-account', 'bob@example.com', '--password', PASSWORD, '--vault', root, '--access', 'Private=none'], null],
      [['--set-access', 'Claude', '--access', 'read', '--keys', ''], null],
      [['--remove-key', 'Claude', '--keys', ''], null],
    ]
    for (const [args, sentence] of refused) {
      const about = args.map(String).join(' ')
      const { code, out, err } = await run(...args)
      expect({ code, out }, about).toEqual({ code: 1, out: '' })
      if (sentence !== null) expect(err.trim(), about).toBe(sentence)
      else expect(err.trim(), about).toMatch(/\S/)
      expect(await readFile(keysFileOf(vault), 'utf8'), about).toBe(before)
    }
    expect(existsSync(join(vault.home, 'pc', 'accounts.json'))).toBe(false)
  })

  it('will not start a server with a rule that would be ignored', async () => {
    const { run, root } = await stage()
    const { code, err } = await run('--vault', root, '--port', '0', '--access', 'Private=none')
    expect(code).toBe(1)
    expect(err.trim().split('\n')[0]).toBe('--access goes with --add-ai, --add-person or --set-access.')
  })

  it('take a folder as it is called, also one with a sign in it', async () => {
    const { vault, run, root } = await stage({ 'a=b/x.md': 'x\n', 'Home.md': 'home\n', 'Old Inc./x.md': 'x\n' })
    const { code, err } = await run('--add-ai', 'Claude', '--vault', root, '--access', 'a=b=none', '--access', 'Old Inc.=none', '--access', '=write', '--access', 'Deep/er/=read')
    expect(code, err).toBe(0)
    const { keys } = await readKeys(vault)
    expect(accessFor(keys[0].access, 'ai', 'a=b/x.md')).toBe('none')
    expect(accessFor(keys[0].access, 'ai', 'Old Inc./x.md')).toBe('none')
    expect(accessFor(keys[0].access, 'ai', 'Deep/er/x.md')).toBe('read')
    expect(accessFor(keys[0].access, 'ai', 'Home.md')).toBe('write')
  })

  it('take the lower of two for one folder, in whichever order they are typed', async () => {
    const { vault, run, root } = await stage()
    /** @type {[string[], string[]][]} */
    const typed = [
      [['none', 'read'], []],
      [['read', 'none'], []],
      [['read', 'Private=none', 'private=write'], ['Home.md', 'Memory/Tea.md']],
      [['read', 'private=write', 'Private=none'], ['Home.md', 'Memory/Tea.md']],
    ]
    const server = await vault.open()
    for (const [at, [levels, paths]] of typed.entries()) {
      const { code, out, err } = await run('--add-ai', `Typed ${at}`, '--vault', root, ...levels.flatMap((level) => ['--access', level]))
      expect(code, err).toBe(0)
      expect(await as(server, keyIn(out)).paths(), levels.join(', ')).toEqual(paths)
    }
  })

  it('always say what counts for everything not named', async () => {
    const { vault, run, root } = await stage()
    expect((await run('--add-ai', 'Claude', '--vault', root, '--access', 'Memory=write')).code).toBe(0)
    expect((await run('--add-person', 'Rina', '--vault', root, '--access', 'Private=none')).code).toBe(0)
    expect((await run('--add-person', 'Ana', '--vault', root)).code).toBe(0)
    const { keys } = await readKeys(vault)
    const everything = keys.map((/** @type {any} */ key) => key.access.find((/** @type {any} */ rule) => rule.folder === '')?.access)
    expect(everything).toEqual(['none', 'write', 'write'])
  })

  it('make rules for the AI apps on this PC', async () => {
    const { vault, run } = await stage()
    for (const [who, level] of [['claude-code', 'Private=none'], ['*', 'none']]) {
      const { code, err } = await run('--set-access', who, '--access', 'read', '--access', level)
      expect(code, err).toBe(0)
    }
    const { keys } = await readKeys(vault)
    expect(keys.map((/** @type {any} */ { id, kind, hash }) => ({ id, kind, hash }))).toEqual([{ id: 'claude-code', kind: 'app', hash: undefined }, { id: '*', kind: 'app', hash: undefined }])
    const server = await vault.open()
    expect(await app(server, { 'x-spacelink-actor': 'claude-code' }).paths()).toEqual(['Home.md', 'Memory/Tea.md'])
    // Two rules for the same folder: the lower one.
    expect(await app(server, { 'x-spacelink-actor': 'codex' }).paths()).toEqual([])
    expect(await owner(server).paths()).toHaveLength(3)
    const list = await run('--list-keys')
    expect(list.out).toMatch(/claude-code[^]*not see Private/)
    expect((await run('--remove-key', 'claude-code')).code).toBe(0)
    expect(await app(server, { 'x-spacelink-actor': 'claude-code' }).paths()).toEqual([])
  })

  it('warn that an older server does not know the rules of an account', async () => {
    const { vault, run, root } = await stage()
    expect((await run('--add-account', 'rina@example.com', '--password', PASSWORD, '--vault', root)).code).toBe(0)
    const { code, out, err } = await run('--set-access', 'Rina@Example.com', '--access', 'read', '--access', 'Private=none')
    expect(code, err).toBe(0)
    expect(out.replace(/\s+/g, ' ')).toContain('An older SpaceLink server does not know these rules. Do not run one on these accounts.')
    expect(out).toContain('read everywhere else\n           not see Private')
    expect(existsSync(keysFileOf(vault)), 'it is no key').toBe(false)
    const refused = await run('--set-access', 'rina@example.com', '--access', 'propose')
    expect({ code: refused.code, out: refused.out, err: refused.err.trim() }).toEqual({ code: 1, out: '', err: 'Only an AI can suggest changes. Give rina@example.com read or write.' })
    expect((await run('--list-accounts')).out).toContain('not see Private')
  })

  it('write down since when a folder is open, for keys, apps and accounts', async () => {
    const cases = JSON.parse(await readFile(new URL('./testing/fixtures/opened-cases.json', import.meta.url), 'utf8'))
    const { vault, run, root } = await stage()
    for (const { about, had, opened, now, since } of cases) {
      const levels = now.flatMap((/** @type {any} */ { folder, access }) => ['--access', folder ? `${folder}=${access}` : access])
      const written = []
      for (const program of PROGRAMS) {
        const more = { ...(had ? { access: had } : {}), ...(opened ? { opened } : {}) }
        const claude = keyFor(vault, 'ai', 'claude', undefined, more)
        const ana = keyFor(vault, 'person', 'ana', undefined, more)
        const other = keyFor(vault, 'ai', 'other', { '': 'none' })
        await writeKeys(vault, [claude.entry, { id: 'codex', kind: 'app', name: 'codex', ...more }, ana.entry, other.entry])
        const began = Date.now()
        for (const who of ['claude', 'codex', 'ana']) {
          const { code, err } = await keysCommand(vault, ['--set-access', who, ...levels], program)
          expect(code, err).toBe(0)
        }
        const { keys } = await readKeys(vault)
        expect(keys[3], 'whoever was not named').toEqual(other.entry)
        for (const key of keys.slice(0, 3)) {
          for (const [path, always] of Object.entries(since)) {
            // Without rules everything is open to a person, and nothing to an AI.
            const time = !had && key.kind !== 'person' ? 'now' : always
            const said = openSince(key.opened, path)
            const what = `${about}: ${path} for ${key.id}, of ${JSON.stringify(key.opened)}`
            if (time !== 'now') expect(said, what).toBe(time)
            else expect(said >= began && said <= Date.now(), what).toBe(true)
          }
        }
        written.push(JSON.stringify(keys.slice(0, 3).map((/** @type {any} */ key) => key.opened)).replace(/\d{13}/g, (time) => (Number(time) >= began ? 'now' : time)))
      }
      expect(written, about).toEqual(written.map(() => written[0]))
    }

    // An app that had no rules of its own was held to those of all the others.
    for (const program of PROGRAMS) {
      await writeKeys(vault, [{ ...appFor('*', { '': 'read', Team: 'none', Old: 'read' }), opened: { Old: 1782200000000 } }])
      const began = Date.now()
      expect((await keysCommand(vault, ['--set-access', 'codex', '--access', 'read'], program)).code).toBe(0)
      const [all, codex] = (await readKeys(vault)).keys
      expect(all.opened).toEqual({ Old: 1782200000000 })
      expect(openSince(codex.opened, 'Team/A.md')).toBeGreaterThanOrEqual(began)
      expect(openSince(codex.opened, 'Old/A.md')).toBe(1782200000000)
      expect(openSince(codex.opened, 'Home.md')).toBe(0)
    }

    // A new one has none: nothing was ever hidden from it.
    expect((await run('--add-ai', 'Fresh', '--vault', root, '--access', 'read', '--access', 'Team=none')).code).toBe(0)
    expect((await readKeys(vault)).keys.at(-1)).not.toHaveProperty('opened')

    expect((await run('--add-account', 'rina@example.com', '--password', PASSWORD, '--vault', root)).code).toBe(0)
    const account = async () => JSON.parse(await readFile(join(vault.home, 'pc', 'accounts.json'), 'utf8')).accounts[0]
    for (const program of PROGRAMS) {
      expect((await keysCommand(vault, ['--set-access', 'rina@example.com', '--access', 'write', '--access', 'Team=none'], program)).code).toBe(0)
      expect(openSince((await account()).opened, 'Team/A.md')).toBe(0)
      const began = Date.now()
      expect((await keysCommand(vault, ['--set-access', 'rina@example.com', '--access', 'write', '--access', 'Team=read'], program)).code).toBe(0)
      expect(openSince((await account()).opened, 'Team/A.md')).toBeGreaterThanOrEqual(began)
      expect(openSince((await account()).opened, 'Home.md')).toBe(0)
    }
  })

  it('leave what they do not know in the file as it was', async () => {
    const { vault, root } = await stage()
    const known = keyFor(vault, 'ai', 'claude', { '': 'read' }, { colour: 'orange', seen: { last: 7 } })
    const robot = { id: 'robot', kind: 'robot', name: 'Robot', battery: 80 }
    const file = { version: 1, motto: 'of a later version', keys: [known.entry, robot, 'not even an entry'] }
    for (const program of PROGRAMS) for (const args of [['--add-ai', 'Another', '--vault', root], ['--set-access', 'claude', '--access', 'write'], ['--remove-key', 'another']]) {
      if (args[0] === '--add-ai') await writeKeys(vault, JSON.stringify(file))
      const { code, err } = await keysCommand(vault, args.map((arg) => (typeof arg === 'string' ? arg : arg(vault))), program)
      expect(code, err).toBe(0)
      const now = await readKeys(vault)
      expect(now.motto).toBe('of a later version')
      expect(now.keys[0]).toEqual({ ...known.entry, access: args[0] === '--add-ai' ? known.entry.access : rules({ '': 'write' }) })
      expect(now.keys).toContainEqual(robot)
    }
    const lists = await Promise.all(PROGRAMS.map((program) => keysCommand(vault, ['--list-keys'], program)))
    for (const { code, out } of lists) {
      expect(code).toBe(0)
      expect(out).toContain('claude')
      expect(out).toBe(lists[0].out)
    }
  })

  it('lose no key when several are run at once, also by both servers', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const names = Array.from({ length: 12 }, (_, at) => `Helper ${at}`)
    const same = Array.from({ length: 4 }, () => 'Only one')
    const said = await Promise.all(
      [...names, ...same].map((name, at) => keysCommand(vault, ['--add-ai', name, '--vault', vault.root], PROGRAMS[at % PROGRAMS.length])),
    )
    expect(said.slice(0, 12).map(({ code, err }) => ({ code, err }))).toEqual(names.map(() => ({ code: 0, err: '' })))
    expect(said.slice(12).filter(({ code }) => code === 0)).toHaveLength(1)
    const { keys } = await readKeys(vault)
    expect(keys.map((/** @type {any} */ key) => key.name).sort()).toEqual([...names, 'Only one'].sort())
    const server = await vault.open()
    for (const { code, out } of said) if (code === 0) expect((await as(server, keyIn(out)).call('/api/files')).status).toBe(200)
  })

  it('stand in the help, under a heading of their own', async () => {
    const { run } = await stage()
    const { code, out } = await run('--help')
    expect(code).toBe(0)
    expect(out).toContain('Keys and rules — let an AI or a person in with only what they need')
    for (const flag of ['--add-ai <name>', '--add-person <name>', '--access <folder>=<what>', '--set-access <who>', '--remove-key <name>', '--list-keys', '--keys <file>']) {
      expect(out, flag).toContain(flag)
    }
    expect(out).toContain('--history-days <n>')
    expect(out.replace(/\s+/g, ' ')).toContain('Without --access it may read everything, change Memory, and suggest changes to the rest.')
    expect(out.replace(/\s+/g, ' ')).toContain('What a key, an account or an app may do in a folder: none, read, propose (AIs only) or write.')
  })
})

describe('the log', () => {
  it('has no token in it when the accounts cannot be read', async () => {
    const vault = await newVault()
    await account(vault, 'rina@example.com')
    const server = await vault.open()
    const token = await signIn(server, 'rina@example.com')
    await writeFile(join(vault.home, 'pc', 'accounts.json'), '{')
    const answer = await fetch(`${server.base}/api/events?token=${token}`)
    expect(await refusal(answer)).toEqual({ status: 500, error: 'Something went wrong.' })
    expect(await until(() => server.stderr().includes('GET /api/events failed'))).toBe(true)
    expect(server.stderr()).not.toContain(token)
  })
})

describe.skipIf(PROGRAMS.length < 2)('two servers with one keys file', { timeout: 120_000 }, () => {
  it('say the same to everybody, word for word', async () => {
    const vault = await newVault({ ...SEEN, ...HIDDEN })
    const known = await strangers(vault)
    // One after the other, on one folder, with one history.
    const first = await vault.open()
    await vault.copied()
    await fine(app(first, { ...AI, 'x-spacelink-actor': 'free-app' }).put('Zebra/Diary.md', 'quagga two\n'))
    await fine(owner(first).rename('Zebra/Diary.md', 'Work/Diary.md'))
    await fine(app(first, { ...AI, 'x-spacelink-actor': 'free-app' }).put('Work/Diary.md', 'three\n'))
    const ids = (await owner(first).history()).map(({ id }) => id)
    expect(ids).toHaveLength(3)
    const asking = app(first, { ...AI, 'x-spacelink-actor': 'asks-too' })
    for (const answer of [asking.put('Zebra/Diary.md', 'quagga asked\n'), asking.rename('Work/Diary.md', 'Zebra/Mine.md'), asking.put('Work/Diary.md', 'asked\n'), app(first, { ...AI, 'x-spacelink-actor': 'asks-first' }).put('Work/Diary.md', 'asked first\n')]) expect((await answer).status).toBe(423)
    const suggested = (await owner(first).suggestions()).proposals.map(({ id }) => id)
    expect(suggested).toHaveLength(4)
    await first.stop()
    const said = []
    for (const command of PROGRAMS) {
      const server = await vault.open({ command })
      const callers = { ...(await known(server)), 'the owner': owner(server) }
      /** @type {Record<string, any>} */
      const answers = {}
      for (const [name, caller] of Object.entries(callers)) {
        const ask = async (/** @type {string} */ what, /** @type {Promise<Response>} */ answer) => {
          const { status, headers, body } = comparable(await whole(answer))
          const { 'content-type': type, etag, 'cache-control': cache } = headers
          answers[`${name}: ${what}`] = { status, type, etag, cache, body }
        }
        for (const question of ['/api/vault', '/api/files', '/api/bundle', '/api/history', '/api/history?limit=1', '/api/history?path=Work/Diary.md', '/api/proposals', '/api/proposals?limit=1', '/api/proposals?state=settled', '/api/proposals?path=Work/Diary.md', '/api/auth/me', '/api/nothing']) await ask(question, caller.call(question))
        for (const id of [...ids, 'nothing']) for (const side of /** @type {const} */ (['before', 'after'])) await ask(`${side} of ${id}`, caller.text(id, side))
        for (const id of [...suggested, 'nothing']) {
          for (const side of /** @type {const} */ (['base', 'after'])) await ask(`${side} of the suggestion ${id}`, caller.suggestion(id, side))
          // Nobody may do this, whoever asks: for a person it is not theirs, for an AI it is not to decide.
          await ask(`accept ${id}`, caller.settle(id, 'accepted'))
          await ask(`settle ${id}`, (await caller.about()).you.kind === 'person' ? caller.settle(id, 'withdrawn') : caller.settle(id, 'rejected'))
        }
        for (const path of SPELLINGS) {
          await ask(`GET ${path}`, caller.get(path))
          if (name === 'the owner' || ANOTHER.includes(path)) continue
          await ask(`PUT ${path}`, caller.put(path, 'x'))
          await ask(`DELETE ${path}`, caller.remove(path))
          await ask(`rename ${path}`, caller.rename(path, path))
          await ask(`forget ${path}`, caller.forget(path))
        }
        if (name !== 'the owner') {
          for (const mark of ['x-spacelink-undo', 'x-spacelink-restore', 'x-spacelink-proposal']) await ask(`${mark} where it is not allowed`, caller.put('Zebra/x.md', 'x', { [mark]: 'no id' }))
        }
      }
      said.push(answers)
      await server.stop()
    }
    expect(said[0]).toEqual(said[1])
  })
})
