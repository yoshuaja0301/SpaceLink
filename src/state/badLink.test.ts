/// <reference types="node" />
/**
 * The store and the sync adapter together, against a real sync server, over a
 * connection that is slow, loses answers, hangs or drops at the worst moment.
 *
 * Each test says which requests go wrong and how, types as a reader would, and
 * then looks at the files on the server's disk: whatever was typed, here or on
 * another device, must be in one of them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Blob as NodeBlob } from 'node:buffer'

// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { startServer } from '../../server/testing/serverUnderTest.mjs'
import { createRemoteVault } from '../core/vault/remoteVault'
import type { RemoteVaultOptions } from '../core/vault/remoteVault'
import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from './store'

const TOKEN = 'd'.repeat(43)
const realFetch = globalThis.fetch
const PRISTINE = useAppStore.getState()
const S = useAppStore.getState
const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** What goes wrong with the requests `match` picks out, `times` times (once unless said). */
interface Trouble {
  match: (method: string, address: string) => boolean
  /** Wait this long before sending it. */
  before?: number
  /** Send it, and hold the answer back this long. */
  after?: number
  /** Send it, and lose the answer. */
  lose?: boolean
  /** Lose it, as far as this device can tell, and have the server get it this much later. */
  late?: number
  /** Do not send it; answer with this status instead, as a server that is stopping does. */
  status?: number
  /** Never answer, unless the request is given up on. */
  hang?: boolean
  times?: number
}

let troubles: Trouble[] = []
let offline = false
/** How long the change feed takes to bring a change, longer than any answer when it is set. */
let feedLag = 0
/** Ends every request that hangs, as a connection finally found dead would. */
let giveUp = (): void => {}
let streams: FeedStream[] = []
let vault = ''
let server: { base: string; stop: () => Promise<void> } | null = null

/** An `EventSource` built on `fetch`: jsdom has none, and Node's needs a flag. */
class FeedStream extends EventTarget {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  private readonly connection = new AbortController()
  private closed = false

  constructor(private readonly address: string) {
    super()
    streams.push(this)
    void this.follow()
  }

  private async follow(): Promise<void> {
    await later(0)
    try {
      if (offline) throw new Error('offline')
      const response = await realFetch(this.address, { signal: this.connection.signal })
      if (!response.ok || !response.body) throw new Error(String(response.status))
      this.onopen?.()
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) throw new Error('ended')
        pending += decoder.decode(value, { stream: true })
        for (let end = pending.indexOf('\n\n'); end !== -1; end = pending.indexOf('\n\n')) {
          const lines = pending.slice(0, end).split('\n')
          pending = pending.slice(end + 2)
          const type = lines.find((line) => line.startsWith('event:'))?.slice(6).trim() ?? 'message'
          const data = lines.find((line) => line.startsWith('data:'))?.slice(5).trim()
          if (data === undefined || this.closed) continue
          if (type === 'message' && feedLag > 0) setTimeout(() => this.closed || this.onmessage?.({ data }), feedLag)
          else if (type === 'message') this.onmessage?.({ data })
          else this.dispatchEvent(new Event(type))
        }
      }
    } catch {
      if (!this.closed) this.onerror?.()
    }
  }

  /** The connection drops, without anybody having closed it. */
  drop(): void {
    this.connection.abort()
  }

  close(): void {
    this.closed = true
    this.connection.abort()
  }
}

function goOffline(): void {
  offline = true
  for (const stream of streams) stream.drop()
}

beforeEach(async () => {
  troubles = []
  streams = []
  offline = false
  feedLag = 0
  localStorage.clear()
  vault = await mkdtemp(join(tmpdir(), 'spacelink-bad-link-'))
  ;(globalThis as { EventSource?: unknown }).EventSource = FeedStream
  globalThis.fetch = async (input, init) => {
    if (offline) throw new TypeError('offline')
    const address = decodeURIComponent(String(input))
    const method = init?.method ?? 'GET'
    const trouble = troubles.find((one) => (one.times ?? 1) > 0 && one.match(method, address))
    if (!trouble) return realFetch(input, init)
    trouble.times = (trouble.times ?? 1) - 1
    if (trouble.hang) {
      return new Promise<Response>((_, reject) => {
        giveUp = () => reject(new TypeError('given up'))
        init?.signal?.addEventListener('abort', giveUp)
      })
    }
    if (trouble.late) {
      const { signal: _, ...sent } = init ?? {}
      setTimeout(() => void realFetch(input, sent), trouble.late)
      throw new TypeError('lost')
    }
    if (trouble.status) return new Response(JSON.stringify({ error: 'Stopping.' }), { status: trouble.status })
    if (trouble.before) await later(trouble.before)
    const response = await realFetch(input, init)
    if (trouble.after) await later(trouble.after)
    if (trouble.lose) throw new TypeError('the answer was lost')
    return response
  }
  useAppStore.setState(
    {
      ...PRISTINE,
      notes: new Map(),
      attachments: [],
      dirty: new Set(),
      saving: new Set(),
      settings: { ...PRISTINE.settings, autosaveDelay: 300 },
      panes: PRISTINE.panes.map((p) => ({ ...p, tabs: p.tabs.map((t) => ({ ...t, kind: 'note', path: null })) })),
      recent: [],
      starred: [],
      toasts: [],
    },
    true,
  )
})

afterEach(async () => {
  for (const stream of streams) stream.close()
  globalThis.fetch = realFetch
  delete (globalThis as { EventSource?: unknown }).EventSource
  await server?.stop()
  server = null
  await rm(vault, { recursive: true, force: true })
})

/** Start a server on `files` and open it as this device, its change feed connected. */
async function open(files: Record<string, string>, options: Partial<RemoteVaultOptions> = {}): Promise<void> {
  for (const [name, text] of Object.entries(files)) await writeFile(join(vault, name), text)
  const started: { base: string; stop: () => Promise<void> } = await startServer({
    vault,
    token: TOKEN,
    distDir: join(vault, '__no_dist__'),
  })
  server = started
  await S().openVault(await createRemoteVault({ url: started.base, token: TOKEN, ...options }))
  await later(200)
}

const headers = { authorization: `Bearer ${TOKEN}`, 'x-spacelink-client': 'the-other-pc' }
const fileAt = (path: string): string => `${server!.base}/api/file?path=${encodeURIComponent(path)}`
/** Another PC, on a good connection. */
const elsewhere = {
  save: (path: string, body: string) => realFetch(fileAt(path), { method: 'PUT', headers, body }),
  remove: (path: string) => realFetch(fileAt(path), { method: 'DELETE', headers }),
  rename: (from: string, to: string) =>
    realFetch(`${server!.base}/api/rename`, { method: 'POST', headers, body: JSON.stringify({ from, to }) }),
}

/** Every note on the server's disk. */
async function disk(): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const name of (await readdir(vault)).sort()) {
    if (name.endsWith('.md')) files[name] = await readFile(join(vault, name), 'utf8')
  }
  return files
}

/** Every note on this device's screen. */
const shown = (): Record<string, string> => Object.fromEntries([...S().notes].map(([path, note]) => [path, note.content]))
const type = (path: string, text: string): void => S().setNoteContent(path, text)
/** Everything typed has been saved, and nothing is on its way. */
const settled = (): Promise<void> =>
  vi.waitFor(
    () => expect({ dirty: [...S().dirty], saving: [...S().saving] }).toEqual({ dirty: [], saving: [] }),
    { timeout: 8000, interval: 20 },
  )
const saveOf = (name: string) => (method: string, address: string) =>
  method === 'PUT' && address.endsWith(`path=${name}`)
const aRename = (method: string, address: string): boolean => method === 'POST' && address.endsWith('/api/rename')

describe('typing on right after a rename', () => {
  it('waits for a rename whose answer is slow, rather than making a second note', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: aRename, before: 600 }]
    const renaming = S().renameNote('A.md', 'B.md')
    await later(50)
    type('B.md', 'base\ntyped\n')
    await renaming
    await settled()
    expect(await disk()).toEqual({ 'B.md': 'base\ntyped\n' })
  })

  it('waits for a rename that is itself waiting for a save', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: saveOf('A.md'), after: 900 }]
    type('A.md', 'base\none\n')
    const saving = S().saveNote('A.md')
    await later(50)
    const renaming = S().renameNote('A.md', 'B.md')
    type('B.md', 'base\none\ntwo\n')
    await Promise.all([saving, renaming])
    await settled()
    expect(await disk()).toEqual({ 'B.md': 'base\none\ntwo\n' })
  })

  it('renames again in order', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: saveOf('A.md'), after: 600 }]
    type('A.md', 'base\none\n')
    const saving = S().saveNote('A.md')
    await later(50)
    await Promise.all([saving, S().renameNote('A.md', 'B.md'), later(50).then(() => S().renameNote('B.md', 'C.md'))])
    await settled()
    expect(await disk()).toEqual({ 'C.md': 'base\none\n' })
  })

  it('deletes the note under its new name for good', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: saveOf('A.md'), after: 600 }]
    type('A.md', 'base\none\n')
    const saving = S().saveNote('A.md')
    await later(50)
    const renaming = S().renameNote('A.md', 'B.md')
    await later(50)
    await S().deleteNote('B.md')
    await Promise.all([saving, renaming])
    await settled()
    expect({ disk: await disk(), notes: [...S().notes.keys()] }).toEqual({ disk: {}, notes: [] })
  })
})

