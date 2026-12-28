// @vitest-environment node
/**
 * What the server hands the history, seen from inside: what only shows with a
 * watch that is told what to think, or a listener that may not read everything.
 * How it looks to an app is in `history.test.mjs`.
 */
import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { connect } from 'node:net'
import { mkdir, mkdtemp, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { addAccount, createSession, setAccess } from './accounts.mjs'
import { createSyncServer, watchHandshakes } from './index.mjs'
import { createKeys } from './keys.mjs'

/**
 * What the search by meaning was told to let go of, and how often it was closed.
 * @type {{ forgotten: string[], closed: number }}
 */
const told = vi.hoisted(() => ({ forgotten: [], closed: 0 }))
vi.mock('./meaning.mjs', async (real) => {
  const actual = /** @type {typeof import('./meaning.mjs')} */ (await real())
  /** @param {Parameters<typeof actual.createMeaning>[0]} options */
  const createMeaning = (options) => {
    const meaning = actual.createMeaning(options)
    return {
      ...meaning,
      /** @param {import('./meaning.mjs').Context} context */
      forget: (context) => (told.forgotten.push(context.store.root), meaning.forget(context)),
      close: () => ((told.closed += 1), meaning.close()),
    }
  }
  return { ...actual, createMeaning }
})

const TOKEN = 'a token that is long enough for this'

/** @type {string} */
let home
/** @type {ReturnType<typeof createSyncServer>} */
let server
/** @type {import('node:http').Server} */
let listener
/** @type {AbortController} */
let watching
/** @type {string} */
let base

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'spacelink-index-'))
  await mkdir(join(home, 'Notes'))
  server = createSyncServer({ vault: join(home, 'Notes'), token: TOKEN, device: '0123abcd' })
  listener = createServer((request, response) => void server.handle(request, response))
  await new Promise((done) => listener.listen(0, '127.0.0.1', () => done(undefined)))
  base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (listener.address()).port}`
  watching = new AbortController()
})
afterEach(async () => {
  watching.abort()
  server.endStreams()
  listener.closeAllConnections()
  await new Promise((done) => listener.close(done))
  await server.closeHistory()
  await rm(home, { recursive: true, force: true })
})

/** @param {string} path @param {RequestInit} [init] */
const ask = (path, init = {}) => fetch(base + path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...init.headers } })
/** @param {string} path @param {string} body */
const save = (path, body) => ask(`/api/file?path=${path}`, { method: 'PUT', body, headers: { 'x-spacelink-actor': 'codex' } })
const entries = async (query = '') => (await (await ask(`/api/history${query}`)).json()).entries

/** @param {() => Promise<boolean>} is */
async function until(is, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((done) => setTimeout(done, 100))) if (await is()) return
  throw new Error('waited in vain')
}

it('tells of an entry by its name, and only a listener that may read it', async () => {
  /** @type {string[]} */
  const heard = []
  // As a test that stands in for a device does: nobody said what it may read.
  const standIn = /** @type {any} */ ({ writableEnded: false, destroyed: false, write: (/** @type {string} */ text) => heard.push(text) })
  server.listeners.add(standIn)
  const stream = await ask('/api/events')
  const reader = /** @type {ReadableStream<Uint8Array>} */ (stream.body).getReader()
  await save('Plan.md', 'one')
  await ask('/api/rename', { method: 'POST', body: '{"from":"Plan.md","to":"Later.md"}' })
  let text = ''
  while (!text.includes('"action":"rename"')) text += new TextDecoder().decode((await reader.read()).value)
  await reader.cancel()
  server.listeners.delete(standIn)

  const [renamed, made] = await entries()
  const events = text.split('\n\n').filter((event) => event.startsWith('event: history\n')).map((event) => JSON.parse(event.split('data: ')[1]))
  expect(events).toEqual([
    { id: made.id, action: 'create', path: 'Plan.md', actor: { kind: 'ai', id: 'codex', name: 'codex', via: 'app' } },
    { id: renamed.id, action: 'rename', path: 'Later.md', from: 'Plan.md', actor: { kind: 'person', id: 'owner', name: 'Owner', via: 'token' } },
  ])
  // The change itself comes first, in the words every app knows.
  expect(text.indexOf('data: {"type":"upsert"')).toBeLessThan(text.indexOf('event: history'))
  expect(heard.map((event) => JSON.parse(event.slice('data: '.length)).type)).toEqual(['upsert', 'rename'])
})

it('tells of a suggestion only those who may see it, and nothing to one that nobody said what it may read', async () => {
  const [vault, keysFile] = [join(home, 'Notes'), join(home, 'keys.json')]
  const keys = createKeys(keysFile)
  /** @param {'ai' | 'person'} kind @param {string} name @param {import('./access.mjs').Rule[]} access */
  const make = async (kind, name, access) => (await keys.add({ kind, name, vault, access })).token
  /** @type {import('./access.mjs').Rule[]} */
  const asks = [{ folder: '', access: 'propose' }]
  const callers = {
    me: TOKEN,
    ai: await make('ai', 'Helper', asks),
    other: await make('ai', 'Other', asks),
    rina: await make('person', 'Rina', [{ folder: 'Work', access: 'none' }]),
  }
  const theirs = createSyncServer({ vault, token: TOKEN, keysFile, device: '0123abcd', recordOutside: false })
  listener.removeAllListeners('request')
  listener.on('request', (request, response) => void theirs.handle(request, response))
  /** @type {string[]} */
  const heard = []
  const standIn = /** @type {any} */ ({ writableEnded: false, destroyed: false, write: (/** @type {string} */ text) => heard.push(text) })
  theirs.listeners.add(standIn)
  const as = (/** @type {string} */ key) => ({ authorization: `Bearer ${key}` })
  /** @type {Record<string, any[]>} */
  const told = {}
  const streams = await Promise.all(Object.entries(callers).map(async ([name, key]) => {
    const { body } = await ask('/api/events', { headers: as(key) })
    const reader = /** @type {ReadableStream<Uint8Array>} */ (body).getReader()
    let text = ''
    const all = (async () => {
      while (!text.includes('"Last.md"')) text += new TextDecoder().decode((await reader.read()).value)
      told[name] = text.split('\n\n').filter((event) => event.startsWith('event: proposal\n')).map((event) => JSON.parse(event.split('data: ')[1]))
      await reader.cancel()
    })()
    return { all }
  }))
  try {
    const sent = await ask('/api/file?path=Work/Plan.md', { method: 'PUT', body: 'text', headers: as(callers.ai) })
    const { error, proposal } = await sent.json()
    expect([sent.status, error]).toEqual([423, `"Work/Plan.md" was not changed. The change is waiting for the user's approval.`])
    expect(proposal).toEqual({ id: proposal.id, action: 'create', path: 'Work/Plan.md' })
    // The same again is no news.
    await ask('/api/file?path=Work/Plan.md', { method: 'PUT', body: 'text', headers: as(callers.ai) })
    const accept = await ask('/api/file?path=Work/Plan.md', { method: 'PUT', body: 'text', headers: { 'if-match': '""', 'x-spacelink-proposal': proposal.id } })
    expect([accept.status, (await accept.json()).changed]).toEqual([200, true])
    await ask('/api/file?path=Last.md', { method: 'PUT', body: 'text' })
    await Promise.all(streams.map(({ all }) => all))
    const both = [{ id: proposal.id, path: 'Work/Plan.md', state: 'waiting' }, { id: proposal.id, path: 'Work/Plan.md', state: 'settled' }]
    expect(told).toEqual({ me: both, ai: both, other: [], rina: [] })
    expect(heard.map((event) => JSON.parse(event.slice('data: '.length)).path)).toEqual(['Work/Plan.md', 'Last.md'])
  } finally {
    theirs.listeners.delete(standIn)
    theirs.endStreams()
    await theirs.closeHistory()
  }
})

