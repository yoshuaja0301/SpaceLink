// @vitest-environment node
/**
 * Approval, seen from outside: an AI that has to ask first, and the person who
 * decides.
 *
 * Written from the specification and from neither server, and run against the
 * one `SPACELINK_SERVER_CMD` names (`npm run test:server-black-box`) or this
 * repository's Node server, always as a program. A suggestion outlives the
 * server that took it and may be settled by another, so much of this looks at
 * the folder too, and opens it anew.
 *
 * Two things are never to be so, whatever goes wrong: a change made that nobody
 * agreed to, and a suggestion that is gone without anybody having decided.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, readdir, readFile, rename, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

import {
  NOT_ALLOWED, NOT_THERE, PROGRAMS, app, appFor, as, keyFor, keysCommand, owner, refusal, rules, slowly, whole, writeKeys,
} from './testing/accessUnderTest.mjs'
import { AI, AS_A_USER, HELPER, OWNER, PERSON, TOKEN, because, canBeRefused, hashOf, idAt, sleep, until, vaultWith } from './testing/historyUnderTest.mjs'

/** @typedef {import('./testing/historyUnderTest.mjs').Vault} Vault */
/** @typedef {import('./testing/historyUnderTest.mjs').Opened} Opened */
/** @typedef {import('./testing/accessUnderTest.mjs').Caller} Caller */

const MIB = 1024 * 1024
const DAY = 86_400_000
const ID = /^[0-9a-z]{9}-[0-9a-f]{8}$/
const NEVER = '0mk3x9r00-11ffab09'
const NO_SUGGESTION = { status: 404, error: 'There is no such suggestion.' }
const ANOTHER_NOTE = { status: 400, error: 'That suggestion is about another note.' }
const WAITS = (/** @type {string} */ path) => `"${path}" was not changed. The change is waiting for the user's approval.`
const ALREADY = (/** @type {string} */ result) => ({ status: 409, error: `That suggestion was already ${result}.` })
/** What an app may do that is asked to ask first. */
const ASK_FIRST = { '': 'propose', Memory: 'write' }
/** Another AI app, held to the same. */
const OTHER = { ...AI, 'x-spacelink-actor': 'other-app', 'x-spacelink-actor-name': 'Other' }
/** One that need not ask. */
const FREE = { ...AI, 'x-spacelink-actor': 'free', 'x-spacelink-actor-name': 'Free' }

/** @type {Vault[]} */
const made = []
afterEach(async () => {
  for (const vault of made.splice(0)) await vault.close()
})

/** @param {Record<string, string | Buffer>} [files] */
async function newVault(files = {}) {
  const vault = await vaultWith(files)
  made.push(vault)
  return vault
}

/** Whoever is not named in the keys file has to ask first. */
const usualKeys = () => [appFor('free', { '': 'write' }), appFor('*', ASK_FIRST)]

/**
 * A vault in which AIs have to ask first, and who comes to it.
 *
 * @param {Record<string, string | Buffer>} [files]
 * @param {{ keys?: unknown[], open?: Parameters<Vault['open']>[0] }} [options]
 */
async function stage(files = { 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n' }, { keys = [], open } = {}) {
  const vault = await newVault(files)
  await writeKeys(vault, [...keys, ...usualKeys()])
  const server = await vault.open(open)
  await vault.copied()
  return { vault, server, ...who(server) }
}

/** @param {Opened} server */
const who = (server) => ({ me: owner(server), ai: app(server), other: app(server, OTHER), free: app(server, FREE) })

/** Be sure that it was done. @param {Promise<Response>} answer */
async function fine(answer) {
  const response = await answer
  if (response.status !== 200) throw new Error(`answered ${response.status}: ${await response.text()}`)
  return response
}

/** Be sure that it waits, and get the suggestion it became. @param {Promise<Response>} answer @returns {Promise<{ id: string, action: string, path: string, from?: string }>} */
async function waits(answer) {
  const response = await answer
  const text = await response.text()
  if (response.status !== 423) throw new Error(`answered ${response.status} instead of 423: ${text}`)
  const { proposal } = JSON.parse(text)
  if (!proposal) throw new Error(`nothing was kept: ${text}`)
  return proposal
}

/** The header that says which suggestion a person agrees to. @param {string} id */
const agreed = (id) => ({ 'x-spacelink-proposal': id })
const ifMatch = (/** @type {string | null} */ text) => ({ 'if-match': text === null ? '""' : `"${hashOf(text)}"` })

/** Where the suggestions of a vault are. @param {Vault} vault */
const folderOf = (vault) => join(vault.root, '.spacelink', 'proposals')
/** The suggestions there, without what became of them. @param {Vault} vault */
const kept = async (vault) =>
  (await readdir(folderOf(vault)).catch(() => /** @type {string[]} */ ([]))).filter((name) => ID.test(name.replace(/\.json$/, ''))).sort()

/** Everything in the notes that is not SpaceLink's own, with when it was last touched. @param {Vault} vault */
async function notesOf(vault) {
  /** @type {Record<string, string | number>} */
  const found = {}
  for (const name of (await readdir(vault.root, { recursive: true })).sort()) {
    if (/^\.spacelink([\\/]|$)/.test(name)) continue
    const info = await stat(join(vault.root, name))
    found[name] = info.isDirectory() ? 'folder' : `${hashOf(await vault.read(name))} ${info.mtimeMs}`
  }
  return found
}

/** @param {Caller} caller @param {string} id */
async function oneOf(caller, id) {
  const { proposals } = await caller.suggestions()
  return proposals.find((one) => one.id === id)
}

/** @param {Caller} caller @param {string} id @param {'base' | 'after'} side */
async function textOf(caller, id, side) {
  return Buffer.from(await (await fine(caller.suggestion(id, side))).arrayBuffer()).toString('utf8')
}

/**
 * Write a suggestion as another PC would have, with the texts it names.
 *
 * @param {Vault} vault
 * @param {any} proposal
 * @param {{ settled?: any, texts?: (string | Buffer)[] }} [more]
 */
async function fromAnotherPc(vault, proposal, { settled, texts = [] } = {}) {
  await mkdir(folderOf(vault), { recursive: true })
  await keepText(vault, texts)
  await writeFile(join(folderOf(vault), `${proposal.id}.json`), JSON.stringify(proposal))
  if (settled !== undefined) await writeFile(join(folderOf(vault), `${proposal.id}.settled.json`), typeof settled === 'string' ? settled : JSON.stringify(settled))
}

/** @param {Vault} vault @param {(string | Buffer)[]} texts @param {number} [age] ms */
async function keepText(vault, texts, age = 0) {
  for (const text of texts) {
    const hash = hashOf(text)
    const file = join(vault.history, 'texts', hash.slice(0, 2), `${hash}.gz`)
    await mkdir(join(vault.history, 'texts', hash.slice(0, 2)), { recursive: true })
    await writeFile(file, gzipSync(text))
    if (age) await utimes(file, (Date.now() - age) / 1000, (Date.now() - age) / 1000)
  }
}

/** A suggestion as it is on disk. @param {number} time @param {string} random @param {Record<string, unknown>} [more] */
const suggestionAt = (time, random, more = {}) => ({
  id: idAt(time, random), time, action: 'edit', path: 'Home.md', base: hashOf('home\n'), after: hashOf(`home by ${random}\n`), actor: HELPER, session: 'talk-0', ...more,
})

describe('a change by an AI that has to ask first', { timeout: 60_000 }, () => {
  it('is kept and not made, and the AI is told so', async () => {
    const { vault, me, ai } = await stage({ 'Home.md': 'home\r\n', 'Work/Plan.md': 'plan\n', 'Work/Old.md': 'old\n', 'photo.png': Buffer.from([1, 2, 3]) })
    const [mine, theirs] = [await me.stream(), await ai.stream()]
    const before = await notesOf(vault)
    /** @type {[any, Response][]} */
    const said = [
      [{ action: 'edit', path: 'Home.md' }, await ai.put('Home.md', 'home, better\r\n')],
      [{ action: 'create', path: 'Fresh/Deep/New.md' }, await ai.put('Fresh/Deep/New.md', '\ufeffnew')],
      [{ action: 'remove', path: 'Work/Old.md' }, await ai.remove('Work/Old.md')],
      [{ action: 'rename', path: 'Else/Plan 2.md', from: 'Work/Plan.md' }, await ai.rename('Work/Plan.md', 'Else/Plan 2.md')],
      [{ action: 'edit', path: 'photo.png' }, await ai.put('photo.png', 'no picture', { 'if-match': `"${hashOf(Buffer.from([1, 2, 3]))}"` })],
    ]
    /** @type {any[]} */
    const proposals = []
    for (const [expected, answer] of said) {
      expect(answer.status).toBe(423)
      expect(answer.headers.get('content-type')).toMatch(/^application\/json/)
      const body = await answer.json()
      expect(body).toEqual({ error: WAITS(expected.from ?? expected.path), proposal: { id: expect.stringMatching(ID), ...expected } })
      proposals.push(body.proposal)
    }
    expect(await notesOf(vault), 'nothing is made, not even a folder').toEqual(before)
    expect(await me.history()).toEqual([])
    expect(await me.paths()).toEqual(['Home.md', 'Work/Old.md', 'Work/Plan.md', 'photo.png'])

    const [edit, create, remove, move, picture] = proposals
    const page = await me.suggestions()
    expect(page).toMatchObject({ next: null, waiting: 5 })
    expect(page.proposals.map(({ id }) => id)).toEqual([picture, move, remove, create, edit].map(({ id }) => id))
    const common = { time: expect.any(Number), actor: HELPER, session: 'talk-1', state: 'waiting' }
    const byId = Object.fromEntries(page.proposals.map((one) => [one.id, one]))
    expect(byId[edit.id]).toEqual({ ...common, ...edit, base: hashOf('home\r\n'), after: hashOf('home, better\r\n') })
    expect(byId[create.id]).toEqual({ ...common, ...create, after: hashOf('\ufeffnew') })
    expect(byId[remove.id]).toEqual({ ...common, ...remove, base: hashOf('old\n') })
    expect(byId[move.id], 'what it moves is named, whatever it says later').toEqual({ ...common, ...move, base: hashOf('plan\n') })
    for (const { id, time } of page.proposals) {
      expect(parseInt(id.slice(0, 9), 36)).toBe(time)
      expect(Math.abs(Date.now() - time)).toBeLessThan(60_000)
    }
    expect(await textOf(me, edit.id, 'base')).toBe('home\r\n')
    expect(await textOf(ai, edit.id, 'after')).toBe('home, better\r\n')
    expect(await textOf(me, create.id, 'after')).toBe('\ufeffnew')
    expect(await textOf(me, remove.id, 'base')).toBe('old\n')

    await until(() => mine.proposals().length >= 5 && theirs.proposals().length >= 5)
    const told = proposals.map(({ id, path }) => ({ id, path, state: 'waiting' }))
    for (const stream of [mine, theirs]) {
      expect(stream.proposals()).toEqual(told)
      expect(stream.unnamed(), 'an old app is told of nothing').toEqual([])
      expect(stream.history()).toEqual([])
      await stream.close()
    }
  })

  it('is made at once where it may write, and refused where it may only read', async () => {
    const { vault, server, me } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n' }, {
      keys: [appFor('my-helper', { '': 'read', Work: 'propose', 'Work/Open': 'write', Memory: 'write', Zebra: 'none' })],
    })
    const ai = app(server)
    await fine(ai.put('Memory/Tea.md', 'green\n'))
    await fine(ai.put('Work/Open/x.md', 'open\n'))
    for (const path of ['Home.md', 'Zebra/x.md']) {
      expect(await refusal(ai.put(path, 'x'))).toEqual(NOT_ALLOWED(path))
      expect(await refusal(ai.remove(path))).toEqual(NOT_ALLOWED(path))
    }
    // A rename needs both: one that may only be read refuses it, one that may be suggested has it wait.
    expect(await refusal(ai.rename('Work/Plan.md', 'Plan.md'))).toEqual(NOT_ALLOWED('Plan.md'))
    expect(await refusal(ai.rename('Home.md', 'Work/Home.md'))).toEqual(NOT_ALLOWED('Home.md'))
    expect(await refusal(ai.rename('Work/Plan.md', 'Zebra/Plan.md'))).toEqual(NOT_ALLOWED('Zebra/Plan.md'))
    expect(await (await ai.rename('Memory/Tea.md', 'Work/Tea.md')).json()).toEqual({
      error: WAITS('Work/Tea.md'), proposal: { id: expect.stringMatching(ID), action: 'rename', path: 'Work/Tea.md', from: 'Memory/Tea.md' },
    })
    expect(await (await ai.rename('Work/Plan.md', 'Memory/Plan.md')).json()).toEqual({
      error: WAITS('Work/Plan.md'), proposal: { id: expect.stringMatching(ID), action: 'rename', path: 'Memory/Plan.md', from: 'Work/Plan.md' },
    })
    expect(await (await ai.rename('Work/Plan.md', 'Work/Plan 2.md')).json()).toMatchObject({ error: WAITS('Work/Plan.md') })
    expect((await me.suggestions()).waiting).toBe(3)
    expect((await vault.read('Work/Plan.md')).toString()).toBe('plan\n')
    expect((await ai.about()).writable).toBe(true)
  })

  it('is refused as the same change of anybody when it could not be made anyway', async () => {
    const { vault, me, ai, free } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'photo.png': Buffer.from([1]) })
    /** @type {[string, (caller: Caller) => Promise<Response>, number][]} */
    const changes = [
      ['what is there already', (caller) => caller.put('Home.md', 'home\n'), 200],
      ['what is there already, on an old version', (caller) => caller.put('Home.md', 'home\n', ifMatch('older\n')), 200],
      ['an old version', (caller) => caller.put('Home.md', 'x', ifMatch('older\n')), 409],
      ['a note that is thought to be new', (caller) => caller.put('Home.md', 'x', ifMatch(null)), 409],
      ['a note that is thought to be there', (caller) => caller.put('Never.md', 'x', ifMatch('home\n')), 409],
      ['a deletion of nothing', (caller) => caller.remove('Never.md'), 404],
      ['a deletion of an old version', (caller) => caller.remove('Home.md', ifMatch('older\n')), 409],
      ['a rename of nothing', (caller) => caller.rename('Never.md', 'New.md'), 404],
      ['a rename to a name that is taken', (caller) => caller.rename('Home.md', 'Work/Plan.md'), 409],
      ['a way out', (caller) => caller.put('../x.md', 'x'), 400],
      ['a place of the server', (caller) => caller.put('.spacelink/proposals/x.json', 'x'), 400],
      ['no path', (caller) => caller.put('', 'x'), 400],
      ['a rename to a way out', (caller) => caller.rename('Home.md', '../x.md'), 400],
      ['a note under a note', (caller) => caller.put('Home.md/x.md', 'x'), 400],
      ['a rename under a note', (caller) => caller.rename('Work/Plan.md', 'Home.md/x.md'), 400],
      ['a folder', (caller) => caller.put('Work', 'x'), 400],
      ['a deletion of a folder', (caller) => caller.remove('Work'), 400],
      ['a condition nobody can meet', (caller) => caller.put('Home.md', 'x', { 'if-match': 'nonsense' }), 409],
    ]
    for (const [about, change] of changes) {
      const [asking, not] = [await whole(change(ai)), await whole(change(free))]
      expect({ status: asking.status, body: asking.body }, about).toEqual({ status: not.status, body: not.body })
      expect(asking.status, about).toBeLessThan(410)
      expect(asking.status >= 400 || JSON.parse(asking.body).changed === false, about).toBe(true)
    }
    const stale = await (await ai.put('Home.md', 'x', ifMatch('older\n'))).json()
    expect(stale.currentHash).toBe(hashOf('home\n'))
    expect(await me.suggestions()).toEqual({ proposals: [], next: null, waiting: 0 })
    expect(await kept(vault)).toEqual([])
    // With no condition, or with the right one, it is against the text that is there.
    const { id } = await waits(ai.put('Home.md', 'x'))
    expect(await waits(ai.put('Home.md', 'x', ifMatch('home\n')))).toMatchObject({ id })
    expect((await oneOf(me, id)).base).toBe(hashOf('home\n'))
  })

  // A link in the folder is refused or followed, and for a suggestion no other way than for the change.
  it.skipIf(process.platform === 'win32')('is kept wherever the change itself could be made', async () => {
    const { vault, me, ai, free } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n' })
    await mkdir(join(vault.root, 'Empty'))
    await symlink('Work', join(vault.root, 'Linked'))
    await symlink('Nowhere', join(vault.root, 'Loose'))
    await symlink('Home.md', join(vault.root, 'Home too.md'))
    for (const path of ['Empty/New.md', 'Linked/New.md', 'Linked/Plan.md', 'Loose/New.md', 'Home too.md', 'Home too.md/New.md', '.hidden/New.md', 'Work/.New.md']) {
      const asking = await refusal(ai.put(path, 'x\n'))
      const made = await refusal(free.put(path, 'x\n'))
      if (made.status === 200) expect(asking, path).toEqual({ status: 423, error: WAITS(path) })
      // Through a link that leads nowhere the change itself ends in a 500, for which there is no need to ask.
      else if (made.status === 500) expect(asking.status, path).toBe(400)
      else expect(asking, path).toEqual(made)
    }
    expect((await me.suggestions()).waiting).toBeGreaterThan(0)
  })

  it('is one suggestion however often it is sent', async () => {
    const { vault, me, ai, other } = await stage()
    const stream = await me.stream()
    const first = await waits(ai.put('Home.md', 'better\n'))
    const again = await Promise.all(Array.from({ length: 10 }, () => waits(ai.put('Home.md', 'better\n'))))
    expect(new Set(again.map(({ id }) => id))).toEqual(new Set([first.id]))
    // Also when none of them is the first.
    const atOnce = await Promise.all(Array.from({ length: 10 }, () => waits(ai.put('Work/Plan.md', 'better\n'))))
    expect(new Set(atOnce.map(({ id }) => id)).size).toBe(1)
    const moved = await Promise.all([1, 2, 3].map(() => waits(ai.rename('Home.md', 'House.md'))))
    const gone = await Promise.all([1, 2, 3].map(() => waits(ai.remove('Home.md'))))
    expect(new Set([...moved, ...gone].map(({ id }) => id)).size).toBe(2)
    // Another session of the same AI is still the same AI.
    expect(await waits(ai.put('Home.md', 'better\n', { 'x-spacelink-session': 'talk-2' }))).toEqual(first)
    expect((await me.suggestions()).waiting).toBe(4)
    expect(await kept(vault)).toHaveLength(4)

    const others = [
      await waits(ai.put('Home.md', 'better still\n')),
      await waits(ai.put('Home 2.md', 'better\n')),
      await waits(other.put('Home.md', 'better\n')),
      await waits(ai.rename('Home.md', 'House 2.md')),
    ]
    // Against another text it is another change.
    await fine(me.put('Home.md', 'home two\n'))
    others.push(await waits(ai.put('Home.md', 'better\n')))
    // What was decided is not asked for again by what waits.
    await fine(me.settle(others[4].id, 'rejected'))
    others.push(await waits(ai.put('Home.md', 'better\n')))
    expect(new Set([first, ...others].map(({ id }) => id)).size).toBe(7)
    await until(() => stream.proposals().filter(({ state }) => state === 'waiting').length >= 10)
    await sleep(300)
    const told = stream.proposals().filter(({ state }) => state === 'waiting').map(({ id }) => id)
    expect(told, 'and it is told of once').toEqual([...new Set(told)])
    expect(told).toHaveLength(10)
    await stream.close()
  })

  it('takes no word of its own for an approval', async () => {
    const { vault, me, ai, other, free } = await stage()
    const { id } = await waits(ai.put('Home.md', 'better\n'))
    const before = await notesOf(vault)
    for (const caller of [ai, other]) {
      for (const value of [id, NEVER, 'nonsense', '']) {
        expect(await waits(caller.put('Home.md', 'better\n', agreed(value)))).toMatchObject({ action: 'edit' })
        await waits(caller.remove('Home.md', agreed(value)))
        await waits(caller.rename('Home.md', 'House.md', agreed(value)))
      }
      expect(await refusal(caller.settle(id, 'accepted'))).toMatchObject({ status: 400 })
    }
    // Neither does one that need not ask decide for the other.
    await fine(free.put('Home.md', 'better\n', agreed(id)))
    const [entry] = await me.history()
    expect(entry.actor).toMatchObject({ kind: 'ai', id: 'free' })
    expect(entry).not.toHaveProperty('proposal')
    expect(entry).not.toHaveProperty('approvedBy')
    expect((await oneOf(me, id)).state).toBe('waiting')
    expect(Object.keys(await notesOf(vault))).toEqual(Object.keys(before))
  })

  it('waits for whoever comes as an AI, in whatever way', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const claude = keyFor(vault, 'ai', 'claude', ASK_FIRST)
    const rina = keyFor(vault, 'person', 'rina', { '': 'write' })
    const wish = keyFor(vault, 'person', 'wish', { '': 'propose', Memory: 'write' })
    await writeKeys(vault, [claude.entry, rina.entry, wish.entry, ...usualKeys()])
    const server = await vault.open()
    const me = owner(server)
    /** @type {[Caller, any][]} */
    const asking = [
      [as(server, claude.token), { kind: 'ai', id: 'claude', name: 'Claude', via: 'key' }],
      // With the key of a person who may write.
      [as(server, rina.token, AI), HELPER],
      // A memory command from before there were rules, and a name that is none.
      [app(server, { 'x-spacelink-client': 'assistant' }), { kind: 'ai', id: 'ai-app', name: 'An AI app', via: 'app' }],
      [app(server, { 'x-spacelink-actor': 'NOT A NAME' }), { kind: 'ai', id: 'ai-app', name: 'An AI app', via: 'app' }],
      // A key is not to be talked out of being an AI, nor into another one.
      [as(server, claude.token, { ...PERSON, 'x-spacelink-actor': 'free' }), { kind: 'ai', id: 'claude', name: 'Claude', via: 'key' }],
    ]
    for (const [at, [caller, actor]] of asking.entries()) {
      const { id } = await waits(caller.put('Home.md', `by number ${at}\n`))
      expect((await oneOf(me, id)).actor).toEqual(actor)
      expect((await oneOf(caller, id)).actor).toEqual(actor)
    }
    // A person does not suggest, and neither does an app that comes as one who may only read.
    for (const says of [PERSON, FREE]) {
      const caller = as(server, wish.token, says)
      expect(await refusal(caller.put('Home.md', 'x'))).toEqual(NOT_ALLOWED('Home.md'))
      expect(await (await fine(caller.get('Home.md'))).text()).toBe('home\n')
      await fine(caller.put('Memory/x.md', `${JSON.stringify(says)}\n`))
    }
    expect((await vault.read('Home.md')).toString()).toBe('home\n')
  })

  it('has a limit in size, so that both sides can always be shown', async () => {
    const { vault, me, ai } = await stage({ 'film.mp4': Buffer.alloc(9 * MIB, 1), 'clip.mp4': Buffer.alloc(8 * MIB, 2) })
    const tooBig = (/** @type {string} */ path) => ({ status: 413, error: `"${path}" is too big to keep a copy of, so an AI cannot change it.` })
    expect(await refusal(ai.put('film.mp4', 'x'))).toEqual(tooBig('film.mp4'))
    expect(await refusal(ai.put('New.md', 'x'.repeat(8 * MIB + 1)))).toEqual(tooBig('New.md'))
    expect((await refusal(ai.remove('film.mp4'))).status).toBe(413)
    expect(await kept(vault)).toEqual([])
    const big = await waits(ai.put('New.md', 'x'.repeat(8 * MIB)))
    expect((await textOf(me, big.id, 'after')).length).toBe(8 * MIB)
    await waits(ai.remove('clip.mp4'))
    await waits(ai.rename('film.mp4', 'Films/film.mp4'))
    expect((await me.suggestions()).waiting).toBe(3)
  })

  it('has to wait its turn once two hundred others do', { timeout: 120_000 }, async () => {
    const { vault, me, ai, other } = await stage()
    /** @type {Response[]} */
    const answers = []
    // Thirty at a time, so that the last that may wait is one of many sent at once.
    for (let from = 0; from < 240; from += 30) {
      answers.push(...(await Promise.all(Array.from({ length: 30 }, (_, at) => ai.put(`Many/${from + at}.md`, `${from + at}\n`)))))
    }
    const said = await Promise.all(answers.map((answer) => answer.json()))
    expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([423]))
    expect(said.filter(({ proposal }) => proposal)).toHaveLength(200)
    const full = { error: 'My Helper has 200 changes waiting for approval already. Nothing was kept. Ask the user to look at them first.' }
    const over = said.flatMap((one, at) => (one.proposal ? [] : [at]))
    for (const at of over) expect(said[at]).toEqual(full)
    expect((await me.suggestions({ state: 'waiting' })).waiting).toBe(200)
    expect(await kept(vault)).toHaveLength(200)
    expect(await (await ai.remove('Home.md')).json()).toEqual(full)
    expect(await (await ai.rename('Home.md', 'House.md')).json()).toEqual(full)

    // One of them, sent again, is not one more. Nor does another AI pay for it.
    const { proposal: known } = said.find(({ proposal }) => proposal)
    const number = known.path.slice('Many/'.length, -'.md'.length)
    expect(await waits(ai.put(known.path, `${number}\n`))).toEqual(known)
    await waits(other.put('Home.md', 'by another\n'))
    await fine(ai.put('Memory/Tea.md', 'where it need not ask\n'))
    // There is room for one more once one of them is decided.
    await fine(me.settle(known.id, 'rejected'))
    await waits(ai.put(`Many/${over[0]}.md`, `${over[0]}\n`))
    expect(await (await ai.put(`Many/${over[1]}.md`, 'x\n')).json()).toEqual(full)
  })
})

