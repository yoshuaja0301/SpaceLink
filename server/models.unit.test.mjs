// @vitest-environment node
/**
 * The connected models from the inside: what a server that runs as a program
 * cannot be asked, as the day that ends, a name that leads elsewhere, and what
 * other parts of the server use a model for.
 */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, open, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { tokens } from './ask.mjs'
import {
  createBook, createModels, hiddenFrom, isTrusted, keptRules, leaves, listModels, ModelError, movedWith, refuseAmongNotes, Refusal, removeModels, standIn,
} from './models.mjs'
import { asked, asking, fixture, IDS, MODEL_KEYS, NAMED, putBeside, SERVICES, sentenceFor, settingsFor, useOf } from './testing/askUnderTest.mjs'
import { until } from './testing/historyUnderTest.mjs'
import { answer, gate, KINDS, says, startModel } from './testing/modelUnderTest.mjs'
import { hashOf, VaultStore } from './vaultStore.mjs'

/** Set to a file, or a part of its name, that cannot be written. */
const disk = vi.hoisted(() => ({ refuses: '' }))
vi.mock('./accounts.mjs', async (real) => {
  const actual = /** @type {typeof import('./accounts.mjs')} */ (await real())
  return {
    ...actual,
    writePrivately: async (/** @type {string} */ file, /** @type {unknown} */ value) => {
      if (disk.refuses && file.endsWith(disk.refuses)) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
      return actual.writePrivately(file, value)
    },
  }
})

const KEEP = fixture('keep-cases')
const ADDRESSES = fixture('addresses')
const OWNER = /** @type {any} */ ({ actor: { kind: 'person', id: 'owner', name: 'Owner', via: 'token' }, rules: null })
const RINA = /** @type {any} */ ({ actor: { kind: 'person', id: 'rina', name: 'Rina', via: 'key' }, rules: [{ folder: '', access: 'write' }] })
const HELPER = /** @type {any} */ ({ actor: { kind: 'ai', id: 'helper', name: 'Helper', via: 'app' }, rules: null })
const EVERYBODY = { owner: OWNER, rina: RINA, helper: HELPER }
const NOON = Date.parse('2026-12-27T12:00:00Z')
/** No test waits for what may never come. */
const QUICK = {
  outside: { connect: 1000, first: 2000, silence: 2000, whole: 5000 }, own: { connect: 1000, first: 2000, silence: 2000, whole: 5000 },
  list: { connect: 1000, first: 1000, silence: 1000, whole: 2000 }, look: { connect: 300, first: 1000, silence: 1000, whole: 1000 }, again: [1, 1],
}
const RUST = 'We chose Rust for the server.'
const TRUE_ONE = says('Rust was chosen.', [1, 'We chose Rust for the server'])

/** @type {string} */
let home
/** @type {(() => unknown)[]} */
let ends
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'spacelink-models-'))
  ends = []
})
afterEach(async () => {
  disk.refuses = ''
  for (const end of ends.reverse()) await end()
  await rm(home, { recursive: true, force: true })
})
const at = (/** @type {string[]} */ ...names) => join(home, ...names)
const readJson = async (/** @type {string} */ file) => JSON.parse(await readFile(file, 'utf8'))

/** A made-up service, and what a server has of it. @param {any} [options] @param {'claude' | 'openai' | 'gemini' | 'own' | null} [kind] @param {Record<string, unknown>} [more] */
async function start({ settings, notes = {}, asOfNow, ...options } = {}, kind = 'claude', more = {}) {
  const model = await startModel()
  ends.push(() => model.close())
  Object.assign(model.keys, MODEL_KEYS)
  const file = at('pc', 'models.json')
  const said = { ...settingsFor(model, kind, more), ...settings }
  await putBeside(file, said)
  for (const [path, text] of Object.entries(notes)) {
    await mkdir(join(at('notes', path), '..'), { recursive: true })
    await writeFile(at('notes', path), text)
  }
  /** @type {string[]} */
  const lines = []
  const models = createModels({ file, at: model.url, times: QUICK, look: 10, log: (line) => void lines.push(line), ...options })
  ends.push(() => models.close())
  const context = { store: new VaultStore(at('notes')) }

  const server = createServer((request, response) => {
    const caller = EVERYBODY[/** @type {keyof typeof EVERYBODY} */ (request.headers['x-who'])]
    models.handle(request, response, new URL(String(request.url), 'http://x'), context, caller, async () => (await asOfNow?.(caller)) ?? caller)
      .then((isOurs) => isOurs || response.writeHead(404).end(), () => (response.headersSent ? response.destroy() : response.writeHead(500).end('{}')))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)))
  ends.push(() => new Promise((done) => (server.close(done), server.closeAllConnections())))
  const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`
  /** @param {keyof typeof EVERYBODY} who @returns {any} */
  const as = (who) => ({ call: (/** @type {string} */ path, /** @type {RequestInit} */ init = {}) => fetch(url + path, { ...init, headers: { ...init.headers, 'x-who': who } }) })
  const me = as('owner')
  const question = (/** @type {string[]} */ ...paths) => ({
    question: 'why Rust?', passages: paths.map((path) => ({ path, hash: hashOf(Buffer.from(notes[path])), from: 1, to: 1 })),
  })
  return {
    model, models, file, useFile: at('pc', 'models-use.json'), lines, as, me, said,
    /** Another file in its place, as a command or another server leaves it. @param {any} settings */
    put: (settings) => putBeside(file, { ...said, ...settings }),
    /** @param {string} path @param {unknown} body */
    post: async (path, body) => {
      const response = await me.call(path, { method: 'POST', body: JSON.stringify(body) })
      return { status: response.status, ...(await response.json()) }
    },
    ask: (/** @type {string[]} */ ...paths) => asked(me, question(...paths)),
    asking: (/** @type {string[]} */ ...paths) => asking(me, question(...paths)),
  }
}

/** The settings of a program at home, at a name that leads where the test says. @param {any} model */
const byName = (model, more = {}) => {
  const said = settingsFor(model, 'own')
  Object.assign(said.connections[3], { address: `http://nas.local:${model.port}`, ...more })
  return said
}
const PIECE = [{ text: 'hello' }]
/** @param {Partial<Parameters<ReturnType<typeof createModels>['run']>[0]>} [more] */
const running = (more = {}) => /** @type {Parameters<ReturnType<typeof createModels>['run']>[0]} */ ({ use: 'answer', caller: OWNER, system: 'Say it.', parts: PIECE, most: 100, ...more })
/** What it fails with. @param {Promise<unknown>} promise @returns {Promise<any>} */
const failing = (promise) => promise.then((got) => { throw new Error(`it did not fail: ${JSON.stringify(got)}`) }, (error) => error)