it('says nothing of a note that is hidden now under the name it had, and names no task that is', async () => {
  const [vault, keysFile] = [join(home, 'Notes'), join(home, 'keys.json')]
  const { token } = await createKeys(keysFile).add({
    kind: 'person', name: 'Rina', vault, access: [{ folder: '', access: 'write' }, { folder: 'Hidden', access: 'none' }],
  })
  const theirs = createSyncServer({ vault, token: TOKEN, keysFile, device: '0123abcd', recordOutside: false })
  listener.removeAllListeners('request')
  listener.on('request', (request, response) => void theirs.handle(request, response))
  const rina = { authorization: `Bearer ${token}` }
  try {
    await save('Plan.md', 'one')
    await ask('/api/file?path=Open.md', { method: 'PUT', body: 'x', headers: { 'x-spacelink-actor': 'codex', 'x-spacelink-why': 'Asked%20for.', 'x-spacelink-task': 'Plan.md' } })
    const [open, made] = await entries()
    expect(open).toMatchObject({ why: 'Asked for.', task: 'Plan.md' })
    const text = `/api/history/text?id=${made.id}&side=after`
    expect((await ask(text, { headers: rina })).status).toBe(200)
    await ask('/api/rename', { method: 'POST', body: '{"from":"Plan.md","to":"Hidden/Plan.md"}' })
    const seen = await (await ask('/api/history', { headers: rina })).json()
    expect(seen.entries).toEqual([{ ...open, task: undefined }])
    const refused = await ask(text, { headers: rina })
    expect([refused.status, (await refused.json()).error]).toEqual([404, 'There is no such change.'])
    // Nor is it told how much there was of it, as its history is erased.
    const forget = await ask('/api/history/forget', { method: 'POST', headers: rina, body: '{"path":"Plan.md"}' })
    expect(await forget.json()).toEqual({ path: 'Plan.md', forgotten: 0 })
  } finally {
    theirs.endStreams()
    await theirs.closeHistory()
  }
})