describe('saves waiting behind one that is refused', () => {
  const copies = (files: Record<string, string>): string[] =>
    Object.entries(files).flatMap(([name, text]) => (name.startsWith('Note (conflict ') ? [text] : []))

  it('never write over the version that refused it, and leave one copy holding the newest text', async () => {
    await open({ 'Note.md': 'base\n' })
    S().openPath('Note.md')
    // The first save is held up, and the copy it turns into is slow as well:
    // the reader types on through both.
    troubles = [
      { match: saveOf('Note.md'), before: 900 },
      { match: (method, address) => method === 'PUT' && address.includes('conflict'), after: 500, times: 9 },
    ]
    type('Note.md', 'base\none\n')
    await later(400)
    await elsewhere.save('Note.md', 'base\nwritten on the other PC\n')
    type('Note.md', 'base\none\ntwo\n')
    await later(400)
    type('Note.md', 'base\none\ntwo\nthree\n')
    await later(500)
    type(S().activeTab()!.path!, 'base\none\ntwo\nthree\nfour\n')
    await later(1500)
    await settled()
    const files = await disk()
    expect({ note: files['Note.md'], copies: copies(files) }).toEqual({
      note: 'base\nwritten on the other PC\n',
      copies: ['base\none\ntwo\nthree\nfour\n'],
    })
  })

  it('bring the copy up to date when they arrive while it is being written', async () => {
    await open({ 'Note.md': 'base\n' })
    const adapter = S().adapter!
    await elsewhere.save('Note.md', 'base\nwritten on the other PC\n')
    troubles = [{ match: (method, address) => method === 'PUT' && address.includes('conflict'), after: 400 }]
    const first = adapter.write('Note.md', 'base\none\n')
    await later(200)
    const second = adapter.write('Note.md', 'base\none\ntwo\n')
    const names = (await Promise.allSettled([first, second])).map((one) => one.status === 'rejected' && one.reason.name)
    const files = await disk()
    expect({ names, note: files['Note.md'], copies: copies(files) }).toEqual({
      names: ['RemoteConflict', 'RemoteConflict'],
      note: 'base\nwritten on the other PC\n',
      copies: ['base\none\ntwo\n'],
    })
  })

  it('leave the reader typing in the copy, which is not itself taken for a conflict', async () => {
    await open({ 'Note.md': 'base\n' })
    S().openPath('Note.md')
    await elsewhere.save('Note.md', 'base\nwritten on the other PC\n')
    const isCopy = (address: string): boolean => address.includes('conflict')
    troubles = [
      { match: saveOf('Note.md'), before: 200 },
      // The copy is announced, and read, while the reader is typing in it.
      { match: (method, address) => method === 'GET' && isCopy(address), after: 100 },
      { match: (method, address) => method === 'PUT' && isCopy(address), after: 0 },
      { match: (method, address) => method === 'PUT' && isCopy(address), before: 600 },
    ]
    type('Note.md', 'base\none\n')
    const saving = S().saveNote('Note.md')
    await later(50)
    type('Note.md', 'base\none\ntwo\n')
    void S().saveNote('Note.md')
    type('Note.md', 'base\none\ntwo\nthree\n')
    await saving
    const copy = S().activeTab()!.path!
    expect(copy).toContain('Note (conflict ')
    await settled()
    await later(300)
    const files = await disk()
    expect({ note: files['Note.md'], copies: copies(files), tab: S().activeTab()!.path }).toEqual({
      note: 'base\nwritten on the other PC\n',
      copies: ['base\none\ntwo\nthree\n'],
      tab: copy,
    })
  })

  it('are checked against the version they were typed on, whatever has been read since', async () => {
    await open({ 'Note.md': 'base\n' })
    const adapter = S().adapter!
    // The first save never reaches the server; the note is read meanwhile,
    // which shows this device the other PC's version.
    troubles = [{ match: saveOf('Note.md'), hang: true }]
    const first = adapter.write('Note.md', 'base\none\n', 'base\n')
    const second = adapter.write('Note.md', 'base\none\ntwo\n', 'base\n')
    const outcomes = Promise.allSettled([first, second])
    await elsewhere.save('Note.md', 'base\nwritten on the other PC\n')
    await adapter.read('Note.md')
    giveUp()
    expect((await outcomes).map((one) => one.status)).toEqual(['rejected', 'rejected'])
    const files = await disk()
    expect({ note: files['Note.md'], copies: copies(files) }).toEqual({
      note: 'base\nwritten on the other PC\n',
      copies: ['base\none\ntwo\n'],
    })
  })

  it('come down to one save, of the newest text', async () => {
    await open({ 'Note.md': 'base\n' })
    const sent: string[] = []
    troubles = [
      { match: saveOf('Note.md'), after: 300 },
      { match: (method, address) => (saveOf('Note.md')(method, address) && sent.push(address), false) },
    ]
    const adapter = S().adapter!
    await Promise.all(['1\n', '1\n2\n', '1\n2\n3\n', '1\n2\n3\n4\n'].map((text) => adapter.write('Note.md', text)))
    expect({ disk: await disk(), sentAfterTheFirst: sent.length }).toEqual({
      disk: { 'Note.md': '1\n2\n3\n4\n' },
      sentAfterTheFirst: 1,
    })
  })
})

describe('a save that is never answered', () => {
  it('is given up on, and the newest text goes out after it', async () => {
    await open({ 'A.md': 'base\n' }, { answerMs: 600 })
    troubles = [{ match: saveOf('A.md'), hang: true }]
    type('A.md', 'base\none\n')
    await later(400)
    type('A.md', 'base\none\ntwo\n')
    await later(400)
    type('A.md', 'base\none\ntwo\nthree\n')
    await settled()
    expect(await disk()).toEqual({ 'A.md': 'base\none\ntwo\nthree\n' })
  })

  it('does not keep the note from being renamed or deleted', async () => {
    await open({ 'A.md': 'base\n', 'D.md': 'd\n' }, { answerMs: 600 })
    troubles = [{ match: (method) => method === 'PUT', hang: true, times: 2 }]
    type('A.md', 'base\none\n')
    type('D.md', 'd\nmore\n')
    void S().saveAll()
    await Promise.all([S().renameNote('A.md', 'B.md'), S().deleteNote('D.md')])
    await settled()
    expect(await disk()).toEqual({ 'B.md': 'base\none\n' })
  })

  it('does not keep another vault from opening, and when it lands after all takes nothing away', async () => {
    await open({ 'A.md': 'base\n' })
    // Opening another vault waits five seconds, and one more for what was typed
    // meanwhile; this one lands after both.
    troubles = [{ match: saveOf('A.md'), after: 7500 }]
    type('A.md', 'base\none\n')
    void S().saveNote('A.md')
    const started = Date.now()
    await S().openVault(createMemoryVault({ 'Z.md': 'z' }, { name: 'Other' }))
    expect(S().vaultName).toBe('Other')
    expect(Date.now() - started).toBeLessThan(7300)
    expect([...S().saving]).toEqual([])
    await later(2000)
    expect({ disk: await disk(), notes: [...S().notes.keys()] }).toEqual({ disk: { 'A.md': 'base\none\n' }, notes: ['Z.md'] })
  }, 20_000)
})

describe('a rename whose answer is lost', () => {
  it('goes through all the same, with the links it rewrote', async () => {
    await open({ 'A.md': 'base\n', 'L.md': 'see [[A]]\n' })
    S().openPath('A.md')
    troubles = [{ match: aRename, lose: true }]
    await S().renameNote('A.md', 'B.md')
    expect(S().activeTab()?.path).toBe('B.md')
    type('B.md', 'base\ntyped after\n')
    await S().saveAll()
    await settled()
    expect(await disk()).toEqual({ 'B.md': 'base\ntyped after\n', 'L.md': 'see [[B]]\n' })
  })

  it('goes through when the change feed drops with it', async () => {
    await open({ 'A.md': 'base\n', 'L.md': 'see [[A]]\n' })
    S().openPath('A.md')
    // Answered neither now nor when asked, for as long as the feed takes to
    // come back and list the vault.
    troubles = [
      { match: aRename, lose: true },
      { match: (method, address) => method === 'GET' && address.endsWith('/api/files'), hang: true },
    ]
    const renaming = S().renameNote('A.md', 'B.md')
    await later(100)
    for (const stream of streams) stream.drop()
    await later(150)
    type('B.md', 'base\ntyped meanwhile\n')
    await later(1500)
    giveUp()
    await renaming
    await settled()
    expect({ disk: await disk(), tab: S().activeTab()?.path }).toEqual({
      disk: { 'B.md': 'base\ntyped meanwhile\n', 'L.md': 'see [[B]]\n' },
      tab: 'B.md',
    })
  })

  it('is sent again when it never arrived', async () => {
    await open({ 'A.md': 'base\n' })
    let failed = 0
    const through = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      if (init?.method === 'POST' && failed++ === 0) throw new TypeError('no route')
      return through(input, init)
    }
    await S().renameNote('A.md', 'B.md')
    expect(await disk()).toEqual({ 'B.md': 'base\n' })
  })

  it('is undone when it turns out another PC has the name', async () => {
    await open({ 'A.md': 'mine\n' })
    troubles = [{ match: aRename, before: 200, lose: true }]
    const renaming = S().renameNote('A.md', 'B.md')
    await elsewhere.save('B.md', 'theirs\n')
    await renaming
    await settled()
    await vi.waitFor(() => expect(S().notes.has('B.md')).toBe(true))
    expect({ disk: await disk(), notes: [...S().notes].map(([path, note]) => [path, note.content]).sort() }).toEqual({
      disk: { 'A.md': 'mine\n', 'B.md': 'theirs\n' },
      notes: [
        ['A.md', 'mine\n'],
        ['B.md', 'theirs\n'],
      ],
    })
  })
})

describe('a slow read of a note', () => {
  const aReadOf = (name: string) => (method: string, address: string) =>
    method === 'GET' && address.endsWith(`path=${name}`)

  it('does not put back the text from before a save that landed meanwhile', async () => {
    await open({ 'A.md': 'base\n' })
    S().openPath('A.md')
    troubles = [{ match: aReadOf('B.md'), after: 900 }]
    await elsewhere.rename('A.md', 'B.md')
    await vi.waitFor(() => expect(S().notes.has('B.md')).toBe(true))
    type('B.md', 'base\nmy saved line\n')
    await S().saveAll()
    await later(1200)
    expect(S().notes.get('B.md')?.content).toBe('base\nmy saved line\n')
    type('B.md', `${S().notes.get('B.md')!.content}next\n`)
    await S().saveAll()
    expect(await disk()).toEqual({ 'B.md': 'base\nmy saved line\nnext\n' })
  })

  it('makes no copy of what is typed on top of such a save', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: aReadOf('B.md'), after: 700 }]
    await elsewhere.rename('A.md', 'B.md')
    await vi.waitFor(() => expect(S().notes.has('B.md')).toBe(true))
    type('B.md', 'base\nmy saved line\n')
    await S().saveAll()
    await later(500)
    type('B.md', 'base\nmy saved line\nstill typing\n')
    await later(100)
    await settled()
    expect(await disk()).toEqual({ 'B.md': 'base\nmy saved line\nstill typing\n' })
  })

  it('takes a note with Windows line endings for the one it is', async () => {
    await open({ 'A.md': 'base\r\ntwo\r\n' })
    troubles = [{ match: aReadOf('A.md'), after: 100 }]
    const reading = S().applyVaultChange({ type: 'upsert', path: 'A.md' })
    type('A.md', 'base\ntwo\ntyped\n')
    await reading
    await settled()
    expect(await disk()).toEqual({ 'A.md': 'base\r\ntwo\r\ntyped\r\n' })
  })
})

