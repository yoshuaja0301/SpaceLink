// @vitest-environment node
/**
 * What the server hands the history, seen from inside: what only shows with a
 * watch that is told what to think, or a listener that may not read everything.
 * How it looks to an app is in `history.test.mjs`.
 */
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { createSyncServer } from './index.mjs'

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