describe('the suggestions somebody may see', { timeout: 60_000 }, () => {
  it('are for an AI its own, and for a person those in what they may read', async () => {
    const files = { 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Zebra/Diary.md': 'quagga\n' }
    const vault = await newVault(files)
    const [rina, reader] = [keyFor(vault, 'person', 'rina', { '': 'write', Zebra: 'none' }), keyFor(vault, 'person', 'reader', { '': 'read' })]
    // One that calls itself by the id of a key is not that key.
    const twin = keyFor(vault, 'ai', 'my-helper', ASK_FIRST)
    await writeKeys(vault, [rina.entry, reader.entry, twin.entry, ...usualKeys()])
    const server = await vault.open()
    await vault.copied()
    const { me, ai, other } = who(server)
    const [byKey, ana, eve] = [as(server, twin.token), as(server, rina.token), as(server, reader.token)]
    const callers = { me, ana, eve, ai, other, byKey }
    /** @type {Record<string, Awaited<ReturnType<Caller['stream']>>>} */
    const streams = {}
    for (const [name, caller] of Object.entries(callers)) streams[name] = await caller.stream()

    const ids = {
      home: (await waits(ai.put('Home.md', 'by the app\n'))).id,
      key: (await waits(byKey.put('Home.md', 'by the key\n'))).id,
      zebra: (await waits(ai.put('Zebra/Diary.md', 'quagga two\n'))).id,
      out: (await waits(ai.rename('Zebra/Diary.md', 'Work/Diary.md'))).id,
      into: (await waits(other.rename('Work/Plan.md', 'Zebra/Plan.md'))).id,
      plan: (await waits(other.remove('Work/Plan.md'))).id,
    }
    const seen = { me: ['plan', 'into', 'out', 'zebra', 'key', 'home'], eve: ['plan', 'into', 'out', 'zebra', 'key', 'home'], ana: ['plan', 'key', 'home'], ai: ['out', 'zebra', 'home'], other: ['plan', 'into'], byKey: ['key'] }
    const inOrder = (/** @type {string[]} */ names) => names.map((name) => /** @type {any} */ (ids)[name])
    const nothing = await whole(me.suggestion(NEVER, 'base'))
    expect(JSON.parse(nothing.body)).toEqual({ error: NO_SUGGESTION.error })
    for (const [name, caller] of Object.entries(callers)) {
      const mine = inOrder(/** @type {any} */ (seen)[name])
      const page = await caller.suggestions()
      expect(page.proposals.map(({ id }) => id), name).toEqual(mine)
      expect(page, name).toMatchObject({ waiting: mine.length, next: null })
      for (const id of Object.values(ids)) {
        for (const side of /** @type {const} */ (['base', 'after'])) {
          const answer = await whole(caller.suggestion(id, side))
          if (mine.includes(id)) expect([200, 410], `${name} ${id}`).toContain(answer.status)
          else expect(answer, `${name} ${id}`).toEqual(nothing)
        }
      }
    }
    await until(() => streams.me.proposals().length >= 6 && streams.eve.proposals().length >= 6)
    await sleep(200)
    for (const [name, stream] of Object.entries(streams)) {
      expect(stream.proposals().map(({ id }) => id).reverse(), name).toEqual(inOrder(/** @type {any} */ (seen)[name]))
    }

    // And nobody decides on what is not theirs to see, or to change.
    for (const id of inOrder(['zebra', 'out', 'into'])) {
      expect(await refusal(ana.settle(id, 'rejected', 'No.'))).toEqual(NO_SUGGESTION)
      expect(await refusal(ana.put('Home.md', 'x', agreed(id)))).toEqual(NO_SUGGESTION)
    }
    expect(await refusal(ana.settle(NEVER, 'rejected'))).toEqual(NO_SUGGESTION)
    expect(await refusal(eve.settle(ids.home, 'rejected'))).toEqual(NOT_ALLOWED('Home.md'))
    expect(await refusal(eve.put('Home.md', 'by the app\n', agreed(ids.home)))).toEqual(NOT_ALLOWED('Home.md'))
    for (const [caller, id] of /** @type {[Caller, string][]} */ ([[other, ids.home], [ai, ids.key], [byKey, ids.home], [ai, NEVER]])) {
      expect(await refusal(caller.settle(id, 'withdrawn'))).toEqual(NO_SUGGESTION)
    }
    expect((await me.suggestions({ state: 'waiting' })).waiting).toBe(6)
    // What becomes of one is heard by the same.
    await fine(me.settle(ids.zebra, 'rejected'))
    await fine(me.settle(ids.plan, 'rejected'))
    const settled = (/** @type {string} */ name) => streams[name].proposals().filter(({ state }) => state === 'settled').map(({ id }) => id)
    await until(() => settled('me').length === 2 && settled('eve').length === 2 && settled('other').length === 1)
    await sleep(200)
    expect(Object.fromEntries(Object.keys(streams).map((name) => [name, settled(name)]))).toEqual({
      me: [ids.zebra, ids.plan], eve: [ids.zebra, ids.plan], ana: [ids.plan], ai: [ids.zebra], other: [ids.plan], byKey: [],
    })
    for (const stream of Object.values(streams)) await stream.close()
  })

  it('come in pages, and are counted whatever is asked for', async () => {
    const { me, ai, other } = await stage({ 'Home.md': 'home\n', 'A.md': 'a\n' })
    /** @type {string[]} */
    const ids = []
    for (let at = 0; at < 7; at += 1) ids.unshift((await waits((at % 3 === 0 ? other : ai).put(at % 2 ? 'Home.md' : 'A.md', `${at}\n`))).id)
    const move = await waits(ai.rename('A.md', 'B.md'))
    ids.unshift(move.id)
    await fine(me.settle(ids[1], 'rejected'))
    await fine(ai.settle(ids[2], 'withdrawn'))

    for (const [caller, all] of /** @type {[Caller, string[]][]} */ ([[me, ids], [ai, ids.filter((_, at) => at === 0 || (7 - at) % 3 !== 0)]])) {
      const everything = await caller.suggestions()
      expect(everything.proposals.map(({ id }) => id)).toEqual(all)
      const waiting = all.filter((id) => id !== ids[1] && id !== ids[2])
      for (const limit of [1, 2, 3, 100]) {
        /** @type {string[]} */
        const read = []
        let page = await caller.suggestions({ limit })
        for (let pages = 0; pages < 20; pages += 1) {
          expect(page.waiting).toBe(waiting.length)
          read.push(...page.proposals.map(({ id }) => id))
          expect(page.next).toBe(read.length < all.length ? read[read.length - 1] : null)
          if (page.next === null) break
          page = await caller.suggestions({ limit, before: page.next })
        }
        expect(read).toEqual(all)
      }
      const some = await caller.suggestions({ state: 'waiting' })
      expect(some.proposals.map(({ id }) => id)).toEqual(waiting)
      const done = await caller.suggestions({ state: 'settled' })
      expect(done.proposals.map(({ id }) => id)).toEqual(all.filter((id) => !waiting.includes(id)))
      expect(done.waiting).toBe(waiting.length)
      // By either name of a rename.
      const about = await caller.suggestions({ path: 'B.md' })
      expect(about.proposals.map(({ id }) => id)).toEqual([move.id])
      expect(about.waiting).toBe(waiting.length)
      const from = await caller.suggestions({ path: 'A.md' })
      expect(from.proposals.map(({ id }) => id)).toEqual(all.filter((id) => id === move.id || (7 - ids.indexOf(id)) % 2 === 0))
    }
    for (const [query, error] of [
      ['limit=0', 'limit must be a number from 1 to 500.'], ['limit=501', 'limit must be a number from 1 to 500.'], ['limit=x', 'limit must be a number from 1 to 500.'], ['limit=', 'limit must be a number from 1 to 500.'],
      ['state=', 'state must be waiting or settled.'], ['state=accepted', 'state must be waiting or settled.'], ['before=x', 'before does not name a suggestion.'],
      ['limit=0&state=x&before=x', 'limit must be a number from 1 to 500.'],
    ]) expect(await refusal(me.call(`/api/proposals?${query}`)), query).toEqual({ status: 400, error })
    expect((await me.call('/api/proposals?path=../x.md')).status).toBe(400)
    expect(await refusal(me.call(`/api/proposals/text?id=${ids[3]}`))).toEqual({ status: 400, error: 'side must be base or after.' })
    expect(await refusal(me.call(`/api/proposals/text?id=${ids[3]}&side=before`))).toEqual({ status: 400, error: 'side must be base or after.' })
    expect(await refusal(me.suggestion('nothing', 'base'))).toEqual(NO_SUGGESTION)
  })

  it('have their texts served as those of the history are', async () => {
    const { me, ai } = await stage({ 'photo.png': Buffer.from([1, 2]), 'Home.md': 'home\n' })
    const edit = await waits(ai.put('Home.md', 'better\n'))
    const create = await waits(ai.put('New.md', 'new\n'))
    const remove = await waits(ai.remove('photo.png'))
    const answer = await fine(me.suggestion(edit.id, 'after'))
    expect(answer.headers.get('etag')).toBe(`"${hashOf('better\n')}"`)
    expect(answer.headers.get('cache-control')).toBe('no-store')
    expect(answer.headers.get('content-type')).toBe((await me.get('Home.md')).headers.get('content-type'))
    const picture = await fine(me.suggestion(remove.id, 'base'))
    expect(picture.headers.get('content-type')).toBe('image/png')
    expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([1, 2])
    const gone = { status: 410, error: 'That version is no longer kept.' }
    expect(await refusal(me.suggestion(create.id, 'base'))).toEqual(gone)
    expect(await refusal(me.suggestion(remove.id, 'after'))).toEqual(gone)
  })

  it('need somebody who asks, and the right way to', async () => {
    const { server, ai } = await stage()
    const { id } = await waits(ai.put('Home.md', 'better\n'))
    const nobody = as(server, 'x'.repeat(43))
    for (const answer of [nobody.call('/api/proposals'), nobody.suggestion(id, 'after'), nobody.settle(id, 'rejected')]) expect((await answer).status).toBe(401)
    for (const [method, path] of [['POST', '/api/proposals'], ['DELETE', '/api/proposals'], ['GET', '/api/proposals/settle'], ['PUT', '/api/proposals/settle'], ['POST', '/api/proposals/text'], ['GET', `/api/proposals/${id}`]]) {
      expect((await owner(server).call(path, { method })).status, `${method} ${path}`).toBe(404)
    }
  })
})

describe('a suggestion that a person agrees to', { timeout: 60_000 }, () => {
  it('becomes one change, by the AI and with the approval of the person', async () => {
    const { vault, me, ai } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Work/Old.md': 'old\n' })
    const ids = {
      edit: (await waits(ai.put('Home.md', 'better\n'))).id,
      create: (await waits(ai.put('Fresh/New.md', 'new\n'))).id,
      remove: (await waits(ai.remove('Work/Old.md'))).id,
      move: (await waits(ai.rename('Work/Plan.md', 'Else/Plan.md'))).id,
    }
    const stream = await me.stream()
    const saved = await (await fine(me.put('Home.md', 'better\n', { ...agreed(ids.edit), ...ifMatch('home\n') }))).json()
    expect(saved).toEqual({ path: 'Home.md', hash: hashOf('better\n'), mtime: expect.any(Number), changed: true })
    await fine(me.put('Fresh/New.md', 'new\n', { ...agreed(ids.create), ...ifMatch(null) }))
    await fine(me.remove('Work/Old.md', { ...agreed(ids.remove), ...ifMatch('old\n') }))
    await fine(me.rename('Work/Plan.md', 'Else/Plan.md', agreed(ids.move)))
    expect(await me.paths()).toEqual(['Else/Plan.md', 'Fresh/New.md', 'Home.md'])
    expect((await vault.read('Home.md')).toString()).toBe('better\n')

    const entries = await me.history()
    const by = { actor: HELPER, session: 'talk-1', approvedBy: OWNER }
    expect(entries).toHaveLength(4)
    expect(entries).toMatchObject([
      { ...by, action: 'rename', path: 'Else/Plan.md', from: 'Work/Plan.md', after: hashOf('plan\n'), proposal: ids.move },
      { ...by, action: 'remove', path: 'Work/Old.md', before: hashOf('old\n'), proposal: ids.remove },
      { ...by, action: 'create', path: 'Fresh/New.md', after: hashOf('new\n'), proposal: ids.create },
      { ...by, action: 'edit', path: 'Home.md', before: hashOf('home\n'), after: hashOf('better\n'), proposal: ids.edit },
    ])
    for (const entry of entries) expect(entry).not.toHaveProperty('edited')
    const page = await me.suggestions()
    expect(page).toMatchObject({ waiting: 0, next: null })
    expect(page.proposals.map(({ state, result, by: person, entry }) => ({ state, result, person, entry }))).toEqual(
      entries.map(({ id }) => ({ state: 'settled', result: 'accepted', person: OWNER, entry: id })),
    )
    for (const { settledAt, time } of page.proposals) expect(settledAt).toBeGreaterThanOrEqual(time)
    // The AI finds out too.
    expect((await ai.suggestions({ state: 'settled' })).proposals).toHaveLength(4)

    await until(() => stream.unnamed().length >= 4 && stream.history().length >= 4 && stream.proposals().length >= 4)
    expect(stream.history().map(({ id }) => id)).toEqual(entries.map(({ id }) => id).reverse())
    expect(stream.history().map(({ actor }) => actor)).toEqual([HELPER, HELPER, HELPER, HELPER])
    expect(stream.proposals()).toEqual([[ids.edit, 'Home.md'], [ids.create, 'Fresh/New.md'], [ids.remove, 'Work/Old.md'], [ids.move, 'Else/Plan.md']].map(([id, path]) => ({ id, path, state: 'settled' })))
    // Byte for byte the save of a window, for every other one.
    expect(stream.unnamed()[0]).toBe(`data: ${JSON.stringify({ type: 'upsert', path: 'Home.md', hash: hashOf('better\n'), origin: 'window-1' })}`)
    await stream.close()

    // It is undone as any other.
    await fine(me.put('Home.md', 'home\n', { 'x-spacelink-undo': entries[3].id }))
    expect((await me.history({ path: 'Home.md' })).map(({ undone, actor }) => [undone, actor.kind])).toEqual([[false, 'person'], [true, 'ai']])
  })

  it('says why it was suggested and for which task, and so does the change it becomes', async () => {
    const { vault, server, me, ai } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Work/Old.md': 'old\n' })
    const [WHY, TASK] = ['The contract runs until June — says Ana 茶.', 'Memory/Tasks/Rent.md']
    const said = because(WHY, TASK)
    const ids = {
      edit: (await waits(ai.put('Home.md', 'better\n', said))).id,
      create: (await waits(ai.put('New.md', 'new\n', said))).id,
      remove: (await waits(ai.remove('Work/Old.md', said))).id,
      move: (await waits(ai.rename('Work/Plan.md', 'Plan.md', said))).id,
    }
    const silent = (await waits(ai.put('Home.md', 'best\n'))).id
    const long = (await waits(ai.put('Home.md', 'longest\n', because(`one\n${'x'.repeat(400)}`)))).id
    const torn = (await waits(ai.put('Home.md', 'torn\n', { 'x-spacelink-why': '%FF', 'x-spacelink-task': '%' }))).id
    for (const [action, id] of Object.entries(ids)) expect(await oneOf(me, id), action).toMatchObject({ why: WHY, task: TASK })
    // The same change asked for again is the one that waits, whatever is said of it.
    expect((await waits(ai.put('Home.md', 'better\n', because('Another reason.')))).id).toBe(ids.edit)
    expect(await oneOf(me, ids.edit)).toMatchObject({ why: WHY, task: TASK })
    expect((await oneOf(me, long))?.why).toBe(`one ${'x'.repeat(296)}`)
    for (const id of [silent, torn]) {
      expect(await oneOf(me, id)).not.toHaveProperty('why')
      expect(await oneOf(me, id)).not.toHaveProperty('task')
    }
    // For whoever opens the folder next, too.
    const written = JSON.parse(await readFile(join(folderOf(vault), `${ids.edit}.json`), 'utf8'))
    expect(written).toMatchObject({ why: WHY, task: TASK })
    expect(Object.keys(written).slice(-3)).toEqual(['session', 'why', 'task'])

    // Whoever agrees gives no reason of their own; what they send is not the AI's.
    await fine(me.put('Home.md', 'better, said the person\n', { ...agreed(ids.edit), ...because('Another reason.', 'Another task.md') }))
    await fine(me.put('New.md', 'new\n', agreed(ids.create)))
    await fine(me.remove('Work/Old.md', agreed(ids.remove)))
    await fine(me.rename('Work/Plan.md', 'Plan.md', agreed(ids.move)))
    await fine(me.put('Home.md', 'best\n', agreed(silent)))
    const [best, ...entries] = await me.history()
    expect(entries.map(({ action }) => action)).toEqual(['rename', 'remove', 'create', 'edit'])
    for (const entry of entries) expect(entry, entry.action).toMatchObject({ why: WHY, task: TASK, actor: HELPER, approvedBy: OWNER })
    expect(entries.at(-1)).toMatchObject({ edited: true })
    expect(best).toMatchObject({ proposal: silent, approvedBy: OWNER })
    expect(best).not.toHaveProperty('why')
    expect(best).not.toHaveProperty('task')
    await server.stop()
    for (const command of PROGRAMS) {
      const again = await vault.open({ command })
      expect(await owner(again).history()).toEqual([best, ...entries])
      expect(await oneOf(owner(again), ids.edit)).toMatchObject({ why: WHY, task: TASK, state: 'settled' })
      await again.stop()
    }
  })

  it('no longer names a task whose history was erased, and still says why', async () => {
    const { vault, server, me, ai } = await stage()
    const { id } = await waits(ai.put('Home.md', 'better\n', because('Asked for.', 'Secret task.md')))
    const other = await waits(ai.put('Work/Plan.md', 'better\n', because('Asked for too.', 'Work/Plan 2.md')))
    const before = JSON.parse(await readFile(join(folderOf(vault), `${id}.json`), 'utf8'))
    await fine(me.forget('Secret task.md'))
    const told = async (/** @type {Caller} */ caller) => (await caller.suggestions()).proposals.map((one) => [one.id, one.why, one.task])
    const wanted = [[other.id, 'Asked for too.', 'Work/Plan 2.md'], [id, 'Asked for.', undefined]]
    expect(await told(me)).toEqual(wanted)
    // One that comes late from another PC names it still, and no PC took that out.
    const late = { ...before, id: `${id.slice(0, 10)}00000000`, why: 'Came late.' }
    expect(late.task).toBe('Secret task.md')
    await writeFile(join(folderOf(vault), `${late.id}.json`), JSON.stringify(late))
    wanted.push([late.id, 'Came late.', undefined])
    expect(await told(me)).toEqual(wanted)
    await fine(me.put('Home.md', 'better\n', agreed(id)))
    const [entry] = await me.history()
    expect(entry).toMatchObject({ why: 'Asked for.', proposal: id })
    expect(entry).not.toHaveProperty('task')
    await server.stop()
    for (const command of PROGRAMS) {
      const again = await vault.open({ command })
      expect(await told(owner(again))).toEqual(wanted)
      await again.stop()
    }
  })

  it('may be edited first, and the history says so', async () => {
    const { me, ai } = await stage()
    const { id } = await waits(ai.put('Home.md', 'better\n'))
    const made = await waits(ai.put('New.md', 'new\n'))
    await fine(me.put('Home.md', 'better, said the person\n', { ...agreed(id), ...ifMatch('home\n') }))
    await fine(me.put('New.md', 'new, and more\n', { ...agreed(made.id), ...ifMatch(null) }))
    const entries = await me.history()
    expect(entries).toMatchObject([
      { action: 'create', path: 'New.md', edited: true, actor: HELPER, approvedBy: OWNER, proposal: made.id, after: hashOf('new, and more\n') },
      { action: 'edit', path: 'Home.md', edited: true, actor: HELPER, approvedBy: OWNER, proposal: id, after: hashOf('better, said the person\n') },
    ])
    expect(await textOf(me, id, 'after'), 'what was suggested is still what was suggested').toBe('better\n')
  })

  it('keeps out of what a person is typing, before and after it', async () => {
    const { me, ai } = await stage()
    const { id } = await waits(ai.put('Home.md', 'better\n'))
    for (const text of ['typed 1\n', 'typed 2\n']) await fine(me.put('Home.md', text))
    await fine(me.put('Home.md', 'typed 2\nbetter\n', { ...agreed(id), ...ifMatch('typed 2\n') }))
    for (const text of ['typed 3\n', 'typed 4\n']) await fine(me.put('Home.md', text))
    const entries = await me.history({ path: 'Home.md' })
    expect(entries.map(({ actor, saves, before, after }) => [actor.kind, saves ?? 1, before, after])).toEqual([
      ['person', 2, hashOf('typed 2\nbetter\n'), hashOf('typed 4\n')],
      ['ai', 1, hashOf('typed 2\n'), hashOf('typed 2\nbetter\n')],
      ['person', 2, hashOf('home\n'), hashOf('typed 2\n')],
    ])
    expect((await me.text(entries[1].id, 'before')).status).toBe(200)
  })

  it('goes on waiting while the note is not what the person has seen', async () => {
    const { vault, me, ai, free } = await stage({ 'Home.md': 'home\n', 'Work/Old.md': 'old\n', 'Work/Plan.md': 'plan\n' })
    const edit = await waits(ai.put('Home.md', 'better\n'))
    const create = await waits(ai.put('New.md', 'new\n'))
    const remove = await waits(ai.remove('Work/Old.md'))
    const move = await waits(ai.rename('Work/Plan.md', 'Plan.md'))
    // Somebody else was quicker.
    await fine(free.put('Home.md', 'home two\n'))
    await fine(me.put('New.md', 'of a person\n'))
    await fine(me.put('Work/Old.md', 'old two\n'))
    await fine(me.put('Plan.md', 'another plan\n'))
    const count = (await me.history()).length

    const stale = await me.put('Home.md', 'better\n', { ...agreed(edit.id), ...ifMatch('home\n') })
    expect(stale.status).toBe(409)
    expect((await stale.json()).currentHash).toBe(hashOf('home two\n'))
    expect((await me.put('New.md', 'new\n', { ...agreed(create.id), ...ifMatch(null) })).status).toBe(409)
    expect((await me.remove('Work/Old.md', { ...agreed(remove.id), ...ifMatch('old\n') })).status).toBe(409)
    expect((await me.rename('Work/Plan.md', 'Plan.md', agreed(move.id))).status).toBe(409)
    expect((await me.suggestions({ state: 'waiting' })).waiting).toBe(4)
    expect(await me.history()).toHaveLength(count)
    expect((await vault.read('Home.md')).toString()).toBe('home two\n')
    expect(await readdir(folderOf(vault)).then((names) => names.filter((name) => name.includes('settled')))).toEqual([])

    // Merged with what is there now it goes through.
    await fine(me.put('Home.md', 'home two, better\n', { ...agreed(edit.id), ...ifMatch('home two\n') }))
    await fine(me.put('New.md', 'of a person, new\n', { ...agreed(create.id), ...ifMatch('of a person\n') }))
    await fine(me.remove('Work/Old.md', { ...agreed(remove.id), ...ifMatch('old two\n') }))
    expect((await me.suggestions()).waiting).toBe(1)
    expect((await me.history()).slice(0, 3)).toMatchObject([{ action: 'remove', proposal: remove.id }, { action: 'edit', proposal: create.id }, { action: 'edit', proposal: edit.id }])
  })

  it('does not bring a text nobody has seen to where the AI may not write', async () => {
    const { vault, me, ai } = await stage({ 'Memory/x.md': 'harmless\n', 'Memory/film.mp4': Buffer.alloc(9 * MIB, 1), 'Projects/Plan.md': 'plan\n' })
    const move = await waits(ai.rename('Memory/x.md', 'Projects/x.md'))
    const film = await waits(ai.rename('Memory/film.mp4', 'Projects/film.mp4'))
    expect((await oneOf(me, move.id)).base).toBe(hashOf('harmless\n'))
    expect((await oneOf(me, film.id)).base, 'told by its bytes, however many').toBe(hashOf(Buffer.alloc(9 * MIB, 1)))
    // In the Memory it may write what it likes, also while the suggestion waits.
    await fine(ai.put('Memory/x.md', 'something else\n'))
    await vault.write('Memory/film.mp4', 'no film\n')
    const count = (await me.history()).length
    for (const [id, name, seen, now] of /** @type {const} */ ([
      [move.id, 'x.md', 'harmless\n', 'something else\n'], [film.id, 'film.mp4', Buffer.alloc(9 * MIB, 1), 'no film\n'],
    ])) {
      const stale = await me.rename(`Memory/${name}`, `Projects/${name}`, { ...agreed(id), 'if-match': `"${hashOf(seen)}"` })
      expect(stale.status).toBe(409)
      expect(await stale.json()).toEqual({ error: 'The file changed since you last read it.', currentHash: hashOf(now) })
      expect(await oneOf(me, id)).toMatchObject({ state: 'waiting' })
    }
    expect(await me.paths()).toEqual(['Memory/film.mp4', 'Memory/x.md', 'Projects/Plan.md'])
    expect(await me.history()).toHaveLength(count)

    // Shown what it says now, the person agrees to exactly that. An answer that was lost is asked for again.
    const accept = () => me.rename('Memory/x.md', 'Projects/x.md', { ...agreed(move.id), ...ifMatch('something else\n') })
    await fine(accept())
    await fine(accept())
    expect((await vault.read('Projects/x.md')).toString()).toBe('something else\n')
    expect((await me.history())[0]).toMatchObject({ action: 'rename', proposal: move.id, after: hashOf('something else\n'), approvedBy: OWNER })
    expect(await me.history()).toHaveLength(count + 1)
  })

  it('knows another file by the same name from the one that was to be renamed', async () => {
    const { vault, me, ai } = await stage({ 'Memory/x.md': 'harmless\n', 'Memory/y.md': 'something else\n' })
    const move = await waits(ai.rename('Memory/x.md', 'Projects/x.md'))
    await fine(ai.remove('Memory/x.md'))
    await fine(ai.rename('Memory/y.md', 'Memory/x.md'))
    const accept = (/** @type {string} */ text) => me.rename('Memory/x.md', 'Projects/x.md', { ...agreed(move.id), ...ifMatch(text) })
    expect((await accept('harmless\n')).status).toBe(409)
    // Suggested again it is another one: about what the file is now.
    const again = await waits(ai.rename('Memory/x.md', 'Projects/x.md'))
    expect(again.id).not.toBe(move.id)
    expect((await oneOf(me, again.id)).base).toBe(hashOf('something else\n'))
    expect((await waits(ai.rename('Memory/x.md', 'Projects/x.md'))).id).toBe(again.id)
    // With the text it had put back, it is what was suggested.
    await vault.write('Memory/x.md', 'harmless\n')
    await fine(accept('harmless\n'))
    expect((await vault.read('Projects/x.md')).toString()).toBe('harmless\n')
  })

  it('is one rename, of two people who agree at once to what they saw', async () => {
    const { vault, me, ai } = await stage({ 'Memory/x.md': 'one\n' })
    for (let turn = 0; turn < 8; turn += 1) {
      const [from, to] = [`Memory/${turn}.md`, `Projects/${turn}.md`]
      await fine(ai.put(from, 'seen\n'))
      const { id } = await waits(ai.rename(from, to))
      const answers = await Promise.all([
        me.rename(from, to, { ...agreed(id), ...ifMatch('seen\n') }),
        me.rename(from, to, { ...agreed(id), ...ifMatch('seen\n') }),
        ai.put(from, 'not seen\n'),
      ])
      const [first, second] = answers.map(({ status }) => status)
      const moved = await vault.read(to).then(String, () => null)
      // Whatever came first: never under the new name what neither had seen.
      expect([null, 'seen\n'], `turn ${turn}: ${first} ${second}`).toContain(moved)
      expect(first === 200 || second === 200, `turn ${turn}`).toBe(moved !== null)
      expect((await me.history()).filter(({ proposal }) => proposal === id)).toHaveLength(moved === null ? 0 : 1)
      expect(await oneOf(me, id)).toMatchObject({ state: moved === null ? 'waiting' : 'settled' })
    }
  })

  it('has to be the change that is made', async () => {
    const { vault, server, me, ai } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Work/Old.md': 'old\n' })
    const edit = await waits(ai.put('Home.md', 'better\n'))
    const create = await waits(ai.put('New.md', 'new\n'))
    const remove = await waits(ai.remove('Work/Old.md'))
    const move = await waits(ai.rename('Work/Plan.md', 'Plan.md'))
    const before = await notesOf(vault)
    /** @type {[string, Promise<Response>][]} */
    const wrong = [
      ['another note', me.put('Work/Plan.md', 'better\n', agreed(edit.id))],
      ['a note that is not there', me.put('Never.md', 'better\n', agreed(edit.id))],
      ['a deletion for an edit', me.remove('Home.md', agreed(edit.id))],
      ['a rename for an edit', me.rename('Home.md', 'House.md', agreed(edit.id))],
      ['a deletion for a new note', me.remove('New.md', agreed(create.id))],
      ['a save for a deletion', me.put('Work/Old.md', 'x', agreed(remove.id))],
      ['a deletion of another', me.remove('Home.md', agreed(remove.id))],
      ['a save for a rename', me.put('Plan.md', 'plan\n', agreed(move.id))],
      ['a deletion for a rename', me.remove('Work/Plan.md', agreed(move.id))],
      ['a rename to another name', me.rename('Work/Plan.md', 'Plan 2.md', agreed(move.id))],
      ['a rename of another', me.rename('Home.md', 'Plan.md', agreed(move.id))],
    ]
    for (const [about, answer] of wrong) expect(await refusal(answer), about).toEqual(ANOTHER_NOTE)
    for (const value of ['nonsense', `${edit.id},${create.id}`, edit.id.toUpperCase().replace(/^0/, 'O'), '']) {
      expect(await refusal(me.put('Home.md', 'better\n', agreed(value))), value).toEqual({ status: 400, error: 'X-SpaceLink-Proposal does not name a change.' })
    }
    for (const answer of [me.put('Home.md', 'x', agreed(NEVER)), me.remove('Home.md', agreed(NEVER)), me.rename('Home.md', 'House.md', agreed(NEVER))]) {
      expect(await refusal(answer)).toEqual(NO_SUGGESTION)
    }
    expect(await notesOf(vault)).toEqual(before)
    expect(await owner(server).history()).toEqual([])
    expect((await me.suggestions()).waiting).toBe(4)
  })

  it('is settled too when the note says so already, and nothing is changed twice', async () => {
    const { me, ai } = await stage()
    const { id } = await waits(ai.put('Home.md', 'better\n'))
    await fine(me.put('Home.md', 'better\n'))
    const entries = await me.history()
    const answer = await (await fine(me.put('Home.md', 'better\n', { ...agreed(id), ...ifMatch('home\n') }))).json()
    expect(answer).toMatchObject({ path: 'Home.md', hash: hashOf('better\n'), changed: false })
    expect(await me.history()).toEqual(entries)
    const settled = await oneOf(me, id)
    expect(settled).toMatchObject({ state: 'settled', result: 'accepted', by: OWNER })
    expect(settled).not.toHaveProperty('entry')
    // An answer that was lost, asked for once more.
    expect(await (await fine(me.put('Home.md', 'better\n', { ...agreed(id), ...ifMatch('home\n') }))).json()).toEqual(answer)
    expect(await me.history()).toEqual(entries)
    expect(await oneOf(me, id)).toEqual(settled)
  })

  it('is made once however often the person agrees', async () => {
    const { vault, me, ai } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Work/Old.md': 'old\n' })
    const edit = await waits(ai.put('Home.md', 'better\n'))
    const remove = await waits(ai.remove('Work/Old.md'))
    const move = await waits(ai.rename('Work/Plan.md', 'Plan.md'))
    /** @type {(() => Promise<Response>)[]} */
    const accepts = [
      () => me.put('Home.md', 'better\n', { ...agreed(edit.id), ...ifMatch('home\n') }),
      () => me.remove('Work/Old.md', { ...agreed(remove.id), ...ifMatch('old\n') }),
      () => me.rename('Work/Plan.md', 'Plan.md', agreed(move.id)),
    ]
    for (const accept of accepts) await fine(accept())
    // An answer may be lost, and the app asks again.
    for (const accept of accepts) await fine(accept())
    expect((await me.history()).map(({ proposal }) => proposal)).toEqual([move.id, remove.id, edit.id])
    expect(await me.paths()).toEqual(['Home.md', 'Plan.md'])
    // With another text it is decided already, whatever the note says meanwhile.
    const late = await me.put('Home.md', 'something else\n', { ...agreed(edit.id), ...ifMatch('better\n') })
    expect(late.status).toBe(409)
    expect(await late.json()).toEqual({ error: 'That suggestion was already accepted.' })
    // A note of that name made anew is not taken away by it.
    await fine(me.put('Work/Old.md', 'old\n'))
    expect(await refusal(accepts[1]())).toEqual(ALREADY('accepted'))
    expect((await vault.read('Work/Old.md')).toString()).toBe('old\n')
  })

  it('is agreed to by one of several at once', async () => {
    const { vault, me, ai } = await stage()
    for (let turn = 0; turn < 12; turn += 1) {
      const base = `turn ${turn}\n`
      await fine(me.put('Home.md', base))
      const { id } = await waits(ai.put('Home.md', `suggested in ${turn}\n`))
      const texts = [1, 2, 3].map((who) => `${turn} by person ${who}\n`)
      const answers = await Promise.all([
        ...texts.map((text) => me.put('Home.md', text, { ...agreed(id), ...ifMatch(base) })),
        me.settle(id, 'rejected', 'No.'),
      ])
      const statuses = answers.map(({ status }) => status)
      expect(statuses.filter((status) => status === 200), `turn ${turn}`).toHaveLength(1)
      expect(statuses.filter((status) => status === 409), `turn ${turn}`).toHaveLength(3)
      const winner = statuses.indexOf(200)
      expect((await vault.read('Home.md')).toString()).toBe(winner < 3 ? texts[winner] : base)
      expect(await oneOf(me, id)).toMatchObject({ state: 'settled', result: winner < 3 ? 'accepted' : 'rejected' })
      expect((await me.history()).filter(({ proposal }) => proposal === id)).toHaveLength(winner < 3 ? 1 : 0)
    }
    // Without a condition too, where nothing but the suggestion says who was first.
    for (let turn = 0; turn < 12; turn += 1) {
      const { id } = await waits(ai.put('Work/Plan.md', `suggested in ${turn}\n`))
      const texts = [1, 2].map((who) => `${turn} by person ${who}\n`)
      const answers = await Promise.all(texts.map((text) => me.put('Work/Plan.md', text, agreed(id))))
      expect(answers.map(({ status }) => status).sort(), `turn ${turn}`).toEqual([200, 409])
      expect((await vault.read('Work/Plan.md')).toString()).toBe(texts[answers.findIndex(({ status }) => status === 200)])
      expect(await refusal(/** @type {Response} */ (answers.find(({ status }) => status === 409)))).toEqual(ALREADY('accepted'))
    }
  })

  it('has the approval of whoever is signed in', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const password = 'a long enough password'
    await mkdir(join(vault.home, 'pc'), { recursive: true })
    expect((await keysCommand(vault, ['--vault', vault.root, '--add-account', 'rina@example.com', '--password', password])).code).toBe(0)
    const ana = keyFor(vault, 'person', 'ana', { '': 'write' })
    await writeKeys(vault, [ana.entry, ...usualKeys()])
    const server = await vault.open()
    const { me, ai } = who(server)
    const login = await fine(fetch(`${server.base}/api/auth/login`, { method: 'POST', body: JSON.stringify({ email: 'rina@example.com', password }), headers: { 'x-spacelink-device': 'Phone' } }))
    const rina = as(server, (await login.json()).token)
    const [first, second] = [await waits(ai.put('Home.md', 'one\n')), await waits(ai.put('New.md', 'two\n'))]
    await fine(rina.put('Home.md', 'one\n', agreed(first.id)))
    await fine(as(server, ana.token, PERSON).put('New.md', 'two\n', agreed(second.id)))
    expect((await me.history()).map(({ approvedBy }) => approvedBy)).toMatchObject([
      { kind: 'person', id: 'ana', name: 'Ana', via: 'key', device: 'Firefox on Linux' },
      { kind: 'person', name: 'rina@example.com', via: 'account' },
    ])
    expect((await oneOf(me, first.id)).by).toEqual((await me.history())[1].approvedBy)
  })

  it('stays with the person when the note is renamed or gone meanwhile', async () => {
    const { vault, me, ai } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Work/Old.md': 'old\n', 'Work/Gone.md': 'gone\n' })
    const edit = await waits(ai.put('Home.md', 'better\n'))
    const lost = await waits(ai.put('Work/Plan.md', 'better plan\n'))
    const remove = await waits(ai.remove('Work/Old.md'))
    const move = await waits(ai.rename('Work/Gone.md', 'Moved.md'))
    await fine(me.rename('Home.md', 'House.md'))
    await fine(me.remove('Work/Plan.md'))
    await fine(me.remove('Work/Old.md'))
    await fine(me.remove('Work/Gone.md'))
    const count = (await me.history()).length
    const before = await notesOf(vault)
    expect((await me.suggestions({ state: 'waiting' })).waiting, 'nobody has decided yet').toBe(4)

    // The name it was made for has another text now, or none: as for any change.
    expect((await me.put('Home.md', 'better\n', { ...agreed(edit.id), ...ifMatch('home\n') })).status).toBe(409)
    expect((await me.put('Work/Plan.md', 'better plan\n', { ...agreed(lost.id), ...ifMatch('plan\n') })).status).toBe(409)
    expect(await refusal(me.rename('Work/Gone.md', 'Moved.md', agreed(move.id)))).toEqual(NOT_THERE('Work/Gone.md'))
    expect(await notesOf(vault)).toEqual(before)
    expect((await me.suggestions({ state: 'waiting' })).proposals.map(({ id }) => id)).toEqual(expect.arrayContaining([edit.id, lost.id, move.id]))
    expect(await textOf(me, lost.id, 'base'), 'both texts are still there').toBe('plan\n')
    expect(await textOf(me, lost.id, 'after')).toBe('better plan\n')

    // Brought back with what was suggested, or turned down.
    await fine(me.put('Work/Plan.md', 'better plan\n', { ...agreed(lost.id), ...ifMatch(null) }))
    expect((await me.history())[0]).toMatchObject({ action: 'create', path: 'Work/Plan.md', proposal: lost.id, approvedBy: OWNER })
    for (const { id } of [edit, move]) await fine(me.settle(id, 'rejected', 'It is gone.'))
    // What is gone already is as the AI wanted it: agreed to, and nothing is done.
    const stream = await me.stream()
    await fine(me.remove('Work/Old.md', { ...agreed(remove.id), ...ifMatch('old\n') }))
    expect(await oneOf(me, remove.id)).toMatchObject({ state: 'settled', result: 'accepted', by: OWNER })
    expect(await oneOf(me, remove.id)).not.toHaveProperty('entry')
    await until(() => stream.proposals().length > 0)
    expect(stream.unnamed()).toEqual([])
    await stream.close()
    expect(await me.history()).toHaveLength(count + 1)
    expect((await me.suggestions()).waiting).toBe(0)
  })
})