describe('a note renamed on another PC to a name with unsaved text here', () => {
  const texts = async (): Promise<string[]> => Object.values(await disk()).sort()

  it('keeps that text as a copy when heard of on coming back', async () => {
    await open({ 'Draft.md': 'a draft from the other PC\n' })
    goOffline()
    await S().createNote('Plan.md', '# Plan\n\n')
    S().openPath('Plan.md')
    type('Plan.md', '# Plan\n\nwords typed offline\n')
    await later(500)
    await elsewhere.rename('Draft.md', 'Plan.md')
    offline = false
    await vi.waitFor(() => expect(S().notes.has('Draft.md')).toBe(false), { timeout: 8000 })
    await settled()
    expect((await disk())['Plan.md']).toBe('a draft from the other PC\n')
    expect(await texts()).toEqual(['# Plan\n\nwords typed offline\n', 'a draft from the other PC\n'])
    expect(S().activeTab()?.path).toContain('Plan (conflict ')
  }, 15_000)

  it.each([
    ['this device has the renamed note', true],
    ['this device never got the renamed note', false],
  ])('keeps it when heard of live, and %s', async (_, known) => {
    await open({ 'Draft.md': 'a draft from the other PC\n' })
    const through = globalThis.fetch
    globalThis.fetch = () => Promise.reject(new TypeError('no route'))
    await S().createNote('Plan.md', '# Plan\n\nwords typed here\n')
    globalThis.fetch = through
    if (!known) useAppStore.setState((s) => ({ notes: new Map([...s.notes].filter(([path]) => path !== 'Draft.md')) }))
    await elsewhere.rename('Draft.md', 'Plan.md')
    await vi.waitFor(() => expect([...S().notes.keys()].some((path) => path.includes('conflict'))).toBe(true))
    await S().saveAll()
    await settled()
    expect((await disk())['Plan.md']).toBe('a draft from the other PC\n')
    expect(await texts()).toEqual(['# Plan\n\nwords typed here\n', 'a draft from the other PC\n'])
  })

  it('puts back a note this device was giving that same name, and takes the other one', async () => {
    await open({ 'Draft.md': 'a draft from the other PC\n', 'Mine.md': 'mine\n' })
    troubles = [{ match: aRename, before: 500 }]
    const renaming = S().renameNote('Mine.md', 'Plan.md')
    await elsewhere.rename('Draft.md', 'Plan.md')
    await renaming
    await vi.waitFor(() => expect(S().notes.has('Draft.md')).toBe(false))
    await settled()
    const files = { 'Mine.md': 'mine\n', 'Plan.md': 'a draft from the other PC\n' }
    await vi.waitFor(() =>
      expect(Object.fromEntries([...S().notes].map(([path, note]) => [path, note.content]))).toEqual(files),
    )
    expect(await disk()).toEqual(files)
  })
})

describe('coming back to a note gone and another there with the same text', () => {
  it.each([
    ['empty', ''],
    ['made from one template', '---\ntags: [meeting]\n---\n\n## Who was there\n\n## What was decided\n'],
  ])('does not save an edit of the one into the other: %s', async (_, text) => {
    await open({ 'Shopping.md': text })
    await later(20)
    goOffline()
    type('Shopping.md', 'milk\n')
    await later(500)
    await elsewhere.remove('Shopping.md')
    await elsewhere.save('Meeting.md', text)
    offline = false
    await vi.waitFor(() => expect(S().notes.has('Meeting.md')).toBe(true), { timeout: 8000 })
    await S().saveAll()
    await settled()
    expect(await disk()).toEqual({ 'Meeting.md': text, 'Shopping.md': 'milk\n' })
  }, 15_000)

  it('still follows a note renamed there, though it was saved here before', async () => {
    await open({ 'Shopping.md': '' })
    type('Shopping.md', 'milk\n')
    await S().saveAll()
    goOffline()
    type('Shopping.md', 'milk\nbread\n')
    await later(500)
    await elsewhere.rename('Shopping.md', 'Groceries.md')
    offline = false
    await vi.waitFor(() => expect(S().notes.has('Groceries.md')).toBe(true), { timeout: 8000 })
    await settled()
    expect(await disk()).toEqual({ 'Groceries.md': 'milk\nbread\n' })
  }, 15_000)
})

describe('attachments another PC added while this one is connected', () => {
  const picture = (bytes: string): Blob => new NodeBlob([bytes], { type: 'image/png' }) as unknown as Blob
  const onDisk = (name: string): Promise<string> => readFile(join(vault, name), 'utf8')

  it('are replaced by an import that brings them', async () => {
    await open({ 'A.md': 'base\n' })
    await elsewhere.save('pic.png', 'from the other PC')
    await vi.waitFor(() => expect(S().attachments.map((file) => file.path)).toEqual(['pic.png']))
    await elsewhere.rename('pic.png', 'moved.png')
    await vi.waitFor(() => expect(S().attachments.map((file) => file.path)).toEqual(['moved.png']))
    expect(await S().restoreAttachments([['moved.png', picture('from the export')]])).toBe(1)
    expect(await onDisk('moved.png')).toBe('from the export')
  })

  it('are never replaced by one pasted here, even one heard of while a name is being found', async () => {
    await open({ 'A.md': 'base\n' })
    useAppStore.setState((s) => ({ settings: { ...s.settings, attachmentFolder: '' } }))
    const [feed] = streams
    const hear = feed!.onmessage!
    feed!.onmessage = null // nothing is heard of here
    await elsewhere.save('shot.png', 'first')
    await elsewhere.save('shot 1.png', 'second')
    const through = globalThis.fetch
    let held = 0
    globalThis.fetch = async (input, init) => {
      const response = await through(input, init)
      // Between the first refusal and the next try, the feed catches up.
      if (init?.method === 'PUT' && held++ === 0) {
        for (const path of ['shot.png', 'shot 1.png']) hear({ data: JSON.stringify({ type: 'upsert', path, origin: 'pc' }) })
      }
      return response
    }
    const pasted = Object.assign(picture('pasted here'), { name: 'shot.png' }) as unknown as File
    const attached = await S().attachFile(pasted)
    expect(await onDisk('shot.png')).toBe('first')
    expect(await onDisk('shot 1.png')).toBe('second')
    expect(await onDisk(attached!.path)).toBe('pasted here')
  })

  it('nor one a reload has listed and not shown yet', async () => {
    await open({ 'A.md': 'base\n' })
    useAppStore.setState((s) => ({ settings: { ...s.settings, attachmentFolder: '' } }))
    for (const stream of streams) stream.close()
    await elsewhere.save('shot.png', 'theirs')
    troubles = [{ match: theBundle, after: 500 }]
    const reloading = S().reloadVault()
    await later(250)
    await S().attachFile(Object.assign(picture('pasted here'), { name: 'shot.png' }) as unknown as File)
    await reloading
    expect([await onDisk('shot.png'), await onDisk('shot 1.png')]).toEqual(['theirs', 'pasted here'])
  })
})

describe('a save the server could not take', () => {
  it('is sent again by itself once the server is back from a restart', async () => {
    await open({ 'Note.md': 'start\n' })
    troubles = [{ match: saveOf('Note.md'), status: 503 }]
    type('Note.md', 'start\nlast words before lunch\n')
    await S().saveNote('Note.md')
    expect([...S().dirty]).toEqual(['Note.md'])
    goOffline()
    await later(2500)
    offline = false
    await settled()
    expect(await disk()).toEqual({ 'Note.md': 'start\nlast words before lunch\n' })
  }, 15_000)

  it('is sent again when only that request was lost', async () => {
    await open({ 'Note.md': 'start\n' })
    const through = globalThis.fetch
    globalThis.fetch = () => Promise.reject(new TypeError('no route'))
    type('Note.md', 'start\nmore\n')
    await S().saveNote('Note.md')
    globalThis.fetch = through
    await settled()
    expect(await disk()).toEqual({ 'Note.md': 'start\nmore\n' })
  }, 15_000)

  it('goes out under the name the note was given meanwhile', async () => {
    await open({ 'Note.md': 'start\n' })
    goOffline()
    type('Note.md', 'start\ntyped offline\n')
    await S().saveNote('Note.md')
    await elsewhere.rename('Note.md', 'Renamed.md')
    offline = false
    await vi.waitFor(() => expect(S().notes.has('Renamed.md')).toBe(true), { timeout: 8000 })
    await settled()
    expect(await disk()).toEqual({ 'Renamed.md': 'start\ntyped offline\n' })
  }, 15_000)
})

describe('opening a different vault with something unsaved', () => {
  it('puts none of it there, and offers it as a file', async () => {
    await open({ 'README.md': '# Work\n', 'Welcome.md': '# Welcome\n' })
    goOffline()
    type('README.md', '# Work\n\nfor work only\n')
    type('Welcome.md', '# Welcome\n\nfor work only too\n')
    await S().saveAll()
    const files = { 'README.md': '# Family\n', 'Welcome.md': '# Welcome\n' }
    const family = createMemoryVault(files, { name: 'Family' })
    const downloads: Blob[] = []
    const create = URL.createObjectURL
    URL.createObjectURL = (blob) => downloads.push(blob as Blob).toString()
    try {
      await S().openVault(family)
      await S().saveAll()
      const inFamily = await Promise.all((await family.list()).map(async ({ path }) => [path, await family.read(path)]))
      expect(Object.fromEntries(inFamily)).toEqual(files)
      expect([...S().dirty]).toEqual([])
      expect(S().dialog?.message).toContain('README.md, Welcome.md')
      S().resolveDialog(true)
      await vi.waitFor(() => expect(downloads).toHaveLength(1))
      const text = await new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.readAsText(downloads[0]!)
      })
      expect(text).toContain('<!-- README.md -->\n\n# Work\n\nfor work only\n')
      expect(text).toContain('<!-- Welcome.md -->\n\n# Welcome\n\nfor work only too\n')
    } finally {
      URL.createObjectURL = create
    }
  }, 15_000)
})