it('tells the owner alone that another PC has an older program', async () => {
  const [vault, keysFile] = [join(home, 'Notes'), join(home, 'keys.json')]
  const keys = createKeys(keysFile)
  const everything = [{ folder: '', access: /** @type {const} */ ('write') }]
  const rina = (await keys.add({ kind: 'person', name: 'Rina', vault, access: everything })).token
  const helper = (await keys.add({ kind: 'ai', name: 'Helper', vault, access: everything })).token
  const theirs = createSyncServer({ vault, token: TOKEN, keysFile, device: '0123abcd', recordOutside: false })
  listener.removeAllListeners('request')
  listener.on('request', (request, response) => void theirs.handle(request, response))
  try {
    await save('Plan.md', 'one')
    const told = async (/** @type {Record<string, string>} */ headers = {}) => (await (await ask('/api/vault', { headers })).json()).history
    expect(await told()).toEqual({ working: true, days: 90 })
    await writeFile(join(vault, '.spacelink/history/known.0badcafe.json'), JSON.stringify({ v: 1, time: Date.now(), files: {} }))
    expect(await told()).toEqual({ working: true, days: 90, older: true })
    for (const headers of [{ authorization: `Bearer ${rina}` }, { authorization: `Bearer ${helper}` }, { 'x-spacelink-actor': 'codex' }]) {
      expect(await told(/** @type {any} */ (headers))).toEqual({ working: true, days: 90 })
    }
  } finally {
    theirs.endStreams()
    await theirs.closeHistory()
  }
})

