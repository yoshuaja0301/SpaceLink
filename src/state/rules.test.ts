/// <reference types="node" />
/**
 * What somebody may do is changed while they have the vault open: the real
 * server with a keys file, the real adapter, and the store. The stream is a
 * stand-in, opened by hand, as jsdom has none; the server ends the real one
 * when the rules change, and the device asks as it comes back.
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { createSyncServer } from '../../server/index.mjs'
import { isDenied } from '../core/vault/access'
import { createRemoteVault } from '../core/vault/remoteVault'
import { documentAt, dropUnsavedDocument, openDocument, setDocumentText, unsavedDocuments } from './documents'
import { dropUnsaved, moveUnsaved, taskFolder, useAppStore } from './store'

const PRISTINE = useAppStore.getState()
const KEY = `slk_${'k'.repeat(43)}`
const store = () => useAppStore.getState()
const text = (path: string): string | undefined => store().notes.get(path)?.content
const toasts = (): string[] => store().toasts.map((toast) => toast.message)

const FILES: Record<string, string> = {
  'Home.md': '# Home\n\nSee [[Plan]] and [[Diary]].\n',
  'Work/Plan.md': '# Plan\n\nBack to [[Home]].\n',
  'Work/Other.md': '# Other\n\n[[Home]]\n',
  'Work/board.canvas': '{}\n',
  'Private/Diary.md': '# Diary\n',
}

let root: string
let folder: string
let listener: Server
let sync: { handle(request: unknown, response: unknown): Promise<void>; closeHistory(): Promise<void> }
let origin: string
let streams: { onopen: (() => void) | null }[]
let puts: string[]

async function rules(levels: Record<string, string>): Promise<void> {
  const access = Object.entries(levels).map(([folder, access]) => ({ folder, access }))
  const hash = createHash('sha256').update(KEY).digest('hex')
  const keys = [{ id: 'ann', kind: 'person', name: 'Ann', hash, vault: folder, access, createdAt: 1782200000000 }]
  await writeFile(join(root, 'keys.json'), JSON.stringify({ version: 1, keys }), { mode: 0o600 })
}
/** The stream comes back, as it does after the server ended it over other rules. */
async function reconnect(): Promise<void> {
  const before = store().accessEpoch
  streams.at(-1)!.onopen!()
  await vi.waitFor(() => expect(store().accessEpoch).toBeGreaterThan(before), 3000)
  // And the listing that is compared after it.
  await new Promise((done) => setTimeout(done, 150))
}
const change = async (levels: Record<string, string>): Promise<void> => {
  await rules(levels)
  await reconnect()
}
const disk = (path: string): Promise<string> => readFile(join(folder, path), 'utf8')
const names = async (): Promise<string[]> =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .filter((path) => !path.startsWith('.spacelink'))
    .sort()

async function open(levels: Record<string, string>): Promise<void> {
  await rules(levels)
  const failure = await store().openVault(await createRemoteVault({ url: origin, token: KEY }))
  if (failure) throw failure
  puts = []
}