describe('a note changed on another PC while it has two names', () => {
  /** What another PC typed, and what was typed here, are each in some file. */
  const bothKept = async (theirs: string, mine: string): Promise<void> => {
    const texts = Object.values(await disk())
    expect({ theirs: texts.some((text) => text.includes(theirs)), mine: texts.some((text) => text.includes(mine)) }).toEqual({
      theirs: true,
      mine: true,
    })
  }

  it('keeps an edit saved there while its rename here is on its way', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: aRename, before: 800 }]
    const renaming = S().renameNote('A.md', 'B.md')
    await later(200)
    await elsewhere.save('A.md', 'base\ntheirs\n')
    await later(200)
    type('B.md', 'base\nmine\n')
    await renaming
    await settled()
    await bothKept('theirs', 'mine')
  }, 15_000)

  it('shows that edit under the new name, and makes no copy, when nothing was typed here', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: aRename, before: 800 }]
    const renaming = S().renameNote('A.md', 'B.md')
    await later(200)
    await elsewhere.save('A.md', 'base\ntheirs\n')
    await renaming
    await settled()
    await later(300)
    expect(shown()).toEqual({ 'B.md': 'base\ntheirs\n' })
    expect(await disk()).toEqual({ 'B.md': 'base\ntheirs\n' })
  }, 15_000)

  it('shows it when the note is renamed here and back again', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: aRename, before: 500, times: 2 }]
    const renaming = [S().renameNote('A.md', 'B.md'), S().renameNote('B.md', 'A.md')]
    await later(200)
    await elsewhere.save('A.md', 'base\ntheirs\n')
    await Promise.all(renaming)
    await settled()
    await later(300)
    expect(shown()).toEqual({ 'A.md': 'base\ntheirs\n' })
    expect(await disk()).toEqual({ 'A.md': 'base\ntheirs\n' })
  }, 15_000)

  it('keeps an edit saved there while its rename here is being sent again', async () => {
    await open({ 'A.md': 'base\n' }, { answerMs: 800 })
    troubles = [{ match: aRename, hang: true }]
    const renaming = S().renameNote('A.md', 'B.md')
    await later(300)
    await elsewhere.save('A.md', 'base\ntheirs\n')
    await renaming
    await settled()
    await bothKept('theirs', 'base')
  }, 15_000)

  it('keeps a note renamed there to the name this one was getting, and on to another', async () => {
    await open({ 'A.md': 'mine\n', 'B.md': 'theirs\n' })
    troubles = [{ match: aRename, before: 700 }]
    const renaming = S().renameNote('A.md', 'X.md')
    await later(200)
    await elsewhere.rename('B.md', 'X.md')
    await later(150)
    await elsewhere.rename('X.md', 'Y.md')
    await renaming
    await settled()
    await later(300)
    await bothKept('theirs', 'mine')
    expect(shown()).toEqual(await disk())
  }, 15_000)

  it('keeps the note under the name it was getting when another one of that name was deleted there first', async () => {
    await open({ 'A.md': 'mine\n' })
    troubles = [{ match: aRename, before: 700 }]
    const renaming = S().renameNote('A.md', 'X.md')
    await later(200)
    await elsewhere.save('X.md', 'theirs\n')
    await elsewhere.remove('X.md')
    await renaming
    await settled()
    await later(300)
    expect(shown()).toEqual({ 'X.md': 'mine\n' })
    expect(await disk()).toEqual({ 'X.md': 'mine\n' })
  }, 15_000)

  it('does not show it under the name it was given there once it is deleted there', async () => {
    await open({ 'A.md': 'base\n', 'Z.md': 'z\n' })
    troubles = [{ match: aRename, before: 700 }]
    const renaming = S().renameNote('A.md', 'B.md')
    await later(200)
    await elsewhere.rename('A.md', 'C.md')
    await elsewhere.remove('C.md')
    await Promise.all([renaming, S().renameNote('B.md', 'A.md')])
    await vi.waitFor(() => expect(shown()).toEqual({ 'Z.md': 'z\n' }), { timeout: 3000 })
  }, 15_000)

  it('keeps an edit that was read for a note typed in meanwhile', async () => {
    await open({ 'A.md': 'base\n' })
    const aReadOf = (name: string) => (method: string, address: string) => method === 'GET' && address.endsWith(`path=${name}`)
    troubles = [{ match: aReadOf('B.md'), after: 900 }]
    const started = Date.now()
    const at = (ms: number): Promise<void> => later(Math.max(0, started + ms - Date.now()))
    await elsewhere.rename('A.md', 'B.md')
    await vi.waitFor(() => expect(S().notes.has('B.md')).toBe(true))
    type('B.md', 'base\nmine\n')
    await S().saveAll()
    await at(400)
    await elsewhere.save('B.md', 'base\nmine\ntheirs\n')
    await at(700)
    expect(S().notes.get('B.md')?.content).toBe('base\nmine\ntheirs\n')
    // The first read is made again, and brings a version nobody here was shown.
    troubles.push({ match: aReadOf('B.md'), before: 150 })
    await at(880)
    type('B.md', 'base\nmine\ntheirs\nmine again\n')
    await elsewhere.save('B.md', 'base\nmine\ntheirs\ntheirs again\n')
    await at(2200)
    await settled()
    await bothKept('theirs again', 'mine again')
  }, 15_000)
})

describe('a change made elsewhere after a save landed, and heard of before its answer', () => {
  it.each([
    ['an edit on another PC', () => elsewhere.save('A.md', 'mine\ntheirs\n'), { 'A.md': 'mine\ntheirs\n' }],
    ['an edit by another program', () => writeFile(join(vault, 'A.md'), 'mine\ntheirs\n'), { 'A.md': 'mine\ntheirs\n' }],
    ['a delete on another PC', () => elsewhere.remove('A.md'), {}],
  ])('is shown once the save is answered: %s', async (_, change, left) => {
    await open({ 'A.md': 'base\n', 'Z.md': 'z\n' })
    troubles = [{ match: saveOf('A.md'), after: 600 }]
    type('A.md', 'mine\n')
    void S().saveNote('A.md')
    await later(200)
    await change()
    await settled()
    await vi.waitFor(() => expect(shown()).toEqual({ ...left, 'Z.md': 'z\n' }), { timeout: 2000 })
    expect(await disk()).toEqual({ ...left, 'Z.md': 'z\n' })
  })
})

describe('a rename the server refuses, with the feed down meanwhile', () => {
  it.each([
    [
      'edited there, and the new name taken',
      async () => {
        await elsewhere.save('A.md', 'base\ntheirs\n')
        await elsewhere.save('B.md', 'another\n')
      },
      { 'A.md': 'base\ntheirs\n', 'B.md': 'another\n', 'Z.md': 'z\n' },
    ],
    ['deleted there', () => elsewhere.remove('A.md'), { 'Z.md': 'z\n' }],
  ])('shows what happened to the note: %s', async (_, change, left) => {
    await open({ 'A.md': 'base\n', 'Z.md': 'z\n' })
    troubles = [{ match: aRename, before: 2500 }]
    const renaming = S().renameNote('A.md', 'B.md')
    await later(100)
    for (const stream of streams) stream.drop()
    await change()
    await renaming
    await vi.waitFor(() => expect(shown()).toEqual(left), { timeout: 3000 })
    expect(await disk()).toEqual(left)
  }, 15_000)
})

describe('a rename that fails after another vault was opened', () => {
  it('leaves the notes of that vault alone', async () => {
    // Longer than opening another vault waits for the one it replaces.
    await open({ 'A.md': 'work\n' }, { answerMs: 6500 })
    troubles = [{ match: aRename, hang: true }]
    const renaming = S().renameNote('A.md', 'Todo.md')
    await elsewhere.save('Todo.md', 'taken\n')
    const family = createMemoryVault({ 'Todo.md': 'family todo\n' }, { name: 'Family' })
    await S().openVault(family)
    expect(shown()).toEqual({ 'Todo.md': 'family todo\n' })
    await renaming
    await S().saveAll()
    expect(shown()).toEqual({ 'Todo.md': 'family todo\n' })
    expect((await family.list()).map((file) => file.path)).toEqual(['Todo.md'])
  }, 40_000)
})

/** The same vault, by another address of the server. */
const otherAddress = (): ReturnType<typeof createRemoteVault> =>
  createRemoteVault({ url: server!.base.replace('127.0.0.1', 'localhost'), token: TOKEN })
/** The first address stops answering, for good. */
const loseFirstAddress = (): void => {
  const through = globalThis.fetch
  globalThis.fetch = (input, init) =>
    String(input).includes('127.0.0.1') ? Promise.reject(new TypeError('no route')) : through(input, init)
  for (const stream of streams) stream.drop()
}
const theBundle = (method: string, address: string): boolean => method === 'GET' && address.endsWith('/api/bundle')