it('asks a program at home nothing more once the time for a list is over', async () => {
  const set = await start({ times: { ...QUICK, list: { ...QUICK.list, whole: 100 } } }, 'own')
  set.model.models.own = Array.from({ length: 400 }, (_, at) => ({ name: `m-${at}` }))
  set.model.always('show', { hold: () => new Promise(() => {}) })
  const got = await (await set.me.call(`/api/models/connections/${IDS.own}/models`)).json()
  expect(got.models).toHaveLength(400)
  expect(set.model.requests.filter(({ path }) => path === '/api/show')).toHaveLength(4)
})

/* ------------------------------------------------------------ what never leaves */

describe('what is kept', () => {
  it('is the same as everywhere', () => {
    for (const { about, keep, keepHidden, keys, desktop, all, hidden, leaves: go, stays } of KEEP.cases) {
      const found = hiddenFrom(keys, desktop)
      expect(found, about).toEqual(hidden)
      const rules = keptRules({ keep, keepHidden, hidden: found, all })
      expect([...go, ...stays].filter((path) => leaves(rules, path)), about).toEqual(go)
    }
  })

  it('is everything when nobody can tell what', () => {
    for (const keep of [null, undefined, 'Private', { 0: 'Private' }, 7, [7], [null], ['Work', ['Private']]]) {
      const rules = keptRules({ keep, keepHidden: true, hidden: [] })
      expect(leaves(rules, 'Plan.md'), JSON.stringify(keep)).toBe(false)
    }
  })

  it('is kept under another name too', () => {
    for (const { about, held, from, to, files, owner, adds } of KEEP.moves) {
      expect(movedWith({ held, from, to, files, byOwner: owner }), about).toEqual(adds)
    }
  })

  it('is hidden by rules of a kind that is not known yet, and by none of a person', () => {
    const access = [{ folder: '', access: 'write' }, { folder: 'Pay', access: 'none' }]
    expect(hiddenFrom([{ kind: 'server', access }])).toEqual(['Pay'])
    expect(hiddenFrom([{ kind: undefined, access }])).toEqual(['Pay'])
    expect(hiddenFrom([{ kind: 'person', access }])).toEqual([])
    expect(hiddenFrom([{ kind: 'ai', access: null }, { kind: 'app', access: undefined }])).toEqual([])
    for (const odd of ['none', 7, { folder: 'Pay' }, [null], ['Pay']]) expect(hiddenFrom([{ kind: 'ai', access: odd }]), JSON.stringify(odd)).toEqual([''])
  })

  it('goes to a program on this computer, and to another one only when the owner allowed it for that model there', () => {
    for (const { about, tried, model, keptTo, sends } of ADDRESSES.kept) expect(isTrusted({ ip: tried, model, keptTo }), about).toBe(sends)
  })
})

it('asks one that stands in for the services only on this computer, and else nobody', async () => {
  for (const { about, at: place, taken } of ADDRESSES.standIn) expect(standIn(place), about).toBe(taken ? place.replace(/\/$/, '') : null)
  expect(standIn(undefined)).toBeUndefined()
  const { model, models } = await start({ at: 'http://localhost:1' })
  expect(await failing(models.run(running()))).toMatchObject({ why: 'away', status: 502 })
  expect(model.requests).toEqual([])
})

/* ------------------------------------------------------------ what was used */

