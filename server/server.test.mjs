// @vitest-environment node
/**
 * The sync server, exercised over real HTTP against a real folder.
 *
 * Nothing here is mocked: a temporary directory stands in for the vault, the
 * server listens on a real port, and every assertion about what is on disk is
 * read straight back with `fs`.
 *
 * The server comes from `testing/serverUnderTest.mjs`: the one in this
 * repository, built in this process, unless `SPACELINK_SERVER_CMD` names
 * another program to run instead (`npm run test:server-black-box`). A test
 * that can only work in this process — it calls the store or the parser
 * directly, or reaches into the server's own objects — says so with
 * `itInProcess`, and is skipped against a program with that reason in its
 * name. Where what such a test checks can be seen from outside, a twin beside
 * it checks the same over HTTP or the command line, for both.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { createHash } from 'node:crypto'
import { chmod, chown, lstat, mkdtemp, mkdir, readdir, readFile, rename, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { accountForSession, addAccount, hashPassword, loadAccounts, saveAccounts, sessionId, verifyLogin } from './accounts.mjs'
import { createSyncServer, takeKeys } from './index.mjs'
import { VaultConflictError, VaultStore, hashOf } from './vaultStore.mjs'
import { as, keyFor } from './testing/accessUnderTest.mjs'
import { MODEL_KEYS, asked, settingsFor } from './testing/askUnderTest.mjs'
import { PERSON } from './testing/historyUnderTest.mjs'
import { startModel } from './testing/modelUnderTest.mjs'
import { generateToken, parseArgs, tokensMatch } from './config.mjs'
import { EXTERNAL, NODE_ENTRY, exitOf, followStream, openStream, readReady, runCli, serverCommand, spawnServer, startServer } from './testing/serverUnderTest.mjs'

const TOKEN = 'a'.repeat(43)

/**
 * A test that can only run against the server in this process. Against a
 * server program it is skipped, and the reason goes into its name so the
 * report says why rather than only that it did not run.
 *
 * @param {string} reason
 * @param {string} name
 * @param {(...args: any[]) => any} body
 * @param {number} [timeout]
 */
function itInProcess(reason, name, body, timeout) {
  it.skipIf(EXTERNAL)(EXTERNAL ? `${name} (in process only: ${reason})` : name, body, timeout)
}

/**
 * `itInProcess` for a whole block.
 *
 * @param {string} reason
 * @param {string} name
 * @param {() => void} body
 */
function describeInProcess(reason, name, body) {
  describe.skipIf(EXTERNAL)(EXTERNAL ? `${name} (in process only: ${reason})` : name, body)
}

/** @type {string} */
let vault
/** @type {import('./testing/serverUnderTest.mjs').RunningServer} */
let shared
/** @type {string} */
let base
/**
 * The server object, when the server runs in this process. Null against a
 * server program, and only the `itInProcess` tests read it.
 * @type {any}
 */
let sync
/** @type {any} */
let watcher

beforeAll(async () => {
  vault = await mkdtemp(join(tmpdir(), 'spacelink-server-'))
  shared = await startServer({ vault, token: TOKEN, distDir: join(vault, '__no_dist__') })
  base = shared.base
  sync = shared.inProcess
  watcher = shared.watcher
})

afterAll(async () => {
  await shared.stop()
  await rm(vault, { recursive: true, force: true })
})

beforeEach(async () => {
  for (const name of ['Home.md', 'Journal.md']) {
    await rm(join(vault, name), { force: true })
  }
  await rm(join(vault, 'Ideas'), { recursive: true, force: true })
  await writeFile(join(vault, 'Home.md'), '# Home\n\nSee [[Ideas/Seed]].\n')
  await mkdir(join(vault, 'Ideas'), { recursive: true })
  await writeFile(join(vault, 'Ideas/Seed.md'), '# Seed\n')
})

/**
 * @param {string} path
 * @param {RequestInit} [init]
 */
function call(path, init = {}) {
  return fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {}) },
  })
}

/** What a folder holds beside the history that is kept in it. @param {string} folder */
const notesIn = async (folder) => (await readdir(folder)).filter((name) => name !== '.spacelink')

const onDisk = (name) => readFile(join(vault, name), 'utf8')

describe('access control', () => {
  it('answers health without a token, and nothing else', async () => {
    const health = await fetch(`${base}/api/health`)
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ ok: true, service: 'spacelink' })

    const files = await fetch(`${base}/api/files`)
    expect(files.status).toBe(401)
    // The refusal must not describe the vault it is protecting.
    expect(JSON.stringify(await files.json())).not.toMatch(/Home|Ideas/)
  })

  it('rejects a wrong token, including one that is a prefix of the real one', async () => {
    for (const bad of ['', 'nope', TOKEN.slice(0, -1), `${TOKEN}x`]) {
      const response = await fetch(`${base}/api/files`, { headers: { authorization: `Bearer ${bad}` } })
      expect(response.status, `token ${JSON.stringify(bad)}`).toBe(401)
    }
  })

  itInProcess('calls tokensMatch directly', 'compares tokens without throwing on a length mismatch', () => {
    expect(tokensMatch('abc', 'abc')).toBe(true)
    expect(tokensMatch('abc', 'abcd')).toBe(false)
    expect(tokensMatch('abc', '')).toBe(false)
    // @ts-expect-error deliberately wrong types
    expect(tokensMatch(null, undefined)).toBe(false)
  })

  itInProcess('calls generateToken directly; the command-line test of a fresh home covers it', 'generates tokens with real entropy', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => generateToken()))
    expect(tokens.size).toBe(50)
    expect([...tokens][0].length).toBeGreaterThanOrEqual(43)
  })
})

describe('listing', () => {
  it('lists markdown and attachments, skipping dot-directories', async () => {
    await mkdir(join(vault, '.obsidian'), { recursive: true })
    await writeFile(join(vault, '.obsidian/workspace.md'), 'private')
    await mkdir(join(vault, 'node_modules'), { recursive: true })
    await writeFile(join(vault, 'node_modules/junk.md'), 'junk')
    await writeFile(join(vault, 'diagram.png'), Buffer.from([0x89, 0x50]))

    const { files } = await (await call('/api/files')).json()
    const paths = files.map((file) => file.path)
    expect(paths).toContain('Home.md')
    expect(paths).toContain('Ideas/Seed.md')
    expect(paths).toContain('diagram.png')
    expect(paths).not.toContain('.obsidian/workspace.md')
    expect(paths).not.toContain('node_modules/junk.md')
    expect(files.find((file) => file.path === 'diagram.png').isMarkdown).toBe(false)

    await rm(join(vault, 'diagram.png'), { force: true })
    await rm(join(vault, '.obsidian'), { recursive: true, force: true })
    await rm(join(vault, 'node_modules'), { recursive: true, force: true })
  })

  it('reports a hash that matches the bytes on disk', async () => {
    const { files } = await (await call('/api/files')).json()
    const entry = files.find((file) => file.path === 'Home.md')
    expect(entry.hash).toBe(hashOf(await readFile(join(vault, 'Home.md'))))
  })
})

describe('the whole vault in one response', () => {
  /** Read an NDJSON body into its records. */
  const records = async (response) =>
    (await response.text())
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))

  it('sends every note, with its text, in one request', async () => {
    const response = await call('/api/bundle')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toMatch(/ndjson/)

    const lines = await records(response)
    expect(lines[0]).toMatchObject({ type: 'head', notes: 2 })
    expect(lines.at(-1)).toEqual({ type: 'end' })

    const notes = lines.filter((line) => line.type === 'note')
    expect(notes.map((n) => n.path).sort()).toEqual(['Home.md', 'Ideas/Seed.md'])
    expect(notes.find((n) => n.path === 'Home.md').text).toBe(await onDisk('Home.md'))
    // The hash is the same one a listing reports, so a device can use the
    // bundle to prime its conditional writes.
    const listed = (await (await call('/api/files')).json()).files
    for (const note of notes) {
      expect(note.hash).toBe(listed.find((f) => f.path === note.path).hash)
    }
  })

  it('names attachments without shipping their bytes', async () => {
    await writeFile(join(vault, 'diagram.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const lines = await records(await call('/api/bundle'))

    const attachment = lines.find((line) => line.type === 'attachment')
    expect(attachment).toMatchObject({ path: 'diagram.png', isMarkdown: false })
    expect(attachment.text).toBeUndefined()
    expect(lines.some((line) => line.type === 'note' && line.path === 'diagram.png')).toBe(false)

    await rm(join(vault, 'diagram.png'), { force: true })
  })

  it('leaves out what the rest of the API leaves out', async () => {
    await mkdir(join(vault, '.obsidian'), { recursive: true })
    await writeFile(join(vault, '.obsidian/workspace.md'), 'private\n')
    await mkdir(join(vault, 'node_modules'), { recursive: true })
    await writeFile(join(vault, 'node_modules/junk.md'), 'junk\n')

    const body = await (await call('/api/bundle')).text()
    expect(body).not.toMatch(/obsidian|node_modules|private|junk/)

    await rm(join(vault, '.obsidian'), { recursive: true, force: true })
    await rm(join(vault, 'node_modules'), { recursive: true, force: true })
  })

  it('needs the token like everything else', async () => {
    expect((await fetch(`${base}/api/bundle`)).status).toBe(401)
  })
})

describe('hashes are not recomputed for files that did not change', () => {
  itInProcess('counts the reads of a VaultStore of its own', 'reads each file once across repeated listings', async () => {
    const store = new VaultStore(vault)
    const first = await store.list()
    expect(first.length).toBeGreaterThan(0)

    // Nothing has changed, so a second listing must not read a single byte.
    let reads = 0
    const realHashFor = store.hashFor.bind(store)
    store.hashFor = async (absolute, info) => {
      const before = store.hashes.get(absolute)
      const hash = await realHashFor(absolute, info)
      if (!before || before.hash !== hash || before.mtimeMs !== info.mtimeMs) reads += 1
      return hash
    }
    const second = await store.list()
    expect(second).toEqual(first)
    expect(reads).toBe(0)
  })

  it('notices a file that actually changed', async () => {
    // Through the server's own listing, so the hashes it remembers are the
    // ones being tested.
    const listed = async () => (await (await call('/api/files')).json()).files.find((f) => f.path === 'Home.md')
    const before = await listed()

    // A whole millisecond later, so the mtime genuinely differs.
    await new Promise((resolve) => setTimeout(resolve, 12))
    await writeFile(join(vault, 'Home.md'), '# Home\n\nrewritten by something else\n')

    const after = await listed()
    expect(after.hash).not.toBe(before.hash)
    expect(after.hash).toBe(hashOf(await onDisk('Home.md')))
  })

  itInProcess('reads the hash cache of a VaultStore of its own', 'forgets a file it removed, and moves the hash with a rename', async () => {
    const store = new VaultStore(vault)
    await store.list()
    const home = join(vault, 'Home.md')
    const hash = store.hashes.get(home).hash

    await store.rename('Home.md', 'Moved.md')
    expect(store.hashes.has(home)).toBe(false)
    expect(store.hashes.get(join(vault, 'Moved.md')).hash).toBe(hash)

    await store.remove('Moved.md')
    expect(store.hashes.has(join(vault, 'Moved.md'))).toBe(false)
  })
})

describe('reading and writing', () => {
  it('round-trips a file and tags it with its hash', async () => {
    const response = await call('/api/file?path=Home.md')
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toContain('# Home')
    expect(response.headers.get('etag')).toBe(`"${hashOf(body)}"`)
  })

  it('says a note is too large, and leaves the connection fit to use again', async () => {
    // 32 MB is the cap, and the server has a sentence for exceeding it. It was
    // never delivered: the connection was destroyed before the 413 could leave,
    // so a reader saving an enormous note saw a network error and no reason.
    //
    // Answering without hanging up opened the opposite hole: the megabytes the
    // server stopped reading stay queued on a keep-alive connection, and the
    // next request on it is parsed from those. Both halves are checked here
    // over one deliberate connection — one socket, kept alive — because that
    // is the only way the second failure shows at all.
    const { Agent, request: httpRequest } = await import('node:http')
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    /** Send one request over that single socket. */
    const overTheSameSocket = (path, options = {}, body = null) =>
      new Promise((done, fail) => {
        const sent = httpRequest(`${base}${path}`, { agent, headers: { authorization: `Bearer ${TOKEN}` }, ...options }, (answer) => {
          let text = ''
          answer.on('data', (chunk) => (text += String(chunk)))
          answer.on('end', () => done({ status: answer.statusCode, text }))
        })
        sent.on('error', fail)
        sent.end(body)
      })

    try {
      const refused = await overTheSameSocket('/api/file?path=TooBig.md', { method: 'PUT' }, 'x'.repeat(33 * 1024 * 1024))
      expect(refused.status).toBe(413)
      expect(JSON.parse(refused.text).error).toMatch(/too large to sync/i)

      // The next call. On a poisoned connection this hangs or resets.
      const after = await overTheSameSocket('/api/file?path=Home.md')
      expect(after.status, 'the refusal left the connection unusable').toBe(200)
      expect(after.text).toContain('# Home')
      // And nothing of the refused note was written.
      expect((await overTheSameSocket('/api/file?path=TooBig.md')).status).toBe(404)
    } finally {
      agent.destroy()
    }
  }, 60_000)

  it('writes to disk and announces the change', async () => {
    const response = await call('/api/file?path=Home.md', { method: 'PUT', body: '# Home\n\nEdited.\n' })
    expect(response.status).toBe(200)
    expect(await onDisk('Home.md')).toBe('# Home\n\nEdited.\n')
  })

  it('creates intermediate folders', async () => {
    const response = await call('/api/file?path=Deep/Down/Here.md', { method: 'PUT', body: '# Here\n' })
    expect(response.status).toBe(200)
    expect(await onDisk('Deep/Down/Here.md')).toBe('# Here\n')
    await rm(join(vault, 'Deep'), { recursive: true, force: true })
  })

  it('refuses a conditional write when the file changed underneath', async () => {
    const stale = hashOf('# Home\n\nSee [[Ideas/Seed]].\n')
    await writeFile(join(vault, 'Home.md'), '# Home\n\nChanged by another device.\n')

    const response = await call('/api/file?path=Home.md', {
      method: 'PUT',
      headers: { 'if-match': `"${stale}"` },
      body: '# Home\n\nMy version.\n',
    })
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body.currentHash).toBe(hashOf('# Home\n\nChanged by another device.\n'))
    // The other device's work is still there — nothing was overwritten.
    expect(await onDisk('Home.md')).toBe('# Home\n\nChanged by another device.\n')
  })

  it('accepts a conditional write when the hash still matches', async () => {
    const current = hashOf(await readFile(join(vault, 'Home.md')))
    const response = await call('/api/file?path=Home.md', {
      method: 'PUT',
      headers: { 'if-match': `"${current}"` },
      body: '# Home\n\nAgreed.\n',
    })
    expect(response.status).toBe(200)
    expect(await onDisk('Home.md')).toBe('# Home\n\nAgreed.\n')
  })

  it('supports create-only writes with If-Match: *', async () => {
    const created = await call('/api/file?path=Fresh.md', { method: 'PUT', headers: { 'if-match': '*' }, body: 'new' })
    expect(created.status).toBe(200)
    const again = await call('/api/file?path=Fresh.md', { method: 'PUT', headers: { 'if-match': '*' }, body: 'other' })
    expect(again.status).toBe(409)
    expect(await onDisk('Fresh.md')).toBe('new')
    await rm(join(vault, 'Fresh.md'), { force: true })
  })

  it('deletes and renames', async () => {
    const renamed = await call('/api/rename', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'Ideas/Seed.md', to: 'Ideas/Sprout.md' }),
    })
    expect(renamed.status).toBe(200)
    expect(await onDisk('Ideas/Sprout.md')).toBe('# Seed\n')

    const removed = await call('/api/file?path=Ideas/Sprout.md', { method: 'DELETE' })
    expect(removed.status).toBe(200)
    await expect(onDisk('Ideas/Sprout.md')).rejects.toThrow()
  })

  it('will not rename onto an existing file', async () => {
    const response = await call('/api/rename', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'Ideas/Seed.md', to: 'Home.md' }),
    })
    expect(response.status).toBe(409)
    expect(await onDisk('Home.md')).toContain('# Home')
  })

  it('404s for a file that is not there', async () => {
    expect((await call('/api/file?path=Nope.md')).status).toBe(404)
    expect((await call('/api/file?path=Nope.md', { method: 'DELETE' })).status).toBe(404)
  })
})

describe('a request can never leave the vault', () => {
  const escapes = [
    '../outside.md',
    '..%2Foutside.md',
    'Ideas/../../outside.md',
    '/etc/passwd',
    '//etc/passwd',
    'Ideas/./../../outside.md',
    '.obsidian/workspace.md',
    'node_modules/evil.md',
  ]

  it.each(escapes)('refuses %s', async (path) => {
    const read = await call(`/api/file?path=${encodeURIComponent(path)}`)
    expect([400, 404]).toContain(read.status)

    const write = await call(`/api/file?path=${encodeURIComponent(path)}`, { method: 'PUT', body: 'pwned' })
    expect([400, 404]).toContain(write.status)
  })

  it('leaves nothing behind outside the vault', async () => {
    await call('/api/file?path=..%2Fescaped.md', { method: 'PUT', body: 'pwned' })
    await expect(readFile(join(vault, '..', 'escaped.md'), 'utf8')).rejects.toThrow()
  })

  it('rejects a null byte and an empty path', async () => {
    expect((await call('/api/file?path=')).status).toBe(400)
    expect((await call(`/api/file?path=${encodeURIComponent('a\0b.md')}`)).status).toBe(400)
  })
})

describe('change events', () => {
  /**
   * Watch the event stream until one matches, or the wait runs out.
   *
   * Waiting for a *specific* event rather than a count keeps this honest under
   * load: `fs.watch` can take its time when the machine is busy, and a fixed
   * budget turns that into a failure that says nothing about the server.
   *
   * @param {(event: any) => boolean} matches
   * @param {() => Promise<void>} trigger
   */
  async function waitFor(matches, trigger, timeoutMs = 15_000) {
    const controller = new AbortController()
    const response = await call('/api/events', { signal: controller.signal })
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    /** @type {any[]} */
    const events = []
    let buffer = ''

    let found = false
    const pump = (async () => {
      while (!found) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        for (const chunk of buffer.split('\n\n')) {
          const line = chunk.trim()
          if (!line.startsWith('data: ')) continue
          const event = JSON.parse(line.slice(6))
          events.push(event)
          if (matches(event)) found = true
        }
        buffer = buffer.slice(buffer.lastIndexOf('\n\n') + 2)
      }
    })().catch(() => {})

    await new Promise((resolve) => setTimeout(resolve, 100))
    await trigger()
    await Promise.race([pump, new Promise((resolve) => setTimeout(resolve, timeoutMs))])
    controller.abort()
    return { found, events }
  }

  it('announces an API write to every connected device', async () => {
    const { found } = await waitFor(
      (event) => event.type === 'upsert' && event.path === 'Home.md',
      async () => {
        await call('/api/file?path=Home.md', { method: 'PUT', body: '# Home\n\nvia the api\n' })
      },
    )
    expect(found).toBe(true)
  })

  it('announces a file changed outside the app', async () => {
    const { found, events } = await waitFor(
      (event) => event.type === 'upsert' && event.path === 'Journal.md',
      async () => {
        await writeFile(join(vault, 'Journal.md'), '# Journal\n\nwritten by another editor\n')
      },
    )
    expect(found, `saw ${JSON.stringify(events)}`).toBe(true)
  })

  it('never announces the scratch file an atomic write moves into place', async () => {
    const { events } = await waitFor(
      (event) => event.type === 'upsert' && event.path === 'Home.md',
      async () => {
        await call('/api/file?path=Home.md', { method: 'PUT', body: '# Home\n\natomic\n' })
      },
    )
    expect(events.some((event) => String(event.path ?? '').includes('.spacelink-tmp-'))).toBe(false)
    expect(events.some((event) => String(event.path ?? '').endsWith('.tmp'))).toBe(false)
  })

  it('notices a note the server itself saved being deleted, and put back, outside the app', async () => {
    // Every save the server makes is an atomic replace; Node's emulated
    // recursive watch on Linux reports nothing more about a file after one.
    await call('/api/file?path=Home.md', { method: 'PUT', headers: { 'x-spacelink-client': 'device-a' }, body: '# Home\n\nsaved\n' })
    await new Promise((resolve) => setTimeout(resolve, 300))

    const gone = await waitFor(
      (event) => event.type === 'remove' && event.path === 'Home.md',
      async () => {
        await unlink(join(vault, 'Home.md'))
      },
    )
    expect(gone.found, `saw ${JSON.stringify(gone.events)}`).toBe(true)

    const back = await waitFor(
      (event) => event.type === 'upsert' && event.path === 'Home.md',
      async () => {
        await writeFile(join(vault, 'Home.md'), '# Home\n\nsaved\n')
      },
    )
    expect(back.found, `saw ${JSON.stringify(back.events)}`).toBe(true)
  })

  it('announces the notes inside a folder that arrived whole', async () => {
    const staging = await mkdtemp(join(tmpdir(), 'spacelink-moved-'))
    await mkdir(join(staging, 'Deeper'), { recursive: true })
    await writeFile(join(staging, 'Inside.md'), '# Inside\n')
    await writeFile(join(staging, 'Deeper/Further.md'), '# Further\n')
    try {
      // Both notes, in whatever order the folder is read.
      const wanted = new Set(['Moved/Inside.md', 'Moved/Deeper/Further.md'])
      const { found, events } = await waitFor(
        (event) => {
          if (event.type === 'upsert') wanted.delete(event.path)
          return wanted.size === 0
        },
        async () => {
          await rename(staging, join(vault, 'Moved'))
        },
      )
      expect(found, `saw ${JSON.stringify(events)}`).toBe(true)
    } finally {
      await rm(join(vault, 'Moved'), { recursive: true, force: true })
      await rm(staging, { recursive: true, force: true })
    }
  })

  it('announces the notes of a folder that was moved out whole', async () => {
    // Deleting a folder file by file is seen by that folder's own watch;
    // moving the folder away is seen only by its parent, which says nothing
    // about what was inside.
    await call('/api/files') // so the store has seen Ideas/Seed.md
    const parked = await mkdtemp(join(tmpdir(), 'spacelink-parked-'))
    try {
      const { found, events } = await waitFor(
        (event) => event.type === 'remove' && event.path === 'Ideas/Seed.md',
        async () => {
          await rename(join(vault, 'Ideas'), join(parked, 'Ideas'))
        },
      )
      expect(found, `saw ${JSON.stringify(events)}`).toBe(true)
    } finally {
      await rm(parked, { recursive: true, force: true })
    }
  })

  it('tags an API write with the device that made it, so it can ignore its own echo', async () => {
    const { events } = await waitFor(
      (event) => event.path === 'Home.md' && event.origin === 'device-a',
      async () => {
        await call('/api/file?path=Home.md', {
          method: 'PUT',
          headers: { 'x-spacelink-client': 'device-a' },
          body: '# Home\n\ntagged\n',
        })
      },
    )
    // The first Home.md event on the stream may be the watcher's echo of the
    // beforeEach write; the API's own is the one tagged.
    expect(events.some((event) => event.path === 'Home.md' && event.origin === 'device-a')).toBe(true)
    expect(events.filter((event) => event.path === 'Home.md' && event.type === 'upsert').every((event) => event.hash)).toBe(true)
  })

  it('announces a write to a path spelled another way once, under the path the listing uses', async () => {
    const { events } = await waitFor(
      () => false,
      async () => {
        const answer = await call(`/api/file?path=${encodeURIComponent('Ideas//Spelled.md')}`, {
          method: 'PUT',
          headers: { 'x-spacelink-client': 'device-a' },
          body: '# Spelled\n',
        })
        expect(answer.status).toBe(200)
        // The answer names the note the way every listing will.
        expect((await answer.json()).path).toBe('Ideas/Spelled.md')
      },
      1500,
    )
    const about = events.filter((event) => String(event.path ?? '').includes('Spelled'))
    expect(about, `saw ${JSON.stringify(events)}`).toEqual([
      expect.objectContaining({ type: 'upsert', path: 'Ideas/Spelled.md', origin: 'device-a' }),
    ])
  })

  it('announces a rename and a delete given in another spelling under the canonical paths', async () => {
    await call('/api/file?path=Ideas/Before.md', { method: 'PUT', body: '# Before\n' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const { events } = await waitFor(
      () => false,
      async () => {
        const renamed = await call('/api/rename', {
          method: 'POST',
          headers: { 'x-spacelink-client': 'device-a' },
          body: JSON.stringify({ from: 'Ideas//Before.md', to: 'Ideas\\After.md' }),
        })
        expect(renamed.status).toBe(200)
        expect(await renamed.json()).toMatchObject({ from: 'Ideas/Before.md', to: 'Ideas/After.md' })
        const removed = await call(`/api/file?path=${encodeURIComponent('./Ideas/After.md')}`, {
          method: 'DELETE',
          headers: { 'x-spacelink-client': 'device-a' },
        })
        expect(removed.status).toBe(200)
        expect((await removed.json()).path).toBe('Ideas/After.md')
      },
      1500,
    )
    const about = events.filter((event) => /Before|After/.test(`${event.path ?? ''}${event.from ?? ''}${event.to ?? ''}`))
    expect(about, `saw ${JSON.stringify(events)}`).toEqual([
      expect.objectContaining({ type: 'rename', from: 'Ideas/Before.md', to: 'Ideas/After.md', origin: 'device-a' }),
      expect.objectContaining({ type: 'remove', path: 'Ideas/After.md', origin: 'device-a' }),
    ])
  })

  it('does not wake other devices for a save that changed nothing', async () => {
    await call('/api/file?path=Home.md', { method: 'PUT', body: '# Home\n\nsettled\n' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const { events } = await waitFor(
      () => false,
      async () => {
        const again = await call('/api/file?path=Home.md', {
          method: 'PUT',
          headers: { 'x-spacelink-client': 'device-a' },
          body: '# Home\n\nsettled\n',
        })
        expect(again.status).toBe(200)
      },
      1500,
    )
    expect(events.filter((event) => event.path === 'Home.md'), `saw ${JSON.stringify(events)}`).toEqual([])
  })

  itInProcess('slows the server\'s store down from inside to hold the race open', 'knows a save is its own before the file lands, so a fast watcher never announces it anonymously', async () => {
    // The watcher can see the renamed file before the request handler runs
    // again. A store that answers slowly after the rename stands in for a
    // server busy with a hundred devices.
    const realWrite = sync.store.write
    sync.store.write = async (...args) => {
      const written = await realWrite.apply(sync.store, args)
      await new Promise((resolve) => setTimeout(resolve, 400))
      return written
    }
    try {
      const { events } = await waitFor(
        (event) => event.path === 'Home.md' && event.origin === 'device-a',
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 300)) // past the beforeEach write's own echo
          await call('/api/file?path=Home.md', {
            method: 'PUT',
            headers: { 'x-spacelink-client': 'device-a' },
            body: '# Home\n\nlanded before the handler came back\n',
          })
        },
      )
      await new Promise((resolve) => setTimeout(resolve, 200))
      const mine = events.filter((event) => event.path === 'Home.md' && event.hash === hashOf('# Home\n\nlanded before the handler came back\n'))
      expect(mine, `saw ${JSON.stringify(events)}`).toEqual([expect.objectContaining({ type: 'upsert', origin: 'device-a' })])
    } finally {
      sync.store.write = realWrite
    }
  })

  it('watches a Library folder that is not at the top of the vault', async () => {
    await mkdir(join(vault, 'Reading/Library'), { recursive: true })
    await new Promise((resolve) => setTimeout(resolve, 400))
    try {
      const { found, events } = await waitFor(
        (event) => event.type === 'upsert' && event.path === 'Reading/Library/Dune.md',
        async () => {
          await writeFile(join(vault, 'Reading/Library/Dune.md'), '# Dune\n')
        },
      )
      expect(found, `saw ${JSON.stringify(events)}`).toBe(true)
    } finally {
      await rm(join(vault, 'Reading'), { recursive: true, force: true })
    }
  })
})

describe('being launched by another program', () => {
  /** Start the server program the way a launcher does, and wait for its ready line. */
  async function launch(args, options = {}) {
    const child = spawnServer(args, { stdio: ['pipe', 'pipe', 'pipe'], ...options })
    try {
      return { child, ...(await readReady(child)) }
    } catch (error) {
      child.kill('SIGKILL')
      throw error
    }
  }

  it('lets the system pick a port, and says which one it picked', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-ready-'))
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let child

    try {
      const launched = await launch(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN])
      child = launched.child
      const { ready } = launched

      expect(ready.spacelink).toBe('ready')
      expect(ready.token).toBe(TOKEN)
      expect(ready.vault).toBe(folder)
      // The whole point: a real port, not the 0 that was asked for.
      expect(ready.port).toBeGreaterThan(0)
      expect(ready.url).toBe(`http://127.0.0.1:${ready.port}/`)

      // …and it is genuinely listening there.
      const health = await fetch(`${ready.url}api/health`)
      expect(health.status).toBe(200)
      expect(await health.json()).toMatchObject({ ok: true, service: 'spacelink' })
    } finally {
      child?.kill('SIGTERM')
      if (child) await exitOf(child)
      await rm(folder, { recursive: true, force: true })
    }
  }, 30_000)

  it('starts from a path with a space in it', async () => {
    // Inside SpaceLink.app the server lives wherever the app was put — under
    // "/Applications/My Apps/" or a home folder with a space in its name. The
    // guard that decides "am I the program?" used to compare import.meta.url
    // (percent-encoded) against a URL built from the raw argv path, which
    // never matched such a path: the server loaded, ran nothing, and exited.
    //
    // A script is copied with its folder beside it, where the app keeps the
    // Node server; a program is copied on its own, where an app keeps one.
    const { cp } = await import('node:fs/promises')
    const { basename, dirname } = await import('node:path')

    const root = await mkdtemp(join(tmpdir(), 'spacelink-spaced-'))
    const contents = join(root, 'My Apps', 'SpaceLink.app', 'Contents')
    const [program, ...rest] = serverCommand()
    const script = rest.findIndex((word) => /\.[cm]?js$/.test(word) && existsSync(word))
    let command
    if (script !== -1) {
      const copy = join(contents, 'Resources', 'server')
      await cp(dirname(rest[script]), copy, { recursive: true })
      command = [program, ...rest.map((word, index) => (index === script ? join(copy, basename(word)) : word))]
    } else {
      const copy = join(contents, 'MacOS', basename(program))
      await cp(program, copy)
      command = [copy, ...rest]
    }
    const child = spawnServer(['--vault', join(root, 'vault'), '--port', '0', '--print-ready', '--token', TOKEN], {
      command,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    try {
      const { ready } = await readReady(child).catch((error) => {
        throw new Error(`${error.message}\nthe program guard may not have recognised its own path`)
      })
      expect(ready.spacelink).toBe('ready')
      expect((await fetch(`${ready.url}api/health`)).status).toBe(200)
    } finally {
      child.kill('SIGTERM')
      await exitOf(child)
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)

  it('stops by itself when whatever launched it goes away', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-leash-'))
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let child

    try {
      const launched = await launch(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN])
      child = launched.child
      const { ready } = launched
      expect((await fetch(`${ready.url}api/health`)).status).toBe(200)

      // The parent lets go of stdin — which is what happens when it quits or
      // crashes. Nothing is signalled; the server has to notice on its own.
      const exited = new Promise((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => rejectPromise(new Error('it was still running 10 s later')), 10_000)
        child?.on('exit', (value) => {
          clearTimeout(timer)
          resolvePromise(value)
        })
      })
      child.stdin?.end()

      const code = await exited
      expect(code).toBe(0)

      // …and it really let go of the port.
      await expect(fetch(`${ready.url}api/health`)).rejects.toThrow()
    } finally {
      child?.kill('SIGKILL')
      await rm(folder, { recursive: true, force: true })
    }
  }, 40_000)

  it('stops promptly on SIGTERM while a device has its change stream open', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-stop-'))
    const stream = new AbortController()
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let child
    try {
      const launched = await launch(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN])
      child = launched.child
      const { ready } = launched
      const events = await fetch(`${ready.url}api/events?token=${TOKEN}`, { signal: stream.signal })
      expect(events.status).toBe(200)
      await events.body.getReader().read() // the stream is really open

      const exited = new Promise((resolvePromise) => child?.on('exit', (code) => resolvePromise(code)))
      const asked = Date.now()
      child.kill('SIGTERM')
      const code = await exited
      expect(code).toBe(0)
      // The fallback timer that ends a server whose connections will not close
      // is 2 s; an open stream must not be what makes every restart wait for it.
      expect(Date.now() - asked).toBeLessThan(1500)
    } finally {
      stream.abort()
      child?.kill('SIGKILL')
      await rm(folder, { recursive: true, force: true })
    }
  }, 30_000)

  it('refuses a save whose body is still arriving when it is told to stop, rather than land it and say 200', async () => {
    // The desktop app restarts its server onto another folder when the folder
    // setting changes. A save from another PC still uploading at that moment
    // used to land in the folder just left, answered 200: the PC took it as
    // saved, then found the note missing from the new folder and dropped it.
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-late-save-'))
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let child
    /** @type {import('node:net').Socket | undefined} */
    let socket
    try {
      const launched = await launch(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN])
      child = launched.child
      const body = 'text typed on PC 2\n'
      socket = connect(launched.ready.port, '127.0.0.1')
      await new Promise((resolvePromise, rejectPromise) => socket?.once('connect', resolvePromise).once('error', rejectPromise))
      let answer = ''
      socket.on('data', (chunk) => {
        answer += String(chunk)
      })
      const closed = new Promise((resolvePromise) => socket?.once('close', resolvePromise))
      socket.write(
        `PUT /api/file?path=Typed.md HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${TOKEN}\r\n` +
          `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body.slice(0, 5)}`,
      )
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 300))
      child.kill('SIGTERM')
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 300))
      socket.write(body.slice(5))
      await Promise.race([closed, new Promise((resolvePromise) => setTimeout(resolvePromise, 5_000))])

      expect(answer.split('\r\n')[0], answer).toBe('HTTP/1.1 503 Service Unavailable')
      expect(answer).toContain('The server is stopping.')
      expect(existsSync(join(folder, 'Typed.md')), 'the refused save was written all the same').toBe(false)
      expect(await exitOf(child)).toBe(0)
    } finally {
      socket?.destroy()
      child?.kill('SIGKILL')
      await rm(folder, { recursive: true, force: true })
    }
  }, 30_000)

  it('keeps the token off stdout unless it was asked for', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-quiet-'))
    const child = spawnServer(['--vault', folder, '--port', '0', '--token', TOKEN])

    try {
      const output = await new Promise((resolvePromise) => {
        let buffered = ''
        child.stdout?.on('data', (chunk) => {
          buffered += String(chunk)
          if (buffered.includes('Reaching it from outside')) resolvePromise(buffered)
        })
        setTimeout(() => resolvePromise(buffered), 12_000)
      })
      // The banner still shows a person their token — that is what it is for —
      // but no machine-readable line appears for a caller that did not ask.
      expect(output).not.toMatch(/"spacelink":"ready"/)
    } finally {
      child.kill('SIGTERM')
      await exitOf(child)
      await rm(folder, { recursive: true, force: true })
    }
  }, 30_000)
})

/**
 * What `parseArgs` is tested for below, asked of the program itself: these
 * hold for any build of the server, and are what a launcher actually meets.
 */
describe('the command line, as a launcher meets it', { timeout: 30_000 }, () => {
  /** Start the program, wait for its ready line and its banner, and stop it again. */
  async function readyOf(args) {
    const child = spawnServer(args, { stdio: ['pipe', 'pipe', 'pipe'] })
    try {
      const { ready, stdout } = await readReady(child)
      const started = Date.now()
      while (!stdout().includes('Reaching it from outside') && Date.now() - started < 5_000) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return { ready, banner: stdout() }
    } finally {
      child.stdin?.end()
      await exitOf(child)
    }
  }

  it('refuses nonsense rather than starting wrong, and says what was wrong', async () => {
    const cases = [
      [['--port', 'abc'], /--port must be a number between 0 and 65535/],
      [['--port', '99999'], /--port must be a number between 0 and 65535/],
      [['--nope'], /Unknown option --nope\./],
      [['--vault'], /--vault needs a value\./],
      [['--token', '--print-ready'], /--token needs a value\./],
      [['--tls-cert', 'c.pem'], /--tls-cert and --tls-key must be given together\./],
      [['--token', ''], /--token was given nothing/],
      [['--token', '   '], /--token was given nothing/],
    ]
    const results = await Promise.all(cases.map(([args]) => runCli(/** @type {string[]} */ (args))))
    results.forEach((result, index) => {
      const [args, said] = cases[index]
      expect(result.code, `${JSON.stringify(args)}: ${result.err}`).toBe(1)
      expect(result.err, JSON.stringify(args)).toMatch(/** @type {RegExp} */ (said))
      expect(result.out, JSON.stringify(args)).not.toMatch(/"spacelink":"ready"/)
    })
  })

  it('takes a token as it was pasted, padding and all', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-padded-'))
    try {
      for (const pasted of [' abc123 ', '\tabc123\n']) {
        const { ready } = await readyOf(['--vault', folder, '--port', '0', '--print-ready', '--token', pasted])
        expect(ready.token, JSON.stringify(pasted)).toBe('abc123')
      }
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('warns, on stderr, about a token too short to stand up to guessing', async () => {
    // Nothing slows down a caller guessing at the token, so its length is all
    // that keeps one out; the stored token is 43 characters for that reason.
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-short-'))
    try {
      for (const [token, warned] of [['abc123', true], ['b'.repeat(31), true], ['c'.repeat(32), false], [TOKEN, false]]) {
        const child = spawnServer(['--vault', folder, '--port', '0', '--print-ready', '--token', /** @type {string} */ (token)], {
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        let err = ''
        child.stderr?.on('data', (chunk) => (err += chunk))
        try {
          await readReady(child)
        } finally {
          child.stdin?.end()
          await exitOf(child)
        }
        expect(/--token is shorter than 32 characters/.test(err), `${token}: ${err}`).toBe(warned)
      }
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('takes the vault as a bare argument, and defaults to loopback', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-bare-'))
    try {
      const { ready, banner } = await readyOf([folder, '--port', '0', '--print-ready', '--token', TOKEN])
      expect(ready.vault).toBe(folder)
      expect(banner).toContain('(bound to loopback — pass --host 0.0.0.0 to reach it from other devices)')
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('mints a long, different token in each home that has none', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-fresh-'))
    try {
      // Each start gets a home folder of its own, so neither finds a token.
      const first = await readyOf(['--vault', folder, '--port', '0', '--print-ready'])
      const second = await readyOf(['--vault', folder, '--port', '0', '--print-ready'])
      expect(first.ready.token).toMatch(/^[A-Za-z0-9_-]{43,}$/)
      expect(second.ready.token).toMatch(/^[A-Za-z0-9_-]{43,}$/)
      expect(first.ready.token).not.toBe(second.ready.token)
      expect(first.banner).toContain('(a new token was generated and saved; it will be reused next time)')
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})

describeInProcess('calls parseArgs directly; the command-line tests above ask the same of the program', 'parseArgs', () => {
  it('reads the options a person would actually type', () => {
    const options = parseArgs(['--vault', '/tmp/notes', '--port', '5000', '--host', '0.0.0.0'])
    expect(options).toMatchObject({ vault: '/tmp/notes', port: 5000, host: '0.0.0.0' })
  })

  it('takes the vault as a bare argument', () => {
    expect(parseArgs(['/tmp/notes']).vault).toBe('/tmp/notes')
  })

  it('refuses nonsense rather than starting wrong', () => {
    expect(() => parseArgs(['--port', 'abc'])).toThrow(/port/)
    expect(() => parseArgs(['--port', '99999'])).toThrow(/port/)
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option/)
    expect(() => parseArgs(['--vault'])).toThrow(/needs a value/)
    expect(() => parseArgs(['--tls-cert', 'c.pem'])).toThrow(/together/)
  })

  it('defaults to loopback, so the vault is not exposed by accident', () => {
    expect(parseArgs([]).host).toBe('127.0.0.1')
  })

  it('says whether the folder was chosen or merely defaulted to', () => {
    // Serving `./vault` when nobody said otherwise is a convenience. Writing
    // it into an account record is not: it would depend on where the person
    // was standing when they typed the command, and would be kept for good.
    expect(parseArgs([]).vaultChosen).toBe(false)
    expect(parseArgs([]).vault).toMatch(/[\\/]vault$/)
    expect(parseArgs(['--vault', '/tmp/notes']).vaultChosen).toBe(true)
    expect(parseArgs(['/tmp/notes']).vaultChosen).toBe(true)
  })

  it('takes a token as it was pasted, padding and all', () => {
    // A token is copied out of a terminal, and a copy brings a newline or a
    // space with it. The server compares byte for byte, so that one character
    // is the difference between the token that was handed out and the one
    // being checked against.
    expect(parseArgs(['--token', ' abc123 ']).token).toBe('abc123')
    expect(parseArgs(['--token', '\tabc123\n']).token).toBe('abc123')
    expect(parseArgs(['--token', 'abc123']).token).toBe('abc123')
  })

  it('refuses a --token with nothing in it rather than quietly serving under another', () => {
    // `--token "$SPACELINK_TOKEN"` with the variable unset. The empty string
    // was falsy, so the stored token was used instead and printed on the ready
    // line as though it were the one that had been passed — while every device
    // was configured with the one that was meant to be.
    expect(() => parseArgs(['--token', ''])).toThrow(/--token was given nothing/)
    expect(() => parseArgs(['--token', '   '])).toThrow(/--token was given nothing/)
  })

  it('reads the account commands', () => {
    const options = parseArgs(['--accounts', '/tmp/a.json', '--add-account', 'me@example.com', '--password', 'secret'])
    expect(options).toMatchObject({
      accounts: '/tmp/a.json',
      addAccount: 'me@example.com',
      password: 'secret',
      listAccounts: false,
      setPassword: null,
    })
    expect(parseArgs(['--list-accounts']).listAccounts).toBe(true)
    expect(parseArgs(['--set-password', 'me@example.com']).setPassword).toBe('me@example.com')
  })
})

describe('VaultStore, through the API', () => {
  it('writes atomically, leaving no temporary files behind', async () => {
    expect((await call('/api/file?path=Atomic.md', { method: 'PUT', body: 'content' })).status).toBe(200)
    const { files } = await (await call('/api/files')).json()
    expect(files.some((file) => file.path.endsWith('.tmp'))).toBe(false)
    expect(await onDisk('Atomic.md')).toBe('content')
    await rm(join(vault, 'Atomic.md'), { force: true })
  })

  it('does not touch the file when the content is unchanged', async () => {
    expect((await call('/api/file?path=Same.md', { method: 'PUT', body: 'same' })).status).toBe(200)
    const before = (await stat(join(vault, 'Same.md'))).mtimeMs
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await call('/api/file?path=Same.md', { method: 'PUT', body: 'same' })).status).toBe(200)
    expect((await stat(join(vault, 'Same.md'))).mtimeMs).toBe(before)
    await rm(join(vault, 'Same.md'), { force: true })
  })
})

describe('the change stream accepts a query token', () => {
  it('authenticates EventSource, which cannot send headers', async () => {
    const controller = new AbortController()
    const response = await fetch(`${base}/api/events?token=${encodeURIComponent(TOKEN)}`, { signal: controller.signal })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    controller.abort()
  })

  it('still refuses a wrong query token', async () => {
    const response = await fetch(`${base}/api/events?token=nope`)
    expect(response.status).toBe(401)
  })

  it('does not accept a query token anywhere else', async () => {
    const response = await fetch(`${base}/api/files?token=${encodeURIComponent(TOKEN)}`)
    expect(response.status).toBe(401)
  })

  it('takes the same padded token the header door takes', async () => {
    // Both halves, because the bug was the disagreement between them. Node
    // strips the padding off a header value on the way in, so a token pasted
    // with the newline a terminal copy brings was accepted by every endpoint
    // and refused only here, where a query parameter arrives exactly as it was
    // written. The vault opened, listed and saved, and never received one
    // change from another device — with nothing anywhere saying why.
    const padded = `${TOKEN}\n`
    const header = await fetch(`${base}/api/files`, { headers: { authorization: `Bearer ${padded}` } })
    expect(header.status).toBe(200)
    const controller = new AbortController()
    const stream = await fetch(`${base}/api/events?token=${encodeURIComponent(padded)}`, {
      signal: controller.signal,
    })
    expect(stream.status).toBe(200)
    controller.abort()
  })

  itInProcess('builds a server with an empty token, which the command line refuses (tested above)', 'is not opened by a credential that is nothing at all', async () => {
    // `tokensMatch` compares two strings, and two empty strings are equal. A
    // server built with an empty token therefore matched a caller who sent no
    // credential whatsoever, and served them every note in the vault.
    const root = await mkdtemp(join(tmpdir(), 'spacelink-blank-'))
    await writeFile(join(root, 'Private.md'), '# Private\n')
    const server = createSyncServer({ vault: root, token: '', distDir: join(root, '__no_dist__') })
    const alone = createServer((request, response) => void server.handle(request, response))
    await new Promise((resolve) => alone.listen(0, '127.0.0.1', resolve))
    const at = `http://127.0.0.1:${alone.address().port}`
    try {
      expect((await fetch(`${at}/api/files`)).status).toBe(401)
      expect((await fetch(`${at}/api/files`, { headers: { authorization: 'Bearer ' } })).status).toBe(401)
      expect((await fetch(`${at}/api/events?token=`)).status).toBe(401)
    } finally {
      await new Promise((resolve) => alone.close(resolve))
      await rm(root, { recursive: true, force: true })
    }
  })
})


describe('the change stream beats', () => {
  // A server of its own, over a folder nobody touches and with no watcher, so
  // the only things on its streams are the ones these tests are about.
  /** @type {import('./testing/serverUnderTest.mjs').RunningServer} */
  let quiet
  /** @type {string} */
  let quietVault
  /** @type {string} */
  let at

  beforeAll(async () => {
    quietVault = await mkdtemp(join(tmpdir(), 'spacelink-beat-'))
    quiet = await startServer({ vault: quietVault, token: TOKEN, distDir: join(quietVault, '__no_dist__'), watch: false })
    at = quiet.base
  })

  afterAll(async () => {
    await quiet.stop()
    await rm(quietVault, { recursive: true, force: true })
  })

  /**
   * Read the raw stream, recording when each byte arrived, until `enough`
   * says so or the wait runs out.
   *
   * @param {(text: string) => boolean} enough
   * @param {number} timeoutMs
   */
  async function readRaw(enough, timeoutMs) {
    const controller = new AbortController()
    const opened = Date.now()
    const response = await fetch(`${at}/api/events?token=${encodeURIComponent(TOKEN)}`, { signal: controller.signal })
    expect(response.status).toBe(200)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    /** @type {{ at: number, length: number }[]} */
    const arrivals = []
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      while (!enough(text)) {
        const { value, done } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
        arrivals.push({ at: Date.now() - opened, length: text.length })
      }
    } catch {
      // The wait ran out; the assertions say what was missing.
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
    return { text, arrivals }
  }

  /**
   * What an `EventSource` makes of a stream, by the rules browsers follow:
   * comments dropped, one event per blank-line-terminated block, the type
   * from `event:` or else "message", and nothing dispatched without `data:`.
   *
   * @param {string} text
   */
  function dispatched(text) {
    /** @type {{ type: string, data: string }[]} */
    const events = []
    for (const block of text.split('\n\n').slice(0, -1)) {
      let type = ''
      let data = null
      for (const line of block.split('\n')) {
        if (line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon === -1 ? line : line.slice(0, colon)
        const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
        if (field === 'event') type = value
        if (field === 'data') data = data === null ? value : `${data}\n${value}`
      }
      if (data !== null) events.push({ type: type || 'message', data })
    }
    return events
  }

  it('beats the moment it opens, as a named event that onmessage never sees', async () => {
    // `EventSource` hides comments from script, so a `: ping` comment let no
    // client tell a quiet stream from one whose connection had died without a
    // word — a laptop asleep, Wi-Fi roaming — and such a device stopped hearing
    // other devices' edits. The heartbeat is an `event: ping`: seen by
    // `addEventListener('ping')`, never by `onmessage`, which is all an older
    // client listens with. One comes at once, so a client can tell from the
    // start that this server beats.
    const { text, arrivals } = await readRaw((sofar) => sofar.includes('event: ping'), 5_000)
    expect(text).toBe(': connected\n\nevent: ping\ndata: {}\n\n')
    expect(arrivals.at(-1)?.at, 'the first heartbeat waited for the timer').toBeLessThan(2_000)
    expect(dispatched(text)).toEqual([{ type: 'ping', data: '{}' }])

    // The data-only reader every earlier client and the harness use: nothing.
    const stream = await openStream(at, TOKEN)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(stream.events, 'a heartbeat reached a reader of data lines').toEqual([])
    await stream.close()
  })

  it('beats again every 25 seconds', async () => {
    // The client gives up on a stream after two and a half beats of silence,
    // so the interval is part of the contract, not a detail.
    const count = (sofar) => sofar.split('event: ping\n').length - 1
    const { text, arrivals } = await readRaw((sofar) => count(sofar) >= 2, 40_000)
    expect(count(text), 'the second heartbeat never came').toBe(2)
    const second = arrivals.find((arrival) => count(text.slice(0, arrival.length)) >= 2)
    expect(second?.at).toBeGreaterThanOrEqual(24_500)
    expect(second?.at).toBeLessThan(30_000)
    expect(text).toBe(': connected\n\nevent: ping\ndata: {}\n\nevent: ping\ndata: {}\n\n')
  }, 45_000)
})

describe('folders made while a flood of changes was being dropped', { timeout: 180_000 }, () => {
  it.skipIf(process.platform !== 'linux')('are watched all the same: a new one, one replaced and one renamed', async () => {
    // The checkout that floods the queue is also what makes and replaces the
    // folders. Their reports are among the ones dropped, so nothing done in
    // them was announced again until the server was restarted.
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-flood-'))
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let child
    /** @type {Awaited<ReturnType<typeof openStream>> | undefined} */
    let stream
    const pause = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
    try {
      for (const name of ['inbox', 'Project', 'Old name']) await mkdir(join(folder, name))
      await writeFile(join(folder, 'Project/plan.md'), 'one\n')
      await writeFile(join(folder, 'Old name/kept.md'), 'one\n')
      child = spawnServer(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN], { stdio: ['pipe', 'pipe', 'pipe'] })
      const launched = await readReady(child)
      const at = `http://127.0.0.1:${launched.ready.port}`
      stream = await openStream(at, TOKEN)
      await pause(500)

      child.kill('SIGSTOP')
      try {
        // Several reports for each file, and the queue holds 16384.
        for (let index = 0; index < 20_000; index += 1) writeFileSync(join(folder, 'inbox', `n${index}.md`), 'x')
        mkdirSync(join(folder, 'New'))
        writeFileSync(join(folder, 'New/idea.md'), 'one\n')
        rmSync(join(folder, 'Project'), { recursive: true })
        mkdirSync(join(folder, 'Project'))
        writeFileSync(join(folder, 'Project/plan.md'), 'two\n')
        renameSync(join(folder, 'Old name'), join(folder, 'New name'))
      } finally {
        child.kill('SIGCONT')
      }
      const ended = Date.now()
      while (!stream.state.closed && Date.now() - ended < 30_000) await pause(50)
      expect(stream.state.closed, 'the devices were not told to catch up').toBe(true)

      const wanted = ['New/idea.md', 'New name/kept.md', 'Project/plan.md']
      /** @type {Set<string>} */
      const heard = new Set()
      // Whether they are heard of at all, not how soon: with twenty thousand
      // files to read first it took 39 s on a machine busy with other work.
      const started = Date.now()
      for (let round = 0; heard.size < wanted.length && Date.now() - started < 120_000; round += 1) {
        if (stream.state.closed) stream = await openStream(at, TOKEN)
        for (const path of wanted) writeFileSync(join(folder, path), `round ${round}\n`)
        await pause(500)
        for (const event of stream.events) if (event.type === 'upsert' && wanted.includes(event.path)) heard.add(event.path)
      }
      expect([...heard].sort()).toEqual(wanted.toSorted())
      expect(stream.events.filter((event) => event.type === 'upsert' && event.path.startsWith('Old name')), 'announced under the old name').toEqual([])
    } finally {
      child?.kill('SIGCONT')
      await stream?.close()
      child?.kill('SIGTERM')
      if (child) await exitOf(child)
      await rm(folder, { recursive: true, force: true })
    }
  })
})

describe('a watch that says it dropped reports without naming a file', () => {
  itInProcess('puts Windows\' report through the watcher by hand', 'has the devices catch up, once for reports that come together', async () => {
    // Windows' buffer for a recursive watch runs over in a big copy. libuv
    // reports that as a change whose filename is null.
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-nameless-'))
    const sync = createSyncServer({ vault: folder, token: TOKEN, distDir: join(folder, '__no_dist__') })
    const stop = new AbortController()
    const watcher = sync.startWatching(stop.signal, 'recursive')
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    let ended = 0
    const device = () => sync.listeners.add(/** @type {any} */ ({ writableEnded: false, destroyed: false, end: () => (ended += 1), once: () => {}, destroy: () => {} }))
    try {
      device()
      for (let index = 0; index < 5; index += 1) watcher.emit('change', 'change', null)
      await pause(100)
      expect(ended).toBe(1)
      // The device is back at once, and the flood is still going on.
      device()
      watcher.emit('change', 'change', null)
      await pause(300)
      expect(ended, 'the devices are ended over and over').toBe(1)
      await pause(1_000)
      expect(ended, 'reports dropped later were forgotten').toBe(2)
    } finally {
      stop.abort()
      await sync.closeHistory()
      await rm(folder, { recursive: true, force: true })
    }
  })
})

describe('a save on its way while the watcher reads the note', () => {
  itInProcess('holds a save between its note and its rename', 'is still known for the device that made it', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-landing-'))
    await writeFile(join(folder, 'a.md'), 'one\n')
    const sync = createSyncServer({ vault: folder, token: TOKEN, distDir: join(folder, '__no_dist__') })
    const stop = new AbortController()
    sync.startWatching(stop.signal)
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    /** @type {string[]} */
    const heard = []
    sync.listeners.add(/** @type {any} */ ({ writableEnded: false, destroyed: false, write: (data) => heard.push(data), end: () => {}, once: () => {} }))
    const hash = (text) => createHash('sha256').update(text).digest('hex')
    try {
      await pause(200)
      // A device's save is noted, and slow to land; an editor on the sharing
      // PC writes the note just before it does.
      sync.store.beforeChange?.('a.md', hash('from the device\n'))
      await writeFile(join(folder, 'a.md'), 'from the editor\n')
      await pause(400)
      expect(heard.join('')).toContain(hash('from the editor\n'))
      await writeFile(join(folder, 'a.md'), 'from the device\n')
      sync.store.afterChange?.('a.md', hash('from the device\n'))
      await pause(400)
      expect(heard.join(''), 'the save was announced as nobody\'s').not.toContain(hash('from the device\n'))
      // Landed and written over, it is behind the note: put back, it is news.
      await writeFile(join(folder, 'a.md'), 'from the editor again\n')
      await pause(400)
      await writeFile(join(folder, 'a.md'), 'from the device\n')
      await pause(400)
      expect(heard.join('')).toContain(hash('from the device\n'))
    } finally {
      stop.abort()
      await sync.closeHistory()
      await rm(folder, { recursive: true, force: true })
    }
  })

  itInProcess('listens to the store itself', 'is told of as landed once it is on disk, or has failed', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-landing-'))
    const { store } = createSyncServer({ vault: folder, token: TOKEN, distDir: join(folder, '__no_dist__') })
    /** @type {string[]} */
    const told = []
    const there = (path) => existsSync(join(folder, path))
    store.beforeChange = (path, hash) => told.push(`before ${path} ${hash ? 'text' : 'gone'} ${there(path)}`)
    store.afterChange = (path, hash) => told.push(`after ${path} ${hash ? 'text' : 'gone'} ${there(path)}`)
    try {
      await store.write('a.md', Buffer.from('one'))
      await store.rename('a.md', 'b.md')
      await store.remove('b.md')
      expect(told).toEqual([
        'before a.md text false', 'after a.md text true',
        'before a.md gone true', 'before b.md text false', 'after a.md gone false', 'after b.md text true',
        'before b.md gone true', 'after b.md gone false',
      ])
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
})

describe('an attachment taken away again as soon as it was added', { timeout: 60_000 }, () => {
  it('is not announced as there once it is gone', async () => {
    // Undone, or renamed: the watcher finds it there, and gone when it reads
    // it. Taken for one it could not read, it came back on every other device.
    const stream = await openStream(base, TOKEN)
    const count = 600
    try {
      let next = 0
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (next < count) {
          const path = encodeURIComponent(`pasted ${next++}.png`)
          await call(`/api/file?path=${path}`, { method: 'PUT', body: `png ${path}`, headers: { 'x-spacelink-client': 'pc1' } })
          await call(`/api/file?path=${path}`, { method: 'DELETE', headers: { 'x-spacelink-client': 'pc1' } })
        }
      }))
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_500))
      const nobodys = stream.events.filter((event) => event.path?.startsWith('pasted ') && !event.origin)
      expect(nobodys.filter((event) => event.type === 'upsert')).toEqual([])
    } finally {
      await stream.close()
    }
  })
})

describe('a device that stopped reading its stream', () => {
  itInProcess('puts the clock forward and reads the server\'s own streams', 'does not take the server down once its stream is ended', async () => {
    // A laptop asleep takes nothing more; its connection fills up. Then a
    // flood of changes ends every stream, and the 25-second beat follows.
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-stalled-'))
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const sync = createSyncServer({ vault: folder, token: TOKEN, distDir: join(folder, '__no_dist__') })
    const stop = new AbortController()
    const watcher = sync.startWatching(stop.signal)
    const listener = createServer((request, response) => void sync.handle(request, response))
    await new Promise((resolve) => listener.listen(0, '127.0.0.1', () => resolve(undefined)))
    const address = listener.address()
    const socket = connect(typeof address === 'object' && address ? address.port : 0, '127.0.0.1')
    const turn = () => new Promise((resolve) => setImmediate(resolve))
    try {
      socket.on('error', () => {})
      socket.pause()
      socket.write(`GET /api/events?token=${TOKEN} HTTP/1.1\r\nHost: x\r\n\r\n`)
      while (sync.listeners.size === 0) await turn()
      const [stream] = sync.listeners
      /** @type {any[]} */
      const errors = []
      stream.on('error', (error) => errors.push(error.code))
      stream.write(`: ${'x'.repeat(16 * 1024 * 1024)}\n\n`)
      vi.advanceTimersByTime(23_000) // the next beat falls while the stream is ending
      for (let index = 0; index < 20_000; index += 1) watcher.emit('change', 'change', '.nothing')
      expect(stream.writableEnded).toBe(true)
      expect(stream.writableFinished, 'the connection took it all; nothing is stalled').toBe(false)
      vi.advanceTimersByTime(4_000)
      for (let index = 0; index < 5; index += 1) await turn()
      expect(errors).toEqual([])
      expect(stream.destroyed, 'dropped before it had a moment to be read').toBe(false)
      vi.advanceTimersByTime(2_000)
      expect(stream.destroyed).toBe(true)
      vi.advanceTimersByTime(60_000)
      for (let index = 0; index < 5; index += 1) await turn()
      expect(errors).toEqual([])
    } finally {
      vi.useRealTimers()
      socket.destroy()
      stop.abort()
      listener.closeAllConnections()
      await new Promise((resolve) => listener.close(() => resolve(undefined)))
      await sync.closeHistory()
      await rm(folder, { recursive: true, force: true })
    }
  })
})

describe('the id a vault goes by', () => {
  it('is the same at every address, and another for every other folder', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-id-'))
    await mkdir(join(home, 'One'))
    await mkdir(join(home, 'Two'))
    const running = []
    const start = async (folder) => {
      const server = await startServer({ vault: join(home, folder), token: TOKEN, distDir: join(home, '__no_dist__'), watch: false })
      running.push(server)
      const { name, writable, id } = await (await fetch(`${server.base}/api/vault`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()
      return { name, writable, id }
    }
    try {
      const [first, again, other] = [await start('One'), await start('One'), await start('Two')]
      // The folder, hashed: Node and Rust have to agree on it, or a device
      // that moves from one to the other would not know its own vault.
      const info = await stat(join(home, 'One'), { bigint: true })
      const id = createHash('sha256').update(`${info.ino}:${info.birthtimeNs / 1_000_000n}`).digest('hex')
      expect({ first, again }).toEqual({
        first: { name: 'One', writable: true, id },
        again: { name: 'One', writable: true, id },
      })
      expect(other.id).toMatch(/^[0-9a-f]{64}$/)
      expect(other.id).not.toBe(id)
      // A folder made anew under the same name is not the vault it was.
      await rm(join(home, 'One'), { recursive: true, maxRetries: 5 })
      await new Promise((resolve) => setTimeout(resolve, 20))
      await mkdir(join(home, 'One'))
      expect((await start('One')).id).not.toBe(id)
    } finally {
      for (const server of running) await server.stop()
      await rm(home, { recursive: true, force: true })
    }
  })
})

// Linux tells when a folder was made only through `statx`. A kernel before 4.11
// has none and an older Docker refuses it, and Node then gives the time of the
// last change instead. Other builds read the disk their own way.
describe.skipIf(EXTERNAL || process.platform !== 'linux')('a system that cannot tell when a folder was made', () => {
  it('has no id for its vault, and keeps the streams open while notes are saved into it', { timeout: 20_000 }, async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-no-birth-'))
    const without = join(home, 'without-statx.mjs')
    await writeFile(
      without,
      `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const as = (info) => {
  if (!info) return info
  info.birthtimeMs = info.ctimeMs
  if (info.ctimeNs !== undefined) info.birthtimeNs = info.ctimeNs
  return info
}
for (const name of ['statSync', 'lstatSync']) {
  const real = fs[name]
  fs[name] = (...args) => as(real(...args))
}
for (const name of ['stat', 'lstat']) {
  const real = fs.promises[name]
  fs.promises[name] = async (...args) => as(await real(...args))
}
syncBuiltinESMExports()
`,
    )
    await mkdir(join(home, 'Notes'))
    const child = spawnServer(['--vault', join(home, 'Notes'), '--port', '0', '--print-ready', '--token', TOKEN], {
      command: [process.execPath, '--import', pathToFileURL(without).href, NODE_ENTRY],
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    try {
      const { ready } = await readReady(child)
      const at = ready.url.replace(/\/$/, '')
      const headers = { authorization: `Bearer ${TOKEN}` }
      const stream = await openStream(at, TOKEN)
      // Past the look at the vault's folder, five seconds from the start.
      for (let index = 0; index < 14; index += 1) {
        const saved = await fetch(`${at}/api/file?path=${index}.md`, { method: 'PUT', headers, body: 'x' })
        expect(saved.status).toBe(200)
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      expect(stream.state.closed, 'the vault was taken for another one').toBe(false)
      expect(await (await fetch(`${at}/api/vault`, { headers })).json()).toEqual({
        name: 'Notes',
        writable: true,
        features: ['history', 'proposals', 'access', 'meaning', 'models'],
        you: { kind: 'person', id: 'owner', name: 'Owner', via: 'token' },
        access: [{ folder: '', access: 'write' }],
        history: { working: true, days: 90 },
      })
      await stream.close()
    } finally {
      const gone = new Promise((resolve) => child.once('exit', resolve))
      child.kill()
      await gone
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe('a vault with folders in it from the start', () => {
  it('notices a note inside one of them changing in place', async () => {
    // The root is watched before the tree is walked; the walk must still
    // reach the folders that were already there.
    const root = await mkdtemp(join(tmpdir(), 'spacelink-tree-'))
    await mkdir(join(root, 'Ideas/Deeper'), { recursive: true })
    await writeFile(join(root, 'Ideas/Seed.md'), '# Seed\n')
    await writeFile(join(root, 'Ideas/Deeper/Leaf.md'), '# Leaf\n')
    const running = await startServer({ vault: root, token: TOKEN, distDir: join(root, '__no_dist__') })
    const stream = await openStream(running.base, TOKEN)
    const seen = stream.events
    try {
      if (running.inProcess) expect(running.watcher).not.toBeNull()
      await new Promise((resolve) => setTimeout(resolve, 300)) // the walk
      await writeFile(join(root, 'Ideas/Seed.md'), '# Seed\n\nchanged in place\n')
      await writeFile(join(root, 'Ideas/Deeper/Leaf.md'), '# Leaf\n\nchanged too\n')
      const started = Date.now()
      const wanted = () => ['Ideas/Seed.md', 'Ideas/Deeper/Leaf.md'].every((path) => seen.some((event) => event.type === 'upsert' && event.path === path))
      while (!wanted() && Date.now() - started < 8_000) await new Promise((resolve) => setTimeout(resolve, 25))
      expect(wanted(), `saw ${JSON.stringify(seen)}`).toBe(true)
    } finally {
      await stream.close()
      await running.stop()
      await rm(root, { recursive: true, force: true })
    }
  })
})

/**
 * A vault whose folder is not there any more.
 *
 * With accounts this stopped being exotic: a folder is named once, in a config
 * file, and nothing checks it again. Somebody renames their notes folder, or an
 * external drive is not mounted at login, and the server is still serving that
 * account.
 *
 * On its own server, because the test removes the folder out from under it.
 */
describe('a vault whose folder has been moved away', () => {
  /** @type {string} */
  let home
  /** @type {string} */
  let notes
  /** @type {import('./testing/serverUnderTest.mjs').RunningServer} */
  let running
  /** @type {string} */
  let at

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-gone-'))
    notes = join(home, 'Notes')
    await mkdir(join(notes, 'Ideas'), { recursive: true })
    await writeFile(join(notes, 'Home.md'), '# Home\n')
    await writeFile(join(notes, 'Ideas/Seed.md'), '# Seed\n')

    running = await startServer({ vault: notes, token: TOKEN, distDir: join(home, '__no_dist__'), watch: false })
    at = running.base
  })

  afterAll(async () => {
    await running.stop()
    await rm(home, { recursive: true, force: true })
  })

  const ask = (path, init = {}) =>
    fetch(`${at}${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {}) } })

  it('lists what is there while it is there', async () => {
    const { files } = await (await ask('/api/files')).json()
    expect(files.map((file) => file.path).sort()).toEqual(['Home.md', 'Ideas/Seed.md'])
  })

  it('does not report a folder it cannot see as a vault with no notes in it', async () => {
    // The defect this exists for. `list()` swallowed every readdir failure, so
    // a moved folder came back as `200 {"files":[]}` — the app told, with a
    // success, that the person has no notes. "I cannot see your notes" and
    // "you have no notes" are not the same sentence and must not share a reply.
    await rename(notes, join(home, 'Notes-moved'))
    try {
      const response = await ask('/api/files')
      expect(response.status, 'a missing vault answered as an empty one').not.toBe(200)
      expect(response.status).toBe(503)
      expect((await response.json()).error).toMatch(/not there|moved|mounted/i)
    } finally {
      await rename(join(home, 'Notes-moved'), notes)
    }
  })

  it('says the same thing when a whole vault is asked for, rather than dropping the connection', async () => {
    // `/api/bundle` wrote its head before listing anything, so a failure after
    // that could only kill the socket: the app saw a network error where a
    // sentence would have done.
    await rename(notes, join(home, 'Notes-moved'))
    try {
      const response = await ask('/api/bundle')
      expect(response.status).toBe(503)
      expect((await response.json()).error).toMatch(/not there|moved|mounted/i)
    } finally {
      await rename(join(home, 'Notes-moved'), notes)
    }
  })

  it('says it plainly on a save, rather than as an unexplained fault', async () => {
    await rename(notes, join(home, 'Notes-moved'))
    try {
      const response = await ask('/api/file?path=New.md', { method: 'PUT', body: 'x' })
      expect(response.status).toBe(503)
      const { error } = await response.json()
      expect(error).toMatch(/not there|moved|mounted/i)
      // And never Node's own wording, which names the whole path on disk.
      expect(error).not.toMatch(/ENOENT|realpath/)
      expect(error).not.toContain(home)
    } finally {
      await rename(join(home, 'Notes-moved'), notes)
    }
  })

  it('comes back by itself once the folder is back', async () => {
    // The failure must not be remembered: an unmounted drive is mounted again,
    // and the app should simply start working rather than need a restart.
    //
    // Where the root really is gets worked out once and kept, so this has to
    // provoke that lookup *while the folder is missing* — a failure left in
    // that memory outlives the problem, and the server refuses until somebody
    // restarts it.
    await rename(notes, join(home, 'Notes-moved'))
    expect((await ask('/api/files')).status).toBe(503)
    expect((await ask('/api/file?path=Nope.md', { method: 'PUT', body: 'x' })).status).toBe(503)
    await rename(join(home, 'Notes-moved'), notes)

    const response = await ask('/api/files')
    expect(response.status).toBe(200)
    expect((await response.json()).files.map((file) => file.path).sort()).toEqual(['Home.md', 'Ideas/Seed.md'])

    // And a *write*, which is the path that remembers where the root really
    // is. A failure kept in that memory would outlast the problem: the drive
    // comes back and the server still refuses, until somebody restarts it.
    const written = await ask('/api/file?path=Back.md', { method: 'PUT', body: '# Back\n' })
    expect(written.status, 'the vault stayed unreachable after its folder returned').toBe(200)
    await rm(join(notes, 'Back.md'), { force: true })
  })

})

describeInProcess('emits errors into the server\'s own watcher, and reads this process\'s stderr', 'a folder that vanishes while the watcher is scanning it', () => {
  /** A server of its own, so emitting an error here cannot disturb the rest. */
  async function watched(/** @type {'folders' | 'recursive' | undefined} */ mode = undefined) {
    const root = await mkdtemp(join(tmpdir(), 'spacelink-watch-'))
    await writeFile(join(root, 'Home.md'), '# Home\n')
    const server = createSyncServer({ vault: root, token: TOKEN, distDir: join(root, '__no_dist__') })
    const controller = new AbortController()
    const watcher = server.startWatching(controller.signal, mode)
    return { root, server, watcher, stop: () => controller.abort() }
  }

  const enoent = () => Object.assign(new Error('scandir failed'), { code: 'ENOENT', syscall: 'scandir' })

  it('listens for the watcher’s errors at all', async () => {
    // This is the whole bug. On Linux a recursive watch is emulated in
    // JavaScript, and a folder deleted mid-scan is reported by *emitting* an
    // error — which an EventEmitter with no listener rethrows, killing the
    // process. It never travels through the async iterator, so the `for await`
    // this used to be written as could not catch it however it was wrapped.
    const { watcher, stop } = await watched()
    try {
      expect(watcher).not.toBeNull()
      expect(watcher.listenerCount('error')).toBeGreaterThan(0)
    } finally {
      stop()
    }
  })

  it('shrugs off an ENOENT and keeps watching the rest of the vault', async () => {
    const { watcher, stop } = await watched()
    let closed = false
    const close = watcher.close.bind(watcher)
    watcher.close = () => {
      closed = true
      close()
    }
    try {
      expect(() => watcher.emit('error', enoent())).not.toThrow()
      // The folder is gone and there is nothing to do about it; everything
      // else in the vault is still worth watching.
      expect(closed).toBe(false)
    } finally {
      stop()
    }
  })

  /**
   * A device that opens its stream again whenever the server ends it, put
   * straight among the server's listeners.
   * @param {any} server
   * @param {() => void} [onEnd]
   */
  function device(server, onEnd = () => {}) {
    /** @type {string[]} */
    const changes = []
    const heard = { changes, ended: 0 }
    const listener = {
      writableEnded: false,
      destroyed: false,
      write: (/** @type {string} */ text) => void changes.push(text),
      end: () => {
        heard.ended += 1
        setImmediate(() => {
          server.listeners.add(listener)
          onEnd()
        })
      },
      once: () => {},
      destroy: () => {},
    }
    server.listeners.add(listener)
    return heard
  }

  /** @param {() => boolean} condition */
  async function until(condition, timeoutMs = 8_000) {
    const started = Date.now()
    while (!condition() && Date.now() - started < timeoutMs) await new Promise((done) => setTimeout(done, 25))
    return condition()
  }

  /** Collect what is said on stderr until `restore` is called. */
  function listenToStderr() {
    /** @type {string[]} */
    const said = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = (/** @type {any} */ text) => void said.push(String(text)) || true
    return { said, restore: () => void (process.stderr.write = write) }
  }

  it.each(/** @type {const} */ (['folders', 'recursive']))('says so once and takes the watch again on an error that is not a missing folder (%s)', { timeout: 20_000 }, async (mode) => {
    // It used to stop for good, the five-second look at the folder with it:
    // the vault was served as ever and never announced an outside change again.
    const { root, server, watcher, stop } = await watched(mode)
    const heard = device(server)
    const { said, restore } = listenToStderr()
    try {
      await new Promise((done) => setTimeout(done, 300))
      const failure = () => Object.assign(new Error('the drive hiccuped'), { code: 'EIO' })
      expect(() => watcher.emit('error', failure())).not.toThrow()
      expect(() => watcher.emit('error', failure())).not.toThrow()
      expect(heard.ended, 'told to catch up before anything was watching again').toBe(0)
      // While nothing was watching.
      await writeFile(join(root, 'Unseen.md'), '# Unseen\n')

      expect(await until(() => heard.ended > 0), 'the devices were not told to catch up').toBe(true)
      await writeFile(join(root, 'Seen.md'), '# Seen\n')
      expect(await until(() => heard.changes.join('').includes('Seen.md')), 'the watch was not taken again').toBe(true)
      expect(said.join('').match(/stopped watching the vault \(the drive hiccuped\)/g), said.join('')).toHaveLength(1)
      expect(heard.ended).toBe(1)
    } finally {
      restore()
      stop()
    }
  })

  it('waits longer each time when the watch keeps failing as soon as it is taken', async () => {
    const { server, watcher, stop } = await watched()
    const fail = () => watcher.emit('error', Object.assign(new Error('too many files'), { code: 'EMFILE' }))
    const { said, restore } = listenToStderr()
    const heard = device(server, fail)
    try {
      fail()
      await new Promise((done) => setTimeout(done, 3500))
      // Tried after 0.1, 0.2, 0.4, 0.8 and 1.6 seconds, not thirty times.
      expect(heard.ended).toBeGreaterThanOrEqual(3)
      expect(heard.ended).toBeLessThanOrEqual(5)
      expect(said.join('').match(/watch/g), said.join('')).toHaveLength(2) // one line, which has the word twice
    } finally {
      restore()
      stop()
    }
  }, 15_000)

  it('does not start at all once the signal is already aborted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'spacelink-watch-'))
    const server = createSyncServer({ vault: root, token: TOKEN, distDir: join(root, '__no_dist__') })
    const controller = new AbortController()
    controller.abort()
    expect(server.startWatching(controller.signal)).toBeNull()
  })

  it('waits for a vault folder that is not there yet, and watches it once it is', async () => {
    // The folder can be missing exactly when the watch is set up: a server
    // started before an external drive is plugged in, or an account whose
    // folder is made a moment after `--add-account`. Measured: the first
    // failure was final. That vault was listed and written correctly for the
    // rest of the run and never announced a change again — a device syncing
    // by hand and no sign anything was wrong.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-late-'))
    const root = join(home, 'NotYet')
    const server = createSyncServer({ vault: root, token: TOKEN, distDir: join(home, '__no_dist__') })
    const controller = new AbortController()
    const said = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = (text) => void said.push(String(text)) || true

    const heard = device(server)
    try {
      expect(server.startWatching(controller.signal), 'a missing folder gave up instead of waiting').not.toBeNull()
      expect(said.join(''), 'nothing said about a folder it is waiting for').toMatch(/is not there yet/)

      await mkdir(root, { recursive: true })
      await writeFile(join(root, 'Arrived.md'), '# Arrived\n')
      // Arrived.md may have come before the watch did, so the devices are
      // made to catch up once there is one.
      expect(await until(() => heard.ended > 0), 'the devices were not told to catch up').toBe(true)
      await writeFile(join(root, 'Typed.md'), '# Typed\n')
      expect(await until(() => heard.changes.join('').includes('Typed.md')), 'the folder came back and was still not watched').toBe(true)
      expect(heard.ended).toBe(1)
      expect(said.join('').match(/watching for it/g), said.join('')).toHaveLength(1)
    } finally {
      process.stderr.write = write
      controller.abort()
      await server.closeHistory()
      await rm(home, { recursive: true, force: true })
    }
  }, 20_000)

  it('stops waiting for a folder once the watch is closed', async () => {
    // The wait is a timer that re-arms itself, and `close()` is what has to
    // end it. Closing without a signal to abort — which is how the watch is
    // stopped when the vault turns out to be unwatchable — would otherwise
    // leave it re-arming for the life of the process, once per server.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-late-'))
    const root = join(home, 'NeverMade')
    const server = createSyncServer({ vault: root, token: TOKEN, distDir: join(home, '__no_dist__') })
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = () => true
    try {
      const watcher = server.startWatching()
      expect(watcher).not.toBeNull()
      watcher.close()

      // The folder appears after the watch was closed. Nothing should pick
      // it up.
      await mkdir(root, { recursive: true })
      const changes = []
      server.listeners.add({ writableEnded: false, destroyed: false, write: (text) => void changes.push(text) })
      await new Promise((done) => setTimeout(done, 7000))
      await writeFile(join(root, 'TooLate.md'), '# Too late\n')
      await new Promise((done) => setTimeout(done, 1200))
      expect(changes, 'a closed watch went on waiting for the folder').toEqual([])
    } finally {
      process.stderr.write = write
      await rm(home, { recursive: true, force: true })
    }
  }, 20_000)

  it('says once why a vault cannot be watched, and watches it when it can be', async () => {
    // A path that cannot be a folder at all is not "not there yet": the
    // reason is said, once however often it is tried. It is still tried, less
    // and less often, since a permission or a limit does get put right.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-late-'))
    await writeFile(join(home, 'notafolder'), 'this is a file\n')
    const root = join(home, 'notafolder', 'inside')
    const server = createSyncServer({ vault: root, token: TOKEN, distDir: join(home, '__no_dist__') })
    const heard = device(server)
    const { said, restore } = listenToStderr()
    const controller = new AbortController()
    try {
      server.startWatching(controller.signal)
      expect(said.join(''), 'nothing said about a vault that cannot be watched').toMatch(/could not watch the vault/)
      expect(said.join(''), 'it is waiting for something that will never arrive').not.toMatch(/is not there yet/)
      await new Promise((done) => setTimeout(done, 1000))
      expect(said.join('').match(/could not watch the vault/g), said.join('')).toHaveLength(1)
      expect(heard.ended).toBe(0)

      rmSync(join(home, 'notafolder'))
      mkdirSync(root, { recursive: true })
      expect(await until(() => heard.ended > 0), 'the vault can be watched now, and is not').toBe(true)
      await writeFile(join(root, 'Typed.md'), '# Typed\n')
      expect(await until(() => heard.changes.join('').includes('Typed.md'))).toBe(true)
      expect(said, said.join('')).toHaveLength(1)
    } finally {
      restore()
      controller.abort()
      await server.closeHistory()
      await rm(home, { recursive: true, force: true })
    }
  }, 20_000)
})

describe.skipIf(process.platform !== 'linux')('the watch on each folder, as Linux needs it', { timeout: 30_000 }, () => {
  /*
   * Linux has no recursive watch, so the server keeps one per folder and has
   * to follow folders coming, going and being replaced itself. Each test has
   * a vault and a server of its own: what is being tested is the watch's own
   * bookkeeping, which another test's folders would disturb.
   */
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  /**
   * With `follow`, the vault is heard the way the app hears it: a stream the
   * server ends is opened again, and followed by a listing. Without, by one
   * stream and no listing at all.
   * @param {(root: string) => Promise<void>} [prepare]
   * @param {{ follow?: boolean }} [options]
   */
  async function watchedVault(prepare, { follow = false } = {}) {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-folders-'))
    const root = join(home, 'Notes')
    await mkdir(root, { recursive: true })
    await prepare?.(root)
    // A server in this process is told to watch folder by folder, which is
    // what it does on Linux anyway; a program watches however it watches.
    const server = await startServer({ vault: root, token: TOKEN, distDir: join(home, '__no_dist__'), watchMode: 'folders' })
    const followed = follow ? await followStream(server.base, TOKEN) : null
    const stream = followed ?? (await openStream(server.base, TOKEN))
    const events = stream.events
    /** How often the server made this device open its stream again and catch up. */
    const reconnects = () => followed?.state.reconnects ?? 0
    await sleep(400) // the first walk, which announces nothing
    /** @param {(event: any) => boolean} condition */
    const until = async (condition, timeoutMs = 8_000) => {
      const started = Date.now()
      while (!events.some(condition) && Date.now() - started < timeoutMs) await sleep(25)
      return events.some(condition)
    }
    const stop = async () => {
      await stream.close()
      await server.stop()
      await rm(home, { recursive: true, force: true })
    }
    return { home, root, server, events, reconnects, until, stop }
  }

  /**
   * How many folders the serving process holds an inotify watch on: this one,
   * or the server program.
   * @param {number | undefined} pid
   */
  function inotifyWatches(pid) {
    let count = 0
    for (const fd of readdirSync(`/proc/${pid}/fdinfo`)) {
      try {
        count += (readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8').match(/^inotify wd:/gm) ?? []).length
      } catch {
        // an fd closed while it was being read
      }
    }
    return count
  }

  it('watches a folder again after it is deleted and made anew in one go', async () => {
    // `git checkout`, `rsync --delete`, or `rm -rf d && mkdir d`: by the time
    // the watcher hears the folder went, a new one is already there. The old
    // watch, on the deleted folder, was kept under the name, so the new folder
    // was never watched and nothing in it was ever announced.
    const vault = await watchedVault(async (root) => {
      await mkdir(join(root, 'Journal'))
      await writeFile(join(root, 'Journal/Old.md'), '# Old\n')
    })
    try {
      // In one tick, so the new folder is there before any event is handled.
      rmSync(join(vault.root, 'Journal'), { recursive: true })
      mkdirSync(join(vault.root, 'Journal'))
      writeFileSync(join(vault.root, 'Journal/New.md'), '# New\n')

      expect(await vault.until((event) => event.type === 'upsert' && event.path === 'Journal/New.md'), JSON.stringify(vault.events)).toBe(true)
      await writeFile(join(vault.root, 'Journal/Later.md'), '# Later\n')
      expect(await vault.until((event) => event.type === 'upsert' && event.path === 'Journal/Later.md'), JSON.stringify(vault.events)).toBe(true)
      await sleep(300)
      expect(vault.events.filter((event) => event.path === 'Journal/Old.md')).toEqual([expect.objectContaining({ type: 'remove' })])
      // The folder's own watch reports the folder going under the folder's
      // own name; that is not a note called Journal/Journal.
      expect(vault.events.filter((event) => event.path === 'Journal/Journal')).toEqual([])
    } finally {
      await vault.stop()
    }
  })

  it('announces every file of a folder moved out of the vault as gone, attachments included, without a listing first', async () => {
    const vault = await watchedVault(async (root) => {
      await mkdir(join(root, 'Trip'))
      await writeFile(join(root, 'Trip/Plan.md'), '# Plan\n')
      await writeFile(join(root, 'Trip/map.png'), 'not really a png')
    })
    try {
      await rename(join(vault.root, 'Trip'), join(vault.home, 'Trip'))
      expect(await vault.until((event) => event.type === 'remove' && event.path === 'Trip/map.png'), JSON.stringify(vault.events)).toBe(true)
      expect(await vault.until((event) => event.type === 'remove' && event.path === 'Trip/Plan.md'), JSON.stringify(vault.events)).toBe(true)
    } finally {
      await vault.stop()
    }
  })

  it('watches a new folder made under the name of one just moved away, and reports the moved one only under its new name', async () => {
    // `mv Inbox Inbox-2026-12 && mkdir Inbox`: archive the month, start afresh.
    const vault = await watchedVault(async (root) => {
      await mkdir(join(root, 'Inbox'))
      await writeFile(join(root, 'Inbox/x.md'), '# x\n')
    })
    try {
      renameSync(join(vault.root, 'Inbox'), join(vault.root, 'Inbox-2026-12'))
      mkdirSync(join(vault.root, 'Inbox'))
      expect(await vault.until((event) => event.type === 'upsert' && event.path === 'Inbox-2026-12/x.md'), JSON.stringify(vault.events)).toBe(true)
      expect(await vault.until((event) => event.type === 'remove' && event.path === 'Inbox/x.md'), JSON.stringify(vault.events)).toBe(true)

      await writeFile(join(vault.root, 'Inbox/new.md'), '# new\n')
      expect(await vault.until((event) => event.type === 'upsert' && event.path === 'Inbox/new.md'), JSON.stringify(vault.events)).toBe(true)
      await writeFile(join(vault.root, 'Inbox-2026-12/x.md'), '# x, edited after the move\n')
      expect(
        await vault.until((event) => event.type === 'upsert' && event.path === 'Inbox-2026-12/x.md' && event.hash === hashOf('# x, edited after the move\n')),
        JSON.stringify(vault.events),
      ).toBe(true)
      await sleep(300)
      // Gone once, at the move, and never again from the moved folder's watch.
      expect(vault.events.filter((event) => event.path === 'Inbox/x.md')).toEqual([expect.objectContaining({ type: 'remove' })])
    } finally {
      await vault.stop()
    }
  })

  it('still hears of a folder, and of those in it, that was moved away and straight back', async () => {
    const vault = await watchedVault(async (root) => {
      await mkdir(join(root, 'Box/Sub/Deep'), { recursive: true })
    })
    try {
      renameSync(join(vault.root, 'Box'), join(vault.home, 'Box'))
      renameSync(join(vault.home, 'Box'), join(vault.root, 'Box'))
      writeFileSync(join(vault.root, 'Box/Sub/at once.md'), 'new\n')
      expect(await vault.until((event) => event.path === 'Box/Sub/at once.md', 4_000), JSON.stringify(vault.events)).toBe(true)
      await sleep(300)
      for (const path of ['Box/a.md', 'Box/Sub/b.md', 'Box/Sub/Deep/c.md']) {
        await writeFile(join(vault.root, path), 'new\n')
        expect(await vault.until((event) => event.type === 'upsert' && event.path === path, 4_000), `${path}: ${JSON.stringify(vault.events)}`).toBe(true)
      }
    } finally {
      await vault.stop()
    }
  })

  it('takes the watch again when the vault folder itself is replaced', async () => {
    // A restore from a copy (`mv Notes Notes.old && cp -a Notes.old Notes`):
    // reads find the new folder at once, and so must the watch.
    const vault = await watchedVault(
      async (root) => {
        await writeFile(join(root, 'Home.md'), '# Home\n')
      },
      { follow: true },
    )
    try {
      renameSync(vault.root, join(vault.home, 'Notes.old'))
      mkdirSync(vault.root)
      writeFileSync(join(vault.root, 'Home.md'), '# Home\n')
      await sleep(1000)
      await writeFile(join(vault.root, 'Home.md'), '# Home\n\nedited in the restored folder\n')
      expect(
        await vault.until((event) => event.type === 'upsert' && event.path === 'Home.md' && event.hash === hashOf('# Home\n\nedited in the restored folder\n')),
        JSON.stringify(vault.events),
      ).toBe(true)
      // That one may have been found by catching up. Once the device has, an
      // edit reaches it only if the new folder is being watched.
      expect(await vault.until(() => vault.reconnects() > 0), 'the device was never told to catch up').toBe(true)
      await writeFile(join(vault.root, 'Home.md'), '# Home\n\nedited again\n')
      expect(
        await vault.until((event) => event.type === 'upsert' && event.path === 'Home.md' && event.hash === hashOf('# Home\n\nedited again\n') && !event.caughtUp),
        JSON.stringify(vault.events),
      ).toBe(true)
      expect(vault.reconnects()).toBe(1)
      // The old folder is outside the vault now; what happens in it is not news.
      await writeFile(join(vault.home, 'Notes.old/Home.md'), '# Home\n\nin the old copy\n')
      await sleep(500)
      expect(vault.events.some((event) => event.hash === hashOf('# Home\n\nin the old copy\n'))).toBe(false)
      // Nor is the vault folder's own name a note that went away.
      expect(vault.events.filter((event) => event.path === 'Notes')).toEqual([])
    } finally {
      await vault.stop()
    }
  })

  it('tells every device, at once, what changed while the vault folder was being replaced', async () => {
    // Another copy of the notes put in place of the folder, and nothing
    // edited afterwards: there is no later change to announce, so what is
    // different in the new folder is all there is to hear.
    const vault = await watchedVault(
      async (root) => {
        await mkdir(join(root, 'Journal'))
        await writeFile(join(root, 'Journal/Changed.md'), '# before\n')
        await writeFile(join(root, 'Gone.md'), '# Gone\n')
        await writeFile(join(root, 'Same.md'), '# Same\n')
      },
      { follow: true },
    )
    try {
      await rename(vault.root, join(vault.home, 'Notes.old'))
      // Long enough for the server to look and find nothing there.
      await sleep(150)
      await mkdir(join(vault.root, 'Journal'), { recursive: true })
      await writeFile(join(vault.root, 'Journal/Changed.md'), '# after\n')
      await writeFile(join(vault.root, 'New.md'), '# New\n')
      await writeFile(join(vault.root, 'Same.md'), '# Same\n')

      // Sooner than the five seconds between looks at the folder: a second of
      // it is the device waiting to connect again.
      expect(await vault.until((event) => event.path === 'New.md' && event.type === 'upsert', 4_000), JSON.stringify(vault.events)).toBe(true)
      expect(await vault.until((event) => event.path === 'Journal/Changed.md' && event.hash === hashOf('# after\n'), 4_000), JSON.stringify(vault.events)).toBe(true)
      expect(await vault.until((event) => event.path === 'Gone.md' && event.type === 'remove', 4_000), JSON.stringify(vault.events)).toBe(true)
      expect(vault.events.filter((event) => event.path === 'Same.md')).toEqual([])
      // The folders inside are watched as well.
      expect(await vault.until(() => vault.reconnects() > 0)).toBe(true)
      await writeFile(join(vault.root, 'Journal/Later.md'), '# Later\n')
      expect(await vault.until((event) => event.path === 'Journal/Later.md' && !event.caughtUp), JSON.stringify(vault.events)).toBe(true)
    } finally {
      await vault.stop()
    }
  })

  it('takes the watch again when the vault folder comes back after a while away', async () => {
    // An external drive unplugged and plugged back in.
    const vault = await watchedVault(
      async (root) => {
        await writeFile(join(root, 'Home.md'), '# Home\n')
      },
      { follow: true },
    )
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = () => true
    try {
      await rename(vault.root, join(vault.home, 'Away'))
      await sleep(2500)
      // A device made to catch up now would find nothing to list.
      expect(vault.reconnects(), 'the stream was ended while the folder was missing').toBe(0)
      expect(vault.events).toEqual([])
      await writeFile(join(vault.home, 'Away/Meanwhile.md'), '# Edited on another machine\n')
      await rename(join(vault.home, 'Away'), vault.root)
      expect(await vault.until((event) => event.type === 'upsert' && event.path === 'Meanwhile.md'), JSON.stringify(vault.events)).toBe(true)
      expect(await vault.until(() => vault.reconnects() > 0)).toBe(true)
      await writeFile(join(vault.root, 'Back.md'), '# Back\n')
      expect(await vault.until((event) => event.type === 'upsert' && event.path === 'Back.md' && !event.caughtUp), JSON.stringify(vault.events)).toBe(true)
      expect(vault.reconnects(), 'told to catch up more than once').toBe(1)
    } finally {
      process.stderr.write = write
      await vault.stop()
    }
  })

  it('does not follow a link inside the vault into what it points at', async () => {
    // The listing and the file API leave links alone; the watch walked into a
    // link made while the server ran, and a link to a big tree (or to /) ran
    // the system out of watches for the real vault.
    const target = await mkdtemp(join(tmpdir(), 'spacelink-linked-'))
    for (let index = 0; index < 30; index += 1) await mkdir(join(target, `folder-${index}`))
    const vault = await watchedVault()
    try {
      const before = inotifyWatches(vault.server.pid)
      await symlink(target, join(vault.root, 'Linked'))
      await sleep(1000)
      expect(inotifyWatches(vault.server.pid) - before).toBeLessThan(5)
    } finally {
      await vault.stop()
      await rm(target, { recursive: true, force: true })
    }
  })

  it('does not watch inside a media library package, as the listing does not list it', async () => {
    const vault = await watchedVault()
    try {
      const before = inotifyWatches(vault.server.pid)
      for (let index = 0; index < 30; index += 1) await mkdir(join(vault.root, `Pictures/Family.photoslibrary/folder-${index}`), { recursive: true })
      await sleep(1000)
      expect(inotifyWatches(vault.server.pid) - before).toBeLessThan(5)
    } finally {
      await vault.stop()
    }
  })

  it('announces a file that went away once, not once per event about it', async () => {
    // `sed -i` writes a scratch file and moves it over the note: inotify
    // reports the scratch file several times, and by the time each report is
    // handled it is gone. Every one of them went out as a remove.
    const vault = await watchedVault(async (root) => {
      await mkdir(join(root, 'Old'))
      await writeFile(join(root, 'Old/c.md'), '# c\n')
      await writeFile(join(root, 'Old/d.png'), 'png')
    })
    try {
      writeFileSync(join(vault.root, 'sedA1b2C3'), '# note\n')
      writeFileSync(join(vault.root, 'sedA1b2C3'), '# note\n\nedited\n')
      renameSync(join(vault.root, 'sedA1b2C3'), join(vault.root, 'note.md'))
      expect(await vault.until((event) => event.type === 'upsert' && event.path === 'note.md'), JSON.stringify(vault.events)).toBe(true)

      await rm(join(vault.root, 'Old'), { recursive: true })
      expect(await vault.until((event) => event.type === 'remove' && event.path === 'Old/d.png'), JSON.stringify(vault.events)).toBe(true)
      await sleep(600)
      const removes = vault.events.filter((event) => event.type === 'remove').map((event) => event.path)
      expect(removes.filter((path) => path === 'sedA1b2C3').length, JSON.stringify(vault.events)).toBeLessThanOrEqual(1)
      expect(removes.filter((path) => path === 'Old/c.md'), JSON.stringify(vault.events)).toEqual(['Old/c.md'])
      expect(removes.filter((path) => path === 'Old/Old'), JSON.stringify(vault.events)).toEqual([])
      // Nor is the folder itself, reported going by its own watch and then by its parent's.
      expect(removes.filter((path) => path === 'Old'), JSON.stringify(vault.events)).toEqual([])
    } finally {
      await vault.stop()
    }
  })

  it('does not take a change to a folder itself for a note inside it that went away', async () => {
    // A folder's watch reports `chmod` or `touch` on the folder under the
    // folder's own name, as if it were an entry inside it.
    const vault = await watchedVault(async (root) => {
      await mkdir(join(root, 'Projects'))
      await writeFile(join(root, 'Projects/Plan.md'), '# Plan\n')
    })
    try {
      await chmod(join(vault.root, 'Projects'), 0o755)
      await chmod(vault.root, 0o755)
      await sleep(600)
      expect(vault.events).toEqual([])
    } finally {
      await vault.stop()
    }
  })

  it('still announces a note deleted again after it came back', async () => {
    // One remove per path must not become one remove per path for ever.
    const vault = await watchedVault(async (root) => {
      await writeFile(join(root, 'Flip.md'), '# Flip\n')
    })
    try {
      const removes = () => vault.events.filter((event) => event.type === 'remove' && event.path === 'Flip.md').length
      await unlink(join(vault.root, 'Flip.md'))
      expect(await vault.until(() => removes() === 1)).toBe(true)
      await writeFile(join(vault.root, 'Flip.md'), '# Flip\n')
      expect(await vault.until((event) => event.type === 'upsert' && event.path === 'Flip.md')).toBe(true)
      await unlink(join(vault.root, 'Flip.md'))
      expect(await vault.until(() => removes() === 2), JSON.stringify(vault.events)).toBe(true)
    } finally {
      await vault.stop()
    }
  })
})

describe.skipIf(process.platform !== 'linux')('a folder in the vault that the server is not allowed to read', { timeout: 40_000 }, () => {
  // Root reads every folder whatever its mode, so a server running as root
  // is started without the two capabilities that let it, as a normal user
  // would run it. Without `setpriv` there is no way to stand in for one.
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0
  const setpriv = ['/usr/bin/setpriv', '/bin/setpriv'].find((candidate) => existsSync(candidate))
  const runnable = !asRoot || Boolean(setpriv)

  it.skipIf(!runnable)('skips that folder, says so once, keeps the rest of the vault watched, and stays up when another such folder appears', async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

    const folder = await mkdtemp(join(tmpdir(), 'spacelink-unreadable-'))
    await writeFile(join(folder, 'a.md'), '# a\n')
    // `lost+found` at the root of every ext4 drive: owned by root, mode 700.
    await mkdir(join(folder, 'lost+found'))
    await chmod(join(folder, 'lost+found'), 0o000)
    const child = spawnServer(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN], {
      stdio: ['pipe', 'pipe', 'pipe'],
      wrap: asRoot && setpriv ? [setpriv, '--inh-caps=-all', '--bounding-set=-dac_override,-dac_read_search'] : [],
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    let exited = null
    child.on('exit', (code, signal) => {
      exited = `${code ?? signal}`
    })
    const stream = new AbortController()
    try {
      const ready = await new Promise((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => rejectPromise(new Error(`no ready line; stderr was:\n${stderr}`)), 15_000)
        let buffered = ''
        child.stdout.on('data', (chunk) => {
          buffered += String(chunk)
          const line = buffered.split('\n').find((candidate) => candidate.startsWith('{'))
          if (!line) return
          clearTimeout(timer)
          resolvePromise(JSON.parse(line))
        })
      })
      /** @type {any[]} */
      const events = []
      const response = await fetch(`${ready.url}api/events?token=${TOKEN}`, { signal: stream.signal })
      const reader = response.body.getReader()
      void (async () => {
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let end
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const line = buffer.slice(0, end).trim()
            buffer = buffer.slice(end + 2)
            if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
          }
        }
      })().catch(() => {})
      /** @param {(event: any) => boolean} condition */
      const until = async (condition, timeoutMs = 8_000) => {
        const started = Date.now()
        while (!events.some(condition) && Date.now() - started < timeoutMs) await sleep(25)
        return events.some(condition)
      }
      await sleep(500)

      await writeFile(join(folder, 'a.md'), '# a\n\nedited\n')
      expect(await until((event) => event.type === 'upsert' && event.path === 'a.md'), `events ${JSON.stringify(events)}; stderr ${stderr}`).toBe(true)

      // Another user's, or a container's, folder arriving whole while it runs.
      const staging = join(tmpdir(), `spacelink-private-${process.pid}-${Date.now()}`)
      await mkdir(staging)
      // Write and search but no read: the server cannot list it, and a
      // normal user can still move it (moving a folder to another parent
      // rewrites its `..`, which needs write permission on the folder).
      await chmod(staging, 0o300)
      await rename(staging, join(folder, 'private'))
      await sleep(800)
      expect(exited, `the server stopped; stderr ${stderr}`).toBeNull()
      expect((await fetch(`${ready.url}api/health`)).status).toBe(200)

      await writeFile(join(folder, 'new.md'), '# new\n')
      expect(await until((event) => event.type === 'upsert' && event.path === 'new.md'), `events ${JSON.stringify(events)}; stderr ${stderr}`).toBe(true)
      expect(stderr).not.toMatch(/stopped watching the vault/)
      expect(stderr.match(/lost\+found/g) ?? [], stderr).toHaveLength(1)
    } finally {
      stream.abort()
      child.kill('SIGKILL')
      await chmod(join(folder, 'lost+found'), 0o700).catch(() => {})
      await chmod(join(folder, 'private'), 0o700).catch(() => {})
      await rm(folder, { recursive: true, force: true })
    }
  })

  it.skipIf(!runnable)('keeps trying, quietly, to watch a vault folder it may not read, and makes the devices catch up once it may', async () => {
    const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const home = await mkdtemp(join(tmpdir(), 'spacelink-locked-vault-'))
    const folder = join(home, 'Notes')
    await mkdir(join(folder, 'lost+found'), { recursive: true })
    await writeFile(join(folder, 'a.md'), '# a\n')
    await chmod(join(folder, 'lost+found'), 0o000)
    await chmod(folder, 0o000)
    const child = spawnServer(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN], {
      stdio: ['pipe', 'pipe', 'pipe'],
      wrap: asRoot && setpriv ? [setpriv, '--inh-caps=-all', '--bounding-set=-dac_override,-dac_read_search'] : [],
    })
    /** @type {Awaited<ReturnType<typeof followStream>> | undefined} */
    let device
    try {
      const { ready, stderr } = await readReady(child)
      device = await followStream(String(ready.url).replace(/\/$/, ''), TOKEN)
      const { events, state } = device
      /** @param {() => boolean} condition */
      const until = async (condition, timeoutMs = 10_000) => {
        const started = Date.now()
        while (!condition() && Date.now() - started < timeoutMs) await sleep(25)
        return condition()
      }
      const live = (/** @type {string} */ path) => () => events.some((event) => event.path === path && !event.caughtUp)
      const told = () => `events ${JSON.stringify(events)}; stderr ${stderr()}`

      await sleep(1200)
      expect(stderr().match(/could not watch the vault/g), stderr()).toHaveLength(1)
      expect(state.reconnects, 'told to catch up on a vault that cannot be read').toBe(0)

      await chmod(folder, 0o755)
      expect(await until(() => state.reconnects > 0), told()).toBe(true)
      expect(events, told()).toContainEqual(expect.objectContaining({ type: 'upsert', path: 'a.md' }))
      await writeFile(join(folder, 'b.md'), '# b\n')
      expect(await until(live('b.md')), told()).toBe(true)

      // Taken again, the watch does not repeat what it said about the one
      // folder it may not read.
      await rename(folder, join(home, 'Away'))
      await sleep(300)
      await rename(join(home, 'Away'), folder)
      expect(await until(() => state.reconnects > 1), told()).toBe(true)
      await writeFile(join(folder, 'c.md'), '# c\n')
      expect(await until(live('c.md')), told()).toBe(true)
      expect(stderr().match(/lost\+found/g), stderr()).toHaveLength(1)
      expect(stderr().match(/could not watch the vault/g), stderr()).toHaveLength(1)
    } finally {
      await device?.close()
      child.kill('SIGKILL')
      await chmod(folder, 0o755).catch(() => {})
      await chmod(join(folder, 'lost+found'), 0o700).catch(() => {})
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.platform === 'win32')('a note with permissions of its own', { timeout: 30_000 }, () => {
  it('keeps them when it is saved', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-modes-'))
    const child = spawnServer(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    try {
      const { ready } = await readReady(child)
      const saved = async (/** @type {string} */ name) => {
        const answer = await fetch(`${ready.url}api/file?path=${name}`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${TOKEN}` },
          body: 'new text',
        })
        expect(answer.status).toBe(200)
        expect(await readFile(join(folder, name), 'utf8')).toBe('new text')
        return (await stat(join(folder, name))).mode & 0o777
      }
      // Its owner's alone, shared with a group past the usual umask, and closed to changes.
      for (const mode of [0o600, 0o664, 0o444]) {
        await writeFile(join(folder, 'Own.md'), 'old text')
        await chmod(join(folder, 'Own.md'), mode)
        expect((await saved('Own.md')).toString(8)).toBe(mode.toString(8))
        await rm(join(folder, 'Own.md'))
      }
      // Root gives a note back to whom it belongs.
      if (process.getuid?.() === 0) {
        await writeFile(join(folder, 'Theirs.md'), 'old text', { mode: 0o600 })
        await chown(join(folder, 'Theirs.md'), 1234, 2345)
        expect((await saved('Theirs.md')).toString(8)).toBe('600')
        const { uid, gid } = await stat(join(folder, 'Theirs.md'))
        expect([uid, gid]).toEqual([1234, 2345])
      }
      await writeFile(join(folder, 'Usual.md'), 'x')
      expect(await saved('New.md')).toBe((await stat(join(folder, 'Usual.md'))).mode & 0o777)
    } finally {
      child.kill('SIGKILL')
      await rm(folder, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.platform !== 'linux')('a note that the server is not allowed to read', { timeout: 30_000 }, () => {
  // As above: root reads a mode-000 file anyway, so a server running as root
  // is started without the capabilities that let it.
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0
  const setpriv = ['/usr/bin/setpriv', '/bin/setpriv'].find((candidate) => existsSync(candidate))
  const runnable = !asRoot || Boolean(setpriv)

  // `If-Match: *` promises never to replace anything. A note the server
  // cannot read is still there, so it is refused, and so is any other
  // precondition about bytes the server cannot see; nothing is overwritten
  // or deleted.
  it.skipIf(!runnable)('is still there for If-Match, and is neither replaced nor deleted', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-locked-'))
    const locked = join(folder, 'Locked.md')
    await writeFile(locked, 'precious notes')
    await chmod(locked, 0o000)
    const child = spawnServer(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN], {
      stdio: ['pipe', 'pipe', 'pipe'],
      wrap: asRoot && setpriv ? [setpriv, '--inh-caps=-all', '--bounding-set=-dac_override,-dac_read_search'] : [],
    })
    try {
      const { ready } = await readReady(child)
      const put = (/** @type {string} */ ifMatch) =>
        fetch(`${ready.url}api/file?path=Locked.md`, { method: 'PUT', headers: { authorization: `Bearer ${TOKEN}`, 'if-match': ifMatch }, body: 'new device text' })
      const star = await put('*')
      expect(star.status).toBe(409)
      expect((await star.json()).error).toBe('That file already exists.')
      expect((await put('""')).status).toBe(409)
      expect((await put(`"${hashOf(Buffer.from('precious notes'))}"`)).status).toBe(409)
      const removed = await fetch(`${ready.url}api/file?path=Locked.md`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${TOKEN}`, 'if-match': '""' },
      })
      expect(removed.status).toBe(409)
      const renamed = await fetch(`${ready.url}api/rename`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'if-match': '""' },
        body: JSON.stringify({ from: 'Locked.md', to: 'Moved.md' }),
      })
      expect(renamed.status).toBe(409)
      expect(await renamed.json()).toEqual({ error: 'The file changed since you last read it.', currentHash: '' })
      await chmod(locked, 0o600)
      expect(await readFile(locked, 'utf8')).toBe('precious notes')
    } finally {
      child.kill('SIGKILL')
      await chmod(locked, 0o600).catch(() => {})
      await rm(folder, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.platform !== 'linux')('the number of files the server may hold open', { timeout: 30_000 }, () => {
  const prlimit = ['/usr/bin/prlimit', '/bin/prlimit'].find((candidate) => existsSync(candidate))

  // Every connection, change stream and file being read takes a descriptor,
  // and a soft limit of 256 is reached by a few hundred devices and tabs.
  // Node raises the soft limit to the hard one when it starts.
  it.skipIf(!prlimit)('is raised from the soft limit to the hard one at start', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-files-'))
    const child = spawnServer(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN], {
      stdio: ['pipe', 'pipe', 'pipe'],
      wrap: [prlimit, '--nofile=256:4096', '--'],
    })
    try {
      await readReady(child)
      const limits = await readFile(`/proc/${child.pid}/limits`, 'utf8')
      expect(limits).toMatch(/^Max open files\s+4096\s+4096\s/m)
    } finally {
      child.kill('SIGKILL')
      await rm(folder, { recursive: true, force: true })
    }
  })
})

describe('a device that goes away half-way through the bundle', () => {
  itInProcess('drives the handler with a stand-in response that never drains', 'releases the handler instead of waiting forever for a drain', async () => {
    // A response whose buffer is always full and whose socket then closes:
    // the `drain` the handler used to wait for is never coming.
    const { EventEmitter } = await import('node:events')
    const response = Object.assign(new EventEmitter(), {
      headersSent: false,
      destroyed: false,
      writableEnded: false,
      writeHead() {
        this.headersSent = true
      },
      write() {
        return false
      },
      end() {
        this.writableEnded = true
      },
    })
    const request = { method: 'GET', url: '/api/bundle', headers: { authorization: `Bearer ${TOKEN}` } }

    const handled = sync.handle(request, response)
    await new Promise((resolve) => setTimeout(resolve, 50))
    response.destroyed = true
    response.emit('close')

    const outcome = await Promise.race([handled.then(() => 'released'), new Promise((resolve) => setTimeout(() => resolve('stuck'), 2_000))])
    expect(outcome).toBe('released')
    expect(response.writableEnded).toBe(false) // nothing was written to a closed socket
  })
})

describe('a request that is not an address', () => {
  it('survives GET /%ZZ without a token, and keeps serving', async () => {
    // Nothing checks the token before the static file server, so anyone on
    // the network could send this; it used to reject the handler's promise,
    // which nobody awaited, and Node ended the process.
    const bad = await fetch(`${base}/%ZZ`)
    expect(bad.status).toBe(400)
    expect((await fetch(`${base}/api/health`)).status).toBe(200)
  })

  itInProcess('makes the server\'s store throw from inside', 'keeps the message of an error nobody planned for to itself — it names the vault on disk', async () => {
    const list = sync.store.list
    sync.store.list = async () => {
      throw new Error(`EACCES: permission denied, scandir '${vault}'`)
    }
    try {
      const response = await call('/api/files')
      expect(response.status).toBe(500)
      const text = await response.text()
      expect(text).not.toContain(vault)
      expect(JSON.parse(text)).toEqual({ error: 'Something went wrong.' })
    } finally {
      sync.store.list = list
    }
  })

  it('answers a rename with a body that is not JSON with a 400, not a stack trace', async () => {
    const response = await call('/api/rename', { method: 'POST', body: '{not json' })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/JSON/)
  })
})

describe('a request path that begins with two slashes', () => {
  it('is a path, not the start of a host', async () => {
    // `GET //` used to throw "Invalid URL" out of the request handler, which
    // nobody awaited: the process ended. Anyone who can reach the port could
    // send it, and a browser will, for a link written `//something`.
    const doubled = await fetch(`${base}//`)
    const single = await fetch(`${base}/`)
    expect(doubled.status).toBe(single.status)
    expect(doubled.status).toBeLessThan(500)
    expect((await fetch(`${base}///`)).status).toBeLessThan(500)
    expect((await fetch(`${base}//assets/app.js`)).status).toBeLessThan(500)
  })

  it('does not let a doubled slash reach the API under another name', async () => {
    // Parsed as a host, `//api/health` became `/health` and fell through to the
    // static files — the API answering at a path that is not its own, or not
    // answering at one that is, are both ways to be wrong.
    const health = await fetch(`${base}//api/health`)
    expect(health.status).toBeLessThan(500)
    // Whatever it answers, it is not the health endpoint answering.
    expect(await health.text()).not.toMatch(/"service"\s*:\s*"spacelink"/)

    // …while the API itself is unmoved.
    expect((await fetch(`${base}/api/health`)).status).toBe(200)
    expect((await call('/api/files')).status).toBe(200)
  })
})

describe('two devices saving the same note at the same moment', () => {
  itInProcess('calls VaultStore directly; the HTTP test below covers it', 'lets exactly one conditional write through at the store', async () => {
    const store = new VaultStore(vault)
    const { hash } = await store.read('Home.md')
    const results = await Promise.allSettled([
      store.write('Home.md', Buffer.from('device A edit\n'), hash),
      store.write('Home.md', Buffer.from('device B edit\n'), hash),
    ])
    const conflicts = results.filter((result) => result.status === 'rejected' && result.reason instanceof VaultConflictError)
    expect(conflicts, JSON.stringify(results)).toHaveLength(1)
    const winner = results.findIndex((result) => result.status === 'fulfilled')
    expect(await onDisk('Home.md')).toBe(winner === 0 ? 'device A edit\n' : 'device B edit\n')
  })

  it('answers one PUT with 200 and the other with 409 over HTTP', async () => {
    const etag = (await call('/api/file?path=Home.md')).headers.get('etag')
    const [a, b] = await Promise.all([
      call('/api/file?path=Home.md', { method: 'PUT', headers: { 'if-match': etag, 'x-spacelink-client': 'device-a' }, body: 'device A edit\n' }),
      call('/api/file?path=Home.md', { method: 'PUT', headers: { 'if-match': etag, 'x-spacelink-client': 'device-b' }, body: 'device B edit\n' }),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    const refused = a.status === 409 ? a : b
    expect((await refused.json()).currentHash).toBe(hashOf(await onDisk('Home.md')))
  })
})

// Several AIs that take the same task save its note at the same moment. The one
// answer of 200 is what tells which of them has it.
describe('twenty devices saving the same note at the same moment', () => {
  /** @param {string} condition what every one of them sends as `If-Match` */
  async function saveAtOnce(condition) {
    const texts = Array.from({ length: 20 }, (_, index) => `# Race\n\nclaimed by ${index}\n`)
    const answers = await Promise.all(
      texts.map(async (body, index) => {
        const headers = { 'if-match': condition, 'x-spacelink-client': `device-${index}` }
        const response = await call('/api/file?path=Race.md', { method: 'PUT', headers, body })
        return { status: response.status, etag: response.headers.get('etag'), said: await response.json() }
      }),
    )
    expect(answers.map(({ status }) => status).sort()).toEqual([200, ...Array(19).fill(409)])
    const winner = answers.findIndex(({ status }) => status === 200)
    const hash = hashOf(texts[winner])
    expect(await onDisk('Race.md')).toBe(texts[winner])
    expect(answers[winner]).toMatchObject({ etag: `"${hash}"`, said: { path: 'Race.md', hash } })
    // Each of the others is told what is there instead.
    for (const { status, said } of answers) if (status === 409) expect(said.currentHash).toBe(hash)
  }

  afterEach(() => rm(join(vault, 'Race.md'), { force: true }))

  it('lets exactly one of them replace the version they all read', async () => {
    await writeFile(join(vault, 'Race.md'), '# Race\n')
    await saveAtOnce(`"${hashOf('# Race\n')}"`)
  })

  it('lets exactly one of them make it', () => saveAtOnce('*'))
})

describe('a link inside the vault', () => {
  /** @type {string} */
  let outside

  beforeAll(async () => {
    outside = await mkdtemp(join(tmpdir(), 'spacelink-outside-'))
    await writeFile(join(outside, 'secret.md'), 'top secret\n')
    await writeFile(join(outside, 'victim.md'), 'keep me\n')
    await symlink(outside, join(vault, 'link'))
    await symlink(join(vault, 'Ideas'), join(vault, 'Alias'))
  })

  afterAll(async () => {
    await unlink(join(vault, 'link')).catch(() => {})
    await unlink(join(vault, 'Alias')).catch(() => {})
    await rm(outside, { recursive: true, force: true })
  })

  it('is not read through, whatever it points at', async () => {
    const read = await call(`/api/file?path=${encodeURIComponent('link/secret.md')}`)
    expect(read.status).toBe(400)
    expect(JSON.stringify(await read.json())).not.toContain(outside)
  })

  it('is not written or deleted through', async () => {
    const write = await call(`/api/file?path=${encodeURIComponent('link/planted.md')}`, { method: 'PUT', body: 'planted' })
    expect(write.status).toBe(400)
    await expect(readFile(join(outside, 'planted.md'), 'utf8')).rejects.toThrow()

    const remove = await call(`/api/file?path=${encodeURIComponent('link/victim.md')}`, { method: 'DELETE' })
    expect(remove.status).toBe(400)
    expect(await readFile(join(outside, 'victim.md'), 'utf8')).toBe('keep me\n')
  })

  it('is absent from the listing and from the file API alike', async () => {
    const { files } = await (await call('/api/files')).json()
    const paths = files.map((file) => file.path)
    expect(paths).toContain('Ideas/Seed.md')
    expect(paths.some((path) => path.startsWith('Alias/') || path.startsWith('link/'))).toBe(false)
    expect((await call(`/api/file?path=${encodeURIComponent('Alias/Seed.md')}`)).status).toBe(400)
  })

  // A link to nothing leads nowhere, so there is nothing to read through: it
  // answers as a missing file does, and a save replaces the link itself with
  // the note (a rename over a link moves onto the link, never its target).
  it('that points at nothing counts as a missing file', async () => {
    await symlink(join(outside, 'not-there.md'), join(vault, 'dangling.md'))
    try {
      const read = await call(`/api/file?path=dangling.md`)
      expect(read.status).toBe(404)
      expect((await read.json()).error).toBe('"dangling.md" is not in the vault.')
      expect((await call(`/api/file?path=dangling.md`, { method: 'DELETE' })).status).toBe(404)

      const write = await call(`/api/file?path=dangling.md`, { method: 'PUT', body: 'x' })
      expect(write.status).toBe(200)
      expect((await stat(join(vault, 'dangling.md'))).isFile()).toBe(true)
      expect(await onDisk('dangling.md')).toBe('x')
      await expect(readFile(join(outside, 'not-there.md'), 'utf8')).rejects.toThrow()
    } finally {
      await rm(join(vault, 'dangling.md'), { force: true })
    }
  })
})

describe('what the watcher tells the other devices', { timeout: 20_000 }, () => {
  /** @type {any[]} */
  let captured = []
  /** @type {Awaited<ReturnType<typeof openStream>>} */
  let stream
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  /** @param {() => boolean} condition */
  async function until(condition, timeoutMs = 8_000) {
    const started = Date.now()
    while (!condition() && Date.now() - started < timeoutMs) await sleep(25)
    return condition()
  }

  // What a device hears is what its change stream carries, so that is the tap.
  beforeAll(async () => {
    stream = await openStream(base, TOKEN)
    captured = stream.events
  })
  afterAll(async () => {
    await stream.close()
  })
  beforeEach(() => {
    captured.length = 0
  })

  it('announces a note that was deleted and then put back with the same bytes after an API write', async () => {
    const body = '# Home\n\nsaved by device A\n'
    await call('/api/file?path=Home.md', { method: 'PUT', headers: { 'x-spacelink-client': 'device-a' }, body })
    await sleep(400) // the watcher's echo of that write goes by, suppressed as it should be
    captured.length = 0

    // `git stash`, or an editor that saves by delete-and-create. The event is
    // put through the watcher by hand as well, when the server is in this
    // process: Node's emulated recursive watch on Linux loses a file after an
    // atomic replace, and this test is about what the server says when told,
    // not whether the emulation tells it. A server program has to hear it.
    await unlink(join(vault, 'Home.md'))
    watcher?.emit('change', 'rename', 'Home.md')
    expect(
      await until(() => captured.some((event) => event.type === 'remove' && event.path === 'Home.md')),
      `events after the delete: ${JSON.stringify(captured)}`,
    ).toBe(true)
    await writeFile(join(vault, 'Home.md'), body)
    watcher?.emit('change', 'rename', 'Home.md')

    // The same bytes as device A's write — but every device was just told the
    // note is gone, so this is news, not an echo.
    const back = await until(() => captured.some((event) => event.type === 'upsert' && event.path === 'Home.md'))
    expect(back, `events after the file came back: ${JSON.stringify(captured)}`).toBe(true)
  })

  /**
   * Put `body` at `name` the way an atomic-save editor does: a scratch file
   * beside it, renamed over it. Told to the watcher by hand as well, for the
   * reason the test above gives.
   * @param {string} name
   * @param {string} body
   */
  async function saveFromOutside(name, body) {
    const scratch = join(vault, `.outside-${process.pid}.tmp`)
    await writeFile(scratch, body)
    await rename(scratch, join(vault, name))
    watcher?.emit('change', 'rename', name)
  }

  it('announces an outside undo back to the text an API save wrote a moment ago', async () => {
    const first = '# Home\n\nv1\n'
    const second = '# Home\n\nv2\n'
    await call('/api/file?path=Home.md', { method: 'PUT', headers: { 'x-spacelink-client': 'device-a' }, body: first })
    await sleep(600) // the watcher's echo of that write goes by, suppressed as it should be
    captured.length = 0

    // An editor on the sharing PC saves, and every device is told.
    await saveFromOutside('Home.md', second)
    expect(
      await until(() => captured.some((event) => event.type === 'upsert' && event.path === 'Home.md' && event.hash === hashOf(second))),
      `events after the outside save: ${JSON.stringify(captured)}`,
    ).toBe(true)
    await sleep(600)

    // Then it undoes. The file holds the API's bytes again, but every device
    // was just told it holds the editor's: this is news, not an echo.
    await saveFromOutside('Home.md', first)
    expect(
      await until(() => captured.some((event) => event.type === 'upsert' && event.path === 'Home.md' && event.hash === hashOf(first)), 3_000),
      `events after the undo: ${JSON.stringify(captured)}`,
    ).toBe(true)
  })

  it('announces a save that a program on the sharing PC put back over the next one', async () => {
    // Many notes at once, so that the watcher is still behind when it happens:
    // once it has read the later save, the earlier one is news to it anyway.
    const names = Array.from({ length: 40 }, (_, index) => `put back ${index}.md`)
    const saved = (name, body) =>
      call(`/api/file?path=${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'x-spacelink-client': 'device-a' }, body })
    const lastHeard = (name) => captured.filter((event) => event.path === name).at(-1)
    try {
      await Promise.all(names.map((name) => saved(name, 'first save\n')))
      await Promise.all(
        names.map(async (name) => {
          await saved(name, 'second save\n')
          writeFileSync(join(vault, name), 'first save\n')
        }),
      )
      const stale = () => names.filter((name) => lastHeard(name)?.hash !== hashOf('first save\n'))
      await until(() => stale().length === 0, 3_000)
      expect(stale(), 'every device still shows the second save of these').toEqual([])
    } finally {
      await Promise.all(names.map((name) => rm(join(vault, name), { force: true })))
      await until(() => names.every((name) => lastHeard(name)?.type === 'remove'), 3_000)
    }
  })

  it('announces a second outside delete of a note an API delete removed and the host put back', async () => {
    expect((await call('/api/file?path=Home.md', { method: 'DELETE', headers: { 'x-spacelink-client': 'device-a' } })).status).toBe(200)
    await sleep(600)
    captured.length = 0

    await saveFromOutside('Home.md', '# Home\n\nrestored from the trash\n')
    expect(
      await until(() => captured.some((event) => event.type === 'upsert' && event.path === 'Home.md')),
      `events after the restore: ${JSON.stringify(captured)}`,
    ).toBe(true)
    await sleep(600)

    await unlink(join(vault, 'Home.md'))
    watcher?.emit('change', 'rename', 'Home.md')
    expect(
      await until(() => captured.some((event) => event.type === 'remove' && event.path === 'Home.md'), 3_000),
      `events after the second delete: ${JSON.stringify(captured)}`,
    ).toBe(true)
  })

  it('does not echo an API rename back as an anonymous write of the new name', async () => {
    const response = await call('/api/rename', {
      method: 'POST',
      headers: { 'x-spacelink-client': 'device-a', 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'Ideas/Seed.md', to: 'Ideas/Moved.md' }),
    })
    expect(response.status).toBe(200)
    await sleep(1_000)
    // The renaming device has its note marked unsaved until its own save
    // lands; an origin-less upsert would read to it as somebody else's edit.
    const stray = captured.filter((event) => event.type === 'upsert' && event.path === 'Ideas/Moved.md' && !event.origin)
    expect(stray, `all events: ${JSON.stringify(captured)}`).toEqual([])
    expect(captured.some((event) => event.type === 'rename' && event.to === 'Ideas/Moved.md' && event.origin === 'device-a')).toBe(true)
  })

  it('neither announces nor serves a note in a hidden folder, which the listing leaves out', async () => {
    await mkdir(join(vault, '.github'), { recursive: true })
    await writeFile(join(vault, '.github/notes.md'), '# not a note\n')
    try {
      await sleep(600)
      const { files } = await (await call('/api/files')).json()
      expect(files.map((file) => file.path)).not.toContain('.github/notes.md')
      expect(captured.some((event) => event.path === '.github/notes.md')).toBe(false)
      expect((await call(`/api/file?path=${encodeURIComponent('.github/notes.md')}`)).status).toBe(400)
    } finally {
      await rm(join(vault, '.github'), { recursive: true, force: true })
    }
  })

  it('does not announce a folder as a removed note', async () => {
    await mkdir(join(vault, 'Fresh Folder'), { recursive: true })
    try {
      await sleep(600)
      expect(captured.filter((event) => event.path === 'Fresh Folder')).toEqual([])
    } finally {
      await rm(join(vault, 'Fresh Folder'), { recursive: true, force: true })
    }
  })
})

describe('a big file copied into the vault on the sharing PC', { timeout: 60_000 }, () => {
  /** @type {Awaited<ReturnType<typeof openStream>>} */
  let stream
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  /** @param {() => boolean} condition */
  async function until(condition, timeoutMs = 8_000) {
    const started = Date.now()
    while (!condition() && Date.now() - started < timeoutMs) await sleep(25)
    return condition()
  }

  beforeAll(async () => {
    stream = await openStream(base, TOKEN)
  })
  afterAll(async () => {
    await stream.close()
  })
  beforeEach(() => {
    stream.events.length = 0
  })

  it('announces an attachment over 2 GiB as there, never as gone', async () => {
    // Sparse, so it costs no disk: what matters is the size the watcher sees.
    const scratch = join(vault, '.download.part')
    await writeFile(scratch, '')
    const { truncate } = await import('node:fs/promises')
    await truncate(scratch, 2_300_000_000)
    await rename(scratch, join(vault, 'lecture.mp4'))
    try {
      const heard = await until(() => stream.events.some((event) => event.path === 'lecture.mp4'), 30_000)
      await sleep(500)
      const about = stream.events.filter((event) => event.path === 'lecture.mp4')
      expect(heard, 'nothing was announced about the new attachment').toBe(true)
      // It is in every listing; telling every device it is gone hid it from
      // their trees and embeds until each one reloaded.
      expect(about.filter((event) => event.type === 'remove'), JSON.stringify(about)).toEqual([])
      expect(about.some((event) => event.type === 'upsert')).toBe(true)
      const { files } = await (await call('/api/files')).json()
      expect(files.map((file) => file.path)).toContain('lecture.mp4')
    } finally {
      await rm(join(vault, 'lecture.mp4'), { force: true })
      await rm(scratch, { force: true })
    }
  })

  it('keeps nobody waiting for a big recording that is still being written', async () => {
    // Read whole at each change, one of a few GiB took seconds at a time, and
    // every note edited meanwhile waited behind it; past the echo window, a
    // device's own save came back to it as somebody else's.
    const { open, truncate } = await import('node:fs/promises')
    await writeFile(join(vault, 'rec.mkv'), '')
    await truncate(join(vault, 'rec.mkv'), 3 * 2 ** 30)
    const recording = await open(join(vault, 'rec.mkv'), 'r+')
    let on = true
    const started = Date.now()
    const writing = (async () => {
      for (let index = 0; on; index += 1) {
        await recording.write(Buffer.from([index & 255]), 0, 1, index * 4096)
        await sleep(20)
      }
    })()
    try {
      expect(await until(() => stream.events.some((event) => event.path === 'rec.mkv'))).toBe(true)
      for (let index = 0; index < 3; index += 1) {
        await writeFile(join(vault, `during ${index}.md`), 'edited on the host\n')
        const heard = await until(() => stream.events.some((event) => event.path === `during ${index}.md`), 1_000)
        expect(heard, 'a note edited on the host waited behind the recording').toBe(true)
        await sleep(400)
      }
      await call('/api/file?path=mine.md', { method: 'PUT', body: `mine ${started}`, headers: { 'x-spacelink-client': 'pc1' } })
      await sleep(600)
      on = false
      await writing
      await recording.close()
      await sleep(1_300)
      expect(stream.events.filter((event) => event.path === 'mine.md').map((event) => event.origin)).toEqual(['pc1'])

      // Announced as it grows, but not for every chunk, and as it ended up.
      const about = stream.events.filter((event) => event.path === 'rec.mkv')
      expect(about.length).toBeLessThanOrEqual(Math.ceil((Date.now() - started) / 1000) + 1)
      const { files } = await (await call('/api/files')).json()
      expect(about.at(-1)).toEqual({ type: 'upsert', path: 'rec.mkv', hash: files.find((file) => file.path === 'rec.mkv').hash })

      // Renamed by a device, it is that device's change and nobody else's.
      stream.events.length = 0
      const renamed = await call('/api/rename', {
        method: 'POST',
        body: JSON.stringify({ from: 'rec.mkv', to: 'done.mkv' }),
        headers: { 'x-spacelink-client': 'pc1' },
      })
      expect(renamed.status).toBe(200)
      await sleep(1_300)
      expect(stream.events).toEqual([{ type: 'rename', from: 'rec.mkv', to: 'done.mkv', origin: 'pc1' }])
    } finally {
      on = false
      await writing
      await recording.close().catch(() => {})
      for (const name of ['rec.mkv', 'done.mkv', 'mine.md', 'during 0.md', 'during 1.md', 'during 2.md']) {
        await rm(join(vault, name), { force: true })
      }
    }
  })

  it('still tells the other devices about a note edited while the copy is under way', async () => {
    const { open } = await import('node:fs/promises')
    const chunk = Buffer.alloc(4 * 1024 * 1024, 7)
    const video = await open(join(vault, 'video.mp4'), 'w')
    let edited = 0
    /** @type {Promise<number> | null} */
    let arrival = null
    try {
      for (let index = 0; index < 128; index += 1) {
        await video.write(chunk)
        await sleep(5)
        if (index === 20) {
          await writeFile(join(vault, '.todo.tmp'), 'edited on the host\n')
          await rename(join(vault, '.todo.tmp'), join(vault, 'todo.md'))
          edited = Date.now()
          const announced = () => stream.events.some((event) => event.type === 'upsert' && event.path === 'todo.md')
          arrival = until(announced, 20_000).then((heard) => (heard ? Date.now() : Number.POSITIVE_INFINITY))
        }
      }
      await video.close()
      const late = (await arrival) - edited
      expect(late, 'the note edit was never announced').toBeLessThan(Number.POSITIVE_INFINITY)
      // Every chunk of the video used to be its own turn, each one hashing the
      // whole file so far, and the note waited behind all of them: seconds,
      // past the 4 s echo window, on a 512 MiB copy.
      expect(late, `announced ${late} ms after the edit`).toBeLessThan(2_500)
    } finally {
      await video.close().catch(() => {})
      await rm(join(vault, 'video.mp4'), { force: true })
      await rm(join(vault, 'todo.md'), { force: true })
    }
  })
})

describe('a path that names a folder, or runs through a file', () => {
  it('is refused with a 4xx that does not reveal where the vault is on disk', async () => {
    const attempts = [
      call('/api/file?path=Ideas', { method: 'DELETE' }),
      call('/api/file?path=Ideas', { method: 'PUT', body: 'x' }),
      call('/api/rename', { method: 'POST', body: JSON.stringify({ from: 'Ideas/Seed.md', to: 'Home.md/Seed.md' }) }),
      call(`/api/file?path=${encodeURIComponent('Home.md/inside.md')}`, { method: 'PUT', body: 'x' }),
    ]
    for (const response of await Promise.all(attempts)) {
      const text = await response.text()
      expect(response.status, text).toBeGreaterThanOrEqual(400)
      expect(response.status, text).toBeLessThan(500)
      expect(text).not.toContain(vault)
    }
    expect(await onDisk('Ideas/Seed.md')).toBe('# Seed\n')
    expect(await onDisk('Home.md')).toContain('# Home')
  })
})

/**
 * Accounts: the same login, on every device, reaching one person's notes.
 *
 * The server has always served one folder behind one long random token. That
 * works for a machine you own and fails for the thing people actually want —
 * to sign in on the Mac and the phone and see the same notes. So a second
 * credential was added at the same door, and the whole risk of that change is
 * *leakage*: one account reaching another's notes, or hearing another's edits.
 *
 * These run against a second server with three accounts and three folders,
 * because that is the only arrangement in which leakage can be observed at
 * all. Nothing here is mocked — real HTTP, real password hashes, real files.
 */
describe('signing in with an account', { timeout: 40_000 }, () => {
  const MY_PASSWORD = 'a long enough password'
  const THEIR_PASSWORD = 'another long password'

  /** @type {string} */ let home
  /** @type {string} */ let accountsFile
  /** @type {string} */ let primaryVault
  /** @type {string} */ let myVault
  /** @type {string} */ let theirVault
  /** @type {string} */ let teamVault
  /** @type {import('./testing/serverUnderTest.mjs').RunningServer} */ let accounts
  /** @type {string} */ let at
  /** The server object when it runs in this process, else null. @type {any} */ let accountsSync

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-accounts-'))
    accountsFile = join(home, 'accounts.json')
    primaryVault = join(home, 'Primary')
    myVault = join(home, 'MyNotes')
    theirVault = join(home, 'TheirNotes')
    teamVault = join(home, 'TeamNotes')
    for (const folder of [primaryVault, myVault, theirVault, teamVault]) await mkdir(folder, { recursive: true })
    await writeFile(join(teamVault, 'Plan.md'), '# Plan\n')
    await writeFile(join(primaryVault, 'Shared.md'), '# Shared\n')
    await writeFile(join(myVault, 'Mine.md'), '# Mine\n')
    await writeFile(join(theirVault, 'Theirs.md'), '# Theirs\n')

    await addAccount({ file: accountsFile, email: 'me@example.com', password: MY_PASSWORD, vault: myVault })
    // Stored as typed, matched case-insensitively — a person signing in from a
    // phone keyboard should not be told their address does not exist.
    await addAccount({ file: accountsFile, email: 'You@Example.com', password: THEIR_PASSWORD, vault: theirVault })
    await addAccount({ file: accountsFile, email: 'shared@example.com', password: MY_PASSWORD, vault: primaryVault })
    // Its own account, so the wrong guesses the timing check makes are not
    // added to another test's run and tripping the rate limiter.
    await addAccount({ file: accountsFile, email: 'timing@example.com', password: MY_PASSWORD, vault: myVault })
    await addAccount({ file: accountsFile, email: 'clears@example.com', password: MY_PASSWORD, vault: myVault })
    // Two people, one folder — and not the folder the server was started on.
    await addAccount({ file: accountsFile, email: 'ana@example.com', password: MY_PASSWORD, vault: teamVault })
    await addAccount({ file: accountsFile, email: 'budi@example.com', password: MY_PASSWORD, vault: teamVault })
    // Its own account: this one's password gets changed out from under it.
    await addAccount({ file: accountsFile, email: 'revoked@example.com', password: MY_PASSWORD, vault: primaryVault })
    // Its own account too: this one holds a stream open while the accounts
    // file is unreadable, which is not a state to leave another test in.
    await addAccount({ file: accountsFile, email: 'fragile@example.com', password: MY_PASSWORD, vault: myVault })

    accounts = await startServer({
      vault: primaryVault,
      token: TOKEN,
      distDir: join(home, '__no_dist__'),
      accountsFile,
    })
    at = accounts.base
    accountsSync = accounts.inProcess
  })

  afterAll(async () => {
    await accounts.stop()
    await rm(home, { recursive: true, force: true })
  })

  /** @param {string} email @param {string} password */
  const login = (email, password, headers = {}) =>
    fetch(`${at}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ email, password }),
    })

  /** @param {string} email @param {string} password */
  async function signIn(email, password) {
    const response = await login(email, password)
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(200)
    return body
  }

  /** @param {string} token @param {string} path */
  const as = (token, path, init = {}) =>
    fetch(`${at}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } })

  /** The note names a credential can see, which is the whole question here. */
  async function notesFor(token) {
    const response = await as(token, '/api/files')
    expect(response.status).toBe(200)
    const { files } = await response.json()
    return files.map((file) => file.path).sort()
  }

  /**
   * A live change stream, collecting into an array the test can read.
   *
   * Deliberately not the outer `waitFor`: the interesting assertion here is
   * that something *never* arrives, which needs the events kept rather than a
   * promise that resolves on the first match.
   *
   * @param {string} token
   */
  const streamFor = (token) => openStream(at, token)

  const settle = (ms = 400) => new Promise((done) => setTimeout(done, ms))

  it('refuses the wrong password, and says nothing about which addresses exist', async () => {
    const wrong = await login('me@example.com', 'not the password')
    const missing = await login('nobody@example.com', 'not the password')
    expect(wrong.status).toBe(401)
    expect(missing.status).toBe(401)
    // Byte for byte the same answer: a difference here is an address oracle.
    expect(await wrong.text()).toBe(await missing.text())
  })

  it('takes as long to refuse an address with no account as one with', async () => {
    // Wording the two refusals identically is not enough. Checking a real
    // password costs a deliberate ~90 ms of scrypt; skipping that for an
    // address nobody has would answer in about one, and the difference is
    // readable from across a network. So the miss pays for a hash too.
    const time = async (email) => {
      const started = performance.now()
      const response = await login(email, 'not the password')
      expect(response.status).toBe(401)
      return performance.now() - started
    }
    // Three each, alternating, and the fastest of each kept: a busy machine can
    // make any single request slow, but nothing can make one faster than the
    // work it did.
    const hits = []
    const misses = []
    for (let round = 0; round < 3; round += 1) {
      hits.push(await time('timing@example.com'))
      misses.push(await time(`nobody-${round}@example.com`))
    }
    const fastestHit = Math.min(...hits)
    const fastestMiss = Math.min(...misses)
    // A hash is ~90 ms and skipping it is ~1 ms, so half is a wide margin that
    // still fails outright if the work is ever skipped.
    expect(fastestMiss, `hit ${fastestHit.toFixed(1)}ms vs miss ${fastestMiss.toFixed(1)}ms`).toBeGreaterThan(
      fastestHit / 2,
    )
  }, 30_000)

  it('does not accept a password that is merely close', async () => {
    for (const attempt of [MY_PASSWORD.toUpperCase(), MY_PASSWORD.slice(0, -1), `${MY_PASSWORD} `, '']) {
      expect((await login('me@example.com', attempt)).status).toBe(401)
    }
  })

  it('hands back a session token, the account name, and nothing about the disk', async () => {
    const body = await signIn('me@example.com', MY_PASSWORD)
    expect(body.token).toMatch(/^[\w-]{40,}$/)
    expect(body.email).toBe('me@example.com')
    // The folder's name is useful to show; its path is the server's business.
    expect(body.vault).toBe('MyNotes')
    expect(JSON.stringify(body)).not.toContain(home)
    expect(JSON.stringify(body)).not.toContain(MY_PASSWORD)
  })

  it('matches the address however it was typed', async () => {
    const body = await signIn('YOU@example.COM', THEIR_PASSWORD)
    expect(body.email).toBe('You@Example.com')
    expect(body.vault).toBe('TheirNotes')
  })

  it('gives each account its own notes, and no way to reach the other', async () => {
    const mine = await signIn('me@example.com', MY_PASSWORD)
    const theirs = await signIn('you@example.com', THEIR_PASSWORD)

    expect(await notesFor(mine.token)).toEqual(['Mine.md'])
    expect(await notesFor(theirs.token)).toEqual(['Theirs.md'])

    // Not merely absent from the listing — unreachable by name.
    expect((await as(mine.token, '/api/file?path=Theirs.md')).status).toBe(404)
    expect((await as(theirs.token, '/api/file?path=Mine.md')).status).toBe(404)

    // And a write lands in the writer's folder, not in the other's.
    const written = await as(mine.token, '/api/file?path=Only%20Mine.md', { method: 'PUT', body: '# Only mine\n' })
    expect(written.status).toBe(200)
    expect(await readFile(join(myVault, 'Only Mine.md'), 'utf8')).toBe('# Only mine\n')
    expect(await notesFor(theirs.token)).toEqual(['Theirs.md'])
    await rm(join(myVault, 'Only Mine.md'), { force: true })
  })

  it('never sends one account the other account’s edits', async () => {
    // The reason the server keeps a change stream per vault rather than one
    // for the whole process: a listener attached to the wrong set would hear
    // the *paths and hashes* of notes it can never open.
    const mine = await signIn('me@example.com', MY_PASSWORD)
    const theirs = await signIn('you@example.com', THEIR_PASSWORD)
    const stream = await streamFor(mine.token)
    try {
      await settle(100)
      expect((await as(theirs.token, '/api/file?path=Loud.md', { method: 'PUT', body: 'x' })).status).toBe(200)
      await settle()
      expect(stream.events).toEqual([])

      // The same stream is not simply broken: its own account's edit arrives.
      expect((await as(mine.token, '/api/file?path=Quiet.md', { method: 'PUT', body: 'y' })).status).toBe(200)
      await settle()
      expect(stream.events.map((event) => event.path)).toEqual(['Quiet.md'])
    } finally {
      await stream.close()
      await rm(join(theirVault, 'Loud.md'), { force: true })
      await rm(join(myVault, 'Quiet.md'), { force: true })
    }
  })

  it('tells a signed-in device an edit made outside the app, in its own vault', async () => {
    // A vault opened when someone signed in, after the server was already
    // watching, must be watched too — otherwise editing a note in Finder would
    // reach every device except the ones that use an account.
    const mine = await signIn('me@example.com', MY_PASSWORD)
    const stream = await streamFor(mine.token)
    try {
      await settle(200)
      await writeFile(join(myVault, 'From Finder.md'), '# Written outside\n')
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline && !stream.events.some((event) => event.path === 'From Finder.md')) await settle(100)
      expect(stream.events.map((event) => event.path)).toContain('From Finder.md')
    } finally {
      await stream.close()
      await rm(join(myVault, 'From Finder.md'), { force: true })
    }
  })

  it('says who is signed in, without being asked for a password again', async () => {
    const mine = await signIn('me@example.com', MY_PASSWORD)
    const me = await (await as(mine.token, '/api/auth/me')).json()
    expect(me).toEqual({ signedIn: true, email: 'me@example.com', vault: 'MyNotes' })
  })

  it('still takes the access token the Mac app was launched with', async () => {
    // Accounts were added beside the token, not in front of it: an app already
    // paired with `--token` must keep working across the upgrade.
    expect(await notesFor(TOKEN)).toEqual(['Shared.md'])
    const me = await (await as(TOKEN, '/api/auth/me')).json()
    expect(me).toEqual({ signedIn: false, email: null, vault: 'Primary' })
  })

  it('serves one vault to one set of listeners, however it was reached', async () => {
    // `shared@example.com` owns the folder the server was started on, so an
    // account and the access token are two ways to the same notes. Opening a
    // second view of those files would be two watchers and two echo windows
    // over one folder, and the tell is what the other device hears: the write
    // itself, named with who made it, rather than the *filesystem* noticing a
    // moment later that something changed and saying so anonymously. A device
    // that cannot tell an edit apart from its own save fights itself.
    const shared = await signIn('shared@example.com', MY_PASSWORD)
    expect(await notesFor(shared.token)).toEqual(['Shared.md'])
    const stream = await streamFor(shared.token)
    try {
      await settle(100)
      const written = await as(TOKEN, '/api/file?path=Both.md', {
        method: 'PUT',
        body: 'z',
        headers: { 'x-spacelink-client': 'the-mac-app' },
      })
      expect(written.status).toBe(200)
      await settle()
      // Exactly one — the write, once, not the write and then its echo.
      expect(stream.events).toEqual([
        { type: 'upsert', path: 'Both.md', hash: hashOf(Buffer.from('z')), origin: 'the-mac-app' },
      ])
    } finally {
      await stream.close()
      await rm(join(primaryVault, 'Both.md'), { force: true })
    }
  })

  it('gives two accounts that share a folder one view of it, not two', async () => {
    // The guide's own "several people, several vaults" section describes two
    // accounts on one folder, and the rule that a folder is opened once was
    // written for the folder named on the command line only. Two accounts on
    // any *other* shared folder each got their own watcher and their own echo
    // window over the same files.
    //
    // The tell is what the second person hears: the write itself, named with
    // who made it, rather than the filesystem noticing a moment later and
    // saying so anonymously.
    const ana = await signIn('ana@example.com', MY_PASSWORD)
    const budi = await signIn('budi@example.com', MY_PASSWORD)
    expect(await notesFor(ana.token)).toEqual(await notesFor(budi.token))

    const stream = await streamFor(budi.token)
    try {
      await settle(100)
      const written = await as(ana.token, '/api/file?path=Together.md', {
        method: 'PUT',
        body: '# Together\n',
        headers: { 'x-spacelink-client': 'ana-laptop' },
      })
      expect(written.status).toBe(200)
      await settle()
      expect(stream.events).toEqual([
        {
          type: 'upsert',
          path: 'Together.md',
          hash: hashOf(Buffer.from('# Together\n')),
          origin: 'ana-laptop',
        },
      ])
    } finally {
      await stream.close()
      await rm(join(teamVault, 'Together.md'), { force: true })
    }
  })

  it('signs one device out without signing the others out', async () => {
    const phone = await signIn('me@example.com', MY_PASSWORD)
    const laptop = await signIn('me@example.com', MY_PASSWORD)
    expect(phone.token).not.toBe(laptop.token)

    const out = await as(phone.token, '/api/auth/logout', { method: 'POST' })
    expect(out.status).toBe(200)

    expect((await as(phone.token, '/api/files')).status).toBe(401)
    expect((await as(laptop.token, '/api/files')).status).toBe(200)
  })

  it('says a sign-in body is too large, rather than hanging up on it', async () => {
    // The limit exists so the one endpoint an unauthenticated caller can reach
    // cannot be used to spend the server's memory. Refusing it was right; the
    // way it refused was not — the connection was destroyed before the answer
    // could leave, and the caller saw only `fetch failed`.
    const response = await fetch(`${at}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'me@example.com', password: 'x'.repeat(1024 * 1024) }),
    })
    expect(response.status).toBe(413)
    // And in the caller's own terms: it is not a file, and not a syntax error.
    const body = await response.json()
    expect(body.error).toMatch(/sign-in request is too large/i)
    expect(body.error).not.toMatch(/json|file/i)
  })

  it('reads the Bearer scheme without regard to case, as the RFC says', async () => {
    // The app always sends `Bearer`. A person at a terminal who typed
    // `bearer` was told their token was not accepted, and sent to copy it
    // again when it was fine all along.
    for (const scheme of ['Bearer', 'bearer', 'BEARER']) {
      const response = await fetch(`${at}/api/files`, { headers: { authorization: `${scheme} ${TOKEN}` } })
      expect(response.status, scheme).toBe(200)
    }
    // Case is the only latitude: another scheme carrying the token is not it.
    const basic = await fetch(`${at}/api/files`, { headers: { authorization: `Basic ${TOKEN}` } })
    expect(basic.status).toBe(401)
  })

  it('answers a body that is JSON but not an object with a 400, quietly', async () => {
    // `null` is valid JSON. It parsed cleanly and then threw on `.email`,
    // which reached the caller as a 500 — and, thrown before the limiter had
    // counted anything, wrote a line to stderr per request for anyone on the
    // network, no token needed and no cost. Measured: 40 of them, one log line
    // each, and the limiter none the wiser.
    // A server in this process writes to this process's stderr; a program to
    // its own, which is kept.
    const said = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = (text) => void said.push(String(text)) || true
    const before = accounts.stderr().length
    try {
      for (const body of ['null', '[]', '"just a string"', '123', 'true']) {
        const response = await fetch(`${at}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        })
        expect(response.status, `body ${body}`).toBe(400)
        expect(((await response.json()).error ?? '').toLowerCase(), `body ${body}`).toContain('json object')
      }
      expect(said, 'a body the caller controls wrote to the log').toEqual([])
      expect(accounts.stderr().slice(before), 'a body the caller controls wrote to the log').toBe('')
    } finally {
      process.stderr.write = write
    }
  })

  it('stops an open change stream once the session behind it is revoked', async () => {
    // A stream is authorised when it opens and can stay open for days. Asked
    // once and never again, a device whose password had been changed — the
    // command that promises to sign every device out — kept receiving every
    // change to the vault, by path and by hash, for as long as its connection
    // happened to last. Measured: a note written *after* the change arrived.
    const { setPassword } = await import('./accounts.mjs')
    const lost = await signIn('revoked@example.com', MY_PASSWORD)
    const stream = await streamFor(lost.token)
    try {
      await settle(200)
      expect((await as(TOKEN, '/api/file?path=Seen.md', { method: 'PUT', body: 'a' })).status).toBe(200)
      await settle()
      expect(stream.events.map((event) => event.path), 'the stream was not working to begin with').toEqual(['Seen.md'])

      // The owner changes the password, from anywhere.
      await setPassword({ file: accountsFile, email: 'revoked@example.com', password: 'a brand new long password' })
      expect((await as(lost.token, '/api/files')).status).toBe(401)

      // The already-open stream has to notice too, not only new requests.
      const deadline = Date.now() + 20_000
      while (Date.now() < deadline && !stream.state.closed) await settle(200)
      expect(stream.state.closed, 'a revoked device kept its change stream open').toBe(true)

      const seen = stream.events.length
      expect((await as(TOKEN, '/api/file?path=Unseen.md', { method: 'PUT', body: 'b' })).status).toBe(200)
      await settle(600)
      expect(stream.events.length, 'a revoked device was still being told about changes').toBe(seen)

      // And the server is not left holding it: a dead response kept in the
      // listeners is written to on every change, once per revoked device, for
      // as long as the server runs. Only a server in this process can be
      // looked inside; for a program, the two checks above are what shows.
      if (accountsSync) {
        expect(accountsSync.listeners.has(undefined)).toBe(false)
        expect(accountsSync.listeners.size, 'a revoked stream was left in the listeners').toBe(0)
      }
    } finally {
      await stream.close()
      await rm(join(primaryVault, 'Seen.md'), { force: true })
      await rm(join(primaryVault, 'Unseen.md'), { force: true })
    }
  }, 40_000)

  it('leaves a stream alone for as long as its credential holds', async () => {
    // The other half of asking again: a stream that is still allowed must
    // survive being asked, and go on delivering. A check that closed every
    // stream on its next tick would look like the feature working right up
    // until somebody left the app open for a minute.
    const mine = await signIn('me@example.com', MY_PASSWORD)
    const stream = await streamFor(mine.token)
    try {
      // Comfortably longer than the interval that re-checks the credential.
      await settle(7000)
      expect(stream.state.closed, 'a valid stream was closed by the re-check').toBe(false)

      expect((await as(mine.token, '/api/file?path=Later.md', { method: 'PUT', body: 'c' })).status).toBe(200)
      await settle()
      expect(stream.events.map((event) => event.path)).toContain('Later.md')
    } finally {
      await stream.close()
      await rm(join(myVault, 'Later.md'), { force: true })
    }
  }, 40_000)

  it('survives an accounts file it cannot read while a stream is open', async () => {
    // Re-checking a stream means reading the accounts file on a timer, and a
    // file can go bad: a half-written save, a hand edit, a drive answering EIO.
    // Measured before this was guarded: the rejection escaped the interval and
    // ended the process — one unreadable file took down every device's sync,
    // not the one device whose credential could not be confirmed.
    const escaped = []
    const collect = (error) => escaped.push(error)
    process.on('unhandledRejection', collect)

    const mine = await signIn('fragile@example.com', MY_PASSWORD)
    // Read after signing in: the sign-in wrote this session into the file, and
    // restoring a snapshot taken before it would revoke the very stream under
    // test — the fix would then be indistinguishable from the bug.
    const original = await readFile(accountsFile, 'utf8')
    const stream = await streamFor(mine.token)
    try {
      await settle(200)
      await writeFile(accountsFile, '{ not JSON at all')

      // Past the interval, several times over.
      await settle(7000)
      expect(escaped.map((error) => String(error?.message ?? error)), 'the re-check threw where nothing catches').toEqual([])
      expect(accounts.alive(), `the server stopped; it said ${accounts.stderr()}`).toBe(true)
      expect(stream.state.closed, 'an unreadable file signed a device out').toBe(false)
      // And the server is still serving: the plain token never needed the file.
      expect((await as(TOKEN, '/api/files')).status).toBe(200)

      // Repaired, the stream carries on rather than needing a reconnect.
      await writeFile(accountsFile, original)
      await settle(6000)
      expect(stream.state.closed, 'a repaired file did not save the stream').toBe(false)
      expect((await as(mine.token, '/api/file?path=Repaired.md', { method: 'PUT', body: 'd' })).status).toBe(200)
      await settle()
      expect(stream.events.map((event) => event.path)).toContain('Repaired.md')
    } finally {
      process.off('unhandledRejection', collect)
      await writeFile(accountsFile, original)
      await stream.close()
      await rm(join(myVault, 'Repaired.md'), { force: true })
    }
  }, 60_000)

  itInProcess('puts a stand-in into the server\'s own set of listeners', 'survives a change landing on a stream it has just ended itself', async () => {
    // The window the revocation check opens: `response.end()` returns, and the
    // connection's `close` — which is what takes the listener out of the set —
    // is a later tick. A note saved in between is broadcast to a response that
    // has ended. That does not throw where the loop could catch it: `write()`
    // returns false and raises an `error` event with nothing listening, which
    // ends the process. Measured against a real ServerResponse:
    // ERR_STREAM_WRITE_AFTER_END, uncaught, exit code 9.
    //
    // A real response cannot be held in that state on purpose — `close` fires
    // within a tick or two, long before an HTTP round-trip comes back — so the
    // window is held open by a stand-in that answers `write()` the way the
    // measured one did. The half below runs the realistic path as well.
    const escaped = []
    const collect = (error) => escaped.push(error)
    process.on('uncaughtException', collect)
    process.on('unhandledRejection', collect)

    let written = 0
    const ended = {
      writableEnded: true,
      destroyed: false,
      write() {
        written += 1
        // What Node does: nothing the caller can catch, and then a throw from
        // a job nobody owns.
        queueMicrotask(() => {
          throw Object.assign(new Error('write after end'), { code: 'ERR_STREAM_WRITE_AFTER_END' })
        })
        return false
      },
    }
    // An account on the folder the server was started on, so its stream shares
    // the listeners this test reaches into.
    const mine = await signIn('shared@example.com', MY_PASSWORD)
    const stream = await streamFor(mine.token)
    try {
      await settle(200)
      expect(accountsSync.listeners.size, 'the stream never reached the server').toBe(1)
      accountsSync.listeners.add(ended)

      expect((await as(TOKEN, '/api/file?path=Landed.md', { method: 'PUT', body: 'e' })).status).toBe(200)
      await settle()

      expect(written, 'a stream that had ended was written to anyway').toBe(0)
      expect(escaped.map((error) => error?.code ?? String(error)), 'a broadcast to an ended stream escaped').toEqual([])
      // And it is gone, rather than being skipped on every change for as long
      // as the server runs.
      expect(accountsSync.listeners.has(ended), 'an ended stream was kept in the listeners').toBe(false)

      // The live stream beside it was not collateral: it still got the change.
      expect(stream.events.map((event) => event.path)).toContain('Landed.md')

      // And the realistic path, end to end: a real response the server ends
      // itself, then a change, then the server still serving everybody.
      const [live] = [...accountsSync.listeners]
      live.end()
      expect((await as(TOKEN, '/api/file?path=Landed2.md', { method: 'PUT', body: 'f' })).status).toBe(200)
      await settle()
      expect(escaped.map((error) => error?.code ?? String(error))).toEqual([])
      expect((await as(TOKEN, '/api/files')).status).toBe(200)
    } finally {
      process.off('uncaughtException', collect)
      process.off('unhandledRejection', collect)
      accountsSync.listeners.delete(ended)
      await stream.close()
      await rm(join(primaryVault, 'Landed.md'), { force: true })
      await rm(join(primaryVault, 'Landed2.md'), { force: true })
    }
  })

  it('keeps the token out of the file it writes, so a stolen backup is not a way in', async () => {
    const mine = await signIn('me@example.com', MY_PASSWORD)
    const stored = await readFile(accountsFile, 'utf8')
    expect(stored).not.toContain(mine.token)
    expect(stored).not.toContain(MY_PASSWORD)
    expect(stored).not.toContain(THEIR_PASSWORD)
    // What is stored is the hash of the token, and it is enough to sign in with.
    expect(stored).toContain(sessionId(mine.token))
  })

  it('notices an account added from the terminal while it is running', async () => {
    // Accounts are made with a command on the machine that holds the notes.
    // Having to restart the server to use one would make that unusable.
    const later = join(home, 'LaterNotes')
    await mkdir(later, { recursive: true })
    await writeFile(join(later, 'Later.md'), '# Later\n')
    expect((await login('later@example.com', MY_PASSWORD)).status).toBe(401)

    await addAccount({ file: accountsFile, email: 'later@example.com', password: MY_PASSWORD, vault: later })
    const body = await signIn('later@example.com', MY_PASSWORD)
    expect(await notesFor(body.token)).toEqual(['Later.md'])
  })

  it('slows a run of wrong passwords, and lets the right one through afterwards', async () => {
    const guess = () => login('slow@example.com', 'wrong every time')
    let refused = null
    for (let attempt = 0; attempt < 12 && !refused; attempt += 1) {
      const response = await guess()
      if (response.status === 429) refused = response
      else expect(response.status).toBe(401)
    }
    expect(refused, 'guessing was never slowed down').not.toBeNull()
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('Try again in') })

    // A person who mistyped their password must not be locked out for good.
    await addAccount({ file: accountsFile, email: 'slow@example.com', password: MY_PASSWORD, vault: myVault })
    const wait = Number(refused.headers.get('retry-after')) * 1000
    await settle(wait + 300)
    expect((await login('slow@example.com', MY_PASSWORD)).status).toBe(200)
  })

  it('starts the count over once the right password arrives', async () => {
    // Otherwise the next mistype after a successful sign-in resumes an
    // escalating wait the person already worked off — and since an attempt is
    // now counted when it starts, even the successful one leaves a mark unless
    // this clears it.
    const near = () => login('clears@example.com', 'wrong').then((response) => response.status)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await near(), `guess ${attempt + 1} should still be allowed`).toBe(401)
    }
    expect((await login('clears@example.com', MY_PASSWORD)).status).toBe(200)

    // The run is over, so this is guess number one again rather than number
    // seven — allowed through to be refused on its merits.
    expect(await near()).toBe(401)
  }, 30_000)

  it('offers no way to make an account over the network', async () => {
    // The choice this server is built around: accounts exist because someone
    // typed a command on the machine holding the notes. There is no sign-up
    // form, so there is no sign-up form to attack.
    const before = JSON.parse(await readFile(accountsFile, 'utf8')).accounts.length
    const payload = JSON.stringify({ email: 'intruder@example.com', password: 'a long enough password' })
    const tries = ['/api/auth/register', '/api/auth/signup', '/api/accounts', '/api/auth/account']
    for (const path of tries) {
      for (const token of [null, TOKEN]) {
        const response = await fetch(`${at}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: payload,
        })
        expect([401, 404], `${path} as ${token ? 'the token' : 'a stranger'}`).toContain(response.status)
      }
    }
    expect(JSON.parse(await readFile(accountsFile, 'utf8')).accounts.length).toBe(before)
    expect((await login('intruder@example.com', 'a long enough password')).status).toBe(401)
  })

  it('will not buffer a large body for a caller who has not signed in', async () => {
    // The one endpoint an unauthenticated caller can reach. A note may be 32 MB
    // and this may not: without a cap of its own, anyone who can see the port
    // could make the server hold whatever they cared to send.
    //
    // The password here is the *right* one, so the only reason this can fail is
    // the size. A body that is merely wrong would be refused either way and
    // would prove nothing.
    const response = await fetch(`${at}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'me@example.com', password: MY_PASSWORD, padding: 'x'.repeat(200_000) }),
      // The socket is destroyed mid-send, which `fetch` reports as a failure
      // rather than as a status. That counts as refused.
    }).catch(() => ({ status: 0, json: async () => ({}) }))
    expect(response.status, 'an oversized sign-in was accepted').not.toBe(200)
    expect(await response.json().catch(() => ({}))).not.toHaveProperty('token')

    // And the server is still there, and still signs the same person in.
    expect((await fetch(`${at}/api/health`)).status).toBe(200)
    expect((await login('me@example.com', MY_PASSWORD)).status).toBe(200)
  })

  it('does not let a stranger make it rewrite its accounts file', async () => {
    // `/api/auth/logout` is answered before any credential is checked, because
    // the thing it retires *is* the credential. That makes it the one write
    // path an anonymous caller can reach — and measured before this was fixed,
    // three hundred nonsense tokens meant three hundred read-modify-writes of
    // the accounts file, each one holding its lock while real sign-ins queued.
    const before = (await stat(accountsFile)).mtimeMs
    await new Promise((done) => setTimeout(done, 20))

    const statuses = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        fetch(`${at}/api/auth/logout`, {
          method: 'POST',
          headers: { authorization: `Bearer nonsense-${index}` },
        }).then((response) => response.status),
      ),
    )
    // Still answered the same way to everyone: whether that token was a session
    // is not news an unauthenticated caller needs.
    expect([...new Set(statuses)]).toEqual([200])
    expect((await stat(accountsFile)).mtimeMs, 'a stranger made the server rewrite its accounts').toBe(before)

    // And a real sign-out still reaches the file.
    const device = await signIn('me@example.com', MY_PASSWORD)
    expect((await as(device.token, '/api/auth/logout', { method: 'POST' })).status).toBe(200)
    expect((await as(device.token, '/api/files')).status).toBe(401)
  }, 30_000)

  it('answers a stranger without queueing behind whatever is writing', async () => {
    // Not rewriting the file is half of it. The other half is not asking for
    // the lock at all: a token nobody has ever held is settled from the store
    // already in memory, so a flood of them cannot hold real sign-ins up behind
    // it. Held deliberately here rather than raced for, so this measures the
    // shape rather than the machine's mood.
    const { updateAccounts } = await import('./accounts.mjs')
    const held = updateAccounts(accountsFile, async () => {
      await new Promise((done) => setTimeout(done, 1500))
    })
    try {
      await settle(100)
      const started = performance.now()
      const response = await fetch(`${at}/api/auth/logout`, {
        method: 'POST',
        headers: { authorization: 'Bearer a token nobody has ever held' },
      })
      const took = performance.now() - started
      expect(response.status).toBe(200)
      expect(took, `it waited ${took.toFixed(0)}ms for a lock it had no need of`).toBeLessThan(700)
    } finally {
      await held
    }
  }, 30_000)

  it('refuses a body that is not JSON without taking the server down', async () => {
    const response = await fetch(`${at}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json at all',
    })
    expect(response.status).toBe(400)
    expect((await fetch(`${at}/api/health`)).status).toBe(200)
  })
})

/**
 * Making an account, from the machine that holds the notes.
 *
 * This is the only way one exists — there is no sign-up page, deliberately —
 * so the commands are the whole of the account system's front door and are
 * exercised as a person would run them, as a child process with real argv.
 */
describe('a page served from somewhere else', () => {
  it('is allowed to send the headers a sign-in needs', async () => {
    // The app is normally served by this same server, so this only matters
    // when it is not — a dev server on another port, say. A preflight that
    // omits a header the client sends makes the request fail before it is
    // made, and the browser reports it as a network error rather than as the
    // refused header it is.
    const preflight = await fetch(`${base}/api/auth/login`, {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:5173')
    const allowed = (preflight.headers.get('access-control-allow-headers') ?? '').toLowerCase()
    for (const header of ['authorization', 'content-type', 'if-match', 'x-spacelink-client', 'x-spacelink-device']) {
      expect(allowed, header).toContain(header)
    }
    // And the header that says how long to wait after too many guesses, so a
    // cross-origin client can honour it rather than retrying straight away.
    expect((preflight.headers.get('access-control-expose-headers') ?? '').toLowerCase()).toContain('retry-after')
  })

  it('still needs a credential — being allowed to ask is not being let in', async () => {
    const response = await fetch(`${base}/api/files`, { headers: { origin: 'http://evil.example' } })
    expect(response.status).toBe(401)
  })
})

describe('a vault folder that cannot be made', { timeout: 30_000 }, () => {
  /** @type {string} */ let home
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-unmade-'))
    await writeFile(join(home, 'a-file'), 'not a folder\n')
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  /** Start a server on `vault` and wait for it to give up. @param {string} vault */
  async function startOn(vault) {
    const child = spawnServer(['--vault', vault, '--port', '0', '--token', TOKEN, '--accounts', '', '--print-ready'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout?.on('data', (chunk) => (out += String(chunk)))
    child.stderr?.on('data', (chunk) => (err += String(chunk)))
    return { code: await exitOf(child, 8_000), out, err }
  }

  /** What is said before the reason, which each build has in its own words. @param {string} vault */
  const sentence = (vault) => `SpaceLink: could not make the vault folder ${vault} (`

  it('is said at the start, in one line', async () => {
    for (const vault of [join(home, 'a-file'), join(home, 'a-file', 'Notes')]) {
      const { code, out, err } = await startOn(vault)
      expect({ code, out }, err).toEqual({ code: 1, out: '' })
      expect(err.startsWith(sentence(vault)), err).toBe(true)
      expect(err.endsWith(').\n') && err.trimEnd().split('\n').length === 1, err).toBe(true)
    }
  })

  // A folder that is there, and in which none can be made because there is
  // no such thing: what an automounted folder without its drive answers too.
  it.skipIf(process.platform !== 'linux')('comes to an end where no folder can ever be made', async () => {
    const { code, out, err } = await startOn('/proc/nope/Notes')
    expect({ code, out }, err).toEqual({ code: 1, out: '' })
    expect(err.startsWith(sentence('/proc/nope/Notes')), err).toBe(true)
  })

  it.skipIf(process.platform !== 'linux' || EXTERNAL)('does so for the folder of a new note, too', async () => {
    // In a process of its own, which can be ended if it goes round for ever.
    const store = pathToFileURL(join(NODE_ENTRY, '..', 'vaultStore.mjs')).href
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { VaultStore } from ${JSON.stringify(store)}
await new VaultStore('/proc').makeFolderFor('/proc/nope/Sub/n.md', 'nope/Sub/n.md').catch((error) => process.stdout.write(error.code))`,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    let out = ''
    child.stdout?.on('data', (chunk) => (out += String(chunk)))
    expect({ code: await exitOf(child, 8_000), out }).toEqual({ code: 0, out: 'ENOENT' })
  })

  itInProcess('it calls the store directly', 'is never the vault itself, gone just after a save or a rename had seen it', async () => {
    const vault = join(home, 'Notes')
    const store = new VaultStore(vault)
    const gone = {
      status: 503,
      message: 'The folder this vault lives in is not there. It may have been moved or renamed, or its drive may not be mounted.',
    }
    for (const path of ['n.md', 'New/n.md', 'New/Sub/n.md']) {
      await store.ensureRoot()
      const { absolute, relative } = await store.resolveOnDisk(path)
      await rename(vault, join(home, 'Moved'))
      await expect(store.writeNow(absolute, relative, Buffer.from('x')), path).rejects.toMatchObject(gone)
      if (path !== 'n.md') await expect(store.makeFolderFor(absolute, relative), path).rejects.toMatchObject(gone)
      expect(existsSync(vault), `${path} made the vault anew`).toBe(false)
      await rm(join(home, 'Moved'), { recursive: true })
    }
    // Later still, as the note is about to be moved into its place.
    for (const change of [() => store.write('n.md', Buffer.from('new')), () => store.rename('n.md', 'm.md')]) {
      await store.ensureRoot()
      await writeFile(join(vault, 'n.md'), 'old\n')
      store.beforeChange = () => existsSync(vault) && renameSync(vault, join(home, 'Moved'))
      await expect(change()).rejects.toMatchObject(gone)
      expect(existsSync(vault)).toBe(false)
      await rm(join(home, 'Moved'), { recursive: true })
    }
  })

  it.skipIf(process.platform === 'win32')('is a mistake of the caller when a file, or a link to nothing, is in the way of a new note', async () => {
    const vault = join(home, 'Notes')
    await mkdir(vault)
    await writeFile(join(vault, 'n.md'), 'a note\n')
    await symlink(join(home, 'nowhere'), join(vault, 'Broken'))
    const running = await startServer({ vault, token: TOKEN })
    const save = async (path) => {
      const response = await fetch(`${running.base}/api/file?path=${path}`, { method: 'PUT', headers: { authorization: `Bearer ${TOKEN}` }, body: 'x' })
      return { status: response.status, ...(await response.json()) }
    }
    try {
      for (const path of ['n.md/below.md', 'n.md/Sub/below.md', 'Broken/Sub/below.md', 'Broken/Sub/Sub/below.md']) {
        expect(await save(path)).toEqual({ status: 400, error: `"${path}" cannot be created: a file sits where one of its folders would be.` })
      }
      // Many at once into folders that are not there yet: whoever comes second
      // finds them made.
      const names = Array.from({ length: 20 }, (_, index) => `New/A/B/C/${index}.md`)
      expect((await Promise.all(names.map(save))).map(({ status }) => status)).toEqual(names.map(() => 200))
    } finally {
      await running.stop()
    }
  })
})

describe('a vault pointed at something that is not a folder', () => {
  itInProcess('calls VaultStore directly; the HTTP test below covers it', 'says so, rather than saying the folder is missing', async () => {
    // Two different sentences, because they call for two different things.
    // A folder that is not there may come back — put it back, plug the drive
    // in. A path that is a file will never become a folder by waiting, and
    // being told to wait is the wrong instruction.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-shape-'))
    try {
      const file = join(home, 'notes.txt')
      await writeFile(file, 'a file, not a folder\n')
      const store = new VaultStore(file)
      await expect(store.list()).rejects.toThrow(/not a folder/i)
      await expect(store.list()).rejects.not.toThrow(/moved or renamed/i)

      const missing = new VaultStore(join(home, 'Gone'))
      await expect(missing.list()).rejects.toThrow(/moved or renamed/i)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  itInProcess('calls VaultStore directly; the HTTP test below covers it', 'says so for a note read through it, too, not only for a listing', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-shape-'))
    try {
      const file = join(home, 'notes.txt')
      await writeFile(file, 'a file, not a folder\n')
      const store = new VaultStore(join(file, 'inside'))
      await expect(store.read('Home.md')).rejects.toThrow(/not a folder/i)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('says each of the two to a device, in its own words', async () => {
    // The command line will not make an account on a file, so the accounts
    // file is written here, which is how a hand edit would have it.
    const PASSWORD = 'a long enough password'
    const home = await mkdtemp(join(tmpdir(), 'spacelink-shape-'))
    const file = join(home, 'notes.txt')
    await writeFile(file, 'a file, not a folder\n')
    const accountsFile = join(home, 'accounts.json')
    await addAccount({ file: accountsFile, email: 'file@example.com', password: PASSWORD, vault: file })
    await addAccount({ file: accountsFile, email: 'through@example.com', password: PASSWORD, vault: join(file, 'inside') })
    await addAccount({ file: accountsFile, email: 'gone@example.com', password: PASSWORD, vault: join(home, 'Gone') })
    await mkdir(join(home, 'Primary'))
    const running = await startServer({ vault: join(home, 'Primary'), token: TOKEN, distDir: join(home, '__no_dist__'), accountsFile, watch: false })
    /** @param {string} email @param {string} path */
    const errorFor = async (email, path) => {
      const login = await fetch(`${running.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: PASSWORD }),
      })
      expect(login.status, email).toBe(200)
      const { token } = await login.json()
      const response = await fetch(`${running.base}${path}`, { headers: { authorization: `Bearer ${token}` } })
      expect(response.status, `${email} ${path}`).toBe(503)
      return (await response.json()).error
    }
    try {
      const listing = await errorFor('file@example.com', '/api/files')
      expect(listing).toMatch(/not a folder/i)
      expect(listing).not.toMatch(/moved or renamed/i)
      expect(await errorFor('through@example.com', '/api/file?path=Home.md')).toMatch(/not a folder/i)
      expect(await errorFor('gone@example.com', '/api/files')).toMatch(/moved or renamed/i)
    } finally {
      await running.stop()
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe('the account commands', { timeout: 60_000 }, () => {
  /** @type {string} */
  let home

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-cli-'))
    await mkdir(join(home, 'Notes'), { recursive: true })
  })

  afterAll(async () => {
    await rm(home, { recursive: true, force: true })
  })

  /** Run the server's CLI and collect what a person would see. */
  const run = (...args) => runCli(args)

  /** Run the CLI with something piped into it, the way a script would. */
  const runWithInput = (input, ...args) => runCli(args, { input })

  const accountsFile = () => join(home, 'accounts.json')
  const PASSWORD = 'a long enough password'

  it('makes an account, and does not start a server afterwards', async () => {
    const made = await run(
      '--vault', join(home, 'Notes'),
      '--accounts', accountsFile(),
      '--add-account', 'me@example.com',
      '--password', PASSWORD,
    )
    // The process must exit: `--add-account` is a command, not a flag that
    // also serves. A shell left hanging on it would look like a hang.
    expect(made.code, made.err).toBe(0)
    expect(made.out).toContain('me@example.com')
    expect(made.out).toContain(join(home, 'Notes'))

    const stored = JSON.parse(await readFile(accountsFile(), 'utf8'))
    expect(stored.accounts).toHaveLength(1)
    expect(JSON.stringify(stored)).not.toContain(PASSWORD)
  })

  it('refuses a second account for the same address, and says why', async () => {
    const again = await run(
      '--vault', join(home, 'Notes'),
      '--accounts', accountsFile(),
      '--add-account', 'ME@example.com',
      '--password', PASSWORD,
    )
    expect(again.code).toBe(1)
    expect(again.err).toMatch(/already an account/i)
    expect(JSON.parse(await readFile(accountsFile(), 'utf8')).accounts).toHaveLength(1)
  })

  it('marks an account the listing would otherwise show as working', async () => {
    // The listing is where somebody looks to see who can reach the notes, so
    // an account that cannot has to say so there. Neither of these can be made
    // by this server — they come from a hand edit or two merged backups.
    const damaged = join(home, 'damaged.json')
    await addAccount({ file: damaged, email: 'first@example.com', password: PASSWORD, vault: join(home, 'Notes') })
    await addAccount({ file: damaged, email: 'second@example.com', password: PASSWORD, vault: join(home, 'Notes') })
    const store = await loadAccounts(damaged)
    store.accounts[1].email = 'FIRST@example.com'
    await saveAccounts(damaged, store)

    const shown = await run('--accounts', damaged, '--list-accounts')
    expect(shown.code, shown.err).toBe(0)
    const [, forFirst = '', forSecond = ''] = shown.out.split(/\n {4}(?=\S)/)
    expect(forSecond, 'an unreachable account was listed as if it worked').toMatch(/can never be signed in to/i)
    expect(forFirst, 'the account that does work was marked broken').not.toMatch(/never be signed in/i)
  })

  it('refuses a vault that exists and is not a folder, while the person is still here', async () => {
    // Measured: --add-account took a path to a file cheerfully, printed "Sign
    // in from any device", and every request from the device that did got a
    // 503 — saying the folder had been moved or unmounted, which it had not.
    const notAFolder = join(home, 'not-a-folder.txt')
    await writeFile(notAFolder, 'this is a file\n')
    const refused = await run(
      '--vault', notAFolder,
      '--accounts', join(home, 'shapes.json'),
      '--add-account', 'shape@example.com',
      '--password', PASSWORD,
    )
    expect(refused.code, 'the account was made anyway').toBe(1)
    expect(refused.err).toMatch(/is not a folder/i)
    expect(existsSync(join(home, 'shapes.json')), 'an accounts file was written for it').toBe(false)
  })

  it('still accepts a folder that does not exist yet, which the server makes', async () => {
    // The other half: naming a folder before it exists is how most people
    // start, and refusing that would be worse than the bug.
    const made = await run(
      '--vault', join(home, 'NotYetMade'),
      '--accounts', join(home, 'later.json'),
      '--add-account', 'later@example.com',
      '--password', PASSWORD,
    )
    expect(made.code, made.err).toBe(0)
    expect((await loadAccounts(join(home, 'later.json'))).accounts).toHaveLength(1)
  })

  it('says in the listing when an account’s folder is not there', async () => {
    // The listing is where an owner looks to see where the notes live, and the
    // one place a folder mistyped in --add-account would be caught. It used to
    // print a path that is not there exactly like one that is, while every
    // device on that account was getting 503.
    const listing = join(home, 'listing.json')
    await addAccount({ file: listing, email: 'here@example.com', password: PASSWORD, vault: join(home, 'Notes') })
    await addAccount({ file: listing, email: 'typo@example.com', password: PASSWORD, vault: join(home, 'Notez') })

    const shown = await run('--accounts', listing, '--list-accounts')
    expect(shown.code, shown.err).toBe(0)
    const [, forHere = '', forTypo = ''] = shown.out.split(/\n {4}(?=\S)/)
    expect(forTypo, 'a missing folder was listed as if it were there').toMatch(/not there/i)
    expect(forHere, 'a folder that is there was called missing').not.toMatch(/not there/i)
  })

  it('takes a password piped in, one line per prompt', async () => {
    // What a script does instead of --password, which lands in shell history.
    // Measured before this: the first prompt read the pipe to its end, the
    // second waited for an end that had already come on a stream with nothing
    // left to keep the process alive, and Node exited — code 0, no account,
    // not a word. To a script that is success.
    const piped = join(home, 'piped.json')
    const made = await runWithInput(
      `${PASSWORD}\n${PASSWORD}\n`,
      '--vault', join(home, 'Notes'),
      '--accounts', piped,
      '--add-account', 'piped@example.com',
    )
    expect(made.code, made.err).toBe(0)
    expect(made.out).toContain('Made an account for piped@example.com')

    const store = await loadAccounts(piped)
    expect(store.accounts.map((account) => account.email)).toEqual(['piped@example.com'])
    // The password, not the password and the newline after it.
    expect(await verifyLogin(store.accounts, 'piped@example.com', PASSWORD), 'the piped password does not sign in').not.toBeNull()
  })

  it('fails out loud when the pipe runs out before the password is confirmed', async () => {
    // One line piped, two prompts. Exiting 0 with nothing made is the one
    // outcome a script cannot tell from success.
    const piped = join(home, 'piped-short.json')
    const short = await runWithInput(
      `${PASSWORD}\n`,
      '--vault', join(home, 'Notes'),
      '--accounts', piped,
      '--add-account', 'short@example.com',
    )
    expect(short.code, 'the process claimed success').toBe(1)
    expect(short.err).toMatch(/pipe it in twice|--password/i)
    expect((await loadAccounts(piped)).accounts, 'an account was made from an unconfirmed password').toEqual([])
  })

  it('refuses a password too short to be worth hashing', async () => {
    const short = await run(
      '--vault', join(home, 'Notes'),
      '--accounts', accountsFile(),
      '--add-account', 'short@example.com',
      '--password', 'abc',
    )
    expect(short.code).toBe(1)
    expect(short.err).toMatch(/at least \d+ characters/i)
    expect(JSON.parse(await readFile(accountsFile(), 'utf8')).accounts).toHaveLength(1)
  })

  it('lists the accounts and the devices signed in on each', async () => {
    const { createSession, loadAccounts } = await import('./accounts.mjs')
    const store = await loadAccounts(accountsFile())
    await createSession({ file: accountsFile(), account: store.accounts[0], device: 'an iPhone or iPad' })

    const listed = await run('--accounts', accountsFile(), '--list-accounts')
    expect(listed.code, listed.err).toBe(0)
    expect(listed.out).toContain('me@example.com')
    expect(listed.out).toContain(join(home, 'Notes'))
    // The device, so it is obvious whether the list holds one you no longer
    // recognise — which is the question you are asking when you run this.
    expect(listed.out).toContain('an iPhone or iPad')
    // Never the credentials themselves.
    expect(listed.out).not.toContain(PASSWORD)
    expect(listed.out).not.toMatch(/[A-Fa-f0-9]{64}/)
  })

  it('still lists a file a hand edit has damaged, rather than stopping on it', async () => {
    // This is *the* command for looking at a file that has gone wrong — it is
    // where `accountProblems` reports, and where a folder that is not there is
    // named. Measured before this: four shapes a hand edit or two merged
    // backups actually take, and four of them printed a raw JavaScript error
    // and no accounts at all.
    //
    //   a session with no createdAt      Invalid time value
    //   a session whose createdAt is text Invalid time value
    //   an account that is null          Cannot read properties of null (reading 'id')
    //   a session that is null           Cannot read properties of null (reading 'accountId')
    const { createSession, loadAccounts, saveAccounts } = await import('./accounts.mjs')
    const built = join(home, 'hand-edited.json')
    const account = await addAccount({ file: built, email: 'edited@example.com', password: PASSWORD, vault: join(home, 'Notes') })
    await createSession({ file: built, account, device: 'a Mac' })
    const clean = await loadAccounts(built)
    await saveAccounts(built, {
      accounts: [null, ...clean.accounts, 'edited@example.com'],
      sessions: [{ ...clean.sessions[0], createdAt: 'yesterday' }, null],
    })

    const listed = await run('--accounts', built, '--list-accounts')
    expect(listed.code, listed.err).toBe(0)
    // The accounts it *can* read are still listed, with their devices.
    expect(listed.out).toContain('edited@example.com')
    expect(listed.out).toContain('a Mac')
    // The date it cannot read does not take the listing with it.
    expect(listed.out).not.toContain('Invalid time value')
    expect(listed.out).toMatch(/a date this file does not say/)
    // And what was left out is said, because the next write will drop it.
    expect(listed.out).toMatch(/3 entries are not an account or a session/)
  })

  it('keeps serving the devices it can read when one entry is not a record', async () => {
    // The other half, and the worse one: a single `null` among the accounts
    // made `accountForSession` throw on every authenticated request, so every
    // signed-in device got a 500 — over an entry that could never have matched
    // anything. A `null` among the sessions did the same to signing in.
    const { createSession, loadAccounts, saveAccounts } = await import('./accounts.mjs')
    const notes = join(home, 'Notes')
    const built = join(home, 'null-entries.json')
    const account = await addAccount({ file: built, email: 'served@example.com', password: PASSWORD, vault: notes })
    const { token: session } = await createSession({ file: built, account, device: 'a Mac' })
    const clean = await loadAccounts(built)
    await saveAccounts(built, { accounts: [null, ...clean.accounts], sessions: [null, ...clean.sessions] })

    const running = await startServer({ vault: notes, token: TOKEN, distDir: join(home, '__no_dist__'), accountsFile: built, watch: false })
    const at = running.base
    try {
      const paired = await fetch(`${at}/api/files`, { headers: { authorization: `Bearer ${session}` } })
      expect(paired.status, 'a signed-in device was cut off by an entry that is not a record').toBe(200)
      const signedIn = await fetch(`${at}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'served@example.com', password: PASSWORD }),
      })
      expect(signedIn.status, 'signing in was broken by an entry that is not a record').toBe(200)
    } finally {
      await running.stop()
    }
  })

  it('does not sign every device out when an account is made beside them', async () => {
    // The documented way to make an account is this command, run while the
    // server is up. It is a different *process*, so the queue that orders
    // writes inside one process cannot see it: without a lock on the file, the
    // command reads the accounts before the sessions are written and writes its
    // version back over them. Measured against a real server before the fix —
    // four devices signed in, four sessions gone, every one silently signed out.
    //
    // Reproduced here deliberately rather than hopefully: this process holds
    // the file open for a beat while the command runs, so the overlap happens
    // every time instead of only when the timing lands.
    const { addAccount: add, loadAccounts, updateAccounts, sessionId: idOf } = await import('./accounts.mjs')
    const beside = await mkdtemp(join(tmpdir(), 'spacelink-beside-'))
    try {
      const notes = join(beside, 'Notes')
      await mkdir(notes, { recursive: true })
      const file = join(beside, 'accounts.json')
      const account = await add({ file, email: 'here@example.com', password: PASSWORD, vault: notes })

      const tokens = Array.from({ length: 4 }, (_, index) => `token-for-device-${index}`)
      const holding = updateAccounts(file, async (store) => {
        store.sessions = tokens.map((token, index) => ({
          id: idOf(token),
          accountId: account.id,
          device: `device ${index}`,
          createdAt: Date.now(),
          expiresAt: Date.now() + 86_400_000,
        }))
        // Held open, so the command below is genuinely running at the same time.
        await new Promise((done) => setTimeout(done, 600))
      })

      await new Promise((done) => setTimeout(done, 50))
      const added = run('--vault', notes, '--accounts', file, '--add-account', 'newcomer@example.com', '--password', PASSWORD)
      const [, made] = await Promise.all([holding, added])
      expect(made.code, made.err).toBe(0)

      const store = await loadAccounts(file)
      expect(store.accounts.map((one) => one.email).sort(), 'the new account was written over').toEqual([
        'here@example.com',
        'newcomer@example.com',
      ])
      expect(store.sessions, 'a session was lost to the command running beside it').toHaveLength(4)
      for (const token of tokens) {
        expect(accountForSession(store, token), token).toMatchObject({ email: 'here@example.com' })
      }
    } finally {
      await rm(beside, { recursive: true, force: true })
    }
  }, 30_000)

  it('says what to do when there are no accounts yet', async () => {
    const empty = await run('--accounts', join(home, 'nothing.json'), '--list-accounts')
    expect(empty.code).toBe(0)
    expect(empty.out).toContain('--add-account')
  })

  it('changes a password, and signs out every device that was signed in', async () => {
    const { loadAccounts } = await import('./accounts.mjs')
    expect((await loadAccounts(accountsFile())).sessions.length).toBeGreaterThan(0)

    const changed = await run('--accounts', accountsFile(), '--set-password', 'me@example.com', '--password', 'a different long password')
    expect(changed.code, changed.err).toBe(0)
    expect(changed.out).toMatch(/signed out/i)

    // A password is changed because it may be known. A session that outlived
    // it would make the change decorative.
    expect((await loadAccounts(accountsFile())).sessions).toEqual([])
  })

  it('will not change the password of an account that does not exist', async () => {
    const missing = await run('--accounts', accountsFile(), '--set-password', 'nobody@example.com', '--password', PASSWORD)
    expect(missing.code).toBe(1)
    expect(missing.err).toMatch(/no account/i)
  })

  it('will not make an account without a folder for its notes', async () => {
    const homeless = await run('--accounts', accountsFile(), '--add-account', 'homeless@example.com', '--password', PASSWORD)
    expect(homeless.code).toBe(1)
    expect(homeless.err).toMatch(/--vault/)
  })

  it('offers the account commands in its help, where someone would look for them', async () => {
    const help = await run('--help')
    expect(help.code).toBe(0)
    for (const flag of ['--add-account', '--set-password', '--list-accounts', '--accounts']) {
      expect(help.out, flag).toContain(flag)
    }
    expect(help.out).toMatch(/no sign-up page/i)
  })
})

/**
 * Where the token and the accounts live after the app was renamed.
 *
 * This is the one piece of state a rename can strand: the folder is addressed
 * by name, and a server that quietly started against a fresh one would mint a
 * new token, find no accounts, and turn every paired device away with nothing
 * explaining why. Run as a child process with `HOME` pointed at a temporary
 * directory, because the path is resolved once when the module loads.
 */
/**
 * Hammering the sign-in endpoint.
 *
 * On a server of its own, deliberately: these tests exhaust the limiter for
 * the address they come from, which is the point of them, and sharing that
 * with the other tests would have them refuse perfectly good sign-ins made
 * afterwards. That is the limiter working — but in a test it reads as a
 * failure somewhere else entirely.
 */
describe('a caller leaning on the sign-in endpoint', { timeout: 60_000 }, () => {
  const PASSWORD = 'a long enough password'
  /** @type {string} */
  let home
  /** @type {import('./testing/serverUnderTest.mjs').RunningServer} */
  let running
  /** @type {string} */
  let at

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-hammer-'))
    const notes = join(home, 'Notes')
    await mkdir(notes, { recursive: true })
    const accountsFile = join(home, 'accounts.json')
    await addAccount({ file: accountsFile, email: 'burst@example.com', password: PASSWORD, vault: notes })

    running = await startServer({ vault: notes, token: TOKEN, distDir: join(home, '__no_dist__'), accountsFile, watch: false })
    at = running.base
  })

  afterAll(async () => {
    await running.stop()
    await rm(home, { recursive: true, force: true })
  })

  /** @param {string} email @param {string} password */
  const login = (email, password) =>
    fetch(`${at}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })

  it('counts a burst of guesses sent all at once, not just one after another', async () => {
    // The limiter reads a count, then spends ~90ms hashing, then records the
    // failure. If it recorded only at the end, every request in a burst would
    // read the same count and pass together — which is not a slower attack but
    // an unlimited one. Measured before this was fixed: twenty concurrent
    // guesses, twenty 401s, nothing throttled.
    const guess = () => login('burst@example.com', 'wrong every time').then((response) => response.status)
    const statuses = await Promise.all(Array.from({ length: 20 }, guess))

    const refused = statuses.filter((status) => status === 429).length
    const reached = statuses.filter((status) => status === 401).length
    expect(reached + refused).toBe(20)
    // Five free attempts, so a handful get through and the rest do not. The
    // exact split does not matter; that most of them are stopped does.
    expect(refused, `only ${refused} of 20 concurrent guesses were throttled`).toBeGreaterThan(10)
    expect(reached).toBeLessThanOrEqual(8)
  }, 30_000)

  it('bounds how much a made-up address can cost, without conflating a real one', async () => {
    // The limiter holds ten thousand keys and takes each from the request
    // body, so its size was the caller's to choose: measured, ten thousand
    // four-thousand-character addresses came to 45 MB of heap, spent by
    // anyone on the network with no token and no account. Keys are cut to the
    // longest address an account can have — 254 — so two that differ only
    // past that share a key, and nothing that could ever match an account is
    // conflated.
    //
    // Its own server: the limiter is per server, and the bursts above leave
    // this address's budget well spent.
    const quiet = await mkdtemp(join(tmpdir(), 'spacelink-keys-'))
    const notes = join(quiet, 'Notes')
    await mkdir(notes, { recursive: true })
    const server = await startServer({ vault: notes, token: TOKEN, distDir: join(quiet, '__no_dist__'), accountsFile: join(quiet, 'a.json'), watch: false })
    await addAccount({ file: join(quiet, 'a.json'), email: 'real@example.com', password: PASSWORD, vault: notes })
    const url = server.base
    const guess = (email) =>
      fetch(`${url}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'not the password' }),
      })

    try {
      // Two addresses alike for their first 254 characters and different after.
      const head = 'x'.repeat(3900)
      for (let attempt = 0; attempt < 6; attempt += 1) await guess(`${head}a@example.com`)
      const sibling = await guess(`${head}b@example.com`)
      expect(sibling.status, 'a caller could mint a fresh key per request').toBe(429)

      // Two ordinary addresses are still two keys, which is the point of one —
      // including two that are alike almost all the way, since a cut too short
      // would count strangers against each other and lock out the wrong person.
      const nearly = `${'long-but-ordinary-'.repeat(11)}`.slice(0, 200)
      for (let attempt = 0; attempt < 6; attempt += 1) await guess(`${nearly}one@example.com`)
      const other = await guess(`${nearly}two@example.com`)
      expect(other.status, 'ordinary addresses were conflated into one key').toBe(401)
    } finally {
      await server.stop()
      await rm(quiet, { recursive: true, force: true })
    }
  })

  it('counts one address under one key however it is capitalised', async () => {
    // Addresses match case-insensitively, so the limiter must count them that
    // way too: otherwise the budget is per capitalisation, and a guesser gets
    // a fresh one by shifting a letter.
    const quiet = await mkdtemp(join(tmpdir(), 'spacelink-case-'))
    const notes = join(quiet, 'Notes')
    await mkdir(notes, { recursive: true })
    const server = await startServer({ vault: notes, token: TOKEN, distDir: join(quiet, '__no_dist__'), accountsFile: join(quiet, 'a.json'), watch: false })
    await addAccount({ file: join(quiet, 'a.json'), email: 'Cased@Example.com', password: PASSWORD, vault: notes })
    const url = server.base
    const guess = (email) =>
      fetch(`${url}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'not the password' }),
      })

    try {
      for (let attempt = 0; attempt < 6; attempt += 1) await guess('cased@example.com')
      const shifted = await guess('CASED@EXAMPLE.COM')
      expect(shifted.status, 'a different capitalisation bought a fresh budget').toBe(429)
    } finally {
      await server.stop()
      await rm(quiet, { recursive: true, force: true })
    }
  })

  it('tells an impossible address exactly what it tells a wrong password', async () => {
    // Refusing a 4,000-character address differently would be a way to learn
    // which shapes the server treats as real. It gets what any wrong guess does.
    const answer = await login(`${'y'.repeat(3900)}@example.com`, 'not the password')
    expect([401, 429], 'an impossible address was answered its own way').toContain(answer.status)
    if (answer.status === 401) expect((await answer.json()).error).toMatch(/do not match an account/i)
  })

  it('counts a caller who never repeats an address, too', async () => {
    // Every attempt names its own email, so limiting by email alone never
    // counts a caller who uses a fresh one each time — while each miss still
    // costs a deliberate 90ms and 32 MiB of scrypt. That is the whole endpoint
    // left free to exhaust, and it needs the caller's address to catch.
    const statuses = await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        login(`nobody-${index}-${Date.now()}@example.com`, 'wrong').then((response) => response.status),
      ),
    )
    const refused = statuses.filter((status) => status === 429).length
    expect(refused, `${refused} of 40 unrelated-address guesses were throttled`).toBeGreaterThan(5)
  }, 30_000)

})

describe('the folder the server keeps its token in', { timeout: 60_000 }, () => {
  /** `HOME` pointed somewhere of our choosing, on every platform. */
  const homeAt = (home) => ({ ...process.env, HOME: home, USERPROFILE: home })

  /** Run the CLI with `HOME` pointed somewhere of our choosing. */
  const runAt = (home, ...args) => runCli(args, { env: homeAt(home) })

  /**
   * The token a server started without `--token` serves under, with `HOME`
   * pointed somewhere of our choosing, and whether it says it made one.
   */
  async function tokenAt(home) {
    await mkdir(join(home, 'Notes'), { recursive: true })
    const child = spawnServer(['--vault', join(home, 'Notes'), '--port', '0', '--print-ready'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: homeAt(home),
    })
    try {
      const { ready, stdout } = await readReady(child)
      const started = Date.now()
      while (!stdout().includes('Reaching it from outside') && Date.now() - started < 5_000) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return { token: ready.token, created: stdout().includes('(a new token was generated and saved') }
    } finally {
      child.stdin?.end()
      await exitOf(child)
    }
  }

  const modeOf = async (file) => ((await stat(file)).mode & 0o777).toString(8)

  it('tightens a token file that was left readable by everyone on the machine', async () => {
    // The token is the whole of the vault's access. The file is read on every
    // start and rewritten on none, so one left at 644 — by an older build, or
    // by whatever copied it here — stayed that way for as long as the token
    // was valid. Measured: 644 in, 644 out, token kept.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-home-'))
    try {
      const file = join(home, '.spacelink', 'server.json')
      await mkdir(join(home, '.spacelink'), { recursive: true })
      await writeFile(file, JSON.stringify({ token: 'q'.repeat(43) }), { mode: 0o644 })
      expect(await modeOf(file)).toBe('644')

      const got = await tokenAt(home)
      expect(got.created, 'a valid token was rotated').toBe(false)
      expect(got.token).toBe('q'.repeat(43))
      expect(await modeOf(file), 'still readable by every other user').toBe('600')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('lands a fresh token at 600 even over a file that was 644', async () => {
    // `mode` on a write applies only to a file being created. A token rotated
    // into a file that already existed kept that file's mode — measured, 644.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-home-'))
    try {
      const file = join(home, '.spacelink', 'server.json')
      await mkdir(join(home, '.spacelink'), { recursive: true })
      await writeFile(file, JSON.stringify({ token: 'too-short' }), { mode: 0o644 })

      const got = await tokenAt(home)
      expect(got.created, 'a token too short to be one was kept').toBe(true)
      expect(await modeOf(file), 'the new token is readable by every other user').toBe('600')
      // And nothing half-written is left beside it.
      expect((await readdir(join(home, '.spacelink'))).filter((name) => name.endsWith('.tmp'))).toEqual([])
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('tightens an accounts file that was left readable by everyone on the machine', async () => {
    // The same rule as the token file, on the file that holds every password
    // hash and every session id. It is written 0600 and read on every start,
    // so one that arrived some other way — restored from a backup, unpacked
    // from an archive that did not carry modes — kept the mode it arrived
    // with. Measured: 644 in, a signed-in device served, 644 still. Only a
    // write fixed it, and a server nobody signs in to never writes.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-home-'))
    try {
      await mkdir(join(home, 'Notes'), { recursive: true })
      const made = await runAt(home, '--vault', join(home, 'Notes'), '--add-account', 'me@example.com', '--password', 'a long enough password')
      expect(made.code, made.err).toBe(0)

      const file = join(home, '.spacelink', 'accounts.json')
      const before = await readFile(file, 'utf8')
      await chmod(file, 0o644)
      expect(await modeOf(file)).toBe('644')

      const listed = await runAt(home, '--list-accounts')
      expect(listed.code, listed.err).toBe(0)
      expect(await modeOf(file), 'still readable by every other user').toBe('600')
      // Tightened, not rewritten: the accounts are exactly as they were.
      expect(await readFile(file, 'utf8')).toBe(before)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('keeps the folder it makes for its own secrets to itself', async () => {
    // The files inside are 0600, but a folder anyone can walk into is what
    // turns a moment of a loose file into a read of it. Only the folder this
    // server creates — one that was already there keeps the mode its owner
    // chose.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-home-'))
    try {
      await mkdir(join(home, 'Notes'), { recursive: true })
      const made = await runAt(home, '--vault', join(home, 'Notes'), '--add-account', 'me@example.com', '--password', 'a long enough password')
      expect(made.code, made.err).toBe(0)
      expect(await modeOf(join(home, '.spacelink')), 'anyone on the machine could walk into it').toBe('700')
      expect(await modeOf(join(home, '.spacelink', 'accounts.json'))).toBe('600')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('is ~/.spacelink on a machine that has never run this server', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-home-'))
    try {
      await mkdir(join(home, 'Notes'), { recursive: true })
      const made = await runAt(home, '--vault', join(home, 'Notes'), '--add-account', 'me@example.com', '--password', 'a long enough password')
      expect(made.code, made.err).toBe(0)
      expect(JSON.parse(await readFile(join(home, '.spacelink', 'accounts.json'), 'utf8')).accounts).toHaveLength(1)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('is the old ~/.spacefore when that is the only one there', async () => {
    // Someone who ran this server before the rename. Starting against an empty
    // ~/.spacelink would issue a new token and find no accounts, and every
    // device already paired would simply stop working.
    const home = await mkdtemp(join(tmpdir(), 'spacelink-home-'))
    try {
      await mkdir(join(home, 'Notes'), { recursive: true })
      await mkdir(join(home, '.spacefore'), { recursive: true })
      const made = await runAt(
        home,
        '--vault', join(home, 'Notes'),
        '--accounts', join(home, '.spacefore', 'accounts.json'),
        '--add-account', 'me@example.com',
        '--password', 'a long enough password',
      )
      expect(made.code, made.err).toBe(0)

      // Now ask without naming the file: it must find the old folder.
      const listed = await runAt(home, '--list-accounts')
      expect(listed.code, listed.err).toBe(0)
      expect(listed.out).toContain(join(home, '.spacefore', 'accounts.json'))
      expect(listed.out).toContain('me@example.com')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('prefers ~/.spacelink once it exists, so nothing is read from two places', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-home-'))
    try {
      await mkdir(join(home, 'Notes'), { recursive: true })
      await mkdir(join(home, '.spacefore'), { recursive: true })
      await runAt(
        home,
        '--vault', join(home, 'Notes'),
        '--accounts', join(home, '.spacefore', 'accounts.json'),
        '--add-account', 'me@example.com',
        '--password', 'a long enough password',
      )
      expect((await runAt(home, '--list-accounts')).out).toContain('.spacefore')

      await mkdir(join(home, '.spacelink'), { recursive: true })
      const listed = await runAt(home, '--list-accounts')
      expect(listed.code, listed.err).toBe(0)
      // The new folder wins outright — it is empty, and that is what it says.
      expect(listed.out).not.toContain(join(home, '.spacefore'))
      expect(listed.out).toContain('No accounts yet')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe('a server started without accounts', () => {
  it('says so plainly rather than pretending a password was wrong', async () => {
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'me@example.com', password: 'a long enough password' }),
    })
    expect(response.status).toBe(404)
    expect((await response.json()).error).toContain('access token')
  })

  it('still answers who is signed in, for a token that is not an account', async () => {
    const me = await (await call('/api/auth/me')).json()
    expect(me.signedIn).toBe(false)
    expect(me.email).toBeNull()
  })

  it('takes a sign-out from a device that never signed in', async () => {
    const response = await call('/api/auth/logout', { method: 'POST' })
    expect(response.status).toBe(200)
    expect((await call('/api/files')).status).toBe(200)
  })
})

describeInProcess('calls takeKeys directly; a program would need a terminal of its own', 'typing a password at the terminal', () => {
  // `takeKeys` is what the raw-mode prompt folds each chunk of input through.
  // A chunk is a keystroke when typing and the whole clipboard when pasting.
  const type = (...chunks) => {
    let state = { typed: '', done: false, interrupted: false }
    for (const chunk of chunks) {
      state = takeKeys(state.typed, chunk)
      if (state.done) break
    }
    return state
  }

  it('reads a paste that ends in a newline as the password and Enter, not as the password', () => {
    // A password manager's clipboard. Measured at a real terminal before this:
    // the newline went into the password, the prompt then waited for an Enter
    // that had already been pasted, and the account was made with a password
    // ending in `\n` — refused when typed into the app, with nothing said.
    expect(type('a long enough password\n')).toEqual({ typed: 'a long enough password', done: true, interrupted: false })
    expect(type('a long enough password\r\n')).toEqual({ typed: 'a long enough password', done: true, interrupted: false })
  })

  it('reads keystrokes one at a time, the ordinary way', () => {
    expect(type('p', 'a', 's', 's', '\r')).toEqual({ typed: 'pass', done: true, interrupted: false })
    expect(type('p', 'a').done).toBe(false)
  })

  it('drops what comes after the Enter rather than carrying it into the next prompt', () => {
    // A clipboard holding two lines. The second is not the answer to "Again:".
    expect(type('first\nsecond\n').typed).toBe('first')
  })

  it('takes backspace as one character, even when that character is an emoji', () => {
    expect(type('pas', 's', '\u007f', '\r').typed).toBe('pas')
    expect(type('pass🔑', '\u007f', '\r').typed).toBe('pass')
    expect(type('\u007f', '\r').typed).toBe('')
  })

  it('ends on Ctrl-D and reports Ctrl-C, without either landing in the password', () => {
    expect(type('pass', '\u0004')).toEqual({ typed: 'pass', done: true, interrupted: false })
    expect(type('pass', '\u0003')).toEqual({ typed: 'pass', done: true, interrupted: true })
  })
})

/**
 * An accounts file the server was pointed at and cannot look at.
 *
 * Not a corrupt file — that one is already refused honestly — but a path that
 * `stat` itself fails on: a mistyped `--accounts`, a folder in the path that
 * turned into a file, a symlink pointing at itself. That was read as "there
 * are no accounts", which is a different sentence entirely.
 */
describe('an accounts path that cannot be looked at', { timeout: 40_000 }, () => {
  const PASSWORD = 'a long enough password'
  /** @type {string} */
  let home
  /** @type {string} */
  let notes
  /** @type {string} */
  let session

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-unreadable-'))
    notes = join(home, 'Notes')
    await mkdir(notes, { recursive: true })
    await writeFile(join(notes, 'Private.md'), '# Private\n')
    const real = join(home, 'accounts.json')
    const account = await addAccount({ file: real, email: 'me@example.com', password: PASSWORD, vault: notes })
    const { createSession } = await import('./accounts.mjs')
    session = (await createSession({ file: real, account, device: 'a Mac' })).token
    // A regular file where the next segment expects a folder: every call on
    // the path below fails with ENOTDIR, `stat` included.
    await writeFile(join(home, 'notafolder'), 'x')
  })

  afterAll(async () => {
    await rm(home, { recursive: true, force: true })
  })

  /** A server pointed at `accountsFile`, and a way to call it. */
  async function serving(accountsFile) {
    const running = await startServer({ vault: notes, token: TOKEN, distDir: join(home, '__no_dist__'), accountsFile, watch: false })
    const at = running.base
    return {
      at,
      close: () => running.stop(),
      files: (token) => fetch(`${at}/api/files`, { headers: { authorization: `Bearer ${token}` } }),
      login: () =>
        fetch(`${at}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'me@example.com', password: PASSWORD }),
        }),
    }
  }

  itInProcess('starts a server on an accounts path the command line refuses to start with; the next test breaks the path while it runs', 'does not sign every device out because it could not look at the file', async () => {
    // Both halves, because the bug is the difference between them: the same
    // session, the same password, against the file itself and against a path
    // that cannot be reached. An empty store made the second answer 401 — a
    // signed-in device was told its sign-in had ended, and the owner's own
    // password was refused as not matching an account, while nothing anywhere
    // named the file.
    const working = await serving(join(home, 'accounts.json'))
    try {
      expect((await working.files(session)).status).toBe(200)
      expect((await working.login()).status).toBe(200)
    } finally {
      await working.close()
    }

    const broken = await serving(join(home, 'notafolder', 'accounts.json'))
    try {
      expect((await broken.files(session)).status, 'a device was signed out by an unreadable file').toBe(500)
      const refused = await broken.login()
      expect(refused.status, 'the owner was told their own password was wrong').toBe(500)
      expect((await refused.json()).error).not.toContain('do not match an account')
    } finally {
      await broken.close()
    }
  })

  it('does not sign every device out when the path goes bad while it runs', async () => {
    // The same two halves on one server: the path works when it starts, and a
    // folder on it turns into a file while it is running.
    const inner = join(home, 'goes-bad')
    await mkdir(inner, { recursive: true })
    await writeFile(join(inner, 'accounts.json'), await readFile(join(home, 'accounts.json')))
    const server = await serving(join(inner, 'accounts.json'))
    try {
      expect((await server.files(session)).status).toBe(200)
      expect((await server.login()).status).toBe(200)

      await rm(inner, { recursive: true, force: true })
      await writeFile(inner, 'x')
      expect((await server.files(session)).status, 'a device was signed out by an unreadable file').toBe(500)
      const refused = await server.login()
      expect(refused.status, 'the owner was told their own password was wrong').toBe(500)
      expect((await refused.json()).error).not.toContain('do not match an account')
    } finally {
      await server.close()
      await rm(inner, { recursive: true, force: true })
    }
  })

  it('still reads a file that is not there yet as no accounts at all', async () => {
    // The other side of the same line. A server whose accounts have not been
    // made is the ordinary first run, and it must keep working: refusing it
    // would turn every fresh install into an error.
    const fresh = await serving(join(home, 'never-made.json'))
    try {
      expect((await fresh.files(TOKEN)).status).toBe(200)
      expect((await fresh.login()).status).toBe(401)
    } finally {
      await fresh.close()
    }
  })

  it('keeps an open change stream rather than closing it on a check it could not make', async () => {
    // The re-check reads the accounts file every five seconds. A file it
    // cannot parse already leaves the stream alone — "a check that could not
    // be made is not an answer of no". A path it cannot look at closed it, and
    // the device saw its own sync stop with nothing said.
    //
    // Its own folder, because the path has to go bad while the stream is open:
    // a session cannot be presented against a file that was already broken.
    const alone = await mkdtemp(join(tmpdir(), 'spacelink-midstream-'))
    const held = join(alone, 'Notes')
    await mkdir(held, { recursive: true })
    const inner = join(alone, 'config')
    await mkdir(inner, { recursive: true })
    const accountsFile = join(inner, 'accounts.json')
    const account = await addAccount({ file: accountsFile, email: 'mid@example.com', password: PASSWORD, vault: held })
    const { createSession } = await import('./accounts.mjs')
    const held_session = (await createSession({ file: accountsFile, account, device: 'a Mac' })).token

    const running = await startServer({ vault: held, token: TOKEN, distDir: join(alone, '__no_dist__'), accountsFile, watch: false })
    const at = running.base

    const controller = new AbortController()
    try {
      const stream = await fetch(`${at}/api/events?token=${encodeURIComponent(held_session)}`, {
        signal: controller.signal,
      })
      expect(stream.status).toBe(200)
      let closed = false
      const reader = stream.body.getReader()
      void (async () => {
        try {
          for (;;) {
            const { done } = await reader.read()
            if (done) {
              closed = true
              return
            }
          }
        } catch {
          closed = true
        }
      })()

      // The folder the accounts file lives in becomes a file. Nothing about
      // this session has been revoked; the server simply cannot look.
      await rm(inner, { recursive: true, force: true })
      await writeFile(inner, 'x')
      // Past the interval, with room to spare.
      await new Promise((done) => setTimeout(done, 7000))
      expect(closed, 'a stream was closed by a check that could not be made').toBe(false)
    } finally {
      controller.abort()
      await running.stop()
      await rm(alone, { recursive: true, force: true })
    }
  }, 30_000)

  it('refuses to start on an accounts path it cannot read, and says which', async () => {
    // With the person standing right there, rather than to every device as
    // "that email and password do not match an account". A path that is not
    // there yet is not an error — that is a server with no accounts.
    /** @param {string} accountsFile @returns {Promise<{ code: number, said: string }>} */
    const start = (accountsFile) =>
      new Promise((done) => {
        const child = spawnServer(['--vault', notes, '--port', '0', '--token', TOKEN, '--print-ready', '--accounts', accountsFile], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let said = ''
        child.stderr?.on('data', (chunk) => (said += String(chunk)))
        // A server that does start never exits on its own; the ready line is
        // how we know it got that far.
        child.stdout?.on('data', (chunk) => {
          if (String(chunk).includes('"ready"')) child.kill('SIGTERM')
        })
        child.on('exit', (code) => done({ code: code ?? 0, said }))
      })

    const broken = await start(join(home, 'notafolder', 'accounts.json'))
    expect(broken.code).toBe(1)
    expect(broken.said).toContain(join(home, 'notafolder', 'accounts.json'))
    expect(broken.said).toContain('could not be read')

    // And the ordinary first run is not refused.
    const fresh = await start(join(home, 'not-made-either.json'))
    expect(fresh.said).not.toContain('could not be read')
  }, 30_000)
})

describe('every hash the server hands out is the hash of the bytes beside it', () => {
  itInProcess('steps a VaultStore\'s bundle by hand to save in the middle of it', 'pairs each bundle line with the hash of that line, even for a note saved while the bundle is being read', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-bundle-race-'))
    try {
      await writeFile(join(folder, 'A.md'), '# A\n')
      await writeFile(join(folder, 'Z.md'), '# Z before\n')
      const store = new VaultStore(folder)
      const notes = store.readAllMarkdown()
      const first = await notes.next()
      expect(first.value.path).toBe('A.md')
      // Another device saves Z while this one is still part-way through.
      await store.write('Z.md', Buffer.from('# Z after another device saved it\n'))
      const rest = []
      for (let next = await notes.next(); !next.done; next = await notes.next()) rest.push(next.value)
      const z = rest.find((note) => note.path === 'Z.md')
      expect(z.text).toBe('# Z after another device saved it\n')
      expect(z.hash).toBe(hashOf(z.text))
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  itInProcess('counts the listings of the server\'s own store', 'lists the vault once to send the whole of it', async () => {
    const realList = sync.store.list
    let listings = 0
    sync.store.list = async (...args) => {
      listings += 1
      return realList.apply(sync.store, args)
    }
    try {
      const response = await call('/api/bundle')
      expect(response.status).toBe(200)
      const lines = (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
      expect(lines.at(-1)).toEqual({ type: 'end' })
      expect(listings).toBe(1)
    } finally {
      sync.store.list = realList
    }
  })

  itInProcess('hands a VaultStore a stale stat directly', 'never files a hash under the size and mtime of other bytes', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-hash-cache-'))
    try {
      const file = join(folder, 'Note.md')
      await writeFile(file, 'short\n')
      const before = await stat(file)
      await new Promise((resolve) => setTimeout(resolve, 12))
      await writeFile(file, 'a good deal longer than it was\n')
      const store = new VaultStore(folder)
      // A listing hands over what it stat-ed a moment ago; the file has moved on.
      const hash = await store.hashFor(file, before)
      expect(hash).toBe(hashOf('a good deal longer than it was\n'))
      const remembered = store.hashes.get(file)
      const now = await stat(file)
      expect(remembered).toEqual({ size: now.size, mtimeMs: now.mtimeMs, hash })
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  itInProcess('calls VaultStore directly; the HTTP test below asks the same of the server', 'keeps the listing true when a note is read while it is being saved', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-read-race-'))
    try {
      const store = new VaultStore(folder)
      let wrong = 0
      for (let round = 0; round < 1500; round++) {
        const body = Buffer.from(`v${round} ${'z'.repeat(100 + (round % 5))}`)
        const operations = [store.write('Hot.md', body)]
        for (let reader = 0; reader < 6; reader++) {
          operations.push(new Promise((resolve) => setTimeout(resolve, reader % 3)).then(() => store.read('Hot.md').catch(() => null)))
        }
        await Promise.all(operations)
        const listed = (await store.list()).find((entry) => entry.path === 'Hot.md')
        if (listed?.hash !== hashOf(await readFile(join(folder, 'Hot.md')))) wrong += 1
      }
      expect(wrong).toBe(0)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }, 60_000)

  it('keeps the listing true when a note is read over HTTP while it is being saved', async () => {
    // The same race through the API, fewer rounds: each is a dozen requests.
    let wrong = 0
    try {
      for (let round = 0; round < 150; round++) {
        const body = `v${round} ${'z'.repeat(100 + (round % 5))}`
        const operations = [call('/api/file?path=Hot.md', { method: 'PUT', body }).then((response) => response.text())]
        for (let reader = 0; reader < 6; reader++) {
          operations.push(
            new Promise((resolve) => setTimeout(resolve, reader % 3))
              .then(() => call('/api/file?path=Hot.md'))
              .then((response) => response.text())
              .catch(() => ''),
          )
        }
        await Promise.all(operations)
        const listed = (await (await call('/api/files')).json()).files.find((entry) => entry.path === 'Hot.md')
        if (listed?.hash !== hashOf(await readFile(join(vault, 'Hot.md')))) wrong += 1
      }
      expect(wrong).toBe(0)
    } finally {
      await rm(join(vault, 'Hot.md'), { force: true })
    }
  }, 60_000)
})

describe('conditional writes and deletes', () => {
  it('refuses a delete based on a version the device has not seen', async () => {
    const first = await (await call('/api/file?path=Plan.md', { method: 'PUT', body: 'v0' })).json()
    const newer = await call('/api/file?path=Plan.md', {
      method: 'PUT',
      headers: { 'if-match': `"${first.hash}"` },
      body: 'v1, written on another device',
    })
    expect(newer.status).toBe(200)

    const stale = await call('/api/file?path=Plan.md', { method: 'DELETE', headers: { 'if-match': `"${first.hash}"` } })
    expect(stale.status).toBe(409)
    expect((await stale.json()).currentHash).toBe(hashOf('v1, written on another device'))
    expect(await onDisk('Plan.md')).toBe('v1, written on another device')

    const current = await call('/api/file?path=Plan.md', {
      method: 'DELETE',
      headers: { 'if-match': `"${hashOf('v1, written on another device')}"` },
    })
    expect(current.status).toBe(200)
    expect(existsSync(join(vault, 'Plan.md'))).toBe(false)
  })

  it('still deletes unconditionally when no If-Match is sent', async () => {
    await call('/api/file?path=Plan.md', { method: 'PUT', body: 'v0' })
    expect((await call('/api/file?path=Plan.md', { method: 'DELETE' })).status).toBe(200)
    expect(existsSync(join(vault, 'Plan.md'))).toBe(false)
  })

  it('renames only the version that was seen, when it is told which', async () => {
    const rename = (/** @type {string} */ from, /** @type {string} */ to, /** @type {string} */ condition) =>
      call('/api/rename', { method: 'POST', headers: { 'if-match': condition }, body: JSON.stringify({ from, to }) })
    await call('/api/file?path=Plan.md', { method: 'PUT', body: 'v1' })
    // The same words as for a save and a deletion.
    for (const condition of [`"${hashOf('v0')}"`, '""', '"x"', hashOf('v0')]) {
      const stale = await rename('Plan.md', 'Moved.md', condition)
      expect(stale.status, condition).toBe(409)
      expect(await stale.json()).toEqual({ error: 'The file changed since you last read it.', currentHash: hashOf('v1') })
    }
    expect([existsSync(join(vault, 'Moved.md')), await onDisk('Plan.md')]).toEqual([false, 'v1'])
    // What was wrong without a version is told as it was.
    expect(await (await rename('Plan.md', 'Home.md', '"x"')).json()).toEqual({ error: '"Home.md" already exists.', currentHash: '' })
    expect((await rename('Never.md', 'Moved.md', '"x"')).status).toBe(404)
    expect((await rename('Plan.md', 'Moved.md', `"${hashOf('v1')}"`)).status).toBe(200)
    expect((await rename('Moved.md', 'Again.md', '*')).status, 'whatever is there').toBe(200)
    expect(await onDisk('Again.md')).toBe('v1')
    await rm(join(vault, 'Again.md'), { force: true })
  })

  it('tells a big attachment by its bytes when it is renamed, as it was served', async () => {
    const film = Buffer.alloc(33 * 1024 * 1024, 7)
    await writeFile(join(vault, 'Film.mp4'), film)
    const rename = (/** @type {string} */ condition) =>
      call('/api/rename', { method: 'POST', headers: { 'if-match': condition }, body: JSON.stringify({ from: 'Film.mp4', to: 'Old film.mp4' }) })
    const stale = await rename(`"${hashOf('another film')}"`)
    expect(stale.status).toBe(409)
    expect((await stale.json()).currentHash).toBe(hashOf(film))
    expect((await rename(`"${hashOf(film)}"`)).status).toBe(200)
    await rm(join(vault, 'Old film.mp4'), { force: true })
  })

  it('accepts a retried save whose first answer was lost', async () => {
    const first = await (await call('/api/file?path=Retry.md', { method: 'PUT', body: 'r0' })).json()
    const save = () => call('/api/file?path=Retry.md', { method: 'PUT', headers: { 'if-match': `"${first.hash}"` }, body: 'r1' })
    expect((await save()).status).toBe(200)
    // The same body against the same base: nothing would be lost by accepting it.
    const retried = await save()
    expect(retried.status).toBe(200)
    expect((await retried.json()).hash).toBe(hashOf('r1'))
    // Different text against that base is still somebody else's version.
    const other = await call('/api/file?path=Retry.md', { method: 'PUT', headers: { 'if-match': `"${first.hash}"` }, body: 'r2' })
    expect(other.status).toBe(409)
    expect(await onDisk('Retry.md')).toBe('r1')
    await rm(join(vault, 'Retry.md'), { force: true })
  })

  it('accepts a retried create-only save whose first answer was lost', async () => {
    const create = () => call('/api/file?path=Fresh.md', { method: 'PUT', headers: { 'if-match': '*' }, body: 'new note' })
    expect((await create()).status).toBe(200)
    expect((await create()).status).toBe(200)
    const different = await call('/api/file?path=Fresh.md', { method: 'PUT', headers: { 'if-match': '*' }, body: 'another note' })
    expect(different.status).toBe(409)
    expect(await onDisk('Fresh.md')).toBe('new note')
    await rm(join(vault, 'Fresh.md'), { force: true })
  })
})

// Text to the app and an attachment to the listing: it is these the app edits
// with nothing but the hash of what it read to go by.
describe.each(['Board/Plan.canvas', 'Books.base'])('a file that is text but not a note (%s)', (path) => {
  const at = `/api/file?path=${encodeURIComponent(path)}`
  // Line endings of both kinds, an accent and no line break at the end.
  const first = '{"nodes":[],\r\n"name":"caf\u00e9"}\nfirst'
  const second = `${first}, then second`

  /**
   * @param {string} body
   * @param {string} condition
   */
  const save = (body, condition) => call(at, { method: 'PUT', headers: { 'if-match': condition }, body })

  const cleanUp = async () => {
    for (const name of ['Board', 'Books.base', 'Moved', 'Same.md']) await rm(join(vault, name), { recursive: true, force: true })
  }
  beforeEach(cleanUp)
  afterEach(cleanUp)

  /**
   * What the same refusal says of a note, with the hash it names taken out.
   * @param {'PUT' | 'DELETE'} method
   */
  async function refusalOfANote(method) {
    await writeFile(join(vault, 'Same.md'), 'a note\n')
    const body = method === 'PUT' ? 'another\n' : undefined
    const refused = await call('/api/file?path=Same.md', { method, headers: { 'if-match': `"${hashOf('older\n')}"` }, body })
    const { currentHash, ...said } = await refused.json()
    expect(currentHash).toBe(hashOf('a note\n'))
    return said
  }

  it('is made once, and read back as the same bytes with their hash', async () => {
    const made = await save(first, '*')
    expect(made.status).toBe(200)
    expect(made.headers.get('etag')).toBe(`"${hashOf(first)}"`)
    expect(await made.json()).toMatchObject({ path, hash: hashOf(first) })

    const read = await call(at)
    expect(read.status).toBe(200)
    expect(read.headers.get('etag')).toBe(`"${hashOf(first)}"`)
    expect(Buffer.from(await read.arrayBuffer()).equals(Buffer.from(first))).toBe(true)

    const again = await save(second, '*')
    expect(again.status).toBe(409)
    expect((await again.json()).currentHash).toBe(hashOf(first))
    expect(await onDisk(path)).toBe(first)
  })

  it('is replaced by whoever read it last, and refused to others as a note is', async () => {
    await save(first, '*')
    expect((await save(second, `"${hashOf(first)}"`)).status).toBe(200)
    expect(await onDisk(path)).toBe(second)

    const stale = await save('third', `"${hashOf(first)}"`)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({ ...(await refusalOfANote('PUT')), currentHash: hashOf(second) })
    expect(await onDisk(path)).toBe(second)
  })

  it('is not deleted on the word of an older version', async () => {
    await save(first, '*')
    await save(second, `"${hashOf(first)}"`)
    const stale = await call(at, { method: 'DELETE', headers: { 'if-match': `"${hashOf(first)}"` } })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({ ...(await refusalOfANote('DELETE')), currentHash: hashOf(second) })
    expect(await onDisk(path)).toBe(second)

    expect((await call(at, { method: 'DELETE', headers: { 'if-match': `"${hashOf(second)}"` } })).status).toBe(200)
    expect(existsSync(join(vault, path))).toBe(false)
  })

  it('is announced when it is saved, renamed and deleted', async () => {
    const to = `Moved/${path.split('/').pop()}`
    const origin = 'device-a'
    const stream = await openStream(base, TOKEN)
    const about = () => stream.events.filter((event) => [event.path, event.from].some((name) => name === path || name === to))
    const heard = (/** @type {number} */ count) => vi.waitFor(() => expect(about()).toHaveLength(count), { timeout: 10_000 })
    try {
      await call(at, { method: 'PUT', headers: { 'x-spacelink-client': origin }, body: first })
      await heard(1)
      const renamed = await call('/api/rename', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-spacelink-client': origin },
        body: JSON.stringify({ from: path, to }),
      })
      expect(renamed.status).toBe(200)
      await heard(2)
      await call(`/api/file?path=${encodeURIComponent(to)}`, { method: 'DELETE', headers: { 'x-spacelink-client': origin } })
      await heard(3)
      // Long enough for the watcher to have said any of it a second time.
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(about()).toEqual([
        { type: 'upsert', path, hash: hashOf(first), origin },
        { type: 'rename', from: path, to, origin },
        { type: 'remove', path: to, origin },
      ])
    } finally {
      await stream.close()
    }
  })

  it('is in the bundle as an attachment, under the listing\'s hash and not that of its bytes', async () => {
    await save(first, '*')
    const lines = (await (await call('/api/bundle')).text()).trim().split('\n').map((line) => JSON.parse(line))
    const about = lines.filter((line) => line.path === path)
    const listed = (await (await call('/api/files')).json()).files.find((/** @type {any} */ file) => file.path === path)
    expect(about).toEqual([{ type: 'attachment', ...listed }])
    expect(listed).toMatchObject({ size: Buffer.byteLength(first), isMarkdown: false })
    // So a device keeps the hash that GET and PUT gave it: a save on this one
    // is refused.
    expect(listed.hash).not.toBe(hashOf(first))
    expect((await save(second, `"${listed.hash}"`)).status).toBe(409)
  })
})

describe('folders a whole-home vault skips', () => {
  it('skips Library and Applications only at the top of the vault', async () => {
    const notes = ['Library/Caches.md', 'Applications/App.md', 'Reading/Library/Dune.md', 'Work/Applications/Job offer.md', 'Library.md']
    for (const note of notes) {
      await mkdir(join(vault, note, '..'), { recursive: true })
      await writeFile(join(vault, note), `# ${note}\n`)
    }
    try {
      const { files } = await (await call('/api/files')).json()
      const paths = files.map((file) => file.path)
      expect(paths).toEqual(expect.arrayContaining(['Reading/Library/Dune.md', 'Work/Applications/Job offer.md', 'Library.md']))
      expect(paths).not.toContain('Library/Caches.md')
      expect(paths).not.toContain('Applications/App.md')

      expect((await call(`/api/file?path=${encodeURIComponent('Reading/Library/New.md')}`, { method: 'PUT', body: 'x' })).status).toBe(200)
      expect((await call(`/api/file?path=${encodeURIComponent('Library/New.md')}`, { method: 'PUT', body: 'x' })).status).toBe(400)
    } finally {
      for (const folder of ['Library', 'Applications', 'Reading', 'Work']) await rm(join(vault, folder), { recursive: true, force: true })
      await rm(join(vault, 'Library.md'), { force: true })
    }
  })

  // On APFS and NTFS `library/` is the same folder as `Library/`, so a
  // spelling in another case must not get round the rule (with the vault at
  // the home folder, `library/LaunchAgents` runs at the next login). The same
  // goes for every skipped name, and for the letters that fold onto ASCII
  // there (ſ is s, ı is i).
  it('skips those names in any letter case', async () => {
    const refused = ['library/x.md', 'APPLICATIONS/x.md', 'Node_Modules/x.md', '.GIT/hooks/pre-commit', 'node_moduleſ/x.md', 'lıbrary/x.md', 'Applıcations/x.md']
    for (const path of refused) {
      const response = await call(`/api/file?path=${encodeURIComponent(path)}`, { method: 'PUT', body: 'x' })
      expect(response.status, path).toBe(400)
    }
    await mkdir(join(vault, 'library'), { recursive: true })
    await writeFile(join(vault, 'library/Plist.md'), 'x')
    try {
      const { files } = await (await call('/api/files')).json()
      expect(files.map((file) => file.path)).not.toContain('library/Plist.md')
      expect((await call(`/api/file?path=${encodeURIComponent('Reading/library/Dune.md')}`, { method: 'PUT', body: 'x' })).status).toBe(200)
    } finally {
      await rm(join(vault, 'library'), { recursive: true, force: true })
      await rm(join(vault, 'Reading'), { recursive: true, force: true })
    }
  })

  it('still skips a media library package wherever it is', async () => {
    await mkdir(join(vault, 'Music/Jazz.band'), { recursive: true })
    await writeFile(join(vault, 'Music/Jazz.band/Setlist.md'), '# Setlist\n')
    try {
      const { files } = await (await call('/api/files')).json()
      expect(files.map((file) => file.path)).not.toContain('Music/Jazz.band/Setlist.md')
    } finally {
      await rm(join(vault, 'Music'), { recursive: true, force: true })
    }
  })
})

describe('ordinary mistakes are answered as mistakes', () => {
  it('says a name is too long rather than failing', async () => {
    for (const name of [`${'n'.repeat(256)}.md`, `${'語'.repeat(89)}.md`, `${'deep/'.repeat(1000)}x.md`]) {
      const put = await call(`/api/file?path=${encodeURIComponent(name)}`, { method: 'PUT', body: 'x' })
      expect(put.status, name.slice(0, 20)).toBe(400)
      expect((await put.json()).error).toMatch(/too long/)
      expect((await call(`/api/file?path=${encodeURIComponent(name)}`)).status).toBe(400)
    }
    const renamed = await call('/api/rename', { method: 'POST', body: JSON.stringify({ from: 'Home.md', to: `${'n'.repeat(300)}.md` }) })
    expect(renamed.status).toBe(400)
    expect(await onDisk('Home.md')).toContain('# Home')
  })

  it('refuses a rename whose body is not an object', async () => {
    for (const body of ['null', '[]', '"Home.md"']) {
      const answer = await call('/api/rename', { method: 'POST', body })
      expect(answer.status, body).toBe(400)
    }
  })

  it('answers a file and a folder of the same name created at once with a sentence, not a fault', async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const name = `Clash${attempt}`
      const answers = await Promise.all([
        call(`/api/file?path=${name}`, { method: 'PUT', body: 'file' }),
        call(`/api/file?path=${name}/inside.md`, { method: 'PUT', body: 'note' }),
      ])
      for (const answer of answers) expect([200, 400, 409], `${name}: ${answer.status}`).toContain(answer.status)
      await rm(join(vault, name), { recursive: true, force: true })
    }
  })
})

/**
 * Sends `bytes` on a fresh connection and collects what comes back, until the
 * server closes the connection or `wait` milliseconds pass.
 *
 * @param {string | Buffer} bytes
 * @param {number} [wait]
 * @returns {Promise<{ text: string, closed: boolean }>}
 */
function exchange(bytes, wait = 1500) {
  const { hostname, port } = new URL(base)
  return new Promise((resolve) => {
    const socket = connect(Number(port), hostname, () => socket.write(bytes))
    let text = ''
    let done = false
    const finish = (closed) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      resolve({ text, closed })
    }
    const timer = setTimeout(() => finish(false), wait)
    socket.on('data', (chunk) => (text += chunk.toString('latin1')))
    socket.on('close', () => finish(true))
    socket.on('error', () => {})
  })
}

describe('requests as Node\'s own parser reads them', { timeout: 30_000 }, () => {
  const refused = 'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'

  it('refuses a head llhttp refuses with Node\'s own 400, and closes', async () => {
    // A server that reads such a head differently from a proxy in front of
    // it is how requests get past the proxy, so these are refused outright.
    for (const head of [
      'FOO /api/health HTTP/1.1\r\nHost: a\r\n\r\n',
      'get /api/health HTTP/1.1\r\nHost: a\r\n\r\n',
      'GET /api/health HTTP/1.1\nHost: a\n\n',
      'GET /api/health HTTP/1.1\r\nHost: a\rX: b\r\n\r\n',
      'GET /api/health HTTP/1.1\r\nHost: a\r\nX: a\r\n b\r\n\r\n',
      'GET /api/health HTTP/1.1\r\nHost : a\r\n\r\n',
      'GET /api/health HTTP/1.1\r\nHost: a\r\nNo colon\r\n\r\n',
      'GET /api/health HTTP/1.2\r\nHost: a\r\n\r\n',
      'GET /api/health HTTP/1.1 \r\nHost: a\r\n\r\n',
      'GET /api/health\u00e9 HTTP/1.1\r\nHost: a\r\n\r\n',
      'POST /api/rename HTTP/1.1\r\nHost: a\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n',
      'POST /api/rename HTTP/1.1\r\nHost: a\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}',
      'POST /api/rename HTTP/1.1\r\nHost: a\r\nContent-Length: +2\r\n\r\n{}',
      'POST /api/rename HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: gzip\r\n\r\n',
    ]) {
      const { text, closed } = await exchange(Buffer.from(head, 'latin1'))
      expect({ head, text, closed }).toEqual({ head, text: refused, closed: true })
    }
  })

  it('answers what came before a refused head, then refuses it', async () => {
    const { text, closed } = await exchange(
      'GET /api/health HTTP/1.1\r\nHost: a\r\n\r\nPUT /x HTTP/1.1\r\nHost: a\r\nContent-Length: 9\r\n\r\nFOO / \n\r\nget /api/health HTTP/1.1\r\nHost: a\r\n\r\n',
    )
    expect(text.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true)
    // The body of the PUT is a body, however it looks; the head after it is
    // not. (Node may refuse before it has answered the PUT, having parsed
    // ahead; either way nothing after the refusal is answered.)
    expect(text.endsWith(refused)).toBe(true)
    expect(text.split(refused).length).toBe(2)
    expect(closed).toBe(true)
  })

  it('echoes an origin byte above 0x7F as Node does, read as latin1 and written as UTF-8', async () => {
    const head = Buffer.concat([
      Buffer.from('GET /api/health HTTP/1.1\r\nHost: a\r\nConnection: close\r\nOrigin: http://'),
      Buffer.from([0xc3, 0xa9]),
      Buffer.from('.x\r\n\r\n'),
    ])
    const { text } = await exchange(head)
    const echoed = Buffer.from(text, 'latin1')
    expect(echoed.includes(Buffer.from([0x2f, 0x2f, 0xc3, 0x83, 0xc2, 0xa9, 0x2e, 0x78, 0x0d, 0x0a]))).toBe(true)
  })

  it('closes on a CONNECT without a word', async () => {
    expect(await exchange('CONNECT a:443 HTTP/1.1\r\nHost: a\r\n\r\n')).toEqual({ text: '', closed: true })
  })

  it('takes the spacing and target bytes llhttp takes', async () => {
    for (const head of [
      'GET  /api/health HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n',
      'GET /api/health  HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n',
      'GET /api/health?a=<b>`c"d HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n',
    ]) {
      const { text } = await exchange(head)
      expect({ head, status: text.slice(0, 15) }).toEqual({ head, status: 'HTTP/1.1 200 OK' })
    }
  })

  it('answers an HTTP/1.0 request as HTTP/1.1, and closes unless asked not to', async () => {
    const plain = await exchange('GET /api/health HTTP/1.0\r\n\r\n')
    expect(plain.text.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true)
    expect(plain.text.toLowerCase()).toContain('\r\nconnection: close\r\n')
    expect(plain.closed).toBe(true)

    const kept = await exchange('GET /api/health HTTP/1.0\r\nConnection: keep-alive\r\n\r\n', 800)
    expect(kept.text.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true)
    expect(kept.text.toLowerCase()).toContain('\r\nconnection: keep-alive\r\n')
    expect(kept.closed).toBe(false)
  })

  it('refuses an HTTP/1.1 request with no Host, and an Expect it cannot meet', async () => {
    const hostless = await exchange('GET /api/health HTTP/1.1\r\n\r\n')
    expect(hostless.text.startsWith('HTTP/1.1 400 Bad Request\r\n')).toBe(true)
    expect(hostless.text.toLowerCase()).toContain('\r\nconnection: close\r\n')
    expect(hostless.closed).toBe(true)

    const expecting = await exchange('GET /api/health HTTP/1.1\r\nHost: a\r\nExpect: something\r\n\r\n', 800)
    expect(expecting.text.startsWith('HTTP/1.1 417 Expectation Failed\r\n')).toBe(true)
    expect(expecting.text).not.toContain('"ok"')
    expect(expecting.closed).toBe(false)
  })

  it('says truthfully whether the connection stays open after a rename body too large to read', async () => {
    // Node reads the rest of the body and throws it away, so it keeps the
    // connection; a server that will not read 32 MiB of junk closes it. Either
    // way the answer has to say which.
    const size = 32 * 1024 * 1024 + 1
    const { hostname, port } = new URL(base)
    const socket = connect(Number(port), hostname)
    let text = ''
    let closed = false
    socket.on('data', (chunk) => (text += chunk.toString('latin1')))
    socket.on('close', () => (closed = true))
    socket.on('error', () => {})
    socket.write(
      `POST /api/rename HTTP/1.1\r\nHost: a\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Length: ${size}\r\n\r\n`,
    )
    const piece = Buffer.alloc(1024 * 1024, 0x20)
    for (let sent = 0; sent < size; sent += piece.length) {
      if (!socket.write(sent + piece.length > size ? piece.subarray(0, size - sent) : piece)) {
        await new Promise((resolve) => socket.once('drain', resolve).once('close', resolve))
      }
      if (closed) break
    }
    for (let waited = 0; !text.includes('\r\n\r\n') && waited < 5000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(text.startsWith('HTTP/1.1 400 Bad Request\r\n')).toBe(true)
    const keepsOpen = /\r\nconnection: keep-alive\r\n/i.test(text)
    expect(keepsOpen || /\r\nconnection: close\r\n/i.test(text)).toBe(true)
    if (keepsOpen) {
      text = ''
      socket.write('GET /api/health HTTP/1.1\r\nHost: a\r\n\r\n')
      for (let waited = 0; !text.includes('"ok"') && waited < 5000; waited += 50) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(text.startsWith('HTTP/1.1 200 OK\r\n')).toBe(true)
    } else {
      for (let waited = 0; !closed && waited < 5000; waited += 50) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(closed).toBe(true)
    }
    socket.destroy()
  })
})

describe('numbers JSON.parse reads that an f64 holds only roughly or not at all', { timeout: 30_000 }, () => {
  it('takes a body with a number too large for a double, as JSON.parse does', async () => {
    const response = await call('/api/rename', {
      method: 'POST',
      body: '{"from":"Home.md","to":"Moved.md","sent":1e400}',
    })
    expect(response.status).toBe(200)
    expect(await onDisk('Moved.md')).toContain('# Home')
    await rm(join(vault, 'Moved.md'), { force: true })
  })

  it('reads such numbers in the accounts file, and writes them back as JSON.stringify does', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-numbers-'))
    const file = join(home, 'accounts.json')
    const folder = join(home, 'Notes')
    await mkdir(folder)
    await addAccount({ file, email: 'me@example.com', password: 'a long enough password', vault: folder })
    // A hand-edited file: Infinity is no JSON, but 1e400 is, and so is an
    // integer of 21 digits, which JavaScript rounds to 123456789012345680000.
    const raw = (await readFile(file, 'utf8')).replace('"createdAt":', '"big": 123456789012345678901, "huge": 1e400, "createdAt":')
    await writeFile(file, raw)
    const server = await startServer({ vault: folder, token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    try {
      const login = await fetch(`${server.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'me@example.com', password: 'a long enough password' }),
      })
      expect(login.status).toBe(200)
      const written = await readFile(file, 'utf8')
      expect(written).toContain('"big": 123456789012345680000,')
      expect(written).toContain('"huge": null,')
    } finally {
      await server.stop()
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.platform === 'win32')('one folder reached by two accounts under two spellings', { timeout: 60_000 }, () => {
  // Each folder has one set of per-file locks, and the If-Match promise rests
  // on them. Two accounts whose vault strings are a folder and a link to it
  // must share that set, or two devices saving one note at the same moment
  // with the same If-Match are both let through.
  it('lets exactly one of two conditional writes through, whichever spelling each came by', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-spellings-'))
    const file = join(home, 'accounts.json')
    const folder = join(home, 'Notes')
    const link = join(home, 'Linked')
    await mkdir(folder)
    await symlink(folder, link)
    await addAccount({ file, email: 'a@example.com', password: 'a long enough password', vault: folder })
    await addAccount({ file, email: 'b@example.com', password: 'a long enough password', vault: link })
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    try {
      const signIn = async (email) => {
        const response = await fetch(`${server.base}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, password: 'a long enough password' }),
        })
        return (await response.json()).token
      }
      const [a, b] = [await signIn('a@example.com'), await signIn('b@example.com')]
      const put = (token, body, etag) =>
        fetch(`${server.base}/api/file?path=Race.md`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'if-match': etag }, body })
      for (let round = 0; round < 40; round += 1) {
        const start = await put(a, `round ${round}\n`, '*')
        expect([200, 409]).toContain(start.status)
        const etag = `"${hashOf(await readFile(join(folder, 'Race.md')))}"`
        const statuses = (await Promise.all([put(a, `a ${round}\n`.repeat(2000), etag), put(b, `b ${round}\n`.repeat(2000), etag)])).map(
          (response) => response.status,
        )
        expect({ round, statuses: statuses.sort() }).toEqual({ round, statuses: [200, 409] })
      }
    } finally {
      await server.stop()
      await rm(home, { recursive: true, force: true })
    }
  })
})

/**
 * What a sign-in answers: its status, its body, and the token when it worked.
 *
 * @param {string} at the server's origin
 * @param {unknown} email
 * @param {unknown} password
 * @param {Record<string, unknown>} [more] further fields of the body
 */
async function signInTo(at, email, password, more = {}) {
  const response = await fetch(`${at}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, ...more }),
  })
  const body = await response.json()
  return { status: response.status, body, token: body.token }
}

/** @param {number} ms */
const pause = (ms) => new Promise((done) => setTimeout(done, ms))

/**
 * Wait until `holds` answers true, looking every tenth of a second.
 * @param {() => unknown} holds
 * @param {number} [ms]
 */
async function until(holds, ms = 15_000) {
  const deadline = Date.now() + ms
  while (!(await holds())) {
    if (Date.now() > deadline) return false
    await pause(100)
  }
  return true
}

/**
 * Whether `work` settles soon: an answer that never comes is a failure of its
 * own, told apart from the test running out of time.
 * @template T
 * @param {Promise<T>} work
 * @param {number} ms
 * @returns {Promise<T | 'no answer'>}
 */
const within = (work, ms) => Promise.race([work, pause(ms).then(() => /** @type {const} */ ('no answer'))])

/**
 * A request with a body, sent in two parts: the head and the first bytes now,
 * the rest when `finish` is called, which returns the whole answer.
 *
 * @param {number} port
 * @param {string} head the request line and the headers of its own
 * @param {string} token
 * @param {string} body
 * @param {string} [connection] whether another request may follow on it
 */
async function halfSent(port, head, token, body, connection = 'close') {
  const socket = connect(port, '127.0.0.1')
  await new Promise((done, fail) => socket.once('connect', done).once('error', fail))
  let answer = ''
  socket.on('data', (chunk) => (answer += String(chunk)))
  socket.on('error', () => {})
  const closed = new Promise((done) => socket.once('close', done))
  socket.write(
    `${head}\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\nConnection: ${connection}\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body.slice(0, 5)}`,
  )
  await pause(300)
  return {
    finish: async () => {
      socket.write(body.slice(5))
      await within(closed, 10_000)
      return answer
    },
    drop: () => socket.destroy(),
  }
}

describe('the accounts file changed while a sign-in is under way', { timeout: 60_000 }, () => {
  const OLD = 'the old long password'
  /** @type {string} */ let home
  /** @type {string} */ let file
  /** @type {import('./testing/serverUnderTest.mjs').RunningServer} */ let server

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-overlap-'))
    file = join(home, 'accounts.json')
    await mkdir(join(home, 'Notes'))
    await addAccount({ file, email: 'you@example.com', password: OLD, vault: join(home, 'Notes') })
    server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
  })
  afterEach(async () => {
    await server.stop()
    await rm(home, { recursive: true, force: true })
  })

  /**
   * Sign in with the old password, and change the file after the password was
   * found right and before the session is written. The lock is held here, as
   * the command that makes the change holds it, so the order is certain.
   * @param {(store: any) => void} change
   */
  async function signInAcross(change) {
    await writeFile(`${file}.lock`, '')
    const signingIn = signInTo(server.base, 'you@example.com', OLD)
    await pause(1500)
    const store = await loadAccounts(file)
    change(store)
    await saveAccounts(file, store)
    await rm(`${file}.lock`)
    return signingIn
  }

  it('refuses the old password when the new one was set meanwhile, and keeps no session of it', async () => {
    const changed = await hashPassword('the new long password')
    const answer = await signInAcross((store) => Object.assign(store.accounts[0], changed))
    expect(answer.status, JSON.stringify(answer.body)).toBe(401)
    expect(answer.body.error).toBe('That email and password do not match an account.')
    expect((await loadAccounts(file)).sessions).toEqual([])
    // Refused is not broken: the new password works at once.
    expect((await signInTo(server.base, 'you@example.com', 'the new long password')).status).toBe(200)
  })

  it('refuses it when the account was removed meanwhile', async () => {
    const answer = await signInAcross((store) => (store.accounts = []))
    expect(answer.status, JSON.stringify(answer.body)).toBe(401)
    expect((await loadAccounts(file)).sessions).toEqual([])
  })

  it('lets it through when only something else in the account changed', async () => {
    const answer = await signInAcross((store) => (store.accounts[0].vault = join(home, 'Primary')))
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
  })
})

describe.skipIf(process.platform === 'win32')('an accounts file that is a link', { timeout: 60_000 }, () => {
  const OLD = 'the old long password'
  const NEW = 'the new long password'
  /** @type {string} */ let home
  /** @type {string} */ let real
  /** @type {string} */ let link

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-linked-'))
    await mkdir(join(home, 'Notes'))
    await mkdir(join(home, 'sync'))
    await mkdir(join(home, 'config'))
    real = join(home, 'sync', 'accounts.json')
    link = join(home, 'config', 'accounts.json')
    // Relative, as `ln -s ../sync/accounts.json` makes it: it is read from the
    // link's own folder, not from where the command was typed.
    await symlink(join('..', 'sync', 'accounts.json'), link)
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  it('is changed where it leads, so a password set through it reaches the running server', async () => {
    await addAccount({ file: real, email: 'you@example.com', password: OLD, vault: join(home, 'Notes') })
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: real, distDir: join(home, '__no_dist__') })
    try {
      const { token } = await signInTo(server.base, 'you@example.com', OLD)
      const changed = await runCli(['--accounts', link, '--set-password', 'you@example.com', '--password', NEW])
      expect(changed.code, changed.err).toBe(0)

      expect((await lstat(link)).isSymbolicLink(), 'the link was replaced by a file').toBe(true)
      const after = await fetch(`${server.base}/api/files`, { headers: { authorization: `Bearer ${token}` } })
      expect(after.status, 'the device is still signed in').toBe(401)
      expect((await signInTo(server.base, 'you@example.com', OLD)).status).toBe(401)
      expect((await signInTo(server.base, 'you@example.com', NEW)).status).toBe(200)
    } finally {
      await server.stop()
    }
  })

  it('stays a link when the server signs a device in, and takes turns with whoever uses the file itself', async () => {
    await addAccount({ file: real, email: 'you@example.com', password: OLD, vault: join(home, 'Notes') })
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: link, distDir: join(home, '__no_dist__') })
    try {
      // Held beside the real file, which is where a command given that path
      // holds it.
      await writeFile(`${real}.lock`, '')
      let answered = false
      const signingIn = signInTo(server.base, 'you@example.com', OLD).finally(() => (answered = true))
      await pause(1500)
      expect(answered, 'the sign-in did not wait for the lock').toBe(false)
      await rm(`${real}.lock`)
      expect((await signingIn).status).toBe(200)
      expect((await lstat(link)).isSymbolicLink(), 'the link was replaced by a file').toBe(true)
      expect((await loadAccounts(real)).sessions).toHaveLength(1)
      // Which PC this is stands beside the file it was given; a server built in
      // this process is not told.
      expect((await readdir(join(home, 'config'))).sort()).toEqual(EXTERNAL ? ['accounts.json', 'device'] : ['accounts.json'])
      expect((await readdir(join(home, 'sync'))).sort()).toEqual(['accounts.json'])
    } finally {
      await server.stop()
    }
  })

  it('makes the file a link points at when it is not there yet, through more than one link', async () => {
    const first = join(home, 'first.json')
    await symlink(link, first)
    const made = await runCli(['--accounts', first, '--vault', join(home, 'Notes'), '--add-account', 'you@example.com', '--password', OLD])
    expect(made.code, made.err).toBe(0)
    expect((await lstat(first)).isSymbolicLink()).toBe(true)
    expect((await lstat(link)).isSymbolicLink()).toBe(true)
    expect((await lstat(real)).isFile()).toBe(true)
    expect((await loadAccounts(real)).accounts).toHaveLength(1)
  })
})

describe('moving and removing an account', { timeout: 60_000 }, () => {
  const PASSWORD = 'a long enough password'
  const ACCOUNTS_OFF = '\n  --accounts "" turns accounts off, so there is nowhere to keep an account.\n\n'
  /** @type {string} */ let home
  /** @type {string} */ let file
  /** @type {string} */ let old
  /** @type {string} */ let moved

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-move-'))
    file = join(home, 'accounts.json')
    old = join(home, 'Notes')
    moved = join(home, 'Moved')
    await mkdir(old)
    await mkdir(moved)
    await writeFile(join(old, 'Old.md'), '# Old\n')
    await writeFile(join(moved, 'New.md'), '# New\n')
    await addAccount({ file, email: 'You@example.com', password: PASSWORD, vault: old })
    await addAccount({ file, email: 'them@example.com', password: PASSWORD, vault: old })
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  it('--set-vault points it at another folder, and keeps the password and the devices', async () => {
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    try {
      const { token } = await signInTo(server.base, 'you@example.com', PASSWORD)
      const listed = async () => {
        const response = await fetch(`${server.base}/api/files`, { headers: { authorization: `Bearer ${token}` } })
        expect(response.status).toBe(200)
        return (await response.json()).files.map((entry) => entry.path)
      }
      expect(await listed()).toEqual(['Old.md'])
      const before = await loadAccounts(file)

      const done = await runCli(['--accounts', file, '--set-vault', 'you@EXAMPLE.com', '--vault', moved])
      expect(done.err).toBe('')
      expect(done.code).toBe(0)
      expect(done.out).toBe(
        `\n  You@example.com now uses\n    notes  ${moved}\n\n` +
          '  The password is unchanged. Devices that are signed in stay signed in and open the new folder.\n\n',
      )
      expect(await listed(), 'the signed-in device was not taken along').toEqual(['New.md'])
      expect((await signInTo(server.base, 'you@example.com', PASSWORD)).status).toBe(200)

      const after = await loadAccounts(file)
      expect(after.accounts).toEqual([{ ...before.accounts[0], vault: moved }, before.accounts[1]])
      expect(after.sessions[0]).toEqual(before.sessions[0])
    } finally {
      await server.stop()
    }
  })

  it('--set-vault refuses what cannot work, saying why, and changes nothing', async () => {
    const before = await readFile(file, 'utf8')
    const missing = join(home, 'Nowhere')
    const note = join(old, 'Old.md')
    /** @type {[string[], string][]} */
    const refusals = [
      // In the order they are looked at: each of these is wrong further on, too.
      [['--accounts', '', '--set-vault', 'nobody@example.com'], ACCOUNTS_OFF],
      [['--accounts', file, '--set-vault', 'nobody@example.com'], '\n  --set-vault needs --vault, so the account has a folder to move to.\n\n'],
      [
        ['--accounts', file, '--set-vault', 'nobody@example.com', '--vault', missing],
        `\n  ${missing} is not there. Move the notes there first, or make the folder, then run this again.\n\n`,
      ],
      [
        ['--accounts', file, '--set-vault', 'nobody@example.com', '--vault', note],
        `\n  ${note} is not a folder, so it cannot hold an account's notes.\n\n`,
      ],
      [['--accounts', file, '--set-vault', 'nobody@example.com', '--vault', moved], '\n  There is no account for nobody@example.com.\n\n'],
    ]
    for (const [args, said] of refusals) {
      const refused = await runCli(args)
      expect({ code: refused.code, err: refused.err, out: refused.out }).toEqual({ code: 1, err: said, out: '' })
    }
    expect(existsSync(missing), 'the missing folder was made').toBe(false)
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('--remove-account takes the account and its sessions away, and leaves the notes', async () => {
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    try {
      const mine = await signInTo(server.base, 'you@example.com', PASSWORD)
      const theirs = await signInTo(server.base, 'them@example.com', PASSWORD)

      const done = await runCli(['--accounts', file, '--remove-account', 'YOU@example.com'])
      expect(done.err).toBe('')
      expect(done.code).toBe(0)
      expect(done.out).toBe(
        '\n  Removed the account for You@example.com.\n' +
          `  Every device that was signed in has been signed out. The notes in ${old} were not touched.\n\n`,
      )
      const files = (token) => fetch(`${server.base}/api/files`, { headers: { authorization: `Bearer ${token}` } })
      expect((await files(mine.token)).status).toBe(401)
      expect((await files(theirs.token)).status, 'somebody else was signed out').toBe(200)
      expect((await signInTo(server.base, 'you@example.com', PASSWORD)).status).toBe(401)
      expect(existsSync(join(old, 'Old.md'))).toBe(true)
      const store = await loadAccounts(file)
      expect(store.accounts.map((account) => account.email)).toEqual(['them@example.com'])
      expect(store.sessions).toHaveLength(1)
    } finally {
      await server.stop()
    }
  })

  it('--remove-account takes every record of that address, and says when there is none', async () => {
    // Two merged backups. Taking only the first would leave the second one,
    // which could not be signed in to before, working from now on.
    const store = await loadAccounts(file)
    store.accounts[1].email = 'YOU@example.com'
    await saveAccounts(file, store)
    const done = await runCli(['--accounts', file, '--remove-account', 'you@example.com'])
    expect(done.code, done.err).toBe(0)
    expect((await loadAccounts(file)).accounts).toEqual([])

    const again = await runCli(['--accounts', file, '--remove-account', 'you@example.com'])
    expect({ code: again.code, err: again.err }).toEqual({ code: 1, err: '\n  There is no account for you@example.com.\n\n' })
    const off = await runCli(['--accounts', '', '--remove-account', 'you@example.com'])
    expect({ code: off.code, err: off.err }).toEqual({ code: 1, err: ACCOUNTS_OFF })
  })

  /** The address as a web page gave it: with a mark behind it that nobody sees. */
  const MARKED = 'anna@example.com\u200e'

  /**
   * Store accounts under addresses no command takes any more, as an earlier
   * version did.
   * @param {string[]} addresses
   */
  async function storedAs(...addresses) {
    const store = await loadAccounts(file)
    addresses.forEach((address, index) => (store.accounts[index].email = address))
    await saveAccounts(file, store)
  }

  it('finds an account by its address as the listing shows it, when it holds a mark nobody sees', async () => {
    await storedAs(MARKED)
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    try {
      expect((await runCli(['--accounts', file, '--list-accounts'])).out).toContain('    anna@example.com\n')

      const pointed = await runCli(['--accounts', file, '--set-vault', 'Anna@example.com', '--vault', moved])
      expect(pointed.code, pointed.err).toBe(0)
      expect((await loadAccounts(file)).accounts.map((account) => account.vault)).toEqual([moved, old])

      const changed = await runCli(['--accounts', file, '--set-password', 'anna@example.com', '--password', 'another long password'])
      expect(changed.code, changed.err).toBe(0)
      expect((await signInTo(server.base, MARKED, 'another long password')).status).toBe(200)
      // Only for whoever is at the machine: signing in takes the address as it is.
      expect((await signInTo(server.base, 'anna@example.com', 'another long password')).status).toBe(401)

      const removed = await runCli(['--accounts', file, '--remove-account', 'anna@example.com'])
      expect(removed.code, removed.err).toBe(0)
      const store = await loadAccounts(file)
      expect(store.accounts.map((account) => account.email)).toEqual(['them@example.com'])
      expect(store.sessions).toEqual([])
    } finally {
      await server.stop()
    }
  })

  it('takes the account with exactly that address before one that only looks like it', async () => {
    await storedAs(MARKED, 'anna@example.com')
    const removed = await runCli(['--accounts', file, '--remove-account', 'anna@example.com'])
    expect(removed.code, removed.err).toBe(0)
    expect((await loadAccounts(file)).accounts.map((account) => account.email)).toEqual([MARKED])
  })

  it('does not guess between two accounts that look the same', async () => {
    await storedAs(MARKED, '\u200fanna@example.com')
    const before = await readFile(file, 'utf8')
    for (const command of [
      ['--set-password', 'anna@example.com', '--password', PASSWORD],
      ['--set-vault', 'anna@example.com', '--vault', moved],
      ['--remove-account', 'anna@example.com'],
    ]) {
      const refused = await runCli(['--accounts', file, ...command])
      expect({ code: refused.code, err: refused.err, out: refused.out }).toEqual({
        code: 1,
        err: `\n  More than one account reads as anna@example.com. Change the address of one of them in ${file}, then run this again.\n\n`,
        out: '',
      })
    }
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('runs one command when several are given, in a fixed order', async () => {
    const both = await runCli(['--accounts', file, '--remove-account', 'you@example.com', '--set-vault', 'you@example.com', '--vault', moved])
    expect(both.code, both.err).toBe(0)
    expect(both.out).toContain('now uses')
    const three = await runCli(['--accounts', file, '--set-vault', 'you@example.com', '--vault', old, '--set-password', 'you@example.com', '--password', PASSWORD])
    expect(three.code, three.err).toBe(0)
    expect(three.out).toContain('Changed the password')
    const store = await loadAccounts(file)
    expect(store.accounts.map((account) => account.vault)).toEqual([moved, old])
  })

  it('tells of both in the help, after --set-password', async () => {
    const help = await runCli(['--help'])
    expect(help.out).toContain(
      `                          account is signed out.
  --set-vault <email>     Point an account at another folder: the one named with
                          --vault. The password and the signed-in devices stay.
  --remove-account <email>
                          Remove an account and sign its devices out. The notes
                          stay where they are.
  --list-accounts `,
    )
  })
})

describe('making an account for a folder that is not there yet', { timeout: 60_000 }, () => {
  const PASSWORD = 'a long enough password'
  /** @type {string} */ let home
  /** @type {string} */ let file
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-fresh-'))
    file = join(home, 'accounts.json')
    await mkdir(join(home, 'Notes'))
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  it('makes the folder, says so, and the first device can use it', async () => {
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    try {
      const fresh = join(home, 'People', 'Fresh')
      const made = await runCli(['--accounts', file, '--vault', fresh, '--add-account', 'fresh@example.com', '--password', PASSWORD])
      expect(made.code, made.err).toBe(0)
      expect(made.out).toBe(
        `\n  Made an account for fresh@example.com\n    notes  ${fresh} (new folder)\n\n  Sign in from any device with that email and password.\n\n`,
      )
      const { token } = await signInTo(server.base, 'fresh@example.com', PASSWORD)
      const listed = await fetch(`${server.base}/api/files`, { headers: { authorization: `Bearer ${token}` } })
      expect(listed.status).toBe(200)

      // One that is there is not called new.
      const there = await runCli(['--accounts', file, '--vault', fresh, '--add-account', 'second@example.com', '--password', PASSWORD])
      expect(there.out).toContain(`    notes  ${fresh}\n`)
    } finally {
      await server.stop()
    }
  })

  it('leaves no folder behind when it refuses', async () => {
    await addAccount({ file, email: 'you@example.com', password: PASSWORD, vault: join(home, 'Notes') })
    const fresh = join(home, 'Fresh')
    for (const [email, password] of [['you@example.com', PASSWORD], ['not an address', PASSWORD], ['new@example.com', 'short']]) {
      const refused = await runCli(['--accounts', file, '--vault', fresh, '--add-account', email, '--password', password])
      expect(refused.code, email).toBe(1)
      expect(existsSync(fresh), `a folder was made for ${email}`).toBe(false)
    }
  })

  it('makes no account when the folder cannot be made, and says why', async () => {
    const below = join(home, 'a-file', 'Fresh')
    await writeFile(join(home, 'a-file'), 'not a folder\n')
    const refused = await runCli(['--accounts', file, '--vault', below, '--add-account', 'you@example.com', '--password', PASSWORD])
    expect({ code: refused.code, err: refused.err }).toEqual({ code: 1, err: `\n  ${below} could not be made (ENOTDIR).\n\n` })
    expect((await loadAccounts(file)).accounts).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('says of a link that leads nowhere what is wrong with it', async () => {
    const broken = join(home, 'Broken')
    const looping = join(home, 'Looping')
    await symlink(join(home, 'Drive', 'Notes'), broken)
    await symlink(looping, looping)
    for (const [folder, code] of [
      [broken, 'ENOENT'],
      [join(broken, 'Sub'), 'ENOENT'],
      [join(broken, 'Sub', 'Below'), 'ENOENT'],
      [looping, 'ELOOP'],
      [join(looping, 'Sub'), 'ELOOP'],
      [join(looping, 'Sub', 'Below'), 'ELOOP'],
    ]) {
      const refused = await runCli(['--accounts', file, '--vault', folder, '--add-account', 'you@example.com', '--password', PASSWORD])
      expect({ code: refused.code, err: refused.err }).toEqual({ code: 1, err: `\n  ${folder} could not be made (${code}).\n\n` })
    }
    expect(existsSync(join(home, 'Drive'))).toBe(false)
    expect((await loadAccounts(file)).accounts).toEqual([])
  })

  // A folder that is there, and in which none can be made because there is
  // no such thing: what an automounted folder without its drive answers too.
  it.skipIf(process.platform !== 'linux')('comes to an end where no folder can ever be made', async () => {
    const child = spawnServer(['--accounts', file, '--vault', '/proc/nope/Notes', '--add-account', 'you@example.com', '--password', PASSWORD], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let err = ''
    child.stderr?.on('data', (chunk) => (err += String(chunk)))
    const code = await exitOf(child, 8_000)
    expect({ code, err }).toEqual({ code: 1, err: '\n  /proc/nope/Notes could not be made (ENOENT).\n\n' })
    expect(existsSync(`${file}.lock`)).toBe(false)
  })

  it.skipIf(process.platform !== 'linux').each(['/proc/nope', '/proc/nope/Sub'])('does so for the folder of the accounts file: %s', async (folder) => {
    const child = spawnServer(['--accounts', `${folder}/accounts.json`, '--vault', home, '--add-account', 'you@example.com', '--password', PASSWORD], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let err = ''
    child.stderr?.on('data', (chunk) => (err += String(chunk)))
    const code = await exitOf(child, 8_000)
    expect({ code, err }).toEqual({ code: 1, err: `\n  ENOENT: no such file or directory, mkdir '${folder}'\n\n` })
  })

  it.skipIf(process.platform === 'win32')('keeps every folder made for the accounts file to its owner', async () => {
    const above = join(home, 'Private')
    const made = await runCli(['--accounts', join(above, 'Sub', 'accounts.json'), '--vault', join(home, 'Notes'), '--add-account', 'you@example.com', '--password', PASSWORD])
    expect(made.code, made.err).toBe(0)
    for (const folder of [above, join(above, 'Sub')]) expect((await stat(folder)).mode & 0o777, folder).toBe(0o700)
  })
})

describe('passwords and addresses, whatever system typed them', { timeout: 60_000 }, () => {
  // One visible text, two spellings: é as one character, and as e with an
  // accent after it, which is what some input methods and macOS file names give.
  const COMPOSED = 'p\u00e4ssw\u00f6rter'
  const DECOMPOSED = 'pa\u0308sswo\u0308rter'
  /** @type {string} */ let home
  /** @type {string} */ let file
  /** @type {import('./testing/serverUnderTest.mjs').RunningServer | undefined} */ let server

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-spelling-'))
    file = join(home, 'accounts.json')
    await mkdir(join(home, 'Notes'))
    server = undefined
  })
  afterEach(async () => {
    await server?.stop()
    await rm(home, { recursive: true, force: true })
  })

  const serve = async () => {
    server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    return server.base
  }
  /** @param {string} email @param {string} password */
  const add = (email, password) =>
    runCli(['--accounts', file, '--vault', join(home, 'Notes'), '--add-account', email, '--password', password])

  it('refuses a piped password that is not UTF-8, before anything is written', async () => {
    const said = '\n  The password that was piped in is not UTF-8 text. Send it as UTF-8, or type it when asked.\n\n'
    const latin = Buffer.from(`${COMPOSED}\n${COMPOSED}\n`, 'latin1')
    const input = /** @type {any} */ (latin)
    const made = await runCli(['--accounts', file, '--vault', join(home, 'Notes'), '--add-account', 'you@example.com'], { input })
    expect({ code: made.code, err: made.err }).toEqual({ code: 1, err: said })
    expect(existsSync(file)).toBe(false)

    await add('you@example.com', 'a long enough password')
    const before = await readFile(file, 'utf8')
    const changed = await runCli(['--accounts', file, '--set-password', 'you@example.com'], { input })
    expect({ code: changed.code, err: changed.err }).toEqual({ code: 1, err: said })
    expect(await readFile(file, 'utf8')).toBe(before)

    // The same text as UTF-8 is taken.
    const fine = await runCli(['--accounts', file, '--set-password', 'you@example.com'], { input: `${COMPOSED}\n${COMPOSED}\n` })
    expect(fine.code, fine.err).toBe(0)
  })

  it('takes an accented password in either spelling, whichever it was set in', async () => {
    expect((await add('one@example.com', DECOMPOSED)).code).toBe(0)
    expect((await add('two@example.com', COMPOSED)).code).toBe(0)
    const at = await serve()
    for (const email of ['one@example.com', 'two@example.com']) {
      for (const password of [COMPOSED, DECOMPOSED]) {
        expect((await signInTo(at, email, password)).status, `${email} ${[...password].length}`).toBe(200)
      }
      expect((await signInTo(at, email, 'passworter')).status).toBe(401)
    }
  })

  it('still takes a password stored decomposed by an earlier version, typed the same way', async () => {
    const account = await addAccount({ file, email: 'old@example.com', password: COMPOSED, vault: join(home, 'Notes') })
    const { scryptSync } = await import('node:crypto')
    const store = await loadAccounts(file)
    const { N, r, p, keylen } = account.kdf
    store.accounts[0].hash = scryptSync(DECOMPOSED, Buffer.from(account.salt, 'base64'), keylen, { N, r, p, maxmem: 96 * 1024 * 1024 }).toString('base64')
    await saveAccounts(file, store)
    expect((await signInTo(await serve(), 'old@example.com', DECOMPOSED)).status).toBe(200)
  })

  it('counts the length of a password by its composed form', async () => {
    const short = await add('short@example.com', 'secrete\u0301') // seven characters, eight pieces
    expect(short.code).toBe(1)
    expect(short.err).toMatch(/at least \d+ characters/)
  })

  it('takes one address in either spelling for one address', async () => {
    const [composed, decomposed] = ['jos\u00e9@example.com', 'jose\u0301@example.com']
    expect((await add(composed, 'a long enough password')).code).toBe(0)
    const twice = await add(decomposed, 'a long enough password')
    expect(twice.code, 'a second account that looks the same was made').toBe(1)
    expect(twice.err).toMatch(/already an account/i)
    const at = await serve()
    expect((await signInTo(at, decomposed, 'a long enough password')).status).toBe(200)

    // One address, so one budget of guesses.
    const statuses = []
    for (let guess = 0; guess < 7; guess += 1) {
      statuses.push((await signInTo(at, guess % 2 ? composed : decomposed, 'not the password')).status)
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 401, 429])

    // Two such records, from before this was noticed, are said to be one.
    const store = await loadAccounts(file)
    store.accounts.push({ ...store.accounts[0], id: 'another', email: decomposed })
    await saveAccounts(file, store)
    const listed = await runCli(['--accounts', file, '--list-accounts'])
    expect(listed.out).toMatch(/can never be signed in to/)
  })

  it('refuses an address holding a character nobody can see', async () => {
    for (const email of ['you@example.com\u200b', '\u202emoc.elpmaxe@kcatta', 'y\u00adou@example.com', 'you@exam\ufeffple.com']) {
      const refused = await add(email, 'a long enough password')
      expect({ email, code: refused.code, err: refused.err }).toEqual({
        email,
        code: 1,
        err: '\n  That email address contains an invisible character. Type it instead of pasting it.\n\n',
      })
    }
    expect(existsSync(file)).toBe(false)
  })

  it('keeps characters that turn the text round out of the listing, and joined emoji whole', async () => {
    await add('you@example.com', 'a long enough password')
    const at = await serve()
    const signedIn = await signInTo(at, 'you@example.com', 'a long enough password', {
      device: 'Ana\u202e\u2066\u200f\u061c \u{1f469}\u200d\u{1f4bb}\u2069\u200e',
    })
    expect(signedIn.status).toBe(200)
    expect((await loadAccounts(file)).sessions[0].device).toBe('Ana \u{1f469}\u200d\u{1f4bb}')

    // And one stored by an earlier version is cleaned as it is printed.
    const store = await loadAccounts(file)
    store.sessions[0].device = 'x\u202ecaM a'
    await saveAccounts(file, store)
    const listed = await runCli(['--accounts', file, '--list-accounts'])
    expect(listed.out).toContain('signed in  xcaM a')
  })
})

describe('a lock on the accounts file that nobody holds', { timeout: 60_000 }, () => {
  const PASSWORD = 'a long enough password'
  /** @type {string} */ let home
  /** @type {string} */ let file
  /** @type {string} */ let lock
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-lock-'))
    file = join(home, 'accounts.json')
    lock = `${file}.lock`
    await mkdir(join(home, 'Notes'))
    await addAccount({ file, email: 'you@example.com', password: PASSWORD, vault: join(home, 'Notes') })
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  const ahead = () => new Date(Date.now() + 2 * 60 * 60 * 1000)

  it('is taken away after the wait when it is dated in the future, and the sign-in goes through', async () => {
    // What is left when the server was killed at the wrong moment and the
    // clock was set back afterwards. Every sign-in answered 500 until the
    // clock had passed the lock's date.
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    try {
      await writeFile(lock, '')
      await utimes(lock, ahead(), ahead())
      const started = Date.now()
      const answer = await signInTo(server.base, 'you@example.com', PASSWORD)
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      // Waited for all the same: on a network drive whose clock runs ahead,
      // a lock that is really held has such a date.
      expect(Date.now() - started).toBeGreaterThan(4000)
      expect(existsSync(lock)).toBe(false)
    } finally {
      await server.stop()
    }
  })

  it('is left alone when it changed during the wait, and the message says what can be done', async () => {
    await writeFile(lock, '')
    await utimes(lock, ahead(), ahead())
    // Another holder of it, half-way: somebody is at work after all.
    const touching = setInterval(() => void utimes(lock, ahead(), ahead()).catch(() => {}), 200)
    try {
      const refused = await runCli(['--accounts', file, '--set-password', 'you@example.com', '--password', PASSWORD])
      expect(refused.code).toBe(1)
      expect(refused.err).toContain(lock)
      expect(refused.err).toMatch(/has been held for too long\. If no SpaceLink server or command is running, delete that file\.\n\n$/)
      expect(existsSync(lock)).toBe(true)
    } finally {
      clearInterval(touching)
    }
  })
})

describe('an accounts file whose lists are not lists', { timeout: 60_000 }, () => {
  const PASSWORD = 'a long enough password'
  /** @type {string} */ let home
  /** @type {string} */ let file
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-notalist-'))
    file = join(home, 'accounts.json')
    await mkdir(join(home, 'Notes'))
    await addAccount({ file, email: 'you@example.com', password: PASSWORD, vault: join(home, 'Notes') })
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  const said = () => `\n  ${file} is not valid JSON. Move it aside to start over, or repair it — it holds every account.\n\n`

  it('is refused by every command and by the server, and never written over', async () => {
    const store = JSON.parse(await readFile(file, 'utf8'))
    for (const damaged of [
      { accounts: store.accounts[0], sessions: [] },
      { accounts: store.accounts, sessions: { one: 1 } },
      { accounts: 'none' },
    ]) {
      const written = JSON.stringify(damaged)
      await writeFile(file, written)
      for (const command of [
        ['--list-accounts'],
        ['--vault', join(home, 'Notes'), '--add-account', 'b@example.com', '--password', PASSWORD],
        ['--set-password', 'you@example.com', '--password', PASSWORD],
        ['--vault', join(home, 'Notes'), '--port', '0'],
      ]) {
        const child = await runCli(['--accounts', file, ...command])
        expect({ command: command[0], code: child.code, err: child.err }).toEqual({ command: command[0], code: 1, err: said() })
      }
      expect(await readFile(file, 'utf8')).toBe(written)
    }
  })

  it('is fine without one of them, or with null in its place', async () => {
    const store = JSON.parse(await readFile(file, 'utf8'))
    for (const sparse of [{ accounts: store.accounts }, { accounts: store.accounts, sessions: null }]) {
      await writeFile(file, JSON.stringify(sparse))
      const listed = await runCli(['--accounts', file, '--list-accounts'])
      expect(listed.code, listed.err).toBe(0)
      expect(listed.out).toContain('you@example.com')
    }
  })

  it('--accounts "" is refused by the commands that change an account, before a password is asked for', async () => {
    for (const command of [['--vault', join(home, 'Notes'), '--add-account', 'you@example.com'], ['--set-password', 'you@example.com']]) {
      const refused = await runCli(['--accounts', '', ...command])
      expect(refused).toEqual({
        code: 1,
        out: '',
        err: '\n  --accounts "" turns accounts off, so there is nowhere to keep an account.\n\n',
      })
    }
  })
})

describe('a JSON value that has no text of its own', { timeout: 60_000 }, () => {
  // `{"toString":1,"valueOf":1}` is an object JavaScript cannot turn into text.
  // It was thrown before the sign-in was counted: a 500 and a line on stderr
  // for each, for anyone on the network, without end.
  const TEXTLESS = { toString: 1, valueOf: 1 }

  it('is an ordinary wrong sign-in, counted like any other', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-textless-'))
    const file = join(home, 'accounts.json')
    await addAccount({ file, email: 'you@example.com', password: 'a long enough password', vault: join(home, 'Notes') })
    const server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    try {
      // A label like that is no reason to refuse the right password.
      expect((await signInTo(server.base, 'you@example.com', 'a long enough password', { device: TEXTLESS })).status).toBe(200)
      expect((await loadAccounts(file)).sessions[0].device).toBe('[object Object]')
      expect((await signInTo(server.base, 'you@example.com', TEXTLESS)).status).toBe(401)
      const statuses = []
      for (let guess = 0; guess < 7; guess += 1) statuses.push((await signInTo(server.base, TEXTLESS, 'x')).status)
      expect(statuses).toEqual([401, 401, 401, 401, 401, 401, 429])
      expect(server.stderr()).not.toMatch(/failed/)
    } finally {
      await server.stop()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('is a name like any other in a rename', async () => {
    const missing = await call('/api/rename', { method: 'POST', body: JSON.stringify({ from: TEXTLESS, to: 'Moved.md' }) })
    expect(missing.status).toBe(404)
    expect((await missing.json()).error).toContain('[object Object]')
    const named = await call('/api/rename', { method: 'POST', body: JSON.stringify({ from: 'Home.md', to: TEXTLESS }) })
    expect(named.status).toBe(200)
    expect((await named.json()).to).toBe('[object Object]')
    await rm(join(vault, '[object Object]'), { force: true })
  })
})

describe('a folder that goes while the server runs', { timeout: 60_000 }, () => {
  it('is said by /api/vault in the words the listing uses, also after it was open', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-went-'))
    const folder = join(home, 'Notes')
    await mkdir(folder)
    await writeFile(join(folder, 'Home.md'), '# Home\n')
    const server = await startServer({ vault: folder, token: TOKEN, distDir: join(home, '__no_dist__') })
    const ask = async (path) => {
      const response = await fetch(`${server.base}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } })
      return { status: response.status, body: await response.json() }
    }
    try {
      expect((await ask('/api/vault')).status).toBe(200)
      expect((await ask('/api/file?path=Nothing.md')).status).toBe(404)
      await rename(folder, join(home, 'Away'))
      const refused = await ask('/api/vault')
      expect(refused.status).toBe(503)
      expect(refused).toEqual(await ask('/api/files'))
      await rename(join(home, 'Away'), folder)
      expect((await ask('/api/vault')).status).toBe(200)
    } finally {
      await server.stop()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('is said by both alike when a file has taken its place', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-filed-'))
    const folder = join(home, 'Notes')
    await mkdir(folder)
    const server = await startServer({ vault: folder, token: TOKEN, distDir: join(home, '__no_dist__') })
    const ask = async (path) => {
      const response = await fetch(`${server.base}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } })
      return { status: response.status, body: await response.json() }
    }
    try {
      expect((await ask('/api/vault')).status).toBe(200)
      // Tried again: the server may still be writing its first history in there.
      await rm(folder, { recursive: true, maxRetries: 5 })
      await writeFile(folder, 'not a folder\n')
      const refused = await ask('/api/vault')
      expect(refused).toEqual({ status: 503, body: { error: 'The path this vault points at is not a folder.' } })
      expect(await ask('/api/files')).toEqual(refused)
    } finally {
      await server.stop()
      await rm(home, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('goes on working when it was moved and a link left in its place', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-relinked-'))
    const folder = join(home, 'Notes')
    await mkdir(folder)
    await writeFile(join(folder, 'Home.md'), '# Home\n')
    const server = await startServer({ vault: folder, token: TOKEN, distDir: join(home, '__no_dist__') })
    const ask = (path, init = {}) => fetch(`${server.base}${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}` } })
    try {
      expect((await ask('/api/file?path=Home.md')).status).toBe(200)
      await rename(folder, join(home, 'Moved'))
      await symlink(join(home, 'Moved'), folder)
      expect((await ask('/api/file?path=Home.md')).status).toBe(200)
      expect((await ask('/api/file?path=New.md', { method: 'PUT', body: 'new\n' })).status).toBe(200)
      expect(await readFile(join(home, 'Moved', 'New.md'), 'utf8')).toBe('new\n')
    } finally {
      await server.stop()
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.platform === 'win32')('two accounts whose folders meet, or part', { timeout: 90_000 }, () => {
  const PASSWORD = 'a long enough password'
  /** @type {string} */ let home
  /** @type {string} */ let file
  /** @type {string} */ let mine
  /** @type {string} */ let theirs
  /** @type {import('./testing/serverUnderTest.mjs').RunningServer} */ let server
  /** @type {{ close: () => Promise<void> }[]} */ let streams

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-meet-'))
    file = join(home, 'accounts.json')
    mine = join(home, 'Notes')
    theirs = join(home, 'Theirs')
    streams = []
    server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
  })
  afterEach(async () => {
    for (const stream of streams) await stream.close()
    await server.stop()
    await rm(home, { recursive: true, force: true })
  })

  /** An account on `folder`, signed in. @param {string} email @param {string} folder */
  async function person(email, folder) {
    await addAccount({ file, email, password: PASSWORD, vault: folder })
    const { token } = await signInTo(server.base, email, PASSWORD)
    return device(token)
  }

  /** What a device holding `token` can ask. @param {string} token */
  function device(token) {
    const ask = (path, init = {}) =>
      fetch(`${server.base}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } })
    return {
      ask,
      files: async () => {
        const response = await ask('/api/files')
        if (response.status !== 200) return response.status
        return (await response.json()).files.map((entry) => entry.path)
      },
      stream: async () => {
        const stream = await openStream(server.base, token)
        streams.push(stream)
        return stream
      },
    }
  }

  /**
   * Both save one note at the same moment, each on top of what is there: one
   * of the two has to be refused, or its edit is gone without a word.
   * @param {ReturnType<typeof device>} a @param {string} pathA
   * @param {ReturnType<typeof device>} b @param {string} pathB
   * @param {string} onDiskAt
   */
  async function saveTogether(a, pathA, b, pathB, onDiskAt) {
    const both = []
    for (let round = 0; round < 40; round += 1) {
      await writeFile(onDiskAt, `round ${round}\n`)
      const etag = `"${hashOf(await readFile(onDiskAt))}"`
      const put = async (who, path, name) => {
        const send = () =>
          who.ask(`/api/file?path=${path}`, { method: 'PUT', headers: { 'if-match': etag }, body: `${name} ${round}\n`.repeat(2000) })
        const answer = await send()
        // The server found out during this very save that the two folders are
        // one: nothing was written, and a device sends it again.
        return answer.status === 503 && /has just changed/.test(await answer.clone().text()) ? send() : answer
      }
      const statuses = (await Promise.all([put(a, pathA, 'a'), put(b, pathB, 'b')])).map((response) => response.status).sort()
      if (statuses.join() !== '200,409') both.push({ round, statuses })
    }
    return both
  }

  it('gives each their own notes once the link between them is replaced by a folder', async () => {
    await mkdir(mine)
    await writeFile(join(mine, 'mine.md'), 'mine\n')
    await symlink(mine, theirs)
    const you = await person('you@example.com', mine)
    const them = await person('them@example.com', theirs)
    expect(await you.files()).toEqual(['mine.md'])
    expect(await them.files()).toEqual(['mine.md'])
    const stream = await them.stream()

    await unlink(theirs)
    await mkdir(theirs)
    await writeFile(join(theirs, 'theirs.md'), 'theirs\n')
    expect(await them.files()).toEqual(['theirs.md'])
    expect(await you.files()).toEqual(['mine.md'])
    expect((await them.ask('/api/file?path=saved.md', { method: 'PUT', body: 'x' })).status).toBe(200)
    expect(existsSync(join(theirs, 'saved.md'))).toBe(true)
    expect(existsSync(join(mine, 'saved.md')), 'the note landed in the other account').toBe(false)
    // The stream was opened on the other person's folder, and must not go on
    // telling about it.
    expect(await until(() => stream.state.closed), 'the stream on the other folder stayed open').toBe(true)
  })

  it('does so too when the link was the first to be used', async () => {
    await mkdir(mine)
    await writeFile(join(mine, 'mine.md'), 'mine\n')
    await symlink(mine, theirs)
    const them = await person('them@example.com', theirs)
    expect(await them.files()).toEqual(['mine.md'])
    const you = await person('you@example.com', mine)
    expect(await you.files()).toEqual(['mine.md'])

    await unlink(theirs)
    await mkdir(theirs)
    await writeFile(join(theirs, 'theirs.md'), 'theirs\n')
    expect(await you.files(), 'the owner of the folder was given the other one').toEqual(['mine.md'])
    expect(await them.files()).toEqual(['theirs.md'])
  })

  it('refuses one of two saves of a note that two accounts reach through nested folders', async () => {
    await mkdir(join(mine, 'Shared'), { recursive: true })
    const you = await person('you@example.com', mine)
    // Through a link as well: the folder it leads to is what counts.
    await symlink(join(mine, 'Shared'), theirs)
    const them = await person('them@example.com', theirs)
    expect(await saveTogether(you, 'Shared/plan.md', them, 'plan.md', join(mine, 'Shared', 'plan.md'))).toEqual([])
  })

  it('refuses one of two saves after one folder was replaced by a link to the other', async () => {
    await mkdir(mine)
    await mkdir(theirs)
    const you = await person('you@example.com', mine)
    const them = await person('them@example.com', theirs)
    expect(await you.files()).toEqual([])
    expect(await them.files()).toEqual([])
    await rm(theirs, { recursive: true, maxRetries: 5 })
    await symlink(mine, theirs)
    expect(await saveTogether(you, 'plan.md', them, 'plan.md', join(mine, 'plan.md'))).toEqual([])
  })

  it('takes two spellings for one folder also when it was missing at first', async () => {
    // The drive was not mounted when both devices first asked, so nothing
    // could tell that the two paths lead to one folder.
    await symlink(mine, theirs)
    const you = await person('you@example.com', mine)
    const them = await person('them@example.com', theirs)
    expect(await you.files()).toBe(503)
    expect(await them.files()).toBe(503)
    await mkdir(mine)
    expect(await you.files()).toEqual([])
    expect(await them.files()).toEqual([])
    expect(await saveTogether(you, 'plan.md', them, 'plan.md', join(mine, 'plan.md'))).toEqual([])

    // One folder, one change stream: each hears of the other's save as that
    // device's, not as an edit made outside the app.
    await pause(1500) // past the watch coming back, which ends the streams once
    const [heardByYou, heardByThem] = [await you.stream(), await them.stream()]
    await them.ask('/api/file?path=said.md', { method: 'PUT', body: 'x', headers: { 'x-spacelink-client': 'their-pc' } })
    await you.ask('/api/file?path=answered.md', { method: 'PUT', body: 'y', headers: { 'x-spacelink-client': 'my-pc' } })
    await pause(1500)
    for (const { events } of [heardByYou, heardByThem]) {
      expect(events.map(({ path, origin }) => ({ path, origin }))).toEqual([
        { path: 'said.md', origin: 'their-pc' },
        { path: 'answered.md', origin: 'my-pc' },
      ])
    }
  })

  it('does so for the folder the server was started on, too', async () => {
    const primary = join(home, 'Primary')
    await rm(primary, { recursive: true, force: true, maxRetries: 5 })
    await symlink(primary, theirs)
    const them = await person('them@example.com', theirs)
    expect(await them.files()).toBe(503)
    await mkdir(primary)
    expect(await them.files()).toEqual([])
    const owner = device(TOKEN)
    expect(await owner.files()).toEqual([])
    await pause(6500) // the watch on a missing folder looks every five seconds
    const [heardByOwner, heardByThem] = [await owner.stream(), await them.stream()]
    await owner.ask('/api/file?path=said.md', { method: 'PUT', body: 'x', headers: { 'x-spacelink-client': 'owner' } })
    await pause(1500)
    for (const { events } of [heardByOwner, heardByThem]) {
      expect(events.map(({ path, origin }) => ({ path, origin }))).toEqual([{ path: 'said.md', origin: 'owner' }])
    }
  })

  /**
   * Several folders, each with accounts that reach it by different spellings,
   * signed in without a password each: hashing sixty takes too long.
   * @param {number} folders
   * @param {number} spellings
   */
  async function crowd(folders, spellings) {
    const store = await loadAccounts(file)
    const { salt, hash, kdf } = await hashPassword(PASSWORD)
    const crowds = []
    for (let which = 0; which < folders; which += 1) {
      const folder = join(home, `Shared ${which}`)
      const devices = []
      for (let spelling = 0; spelling < spellings; spelling += 1) {
        const id = `${which}-${spelling}`
        const vault = spelling === 0 ? folder : join(home, `Link ${id}`)
        if (spelling > 0) await symlink(folder, vault)
        store.accounts.push({ id, email: `${id}@example.com`, vault, salt, hash, kdf, createdAt: Date.now() })
        const token = `a token for ${id}`
        store.sessions.push({ id: sessionId(token), accountId: id, device: 'a device', createdAt: Date.now(), expiresAt: Date.now() + 3_600_000 })
        devices.push(device(token))
      }
      crowds.push({ folder, devices })
    }
    await saveAccounts(file, store)
    return crowds
  }

  /**
   * One device of each crowd saves a note; everybody else in it must hear of
   * it as that device's, once. Heard as nobody's, the folder is open twice.
   * @param {Awaited<ReturnType<typeof crowd>>} crowds
   */
  async function hearOneAnother(crowds) {
    const heard = await Promise.all(crowds.map(({ devices }) => Promise.all(devices.map((each) => each.stream()))))
    await Promise.all(
      crowds.map(({ devices }) =>
        devices[0].ask('/api/file?path=said.md', { method: 'PUT', body: 'x', headers: { 'x-spacelink-client': 'the-writer' } }),
      ),
    )
    await pause(1500)
    for (const [which, listeners] of heard.entries()) {
      for (const [spelling, { events }] of listeners.entries()) {
        expect({ which, spelling, heard: events.map(({ path, origin }) => ({ path, origin })) }).toEqual({
          which,
          spelling,
          heard: [{ path: 'said.md', origin: 'the-writer' }],
        })
      }
    }
  }

  it('opens a folder once when its devices all arrive at the same moment, by different spellings', async () => {
    const crowds = await crowd(10, 5)
    for (const { folder } of crowds) await mkdir(folder)
    const answers = await Promise.all(crowds.flatMap(({ devices }) => devices.map((each) => each.files())))
    expect(answers).toEqual(answers.map(() => []))
    // Whatever was opened twice may be put right by the next request, and is
    // by the stream each device opens: that is soon enough.
    await hearOneAnother(crowds)
  })

  it('does so too when the folders were all missing before', async () => {
    const crowds = await crowd(10, 5)
    const everybody = () => Promise.all(crowds.flatMap(({ devices }) => devices.map((each) => each.files())))
    expect(new Set(await everybody())).toEqual(new Set([503]))
    for (const { folder } of crowds) await mkdir(folder)
    expect((await everybody()).every((answer) => Array.isArray(answer))).toBe(true)
    await pause(6500) // the watch on a missing folder looks every five seconds
    await hearOneAnother(crowds)
  })

  const FOLDER_CHANGED = '{"error":"This account\'s folder has just changed. Try again in a moment."}'

  it('writes nothing when a save arrives as a link is pointed at a third folder', async () => {
    // Theirs is a link to mine and is used first, so it is what the folder of
    // both is known by. My save must not follow it to their new folder.
    const elsewhere = join(home, 'Elsewhere')
    await mkdir(mine)
    await mkdir(elsewhere)
    await writeFile(join(mine, 'n.md'), 'mine, before\n')
    await writeFile(join(elsewhere, 'n.md'), 'theirs, private\n')
    await symlink(mine, theirs)
    const them = await person('them@example.com', theirs)
    expect(await them.files()).toEqual(['n.md'])
    await addAccount({ file, email: 'you@example.com', password: PASSWORD, vault: mine })
    const { token } = await signInTo(server.base, 'you@example.com', PASSWORD)
    const you = device(token)
    expect(await you.files()).toEqual(['n.md'])

    const save = await halfSent(server.ready.port, 'PUT /api/file?path=n.md HTTP/1.1', token, 'mine, new\n')
    try {
      await unlink(theirs)
      await symlink(elsewhere, theirs)
      const answer = await save.finish()
      expect(await readFile(join(elsewhere, 'n.md'), 'utf8'), 'the note landed in the other account').toBe('theirs, private\n')
      expect(await readFile(join(mine, 'n.md'), 'utf8')).toBe('mine, before\n')
      expect(answer.split('\r\n')[0], answer).toBe('HTTP/1.1 503 Service Unavailable')
      expect(answer).toContain(FOLDER_CHANGED)
      // Sent again, it lands where it belongs.
      expect((await you.ask('/api/file?path=n.md', { method: 'PUT', body: 'mine, new\n' })).status).toBe(200)
      expect(await readFile(join(mine, 'n.md'), 'utf8')).toBe('mine, new\n')
    } finally {
      save.drop()
    }
  })

  it('writes nothing when a save or a rename arrives as its account is pointed at another folder', async () => {
    await mkdir(mine)
    await mkdir(theirs)
    await writeFile(join(mine, 'n.md'), 'before\n')
    await addAccount({ file, email: 'you@example.com', password: PASSWORD, vault: mine })
    const { token } = await signInTo(server.base, 'you@example.com', PASSWORD)
    const save = await halfSent(server.ready.port, 'PUT /api/file?path=n.md HTTP/1.1', token, 'after the move\n')
    const move = await halfSent(server.ready.port, 'POST /api/rename HTTP/1.1', token, '{"from":"n.md","to":"gone.md"}')
    try {
      const moved = await runCli(['--accounts', file, '--set-vault', 'you@example.com', '--vault', theirs])
      expect(moved.code, moved.err).toBe(0)
      for (const half of [save, move]) {
        const answer = await half.finish()
        expect(answer.split('\r\n')[0], answer).toBe('HTTP/1.1 503 Service Unavailable')
        expect(answer).toContain(FOLDER_CHANGED)
      }
      expect(await readFile(join(mine, 'n.md'), 'utf8')).toBe('before\n')
      expect(await notesIn(mine)).toEqual(['n.md'])
      expect(await notesIn(theirs)).toEqual([])
      const again = await device(token).ask('/api/file?path=n.md', { method: 'PUT', body: 'after the move\n' })
      expect(again.status).toBe(200)
      expect(await notesIn(theirs)).toEqual(['n.md'])
    } finally {
      save.drop()
      move.drop()
    }
  })

  it('has an account share the folder the server was started on, though the owner comes later', async () => {
    const primary = join(home, 'Primary')
    await server.stop()
    await mkdir(primary, { recursive: true })
    server = await startServer({ vault: primary, token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    await symlink(primary, theirs)
    const them = await person('them@example.com', theirs)
    const heard = await them.stream()
    const owner = device(TOKEN)
    await owner.ask('/api/file?path=said.md', { method: 'PUT', body: 'x', headers: { 'x-spacelink-client': 'owner' } })
    await pause(1500)
    expect(heard.state.closed, 'the folder was open twice, and one of the two was given up').toBe(false)
    expect(heard.events.map(({ path, origin }) => ({ path, origin }))).toEqual([{ path: 'said.md', origin: 'owner' }])
  })

  it('opens the folder once again when the link it was first known by was gone for a while', async () => {
    await mkdir(mine)
    await symlink(mine, theirs)
    const them = await person('them@example.com', theirs)
    expect(await them.files()).toEqual([])
    const you = await person('you@example.com', mine)
    expect(await you.files()).toEqual([])

    await unlink(theirs)
    expect(await you.files(), 'a folder that is there was lost with the link of somebody else').toEqual([])
    expect(await them.files()).toBe(503)
    await symlink(mine, theirs)
    expect(await them.files()).toEqual([])
    expect(await you.files()).toEqual([])
    await pause(6500) // the watch looks every five seconds, and ends the streams once
    const [heardByYou, heardByThem] = [await you.stream(), await them.stream()]
    await you.ask('/api/file?path=said.md', { method: 'PUT', body: 'x', headers: { 'x-spacelink-client': 'my-pc' } })
    await pause(1500)
    for (const { events } of [heardByYou, heardByThem]) {
      expect(events.map(({ path, origin }) => ({ path, origin }))).toEqual([{ path: 'said.md', origin: 'my-pc' }])
    }
  })

  it('ends an open change stream when its account is pointed at another folder', async () => {
    await mkdir(mine)
    await mkdir(theirs)
    const you = await person('you@example.com', mine)
    const them = await person('them@example.com', mine)
    const [ofYou, ofThem] = [await you.stream(), await them.stream()]
    const moved = await runCli(['--accounts', file, '--set-vault', 'them@example.com', '--vault', theirs])
    expect(moved.code, moved.err).toBe(0)
    expect(await until(() => ofThem.state.closed), 'the stream stayed on the old folder').toBe(true)
    await you.ask('/api/file?path=diary.md', { method: 'PUT', body: 'x' })
    await pause(500)
    expect(ofThem.events).toEqual([])
    expect(ofYou.state.closed, 'a stream that had not moved was ended').toBe(false)
    expect(ofYou.events.map((event) => event.path)).toEqual(['diary.md'])
  })
})

describe('a request already open when its device is signed out', { timeout: 90_000 }, () => {
  const PASSWORD = 'a long enough password'
  /** @type {string} */ let home
  /** @type {string} */ let file
  /** @type {string} */ let folder
  /** @type {import('./testing/serverUnderTest.mjs').RunningServer} */ let server
  /** @type {string} */ let token

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-open-'))
    file = join(home, 'accounts.json')
    folder = join(home, 'Notes')
    await mkdir(folder)
    await mkdir(join(home, 'Primary'))
    await writeFile(join(folder, 'Home.md'), 'before\n')
    await addAccount({ file, email: 'you@example.com', password: PASSWORD, vault: folder })
    server = await startServer({ vault: join(home, 'Primary'), token: TOKEN, accountsFile: file, distDir: join(home, '__no_dist__') })
    token = (await signInTo(server.base, 'you@example.com', PASSWORD)).token
  })
  afterEach(async () => {
    await server.stop()
    await rm(home, { recursive: true, force: true })
  })

  const signOut = () => fetch(`${server.base}/api/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })

  it('is refused once its body has arrived, and writes nothing', async () => {
    const save = await halfSent(server.ready.port, 'PUT /api/file?path=Home.md HTTP/1.1', token, 'text sent too late\n')
    const move = await halfSent(server.ready.port, 'POST /api/rename HTTP/1.1', token, '{"from":"Home.md","to":"Gone.md"}')
    try {
      expect((await signOut()).status).toBe(200)
      for (const half of [save, move]) {
        const answer = await half.finish()
        expect(answer.split('\r\n')[0], answer).toBe('HTTP/1.1 401 Unauthorized')
        expect(answer).toContain('{"error":"A valid access token is required."}')
      }
      expect(await readFile(join(folder, 'Home.md'), 'utf8')).toBe('before\n')
      expect(existsSync(join(folder, 'Gone.md'))).toBe(false)
    } finally {
      save.drop()
      move.drop()
    }
  })

  it('is an ordinary 500 when it cannot be told whether the sign-in still holds', async () => {
    const save = await halfSent(server.ready.port, 'PUT /api/file?path=Home.md HTTP/1.1', token, 'text sent just now\n')
    try {
      await writeFile(file, '{ "accounts": [')
      const answer = await save.finish()
      expect(answer.split('\r\n')[0], answer).toBe('HTTP/1.1 500 Internal Server Error')
      expect(await readFile(join(folder, 'Home.md'), 'utf8')).toBe('before\n')
    } finally {
      save.drop()
    }
  })

  it('goes on when nothing happened to the sign-in, and always with the access token', async () => {
    const save = await halfSent(server.ready.port, 'PUT /api/file?path=Home.md HTTP/1.1', token, 'text in two parts\n')
    expect((await save.finish()).split('\r\n')[0]).toBe('HTTP/1.1 200 OK')
    const owner = await halfSent(server.ready.port, 'PUT /api/file?path=Owner.md HTTP/1.1', TOKEN, 'text in two parts\n')
    await writeFile(file, '{ "accounts": [')
    expect((await owner.finish()).split('\r\n')[0]).toBe('HTTP/1.1 200 OK')
  })

  /** Every note at once, not read any further than its head until `read`. */
  async function stalledBundle() {
    const { get } = await import('node:http')
    const response = await new Promise((done, fail) =>
      get(`${server.base}/api/bundle`, { agent: false, headers: { authorization: `Bearer ${token}` } }, done).once('error', fail),
    )
    expect(response.statusCode).toBe(200)
    return {
      read: () =>
        new Promise((done) => {
          let text = ''
          response.on('data', (chunk) => (text += String(chunk)))
          response.on('error', () => {})
          response.once('close', () => done({ text, whole: response.complete }))
        }),
    }
  }
  /** Enough text that no connection holds it all. @param {string} word */
  const rewriteAll = async (word) => {
    for (let index = 0; index < 100; index += 1) {
      await writeFile(join(folder, `n${String(index).padStart(3, '0')}.md`), `${word} ${'x'.repeat(500_000)}\n`)
    }
  }

  it('hands out no more notes, and does not look like a whole vault', async () => {
    await rewriteAll('BEFORE')
    const bundle = await stalledBundle()
    await pause(1500) // until every buffer on the way is full
    expect((await signOut()).status).toBe(200)
    await rewriteAll('AFTER')
    const { text, whole } = await bundle.read()
    expect(text).toContain('BEFORE')
    expect(text.includes('"text":"AFTER'), 'a note written after the sign-out was handed out').toBe(false)
    expect(text).not.toContain('{"type":"end"}')
    expect(whole, 'the bundle ended as if it were complete').toBe(false)
  })

  it('breaks the notes off as well when the account was pointed at another folder meanwhile', async () => {
    await rewriteAll('BEFORE')
    const bundle = await stalledBundle()
    await pause(1500) // until every buffer on the way is full
    const moved = await runCli(['--accounts', file, '--set-vault', 'you@example.com', '--vault', join(home, 'Primary')])
    expect(moved.code, moved.err).toBe(0)
    await rewriteAll('AFTER')
    const { text, whole } = await bundle.read()
    expect(text).toContain('BEFORE')
    expect(text.includes('"text":"AFTER'), 'a note of the old folder was handed out').toBe(false)
    expect(whole, 'the bundle ended as if it were complete').toBe(false)
  })

  it('goes on to the end when the sign-in holds, or cannot be looked at', async () => {
    await rewriteAll('BEFORE')
    const bundle = await stalledBundle()
    await pause(500)
    await writeFile(file, '{ "accounts": [')
    const { text, whole } = await bundle.read()
    expect(whole).toBe(true)
    expect(text.endsWith('{"type":"end"}\n')).toBe(true)
  })
})

describe.skipIf(process.platform === 'win32')('a server told to stop more than once', { timeout: 60_000 }, () => {
  /** @type {string} */ let home
  /** @type {import('node:child_process').ChildProcess} */ let child
  /** @type {number} */ let port

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-stops-'))
    child = spawnServer(['--vault', join(home, 'Notes'), '--port', '0', '--token', TOKEN, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    port = (await readReady(child)).ready.port
  })
  afterEach(async () => {
    child.kill('SIGKILL')
    await exitOf(child)
    await rm(home, { recursive: true, force: true })
  })

  it('still answers what is under way when a terminal closing says so twice', async () => {
    // The hang-up, and the end of stdin as the program that started it goes.
    const save = await halfSent(port, 'PUT /api/file?path=late.md HTTP/1.1', TOKEN, 'sent as it stopped\n')
    try {
      const exited = exitOf(child)
      child.kill('SIGHUP')
      await pause(50)
      child.stdin?.end()
      await pause(50)
      child.kill('SIGHUP')
      await pause(300)
      const answer = await save.finish()
      expect(answer.split('\r\n')[0], 'cut off without an answer').toBe('HTTP/1.1 503 Service Unavailable')
      expect(answer).toContain('The server is stopping.')
      expect(await exited).toBe(0)
      expect(existsSync(join(home, 'Notes', 'late.md'))).toBe(false)
    } finally {
      save.drop()
    }
  })

  it('goes once it has answered what was under way, though that connection could be asked more', async () => {
    // It was kept open for the next request: the server stopped only when its
    // two seconds were over, and answered meanwhile whatever still came on it.
    const save = await halfSent(port, 'PUT /api/file?path=late.md HTTP/1.1', TOKEN, 'sent as it stopped\n', 'keep-alive')
    try {
      const exited = exitOf(child)
      const asked = performance.now()
      child.kill('SIGTERM')
      await pause(300)
      const answer = await save.finish()
      expect(answer.split('\r\n')[0]).toBe('HTTP/1.1 503 Service Unavailable')
      expect(answer.toLowerCase()).toContain('\r\nconnection: close\r\n')
      expect(await exited).toBe(0)
      expect(performance.now() - asked).toBeLessThan(1500)
    } finally {
      save.drop()
    }
  })

  it('ends a change stream asked for as it stops, like the ones already open', async () => {
    const save = await halfSent(port, 'PUT /api/file?path=late.md HTTP/1.1', TOKEN, 'sent as it stopped\n')
    const socket = connect(port, '127.0.0.1')
    socket.on('error', () => {})
    let heard = ''
    socket.on('data', (chunk) => (heard += String(chunk)))
    const ended = new Promise((resolve) => socket.once('close', () => resolve('ended')))
    try {
      await new Promise((resolve) => socket.once('connect', resolve))
      socket.write(`GET /api/events?token=${TOKEN} HTTP/1.1\r\nHost: 127.0.0.1\r\n`)
      await pause(200)
      const exited = exitOf(child)
      child.kill('SIGTERM')
      await pause(200)
      socket.write('\r\n')
      expect(await within(ended, 1000)).toBe('ended')
      // A server may also close it unanswered, since the request was not whole yet.
      expect(heard).toMatch(/^(HTTP\/1\.1 200 OK\r\n|$)/)
      await save.finish()
      expect(await exited).toBe(0)
    } finally {
      socket.destroy()
      save.drop()
    }
  })

  it('does not wait for a connection that nothing was asked on', async () => {
    // A browser opens one ahead of time, for what it may want next.
    const socket = connect(port, '127.0.0.1')
    socket.on('error', () => {})
    try {
      await new Promise((resolve) => socket.once('connect', resolve))
      await pause(200)
      const exited = exitOf(child)
      const asked = performance.now()
      child.kill('SIGTERM')
      expect(await exited).toBe(0)
      expect(performance.now() - asked).toBeLessThan(1500)
    } finally {
      socket.destroy()
    }
  })

  it('goes at once on a second Ctrl-C, whatever is under way', async () => {
    const save = await halfSent(port, 'PUT /api/file?path=late.md HTTP/1.1', TOKEN, 'never sent whole\n')
    try {
      const exited = exitOf(child)
      child.kill('SIGINT')
      await pause(300)
      expect(child.exitCode, 'it did not wait for the save at all').toBe(null)
      const again = performance.now()
      child.kill('SIGINT')
      expect(await exited).toBe(0)
      expect(performance.now() - again).toBeLessThan(700)
    } finally {
      save.drop()
    }
  })
})

/**
 * Not for another build of the server: how long a look at a folder takes can
 * only be changed from inside Node here.
 */
describe.skipIf(EXTERNAL)('an account whose folder is on a drive that does not answer', { timeout: 60_000 }, () => {
  const PASSWORD = 'a long enough password'

  it('does not make the other accounts wait', async () => {
    const home = await mkdtemp(join(tmpdir(), 'spacelink-slow-'))
    const file = join(home, 'accounts.json')
    const away = join(home, 'Away')
    // Each look at that one path takes this long, as an unreachable share's does.
    const LOOK_MS = 1500
    const slowly = join(home, 'slowly.mjs')
    await writeFile(
      slowly,
      `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const slow = (path) => String(path).startsWith(${JSON.stringify(away)})
const { statSync, realpathSync } = fs
const { stat, realpath } = fs.promises
const block = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${LOOK_MS})
const wait = () => new Promise((done) => setTimeout(done, ${LOOK_MS}))
fs.statSync = (path, ...rest) => (slow(path) && block(), statSync(path, ...rest))
fs.promises.stat = async (path, ...rest) => (slow(path) && (await wait()), stat(path, ...rest))
fs.promises.realpath = async (path, ...rest) => (slow(path) && (await wait()), realpath(path, ...rest))
syncBuiltinESMExports()
`,
    )
    await mkdir(join(home, 'Here'))
    await addAccount({ file, email: 'away@example.com', password: PASSWORD, vault: away })
    await addAccount({ file, email: 'here@example.com', password: PASSWORD, vault: join(home, 'Here') })
    await addAccount({ file, email: 'late@example.com', password: PASSWORD, vault: join(home, 'Late') })
    await mkdir(join(home, 'Late'))
    const child = spawnServer(['--vault', join(home, 'Notes'), '--accounts', file, '--port', '0', '--print-ready', '--token', TOKEN], {
      command: [process.execPath, '--import', pathToFileURL(slowly).href, NODE_ENTRY],
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    try {
      const at = (await readReady(child)).ready.url.replace(/\/$/, '')
      const files = async (token) => {
        const response = await fetch(`${at}/api/files`, { headers: { authorization: `Bearer ${token}` } })
        await response.text()
        return response.status
      }
      const [slow, here, late] = [
        (await signInTo(at, 'away@example.com', PASSWORD)).token,
        (await signInTo(at, 'here@example.com', PASSWORD)).token,
        (await signInTo(at, 'late@example.com', PASSWORD)).token,
      ]
      expect(await files(here)).toBe(200)
      /** @type {number[]} */
      const waited = []
      for (let round = 0; round < 3; round += 1) {
        const others = [files(slow), files(slow)]
        // Over all of the time the looks at the other folder take.
        for (let step = 0; step < 20; step += 1) {
          await pause(100)
          const asked = performance.now()
          // The last account is opened while the other's folder is looked at.
          expect(await files(round === 1 ? late : here)).toBe(200)
          waited.push(Math.round(performance.now() - asked))
        }
        expect(await Promise.all(others)).toEqual([503, 503])
      }
      expect(Math.max(...waited), `waited ${waited.join(', ')} ms`).toBeLessThan(700)
    } finally {
      child.stdin?.end()
      await exitOf(child)
      await rm(home, { recursive: true, force: true })
    }
  })
})

/**
 * Put before the system's own `statx`, with which both servers look at a
 * folder: a look at anything in a folder named `Away` takes as many
 * milliseconds as the file `$SLOW_LOOKS` says, or until that file is gone. It
 * keeps the thread that asked, as a drive that does not answer does. While the
 * file says "lost", a look never comes back, whatever becomes of the file. Closing a
 * file there takes as long as `$SLOW_CLOSES` says, in the same way.
 */
const SLOW_LOOKS = `#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

static void hold(const char *path, const char *how) {
  const char *file = getenv(how);
  if (!file || !path || !strstr(path, "/Away")) return;
  struct timespec step = {0, 20000000};
  for (long waited = 0;; waited += 20) {
    char text[16] = {0};
    int fd = open(file, O_RDONLY);
    if (fd < 0) return;
    ssize_t got = read(fd, text, 15);
    close(fd);
    if (!strcmp(text, "lost")) for (;;) pause();
    if (got <= 0 || waited >= atol(text)) return;
    nanosleep(&step, 0);
  }
}

static void hold_close(int fd) {
  char link[32], path[4096] = {0};
  if (!getenv("SLOW_CLOSES")) return;
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
  if (readlink(link, path, sizeof path - 1) > 0) hold(path, "SLOW_CLOSES");
}

int close(int fd) {
  static int (*real)(int);
  if (!real) real = dlsym(RTLD_NEXT, "close");
  hold_close(fd);
  return real(fd);
}

int statx(int dir, const char *path, int flags, unsigned mask, struct statx *out) {
  static int (*real)(int, const char *, int, unsigned, struct statx *);
  if (!real) real = dlsym(RTLD_NEXT, "statx");
  hold(path, "SLOW_LOOKS");
  return real(dir, path, flags, mask, out);
}

/* Node does not call statx, or close, by its name. */
long syscall(long number, ...) {
  static long (*real)(long, ...);
  if (!real) real = dlsym(RTLD_NEXT, "syscall");
  va_list rest;
  long args[6];
  va_start(rest, number);
  for (int i = 0; i < 6; i++) args[i] = va_arg(rest, long);
  va_end(rest);
  if (number == SYS_statx) hold((const char *)args[1], "SLOW_LOOKS");
  if (number == SYS_close) hold_close((int)args[0]);
  return real(number, args[0], args[1], args[2], args[3], args[4], args[5]);
}
`

const compiler = process.platform === 'linux' && spawnSync('cc', ['--version']).status === 0

describe.skipIf(!compiler)('a drive that stops answering (needs Linux and a C compiler)', { timeout: 60_000 }, () => {
  /** @type {string} */ let tools
  /** @type {string} */ let home
  /** @type {string} */ let away
  /** @type {{ child: import('node:child_process').ChildProcess, base: string, port: number }} */ let server
  /** @type {{ close: () => Promise<void> }[]} */ let streams

  beforeAll(async () => {
    tools = await mkdtemp(join(tmpdir(), 'spacelink-statx-'))
    await writeFile(join(tools, 'slow.c'), SLOW_LOOKS)
    const built = spawnSync('cc', ['-shared', '-fPIC', '-o', join(tools, 'slow.so'), join(tools, 'slow.c'), '-ldl'], { encoding: 'utf8' })
    expect(built.status, built.stderr).toBe(0)
  })
  afterAll(() => rm(tools, { recursive: true, force: true }))

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-dead-'))
    away = join(home, 'Away')
    streams = []
    await mkdir(away)
  })
  afterEach(async () => {
    for (const stream of streams) await stream.close()
    await answer()
    server.child.kill('SIGKILL')
    await exitOf(server.child)
    await rm(home, { recursive: true, force: true })
  })

  /** From now on a look at that drive takes this long. @param {number} ms */
  const slowDown = (ms) => writeFile(join(home, 'slow'), String(ms))
  /**
   * It dies once the history has had its first look at it (`known`).
   * @param {{ opened?: boolean }} [drive] whether anybody has opened a vault on it
   */
  const stopAnswering = async ({ opened = true } = {}) => {
    if (opened) await known(away)
    await slowDown(3_600_000)
  }
  const stopClosing = () => writeFile(join(home, 'slow-closes'), '3600000')
  const answer = () => Promise.all(['slow', 'slow-closes'].map((name) => rm(join(home, name), { force: true })))

  /**
   * A server with an account for each folder, all signed in: `name` holds the
   * token "a token for name".
   * @param {Record<string, string>} vaults
   * @param {string} [primary] what the access token is given
   * @param {Record<string, string>} [env]
   */
  async function serve(vaults, primary = join(home, 'Notes'), env = {}) {
    const file = join(home, 'accounts.json')
    const { salt, hash, kdf } = await hashPassword('a long enough password')
    const now = Date.now()
    const names = Object.keys(vaults)
    await saveAccounts(file, {
      ...(await loadAccounts(file)),
      accounts: names.map((id) => ({ id, email: `${id}@example.com`, vault: vaults[id], salt, hash, kdf, createdAt: now })),
      sessions: names.map((id) => ({ id: sessionId(`a token for ${id}`), accountId: id, device: 'a device', createdAt: now, expiresAt: now + 3_600_000 })),
    })
    const child = spawnServer(['--vault', primary, '--accounts', file, '--port', '0', '--token', TOKEN, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        LD_PRELOAD: join(tools, 'slow.so'),
        SLOW_LOOKS: join(home, 'slow'),
        SLOW_CLOSES: join(home, 'slow-closes'),
        // Two file threads instead of four, so that Node runs out of them sooner.
        UV_THREADPOOL_SIZE: '2',
        ...env,
      },
    })
    const { ready } = await readReady(child)
    server = { child, base: ready.url.replace(/\/$/, ''), port: ready.port }
  }

  /** @param {string} name @param {string} path @param {RequestInit} [init] */
  const ask = (name, path, init = {}) =>
    fetch(`${server.base}${path}`, { ...init, headers: { authorization: `Bearer a token for ${name}`, ...(init.headers ?? {}) } })
  /** How long a listing takes; -1 when it is not answered in time. @param {string} name @param {number} [ms] */
  async function listed(name, ms = 5_000) {
    const asked = performance.now()
    const status = await within(ask(name, '/api/files').then(async (response) => (await response.text(), response.status)), ms)
    return status === 200 ? Math.round(performance.now() - asked) : -1
  }
  /**
   * The history has had its first look at a folder. Until then it is reading
   * there, on one of the two threads: these are about a drive that dies later.
   * @param {string} folder
   */
  async function known(folder) {
    const kept = join(folder, '.spacelink', 'history')
    const looked = await until(async () => (await readdir(kept).catch(() => [])).some((name) => name.startsWith('known.')), 10_000)
    expect(looked, `the history never had a look at ${folder}`).toBe(true)
  }
  /** @param {string} name */
  async function stream(name) {
    const opened = await openStream(server.base, `a token for ${name}`)
    streams.push(opened)
    return opened
  }
  /** All hear of a save by the first as that device's: the folder is open once. @param {string} writer @param {string[]} others */
  async function hearOneAnother(writer, ...others) {
    const heard = await Promise.all([writer, ...others].map(stream))
    await ask(writer, '/api/file?path=said.md', { method: 'PUT', body: 'x', headers: { 'x-spacelink-client': 'the-writer' } })
    await pause(1500)
    for (const { events } of heard) {
      expect(events.map(({ path, origin }) => ({ path, origin }))).toEqual([{ path: 'said.md', origin: 'the-writer' }])
    }
  }

  it('costs the accounts on other folders nothing, however long it goes on', async () => {
    await mkdir(join(home, 'Here'))
    await serve({ away, here: join(home, 'Here') })
    expect(await listed('away')).toBeGreaterThanOrEqual(0)
    expect(await listed('here')).toBeGreaterThanOrEqual(0)
    await stopAnswering()
    // Nobody asks for that folder. Its watch looks at it every five seconds.
    /** @type {number[]} */
    const waited = []
    for (let step = 0; step < 26 && !waited.includes(-1); step += 1) {
      await pause(500)
      waited.push(await listed('here', 2_000))
    }
    expect(waited, `waited ${waited.join(', ')} ms`).not.toContain(-1)
    expect(Math.max(...waited), `waited ${waited.join(', ')} ms`).toBeLessThan(700)
  })

  it('costs whoever asks a model two seconds in all, and nobody else anything, however many folders are on it', async () => {
    const notes = join(home, 'Notes')
    const text = 'We chose Rust for the server.\n'
    const folders = [...Array.from({ length: 5 }, (_, at) => join(away, `p${at}`)), join(home, 'Other')]
    for (const folder of [notes, ...folders]) await mkdir(folder)
    await writeFile(join(notes, 'Plan.md'), text)
    const model = await startModel()
    try {
      Object.assign(model.keys, MODEL_KEYS)
      await writeFile(join(home, 'models.json'), JSON.stringify(settingsFor(model, 'claude')))
      const vault = /** @type {any} */ ({ root: notes })
      const keys = folders.map((folder, at) => keyFor(vault, 'ai', `helper${at}`, { '': 'none' }, { vault: folder }).entry)
      await writeFile(join(home, 'keys.json'), JSON.stringify({ version: 1, keys }))
      await serve({}, notes, { SPACELINK_MODELS_AT: model.url })
      const me = as(/** @type {any} */ (server), TOKEN, PERSON)
      /** @template T @param {() => Promise<T>} work @returns {Promise<[T, number]>} */
      const timed = async (work) => {
        const began = performance.now()
        const got = await work()
        return [got, performance.now() - began]
      }
      const place = { path: 'Plan.md', hash: hashOf(Buffer.from(text)), from: 1, to: 1 }
      const question = () => within(asked(me, { question: 'why Rust?', passages: [place] }), 20_000)
      const list = () => within(me.call('/api/files').then((/** @type {Response} */ { status }) => status), 20_000)
      expect((await question())?.start.closed).toEqual([])
      await stopAnswering({ opened: false })
      for (let time = 0; time < 3; time += 1) {
        const [got, took] = await timed(question)
        // Nobody can tell whose folder it is, so it may be this one.
        expect(got?.start.closed).toEqual([1])
        expect(took).toBeLessThan(3_500)
        const [status, listed] = await timed(list)
        expect([status, listed < 700], `${listed} ms`).toEqual([200, true])
      }
      await answer()
      expect(await until(async () => (await question())?.start.closed.length === 0, 10_000)).toBe(true)
    } finally {
      await model.close()
    }
  })

  const FOLDER_GONE = {
    error: 'The folder this vault lives in is not there. It may have been moved or renamed, or its drive may not be mounted.',
  }

  it.each([
    { who: 'an account', asker: 'away' },
    { who: 'a new account', asker: 'new' },
    { who: 'the access token', asker: null },
  ])('costs the others nothing however many requests $who has there, which are told in the end', async ({ asker }) => {
    await mkdir(join(home, 'Here'))
    await writeFile(join(away, 'n.md'), 'before\n')
    // The drive is behind one open path only: each has a look of its own, and
    // there are two threads.
    await serve({ away, here: join(home, 'Here'), new: away }, asker ? undefined : away)
    const there = (path, init = {}) =>
      asker
        ? ask(asker, path, init)
        : fetch(`${server.base}${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}` } })
    if (asker !== 'new') expect((await there('/api/files')).status).toBe(200)
    expect(await listed('here')).toBeGreaterThanOrEqual(0)
    await known(join(home, 'Here'))
    await stopAnswering({ opened: asker !== 'new' })
    const asked = performance.now()
    const requests = Array.from({ length: 4 }, (_, index) => [
      there('/api/files'),
      there(`/api/file?path=late${index}.md`, { method: 'PUT', body: 'x' }),
    ]).flat()
    const answers = Promise.all(requests.map(async (request) => [(await request).status, await (await request).json()]))
    /** @type {number[]} */
    const waited = []
    for (let step = 0; step < 6 && !waited.includes(-1); step += 1) {
      await pause(300)
      waited.push(await listed('here', 2_000))
    }
    expect(waited, `waited ${waited.join(', ')} ms`).not.toContain(-1)
    expect(Math.max(...waited), `waited ${waited.join(', ')} ms`).toBeLessThan(700)
    expect(await within(answers, 20_000)).toEqual(requests.map(() => [503, FOLDER_GONE]))
    // A disk may take ten seconds to spin up.
    expect(performance.now() - asked).toBeGreaterThan(12_000)
    await answer()
    await pause(500)
    expect(await notesIn(away)).toEqual(['n.md'])
    expect((await there('/api/file?path=late0.md', { method: 'PUT', body: 'x' })).status).toBe(200)
  })

  it('is waited for while a disk spins up', async () => {
    await writeFile(join(away, 'n.md'), 'before\n')
    await serve({ away })
    expect(await listed('away')).toBeGreaterThanOrEqual(0)
    await stopAnswering()
    const listing = ask('away', '/api/files')
    const save = ask('away', '/api/file?path=late.md', { method: 'PUT', body: 'x' })
    await pause(8_000)
    await answer()
    expect((await listing).status).toBe(200)
    expect((await save).status).toBe(200)
    expect(await notesIn(away)).toEqual(['late.md', 'n.md'])
  })

  it('is found again when it was mounted anew and the old look never comes back', { timeout: 90_000 }, async () => {
    await serve({ away })
    expect(await listed('away')).toBeGreaterThanOrEqual(0)
    await known(away)
    await writeFile(join(home, 'slow'), 'lost')
    const first = ask('away', '/api/files')
    await pause(1_000)
    await answer()
    expect((await first).status).toBe(503)
    expect((await ask('away', '/api/files')).status, 'the look was not lost').toBe(503)
    let status = 503
    for (let tries = 0; tries < 60 && status !== 200; tries += 1) {
      await pause(500)
      status = (await ask('away', '/api/files')).status
    }
    expect(status, 'not there until the server is started again').toBe(200)
    expect((await ask('away', '/api/file?path=n.md', { method: 'PUT', body: 'x' })).status).toBe(200)
  })

  it('is not written to by an account that memory alone still leads there', async () => {
    // The folder `own` has is known by the link of the other account, which is
    // pointed at a folder on a slow drive. Until that one has answered, a
    // change must not follow it.
    const [own, elsewhere, link] = [join(home, 'Own'), join(home, 'Elsewhere'), join(home, 'Away-link')]
    for (const folder of [own, elsewhere]) {
      await mkdir(folder)
      await writeFile(join(folder, 'n.md'), `in ${folder}\n`)
    }
    await symlink(own, link)
    await serve({ link, own })
    expect(await listed('link')).toBeGreaterThanOrEqual(0)
    expect(await listed('own')).toBeGreaterThanOrEqual(0)
    // Or the first look of the history is slowed down as well, and holds the disk for several times that long.
    await known(own)
    await slowDown(6_000)
    await symlink(elsewhere, join(home, 'pointed'))
    await rename(join(home, 'pointed'), link)
    const changes = [
      ask('own', '/api/file?path=new.md', { method: 'PUT', body: 'mine' }),
      ask('own', '/api/file?path=n.md', { method: 'PUT', body: 'mine' }),
      ask('own', '/api/file?path=n.md', { method: 'DELETE' }),
      ask('own', '/api/rename', { method: 'POST', body: '{"from":"n.md","to":"moved.md"}' }),
    ]
    const answers = await within(Promise.all(changes.map(async (change) => [(await change).status, await (await change).json()])), 25_000)
    for (const folder of [elsewhere, own]) {
      expect(await notesIn(folder)).toEqual(['n.md'])
      expect(await readFile(join(folder, 'n.md'), 'utf8')).toBe(`in ${folder}\n`)
    }
    const changed = { error: "This account's folder has just changed. Try again in a moment." }
    expect(answers).toEqual(changes.map(() => [503, changed]))
    // Once it has, the change sent again lands where it belongs.
    await answer()
    await pause(500)
    expect((await ask('own', '/api/file?path=n.md', { method: 'PUT', body: 'mine' })).status).toBe(200)
    expect(await readFile(join(own, 'n.md'), 'utf8')).toBe('mine')
    expect(await readFile(join(elsewhere, 'n.md'), 'utf8')).toBe(`in ${elsewhere}\n`)
  })

  it('has no save make the folder of a vault anew that was moved away meanwhile', async () => {
    const [folder, moved] = [join(home, 'Vault'), join(home, 'Moved')]
    await mkdir(folder)
    await serve({ mine: folder })
    expect(await listed('mine')).toBeGreaterThanOrEqual(0)
    // The look at where the note goes, after the one at the vault itself.
    await slowDown(1_500)
    const save = ask('mine', '/api/file?path=Away/Sub/n.md', { method: 'PUT', body: 'x' })
    await pause(700)
    await rename(folder, moved)
    const answered = await save
    expect([answered.status, await answered.json()]).toEqual([503, FOLDER_GONE])
    expect(existsSync(folder), 'an empty vault took its place').toBe(false)
    expect(await notesIn(moved)).toEqual([])
  })

  it('does not hold up accounts that come for the first time', async () => {
    const others = ['one', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    for (const name of others) await mkdir(join(home, name))
    await serve({ away, ...Object.fromEntries(others.map((name) => [name, join(home, name)])) })
    expect(await listed('away')).toBeGreaterThanOrEqual(0)
    await stopAnswering()
    const waited = [await listed(others[0]), ...(await Promise.all(others.slice(1).map((name) => listed(name))))]
    expect(waited, `waited ${waited.join(', ')} ms`).not.toContain(-1)
    expect(Math.max(...waited), `waited ${waited.join(', ')} ms`).toBeLessThan(700)
  })

  it.each([
    { how: 'with nothing else under way', signals: ['SIGTERM'], busy: false, ms: 3_000 },
    { how: 'with a save under way', signals: ['SIGTERM'], busy: true, ms: 3_300 },
    { how: 'at once when asked twice', signals: ['SIGINT', 'SIGINT'], busy: true, ms: 1_000 },
    { how: 'stuck in a close', signals: ['SIGTERM'], busy: false, closing: true, ms: 3_300 },
    { how: 'stuck in a close and asked twice', signals: ['SIGINT', 'SIGINT'], busy: false, closing: true, ms: 1_000 },
  ])('does not keep the server from being stopped, $how', async ({ signals, busy, closing, ms }) => {
    await serve({ away })
    expect(await listed('away')).toBeGreaterThanOrEqual(0)
    const runtime = join(home, '.spacelink', 'runtime.json')
    expect(await until(() => existsSync(runtime), 5_000)).toBe(true)
    if (closing) {
      // Looks at the drive are still answered, so nothing else hangs there.
      await stopClosing()
      void ask('away', '/api/file?path=stuck.md', { method: 'PUT', body: 'x' }).catch(() => null)
      await pause(500)
    } else {
      await stopAnswering()
      await pause(5_500) // the watch has looked at it meanwhile
    }
    const save = busy ? await halfSent(server.port, 'PUT /api/file?path=late.md HTTP/1.1', TOKEN, 'never sent whole\n') : null
    try {
      const exited = exitOf(server.child, 8_000)
      let asked = 0
      for (const [index, signal] of signals.entries()) {
        if (index > 0) await pause(300)
        asked = performance.now()
        server.child.kill(/** @type {NodeJS.Signals} */ (signal))
      }
      await exited
      const took = Math.round(performance.now() - asked)
      expect(took, 'it went on running').toBeLessThan(ms)
      expect(existsSync(runtime), 'a tool is still told to find it there').toBe(false)
    } finally {
      save?.drop()
    }
  })

  it('does not split a folder two accounts share', async () => {
    const link = join(home, 'Link')
    await symlink(away, link)
    await serve({ first: away, second: link })
    expect(await listed('first')).toBeGreaterThanOrEqual(0)
    expect(await listed('second')).toBeGreaterThanOrEqual(0)
    await stopAnswering()
    // Whether the link still leads there cannot be told now. The listing
    // itself may have to wait for the drive.
    const during = ask('second', '/api/vault').catch(() => null)
    await pause(5_000)
    await answer()
    await during
    expect(await listed('second')).toBeGreaterThanOrEqual(0)
    await hearOneAnother('first', 'second')
  })

  it('does not keep an account on it whose link leads to a folder of its own by now', async () => {
    const link = join(home, 'Link')
    await symlink(away, link)
    await serve({ first: away, second: link })
    expect(await listed('first')).toBeGreaterThanOrEqual(0)
    expect(await listed('second')).toBeGreaterThanOrEqual(0)
    await stopAnswering()
    await unlink(link)
    await mkdir(link)
    const saved = await within(ask('second', '/api/file?path=own.md', { method: 'PUT', body: 'x' }), 8_000)
    expect(saved === 'no answer' ? saved : saved.status).toBe(200)
    expect(existsSync(join(link, 'own.md'))).toBe(true)
    expect(existsSync(join(away, 'own.md')), 'the note landed in the other account').toBe(false)
  })

  it('has an account that comes meanwhile share the folder once it answers again', async () => {
    const link = join(home, 'Link')
    await symlink(away, link)
    await serve({ first: away, second: link })
    expect(await listed('first')).toBeGreaterThanOrEqual(0)
    await known(away)
    await slowDown(2_500) // each look comes back, too late to wait for
    expect(await listed('second')).toBeGreaterThanOrEqual(0)
    const waited = []
    for (let step = 0; step < 8; step += 1) waited.push(await listed('second'))
    expect(waited, `waited ${waited.join(', ')} ms`).not.toContain(-1)
    expect(Math.max(...waited), `waited ${waited.join(', ')} ms`).toBeLessThan(700)
    await answer()
    await pause(500)
    expect(await listed('second')).toBeGreaterThanOrEqual(0)
    await pause(500)
    await hearOneAnother('first', 'second')
  })

  it('is no reason to give an account a folder that was given up for another one just then', async () => {
    // Four paths to one folder that is missing at first. Two of them are
    // compared in the same moment, as the look at the slow one comes back.
    const folder = join(home, 'Shared')
    const links = ['one', 'two', 'three'].map((name) => join(home, name))
    for (const link of links) await symlink(folder, link)
    await rm(away, { recursive: true })
    await symlink(folder, away)
    await serve({ one: links[0], two: links[1], three: links[2], slow: away })
    for (const name of ['one', 'two', 'three', 'slow']) expect((await ask(name, '/api/files')).status).toBe(503)
    await pause(3_500) // between two tries of the watches on their missing folder
    await mkdir(folder)
    await slowDown(300)
    expect((await ask('slow', '/api/vault')).status).toBe(200)
    const first = ask('three', '/api/vault')
    await pause(50)
    for (const { status } of await Promise.all([first, ask('one', '/api/vault'), ask('two', '/api/vault')])) expect(status).toBe(200)
    await answer()
    await pause(6_500) // the watches are back, which ends the streams once
    await hearOneAnother('slow', 'one', 'two', 'three')
  })
})

describe('the file a local tool finds the server by', { timeout: 60_000 }, () => {
  /** @type {string} */ let home
  /** @type {import('node:child_process').ChildProcess[]} */ let children
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'spacelink-runtime-'))
    children = []
  })
  afterEach(async () => {
    for (const child of children) {
      child.kill('SIGKILL')
      await exitOf(child)
    }
    await rm(home, { recursive: true, force: true })
  })

  const runtime = () => join(home, '.spacelink', 'runtime.json')
  const pidInFile = async () => JSON.parse(await readFile(runtime(), 'utf8').catch(() => 'null'))?.pid ?? null
  async function launch() {
    const child = spawnServer(['--vault', join(home, 'Notes'), '--port', '0', '--token', TOKEN, '--print-ready'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, HOME: home, USERPROFILE: home },
    })
    children.push(child)
    await readReady(child)
    expect(await until(async () => (await pidInFile()) === child.pid, 5000), 'the file never named this server').toBe(true)
    return child
  }

  it('stays when an older server stops, and goes with the one it names', async () => {
    const first = await launch()
    const second = await launch()
    if (process.platform !== 'win32') expect((await stat(runtime())).mode & 0o777).toBe(0o600)
    first.stdin?.end()
    expect(await exitOf(first)).toBe(0)
    expect(await pidInFile(), 'the server still running cannot be found any more').toBe(second.pid)
    second.stdin?.end()
    expect(await exitOf(second)).toBe(0)
    expect((await readdir(join(home, '.spacelink'))).filter((name) => name.startsWith('runtime')), 'a file was left behind').toEqual([])
  })

  it.skipIf(process.platform === 'win32')('goes on SIGHUP, which stops a launched server like SIGTERM does', async () => {
    const child = await launch()
    const exited = exitOf(child)
    child.kill('SIGHUP')
    expect(await exited).toBe(0)
    expect(existsSync(runtime())).toBe(false)
  })
})

/**
 * Last in the file on purpose: twenty thousand files written and removed leave
 * the disk busy for a while, and a test after it that leans on timing (the
 * watch re-armed within a second of its folder being replaced) can miss.
 */
describe('a flood of changes on the sharing PC', () => {
  it('makes the devices catch up when the system drops some of its change reports', async () => {
    // A git checkout, a backup unzipped into the vault, a sync tool's first
    // run: more changes at once than the system keeps reports of. The server
    // is paused meanwhile so the reports surely pile up, as they do on a busy
    // machine. Every change must still reach the devices — announced, or the
    // stream ended so the device reconnects and catches up from a listing.
    const folder = await mkdtemp(join(tmpdir(), 'spacelink-flood-'))
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let child
    /** @type {Awaited<ReturnType<typeof openStream>> | undefined} */
    let stream
    try {
      await mkdir(join(folder, 'inbox'))
      await writeFile(join(folder, 'important.md'), 'before\n')
      child = spawnServer(['--vault', folder, '--port', '0', '--print-ready', '--token', TOKEN], { stdio: ['pipe', 'pipe', 'pipe'] })
      const launched = await readReady(child)
      stream = await openStream(`http://127.0.0.1:${launched.ready.port}`, TOKEN)
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 500))

      child.kill('SIGSTOP')
      try {
        for (let index = 0; index < 20_000; index += 1) writeFileSync(join(folder, 'inbox', `n${index}.md`), 'x')
        writeFileSync(join(folder, 'important.md'), 'after\n')
      } finally {
        child.kill('SIGCONT')
      }

      const caughtUp = () => stream?.state.closed || stream?.events.some((event) => event.type === 'upsert' && event.path === 'important.md')
      const started = Date.now()
      while (!caughtUp() && Date.now() - started < 30_000) await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
      expect(caughtUp(), `the stream is open and heard ${stream.events.length} events, none for important.md`).toBe(true)
    } finally {
      child?.kill('SIGCONT')
      await stream?.close()
      child?.kill('SIGTERM')
      if (child) await exitOf(child)
      await rm(folder, { recursive: true, force: true })
    }
  }, 60_000)
})