describe('reading the vault again', () => {
  it('does not let a save made meanwhile replace what another PC saved', async () => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.close()
    await elsewhere.save('A.md', 'base\ntheirs\n')
    troubles = [{ match: theBundle, after: 500 }]
    const reloading = S().reloadVault()
    await later(250)
    type('A.md', 'base\nmine\n')
    await S().saveNote('A.md')
    await reloading
    await settled()
    const files = await disk()
    expect(files['A.md']).toBe('base\ntheirs\n')
    expect(Object.values(files).sort()).toEqual(['base\nmine\n', 'base\ntheirs\n'])
    await vi.waitFor(() => expect(shown()).toEqual(files))
  })

  it('shows a save that landed after the note was read', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: theBundle, after: 600 }]
    type('A.md', 'base\nmine\n')
    troubles.push({ match: saveOf('A.md'), before: 5300 })
    await S().reloadVault()
    await settled()
    await later(100)
    expect(shown()).toEqual({ 'A.md': 'base\nmine\n' })
    expect(await disk()).toEqual({ 'A.md': 'base\nmine\n' })
  }, 15_000)

  it('shows what another PC made of such a save while the feed was down', async () => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.close()
    troubles = [
      { match: saveOf('A.md'), before: 5200 },
      { match: theBundle, before: 900 },
    ]
    type('A.md', 'base\nmine\n')
    const reloading = S().reloadVault()
    await vi.waitFor(async () => expect(await disk()).toEqual({ 'A.md': 'base\nmine\n' }), { timeout: 7000 })
    await elsewhere.save('A.md', 'base\nmine\ntheirs\n')
    await reloading
    await vi.waitFor(() => expect(shown()).toEqual({ 'A.md': 'base\nmine\ntheirs\n' }))
  }, 15_000)

  it('makes no copy of what is typed on top of a save the read came before', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: theBundle, after: 900 }]
    const reloading = S().reloadVault()
    await later(300)
    type('A.md', 'base\none\n')
    await S().saveNote('A.md')
    await later(400)
    type('A.md', 'base\none\ntwo\n')
    await reloading
    await settled()
    await later(300)
    expect(await disk()).toEqual({ 'A.md': 'base\none\ntwo\n' })
    expect(shown()).toEqual({ 'A.md': 'base\none\ntwo\n' })
  }, 15_000)

  it('does not show a note under its old name while a rename waits', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: aRename, before: 6500 }]
    const renaming = S().renameNote('A.md', 'B.md')
    await S().reloadVault()
    expect(shown()).toEqual({ 'B.md': 'base\n' })
    // Leaving now would lose the rename, so the window still has to ask.
    expect([...S().dirty]).toEqual(['B.md'])
    await renaming
    await later(300)
    expect(shown()).toEqual({ 'B.md': 'base\n' })
  }, 15_000)
})

describe('opening the same vault at another address', () => {
  it('takes along a note made while the server was away', async () => {
    await open({ 'A.md': 'base\n' })
    loseFirstAddress()
    await S().createNote('Idea.md', '# Idea\n')
    type('Idea.md', '# Idea\nan hour of words\n')
    await S().openVault(await otherAddress())
    await settled()
    expect(await disk()).toEqual({ 'A.md': 'base\n', 'Idea.md': '# Idea\nan hour of words\n' })
    expect(S().dialog).toBeNull()
  }, 15_000)

  it('is not undone by an opening that was asked for before it', async () => {
    await open({ 'A.md': 'base\n' })
    const [slow, quick] = [await otherAddress(), await otherAddress()]
    troubles = [{ match: theBundle, after: 900 }]
    const first = S().openVault(slow)
    await S().openVault(quick)
    type('A.md', 'base\nmine\n')
    await first
    expect(S().adapter).toBe(quick)
    await settled()
    expect(shown()).toEqual({ 'A.md': 'base\nmine\n' })
    expect(await disk()).toEqual({ 'A.md': 'base\nmine\n' })
  })
})

describe('the offer to download what a vault could not take', () => {
  it('comes back when another question takes its place, and goes when it is declined', async () => {
    await open({ 'A.md': 'base\n' })
    loseFirstAddress()
    type('A.md', 'base\nmine\n')
    await S().openVault(createMemoryVault({ 'Z.md': 'z\n' }, { name: 'Other' }))
    expect(S().dialog?.title).toBe('Unsaved changes')
    const asked = S().askText('New note', 'Untitled')
    expect(S().dialog?.title).toBe('New note')
    await later(20)
    S().resolveDialog(null)
    await asked
    await vi.waitFor(() => expect(S().dialog?.title).toBe('Unsaved changes'))
    S().resolveDialog(false)
    await later(20)
    expect(S().dialog).toBeNull()
  })
})

describe('a delete answered after another vault was opened', () => {
  it('leaves that vault’s note of the same name on the screen', async () => {
    await open({ 'Todo.md': 'work\n' })
    troubles = [{ match: (method) => method === 'DELETE', after: 500 }]
    const deleting = S().deleteNote('Todo.md')
    await S().openVault(createMemoryVault({ 'Todo.md': 'family todo\n' }, { name: 'Family' }))
    await deleting
    expect(shown()).toEqual({ 'Todo.md': 'family todo\n' })
  })
})

describe('a new note', () => {
  it('counts as unsaved until the server has it, and goes along to another address of the vault', async () => {
    await open({ 'A.md': 'base\n' }, { answerMs: 3000 })
    troubles = [{ match: saveOf('Idea.md'), hang: true }]
    const making = S().createNote('Idea.md', '# Idea\nimported\n')
    await vi.waitFor(() => expect([...S().dirty]).toEqual(['Idea.md']))
    await S().openVault(await otherAddress())
    await making
    await settled()
    expect(await disk()).toEqual({ 'A.md': 'base\n', 'Idea.md': '# Idea\nimported\n' })
  }, 15_000)
})

describe('a request that gets no answer, or a proxy’s instead of the server’s', () => {
  const aCopy = (method: string, address: string): boolean => method === 'PUT' && address.includes('conflict')

  it.each([500, 502, 504, 530])('has the save sent again after a %s', async (status) => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: saveOf('A.md'), status }]
    type('A.md', 'base\nmine\n')
    await S().saveNote('A.md')
    await settled()
    expect(await disk()).toEqual({ 'A.md': 'base\nmine\n' })
  }, 15_000)

  it('makes no conflict copy of a save that landed behind a 502', async () => {
    await open({ 'A.md': 'base\n' })
    const through = globalThis.fetch
    let first = true
    globalThis.fetch = async (input, init) => {
      const response = await through(input, init)
      if (init?.method !== 'PUT' || !first) return response
      first = false
      return new Response('bad gateway', { status: 502 })
    }
    type('A.md', 'base\none\n')
    await S().saveNote('A.md')
    type('A.md', 'base\none\ntwo\n')
    await S().saveNote('A.md')
    await settled()
    expect(await disk()).toEqual({ 'A.md': 'base\none\ntwo\n' })
  }, 15_000)

  it('leaves one conflict copy when the answer to writing it was lost', async () => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.close()
    troubles = [{ match: aCopy, lose: true }]
    await elsewhere.save('A.md', 'base\ntheirs\n')
    type('A.md', 'base\nmine\n')
    await S().saveNote('A.md')
    await later(1100) // the copy is named by the second
    await S().saveNote('A.md')
    await settled()
    expect(Object.values(await disk()).sort()).toEqual(['base\nmine\n', 'base\ntheirs\n'])
  }, 15_000)

  it('takes a note off the screen that a delete took away unanswered', async () => {
    await open({ 'A.md': 'base\n', 'Z.md': 'z\n' })
    troubles = [{ match: (method) => method === 'DELETE', lose: true }]
    await S().deleteNote('A.md')
    await vi.waitFor(() => expect(shown()).toEqual({ 'Z.md': 'z\n' }), { timeout: 4000 })
  }, 15_000)

  it('does not take this device’s own save for another’s when the note is then deleted', async () => {
    await open({ 'A.md': 'base\n', 'Z.md': 'z\n' })
    troubles = [{ match: saveOf('A.md'), lose: true }]
    type('A.md', 'base\nmine\n')
    await S().saveNote('A.md')
    await S().deleteNote('A.md')
    expect(await disk()).toEqual({ 'Z.md': 'z\n' })
    expect(shown()).toEqual({ 'Z.md': 'z\n' })
  })

  it('has a note read again whose read failed', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), status: 502 }]
    await elsewhere.save('A.md', 'base\ntheirs\n')
    await vi.waitFor(() => expect(shown()).toEqual({ 'A.md': 'base\ntheirs\n' }), { timeout: 4000 })
  }, 15_000)
})

describe('many saves at once', () => {
  it('are sent a few at a time, and wait for their answers only from then on', async () => {
    const names = Array.from({ length: 12 }, (_, at) => `N${at}.md`)
    await open(Object.fromEntries(names.map((name) => [name, 'base\n'])), { answerMs: 700 })
    const through = globalThis.fetch
    let busy = 0
    let most = 0
    // As a browser does: six connections, one of them the feed's.
    const free: (() => void)[] = []
    globalThis.fetch = async (input, init) => {
      if (init?.method !== 'PUT') return through(input, init)
      if (busy >= 5) await new Promise<void>((resolve) => free.push(resolve))
      busy += 1
      most = Math.max(most, busy)
      try {
        init.signal?.throwIfAborted()
        await later(400)
        return await through(input, init)
      } finally {
        busy -= 1
        free.shift()?.()
      }
    }
    for (const name of names) type(name, 'base\nmine\n')
    await S().saveAll()
    expect([...S().dirty]).toEqual([])
    expect(most).toBeLessThan(5)
  }, 15_000)
})

describe('links rewritten for a rename that is then refused', () => {
  it('are taken back in the vault too, where they had been saved already', async () => {
    await open({ 'A.md': 'a\n', 'L.md': 'see [[A]]\n', 'M.md': 'and [[A]]\n' })
    troubles = [{ match: aRename, before: 600 }]
    await elsewhere.save('B.md', 'taken\n')
    // Not heard of here yet: the name looks free.
    useAppStore.setState((s) => ({ notes: new Map([...s.notes].filter(([path]) => path !== 'B.md')) }))
    const renaming = S().renameNote('A.md', 'B.md')
    await S().saveNote('L.md')
    expect((await disk())['L.md']).toBe('see [[B]]\n')
    await renaming
    await settled()
    const files = { 'A.md': 'a\n', 'B.md': 'taken\n', 'L.md': 'see [[A]]\n', 'M.md': 'and [[A]]\n' }
    await vi.waitFor(() => expect(shown()).toEqual(files))
    expect(await disk()).toEqual(files)
  })
})

describe('news of another PC’s that comes after this one has moved on', () => {
  it('does not take away a note made here since under a name it says is gone', async () => {
    await open({ 'A.md': 'base\n' })
    feedLag = 500
    await elsewhere.remove('A.md')
    await S().deleteNote('A.md')
    await S().createNote('A.md', 'new\n')
    await settled()
    await later(1200)
    expect(await disk()).toEqual({ 'A.md': 'new\n' })
    expect(shown()).toEqual({ 'A.md': 'new\n' })
  })

  it('nor one renamed here to such a name', async () => {
    await open({ 'A.md': 'base\n', 'B.md': 'b\n' })
    feedLag = 500
    await elsewhere.rename('A.md', 'C.md')
    await S().deleteNote('A.md')
    await S().renameNote('B.md', 'A.md')
    await settled()
    await later(1200)
    expect(await disk()).toEqual({ 'A.md': 'b\n', 'C.md': 'base\n' })
    expect(shown()).toEqual({ 'A.md': 'b\n', 'C.md': 'base\n' })
  })
})