describe('the book', () => {
  /** @param {Partial<import('./models.mjs').Row>} [more] @returns {any} */
  const row = (more) => ({ connection: 'c-1', service: 'Claude', outside: true, use: 'answer', who: 'Owner', asked: 1, read: 10, written: 1, ...more })
  const file = () => at('models-use.json')
  /** @param {Partial<Parameters<typeof createBook>[0]>} [more] */
  function book(more) {
    const one = createBook({ file: file(), now: () => NOON, every: 0, ...more })
    ends.push(() => one.close().catch(() => {}))
    return one
  }

  it('puts together what is the same, and tells the owner nothing of connections', async () => {
    const one = book()
    one.add('2026-12-27', row())
    one.add('2026-12-27', row({ read: 5 }))
    one.add('2026-12-27', row({ connection: 'c-2' }))
    one.add('2026-12-27', row({ who: 'Rina' }))
    one.add('2026-12-27', row({ use: 'listen', seconds: 90, read: 0, written: 0 }))
    one.add('2026-12-27', row({ asked: 0, read: 0, written: 0 }))
    const others = { day: '2026-12-27', service: 'Claude', outside: true }
    expect(await one.rows(1)).toEqual([
      { ...others, use: 'answer', who: 'Owner', asked: 3, read: 25, written: 3 },
      { ...others, use: 'answer', who: 'Rina', asked: 1, read: 10, written: 1 },
      { ...others, use: 'listen', who: 'Owner', asked: 1, read: 0, written: 0, seconds: 90 },
    ])
    await one.close()
    expect((await readJson(file())).days['2026-12-27']).toHaveLength(4)
    if (process.platform !== 'win32') expect((await stat(file())).mode & 0o777).toBe(0o600)
  })

  it('counts for today what left the house today, by the day that is the same everywhere', async () => {
    let time = Date.parse('2026-12-27T23:59:59.999Z')
    const one = book({ now: () => time })
    one.add('2026-12-27', row({ read: 100, written: 20 }))
    one.add('2026-12-27', row({ read: 7, outside: false }))
    one.add('2026-12-27', row({ use: 'look', read: 3, written: 0 }))
    one.add('2026-12-27', row({ use: 'listen', read: 1000, seconds: 60 }))
    one.add('2026-12-26', row({ read: 9999 }))
    expect(await one.today()).toEqual({ used: 123, heard: 60 })
    time += 1
    expect(await one.today()).toEqual({ used: 0, heard: 0 })
    expect((await one.rows(2)).map(({ day }) => day)).toEqual(['2026-12-27', '2026-12-27', '2026-12-27', '2026-12-27'])
  })

  it('says what a question comes to, from the last 31 days', async () => {
    const one = book()
    expect(await one.average()).toBe(6500)
    one.add('2026-11-26', row({ read: 90_000 }))
    one.add('2026-12-26', row({ use: 'look', read: 90_000 }))
    one.add('2026-12-26', row({ outside: false, read: 90_000 }))
    expect(await one.average()).toBe(6500)
    one.add('2026-11-27', row({ asked: 3, read: 100, written: 1 }))
    one.add('2026-12-27', row({ asked: 1, read: 200, written: 1 }))
    expect(await one.average()).toBe(Math.round(302 / 4))
  })

  it('keeps 62 days', async () => {
    const one = book()
    for (const day of ['2026-10-26', '2026-10-27', '2026-12-27']) one.add(day, row())
    await one.close()
    expect(Object.keys((await readJson(file())).days)).toEqual(['2026-10-27', '2026-12-27'])
    expect(await one.rows(62)).toHaveLength(2)
  })

  it('is one for two servers', async () => {
    const [one, other] = [book({ every: 60_000 }), book({ every: 60_000 })]
    await Promise.all(Array.from({ length: 10 }, async (_, count) => {
      for (const each of [one, other]) each.add('2026-12-27', row({ read: 1, written: 0 }))
      if (count % 3 === 0) await Promise.all([one.close(), other.close()])
    }))
    await Promise.all([one.close(), other.close()])
    expect([await one.today(), await other.today()]).toEqual([{ used: 20, heard: 0 }, { used: 20, heard: 0 }])
    expect((await readJson(file())).days['2026-12-27']).toEqual([row({ asked: 20, read: 20, written: 0 })])
  })

  it('loses nothing while the disk is full', async () => {
    const one = book()
    disk.refuses = 'models-use.json'
    one.add('2026-12-27', row({ read: 5, written: 0 }))
    await expect(one.close()).rejects.toThrow('full')
    one.add('2026-12-27', row({ read: 6, written: 0 }))
    expect((await one.today()).used).toBe(11)
    disk.refuses = ''
    await one.close()
    expect((await readJson(file())).days['2026-12-27']).toEqual([row({ asked: 2, read: 11, written: 0 })])
    expect((await one.today()).used).toBe(11)
  })

  it('begins again when its file is none, and keeps the old one', async () => {
    for (const broken of ['', '{"version":1,"da', '[]', '{"version":1}', '{"version":2,"days":{}}']) {
      await writeFile(file(), broken)
      const one = book()
      expect(await one.today(), broken).toEqual({ used: 0, heard: 0 })
      expect(await readFile(at('models-use.broken.json'), 'utf8'), broken).toBe(broken)
    }
  })

  it('takes no nonsense for a number, and leaves what it does not know', async () => {
    const odd = [null, 7, row({ use: /** @type {any} */ ('other') }), row({ read: /** @type {any} */ ('many'), written: -5, asked: /** @type {any} */ (null) })]
    await writeFile(file(), JSON.stringify({ version: 1, more: 'later', days: { '2026-12-27': odd, someday: [row()], '2026-12-26': 'none' } }))
    const one = book()
    one.add('2026-12-27', row({ read: 3, written: 2 }))
    expect((await one.today()).used).toBe(5)
    await one.close()
    const said = await readJson(file())
    expect(said.more).toBe('later')
    expect(said.days['2026-12-27'].at(-1)).toEqual(row({ asked: 1, read: 3, written: 2 }))
  })
})

/* ------------------------------------------------------------ for the rest of the server */

describe('who may use a model', () => {
  it('is the owner, and everybody when the owner says so; an AI never', async () => {
    const { models, put } = await start()
    const no = (/** @type {number} */ status, /** @type {string} */ error) => ({ status, error })
    expect(await models.may(OWNER, 'answer')).toBeNull()
    expect(await models.may(OWNER, 'look')).toEqual(no(409, 'No AI model is turned on for pictures.'))
    expect(await models.may(OWNER, 'listen')).toEqual(no(409, 'No AI model is turned on for recordings.'))
    expect(await models.may(RINA, 'answer')).toEqual(no(403, 'Only the owner of this server can ask a model here.'))
    await put({ who: 'everyone' })
    expect(await models.may(RINA, 'answer')).toBeNull()
    expect(await models.may(HELPER, 'answer')).toEqual(no(403, 'AI apps do not use the models of this server. The tool recall gives the passages.'))
    for (const caller of [RINA, HELPER]) expect(await failing(models.run(running({ caller, use: 'look' })))).toBeInstanceOf(Refusal)
  })

  it('is told of a file that cannot be read only when they are the owner, and then nobody is asked', async () => {
    const { model, models, file, put } = await start()
    for (const broken of ['{"version":1', '[]', '{"version":1}', '{"version":2,"connections":[]}', '{"connections":[]}']) {
      await writeFile(file, broken)
      const error = `The file models.json cannot be read, so no AI model is used. It is in ${at('pc')}.`
      expect(await models.may(OWNER, 'answer'), broken).toEqual({ status: 409, error })
      expect(await models.may(RINA, 'answer')).toEqual({ status: 409, error: 'No AI model is turned on for answers.' })
      expect(await failing(models.run(running()))).toMatchObject({ status: 409, message: error })
      expect(await models.mayLeave('Plan.md', 'answer')).toBe(false)
      expect(await models.about('answer')).toBeNull()
      expect(await readFile(file, 'utf8')).toBe(broken)
    }
    await put({})
    expect(await models.may(OWNER, 'answer')).toBeNull()
    expect(model.requests).toEqual([])
  })

  it('is asked again tomorrow when the limit is reached, and what is counted belongs to the day it began', async () => {
    let time = Date.parse('2026-12-27T23:59:00Z')
    const { model, models } = await start({ now: () => time, settings: { limit: 1000 } })
    const held = gate()
    model.next('answer', { text: 'late', read: 990, written: 20, hold: () => held.opened })
    const late = models.run(running())
    await model.until('answer')
    time += 120_000
    held.open()
    expect(await late).toEqual({ text: 'late', read: 990, written: 20 })
    expect(await models.may(OWNER, 'answer')).toBeNull()
    time -= 120_000
    const refused = { status: 429, error: 'The limit for today is reached. The owner of this server can change it.', why: 'limit', until: '2026-12-28T00:00:00Z' }
    expect(await models.may(OWNER, 'answer')).toEqual(refused)
    expect(await failing(models.run(running()))).toMatchObject({ status: 429, message: refused.error, more: { why: 'limit', until: refused.until } })
  })
})