const realFetch = globalThis.fetch
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'spacelink-rules-'))
  folder = join(root, 'vault')
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), content)
  }
  await rules({ '': 'write' })
  sync = createSyncServer({ vault: folder, token: 't'.repeat(43), keysFile: join(root, 'keys.json'), distDir: join(root, 'no') })
  listener = createServer((request, response) => void sync.handle(request, response))
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', () => done()))
  const address = listener.address()
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  streams = []
  ;(globalThis as { EventSource?: unknown }).EventSource = class extends EventTarget {
    onopen: (() => void) | null = null
    onmessage = null
    onerror = null
    constructor() {
      super()
      streams.push(this)
    }
    close(): void {}
  }
  puts = []
  globalThis.fetch = (input, init) => {
    if (init?.method && init.method !== 'GET') puts.push(`${init.method} ${decodeURIComponent(String(input).slice(origin.length))}`)
    return realFetch(input, init)
  }
  useAppStore.setState({ ...PRISTINE, toasts: [], dirty: new Set(), saving: new Set(), notes: new Map(), attachments: [] }, true)
})
afterEach(async () => {
  for (const path of [...store().dirty]) await dropUnsaved(path)
  globalThis.fetch = realFetch
  delete (globalThis as { EventSource?: unknown }).EventSource
  localStorage.clear()
  listener.closeAllConnections()
  await new Promise<void>((done) => listener.close(() => done()))
  await sync.closeHistory()
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('a right that is taken away while somebody types', () => {
  it('keeps the text, unsaved, says so, and sends nothing until the right is back', async () => {
    await open({ '': 'write' })
    store().openPath('Work/Plan.md')
    await rules({ '': 'write', Work: 'read' })
    store().setNoteContent('Work/Plan.md', '# Plan\n\nmine\n', { typed: true })
    // The device does not know yet: the server refuses it, and that tells.
    await store().saveNote('Work/Plan.md')
    await vi.waitFor(() => expect(isDenied(store().adapter, 'Work/Plan.md')).toBe(true))
    expect(puts).toHaveLength(1)

    await store().saveNote('Work/Plan.md')
    await store().saveAll()
    expect(puts).toHaveLength(1)
    expect(text('Work/Plan.md')).toBe('# Plan\n\nmine\n')
    expect(store().dirty.has('Work/Plan.md')).toBe(true)
    expect(await disk('Work/Plan.md')).toBe(FILES['Work/Plan.md'])
    // The bar above the note says it; no toast, and nobody was signed out.
    expect(toasts()).toEqual([])

    await change({ '': 'write' })
    await vi.waitFor(async () => expect(await disk('Work/Plan.md')).toBe('# Plan\n\nmine\n'))
    await vi.waitFor(() => expect(store().dirty.size).toBe(0))
  })

  it('says it once in a toast for a note that is not on the screen', async () => {
    await open({ '': 'write' })
    store().openPath('Home.md')
    store().setNoteContent('Work/Plan.md', 'mine', { typed: true })
    await change({ '': 'write', Work: 'read' })
    await change({ '': 'write', Work: 'read', Private: 'read' })
    const said = toasts().filter((one) => one.includes('"Plan"'))
    expect(said).toEqual(['You are not allowed to change "Plan" any more. Your changes are not saved. Open it to keep them elsewhere.'])
    expect(text('Work/Plan.md')).toBe('mine')
  })

  it('keeps the text of a note that is hidden now, and tries once each time the server is back', async () => {
    await open({ '': 'write' })
    store().openPath('Private/Diary.md')
    store().setNoteContent('Private/Diary.md', 'dear diary', { typed: true })
    await rules({ '': 'write', Private: 'none' })
    streams[0]!.onopen!()
    // The server names no hidden folder: only its refusal tells.
    await vi.waitFor(() => expect(isDenied(store().adapter, 'Private/Diary.md')).toBe(true), 3000)
    expect(text('Private/Diary.md')).toBe('dear diary')
    const sent = puts.length
    await store().saveAll()
    expect(puts).toHaveLength(sent)
    expect(await disk('Private/Diary.md')).toBe(FILES['Private/Diary.md'])
    // Gone from the vault, as far as this device was told; the bar says the rest.
    expect(toasts()).toEqual(['"Diary" also changed elsewhere. Your unsaved version is still here.'])
    expect(store().panes[0]!.tabs.some((tab) => tab.path === 'Private/Diary.md')).toBe(true)
  })

  it('makes another note of it, and shows what the vault has in the first', async () => {
    await open({ '': 'write' })
    store().openPath('Work/Plan.md')
    store().setNoteContent('Work/Plan.md', 'mine', { typed: true })
    await change({ '': 'write', Work: 'read' })
    // Not where it is not allowed either: the text is where it was.
    expect(await moveUnsaved('Work/Plan.md', 'Work/Mine.md')).toBeNull()
    expect(toasts()).toContain('You are not allowed to make notes in "Work".')
    expect(text('Work/Plan.md')).toBe('mine')

    expect(await moveUnsaved('Work/Plan.md', 'Mine.md')).toBe('Mine.md')
    expect(await disk('Mine.md')).toBe('mine')
    expect(text('Work/Plan.md')).toBe(FILES['Work/Plan.md'])
    expect(store().dirty.size).toBe(0)
    expect(store().activeNote()?.path).toBe('Mine.md')
  })

  it('leaves no name of a hidden note among the recent files', async () => {
    await open({ '': 'write' })
    for (const path of ['Private/Diary.md', 'Home.md']) store().openPath(path)
    expect(store().recent).toContain('Private/Diary.md')
    // It is not told of a folder that is hidden: the notes in it are gone.
    await rules({ '': 'write', Private: 'none' })
    streams.at(-1)!.onopen!()
    await vi.waitFor(() => expect(store().notes.has('Private/Diary.md')).toBe(false), 3000)
    expect(store().recent).toEqual(['Home.md'])
  })

  it('takes the table of a folder that is hidden now off the screen, and no other', async () => {
    await open({ '': 'write' })
    for (const folder of ['Private', 'Work', '']) store().openTable(folder)
    await rules({ '': 'write', Private: 'none' })
    streams.at(-1)!.onopen!()
    const folders = () => store().panes[0]!.tabs.filter(({ kind }) => kind === 'table').map(({ path }) => path)
    await vi.waitFor(() => expect(folders()).toEqual(['Work', '']), 3000)
  })

  it('takes a hidden note off the screen once its text is given up', async () => {
    await open({ '': 'write' })
    store().openPath('Private/Diary.md')
    store().setNoteContent('Private/Diary.md', 'dear diary', { typed: true })
    await rules({ '': 'write', Private: 'none' })
    streams[0]!.onopen!()
    await vi.waitFor(() => expect(isDenied(store().adapter, 'Private/Diary.md')).toBe(true), 3000)
    await dropUnsaved('Private/Diary.md')
    expect(store().notes.has('Private/Diary.md')).toBe(false)
    expect(store().dirty.size).toBe(0)
  })

  it('does the same for a canvas', async () => {
    await open({ '': 'write' })
    const close = openDocument('Work/board.canvas')
    await vi.waitFor(() => expect(documentAt('Work/board.canvas')?.status).toBe('ready'))
    setDocumentText('Work/board.canvas', '{"nodes":[]}\n')
    await change({ '': 'write', Work: 'read' })
    expect(documentAt('Work/board.canvas')).toMatchObject({ readOnly: true, text: '{"nodes":[]}\n' })
    expect(unsavedDocuments()).toHaveLength(1)
    await store().saveAll()
    expect(puts.filter((one) => one.includes('board'))).toEqual([])
    await dropUnsavedDocument('Work/board.canvas')
    expect(documentAt('Work/board.canvas')?.text).toBe('{}\n')
    expect(unsavedDocuments()).toHaveLength(0)
    close()
  })
})

describe('what a reader may only read, or not see', () => {
  const READER = { '': 'write', Work: 'read', Private: 'none' }

  it('has no hidden note, and refuses every change of one that is only to be read', async () => {
    await open(READER)
    expect([...store().notes.keys()].sort()).toEqual(['Home.md', 'Work/Other.md', 'Work/Plan.md'])
    store().setNoteContent('Work/Plan.md', 'x')
    store().editNotes(new Map([['Work/Plan.md', 'x']]))
    await store().deleteNote('Work/Plan.md')
    await store().deleteFile('Work/board.canvas')
    expect(await store().renameNote('Work/Plan.md', 'Plan.md')).toBe(false)
    expect(await store().renameNote('Home.md', 'Work/Home.md')).toBe(false)
    expect(await store().renameFile('Work/board.canvas', 'board.canvas')).toBe(false)
    expect(await store().changeNote('Work/Plan.md', () => 'x')).toBe('failed')
    expect(text('Work/Plan.md')).toBe(FILES['Work/Plan.md'])
    expect(store().dirty.size).toBe(0)
    expect(puts).toEqual([])
    expect(toasts()).toEqual([
      'You can read this note but not change it.',
      'You are not allowed to delete "Plan".',
      'You are not allowed to delete "board".',
      'You are not allowed to rename "Plan".',
      'You are not allowed to make notes in "Work".',
      'You are not allowed to rename "board.canvas".',
      'Could not change "Plan". You can read it but not change it.',
    ])
  })

  it('says why a daily note, a missing link and a task are not made, and makes nothing', async () => {
    await open(READER)
    store().updateSettings({ dailyNoteFolder: 'Work' })
    const before = await names()
    await store().openDailyNote()
    expect(toasts()).toEqual(['You are not allowed to make notes in "Work".'])
    useAppStore.setState({ toasts: [] })
    await store().openLink('Nowhere', 'Work/Plan.md')
    expect(toasts()).toEqual(['You are not allowed to make notes in "Work".'])
    await change({ '': 'read', Work: 'write' })
    useAppStore.setState({ toasts: [] })
    expect(await store().createTask({ title: 'Buy' })).toBeNull()
    expect(toasts()).toEqual([`You are not allowed to make notes in "${taskFolder(store().notes)}".`])
    expect(await names()).toEqual(before)
    expect(store().dirty.size).toBe(0)
  })

  it('renames, and says how many notes still link to the old name', async () => {
    await open(READER)
    expect(await store().renameNote('Home.md', 'Start.md')).toBe(true)
    expect(toasts()).toEqual(['2 notes you are not allowed to change still link to Home.'])
    expect(await disk('Work/Plan.md')).toBe(FILES['Work/Plan.md'])
    expect(text('Work/Plan.md')).toBe(FILES['Work/Plan.md'])
    expect(store().dirty.size).toBe(0)
  })

  it('counts the links it did change apart from those it could not', async () => {
    await writeFile(join(folder, 'Extra.md'), '[[Home]]\n')
    await open(READER)
    expect(await store().renameNote('Home.md', 'Start.md')).toBe(true)
    expect(toasts()).toEqual(['Updated 1 link to Start. 2 notes you are not allowed to change still link to Home.'])
    await vi.waitFor(async () => expect(await disk('Extra.md')).toBe('[[Start]]\n'))
  })

  it('takes a folder off the screen when it is hidden, and brings it when it is shown', async () => {
    await open({ '': 'write' })
    await rules(READER)
    streams[0]!.onopen!()
    await vi.waitFor(() => expect(store().notes.has('Private/Diary.md')).toBe(false), 3000)
    await rules({ '': 'write' })
    streams[0]!.onopen!()
    await vi.waitFor(() => expect(text('Private/Diary.md')).toBe(FILES['Private/Diary.md']), 3000)
    expect((await stat(join(folder, 'Private/Diary.md'))).size).toBeGreaterThan(0)
  })

  it('keeps the text of a note made where the server alone knows that it may not be', async () => {
    await open(READER)
    // The server names no hidden folder, so the device cannot say it beforehand.
    await store().createNote('Private/New.md', 'hello')
    expect(text('Private/New.md')).toBe('hello')
    expect(store().dirty.has('Private/New.md')).toBe(true)
    expect(isDenied(store().adapter, 'Private/New.md')).toBe(true)
    expect(await names()).not.toContain('Private/New.md')
    // The name of the refused one is no rule for the notes beside it.
    expect(isDenied(store().adapter, 'Home.md')).toBe(false)
  })

  it('keeps none that nobody typed, and says once that it was not made', async () => {
    await open(READER)
    expect(await store().createNote('Private/New.md', 'made up', { typed: false })).toBeNull()
    expect(toasts()).toEqual(['You are not allowed to make "New.md".'])
    expect(text('Private/New.md')).toBeUndefined()
    expect(store().dirty.size).toBe(0)
  })

  it('leaves a note that could not be moved into a hidden folder free to be changed', async () => {
    await open(READER)
    expect(await store().renameNote('Home.md', 'Private/Home.md')).toBe(false)
    expect(toasts().join()).toContain('You are not allowed to change "Private/Home.md".')
    expect(isDenied(store().adapter, 'Home.md')).toBe(false)
    store().setNoteContent('Home.md', '# Home again\n', { typed: true })
    await store().saveNote('Home.md')
    expect(await disk('Home.md')).toBe('# Home again\n')
  })

  it('keeps what is typed in a field as the right goes', async () => {
    await open(READER)
    store().setNoteContent('Work/Plan.md', 'typed', { typed: true })
    expect(text('Work/Plan.md')).toBe('typed')
    expect(store().dirty.has('Work/Plan.md')).toBe(true)
    await store().saveNote('Work/Plan.md')
    expect(puts).toEqual([])
  })
})