describe('a conflict copy the reader is put in, and moves on before it was read', () => {
  it.each([
    ['renames it', (copy: string) => S().renameNote(copy, 'Mine.md'), ['A.md', 'Mine.md']],
    ['deletes it', (copy: string) => S().deleteNote(copy), ['A.md']],
  ])('is not shown again under its old name: %s', async (_, moveOn, left) => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null
    S().openPath('A.md')
    await elsewhere.save('A.md', 'theirs\n')
    troubles = [
      { match: saveOf('A.md'), before: 200 },
      { match: (method, address) => method === 'GET' && address.includes('conflict'), after: 700 },
    ]
    type('A.md', 'mine\n')
    const saving = S().saveNote('A.md')
    await later(50)
    type('A.md', 'mine too\n')
    await saving
    expect(S().activeTab()!.path).toContain('A (conflict ')
    await settled()
    await moveOn(S().activeTab()!.path!)
    await settled()
    await later(900)
    expect(Object.keys(shown()).sort()).toEqual(left)
    expect(Object.keys(await disk())).toEqual(left)
  })
})

describe('a save refused because the note was renamed elsewhere', () => {
  it('shows no copy once that one is taken back', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [
      { match: saveOf('A.md'), before: 400 },
      { match: (method, address) => method === 'GET' && address.includes('conflict'), after: 700 },
    ]
    type('A.md', 'mine\n')
    void S().saveNote('A.md')
    await later(100)
    await elsewhere.rename('A.md', 'B.md')
    await later(100)
    for (const stream of streams) stream.onmessage = null // nothing else says that the copy is gone
    await later(600)
    await settled()
    await later(1000)
    expect(await disk()).toEqual({ 'B.md': 'mine\n' })
    expect(shown()).toEqual({ 'B.md': 'mine\n' })
  })
})

describe('a note renamed elsewhere right after an edit there', () => {
  it('does not show a note under a name it lost while it was being read', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: (method, address) => method === 'GET' && address.endsWith('path=N.md'), after: 600 }]
    await elsewhere.save('N.md', 'theirs\n')
    await later(200)
    await elsewhere.rename('N.md', 'M.md')
    await later(900)
    expect(shown()).toEqual({ 'A.md': 'base\n', 'M.md': 'theirs\n' })
  })

  it('shows that edit, though something was typed here for a moment', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), after: 500 }]
    await elsewhere.save('A.md', 'theirs\n')
    await later(100)
    type('A.md', 'base\nmine\n')
    type('A.md', 'base\n')
    await elsewhere.rename('A.md', 'B.md')
    await vi.waitFor(() => expect(shown()).toEqual({ 'B.md': 'theirs\n' }), { timeout: 2000 })
  })
})

describe('this device’s own changes coming back on the feed before their answers', () => {
  it('are nothing to look into', async () => {
    await open({ 'A.md': 'base\n', 'B.md': 'b\n' })
    const heard: unknown[] = []
    S().adapter!.watch!((change) => heard.push(change))
    troubles = [{ match: (method) => method !== 'GET', after: 200, times: 9 }]
    const file = new NodeBlob(['%PDF']) as unknown as Blob
    await S().adapter!.writeBinary('scan.pdf', file)
    await S().adapter!.write('New.md', 'new\n', null)
    await S().adapter!.rename('A.md', 'C.md')
    await S().adapter!.remove('B.md', 'b\n')
    await later(200)
    expect(heard).toEqual([])
  })
})

describe('a note made again elsewhere before the answer to its delete is here', () => {
  it.each([
    ['with nothing unsaved in it', 'base\n'],
    ['with something unsaved in it', 'base\nmine\n'],
  ])('is shown once that answer is: %s', async (_, text) => {
    await open({ 'A.md': 'base\n', 'Z.md': 'z\n' })
    troubles = [{ match: (method) => method === 'DELETE', after: 600 }]
    type('A.md', text)
    const deleting = S().deleteNote('A.md')
    await later(200)
    await elsewhere.save('A.md', 'theirs\n')
    await deleting
    await settled()
    await vi.waitFor(async () => expect(shown()).toEqual(await disk()), { timeout: 2000 })
    expect(shown()).toMatchObject({ 'A.md': 'theirs\n' })
  })
})

describe('a request given up on that the server gets after all, long after', () => {
  /** After this device has looked at the vault again and found nothing new. */
  const late = 3000

  it('has a deleted note taken off the screen', async () => {
    await open({ 'A.md': 'base\n', 'Z.md': 'z\n' })
    troubles = [{ match: (method) => method === 'DELETE', late }]
    await S().deleteNote('A.md')
    await later(late - 200)
    expect(shown()).toEqual({ 'A.md': 'base\n', 'Z.md': 'z\n' })
    await vi.waitFor(() => expect(shown()).toEqual({ 'Z.md': 'z\n' }), { timeout: 3000 })
  }, 15_000)

  it('has a note shown under the name an earlier rename gives it, with a save of it on its way', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: aRename, late }]
    const started = Date.now()
    // Sent again and through; then back to the old name, and typed in.
    await S().renameNote('A.md', 'B.md')
    await S().renameNote('B.md', 'A.md')
    await settled()
    await later(started + late - 300 - Date.now())
    troubles = [{ match: saveOf('A.md'), before: 500, after: 300 }]
    type('A.md', 'base\nmine\n')
    void S().saveNote('A.md')
    await later(1000)
    await settled()
    await vi.waitFor(async () => expect(shown()).toEqual(await disk()), { timeout: 3000 })
    expect(Object.keys(shown())).toContain('B.md')
  }, 15_000)

  it('has a pasted file listed', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: saveOf('scan.pdf'), late }]
    const file = new NodeBlob(['%PDF']) as unknown as Blob
    await expect(S().adapter!.writeBinary('scan.pdf', file)).rejects.toThrow()
    await later(late - 200)
    expect(S().attachments).toEqual([])
    await vi.waitFor(() => expect(S().attachments.map((one) => one.path)).toEqual(['scan.pdf']), { timeout: 3000 })
  }, 15_000)
})

describe('two saves of a note on their way', () => {
  it('make no copy when the first brought back a note deleted elsewhere', async () => {
    await open({ 'A.md': 'base\n' })
    type('A.md', 'base\none\n')
    await elsewhere.remove('A.md')
    await later(200)
    troubles = [{ match: saveOf('A.md'), after: 500 }]
    const first = S().saveNote('A.md')
    await later(100)
    type('A.md', 'base\none\ntwo\n')
    await Promise.all([first, S().saveNote('A.md')])
    await settled()
    expect(await disk()).toEqual({ 'A.md': 'base\none\ntwo\n' })
  })

  it.each([
    ['could not be brought up to date', 0],
    ['could not be brought up to date, nor read', 1],
  ])('show the copy that was written but %s', async (_, unread) => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null // the reader's own changes come back late, or not at all
    const aCopy = (method: string, address: string): boolean => method === 'PUT' && address.includes('conflict')
    troubles = [
      { match: aCopy, after: 400 },
      { match: aCopy, status: 502 },
      { match: (method, address) => method === 'GET' && address.includes('conflict'), status: 502, times: unread },
    ]
    await elsewhere.save('A.md', 'base\ntheirs\n')
    type('A.md', 'base\none\n')
    const first = S().saveNote('A.md')
    await later(200)
    type('A.md', 'base\none\ntwo\n')
    await Promise.all([first, S().saveNote('A.md')])
    await S().saveAll()
    await settled()
    await vi.waitFor(async () => expect(shown()).toEqual(await disk()), { timeout: 6000 })
  }, 15_000)
})

describe('a note renamed elsewhere to the name of one just made here', () => {
  it('shows what was typed in it once that is saved', async () => {
    await open({ 'B.md': 'base\n' })
    troubles = [
      { match: saveOf('C.md'), before: 400 },
      { match: saveOf('C.md'), after: 600 },
    ]
    type('B.md', 'base\nmine\n')
    const making = S().createNote('C.md', 'made here\n')
    await later(100)
    await elsewhere.rename('B.md', 'C.md')
    await making
    await settled()
    await later(800)
    expect((await disk())['C.md']).toBe('base\nmine\n')
    expect(shown()).toEqual(await disk())
  })
})

describe('a copy the reader is typing in', () => {
  it('is not taken back for another refused save that ended up in it', async () => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null
    // As if within one second, which the names of the copies are made from.
    for (const part of ['getMinutes', 'getSeconds'] as const) vi.spyOn(Date.prototype, part).mockReturnValue(7)
    troubles = [
      { match: saveOf('A.md'), after: 300 },
      { match: saveOf('A.md'), before: 300 },
    ]
    type('A.md', 'base\none\n')
    const first = S().saveNote('A.md')
    await later(50)
    const second = S().saveNote('A.md')
    await first
    await elsewhere.remove('A.md')
    type('A.md', 'base\none\ntwo\n')
    await Promise.all([second, S().saveNote('A.md')])
    vi.restoreAllMocks()
    await settled()
    await later(500)
    expect(Object.values(await disk())).toEqual(['base\none\ntwo\n'])
    expect(shown()).toEqual(await disk())
  })
})

describe('a copy the reader was told of', () => {
  it('is not taken back for another refused save that ended up in it', async () => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null
    // As if within one second, which the names of the copies are made from.
    for (const part of ['getMinutes', 'getSeconds'] as const) vi.spyOn(Date.prototype, part).mockReturnValue(7)
    await elsewhere.save('A.md', 'base\ntheirs\n')
    troubles = [{ match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), after: 400 }]
    type('A.md', 'base\nmine\n')
    const first = S().saveNote('A.md')
    await vi.waitFor(() => expect(troubles[0]!.times).toBe(0))
    // The other device's version is on its way; until it is here, the text
    // from before is on the screen and can be saved once more.
    troubles = [{ match: saveOf('A.md'), after: 800 }]
    const second = S().saveNote('A.md')
    await first
    expect(shown()['A.md']).toBe('base\ntheirs\n')
    await elsewhere.remove('A.md')
    await S().applyVaultChange({ type: 'remove', path: 'A.md' })
    await second
    vi.restoreAllMocks()
    await settled()
    await later(500)
    expect(Object.values(await disk())).toEqual(['base\nmine\n'])
    expect(shown()).toEqual(await disk())
  })
})