describe('whether a note may leave', () => {
  it('goes by the folders that are kept and those hidden from AIs, as they are now', async () => {
    let hidden = [{ kind: 'ai', access: [{ folder: 'Pay', access: 'none' }] }]
    const { models, put } = await start({ rulesMade: async () => hidden, settings: { keep: ['Private'], uses: { answer: useOf('claude'), look: useOf('own'), listen: null } } })
    const may = async (/** @type {'answer' | 'look' | 'listen'} */ use) =>
      (await Promise.all(['Plan.md', 'Private/A.md', 'Pay/B.md'].map(async (path) => ((await models.mayLeave(path, use)) ? path : '')))).filter(Boolean)
    expect(await may('answer')).toEqual(['Plan.md'])
    // On this computer it does not leave.
    expect(await may('look')).toEqual(['Plan.md', 'Private/A.md', 'Pay/B.md'])
    expect(await may('listen')).toEqual([])
    hidden = []
    expect(await may('answer')).toEqual(['Plan.md', 'Pay/B.md'])
    await put({ uses: { answer: useOf('claude') }, keep: [] })
    expect(await may('answer')).toEqual(['Plan.md', 'Private/A.md', 'Pay/B.md'])
    await put({ uses: { answer: useOf('own', { outside: true }) }, keep: ['Private'] })
    expect(await may('answer')).toEqual(['Plan.md', 'Pay/B.md'])
  })

  it('goes by where a name leads now', async () => {
    let leads = ['192.168.250.9']
    const { model, models, put, post, file } = await start({ lookUp: async () => leads }, null)
    await put({ ...byName(model), keep: ['Private'] })
    const may = () => models.mayLeave('Private/A.md', 'answer')
    expect(await models.mayLeave('Plan.md', 'answer')).toBe(true)
    expect(await may()).toBe(false)
    const got = await post(`/api/models/connections/${IDS.own}`, { keptTo: true })
    expect(got.connections[3]).toMatchObject({ keptTo: true })
    expect((await readJson(file)).connections[3].keptTo).toEqual({ ip: '192.168.250.9', model: NAMED.own })
    expect(await may()).toBe(true)
    for (const elsewhere of [['192.168.250.10'], ['192.168.250.9', '192.168.250.10'], ['8.8.8.8'], []]) {
      leads = elsewhere
      expect(await may(), String(elsewhere)).toBe(false)
    }
    leads = ['127.0.0.1']
    expect(await may()).toBe(true)
  })
})

describe('a name that leads elsewhere', () => {
  it('is followed at home only, and to the address that was judged', async () => {
    let leads = ['127.0.0.1']
    const { model, models, put } = await start({ lookUp: async () => leads }, null)
    await put(byName(model))
    model.always('answer', 'here')
    expect((await models.run(running())).text).toBe('here')
    expect(model.asked('answer')[0].headers.host).toBe(`nas.local:${model.port}`)
    const before = model.requests.length
    // Outside, nowhere, and where nobody is ever sent.
    for (const elsewhere of [['8.8.8.8'], [], ['169.254.169.254'], ['0.0.0.0']]) {
      leads = elsewhere
      expect(await failing(models.run(running())), String(elsewhere)).toMatchObject({ why: 'away' })
    }
    expect(model.requests).toHaveLength(before)
    leads = ['8.8.8.8', '127.0.0.1']
    expect((await models.run(running())).text).toBe('here')
  })

  it('is not waited for when nobody can say where it leads', async () => {
    const { model, models, put } = await start({ lookUp: () => new Promise(() => {}), times: { ...QUICK, look: { ...QUICK.look, whole: 50 } } }, null)
    await put(byName(model))
    expect(await failing(models.run(running()))).toMatchObject({ why: 'away' })
    expect(await models.mayLeave('Plan.md', 'answer')).toBe(true)
    expect(model.requests).toEqual([])
  })
})

describe('something else than a question', () => {
  it('is asked, counted, and given as it comes', async () => {
    const { model, models, lines, useFile } = await start({ now: () => NOON })
    model.next('answer', { text: ['one ', 'two'], read: 20, written: 3 })
    /** @type {(string | null)[]} */
    const heard = []
    expect(await models.run(running({ onText: (text) => void heard.push(text) }))).toEqual({ text: 'one two', read: 20, written: 3 })
    expect(heard.join('|')).toBe('one |two')
    // It gave no numbers, so they are taken from the length.
    model.next('answer', { text: 'three', read: null })
    expect(await models.run(running())).toEqual({ text: 'three', read: tokens('Say it.') + tokens('hello'), written: tokens('three') })
    await models.close()
    const { days } = await readJson(useFile)
    expect(days['2026-12-27']).toEqual([expect.objectContaining({ connection: IDS.claude, use: 'answer', who: 'Owner', asked: 2, read: 20 + tokens('Say it.') + tokens('hello'), written: 3 + tokens('three') })])
    expect(lines).toEqual([])
  })

  it('begins anew when another model takes over', async () => {
    const { model, models } = await start()
    model.next('answer', { first: ['half a '], text: 'whole' })
    /** @type {(string | null)[]} */
    const heard = []
    expect((await models.run(running({ onText: (text) => void heard.push(text) }))).text).toBe('whole')
    expect(heard).toContain(null)
    expect(heard.slice(heard.lastIndexOf(null) + 1).join('')).toBe('whole')
  })

  it('is counted also when whoever listens stops listening', async () => {
    const { model, models } = await start({ now: () => NOON })
    model.next('answer', { text: ['four words, no more', ' and the rest'], read: 1000, written: 9 })
    const wrong = new TypeError('a fault of ours')
    expect(await failing(models.run(running({ onText: () => { throw wrong } })))).toBe(wrong)
    const { rows } = await use(models)
    expect(rows).toEqual([expect.objectContaining({ asked: 1, read: 1000, written: tokens('four words, no more') })])
  })
})

