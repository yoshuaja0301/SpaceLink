/// <reference types="node" />
/**
 * Tests for what the store does for tasks: making one, following a rename in
 * `needs` and `part_of`, and never at the cost of what an AI app writes in the
 * same moment. That last part runs against a real sync server.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// @ts-expect-error — plain JavaScript, typed by JSDoc rather than declarations
import { createSyncServer } from '../../server/index.mjs'

import type { Actor, NotePath, VaultAdapter } from '../types'
import { boardOf, edits, readTask, readTasks } from '../core/tasks'
import { createMemoryVault } from '../core/vault/memoryVault'
import { createRemoteVault } from '../core/vault/remoteVault'
import { linkResolver, personName, useAppStore } from './store'

const PRISTINE = useAppStore.getState()

beforeEach(() => {
  useAppStore.setState(
    { ...PRISTINE, notes: new Map(), attachments: [], dirty: new Set(), saving: new Set(), recent: [], starred: [], toasts: [] },
    true,
  )
  vi.useRealTimers()
  localStorage.clear()
})

const store = (): typeof PRISTINE => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const text = (path: NotePath): string | undefined => store().notes.get(path)?.content

const task = (properties: string, body = ''): string => `---\ntype: task\n${properties}\n---\n${body}`

async function open(files: Record<NotePath, string>, options: { writable?: boolean } = {}): Promise<VaultAdapter> {
  const adapter = createMemoryVault(files, { name: 'Test vault', ...options })
  await store().openVault(adapter)
  return adapter
}

describe('renaming a note that a task needs', () => {
  it('moves needs and part_of along, on the screen and in the vault', async () => {
    const adapter = await open({
      'T/Buy.md': task('status: todo'),
      'T/Move.md': task('needs:\n  - "[[Buy]]" # first\npart_of: "[[T/Buy]]"', 'See [[Buy]].\n'),
      'Plain.md': '---\nneeds: "[[Buy]]"\n---\nNot a task: [[Buy]]\n',
    })
    expect(await store().renameNote('T/Buy.md', 'T/Buy it.md')).toBe(true)
    const wanted = task('needs:\n  - "[[Buy it]]" # first\npart_of: "[[T/Buy it]]"', 'See [[Buy it]].\n')
    expect(text('T/Move.md')).toBe(wanted)
    expect(await adapter.read('T/Move.md')).toBe(wanted)
    // Those in the properties of other notes are links like any.
    expect(await adapter.read('Plain.md')).toBe('---\nneeds: "[[Buy it]]"\n---\nNot a task: [[Buy it]]\n')
    expect(store().dirty.size).toBe(0)
    expect(toasts()).toEqual(['Updated 2 links to Buy it'])

    const { notes, index } = store()
    const card = boardOf(readTasks(notes), Date.now(), linkResolver(index)).byPath.get('T/Move.md')
    expect(card).toMatchObject({ lostNeeds: [], blockedBy: [{ path: 'T/Buy it.md' }] })
  })

  it('keeps the links of a task that is moved itself', async () => {
    const adapter = await open({
      'T/A.md': task('needs: "[[B]]"\npart_of: "[[A]]"', 'With [[B]].\n'),
      'T/B.md': task('status: todo'),
      'B.md': 'another\n',
    })
    await store().renameNote('T/A.md', 'Later/D.md')
    const wanted = task('needs: "[[T/B]]"\npart_of: "[[D]]"', 'With [[T/B]].\n')
    expect(text('Later/D.md')).toBe(wanted)
    expect(await adapter.read('Later/D.md')).toBe(wanted)
    expect(await adapter.exists('T/A.md')).toBe(false)
  })

  it('takes what is typed in the task and not saved yet along', async () => {
    const adapter = await open({ 'Buy.md': task('status: todo'), 'Move.md': task('needs: "[[Buy]]"', 'Text\n') })
    store().setNoteContent('Move.md', task('needs: "[[Buy]]"', 'Text\ntyped\n'))
    await store().renameNote('Buy.md', 'Pay.md')
    expect(await adapter.read('Move.md')).toBe(task('needs: "[[Pay]]"', 'Text\ntyped\n'))
    expect(store().dirty.size).toBe(0)
  })

  it('changes no task when the vault refuses the new name', async () => {
    const adapter = await open({ 'Buy.md': task('status: todo'), 'Move.md': task('needs: "[[Buy]]"') })
    adapter.rename = () => Promise.reject(new Error('taken'))
    expect(await store().renameNote('Buy.md', 'Pay.md')).toBe(false)
    expect(text('Move.md')).toBe(task('needs: "[[Buy]]"'))
    expect(await adapter.read('Move.md')).toBe(task('needs: "[[Buy]]"'))
    expect(store().dirty.size).toBe(0)
  })

  it('finds a task that is renamed itself while the first rename is on its way', async () => {
    const adapter = await open({ 'Buy.md': task('status: todo'), 'Move.md': task('needs: "[[Buy]]"') })
    const rename = adapter.rename.bind(adapter)
    let go = (): void => {}
    const held = new Promise<void>((resolve) => (go = resolve))
    adapter.rename = async (from, to) => {
      if (from === 'Buy.md') await held
      await rename(from, to)
    }
    const first = store().renameNote('Buy.md', 'Pay.md')
    const second = store().renameNote('Move.md', 'Go.md')
    go()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(await adapter.read('Go.md')).toBe(task('needs: "[[Pay]]"'))
    expect(text('Go.md')).toBe(task('needs: "[[Pay]]"'))
  })

  it('and one that gets its old name back, as the vault refused the new one', async () => {
    const adapter = await open({ 'Buy.md': task('status: todo'), 'Move.md': task('needs: "[[Buy]]"') })
    const rename = adapter.rename.bind(adapter)
    let go = (): void => {}
    const held = new Promise<void>((resolve) => (go = resolve))
    adapter.rename = async (from, to) => {
      await held
      if (from === 'Move.md') throw new Error('taken')
      await rename(from, to)
    }
    const both = [store().renameNote('Buy.md', 'Pay.md'), store().renameNote('Move.md', 'Go.md')]
    go()
    expect(await Promise.all(both)).toEqual([true, false])
    expect(await adapter.read('Move.md')).toBe(task('needs: "[[Pay]]"'))
    expect(text('Move.md')).toBe(task('needs: "[[Pay]]"'))
    expect(await adapter.exists('Go.md')).toBe(false)
  })

  it('is done later when the vault goes away between the two', async () => {
    const adapter = await open({ 'Buy.md': task('status: todo'), 'Move.md': task('needs: "[[Buy]]"') })
    const write = adapter.write.bind(adapter)
    adapter.write = () => Promise.reject(new Error('Could not reach http://pc.'))
    await store().renameNote('Buy.md', 'Pay.md')
    expect(store().dirty.has('Move.md')).toBe(true)
    adapter.write = write
    await store().saveAll()
    expect(await adapter.read('Move.md')).toBe(task('needs: "[[Pay]]"'))
    expect(store().dirty.size).toBe(0)
  })
})

describe('createTask', () => {
  it('makes a task that is on the board when it answers', async () => {
    const adapter = await open({ 'AI/Tasks/Old.md': task('status: done') })
    const made = await store().createTask({ title: 'Sort: the photos?', owner: 'Claude', description: 'All of them.' })
    expect(made).toBe('AI/Tasks/Sort the photos.md')
    expect(readTask(store().notes.get(made!)!)).toMatchObject({
      title: 'Sort: the photos?',
      status: 'todo',
      owner: 'Claude',
      by: 'User',
    })
    expect(await adapter.read(made!)).toBe(text(made!))
    expect(store().dirty.size).toBe(0)
    expect(toasts()).toEqual([])
  })

  it('takes the next free name, here and in the vault, and writes over nothing', async () => {
    const adapter = await open({ 'Memory/Tasks/sort.md': task('status: done') })
    await adapter.write('Memory/Tasks/Sort 2.md', 'unheard of')
    expect(await store().createTask({ title: 'Sort' })).toBe('Memory/Tasks/Sort 3.md')
    expect(await adapter.read('Memory/Tasks/Sort 2.md')).toBe('unheard of')
  })

  it('shows a task that was made and cannot be read back', async () => {
    const adapter = await open({})
    adapter.read = () => Promise.reject(new Error('Could not reach http://pc.'))
    const made = await store().createTask({ title: 'Sort' })
    expect(readTask(store().notes.get(made!)!)?.title).toBe('Sort')
    expect(store().dirty.size).toBe(0)
  })

  it('answers null and says why when it was not made', async () => {
    await open({}, { writable: false })
    expect(await store().createTask({ title: 'Sort' })).toBeNull()
    expect(toasts()).toEqual(['The Test vault vault is read-only, so "Sort" was not made'])

    const adapter = await open({})
    adapter.write = () => Promise.reject(new Error('Could not reach http://pc.'))
    expect(await store().createTask({ title: 'Sort' })).toBeNull()
    expect(toasts().at(-1)).toBe('Could not write Memory/Tasks/Sort.md: Could not reach http://pc.')
    expect(store().notes.size).toBe(0)
  })
})

describe('on a real sync server', () => {
  const TOKEN = 'c'.repeat(43)
  let vault: string
  let listener: Server
  let origin: string
  let stopWatching: AbortController
  let stopServing: () => Promise<void>

  beforeAll(async () => {
    vault = await mkdtemp(join(tmpdir(), 'spacelink-tasks-'))
    const sync = createSyncServer({ vault, token: TOKEN, distDir: join(vault, '__no_dist__') })
    listener = createServer((request, response) => void sync.handle(request, response))
    stopServing = () => sync.stopServing(listener)
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', () => resolve()))
    const address = listener.address()
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
    stopWatching = new AbortController()
    void sync.startWatching(stopWatching.signal)
  })

  afterAll(async () => {
    stopWatching.abort()
    await stopServing()
    await rm(vault, { recursive: true, force: true })
  })

  const TASKS = 'Memory/Tasks'
  const claimed = 'status: doing\nclaimed_by: Claude\nclaimed_until: 2099-01-01T00:00:00Z\nclaim: c3fa21b9e\n'

  beforeEach(async () => {
    for (const name of await readdir(vault)) await rm(join(vault, name), { recursive: true, force: true })
    await mkdir(join(vault, TASKS), { recursive: true })
    await writeFile(join(vault, TASKS, 'Buy.md'), task('status: todo'))
    await writeFile(join(vault, TASKS, 'Move.md'), task('needs: "[[Buy]]"', 'Text\n'))
  })

  const onDisk = async (): Promise<string[]> => (await readdir(join(vault, TASKS))).sort()
  const read = (name: string): Promise<string> => readFile(join(vault, TASKS, name), 'utf8')

  /** The vault, with `meanwhile` done by an AI app once a rename has been made and before it is answered here. */
  async function openWith(meanwhile: () => Promise<void>): Promise<void> {
    const adapter = await createRemoteVault({ url: origin, token: TOKEN })
    const rename = adapter.rename.bind(adapter)
    adapter.rename = async (from, to) => {
      await rename(from, to)
      await meanwhile()
    }
    await store().openVault(adapter)
  }

  it('keeps the claim an AI makes while a note its task needs is renamed, without a conflict copy', async () => {
    await openWith(() => writeFile(join(vault, TASKS, 'Move.md'), task(`${claimed}needs: "[[Buy]]"`, 'Text\n')))
    await store().renameNote(`${TASKS}/Buy.md`, `${TASKS}/Pay.md`)
    expect(await onDisk()).toEqual(['Move.md', 'Pay.md'])
    expect(await read('Move.md')).toBe(task(`${claimed}needs: "[[Pay]]"`, 'Text\n'))
    expect(text(`${TASKS}/Move.md`)).toBe(task(`${claimed}needs: "[[Pay]]"`, 'Text\n'))
  })

  it('and the claim on the very task that is moved', async () => {
    await openWith(() => writeFile(join(vault, 'Later.md'), task(`${claimed}needs: "[[Buy]]"\npart_of: "[[Move]]"`, 'Text\n')))
    await writeFile(join(vault, TASKS, 'Move.md'), task('needs: "[[Buy]]"\npart_of: "[[Move]]"', 'Text\n'))
    await store().reloadVault()
    await store().renameNote(`${TASKS}/Move.md`, 'Later.md')
    expect((await readdir(vault)).filter((name) => name.endsWith('.md'))).toEqual(['Later.md'])
    expect(await readFile(join(vault, 'Later.md'), 'utf8')).toBe(
      task(`${claimed}needs: "[[Buy]]"\npart_of: "[[Later]]"`, 'Text\n'),
    )
  })

  it('makes two tasks of one title from two devices, and no conflict copy', async () => {
    await store().openVault(await createRemoteVault({ url: origin, token: TOKEN }))
    await writeFile(join(vault, TASKS, 'Sort.md'), 'theirs')
    expect(await store().createTask({ title: 'Sort' })).toBe(`${TASKS}/Sort 2.md`)
    expect(await onDisk()).toEqual(['Buy.md', 'Move.md', 'Sort 2.md', 'Sort.md'])
    expect(await read('Sort.md')).toBe('theirs')
  })

  it('keeps a task whose answer got lost, instead of making it twice', async () => {
    await store().openVault(await createRemoteVault({ url: origin, token: TOKEN }))
    const realFetch = globalThis.fetch
    let lost = 0
    globalThis.fetch = async (input, init) => {
      const answer = await realFetch(input, init)
      if (init?.method !== 'PUT' || (lost += 1) > 1) return answer
      throw new TypeError('connection reset')
    }
    try {
      expect(await store().createTask({ title: 'Sort' })).toBe(`${TASKS}/Sort.md`)
    } finally {
      globalThis.fetch = realFetch
    }
    expect(lost).toBe(1)
    expect(await onDisk()).toEqual(['Buy.md', 'Move.md', 'Sort.md'])
    expect(store().notes.has(`${TASKS}/Sort.md`)).toBe(true)
  })

  it('refuses to take what an AI has taken since the board was drawn', async () => {
    await writeFile(join(vault, TASKS, 'Move.md'), task('status: todo', '# Move\n'))
    await store().openVault(await createRemoteVault({ url: origin, token: TOKEN }))
    const seen = readTask(store().notes.get(`${TASKS}/Move.md`)!)!.claimedBy
    const theirs = task(claimed.trimEnd(), '# Move\n')
    await writeFile(join(vault, TASKS, 'Move.md'), theirs)
    expect(await store().changeNote(`${TASKS}/Move.md`, edits.take('User', Date.now(), seen))).toBe('refused')
    expect(toasts()[0]).toMatch(/^"Move" is being done by Claude until /)
    expect(await read('Move.md')).toBe(theirs)
  })
})