describe('a suggestion that is turned down', { timeout: 60_000 }, () => {
  it('leaves the note alone, and the AI learns why', async () => {
    const { vault, me, ai, other } = await stage()
    const before = await notesOf(vault)
    const first = await waits(ai.put('Home.md', 'better\n'))
    const second = await waits(ai.remove('Home.md'))
    const third = await waits(ai.rename('Home.md', 'House.md'))
    const why = 'Keep the old dates — “bitte”. \u{1F642}'
    const answer = await fine(me.settle(first.id, 'rejected', why))
    expect(answer.headers.get('content-type')).toMatch(/^application\/json/)
    expect(await answer.json()).toEqual({ id: first.id, state: 'settled', result: 'rejected' })
    expect(await (await fine(me.settle(second.id, 'rejected'))).json()).toEqual({ id: second.id, state: 'settled', result: 'rejected' })
    expect(await (await fine(ai.settle(third.id, 'withdrawn'))).json()).toEqual({ id: third.id, state: 'settled', result: 'withdrawn' })
    expect(await notesOf(vault)).toEqual(before)
    expect(await me.history()).toEqual([])

    for (const caller of [me, ai]) {
      expect(await oneOf(caller, first.id)).toMatchObject({ state: 'settled', result: 'rejected', reason: why, by: OWNER, settledAt: expect.any(Number) })
      const without = await oneOf(caller, second.id)
      expect(without).toMatchObject({ state: 'settled', result: 'rejected', by: OWNER })
      expect(without).not.toHaveProperty('reason')
      expect(without).not.toHaveProperty('entry')
      expect(await oneOf(caller, third.id)).toMatchObject({ state: 'settled', result: 'withdrawn', by: HELPER })
    }
    expect((await other.suggestions()).proposals).toEqual([])

    // It is decided, for everybody and for good.
    for (const [id, result] of [[first.id, 'rejected'], [second.id, 'rejected'], [third.id, 'withdrawn']]) {
      expect(await refusal(me.settle(id, 'rejected', 'Again.'))).toEqual(ALREADY(result))
      expect(await refusal(ai.settle(id, 'withdrawn'))).toEqual(ALREADY(result))
    }
    const late = await me.put('Home.md', 'better\n', { ...agreed(first.id), ...ifMatch('home\n') })
    expect(late.status).toBe(409)
    expect(await late.json(), 'no hash: it is not the note that changed').toEqual({ error: 'That suggestion was already rejected.' })
    expect(await refusal(me.remove('Home.md', agreed(second.id)))).toEqual(ALREADY('rejected'))
    expect(await refusal(me.rename('Home.md', 'House.md', agreed(third.id)))).toEqual(ALREADY('withdrawn'))
    expect(await notesOf(vault)).toEqual(before)
    expect((await oneOf(me, first.id)).reason).toBe(why)
  })

  it('is so by whoever may decide, and by nobody else', async () => {
    const { vault, server, me, ai } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n' })
    const half = keyFor(vault, 'person', 'half', { '': 'read', Work: 'write' })
    await writeKeys(vault, [half.entry, ...usualKeys()])
    const caller = as(server, half.token, PERSON)
    const home = await waits(ai.put('Home.md', 'better\n'))
    const work = await waits(ai.put('Work/Plan.md', 'better\n'))
    const move = await waits(ai.rename('Work/Plan.md', 'Plan.md'))
    expect(await refusal(caller.settle(home.id, 'rejected'))).toEqual(NOT_ALLOWED('Home.md'))
    expect(await refusal(caller.settle(move.id, 'rejected')), 'both names have to be theirs').toEqual(NOT_ALLOWED('Plan.md'))
    expect(await refusal(caller.rename('Work/Plan.md', 'Plan.md', agreed(move.id)))).toEqual(NOT_ALLOWED('Plan.md'))
    await fine(caller.settle(work.id, 'rejected'))

    const onlyPeople = { status: 403, error: 'Only a person can decide on a suggestion.' }
    for (const who of [ai, app(server, OTHER), app(server, FREE)]) {
      for (const id of [home.id, NEVER]) expect(await refusal(who.settle(id, 'rejected'))).toEqual(onlyPeople)
    }
    // A person has not suggested it, so it is not theirs to take back.
    expect(await refusal(me.settle(home.id, 'withdrawn'))).toEqual({ status: 403, error: 'Only the AI that made a suggestion can take it back.' })
    expect((await me.suggestions()).waiting).toBe(2)
  })

  it('has to be said in a way that can be understood', async () => {
    const { me, ai } = await stage()
    const { id } = await waits(ai.put('Home.md', 'better\n'))
    const post = (/** @type {string} */ body) => me.call('/api/proposals/settle', { method: 'POST', body, headers: { 'content-type': 'application/json' } })
    for (const body of ['', '{', '[]', 'null', '{}', JSON.stringify({ id }), JSON.stringify({ result: 'rejected' }), JSON.stringify({ id, result: 'accepted' }), JSON.stringify({ id, result: 'REJECTED' }),
      JSON.stringify({ id, result: 'rejected', reason: 5 }), JSON.stringify({ id, result: 'rejected', reason: 'x'.repeat(501) }), JSON.stringify({ id: 5, result: 'rejected' })]) {
      const { status, error } = await refusal(post(body))
      expect(status, body.slice(0, 80)).toBe(400)
      expect(error, body.slice(0, 80)).toMatch(/\.$/)
    }
    expect(await refusal(post(JSON.stringify({ id: 'nonsense', result: 'rejected' })))).toEqual(NO_SUGGESTION)
    expect((await me.suggestions()).waiting).toBe(1)
    await fine(post(JSON.stringify({ id, result: 'rejected', reason: 'x'.repeat(500) })))
    expect((await oneOf(me, id)).reason).toHaveLength(500)
  })

  it('counts by the rules of the moment, not by those of the day it was made', async () => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n' })
    const claude = keyFor(vault, 'ai', 'claude', ASK_FIRST)
    const rina = keyFor(vault, 'person', 'rina', { '': 'write' })
    await writeKeys(vault, [claude.entry, rina.entry, ...usualKeys()])
    const server = await vault.open()
    const { me } = who(server)
    const [ai, person] = [as(server, claude.token), as(server, rina.token)]
    const ids = []
    for (const at of [1, 2, 3, 4]) ids.push((await waits(ai.put('Work/Plan.md', `better ${at}\n`))).id)
    const home = await waits(ai.put('Home.md', 'better\n'))

    // Neither may look there any more. What waits there is as if it never was.
    await writeKeys(vault, [{ ...claude.entry, access: rules({ '': 'propose', Work: 'none' }) }, { ...rina.entry, access: rules({ '': 'write', Work: 'none' }) }])
    for (const caller of [ai, person]) {
      expect(await caller.suggestions()).toMatchObject({ waiting: 1, proposals: [{ id: home.id }] })
      expect(await refusal(caller.suggestion(ids[0], 'after'))).toEqual(NO_SUGGESTION)
    }
    expect(await refusal(ai.settle(ids[0], 'withdrawn'))).toEqual(NO_SUGGESTION)
    expect(await refusal(person.settle(ids[0], 'rejected'))).toEqual(NO_SUGGESTION)
    expect(await refusal(person.put('Work/Plan.md', 'better 1\n', agreed(ids[0])))).toEqual(NOT_ALLOWED('Work/Plan.md'))

    // It may only read by now, and take back what it said.
    await writeKeys(vault, [{ ...claude.entry, access: rules({ '': 'read' }) }, { ...rina.entry, access: rules({ '': 'read' }) }])
    expect(await refusal(ai.put('Work/Plan.md', 'x'))).toEqual(NOT_ALLOWED('Work/Plan.md'))
    await fine(ai.settle(ids[0], 'withdrawn'))
    expect(await refusal(person.settle(ids[1], 'rejected'))).toEqual(NOT_ALLOWED('Work/Plan.md'))

    // It need not ask any more. What it asked before is still for a person to say.
    await writeKeys(vault, [{ ...claude.entry, access: rules({ '': 'write' }) }, rina.entry])
    expect((await ai.suggestions()).waiting).toBe(4)
    expect(await refusal(ai.settle(ids[1], 'rejected'))).toEqual({ status: 403, error: 'Only a person can decide on a suggestion.' })
    await fine(person.put('Work/Plan.md', 'better 2\n', { ...agreed(ids[1]), ...ifMatch('plan\n') }))

    // Its key is gone, and what it said is not.
    await writeKeys(vault, [])
    expect((await ai.call('/api/proposals')).status).toBe(401)
    expect((await me.suggestions()).waiting).toBe(3)
    await fine(me.put('Work/Plan.md', 'better 3\n', { ...agreed(ids[2]), ...ifMatch('better 2\n') }))
    await fine(me.settle(ids[3], 'rejected'))
    expect((await me.history()).map(({ actor, approvedBy }) => [actor.id, approvedBy.id])).toEqual([['claude', 'owner'], ['claude', 'rina']])
  })

  it('asks for the rules again when the text has come', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    const claude = keyFor(vault, 'ai', 'claude', { '': 'write' })
    const less = keyFor(vault, 'ai', 'less', { '': 'propose' })
    const gone = keyFor(vault, 'ai', 'gone', { '': 'propose' })
    const rina = keyFor(vault, 'person', 'rina', { '': 'write' })
    await writeKeys(vault, [claude, less, gone, rina].map(({ entry }) => entry).concat(/** @type {any} */ (usualKeys())))
    const server = await vault.open()
    const { me, ai } = who(server)
    const { id } = await waits(ai.put('Home.md', 'better\n'))
    const save = (/** @type {string} */ token, headers = {}) => slowly(server, token, { method: 'PUT', path: '/api/file?path=Home.md', body: 'on its way\n', headers })
    const [byWriter, byLess, byGone, byRina] = [save(claude.token), save(less.token), save(gone.token), save(rina.token, agreed(id))]
    await sleep(500)
    await writeKeys(vault, [{ ...claude.entry, access: rules({ '': 'propose' }) }, { ...less.entry, access: rules({ '': 'read' }) }, { ...rina.entry, access: rules({ '': 'read' }) }, ...usualKeys()])
    for (const change of [byWriter, byLess, byGone, byRina]) change.finish()
    expect(await byWriter.answer).toEqual({ status: 423, error: WAITS('Home.md') })
    expect(await byLess.answer).toEqual(NOT_ALLOWED('Home.md'))
    expect((await byGone.answer).status).toBe(401)
    expect(await byRina.answer).toEqual(NOT_ALLOWED('Home.md'))
    expect((await vault.read('Home.md')).toString()).toBe('home\n')
    expect((await me.suggestions()).proposals.map(({ actor }) => actor.id)).toEqual(['claude', 'my-helper'])
    expect((await oneOf(me, id)).state).toBe('waiting')
  })
})