describe('a picture', () => {
  const picture = (/** @type {number} */ size, mime = 'image/png') => ({ image: { mime, bytes: new Uint8Array(size) } })

  it('is looked at, and counted as one', async () => {
    const { model, models } = await start({ settings: { uses: { answer: null, look: useOf('claude'), listen: null } } })
    model.next('answer', { text: 'a cat', read: null })
    const got = await models.run(running({ use: 'look', parts: [picture(9), ...PIECE] }))
    expect(got).toEqual({ text: 'a cat', read: tokens('Say it.') + tokens('hello') + 1500, written: tokens('a cat') })
    expect((await use(models)).rows).toEqual([expect.objectContaining({ use: 'look', asked: 1 })])
  })

  it('goes nowhere when it is none, or too much', async () => {
    const { model, models } = await start({ settings: { uses: { answer: null, look: useOf('claude'), listen: null } } })
    const MB = 1024 * 1024
    const parts = { wrong: [[picture(9, 'image/svg+xml')], [picture(9, 'text/html')]], long: [Array(21).fill(picture(1)), [picture(7 * MB + 1)], Array(3).fill(picture(5 * MB))] }
    for (const [why, all] of Object.entries(parts)) {
      for (const one of all) expect(await failing(models.run(running({ use: 'look', parts: one })))).toMatchObject({ why, status: 502 })
    }
    expect(model.requests).toEqual([])
  })
})

describe('a recording', () => {
  const recording = (more = {}) => ({ caller: OWNER, name: 'talk.wav', mime: 'audio/wav', bytes: new Uint8Array([1, 2, 3]), seconds: 90, ...more })
  const SPOKEN = [{ from: 0, to: 1000, speaker: null, text: 'Hello' }, { from: 1000, to: 2000, speaker: null, text: ' there' }]
  const model = { claude: NAMED.claude, openai: 'gpt-transcribe', gemini: 'gemini-transcribe-1', own: 'whisper' }
  const with_ = (/** @type {keyof typeof model} */ kind) => ({ uses: { answer: null, look: null, listen: { connection: IDS[kind], model: model[kind], outside: kind !== 'own', effort: false } } })

  it.each(/** @type {const} */ (['openai', 'gemini', 'own']))('is written down by %s, and counted by how long it is', async (kind) => {
    const { model: service, models } = await start({ settings: with_(kind) })
    if (kind === 'own') service.models.own.push({ ...service.models.own[0], name: 'whisper', id: 'whisper' })
    service.next('listen', { text: 'Hello there', parts: SPOKEN })
    const got = await models.listen(recording({ times: kind !== 'openai' }))
    expect(got.text).toBe('Hello there')
    expect(got.parts.map((/** @type {any} */ { text }) => text).join('').trim()).toBe('Hello there')
    expect(await models.about('listen')).toMatchObject({ model: model[kind], outside: kind !== 'own', gives: { times: kind !== 'openai', speakers: kind === 'gemini' }, wav: kind === 'own' })
    expect((await use(models)).rows).toEqual([expect.objectContaining({ use: 'listen', asked: 1, seconds: 90 })])
  })

  it('goes nowhere when nobody can take it', async () => {
    const { model: service, models, put } = await start({ settings: with_('own') })
    service.models.own.push({ ...service.models.own[0], name: 'whisper', id: 'whisper' })
    expect(await failing(models.listen(recording({ mime: 'audio/webm' })))).toMatchObject({ why: 'wrong' })
    expect(await failing(models.listen(recording({ bytes: new Uint8Array(14 * 1024 * 1024 + 1) })))).toMatchObject({ why: 'long' })
    await put(with_('claude'))
    expect(await failing(models.listen(recording()))).toMatchObject({ why: 'wrong' })
    expect(service.asked('listen')).toEqual([])
  })

  it('ends at the hours of a day, whatever tokens are left', async () => {
    const { model: service, models } = await start({ now: () => NOON, settings: { ...with_('openai'), hours: 1 } })
    service.always('listen', { text: 'Hello' })
    await models.listen(recording({ seconds: 3599 }))
    expect(await models.may(OWNER, 'listen')).toBeNull()
    await models.listen(recording({ seconds: 1 }))
    expect(await models.may(OWNER, 'listen')).toEqual({ status: 429, error: "Today's 1 hour of recordings are used up.", why: 'limit', until: '2026-12-28T00:00:00Z' })
    expect(service.asked('listen')).toHaveLength(2)
  })

  it('is counted also when nobody waited for the end, for it was sent', async () => {
    const { model: service, models, lines } = await start({ settings: with_('openai') })
    service.always('listen', { text: 'Hello', hold: () => new Promise(() => {}) })
    const stop = new AbortController()
    const waiting = failing(models.listen(recording({ signal: stop.signal })))
    await service.until('listen')
    stop.abort()
    expect(await waiting).toMatchObject({ why: 'stopped' })
    expect((await use(models)).rows).toEqual([expect.objectContaining({ use: 'listen', asked: 1, seconds: 90 })])
    expect(lines).toEqual([])
  })

  it('is tried again when the service was busy, and counted once', async () => {
    const { model: service, models, lines } = await start({ settings: with_('openai') })
    service.next('listen', { status: 503 }, { status: 503 }, { text: 'Hello' })
    expect((await models.listen(recording())).text).toBe('Hello')
    expect((await use(models)).rows).toEqual([expect.objectContaining({ asked: 1, seconds: 90 })])
    service.always('listen', { status: 503 })
    const error = await failing(models.listen(recording()))
    expect(error).toBeInstanceOf(ModelError)
    expect((await use(models)).rows).toEqual([expect.objectContaining({ asked: 1, seconds: 90 })])
    expect(lines).toEqual([`models: OpenAI answered 503 (${error.why})`])
  })
})