describe('a save refused after the reader took back what was typed since', () => {
  /** A save of `mine`, refused over `theirs`, with an answer to every step that takes its time. */
  async function refused(): Promise<void> {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null
    await elsewhere.save('A.md', 'base\ntheirs\n')
    troubles = [
      { match: (method, address) => method === 'PUT' && address.includes('conflict'), after: 300 },
      { match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), before: 500 },
    ]
    type('A.md', 'base\nmine\n')
    const saving = S().saveNote('A.md')
    await later(150)
    type('A.md', 'base\nmine\nmore\n')
    type('A.md', 'base\nmine\n')
    void saving
    await vi.waitFor(() => expect([...S().dirty]).toEqual([]), { timeout: 3000 })
  }

  it('is not sent again by the autosave', async () => {
    await refused()
    const again = vi.fn(saveOf('A.md'))
    troubles.push({ match: (method, address) => again(method, address) && false })
    await later(1500)
    await settled()
    expect(again.mock.results.filter((one) => one.value)).toEqual([])
    expect(Object.values(await disk()).sort()).toEqual(['base\nmine\n', 'base\ntheirs\n'])
  })

  it('keeps its copy when the note is typed in before it is sent again', async () => {
    for (const part of ['getMinutes', 'getSeconds'] as const) vi.spyOn(Date.prototype, part).mockReturnValue(7)
    await refused()
    troubles.push({ match: saveOf('A.md'), after: 800 })
    const again = S().saveNote('A.md')
    await vi.waitFor(() => expect(shown()['A.md']).toBe('base\ntheirs\n'), { timeout: 3000 })
    type('A.md', 'base\ntheirs\nafter\n')
    await again
    vi.restoreAllMocks()
    await settled()
    expect(Object.values(await disk()).sort()).toEqual(['base\nmine\n', 'base\ntheirs\nafter\n'])
  })
})

describe('text taken back after a save whose answer was lost', () => {
  it.each([
    ['', 'A.md', async () => {}],
    [' and the note renamed here', 'B.md', () => S().renameNote('A.md', 'B.md')],
    [' and the note renamed elsewhere', 'B.md', () => elsewhere.rename('A.md', 'B.md')],
  ])('is taken out of the vault%s', async (_, name, then) => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: saveOf('A.md'), lose: true }]
    type('A.md', 'base\ntaken back\n')
    await S().saveNote('A.md')
    type('A.md', 'base\n')
    await then()
    await later(500)
    await settled()
    expect(await disk()).toEqual({ [name]: 'base\n' })
    expect(shown()).toEqual(await disk())
  }, 15_000)
})

describe('a note typed in right before it is deleted', () => {
  const aDelete = (method: string): boolean => method === 'DELETE'

  it('is not put back by the autosave', async () => {
    await open({ 'A.md': 'base\n' })
    // Were the file put back, it would have to be deleted once more.
    troubles = [{ match: aDelete, after: 600 }, { match: aDelete, status: 502 }]
    type('A.md', 'base\ntyped\n')
    await S().deleteNote('A.md')
    await later(500)
    expect(await disk()).toEqual({})
    expect(shown()).toEqual({})
  })

  it('is saved when the delete is given up on', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: aDelete, before: 600, status: 502 }]
    type('A.md', 'base\ntyped\n')
    await Promise.all([S().deleteNote('A.md'), later(500)])
    await settled()
    expect(await disk()).toEqual({ 'A.md': 'base\ntyped\n' })
    expect(shown()).toEqual(await disk())
  })
})

describe('a note deleted and made again elsewhere while the feed is down', () => {
  it('is shown again though it holds the same text', async () => {
    await open({ 'A.md': 'base\n', 'B.md': 'other\n' })
    for (const stream of streams) stream.onmessage = null
    await elsewhere.remove('A.md')
    await S().applyVaultChange({ type: 'upsert', path: 'A.md' })
    expect(Object.keys(shown())).toEqual(['B.md'])
    await elsewhere.save('A.md', 'base\n')
    for (const stream of streams) stream.drop()
    await vi.waitFor(async () => expect(shown()).toEqual(await disk()), { timeout: 6000 })
  }, 10_000)
})

describe('a save that lands after the note was taken off the screen', () => {
  it('stays when that was older news of another PC’s', async () => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null
    troubles = [{ match: saveOf('A.md'), before: 200 }, { match: saveOf('A.md'), after: 600 }]
    type('A.md', 'base\nmine\n')
    // Typed on and taken back while the first is on its way: another save waits
    // behind it, with the same text. (The very same save is not sent twice.)
    const again = (): Promise<void> => {
      type('A.md', 'base\nmine\nand more\n')
      void S().saveNote('A.md')
      type('A.md', 'base\nmine\n')
      return S().saveNote('A.md')
    }
    const saves = [S().saveNote('A.md'), later(50).then(again)]
    await saves[0]
    await later(100)
    await S().applyVaultChange({ type: 'remove', path: 'A.md' })
    expect(shown()).toEqual({})
    await Promise.all(saves)
    await later(500)
    expect(await disk()).toEqual({ 'A.md': 'base\nmine\n' })
    expect(shown()).toEqual(await disk())
  })
})

describe('a note changed elsewhere between a save of it and the answer, with the feed down', () => {
  const deleted = (): Promise<unknown> => elsewhere.remove('B.md')
  const saved = (): Promise<unknown> => elsewhere.save('B.md', 'theirs\n')
  // The feed is back, and the vault listed, about a second after it dropped.
  it.each([
    ['made here, deleted there', 'after the listing', deleted, 0],
    ['made here, saved there', 'after the listing', saved, 0],
    ['made here, deleted there', 'during the listing', deleted, 1200],
    ['made here, saved there', 'during the listing', saved, 1200],
    ['typed in here, deleted there', 'after the listing', deleted, 0],
    ['typed in here, deleted there', 'during the listing', deleted, 1200],
    ['typed in here, saved there', 'during the listing', saved, 1200],
  ])('is shown as it is: %s, answered %s', async (how, _, then, listing) => {
    const made = how.startsWith('made')
    await open(made ? { 'A.md': 'base\n' } : { 'A.md': 'base\n', 'B.md': 'base\n' })
    troubles = [
      { match: saveOf('B.md'), after: 1800 },
      { match: (_, address) => address.endsWith('/api/files'), times: made ? 1 : 0 },
      { match: (_, address) => address.endsWith('/api/files'), after: listing },
    ]
    if (!made) type('B.md', 'mine\n')
    const saving = made ? S().createNote('B.md', 'mine\n') : S().saveNote('B.md')
    await later(200)
    for (const stream of streams) stream.onmessage = null
    await then()
    for (const stream of streams) stream.drop()
    await saving
    await vi.waitFor(async () => expect(shown()).toEqual(await disk()), { timeout: 6000 })
    await later(500)
    expect(shown()).toEqual(await disk())
  }, 20_000)
})

describe('news of a name that is waiting for an answer here', () => {
  it('keeps what is typed in a note renamed there to one being deleted here', async () => {
    await open({ 'A.md': 'base\n', 'B.md': 'going\n' })
    useAppStore.setState((s) => ({ settings: { ...s.settings, autosaveDelay: 1500 } }))
    troubles = [{ match: (method) => method === 'DELETE', after: 600 }]
    const deleting = S().deleteNote('B.md')
    await later(100)
    type('A.md', 'base\nmine\n')
    await elsewhere.rename('A.md', 'B.md')
    await deleting
    await settled()
    await later(300)
    expect(await disk()).toEqual({ 'B.md': 'base\nmine\n' })
    expect(shown()).toEqual(await disk())
  })

  it('shows a note made there under the name of one with unsaved text, once that is deleted here', async () => {
    await open({ 'A.md': 'base\n' })
    useAppStore.setState((s) => ({ settings: { ...s.settings, autosaveDelay: 5000 } }))
    type('A.md', 'base\nmine\n')
    await elsewhere.remove('A.md')
    await later(200)
    await elsewhere.save('A.md', 'theirs\n')
    await later(200)
    await S().deleteNote('A.md')
    await later(300)
    expect(await disk()).toEqual({ 'A.md': 'theirs\n' })
    expect(shown()).toEqual(await disk())
  })

  it('shows a note made there that was being read when the one before it was deleted here', async () => {
    await open({ 'A.md': 'base\n' })
    useAppStore.setState((s) => ({ settings: { ...s.settings, autosaveDelay: 5000 } }))
    troubles = [{ match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), after: 500, times: 1 }]
    type('A.md', 'base\nmine\n')
    await elsewhere.remove('A.md')
    await later(200)
    await elsewhere.save('A.md', 'theirs\n')
    await later(200)
    type('A.md', 'base\n')
    await S().saveNote('A.md')
    await later(200)
    await S().deleteNote('A.md')
    await later(800)
    expect(await disk()).toEqual({ 'A.md': 'theirs\n' })
    expect(shown()).toEqual(await disk())
  })

  it('keeps a note deleted there that a save has brought back since', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [
      { match: aRename, before: 600 },
      { match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), after: 600, times: 1 },
    ]
    const renaming = S().renameNote('A.md', 'B.md')
    type('B.md', 'base\nmine\n')
    await elsewhere.remove('A.md')
    await renaming
    await settled()
    await later(1000)
    expect(await disk()).toEqual({ 'A.md': 'base\nmine\n' })
    expect(shown()).toEqual(await disk())
  })
})

describe('a note typed in while an older version of it is being read', () => {
  it('shows the newest once the typed text has gone to a copy', async () => {
    await open({ 'A.md': 'base\n' })
    useAppStore.setState((s) => ({ settings: { ...s.settings, autosaveDelay: 3000 } }))
    troubles = [{ match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), after: 600 }]
    await elsewhere.save('A.md', 'theirs\n')
    await later(200)
    type('A.md', 'base\nmine\n')
    await elsewhere.save('A.md', 'theirs, newer\n')
    await later(800)
    await settled()
    await later(300)
    expect(Object.values(await disk()).sort()).toEqual(['base\nmine\n', 'theirs, newer\n'])
    expect(shown()).toEqual(await disk())
  })
})