describe('the suggestions on disk', { timeout: 60_000 }, () => {
  it('are files of their own that are never written again', async () => {
    const { vault, server, me, ai } = await stage()
    expect(await readdir(join(vault.root, '.spacelink')), 'made when there is something to keep').not.toContain('proposals')
    const edit = await waits(ai.put('Home.md', 'better\n'))
    const move = await waits(ai.rename('Work/Plan.md', 'Plan.md'))
    const { state: _waiting, ...listed } = await oneOf(me, edit.id)
    const file = join(folderOf(vault), `${edit.id}.json`)
    const text = await readFile(file, 'utf8')
    expect(JSON.parse(text)).toEqual(listed)
    expect(await readFile(join(folderOf(vault), '.gitignore'), 'utf8')).toBe('*\n')
    expect((await vault.texts()).get(hashOf('better\n'))?.toString()).toBe('better\n')
    expect((await vault.texts()).get(hashOf('home\n'))?.toString()).toBe('home\n')

    await fine(me.put('Home.md', 'better, edited\n', agreed(edit.id)))
    await fine(me.settle(move.id, 'rejected', 'No.'))
    expect(await readFile(file, 'utf8')).toBe(text)
    const settled = async (/** @type {string} */ id) => JSON.parse(await readFile(join(folderOf(vault), `${id}.settled.json`), 'utf8'))
    const [entry] = await me.history()
    expect(await settled(edit.id)).toEqual({ result: 'accepted', time: expect.any(Number), by: OWNER, entry: entry.id })
    expect(await settled(move.id)).toEqual({ result: 'rejected', time: expect.any(Number), by: OWNER, reason: 'No.' })
    expect((await readdir(folderOf(vault))).sort()).toEqual(['.gitignore', `${edit.id}.json`, `${edit.id}.settled.json`, `${move.id}.json`, `${move.id}.settled.json`].sort())
    if (process.platform !== 'win32') {
      expect((await stat(folderOf(vault))).mode & 0o777).toBe(0o700)
      for (const name of await readdir(folderOf(vault))) expect((await stat(join(folderOf(vault), name))).mode & 0o777, name).toBe(0o600)
    }
    // None of it is a note.
    expect(await me.paths()).toEqual(['Home.md', 'Work/Plan.md'])
    expect((await me.call('/api/file?path=.spacelink/proposals/.gitignore')).status).toBe(400)
    const before = await me.suggestions()
    await server.stop()
    for (const command of PROGRAMS) {
      const again = await vault.open({ command })
      expect(await owner(again).suggestions()).toEqual(before)
      expect(await refusal(owner(again).settle(move.id, 'rejected'))).toEqual(ALREADY('rejected'))
      await again.stop()
    }
  })

  it('are still there after a power cut, in every program', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    await writeKeys(vault, usualKeys())
    /** @type {string[]} */
    const ids = []
    for (const [turn, command] of [...PROGRAMS, ...PROGRAMS, ...PROGRAMS].entries()) {
      const server = await vault.open({ command })
      const { me, ai } = who(server)
      expect((await me.suggestions({ state: 'waiting' })).proposals.map(({ id }) => id), `turn ${turn}`).toEqual([...ids].reverse())
      if (turn > 0) {
        // The same again, to another program: it knows it.
        expect((await waits(ai.put(`New ${turn - 1}.md`, `${turn - 1}\n`))).id).toBe(ids[ids.length - 1])
        const id = /** @type {string} */ (ids.shift())
        const [{ path }] = (await me.suggestions({ state: 'waiting' })).proposals.filter((one) => one.id === id)
        await fine(me.put(path, await textOf(me, id, 'after'), agreed(id)))
        expect((await me.history())[0]).toMatchObject({ proposal: id, approvedBy: OWNER, actor: HELPER })
      }
      ids.push((await waits(ai.put(`New ${turn}.md`, `${turn}\n`))).id, (await waits(ai.put(`New ${turn}.md`, `${turn}\n`))).id)
      ids.pop()
      await server.kill()
    }
  })

  it('do not stop at a file nobody can read', async () => {
    const { vault, server, me, ai } = await stage()
    const real = await waits(ai.put('Home.md', 'better\n'))
    await server.stop()
    const time = Date.now() - DAY
    const put = (/** @type {string} */ name, /** @type {string} */ text) => writeFile(join(folderOf(vault), name), text)
    const named = (/** @type {string} */ random, more = {}) => suggestionAt(time, random, more)
    /** @type {Record<string, any>} what each has wrong with it */
    const wrong = {
      '00000001': { id: NEVER },
      '00000002': { id: undefined },
      '00000003': { action: 'erase' },
      '00000004': { action: undefined },
      '00000005': { path: undefined },
      '00000006': { path: 5 },
      '00000007': { path: '../../etc/passwd' },
      '00000008': { path: '/etc/passwd' },
      '00000009': { path: '.spacelink/history/device' },
      '0000000a': { path: '' },
      '0000000b': { action: 'rename', from: '../x.md' },
      '0000000c': { action: 'rename' },
      '00000013': { action: 'rename', from: 'Old.md', base: undefined, after: undefined },
      '0000000d': { actor: undefined },
      '0000000e': { actor: 'somebody' },
      '0000000f': { time: 'yesterday' },
      '00000010': { after: '../../../../Home' },
      '00000011': { after: undefined },
      '00000012': { base: 7 },
    }
    for (const [random, more] of Object.entries(wrong)) await put(`${idAt(time, random)}.json`, JSON.stringify(named(random, more)))
    await put(`${idAt(time, '000000a1')}.json`, '')
    await put(`${idAt(time, '000000a2')}.json`, '{"id":"')
    await put(`${idAt(time, '000000a3')}.json`, 'null')
    await put(`${idAt(time, '000000a4')}.json`, '[]')
    await mkdir(join(folderOf(vault), `${idAt(time, '000000a5')}.json`))
    // Copies a sync program makes, and what a settled one leaves without the other.
    await put(`${real.id} (conflict).json`, JSON.stringify(named('000000b1')))
    await put(`${real.id}.json~`, '{}')
    await put('notes.txt', 'mine\n')
    await put(`${idAt(time, '000000b2')}.settled.json`, '{"result":"accepted"}')
    const good = named('000000c1')
    await fromAnotherPc(vault, good, { texts: ['home\n', 'home by 000000c1\n'] })
    const names = (await readdir(folderOf(vault))).sort()

    for (const command of PROGRAMS) {
      const again = await vault.open({ command })
      const [here, helper] = [owner(again), app(again)]
      const page = await here.suggestions()
      // Whether a text can be found or not, none of these is one to decide on, but those that lack only a text.
      const lacking = ['00000010', '00000011', '00000012'].map((random) => idAt(time, random))
      expect(page.proposals.map(({ id }) => id).filter((id) => !lacking.includes(id))).toEqual([real.id, good.id])
      expect(page.waiting).toBe(page.proposals.length)
      for (const random of [...Object.keys(wrong), '000000a1', '000000a2', '000000a3', '000000a4', '000000a5', '000000b2']) {
        const id = idAt(time, random)
        for (const side of /** @type {const} */ (['base', 'after'])) expect([404, 410], `${side} of ${random}`).toContain(lacking.includes(id) ? 410 : (await here.suggestion(id, side)).status)
        if (lacking.includes(id)) continue
        expect(await refusal(here.settle(id, 'rejected')), random).toEqual(NO_SUGGESTION)
        expect(await refusal(here.put('Home.md', 'x', agreed(id))), random).toEqual(NO_SUGGESTION)
      }
      expect((await waits(helper.put('Home.md', 'better\n'))).id).toBe(real.id)
      expect((await vault.read('Home.md')).toString()).toBe('home\n')
      await again.stop()
      expect((await readdir(folderOf(vault))).sort(), 'and none is taken away').toEqual(names)
    }
    expect(await me.call('/api/files').catch(() => 'stopped')).toBe('stopped')
  })

  it('never wait again once somebody has settled them, whatever that file says', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    await writeKeys(vault, usualKeys())
    const time = Date.now() - DAY
    /** @type {[string, any][]} */
    const settled = [
      ['00000001', ''], ['00000002', '{"result":'], ['00000003', 'null'], ['00000004', '{}'], ['00000005', { result: 'forgotten', time, by: OWNER }], ['00000006', { result: 'rejected', time, by: OWNER, reason: 'No.' }],
    ]
    for (const [random, what] of settled) await fromAnotherPc(vault, suggestionAt(time, random), { settled: what, texts: ['home\n', `home by ${random}\n`] })
    await fromAnotherPc(vault, suggestionAt(time, '00000007'), { texts: ['home by 00000007\n'] })
    for (const command of PROGRAMS) {
      const server = await vault.open({ command })
      const { me, ai } = who(server)
      const page = await me.suggestions({ state: 'waiting' })
      expect(page.proposals.map(({ id }) => id)).toEqual([idAt(time, '00000007')])
      expect(page.waiting).toBe(1)
      expect((await me.suggestions({ state: 'settled' })).proposals).toMatchObject([{ id: idAt(time, '00000006'), result: 'rejected', reason: 'No.', settledAt: time, by: OWNER }])
      for (const [random] of settled) {
        // One of which nobody can read what became of it is as one that is not there.
        const id = idAt(time, random)
        const expected = random === '00000006' ? ALREADY('rejected') : NO_SUGGESTION
        expect(await refusal(me.put('Home.md', 'x', { ...agreed(id), ...ifMatch('home\n') })), random).toEqual(expected)
        expect(await refusal(ai.settle(id, 'withdrawn')), random).toEqual(expected)
        expect((await me.suggestion(id, 'after')).status, random).toBe(random === '00000006' ? 200 : 404)
      }
      expect((await vault.read('Home.md')).toString()).toBe('home\n')
      expect(await me.history()).toEqual([])
      await server.stop()
    }
  })

  it('that says yes to a change that was never made says so, and keeps its text', async () => {
    // The power went between the two: settled, and the note not written.
    const vault = await newVault({ 'Home.md': 'home\n' })
    await writeKeys(vault, usualKeys())
    const time = Date.now() - 60_000
    const cut = suggestionAt(time, '00000001')
    await fromAnotherPc(vault, cut, { settled: { result: 'accepted', time: time + 1000, by: OWNER, entry: idAt(time + 1000, '00000002') }, texts: ['home\n', 'home by 00000001\n'] })
    await vault.fromAnotherPc('0badcafe', {
      v: 1, id: idAt(time + 1000, '00000002'), time: time + 1000, action: 'edit', path: 'Home.md', before: cut.base, after: cut.after, size: 17, actor: HELPER, session: 'talk-0', proposal: cut.id, approvedBy: OWNER,
    })
    for (const command of PROGRAMS) {
      const server = await vault.open({ command })
      const { me } = who(server)
      expect(await oneOf(me, cut.id)).toMatchObject({ state: 'settled', result: 'accepted', entry: idAt(time + 1000, '00000002') })
      expect(await refusal(me.put('Home.md', 'home by 00000001\n', { ...agreed(cut.id), ...ifMatch('home\n') }))).toEqual(ALREADY('accepted'))
      expect(await textOf(me, cut.id, 'after')).toBe('home by 00000001\n')
      const entry = (await me.history()).find(({ id }) => id === idAt(time + 1000, '00000002'))
      expect(entry).toMatchObject({ proposal: cut.id, approvedBy: OWNER })
      expect(await (await fine(me.text(entry.id, 'after'))).text()).toBe('home by 00000001\n')
      await server.stop()
    }
  })

  it('are there when the AI was told so, and whole, however soon the power goes', { timeout: 120_000 }, async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    await writeKeys(vault, usualKeys())
    /** @type {Map<string, string>} */
    const told = new Map()
    let cutShort = 0
    for (let turn = 0; turn < 12; turn += 1) {
      const server = await vault.open({ command: PROGRAMS[turn % PROGRAMS.length] })
      const { ai } = who(server)
      const texts = Array.from({ length: 14 }, (_, at) => `text ${at} of turn ${turn}\n`)
      let heard = 0
      const answers = texts.map((text, at) => ai.put(`New ${at}.md`, text).then((answer) => ((heard += 1), answer.json())).catch(() => null))
      // By how many were answered and not by the clock, which runs otherwise on every PC.
      while (heard < turn) await sleep(1)
      await sleep(turn % 3)
      await server.kill()
      for (const [at, answer] of (await Promise.all(answers)).entries()) {
        if (answer?.proposal) told.set(answer.proposal.id, texts[at])
        else cutShort += 1
      }
    }
    expect(told.size).toBeGreaterThan(0)
    expect(cutShort).toBeGreaterThan(0)
    for (const command of PROGRAMS) {
      const server = await vault.open({ command })
      const { me } = who(server)
      const { proposals } = await me.suggestions()
      expect(proposals.map(({ id }) => id)).toEqual(expect.arrayContaining([...told.keys()]))
      // Also one of which the AI never heard: it is whole, or it is not there.
      for (const { id, path } of proposals) {
        const text = await textOf(me, id, 'after')
        expect(text, path).toBe(told.get(id) ?? text)
        expect(text).toMatch(/^text \d+ of turn \d+\n$/)
      }
      await server.stop()
    }
    expect(await readdir(vault.root)).toEqual(expect.not.arrayContaining(['New 0.md']))
  })

  it('are never lost and never made behind the back of anybody when the power goes', { timeout: 180_000 }, async () => {
    const names = Array.from({ length: 24 }, (_, at) => `Note ${at}.md`)
    const vault = await newVault(Object.fromEntries(names.map((name) => [name, `${name} old\n`])))
    await writeKeys(vault, usualKeys())
    let cutShort = 0
    for (let turn = 0; turn < 10; turn += 1) {
      const command = PROGRAMS[turn % PROGRAMS.length]
      let server = await vault.open({ command })
      let { me, ai } = who(server)
      /** @type {{ name: string, id: string, base: string, after: string }[]} */
      const all = []
      for (const name of names) {
        const base = (await vault.read(name)).toString()
        const after = `${name} suggested in turn ${turn}\n`
        all.push({ name, base, after, id: (await waits(ai.put(name, after))).id })
      }
      let heard = 0
      const answers = all.map(({ name, base, after, id }) => me.put(name, after, { ...agreed(id), ...ifMatch(base) }).then(({ status }) => ((heard += 1), status), () => 'cut off'))
      while (heard < turn * 2) await sleep(1)
      await sleep(turn % 4)
      await server.kill()
      const said = await Promise.all(answers)
      server = await vault.open({ command: PROGRAMS[(turn + 1) % PROGRAMS.length] })
      ;({ me, ai } = who(server))
      const byId = new Map((await me.suggestions()).proposals.map((one) => [one.id, one]))
      const entries = await me.history({ kind: 'ai' })
      for (const [at, { name, base, after, id }] of all.entries()) {
        const about = `turn ${turn}: ${name}, answered ${said[at]}`
        const text = (await vault.read(name)).toString()
        const one = byId.get(id)
        expect(one, about).toBeDefined()
        expect([base, after], about).toContain(text)
        if (said[at] === 200) expect(text, about).toBe(after)
        else if (text === base) cutShort += 1
        // Whatever was made says who agreed.
        if (text === after) {
          expect(one, about).toMatchObject({ state: 'settled', result: 'accepted' })
          expect(entries.find(({ proposal }) => proposal === id), about).toMatchObject({ approvedBy: OWNER, actor: HELPER })
        }
        expect(await textOf(me, id, 'after'), about).toBe(after)
        if (one.state === 'waiting') {
          await fine(me.put(name, after, { ...agreed(id), ...ifMatch(base) }))
          expect((await oneOf(me, id)).state, about).toBe('settled')
        }
      }
      expect((await vault.lines()).length).toBeGreaterThan(0)
      await server.stop()
    }
    // Or nothing was tried: some were done and some were not.
    expect(cutShort).toBeGreaterThan(0)
  })
})