it('goes by no second name of Windows, for those who may not change everything', async () => {
  const vault = join(home, 'Notes')
  const keysFile = join(home, 'keys.json')
  const keys = createKeys(keysFile)
  /** @param {string} name @param {import('./access.mjs').Rule[]} access */
  const make = async (name, access) => (await keys.add({ kind: name === 'Helper' ? 'ai' : 'person', name, vault, access })).token
  const callers = {
    free: await make('Free', []),
    reader: await make('Reader', [{ folder: 'Work', access: 'read' }]),
    rina: await make('Rina', [{ folder: 'Work', access: 'none' }]),
    helper: await make('Helper', [{ folder: '', access: 'write' }, { folder: 'Work', access: 'propose' }]),
  }
  // Files called so, where a disk has no other names: it is the server that says no.
  await mkdir(join(vault, 'WORK~1'))
  for (const path of ['WORK~1/Plan.md', 'Home.md::$DATA', 'Home.md']) await writeFile(join(vault, path), 'text')
  const windows = createSyncServer({ vault, token: TOKEN, keysFile, secondNames: true, device: '0123abcd', recordOutside: false })
  listener.removeAllListeners('request')
  listener.on('request', (request, response) => void windows.handle(request, response))

  /** @type {Record<string, Record<string, number[]>>} */
  const said = {}
  for (const [name, key] of Object.entries(callers)) {
    said[name] = {}
    for (const path of ['WORK~1/Plan.md', 'Home.md::$DATA', 'Home.md']) {
      const at = `/api/file?path=${encodeURIComponent(path)}`
      const headers = { authorization: `Bearer ${key}` }
      const rename = { method: 'POST', body: JSON.stringify({ from: path, to: 'New.md' }), headers }
      said[name][path] = [
        (await ask(at, { headers })).status,
        (await ask(at, { method: 'PUT', body: 'text', headers })).status,
        ...(name === 'free' ? [] : [(await ask('/api/rename', name === 'reader' && path === 'Home.md' ? { ...rename, body: '{"from":"Home.md","to":"NEW~1.md"}' } : rename)).status]),
      ]
    }
  }
  await windows.closeHistory()
  const all = { 'WORK~1/Plan.md': [200, 200], 'Home.md::$DATA': [200, 200], 'Home.md': [200, 200] }
  expect(said.free).toEqual(all)
  expect(said.reader).toEqual({ 'WORK~1/Plan.md': [200, 403, 403], 'Home.md::$DATA': [200, 403, 403], 'Home.md': [200, 200, 403] })
  // Not even a suggestion. (Rina has moved Home.md away before.)
  expect(said.helper).toEqual({ 'WORK~1/Plan.md': [200, 403, 403], 'Home.md::$DATA': [200, 403, 403], 'Home.md': [404, 200, 409] })
  expect(said.rina).toEqual({ 'WORK~1/Plan.md': [404, 403, 403], 'Home.md::$DATA': [404, 403, 403], 'Home.md': [200, 200, 200] })
})

it('leaves nothing hanging on a device that it waits for', async () => {
  const vault = join(home, 'Notes')
  await Promise.all(Array.from({ length: 60 }, (_, count) => writeFile(join(vault, `${count}.md`), 'x'.repeat(200_000))))
  /** @type {string[]} */
  const warned = []
  const warning = (/** @type {Error} */ { name, message }) => void warned.push(`${name}: ${message}`)
  process.on('warning', warning)
  try {
    const lines = (await (await ask('/api/bundle')).text()).trim().split('\n')
    expect(lines).toHaveLength(62)
    await new Promise((done) => setImmediate(done))
  } finally {
    process.off('warning', warning)
  }
  expect(warned).toEqual([])
})