describe('a rename the vault refuses after the note has gone on to another name', () => {
  it.each([
    ['made', () => S().createNote('B.md', 'another\n')],
    ['made, and typed in', async () => {
      const made = S().createNote('B.md', 'another\n')
      type('B.md', 'another\nmine\n')
      await made
    }],
  ])('leaves the note %s under the first new name since alone', async (_, make) => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null
    troubles = [{ match: aRename, before: 400 }]
    type('A.md', 'base\ntyped\n')
    const first = S().renameNote('A.md', 'B.md')
    await elsewhere.remove('A.md')
    const second = S().renameNote('B.md', 'C.md')
    const made = make()
    await Promise.all([first, second, made])
    await settled()
    await later(1500)
    const { 'B.md': there, ...rest } = await disk()
    expect(there).toMatch(/^another\n/)
    expect(Object.values(rest)).toEqual(['base\ntyped\n'])
    expect(shown()).toEqual(await disk())
  })
})

describe('a file that could not be taken away again', () => {
  it('is shown, as it is in the vault', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [
      { match: saveOf('A.md'), after: 600 },
      { match: (method) => method === 'DELETE', status: 503, times: 1 },
      { match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), status: 503, times: 1 },
    ]
    for (const stream of streams) stream.onmessage = null
    type('A.md', 'base\nmine\n')
    const saving = S().saveNote('A.md')
    await later(100)
    // Its text goes along with another device's rename, and is there twice.
    await S().applyVaultChange({ type: 'rename', from: 'A.md', to: 'B.md' })
    await saving
    await settled()
    await later(1500)
    expect(shown()).toEqual(await disk())
  })
})

describe('a note made and deleted elsewhere while it is being read', () => {
  it('is gone when the last read says so', async () => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null
    troubles = [
      { match: (method, address) => method === 'GET' && address.endsWith('path=B.md'), after: 300, times: 1 },
      { match: (method, address) => method === 'GET' && address.endsWith('path=B.md'), after: 600 },
    ]
    await elsewhere.save('B.md', 'theirs\n')
    const first = S().applyVaultChange({ type: 'upsert', path: 'B.md' })
    await later(100)
    await elsewhere.remove('B.md')
    await Promise.all([first, S().applyVaultChange({ type: 'upsert', path: 'B.md' })])
    expect(shown()).toEqual({ 'A.md': 'base\n' })
  })
})

describe('a note made and deleted elsewhere while the vault is read again', () => {
  it('is not shown', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [
      { match: (_, address) => address.endsWith('/api/files'), after: 300, times: 1 },
      { match: (_, address) => address.endsWith('/api/bundle'), after: 600, times: 1 },
      { match: (method, address) => method === 'GET' && address.endsWith('path=B.md'), after: 1200 },
    ]
    const reloading = S().reloadVault()
    await later(100)
    await elsewhere.save('B.md', 'theirs\n')
    await later(400)
    await elsewhere.remove('B.md')
    await reloading
    await settled()
    await later(1200)
    expect(shown()).toEqual({ 'A.md': 'base\n' })
  })
})

describe('a note deleted elsewhere while something was typed in it, and taken back', () => {
  it('goes, though the server is away when that is found out', async () => {
    await open({ 'A.md': 'base\n' })
    for (const stream of streams) stream.onmessage = null
    type('A.md', 'base\ntyped\n')
    await elsewhere.remove('A.md')
    await S().applyVaultChange({ type: 'remove', path: 'A.md' })
    // The adapter has found it gone too, and has no more to say of it.
    await expect(S().adapter!.read('A.md')).rejects.toThrow('not found')
    troubles = [{ match: (method, address) => method === 'GET' && address.endsWith('path=A.md'), status: 503, times: 1 }]
    type('A.md', 'base\n')
    await S().saveNote('A.md')
    await settled()
    await vi.waitFor(() => expect(shown()).toEqual({}), { timeout: 6000 })
  }, 10_000)
})

describe('a conflict copy whose newer text reaches the vault after it was given up on', () => {
  it('is shown with it', async () => {
    await open({ 'A.md': 'base\n' })
    const copy = (method: string, address: string): boolean => method === 'PUT' && address.includes('conflict')
    troubles = [
      { match: copy, after: 300, times: 1 },
      { match: copy, late: 3500, times: 1 },
    ]
    await elsewhere.save('A.md', 'theirs\n')
    type('A.md', 'base\nmine\n')
    const saving = S().saveNote('A.md')
    await later(150)
    type('A.md', 'base\nmine\nmore\n')
    await Promise.all([saving, S().saveNote('A.md')])
    await later(4500)
    expect(shown()).toEqual(await disk())
  }, 10_000)
})

describe('a save made while the vault is being listed', () => {
  it('is not taken for another device’s', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [{ match: (_, address) => address.endsWith('/api/files'), after: 1200 }]
    for (const stream of streams) stream.drop()
    await later(1200)
    type('A.md', 'base\n0\n')
    await S().saveNote('A.md')
    for (let n = 1; n < 15; n += 1) {
      type('A.md', `base\n${n}\n`)
      await later(100)
    }
    await settled()
    expect(S().toasts.map((toast) => toast.message)).toEqual([])
  }, 10_000)
})

describe('a reload that lists the vault and cannot read it', () => {
  it('still has what changed shown later', async () => {
    await open({ 'A.md': 'base\n', 'B.md': 'going\n' })
    for (const stream of streams) stream.onmessage = null
    await elsewhere.save('A.md', 'base\ntheirs\n')
    await elsewhere.save('scan.pdf', '%PDF')
    await elsewhere.remove('B.md')
    troubles = [{ match: (_, address) => address.endsWith('/api/bundle'), status: 502 }]
    await S().openVault(S().adapter!).catch(() => {})
    await vi.waitFor(
      () => {
        expect(shown()).toEqual({ 'A.md': 'base\ntheirs\n' })
        expect(S().attachments.map((one) => one.path)).toEqual(['scan.pdf'])
      },
      { timeout: 8000 },
    )
  }, 15_000)
})

describe('a note read while the vault is listed again, and then not read', () => {
  it.each([
    ['before', 400, 900],
    ['after', 900, 400],
  ])('goes when it is renamed elsewhere, its text there %s the reload failed', async (_, read, bundle) => {
    await open({ 'A.md': 'base\n' })
    troubles = [
      { match: (method, address) => method === 'GET' && address.endsWith('path=C.md'), after: read },
      { match: (_method, address) => address.endsWith('/api/bundle'), after: bundle, lose: true },
    ]
    await elsewhere.save('C.md', 'theirs\n')
    await vi.waitFor(() => expect(troubles[0]!.times).toBe(0))
    const reload = S().openVault(S().adapter!).catch(() => {})
    await vi.waitFor(() => expect(troubles[1]!.times).toBe(0))
    goOffline()
    await reload
    await vi.waitFor(() => expect(Object.keys(shown())).toEqual(['A.md', 'C.md']))
    await elsewhere.rename('C.md', 'D.md')
    await elsewhere.save('D.md', 'theirs, and more\n')
    offline = false
    await vi.waitFor(() => expect(shown()).toEqual({ 'A.md': 'base\n', 'D.md': 'theirs, and more\n' }), { timeout: 8000 })
  }, 15_000)
})

describe('a note deleted and made again with the same text while a listing is on its way', () => {
  it('stays, whatever the listing says', async () => {
    await open({ 'A.md': 'base\n', 'B.md': 'same\n' })
    goOffline()
    await later(50)
    // Taken between the two, and here after both.
    troubles = [{ match: (_, address) => address.endsWith('/api/files'), after: 1200 }]
    offline = false
    await elsewhere.remove('B.md')
    await vi.waitFor(() => expect(troubles[0]!.times).toBe(0), { timeout: 8000 })
    await later(300)
    await elsewhere.save('B.md', 'newer\n')
    await vi.waitFor(() => expect(shown()['B.md']).toBe('newer\n'))
    await elsewhere.save('B.md', 'same\n')
    await vi.waitFor(() => expect(shown()['B.md']).toBe('same\n'))
    await later(1200)
    expect(shown()).toEqual({ 'A.md': 'base\n', 'B.md': 'same\n' })
  }, 15_000)
})

describe('a rename refused after another note was given the old name', () => {
  it.each([
    ['typed in since', 'base\ntyped\n'],
    ['as it was', 'base\n'],
  ])('does not put the text, %s, over the note that took the new one', async (_, text) => {
    await open({ 'A.md': 'base\n', 'B.md': 'other\n' })
    await S().createNote('F.md', 'made here\n')
    await settled()
    troubles = [{ match: aRename, before: 900 }]
    const renaming = [S().renameNote('A.md', 'C.md'), S().renameNote('B.md', 'A.md')]
    type('C.md', text)
    await elsewhere.rename('F.md', 'C.md')
    await Promise.all(renaming)
    await settled()
    await later(500)
    const texts = Object.values(await disk())
    expect(texts).toContain('made here\n')
    expect(texts).toContain(text)
    await vi.waitFor(async () => expect(shown()).toEqual(await disk()), { timeout: 5000 })
  }, 15_000)
})

describe('a rename refused after another note was given the old name, with no edit on its way', () => {
  it('leaves nothing unsaved', async () => {
    await open({ 'A.md': 'base\n', 'B.md': 'other\n' })
    for (const stream of streams) stream.onmessage = null
    await elsewhere.save('C.md', 'theirs\n')
    troubles = [{ match: aRename, before: 300 }]
    await Promise.all([S().renameNote('A.md', 'C.md'), S().renameNote('B.md', 'A.md')])
    await settled()
    await later(300)
    expect(await disk()).toEqual({ 'A.md': 'base\n', 'B.md': 'other\n', 'C.md': 'theirs\n' })
    expect(shown()).toEqual(await disk())
  }, 15_000)
})

describe('a note with a save on its way behind one that fails', () => {
  it('stays marked as saving when only the first has failed', async () => {
    await open({ 'A.md': 'base\n' })
    troubles = [
      { match: saveOf('A.md'), before: 200, status: 502 },
      { match: saveOf('A.md'), after: 600 },
    ]
    type('A.md', 'base\none\n')
    const first = S().saveNote('A.md')
    type('A.md', 'base\none\ntwo\n')
    const second = S().saveNote('A.md')
    await first
    expect([...S().saving]).toEqual(['A.md'])
    await second
    expect([...S().saving]).toEqual([])
  })
})