/* ------------------------------------------------------------ a question while the owner changes something */

describe('a question', () => {
  const notes = { 'Plan.md': RUST, 'Pay/May.md': 'quagga' }

  it('sends nothing of a folder that was kept back while the program was looked at', async () => {
    /** @type {() => Promise<unknown>} */
    let change = async () => null
    const set = await start({ notes, asOfNow: () => change() })
    change = () => set.put({ keep: ['Pay'] })
    set.model.always('answer', answer(TRUE_ONE))
    expect((await set.ask('Plan.md', 'Pay/May.md')).start).toMatchObject({ sent: [1], kept: [2] })
    expect(set.model.everything()).not.toContain('quagga')
  })

  it('sends nothing more to another PC once that is no longer allowed', async () => {
    /** @type {() => Promise<unknown>} */
    let change = async () => null
    // Nobody is there. Which notes it would get is told all the same.
    const set = await start({ notes, asOfNow: () => change(), lookUp: async () => ['192.168.250.9'], times: { ...QUICK, look: { ...QUICK.look, connect: 20 } } }, null)
    const allowed = { ...byName(set.model, { keptTo: { ip: '192.168.250.9', model: NAMED.own } }), keep: ['Pay'] }
    await set.put(allowed)
    expect((await set.ask('Plan.md', 'Pay/May.md')).start).toMatchObject({ sent: [1, 2], kept: [] })
    change = () => set.put({ ...byName(set.model, { keptTo: null }), keep: ['Pay'] })
    const got = await set.ask('Plan.md', 'Pay/May.md')
    expect(got.start ?? got.failed).toMatchObject({ sent: [1], kept: [2] })
  })

  // The file of what was used is read before a question is sent: with a pipe in its place that takes as long as the test likes.
  it.skipIf(process.platform === 'win32')('is not sent over a connection that was removed while it was being looked at', async () => {
    const set = await start({ notes })
    await promisify(execFile)('mkfifo', [set.useFile])
    ends.push(() => rm(set.useFile))
    const got = set.ask('Plan.md')
    const pipe = await open(set.useFile, 'w')
    await set.put({ connections: [], uses: {} })
    expect(await set.models.may(OWNER, 'answer')).toMatchObject({ status: 409 })
    await pipe.writeFile('{"version":1,"days":{}}')
    await pipe.close()
    expect(await got).toMatchObject({ status: 409, refusal: { error: 'No AI model is turned on for answers.' } })
    expect(set.model.requests).toEqual([])
  })

  it('names what others may not read, and says that the hidden folders count for that also when they may be sent', async () => {
    const readers = async () => /** @type {any} */ ([{ kind: 'person', rules: [{ folder: '', access: 'write' }, { folder: 'Rina', access: 'none' }] }])
    const rulesMade = async () => [{ kind: 'ai', access: [{ folder: 'Pay', access: 'none' }] }]
    const set = await start({ notes: { ...notes, 'Rina/A.md': 'one' }, readers, rulesMade, settings: { keepHidden: false } })
    expect((await set.ask('Plan.md', 'Pay/May.md', 'Rina/A.md')).start).toMatchObject({ sent: [1, 2, 3], kept: [], closed: [2, 3] })
  })

  it('says nothing of a mistake of this server, and lets go of the model', async () => {
    let fails = false
    const set = await start({ notes, rulesMade: async () => { if (fails) throw new Error('keys.json is broken'); return [] } })
    fails = true
    expect(await set.ask('Plan.md')).toMatchObject({ status: 500 })
    expect(set.model.requests).toEqual([])
    fails = false
    set.model.always('answer', answer(TRUE_ONE))
    for (let count = 0; count < 3; count += 1) expect((await set.ask('Plan.md')).sentences).toHaveLength(1)
  })
})

/* ------------------------------------------------------------ an end */

