// @vitest-environment node
/**
 * What the server says about the app's own page: no other website may show it
 * in a frame, and it is a page also at an address the server does not know.
 *
 * Always against a program, `node server/index.mjs` or the one that
 * `SPACELINK_SERVER_CMD` names, since what it logs is looked at as well.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { exitOf, readReady, spawnServer } from './testing/serverUnderTest.mjs'

const TOKEN = 'f'.repeat(43)
const PAGE = '<!doctype html><title>SpaceLink</title>'
const HTML = 'text/html; charset=utf-8'
/** A word that is in nothing but what is shared. */
const SHARED = 'zebra-in-the-share-sheet'

/** @type {string} */
let folder
/** @type {string} */
let base
/** @type {number} */
let port
/** @type {import('node:child_process').ChildProcess} */
let child
/** @type {() => string} */
let logged

const at = (/** @type {string} */ name) => join(folder, name)

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'spacelink-framing-'))
  for (const name of ['home', 'vault', 'dist/assets']) await mkdir(at(name), { recursive: true })
  await writeFile(at('vault/Home.md'), '# Home\n')
  await writeFile(at('vault/page.html'), '<p>a page that is kept as a file</p>')
  await writeFile(at('dist/index.html'), PAGE)
  await writeFile(at('dist/about.html'), '<p>about</p>')
  await writeFile(at('dist/sw.js'), 'self.x = 1')
  await writeFile(at('dist/manifest.webmanifest'), '{}')
  await writeFile(at('dist/assets/app-abc.js'), 'app()')
  child = spawnServer(
    ['--vault', at('vault'), '--port', '0', '--host', '127.0.0.1', '--token', TOKEN, '--print-ready', '--accounts', '', '--dist', at('dist')],
    { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HOME: at('home'), USERPROFILE: at('home') } },
  )
  const { ready, stdout, stderr } = await readReady(child)
  logged = () => stdout() + stderr()
  port = ready.port
  base = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  child.stdin?.end()
  await exitOf(child)
  await rm(folder, { recursive: true, force: true })
})

const call = (/** @type {string} */ path, /** @type {RequestInit} */ init = {}) =>
  fetch(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...init.headers } })

/** The three headers, and what it is and how long it is kept. @param {Response} response */
const headersOf = ({ headers }) => ({
  policy: headers.get('content-security-policy'),
  frame: headers.get('x-frame-options'),
  opener: headers.get('cross-origin-opener-policy'),
  type: headers.get('content-type'),
  kept: headers.get('cache-control'),
})

/** The page may run its own files and nothing else: no script inside a page, no plug-in, no other base for its addresses. */
const POLICY = "frame-ancestors 'self'; script-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'"
const THE_PAGE = { policy: POLICY, frame: 'SAMEORIGIN', opener: 'same-origin', type: HTML, kept: 'no-cache' }

/** Every file below `directory`, with what is in it. @returns {Promise<Map<string, string>>} */
async function filesIn(/** @type {string} */ directory) {
  const found = new Map()
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    found.set(path, await readFile(path, 'latin1'))
  }
  return found
}

describe("the app's own page", () => {
  it.each(['/', '/index.html', '//', '/?a=1', '/index%2Ehtml'])('may be shown in a frame by itself only: %s', async (path) => {
    const response = await fetch(`${base}${path}`)
    expect(response.status).toBe(200)
    expect(headersOf(response)).toEqual(THE_PAGE)
    expect(await response.text()).toBe(PAGE)
  })

  it('says so at another page of the app, and to who asks for the headers alone', async () => {
    expect(headersOf(await fetch(`${base}/about.html`))).toEqual(THE_PAGE)
    const head = await fetch(`${base}/`, { method: 'HEAD' })
    expect(headersOf(head)).toEqual(THE_PAGE)
    expect(await head.text()).toBe('')
  })

  it.each(['/share', '/some/route', '/missing.js', '/assets/gone.js', '/assets', '/Notes/Plan.md', '/photo.png'])(
    'is a page also at an address nobody knows: %s',
    async (path) => {
      const response = await fetch(`${base}${path}`)
      expect(response.status).toBe(200)
      expect(headersOf(response)).toEqual(THE_PAGE)
      expect(await response.text()).toBe(PAGE)
    },
  )

  it('keeps the three headers beside those for another origin', async () => {
    const response = await fetch(`${base}/`, { headers: { origin: 'https://example.org' } })
    expect(headersOf(response)).toEqual(THE_PAGE)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://example.org')
  })
})

