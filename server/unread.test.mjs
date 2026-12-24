// @vitest-environment node
/**
 * A request that is refused before its body was read still gets its answer.
 *
 * A browser sends all of a save before it looks for the answer. When the server
 * let go of the connection meanwhile, the app saw no answer at all, and took a
 * sign-in that no longer holds for being offline.
 *
 * Always against a program, `node server/index.mjs` or the one that
 * `SPACELINK_SERVER_CMD` names.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { exitOf, readReady, runCli, spawnServer } from './testing/serverUnderTest.mjs'

const TOKEN = 'u'.repeat(43)
const LARGE = 5 * 1024 * 1024

/** @type {string} */
let folder
/** @type {number} */
let port
/** @type {import('node:child_process').ChildProcess} */
let child
/** The key of somebody who may only read. @type {string} */
let reader

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'spacelink-unread-'))
  await mkdir(join(folder, 'vault'))
  await mkdir(join(folder, 'dist'))
  await writeFile(join(folder, 'vault/Home.md'), '# Home\n')
  await writeFile(join(folder, 'dist/index.html'), '<!doctype html><title>SpaceLink</title>')
  const where = ['--vault', join(folder, 'vault'), '--accounts', join(folder, 'accounts.json'), '--keys', join(folder, 'keys.json')]
  const { out } = await runCli([...where, '--add-person', 'Rina', '--access', 'read'])
  reader = /\bslk_[\w-]{43}(?![\w-])/.exec(out)?.[0] ?? ''
  child = spawnServer([...where, '--port', '0', '--host', '127.0.0.1', '--token', TOKEN, '--print-ready', '--dist', join(folder, 'dist')], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  port = (await readReady(child)).ready.port
})

afterAll(async () => {
  child.stdin?.end()
  await exitOf(child)
  await rm(folder, { recursive: true, force: true })
})

const wait = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms))

/**
 * Send a request as a browser does: all of it, and only then look for the
 * answer. `pause`: how long to wait after each part of the body, as a slow line does.
 *
 * @param {string} line method and address
 * @param {string} token
 * @param {{ size?: number, chunked?: boolean, pause?: number, part?: number }} [how]
 */
async function sendAll(line, token, { size = LARGE, chunked = false, pause = 0, part = 64 * 1024 } = {}) {
  const socket = connect(port, '127.0.0.1')
  socket.pause()
  /** @type {NodeJS.ErrnoException | null} */
  let broken = null
  socket.on('error', (error) => (broken = error))
  await new Promise((done) => socket.once('connect', done))
  const write = (/** @type {string | Buffer} */ data) => new Promise((done) => socket.write(data, () => done(undefined)))
  const length = chunked ? 'transfer-encoding: chunked' : `content-length: ${size}`
  await write(`${line} HTTP/1.1\r\nhost: a\r\nauthorization: Bearer ${token}\r\ncontent-type: text/markdown\r\n${length}\r\n\r\n`)
  for (let sent = 0; sent < size && !broken; sent += part) {
    const piece = Buffer.alloc(Math.min(part, size - sent), 'x')
    await write(chunked ? Buffer.concat([Buffer.from(`${piece.length.toString(16)}\r\n`), piece, Buffer.from('\r\n')]) : piece)
    if (pause > 0) await wait(pause)
  }
  if (chunked && !broken) await write('0\r\n\r\n')
  let heard = ''
  socket.setEncoding('utf8')
  socket.on('data', (data) => (heard += data))
  socket.resume()
  const deadline = Date.now() + 5000
  while (!/\r\n\r\n[^]*\}/.test(heard) && !broken && !socket.destroyed && Date.now() < deadline) await wait(10)
  socket.destroy()
  return { broken: /** @type {NodeJS.ErrnoException | null} */ (broken)?.code ?? null, status: Number(/^HTTP\/1\.1 (\d+)/.exec(heard)?.[1]), heard }
}

/** @type {[string, string, () => string, number][]} */
const REFUSED = [
  ['a save with a key that no longer holds', 'PUT /api/file?path=Home.md', () => 'x'.repeat(43), 401],
  ['a save of somebody who may only read', 'PUT /api/file?path=Home.md', () => reader, 403],
  ['a save to an address outside the vault', 'PUT /api/file?path=..%2FHome.md', () => TOKEN, 400],
  ['a save without an address', 'PUT /api/file', () => TOKEN, 400],
  ['an address nobody knows', 'POST /api/none', () => TOKEN, 404],
  ['an address nobody knows, without a key', 'POST /api/none', () => '', 401],
  ['a method that is not there', 'PATCH /api/file?path=Home.md', () => TOKEN, 404],
  ['a sign-in that is far too long', 'POST /api/auth/login', () => '', 413],
  ['a change to the search that somebody may not make', 'POST /api/meaning', () => reader, 403],
  ['a suggestion that is settled without a word of sense', 'POST /api/proposals/settle', () => TOKEN, 400],
]

describe('a large body that is refused', () => {
  it.each(REFUSED)('gets its answer: %s', async (_, line, token, status) => {
    // Whether it breaks was a matter of luck before.
    for (let count = 0; count < 5; count += 1) {
      const answer = await sendAll(line, token())
      expect({ broken: answer.broken, status: answer.status }).toEqual({ broken: null, status })
      expect(answer.heard).toContain('"error"')
    }
  })

  it('gets it when its length was not told', async () => {
    const answer = await sendAll('PUT /api/file?path=Home.md', 'x'.repeat(43), { chunked: true })
    expect({ broken: answer.broken, status: answer.status }).toEqual({ broken: null, status: 401 })
  })

  it('gets it over a slow line', async () => {
    const answer = await sendAll('PUT /api/file?path=Home.md', 'x'.repeat(43), { size: 1024 * 1024, part: 16 * 1024, pause: 80 })
    expect({ broken: answer.broken, status: answer.status }).toEqual({ broken: null, status: 401 })
  }, 20_000)

  it('gets it for the health of the server and for signing out as well', async () => {
    for (const line of ['POST /api/health', 'POST /api/auth/logout']) {
      const answer = await sendAll(line, 'x'.repeat(43))
      expect({ line, broken: answer.broken }).toEqual({ line, broken: null })
      expect(answer.status).toBeLessThan(500)
    }
  })

  it('leaves the server and the note as they were', async () => {
    const kept = await fetch(`http://127.0.0.1:${port}/api/file?path=Home.md`, { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(await kept.text()).toBe('# Home\n')
  })
})

describe('a small body that is refused', () => {
  it('keeps the connection for the next request', async () => {
    const socket = connect(port, '127.0.0.1')
    let heard = ''
    socket.on('data', (data) => (heard += data))
    socket.write(`PUT /api/file?path=Home.md HTTP/1.1\r\nhost: a\r\nauthorization: Bearer ${'x'.repeat(43)}\r\ncontent-length: 5\r\n\r\n`)
    await wait(20)
    socket.write('hello')
    const deadline = Date.now() + 5000
    while (!heard.includes('A valid access token') && Date.now() < deadline) await wait(10)
    socket.write('GET /api/health HTTP/1.1\r\nhost: a\r\nconnection: close\r\n\r\n')
    await new Promise((done) => socket.once('close', done))
    expect(heard).toMatch(/^HTTP\/1\.1 401/)
    expect(heard).toContain('"service":"spacelink"')
  })
})