describe('what is running', () => {
  /** A model that says nothing until it is let. @param {Awaited<ReturnType<typeof start>>} set */
  function silent({ model }) {
    const held = gate()
    model.always('answer', { text: 'too late', hold: () => held.opened })
    ends.push(held.open)
  }

  it('ends when its caller goes, when the server stops, and when it had already gone', async () => {
    const set = await start()
    silent(set)
    const left = new AbortController()
    const first = failing(set.models.run(running({ signal: left.signal })))
    await set.model.until('answer', 1)
    left.abort()
    expect(await first).toMatchObject({ why: 'stopped' })
    expect(await set.model.asked('answer')[0].over).toBe('left')
    expect(await failing(set.models.run(running({ signal: AbortSignal.abort() })))).toMatchObject({ why: 'stopped' })
    const second = failing(set.models.run(running()))
    await set.model.until('answer', 2)
    set.models.stop()
    expect(await second).toMatchObject({ why: 'stopped' })
    expect(set.lines).toEqual([])
  })

  const without = (/** @type {any} */ said, /** @type {string} */ id) => said.connections.filter((/** @type {any} */ one) => one.id !== id)
  const other = (/** @type {any} */ said, more = {}) => said.connections.map((/** @type {any} */ one) => (one.id === IDS.claude ? { ...one, ...more } : one))
  it.each(/** @type {[string, (said: any) => any][]} */ ([
    ['its connection is removed', (said) => ({ connections: without(said, IDS.claude) })],
    ['it has another key', (said) => ({ connections: other(said, { key: 'another-made-up-key' }) })],
    ['another model is used', () => ({ uses: { answer: useOf('claude', { model: 'claude-sonnet-5-6' }) } })],
    ['it is turned off', () => ({ uses: { answer: null } })],
  ]))('ends when %s by a command, which nobody tells it', async (_, change) => {
    const set = await start()
    silent(set)
    const run = failing(set.models.run(running()))
    await set.model.until('answer')
    await set.put(change(set.said))
    expect(await run).toMatchObject({ why: 'stopped' })
    expect(await set.model.asked('answer')[0].over).toBe('left')
  })

  it('goes on when only something else is changed', async () => {
    const { model, models, put } = await start()
    const held = gate()
    model.next('answer', { text: 'all of it', hold: () => held.opened })
    const run = models.run(running())
    await model.until('answer')
    await put({ limit: 5000, who: 'everyone', keep: ['Private'], uses: { answer: useOf('claude'), look: useOf('openai') } })
    expect(await models.may(RINA, 'look')).toBeNull()
    held.open()
    expect((await run).text).toBe('all of it')
  })

  it('is two pictures or recordings at a time, beside four answers', async () => {
    const set = await start({ settings: { who: 'everyone', uses: { answer: useOf('claude'), look: useOf('gemini'), listen: null } } })
    silent(set)
    const all = [OWNER, OWNER, RINA, RINA].map((caller) => failing(set.models.run(running({ caller }))))
    all.push(...[OWNER, OWNER].map((caller) => failing(set.models.run(running({ caller, use: 'look' })))))
    await set.model.until('answer', 6)
    for (const about of /** @type {const} */ ([{ use: 'answer' }, { use: 'look' }])) {
      expect(await failing(set.models.run(running({ ...about })))).toMatchObject({ status: 429, headers: { 'retry-after': '5' }, more: {} })
    }
    set.models.stop()
    for (const one of all) expect(await one).toMatchObject({ why: 'stopped' })
    set.model.always('answer', 'again')
    expect((await set.models.run(running())).text).toBe('again')
  })

  it('is refused once the server stops, and what was used is written down', async () => {
    let stops = false
    const refuseChange = () => {
      if (stops) throw new Refusal(503, 'stopping')
    }
    const { models, useFile } = await start({ refuseChange })
    await models.run(running())
    stops = true
    await models.close()
    expect(Object.values((await readJson(useFile)).days)).toHaveLength(1)
    expect(await failing(models.run(running()))).toMatchObject({ status: 503 })
  })

  it('does not begin when the server stops while it is being looked at whether it may', async () => {
    let stops = false
    const { model, models } = await start({
      refuseChange: () => {
        if (stops) throw new Refusal(503, 'stopping')
      },
      now: () => {
        stops = true
        return NOON
      },
    })
    expect(await failing(models.run(running()))).toMatchObject({ status: 503 })
    expect(model.requests).toEqual([])
  })
})

/* ------------------------------------------------------------ the settings and their file */