describe('everything that is no page', () => {
  it('has no such headers, and is kept only when its name changes with it', async () => {
    const none = { policy: null, frame: null, opener: null }
    const script = 'text/javascript; charset=utf-8'
    const forever = 'public, max-age=31536000, immutable'
    expect(headersOf(await fetch(`${base}/assets/app-abc.js`))).toEqual({ ...none, type: script, kept: forever })
    expect(headersOf(await fetch(`${base}/sw.js`))).toEqual({ ...none, type: script, kept: 'no-cache' })
    const manifest = { ...none, type: 'application/manifest+json', kept: 'no-cache' }
    expect(headersOf(await fetch(`${base}/manifest.webmanifest`))).toEqual(manifest)
    expect(headersOf(await fetch(`${base}/%ZZ`))).toMatchObject(none)
  })

  it.each(['/api/health', '/api/vault', '/api/files', '/api/bundle', '/api/file?path=Home.md', '/api/file?path=page.html', '/api/none'])(
    'has none on the API: %s',
    async (path) => {
      const answer = await call(path)
      expect(answer.status).toBeLessThan(500)
      expect(headersOf(answer)).toMatchObject({ policy: null, frame: null, opener: null })
      await answer.arrayBuffer()
      const refused = await fetch(`${base}${path}`)
      expect(headersOf(refused)).toMatchObject({ policy: null, frame: null, opener: null })
      await refused.arrayBuffer()
    },
  )
})

describe('what a share sheet posts', () => {
  /** As a browser sends the form of `share_target`. */
  const form = (/** @type {string} */ text) => {
    const data = new FormData()
    data.set('title', SHARED)
    data.set('text', text)
    data.set('url', `https://example.org/${SHARED}`)
    return data
  }

  it('gets the app, and is kept nowhere: not in the notes, not beside them, not in the log', async () => {
    const before = await filesIn(at('vault'))
    for (const init of [
      { method: 'POST', body: form(SHARED) },
      { method: 'POST', body: form(SHARED), headers: { origin: 'https://example.org' } },
      { method: 'POST', body: new URLSearchParams({ text: SHARED }) },
      { method: 'PUT', body: SHARED },
      { method: 'POST' },
    ]) {
      const response = await fetch(`${base}/share`, init)
      expect(response.status).toBe(200)
      expect(headersOf(response)).toEqual(THE_PAGE)
      expect(await response.text()).toBe(PAGE)
    }
    expect(await (await call('/api/file?path=Home.md')).text()).toBe('# Home\n')
    expect([...(await filesIn(at('vault'))).keys()].filter((path) => !path.includes('.spacelink'))).toEqual(
      [...before.keys()].filter((path) => !path.includes('.spacelink')),
    )
    for (const [path, content] of await filesIn(folder)) expect(content, path).not.toContain(SHARED)
    expect(logged()).not.toContain(SHARED)
  })

  it('gets it for a long text as well, though nobody reads that', async () => {
    const response = await fetch(`${base}/share`, { method: 'POST', body: form(SHARED.repeat(200_000)) })
    expect(headersOf(response)).toEqual(THE_PAGE)
    expect(await response.text()).toBe(PAGE)
    expect(logged()).not.toContain(SHARED)
  })

  it('lets the next request on the same connection through', async () => {
    const socket = connect(port, '127.0.0.1')
    let heard = ''
    socket.on('data', (data) => (heard += data))
    const body = `text=${SHARED}`
    const post = `POST /share HTTP/1.1\r\nhost: a\r\ncontent-type: application/x-www-form-urlencoded\r\ncontent-length: ${body.length}\r\n\r\n${body}`
    socket.write(`${post}GET /api/health HTTP/1.1\r\nhost: a\r\nconnection: close\r\n\r\n`)
    await new Promise((done) => socket.once('close', done))
    expect(heard.match(/HTTP\/1\.1 200/g)).toHaveLength(2)
    expect(heard).toContain('"service":"spacelink"')
  })
})