describe.skipIf(!canBeRefused)('a disk that does not take a suggestion', { timeout: 60_000 }, () => {
  const NOT_KEPT = { status: 503, error: 'The suggestion could not be kept, and nothing was changed.' }

  it('has the AI hear that nothing was kept', async () => {
    const { vault, me, ai } = await stage(undefined, { open: { wrap: AS_A_USER } })
    const first = await waits(ai.put('Home.md', 'better\n'))
    const before = await notesOf(vault)
    await chmod(folderOf(vault), 0o500)
    for (const answer of [ai.put('Home.md', 'better still\n'), ai.put('New.md', 'new\n'), ai.remove('Home.md'), ai.rename('Home.md', 'House.md')]) expect(await refusal(answer)).toEqual(NOT_KEPT)
    expect(await notesOf(vault)).toEqual(before)
    expect(await waits(ai.put('Home.md', 'better\n')), 'what is there is there').toEqual(first)

    // What cannot be settled is not made either.
    for (const answer of [me.put('Home.md', 'better\n', { ...agreed(first.id), ...ifMatch('home\n') }), me.settle(first.id, 'rejected'), ai.settle(first.id, 'withdrawn')]) {
      const { status, error } = await refusal(answer)
      expect(status).toBe(503)
      expect(error).toMatch(/^The suggestion could not be settled, and nothing was changed\. \([^()]+\)$/)
    }
    expect(await notesOf(vault)).toEqual(before)
    expect(await me.history()).toEqual([])
    expect(await me.suggestions()).toMatchObject({ waiting: 1, proposals: [{ id: first.id, state: 'waiting' }] })
    // People save as always.
    await fine(me.put('Home.md', 'by a person\n'))

    await chmod(folderOf(vault), 0o700)
    await waits(ai.put('New.md', 'new\n'))
    await fine(me.put('Home.md', 'by a person, better\n', { ...agreed(first.id), ...ifMatch('by a person\n') }))
    expect((await me.suggestions()).waiting).toBe(1)
    expect((await readdir(folderOf(vault))).filter((name) => name.includes('tmp'))).toEqual([])
  })

  it('has it wait for as long as the texts cannot be kept, too', async () => {
    const { vault, me, ai } = await stage(undefined, { open: { wrap: AS_A_USER } })
    await waits(ai.put('Home.md', 'better\n'))
    const count = (await kept(vault)).length
    await chmod(join(vault.history, 'texts'), 0o500)
    expect(await refusal(ai.put('New.md', 'a text that has no place yet\n'))).toEqual(NOT_KEPT)
    expect(await kept(vault)).toHaveLength(count)
    await chmod(join(vault.history, 'texts'), 0o700)
    const { id } = await waits(ai.put('New.md', 'a text that has no place yet\n'))
    expect(await textOf(me, id, 'after')).toBe('a text that has no place yet\n')
  })

  it('has it wait on when the note itself cannot be written', async () => {
    const { vault, me, ai } = await stage({ 'Fixed/Note.md': 'fixed\n', 'Fixed/Old.md': 'old\n', 'Home.md': 'home\n' }, { open: { wrap: AS_A_USER } })
    const ids = [await waits(ai.put('Fixed/Note.md', 'better\n')), await waits(ai.remove('Fixed/Old.md')), await waits(ai.rename('Home.md', 'Fixed/Home.md'))].map(({ id }) => id)
    const accepts = [
      () => me.put('Fixed/Note.md', 'better\n', { ...agreed(ids[0]), ...ifMatch('fixed\n') }),
      () => me.remove('Fixed/Old.md', { ...agreed(ids[1]), ...ifMatch('old\n') }),
      () => me.rename('Home.md', 'Fixed/Home.md', agreed(ids[2])),
    ]
    // Read only, and then not even to be looked into: what nobody can see is not gone.
    for (const mode of [0o500, 0o000]) {
      await chmod(join(vault.root, 'Fixed'), mode)
      for (const accept of accepts) expect((await accept()).ok, mode.toString(8)).toBe(false)
    }
    await chmod(join(vault.root, 'Fixed'), 0o500)
    expect((await me.suggestions()).proposals.map(({ state }) => state)).toEqual(['waiting', 'waiting', 'waiting'])
    expect((await readdir(folderOf(vault))).filter((name) => name.includes('settled'))).toEqual([])
    expect(await me.history()).toEqual([])
    expect(await me.paths()).toEqual(['Fixed/Note.md', 'Fixed/Old.md', 'Home.md'])
    await chmod(join(vault.root, 'Fixed'), 0o700)
    for (const accept of accepts) await fine(accept())
    expect((await me.history()).map(({ proposal }) => proposal)).toEqual([...ids].reverse())
  })

  it('has nothing written through a link', async () => {
    for (const [name, target] of [['proposals', 'folder'], ['proposals', 'file']]) {
      const vault = await newVault({ 'Home.md': 'home\n' })
      await writeKeys(vault, usualKeys())
      await mkdir(join(vault.home, 'elsewhere'))
      await mkdir(join(vault.root, '.spacelink'))
      if (target === 'folder') {
        await symlink(join(vault.home, 'elsewhere'), join(vault.root, '.spacelink', name))
        const there = suggestionAt(Date.now() - DAY, '00000001')
        await writeFile(join(vault.home, 'elsewhere', `${there.id}.json`), JSON.stringify(there))
      } else await writeFile(join(vault.root, '.spacelink', name), 'mine\n')
      const before = await readdir(join(vault.home, 'elsewhere'))
      const { me, ai } = who(await vault.open())
      expect(await refusal(ai.put('Home.md', 'better\n'))).toEqual(NOT_KEPT)
      const list = await me.call('/api/proposals')
      if (list.status === 200) expect(await list.json(), target).toEqual({ proposals: [], next: null, waiting: 0 })
      else expect(list.status, target).toBe(503)
      expect(await readdir(join(vault.home, 'elsewhere'))).toEqual(before)
      expect((await vault.read('Home.md')).toString()).toBe('home\n')
      await fine(me.put('Home.md', 'by a person\n'))
    }
  })

  it('has a text that nobody can read left alone', async () => {
    const vault = await newVault({ 'Locked.md': 'nobody has this\n' })
    await writeKeys(vault, usualKeys())
    await chmod(join(vault.root, 'Locked.md'), 0o000)
    const { ai } = who(await vault.open({ wrap: AS_A_USER }))
    expect((await ai.put('Locked.md', 'better\n')).status).toBe(503)
    expect((await ai.remove('Locked.md')).status).toBe(503)
    expect(await kept(vault)).toEqual([])
  })
})