describe('who the person is', () => {
  /** An adapter whose server says that this is `you`. */
  async function known(you?: Actor): Promise<VaultAdapter> {
    const realFetch = globalThis.fetch
    globalThis.fetch = async (input) =>
      new Response(
        JSON.stringify(String(input).endsWith('/api/health') ? { service: 'spacelink' } : { name: 'V', you, files: [] }),
      )
    try {
      return await createRemoteVault({ url: 'http://pc.test', token: 'c'.repeat(43) })
    } finally {
      globalThis.fetch = realFetch
    }
  }

  it.each<[string, Actor | undefined]>([
    ['ann', { kind: 'person', id: 'a1', name: 'ann@example.com', via: 'account' }],
    ['Ann B', { kind: 'person', id: 'k1', name: 'Ann B', via: 'key' }],
    ['User', { kind: 'person', id: 'owner', name: 'Owner', via: 'token' }],
    ['User', { kind: 'person', id: 'a2', name: '@example.com', via: 'account' }],
    ['User', undefined],
  ])('is %s', async (name, you) => {
    expect(personName(await known(you))).toBe(name)
  })

  it('is User in a vault without a server, and without one', () => {
    expect(personName(createMemoryVault({}))).toBe('User')
    expect(personName(null)).toBe('User')
  })
})

describe('the settings for reminders', () => {
  it('are there for a reader whose settings are from before', async () => {
    localStorage.setItem('spacelink.settings', JSON.stringify({ fontSize: 19 }))
    vi.resetModules()
    const { settings } = (await import('./store')).useAppStore.getState()
    expect(settings).toMatchObject({ fontSize: 19, taskReminders: true, taskNotifications: false })
  })
})