it('reads the rules of an account that were given in the moment it was last read', async () => {
  const vault = join(home, 'Notes')
  const file = join(home, 'accounts.json')
  await mkdir(join(vault, 'Private'))
  for (const path of ['Home.md', 'Private/Diary.md']) await writeFile(join(vault, path), 'text')
  const account = await addAccount({ file, email: 'you@example.com', password: 'a good password', vault })
  const { token } = /** @type {any} */ (await createSession({ file, account, device: 'Phone' }))
  // A disk that counts in whole seconds, or two seconds, tells both alike.
  const at = new Date(1_700_000_000_000)
  await utimes(file, at, at)
  const theirs = createSyncServer({ vault, token: null, accountsFile: file, device: '0123abcd', recordOutside: false })
  listener.removeAllListeners('request')
  listener.on('request', (request, response) => void theirs.handle(request, response))
  const seen = async () => (await (await ask('/api/files', { headers: { authorization: `Bearer ${token}` } })).json()).files?.map((/** @type {any} */ { path }) => path)
  try {
    expect(await seen()).toEqual(['Home.md', 'Private/Diary.md'])
    await setAccess({ file, email: 'you@example.com', access: [{ folder: '', access: 'write' }, { folder: 'Private', access: 'none' }] })
    await utimes(file, at, at)
    expect(await seen()).toEqual(['Home.md'])
  } finally {
    await theirs.closeHistory()
  }
})

it.skipIf(process.platform === 'win32')('lets go of the index of a vault that became one with another, and of all when it stops', async () => {
  // Two accounts on one folder that is not there yet, so nobody can tell.
  const [folder, link] = [join(home, 'Drive'), join(home, 'Link')]
  await symlink(folder, link)
  const file = join(home, 'accounts.json')
  /** @type {string[]} */
  const tokens = []
  for (const [email, vault] of [['one@example.com', folder], ['two@example.com', link]]) {
    const account = await addAccount({ file, email, password: 'a good password', vault })
    tokens.push(/** @type {any} */ (await createSession({ file, account, device: 'Phone' })).token)
  }
  const theirs = createSyncServer({ vault: join(home, 'Notes'), token: TOKEN, accountsFile: file, device: '0123abcd', recordOutside: false })
  listener.removeAllListeners('request')
  listener.on('request', (request, response) => void theirs.handle(request, response))
  const states = () => Promise.all(tokens.map(async (token) => (await ask('/api/meaning', { headers: { authorization: `Bearer ${token}` } })).status))
  try {
    await states()
    told.forgotten.length = 0
    await mkdir(folder)
    expect(await states()).toEqual([200, 200])
    expect([folder, link]).toContain(told.forgotten[0])
    expect(new Set(told.forgotten).size).toBe(1)
    const before = told.closed
    await theirs.beginStopping()
    expect(told.closed).toBe(before + 1)
  } finally {
    await theirs.closeHistory()
  }
})

it('takes an empty folder in the place of the vault for no deletion of its notes', { timeout: 40_000 }, async () => {
  const [vault, away] = [join(home, 'Notes'), join(home, 'Away')]
  for (const name of ['One.md', 'Two.md']) await writeFile(join(vault, name), name)
  server.startWatching(watching.signal)
  await until(async () => (await readdir(join(vault, '.spacelink', 'history')).catch(() => [])).includes('known.0123abcd.json'))
  // What is left where a drive was mounted.
  await rename(vault, away)
  await mkdir(vault)
  await until(async () => (await ask('/api/files')).status === 200 && (await (await ask('/api/files')).json()).files.length === 0)
  await new Promise((done) => setTimeout(done, 8_000))
  expect(await entries()).toEqual([])
  // And back: still nothing has happened to them.
  await rm(vault, { recursive: true })
  await rename(away, vault)
  await new Promise((done) => setTimeout(done, 8_000))
  expect(await entries()).toEqual([])
})

it('hangs up on whoever has connected and not yet said a word of TLS', async () => {
  const listener = createSecureServer({}, () => {})
  const hangUp = watchHandshakes(listener)
  await new Promise((done) => listener.listen(0, '127.0.0.1', () => done(undefined)))
  const { port } = /** @type {import('node:net').AddressInfo} */ (listener.address())
  const accepted = new Promise((done) => listener.once('connection', done))
  const silent = connect(port, '127.0.0.1')
  await accepted
  const hungUp = new Promise((done) => silent.once('close', () => done('hung up')))
  const closed = new Promise((done) => listener.close(done))
  listener.closeAllConnections()
  hangUp()
  await closed
  expect(await hungUp).toBe('hung up')
})
