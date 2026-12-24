/// <reference types="node" />
/** Search by meaning over the wire: a real server with the tiny model of the fixture, and one that says what it should not. */
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { createSyncServer } from '../../../server/index.mjs'
import { remoteMeaning } from './remoteMeaning'
import { createRemoteVault } from './remoteVault'

const TOKEN = 'm'.repeat(43)
const FIXTURE = resolve('server/testing/fixtures/meaning')
const NOTES: Record<string, string> = {
  'Car/Garage.md': '# Bengkel\n\n- Servis mobil 2026\n- Ban motor rusak\n\n## Oli\nGanti oli mobil',
  'Car/Tax.md': 'Pajak mobil, one two three.',
  'Rumah/Kunci.md': 'Kunci rumah.\n\nKunci mobil.\n\nKunci rumah.',
}

const undo: (() => unknown)[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  for (const step of undo.splice(0).reverse()) await step()
})

/** A server for `NOTES`, with the model in its place or not. */
async function serve(withModel: boolean): Promise<{ origin: string; model: string }> {
  vi.stubEnv('SPACELINK_MEANING_MANIFEST', join(FIXTURE, 'manifest.json'))
  const root = await mkdtemp(join(tmpdir(), 'spacelink-app-meaning-'))
  const vault = join(root, 'vault')
  for (const [path, text] of Object.entries(NOTES)) {
    await mkdir(dirname(join(vault, path)), { recursive: true })
    await writeFile(join(vault, path), text)
  }
  const meaningDir = join(root, 'meaning')
  const model = join(meaningDir, 'tiny-8')
  if (withModel) for (const name of ['model.safetensors', 'tokenizer.json']) await cp(join(FIXTURE, name), join(model, name), { recursive: true })
  const sync = createSyncServer({ vault, token: TOKEN, distDir: join(root, 'none'), meaningDir })
  const listener: Server = createServer((request, response) => void sync.handle(request, response))
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done))
  undo.push(async () => {
    listener.closeAllConnections()
    await new Promise((done) => listener.close(done))
    await sync.beginStopping?.()
    await sync.closeHistory()
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return { origin: `http://127.0.0.1:${(listener.address() as AddressInfo).port}`, model }
}

describe('a server that knows search by meaning', () => {
  it('finds notes, says where, and which version it read', async () => {
    const { origin } = await serve(true)
    const vault = await createRemoteVault({ url: origin, token: TOKEN })
    const meaning = vault.meaning!
    await vi.waitFor(async () => expect(await meaning.state()).toMatchObject({ state: 'ready', indexed: 3, total: 3, mayChange: true, licence: 'MIT' }))

    const { hits, complete } = await meaning.search('mobil', 2)
    expect(complete).toBe(true)
    expect(hits).toHaveLength(2)
    expect(hits[0]).toMatchObject({ path: 'Car/Garage.md', line: 3 })
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score)

    // Not known before it is read; then by its text alone, and not for another text.
    const { hash } = hits[0]!
    expect(meaning.holds!(NOTES['Car/Garage.md']!, hash!)).toBe(false)
    await vault.read('Car/Garage.md')
    expect(meaning.holds!(NOTES['Car/Garage.md']!, hash!)).toBe(true)
    expect(meaning.holds!(`${NOTES['Car/Garage.md']}!`, hash!)).toBe(false)

    const related = await meaning.related('Car/Garage.md', 20)
    expect(related.hits.map((hit) => hit.path).sort()).toEqual(['Car/Tax.md', 'Rumah/Kunci.md'])
    await expect(meaning.related('No/such.md', 20)).rejects.toThrow('"No/such.md" is not in the vault.')
  })

  it('takes any text for a question', async () => {
    const { origin } = await serve(true)
    const meaning = (await createRemoteVault({ url: origin, token: TOKEN })).meaning!
    await vi.waitFor(async () => expect((await meaning.state())!.state).toBe('ready'))
    for (const query of ['mobil & rusak? #1 100%', 'mobil \ud800', '😀'.repeat(5000), `${'mobil '.repeat(100_000)}`]) {
      expect((await meaning.search(query, 5)).complete).toBe(true)
    }
  })

  it('is turned off, with the words of the server for a question after that', async () => {
    const { origin } = await serve(true)
    const meaning = (await createRemoteVault({ url: origin, token: TOKEN })).meaning!
    expect(await meaning.turn(false)).toMatchObject({ state: 'off', mayChange: true, bytes: 3070 })
    expect(await meaning.state()).toMatchObject({ state: 'off' })
    await expect(meaning.search('mobil', 5)).rejects.toThrow('Search by meaning is off on this server.')
  })
})

/** A server that answers with what the test says. */
type Answer = Response | Error | Promise<Response>
const asked: { url: string; init: RequestInit }[] = []
function answers(answer: (url: string, init: RequestInit) => Answer) {
  asked.length = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    asked.push({ url, init })
    const given = await answer(url, init)
    if (given instanceof Error) throw given
    return given
  })
  return remoteMeaning({
    origin: 'http://notes.test',
    headers: { authorization: 'Bearer x' },
    saidNo: (body, otherwise) => new Error(/^\{"error":"(.*)"\}$/.exec(body)?.[1] ?? otherwise),
    answerMs: 60,
  })
}
const never = (_: string, { signal }: RequestInit): Promise<Response> =>
  new Promise((_done, fail) => {
    const gone = (): void => fail(new DOMException('gone', 'AbortError'))
    if (signal!.aborted) gone()
    signal!.addEventListener('abort', gone, { once: true })
  })