describe('what is in use, and what may go', { timeout: 180_000 }, () => {
  it('keeps the texts of what waits however old it is, and lets go of what was decided long ago', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    await writeKeys(vault, usualKeys())
    const now = Date.now()
    const old = (/** @type {number} */ days) => now - days * DAY
    /** A suggestion of which each text is its own. @param {string} random @param {number} days */
    const one = (random, days) => {
      const texts = [`base of ${random}\n`, `after of ${random}\n`]
      return { texts, proposal: suggestionAt(old(days), random, { base: hashOf(texts[0]), after: hashOf(texts[1]) }) }
    }
    const ancient = one('00000001', 800)
    const recent = one('00000002', 100)
    const past = one('00000003', 100)
    const justPast = one('00000004', 100)
    /** @type {[typeof ancient, any][]} */
    const all = [[ancient, undefined], [recent, undefined], [past, { result: 'rejected', time: old(31), by: OWNER, reason: 'No.' }], [justPast, { result: 'withdrawn', time: old(29), by: HELPER }]]
    for (const [{ proposal, texts }, settled] of all) {
      await fromAnotherPc(vault, proposal, { settled })
      await keepText(vault, texts, 100 * DAY)
    }
    // Something nobody names, to see when it has been cleared.
    const unnamed = 'nobody names this\n'
    await keepText(vault, [unnamed], 100 * DAY)

    // Beside it a folder with one that waits and cannot be read for now, as on a disk that has a bad moment.
    const unread = await newVault({ 'Home.md': 'home\n' })
    const locked = one('00000005', 100)
    await fromAnotherPc(unread, locked.proposal)
    await keepText(unread, [...locked.texts, unnamed], 100 * DAY)
    const lockedFile = join(folderOf(unread), `${locked.proposal.id}.json`)
    if (canBeRefused) await chmod(lockedFile, 0o000)
    await unread.open({ wrap: canBeRefused ? AS_A_USER : undefined, args: ['--history-days', '1', '--history-size', '10'] })

    const server = await vault.open({ args: ['--history-days', '1', '--history-size', '10'] })
    const { me } = who(server)
    expect((await me.suggestions()).waiting).toBe(2)
    expect(await until(async () => !(await vault.texts()).has(hashOf(unnamed)), 150_000), 'cleared within a minute or so').toBe(true)
    await until(async () => !(await kept(vault)).includes(`${past.proposal.id}.json`), 10_000)
    await sleep(500)
    const texts = await vault.texts()
    for (const { proposal, texts: named } of [ancient, recent]) {
      expect(await textOf(me, proposal.id, 'base')).toBe(named[0])
      expect(await textOf(me, proposal.id, 'after')).toBe(named[1])
    }
    for (const text of past.texts) expect(texts.has(hashOf(text)), 'named by nothing any more').toBe(false)
    expect((await me.suggestions()).proposals.map(({ id, state }) => [id, state])).toEqual([[justPast.proposal.id, 'settled'], [recent.proposal.id, 'waiting'], [ancient.proposal.id, 'waiting']])
    expect(await kept(vault)).toEqual([ancient, recent, justPast].map(({ proposal }) => `${proposal.id}.json`).sort())
    expect(await readdir(folderOf(vault))).not.toContain(`${past.proposal.id}.settled.json`)
    // Time for the other to be cleared too, if it is.
    await sleep(5_000)
    expect([...(await unread.texts()).keys()], 'what cannot be read may still name them').toEqual(expect.arrayContaining(locked.texts.map(hashOf)))
    // It can still be agreed to after all that time.
    await fine(me.put('Home.md', ancient.texts[1], { ...agreed(ancient.proposal.id), ...ifMatch('home\n') }))
  })

  it('erases with the history of a note what was suggested for it', async () => {
    const { vault, server, me, ai, other } = await stage({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Else.md': 'else\n' })
    const SECRET = 'the password is hunter2\n'
    const reason = 'The history of this note was erased.'
    const edit = await waits(ai.put('Home.md', SECRET))
    const moved = await waits(ai.rename('Home.md', 'House.md'))
    const done = await waits(other.put('Home.md', 'something else in there, hunter2\n'))
    await fine(me.settle(done.id, 'rejected', 'No.'))
    // Another note's has a text of its own, and one that is the same.
    const same = await waits(other.put('Else.md', 'shared\n'))
    const shared = await waits(ai.put('Home.md', 'shared\n'))
    const elsewhere = suggestionAt(Date.now() - DAY, '0000000f', { after: hashOf('from another PC, hunter2\n') })
    await fromAnotherPc(vault, elsewhere, { texts: ['from another PC, hunter2\n'] })
    expect(await oneOf(me, elsewhere.id), 'another PC is heard without a restart').toMatchObject({ state: 'waiting' })

    const stream = await me.stream()
    expect(await refusal(ai.forget('Home.md'))).toEqual({ status: 403, error: 'Only a person can erase history.' })
    expect((await me.suggestions()).waiting).toBe(5)
    expect(await (await fine(me.forget('Home.md'))).json()).toMatchObject({ path: 'Home.md' })
    const secret = async () => {
      const found = [...(await vault.texts()).values()].map(String).filter((text) => text.includes('hunter2'))
      for (const name of await readdir(folderOf(vault))) if ((await readFile(join(folderOf(vault), name), 'utf8')).includes('hunter2')) found.push(name)
      return found
    }
    expect(await secret()).toEqual([])
    expect((await me.suggestions({ state: 'waiting' })).proposals.map(({ id }) => id)).toEqual([same.id])
    expect((await me.suggestions()).waiting).toBe(1)
    expect(await textOf(me, same.id, 'after'), 'another note needs it').toBe('shared\n')
    expect(await textOf(me, same.id, 'base')).toBe('else\n')
    for (const { id } of [edit, moved, shared, elsewhere]) {
      expect(await oneOf(ai, id), 'the AI is told why').toMatchObject({ state: 'settled', result: 'rejected', reason, by: OWNER })
      for (const side of /** @type {const} */ (['base', 'after'])) expect([404, 410]).toContain((await me.suggestion(id, side)).status)
      expect(await refusal(me.settle(id, 'rejected'))).toEqual(ALREADY('rejected'))
    }
    await until(() => stream.proposals().length >= 4)
    expect(stream.proposals().map(({ id, state }) => `${id} ${state}`).sort()).toEqual([edit, moved, shared, elsewhere].map(({ id }) => `${id} settled`).sort())
    expect((await vault.read('Home.md')).toString(), 'the note stays').toBe('home\n')
    await stream.close()

    // What is suggested from now on is another matter, and so it stays in every program.
    const after = await waits(ai.put('Home.md', 'after the erasing\n'))
    await server.stop()
    // One of those that were erased comes late, from a PC that was asleep.
    const late = suggestionAt(Date.now() - DAY, '0000000e')
    await fromAnotherPc(vault, late, { texts: ['home by 0000000e\n'] })
    for (const command of PROGRAMS) {
      const again = await vault.open({ command })
      expect((await owner(again).suggestions({ state: 'waiting' })).proposals.map(({ id }) => id)).toEqual([after.id, same.id])
      expect(await refusal(owner(again).suggestion(late.id, 'after'))).toEqual(NO_SUGGESTION)
      expect(await textOf(owner(again), after.id, 'after')).toBe('after the erasing\n')
      await again.stop()
    }
  })

  it('erases no text that a suggestion for another note still needs', async () => {
    const { vault, me, ai, free } = await stage({ 'A.md': 'one\n', 'B.md': 'b\n' })
    await fine(free.put('A.md', 'two\n'))
    await fine(free.put('A.md', 'three\n'))
    const waiting = await waits(ai.put('B.md', 'two\n'))
    const other = suggestionAt(Date.now() - DAY, '00000001', { path: 'B.md', base: hashOf('b\n'), after: hashOf('one\n') })
    await fromAnotherPc(vault, other)
    await fine(me.forget('A.md'))
    expect(await textOf(me, waiting.id, 'after')).toBe('two\n')
    expect(await textOf(me, other.id, 'after'), 'also one from another PC, that nobody has asked for yet').toBe('one\n')
    expect(await me.history({ path: 'A.md' })).toEqual([])
  })

  it('has room for a suggestion when an AI could not write, and none for a person to lose', async () => {
    const vault = await newVault({ 'Home.md': 'home\n' })
    await writeKeys(vault, usualKeys())
    const { me, ai, free } = who(await vault.open({ args: ['--history-size', '10'] }))
    await fine(me.put('Home.md', 'by a person\n'))
    /** @type {string[]} */
    let full = []
    for (let at = 0; at < 12 && full.length === 0; at += 1) {
      const answer = await free.put('Big.bin', randomBytes(1_500_000).toString('latin1'))
      if (!answer.ok) full = [`${answer.status}`]
    }
    expect(full).toEqual(['503'])
    const { id } = await waits(ai.put('Home.md', 'better\n'))
    expect(await textOf(me, id, 'after')).toBe('better\n')
    const [entry] = await me.history({ path: 'Home.md' })
    expect((await me.text(entry.id, 'before')).status).toBe(200)
    // Turned down it can be, whatever room there is.
    await fine(me.settle(id, 'rejected'))
  })
})

describe('two servers on one folder', { timeout: 120_000 }, () => {
  it.each([['the same PC', 'pc'], ['two PCs', 'other pc']])('decide on a suggestion once, on %s', async (_name, pc) => {
    const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n' })
    await writeKeys(vault, usualKeys())
    const first = await vault.open({ command: PROGRAMS[0] })
    await vault.copied()
    const second = await vault.open({ command: PROGRAMS[PROGRAMS.length - 1], pc, args: ['--keys', join(vault.home, 'pc', 'keys.json')] })
    const [a, b] = [who(first), who(second)]
    const made = await waits(a.ai.put('Home.md', 'better\n'))
    expect((await b.me.suggestions()).proposals.map(({ id }) => id), 'seen by the other at once').toEqual([made.id])
    expect(await textOf(b.me, made.id, 'after')).toBe('better\n')
    await fine(b.me.settle(made.id, 'rejected', 'No.'))
    expect(await oneOf(a.me, made.id)).toMatchObject({ state: 'settled', result: 'rejected', reason: 'No.' })
    expect(await refusal(a.me.put('Home.md', 'better\n', { ...agreed(made.id), ...ifMatch('home\n') }))).toEqual(ALREADY('rejected'))

    let yes = 0
    for (let turn = 0; turn < 25; turn += 1) {
      const base = `turn ${turn}\n`
      await fine((turn % 2 ? a : b).me.put('Work/Plan.md', base))
      const { id } = await waits((turn % 3 ? a : b).ai.put('Work/Plan.md', `suggested in ${turn}\n`))
      const texts = [`${turn} by the first\n`, `${turn} by the second\n`]
      const answers = await Promise.all([
        a.me.put('Work/Plan.md', texts[0], { ...agreed(id), ...ifMatch(base) }),
        b.me.put('Work/Plan.md', texts[1], { ...agreed(id), ...ifMatch(base) }),
        // Saying no is quicker than saving, and would win whenever it is asked for.
        ...(turn % 4 ? [] : [(turn % 8 ? a : b).me.settle(id, 'rejected')]),
      ])
      const statuses = answers.map(({ status }) => status)
      expect(statuses.filter((status) => status === 200), `turn ${turn}: ${statuses}`).toHaveLength(1)
      const winner = statuses.indexOf(200)
      if (winner < 2) yes += 1
      expect((await vault.read('Work/Plan.md')).toString(), `turn ${turn}`).toBe(winner < 2 ? texts[winner] : base)
      for (const { me } of [a, b]) {
        expect(await oneOf(me, id)).toMatchObject({ state: 'settled', result: winner < 2 ? 'accepted' : 'rejected' })
        const agreedTo = (await me.history()).filter(({ proposal }) => proposal === id)
        expect(agreedTo.map(({ after }) => after), `turn ${turn}`).toEqual(winner < 2 ? [hashOf(texts[winner])] : [])
      }
    }
    expect(yes, 'or nothing was agreed to in all this').toBeGreaterThan(0)
  })
})

describe.skipIf(PROGRAMS.length < 2)('two programs asked the same about suggestions', { timeout: 120_000 }, () => {
  it('say the same, also where the specification has no words', async () => {
    const said = []
    for (const command of PROGRAMS) {
      const vault = await newVault({ 'Home.md': 'home\n', 'Work/Plan.md': 'plan\n', 'Work/Old.md': 'old\n', 'photo.png': Buffer.from([1]) })
      await writeKeys(vault, usualKeys())
      const server = await vault.open({ command })
      await vault.copied()
      const { me, ai, other } = who(server)
      /** @type {Record<string, string>} */
      const ids = { never: NEVER }
      ids.edit = (await waits(ai.put('Home.md', 'better\n'))).id
      ids.create = (await waits(ai.put('New.md', 'new\n', because('Asked\nfor.', 'Memory/Tasks/Rent.md')))).id
      ids.remove = (await waits(ai.remove('Work/Old.md', because('Nobody reads it.')))).id
      ids.move = (await waits(ai.rename('Work/Plan.md', 'Plan.md', because(undefined, 'Memory/Tasks/Rent.md')))).id
      ids.no = (await waits(ai.put('Home.md', 'no\n'))).id
      ids.back = (await waits(other.put('Home.md', 'back\n'))).id
      await fine(me.settle(ids.no, 'rejected', ' \u0007No\t\n\u200b'))
      await fine(other.settle(ids.back, 'withdrawn', 'Changed my mind.'))
      const byId = new Map(Object.entries(ids).map(([name, id]) => [id, name]))
      const named = (/** @type {string} */ text) => text.replace(/[0-9a-z]{9}-[0-9a-f]{8}/g, (id) => byId.get(id) ?? '<id>')
      /** @type {Record<string, any>} */
      const answers = {}
      const ask = async (/** @type {string} */ what, /** @type {Promise<Response>} */ answer) => {
        const { status, headers, body } = await whole(answer)
        const { 'content-type': type, etag, 'cache-control': cache } = headers
        expect(status, what).not.toBe(500)
        answers[named(what)] = { status, type, etag, cache, body: named(body).replace(/"(time|settledAt|until|mtime)":\d+/g, '"$1":0') }
      }
      const post = (/** @type {string} */ body, /** @type {Caller} */ caller = me) => caller.call('/api/proposals/settle', { method: 'POST', body })
      for (const query of ['', '?state=waiting', '?state=settled', '?limit=2', '?limit=', '?limit=1.5', '?limit=%201', '?limit=1e2', '?state', '?state=Waiting', '?before=', '?before=x', `?before=${ids.move}`, `?before=${NEVER}`, '?path=', '?path=.%2FHome.md',
        '?path=home.md', '?path=../x', '?path=.spacelink/x', '?path=Plan.md', '?path=Work/Plan.md', '?limit=1&limit=2', '?colour=red', '/', '/text', '/text?id=x', '/text?side=base', '/settle', '/text?side=base&id=']) {
        await ask(`GET ${query}`, me.call(`/api/proposals${query}`))
        await ask(`GET ${query} by an AI`, ai.call(`/api/proposals${query}`))
      }
      for (const [name, id] of Object.entries(ids)) for (const side of ['base', 'after', 'before', '']) await ask(`${side} of ${name}`, me.suggestion(id, /** @type {any} */ (side)))
      for (const body of ['', 'null', '[]', '{', '{}', '"x"', '{"id":5}', '{"id":""}', '{"id":"x","result":"rejected"}', '{"result":"rejected"}', `{"id":"${ids.edit}"}`, `{"id":"${ids.edit}","result":"accepted"}`, `{"id":"${ids.edit}","result":null}`,
        `{"id":"${ids.edit}","result":"rejected","reason":7}`, `{"id":"${ids.edit}","result":"rejected","reason":{}}`, `{"id":"${ids.edit}","result":"rejected","reason":"${'x'.repeat(501)}"}`, `{"id":"${ids.edit}","result":"withdrawn"}`,
        `{"id":"${ids.no}","result":"rejected"}`, `{"id":"${ids.no}","result":"withdrawn"}`, `{"id":"${ids.back}","result":"rejected","reason":""}`, `{"id":"${NEVER}","result":"withdrawn"}`]) {
        for (const [who, caller] of /** @type {[string, Caller][]} */ ([['a person', me], ['an AI', ai]])) {
          if (who === 'an AI' && body.includes(ids.edit) && body.includes('withdrawn')) continue
          await ask(`settle ${body} by ${who}`, post(body, caller))
        }
      }
      for (const [name, id] of [...Object.entries(ids).filter(([name]) => !['edit', 'create', 'remove', 'move'].includes(name)), ['nothing', ''], ['a space', ' '], ['nonsense', 'x']]) {
        await ask(`PUT for ${name}`, me.put('Home.md', 'x\n', agreed(id)))
        await ask(`PUT for ${name}, on an old version`, me.put('Home.md', 'x\n', { ...agreed(id), ...ifMatch('older\n') }))
        await ask(`PUT of what is there for ${name}`, me.put('Home.md', 'home\n', agreed(id)))
        await ask(`DELETE for ${name}`, me.remove('Never.md', agreed(id)))
        await ask(`rename for ${name}`, me.rename('Never.md', 'Never 2.md', agreed(id)))
        await ask(`PUT for ${name} out of the vault`, me.put('../x.md', 'x', agreed(id)))
      }
      await ask('PUT with a bad undo', me.put('Home.md', 'x\n', { ...agreed('x'), 'x-spacelink-undo': 'x' }))
      await ask('PUT with every mark', me.put('Home.md', 'better\n', { ...agreed(ids.edit), 'x-spacelink-undo': NEVER, 'x-spacelink-restore': NEVER }))
      await ask('DELETE', me.remove('Work/Old.md', agreed(ids.remove)))
      await ask('rename', me.rename('Work/Plan.md', 'Plan.md', agreed(ids.move)))
      await ask('PUT again', me.put('Home.md', 'better\n', agreed(ids.edit)))
      await ask('DELETE again', me.remove('Work/Old.md', agreed(ids.remove)))
      await ask('rename again', me.rename('Work/Plan.md', 'Plan.md', agreed(ids.move)))
      await ask('rename it back with it', me.rename('Plan.md', 'Work/Plan.md', agreed(ids.move)))
      await ask('a new note over another', me.put('New.md', 'new\n', { ...agreed(ids.create), 'if-match': '*' }))
      await ask('the history', me.call('/api/history'))
      await ask('the suggestions', me.call('/api/proposals'))
      await ask('the vault', ai.call('/api/vault').then(async (answer) => new Response((await answer.text()).replace(/"id":"[^"]*","features"/, '"id":"","features"'))))
      // On disk too: one reads what the other wrote.
      const lines = []
      for (const name of (await readdir(folderOf(vault))).sort()) lines.push(named((await readFile(join(folderOf(vault), name), 'utf8')).trim()).replace(/"time":\d+/g, '"time":0'))
      said.push({ answers, disk: lines.sort(), log: (await vault.lines()).map((line) => Object.keys(line)) })
      await server.stop()
    }
    expect(said[0]).toEqual(said[1])
  })
})