describe('the settings', () => {
  it('are all kept when they are changed at once, and are for nobody else to read', async () => {
    const { post, file, put } = await start()
    await put({ later: { version: 'of a newer one' } })
    const all = await Promise.all([{ who: 'everyone' }, { keep: ['Pay', '/Work/', 'pay'] }, { limit: 5000 }, { hours: null }, { uses: { look: { connection: IDS.gemini, model: NAMED.gemini } } }].map((one) => post('/api/models', one)))
    expect(all.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200])
    expect(await readJson(file)).toMatchObject({
      who: 'everyone', keep: ['Pay', 'Work'], limit: 5000, hours: null, later: { version: 'of a newer one' },
      uses: { answer: useOf('claude'), look: useOf('gemini'), listen: null },
    })
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it('stay as they were when the disk is full, and the owner is told', async () => {
    const { post, file, me } = await start()
    const before = await readFile(file, 'utf8')
    disk.refuses = 'models.json'
    expect(await post('/api/models', { who: 'everyone' })).toEqual({ status: 500, error: 'The settings were not kept: ENOSPC.' })
    expect(await post('/api/models/connections', { kind: 'claude', key: MODEL_KEYS.claude })).toEqual({ status: 500, error: 'The settings were not kept: ENOSPC.' })
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(await (await me.call('/api/models')).json()).toMatchObject({ who: 'owner' })
  })

  it('are changed by nobody who is not the owner any more by then', async () => {
    let is = OWNER
    const { post, file } = await start({ asOfNow: async () => is })
    const before = await readFile(file, 'utf8')
    is = RINA
    const refused = { status: 403, error: 'Only the owner of this server can connect AI models.' }
    expect(await post('/api/models', { who: 'everyone' })).toEqual(refused)
    expect(await post('/api/models/connections', { kind: 'claude', key: MODEL_KEYS.claude })).toEqual(refused)
    expect(await post(`/api/models/connections/${IDS.claude}`, { name: 'Mine' })).toEqual(refused)
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('forget what was allowed for another PC once it is another one, or another address', async () => {
    let leads = ['127.0.0.1']
    const set = await start({ lookUp: async () => leads }, null)
    await set.put(byName(set.model, { keptTo: { ip: '192.168.250.9', model: NAMED.own } }))
    const allowed = async () => (await readJson(set.file)).connections[3].keptTo
    set.model.always('answer', 'here')
    await set.models.run(running())
    expect(await until(async () => (await allowed()) === null)).toBe(true)
    // A key is for the program it was given to.
    await set.put(byName(set.model, { keptTo: { ip: '192.168.250.9', model: NAMED.own } }))
    set.model.keys.own = null
    expect((await set.post(`/api/models/connections/${IDS.own}`, { address: `http://pc.local:${set.model.port}` })).status).toBe(200)
    expect((await readJson(set.file)).connections[3]).toMatchObject({ address: `http://pc.local:${set.model.port}`, key: null, keptTo: null })
    expect(set.model.requests.at(-1)?.headers).not.toHaveProperty('authorization')
    leads = ['8.8.8.8']
    expect(await set.post(`/api/models/connections/${IDS.own}`, { address: `http://far.example:${set.model.port}` })).toMatchObject({ status: 400 })
  })

  it('ask a service for its list once in ten minutes, and a program at home each time', async () => {
    let time = NOON
    const { model, me } = await start({ now: () => time })
    const list = async (/** @type {string} */ id) => expect((await me.call(`/api/models/connections/${id}/models`)).status).toBe(200)
    await list(IDS.claude)
    time += 599_000
    await list(IDS.claude)
    expect(model.asked('list')).toHaveLength(1)
    time += 1000
    await list(IDS.claude)
    expect(model.asked('list')).toHaveLength(2)
    await list(IDS.own)
    await list(IDS.own)
    expect(model.asked('tags')).toHaveLength(2)
  })
})

describe('without a file', () => {
  it('there are no models, and no address for them', async () => {
    const models = createModels()
    const answered = await models.handle(/** @type {any} */ ({ method: 'GET' }), /** @type {any} */ ({}), new URL('http://x/api/models'), /** @type {any} */ ({}), OWNER, async () => OWNER)
    expect(answered).toBe(false)
    expect(await models.may(OWNER, 'answer')).toEqual({ status: 409, error: 'No AI model is turned on for answers.' })
    expect([await models.mayLeave('Plan.md', 'answer'), await models.about('answer')]).toEqual([false, null])
    expect([await listModels(null), await removeModels(null)]).toEqual(['No AI model is connected.', 'No AI model is connected.'])
    await models.close()
  })
})

describe('the commands', () => {
  const NONE = 'No AI model is connected.'
  const REMOVED = 'No AI model is connected any more. The keys were deleted from this computer. To make them worthless, delete them at the service too.'

  it('show no key, and take all of them away, also out of a file nobody can read', async () => {
    const { file } = await start()
    const said = await listModels(file)
    expect(said).toContain('Claude (claude), since 2026-12-01, with a key')
    expect(said).toContain(`answers: ${NAMED.claude} of Claude`)
    for (const key of Object.values(MODEL_KEYS)) expect(said).not.toContain(key)
    expect(await removeModels(file)).toBe(REMOVED)
    await expect(stat(file)).rejects.toThrow('ENOENT')
    expect([await listModels(file), await removeModels(file)]).toEqual([NONE, NONE])

    await writeFile(file, `{"connections":[{"key":"${MODEL_KEYS.claude}"`)
    await expect(listModels(file)).rejects.toThrow('The file models.json cannot be read')
    expect(await removeModels(file)).toBe(REMOVED)
    await expect(stat(file)).rejects.toThrow('ENOENT')
    await writeFile(file, '{"version":1,"connections":[]}')
    expect(await removeModels(file)).toBe(NONE)
  })

  it('write a name that would move the cursor or begin a line as what it is', async () => {
    const { file, put, said } = await start()
    await put({ connections: [{ ...said.connections[0], name: 'A\n\u001b[31mfake: line', added: '2026-12-01\nmore' }] })
    const listed = await listModels(file)
    // eslint-disable-next-line no-control-regex
    expect(listed).not.toMatch(/\u001b/)
    expect(listed.split('\n')).toHaveLength(8)
  })
})

describe('files with keys among the notes', () => {
  const refused = (/** @type {string} */ name) => `${name} must not lie in a notes folder, where others could read it. Choose another folder for the notes, or keep the accounts elsewhere with --accounts.`

  it('are refused, wherever a link leads', async () => {
    await mkdir(at('notes', 'pc'), { recursive: true })
    await mkdir(at('pc'))
    const vaults = [at('other'), at('notes')]
    await refuseAmongNotes([at('pc', 'models.json'), at('pc', 'models-use.json')], vaults)
    await refuseAmongNotes([at('notes-of-mine', 'models.json')], vaults)
    // Neither is there yet, and the folder may not be either.
    for (const among of [at('notes', 'models.json'), at('notes', 'pc', 'models.json'), at('notes', 'new', 'one', 'models.json'), at('pc', '..', 'notes', 'models.json')]) {
      await expect(refuseAmongNotes([at('pc', 'x'), among], vaults), among).rejects.toThrow(refused('models.json'))
    }
    if (process.platform === 'win32') return
    await symlink(at('notes', 'pc'), at('link'))
    await expect(refuseAmongNotes([at('link', 'models-use.json')], vaults)).rejects.toThrow(refused('models-use.json'))
    await symlink(at('pc'), at('vault'))
    await expect(refuseAmongNotes([at('pc', 'models.json')], [at('vault')])).rejects.toThrow(refused('models.json'))
  })

  it('are no trouble in a hidden folder, which no vault knows', async () => {
    await refuseAmongNotes([at('.spacelink', 'models.json'), at('Library', '.cache', 'models.json')], [home])
    await expect(refuseAmongNotes([at('spacelink', 'models.json')], [home])).rejects.toThrow(refused('models.json'))
  })
})

it('tells the log which service and why, and nothing else', async () => {
  const set = await start({ notes: { 'Plan.md': RUST } })
  for (const kind of KINDS) {
    await set.put({ uses: { answer: useOf(kind) } })
    set.model.always('answer', { status: 401, body: { error: { message: `why Rust? ${MODEL_KEYS[kind]} ${RUST}` } } })
    expect((await set.ask('Plan.md')).failed).toEqual({ why: 'key', error: sentenceFor('key', { kind, form: kind === 'own' ? 'here' : 'outside' }) })
  }
  expect(set.lines).toEqual([...['Claude', 'OpenAI', 'Gemini', 'an own program'].map((service) => `models: ${service} answered 401 (key)`)])
  expect(SERVICES.own).not.toBe('an own program')
})

/** What the owner is shown of what was used. @param {ReturnType<typeof createModels>} models @returns {Promise<any>} */
async function use(models) {
  let body = ''
  const response = /** @type {any} */ ({ headersSent: false, writeHead: () => {}, end: (/** @type {string} */ text) => void (body = text) })
  await models.handle(/** @type {any} */ ({ method: 'GET' }), response, new URL('http://x/api/models/use'), /** @type {any} */ ({}), OWNER, async () => OWNER)
  return JSON.parse(body)
}