describe('what comes back', () => {
  beforeEach(() => void (asked.length = 0))

  it('is null from a server that does not know it, which is not asked again', async () => {
    const meaning = answers(() => Response.json({ error: 'No such endpoint: GET /api/meaning' }, { status: 404 }))
    expect(await meaning.state()).toBeNull()
    expect(await meaning.state()).toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('is an error when it makes no sense, and never a state or a hit made up', async () => {
    for (const body of ['<html>', 'null', '[]', '7', '{"state":"asleep"}', '{"hits":7}', '{"hits":null}']) {
      const meaning = answers(() => new Response(body))
      await expect(meaning.state(), body).rejects.toThrow('Search by meaning did not answer (200).')
      await expect(meaning.search('car', 5), body).rejects.toThrow()
    }
  })

  it('leaves out hits that name no file, and lines that are none', async () => {
    const hits = [null, 3, { score: 1 }, { path: '../x.md', score: 1 }, { path: 'a.md', score: 'high' }, { path: './Café.md', score: 0.5, line: 0, hash: 4 }]
    const meaning = answers(() => Response.json({ hits, complete: 'yes' }))
    expect(await meaning.search('car', 5)).toEqual({ hits: [{ path: 'Café.md', score: 0.5 }], complete: false })
  })

  it('is what the server says of a refusal', async () => {
    const meaning = answers(() => Response.json({ error: 'Only the owner of this server can turn search by meaning on or off.' }, { status: 403 }))
    await expect(meaning.turn(true)).rejects.toThrow('Only the owner of this server can turn search by meaning on or off.')
    expect(asked[0]!.init).toMatchObject({ method: 'POST', body: '{"on":true}' })
  })

  it('is given up on when it takes too long, and at once when nobody waits for it', async () => {
    const meaning = answers(never)
    await expect(meaning.state()).rejects.toThrow('Could not reach http://notes.test.')
    const stop = new AbortController()
    const search = meaning.search('car', 5, stop.signal)
    stop.abort()
    await expect(search).rejects.toThrow()
    expect(asked.at(-1)!.init.signal!.aborted).toBe(true)
    await expect(meaning.search('car', 5, stop.signal)).rejects.toThrow()
  })
})

describe('the vault around it', () => {
  it('has no search by meaning on a server that does not name it', async () => {
    const { origin } = await serve(true)
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const response = await real(url, init)
      if (!url.endsWith('/api/vault')) return response
      return Response.json({ ...((await response.json()) as object), features: ['history', 'proposals', 'access'] })
    })
    expect((await createRemoteVault({ url: origin, token: TOKEN })).meaning).toBeUndefined()
  })

  it('does not look through the whole vault again for a search that was cut off or did not work, and asks anew once the stream is back', async () => {
    const { origin } = await serve(true)
    const streams: { onopen: (() => void) | null }[] = []
    class Stream extends EventTarget {
      onopen: (() => void) | null = null
      constructor() {
        super()
        streams.push(this)
      }
      close(): void {}
    }
    vi.stubGlobal('EventSource', Stream)
    const real = globalThis.fetch
    const seen: string[] = []
    let known = false
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const path = url.slice(origin.length)
      seen.push(path)
      if (path.startsWith('/api/meaning/search')) return Response.json({ error: 'Search by meaning is not working: x' }, { status: 503 })
      if (path === '/api/meaning' && !known) return Response.json({ error: 'No such endpoint' }, { status: 404 })
      return real(url, init)
    })
    const vault = await createRemoteVault({ url: origin, token: TOKEN })
    await vault.list()
    undo.push(vault.watch!(() => {}))
    streams[0]!.onopen!()
    await vi.waitFor(() => expect(seen.filter((path) => path === '/api/files').length).toBeGreaterThan(1))
    await new Promise((done) => setTimeout(done, 50))
    seen.length = 0

    const stop = new AbortController()
    stop.abort()
    await expect(vault.meaning!.search('car', 5, stop.signal)).rejects.toThrow()
    await expect(vault.meaning!.search('car', 5)).rejects.toThrow('Search by meaning is not working: x')
    expect(await vault.meaning!.state()).toBeNull()
    // A change without an answer is followed by a listing within 1 s.
    await new Promise((done) => setTimeout(done, 1300))
    expect(seen.filter((path) => !path.startsWith('/api/meaning'))).toEqual([])

    known = true
    expect(await vault.meaning!.state()).toBeNull()
    const back = vi.fn()
    const stopWaiting = vault.meaning!.watch!(back)
    streams[0]!.onopen!()
    expect(back).toHaveBeenCalledTimes(1)
    expect(await vault.meaning!.state()).toMatchObject({ mayChange: true })
    stopWaiting()
    streams[0]!.onopen!()
    expect(back).toHaveBeenCalledTimes(1)
  })
})
