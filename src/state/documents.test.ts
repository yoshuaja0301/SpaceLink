/**
 * Tests for `.base` and `.canvas` files open to be changed: that what is typed
 * in one reaches its file, or stays here, or ends up in a file of its own, on
 * every way out.
 */
import { renderHook } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { NotePath, VaultAdapter, VaultChange } from '../types'
import { createMemoryVault } from '../core/vault/memoryVault'
import { toVaultFile } from '../core/vault/paths'
import { RemoteConflict, RemoteDeleteConflict } from '../core/vault/remoteVault'
import type { MergeTexts, TextDocument } from './documents'
import {
  documentAt,
  openDocument,
  saveDocument,
  setDocumentText,
  unsavedDocuments,
  useDirtyDocuments,
  useDocument,
} from './documents'
import { signedOutOfOpenVault, useAppStore, wouldLoseText } from './store'

const PRISTINE = useAppStore.getState()
const PLAN = 'Board/Plan.canvas'

/** The files of a server, and one device's connection to it: refuses what a sync server refuses. */
class FakeServer {
  readonly files = new Map<NotePath, string>()
  readonly writes: { path: NotePath; text: string; base: string | null | undefined }[] = []
  offline = false
  access: 'none' | 'read' | 'propose' | 'write' = 'write'
  /** Held open by a test: every request to the server waits for it. */
  gate: Promise<void> | null = null
  private listener: ((change: VaultChange) => void) | null = null
  private copies = 0

  constructor(seed: Record<NotePath, string>) {
    for (const [path, text] of Object.entries(seed)) this.files.set(path, text)
  }

  /** Hold every answer back; the function returned lets them go. */
  hold(): () => void {
    let open = (): void => {}
    this.gate = new Promise((resolve) => {
      open = () => {
        this.gate = null
        resolve()
      }
    })
    return open
  }

  say(change: VaultChange): void {
    this.listener?.(change)
  }

  /** Another device saved, deleted or renamed a file. */
  elsewhere(path: NotePath, text: string | null): void {
    if (text === null) this.files.delete(path)
    else this.files.set(path, text)
    this.say({ type: text === null ? 'remove' : 'upsert', path })
  }

  connect(name = 'Shared'): VaultAdapter {
    const { files, writes } = this
    const answer = async (): Promise<void> => {
      if (this.offline) throw new Error('Could not reach the server.')
      await this.gate
    }
    const bare = (text: string): string => text.replace(/\r\n?/g, '\n')
    const get = (path: NotePath): string => {
      const text = files.get(path)
      if (text === undefined) throw new Error(`File not found: ${path}`)
      return text
    }
    const adapter: VaultAdapter & { server: FakeServer } = {
      kind: 'remote',
      name,
      writable: true,
      server: this,
      list: async () => [...files].map(([path, text]) => toVaultFile(path, text.length, 1)),
      read: async (path) => {
        await answer()
        return get(path)
      },
      readBinary: async (path) => new Blob([get(path)]),
      write: async (path, text, base) => {
        writes.push({ path, text, base })
        const now = files.get(path)
        const refused = base === null ? now !== undefined : now === undefined || bare(now) !== bare(base ?? '')
        if (!this.offline && !refused) files.set(path, text)
        await answer()
        if (!refused) return
        const copy = path.replace(/\.(\w+)$/, ` (conflict ${(this.copies += 1)}).$1`)
        files.set(copy, text)
        this.say({ type: 'upsert', path: copy })
        throw new RemoteConflict(path, copy, text)
      },
      writeBinary: async () => {},
      remove: async (path, base) => {
        await answer()
        if (typeof base === 'string' && bare(get(path)) !== bare(base)) throw new RemoteDeleteConflict(path)
        get(path)
        files.delete(path)
      },
      rename: async (from, to) => {
        await answer()
        if (files.has(to)) throw new Error(`"${to}" already exists.`)
        files.set(to, get(from))
        files.delete(from)
      },
      exists: async (path) => files.has(path),
      accessOf: () => this.access,
      watch: (listener) => {
        this.listener = listener
        return () => {
          this.listener = null
        }
      },
      sameVault: async (other) => (other as { server?: FakeServer }).server === this,
    }
    return adapter
  }
}

/** Joins two texts that only grew at the end. */
const mergeLines: MergeTexts = (base, mine, theirs) => {
  if (!mine.startsWith(base) || !theirs.startsWith(base)) return null
  return theirs + mine.slice(base.length)
}

const doc = (path: NotePath = PLAN): TextDocument => documentAt(path)!
const toasts = (): string[] => useAppStore.getState().toasts.map((toast) => toast.message)
const tabPaths = (): (string | null)[] => useAppStore.getState().panes.flatMap((pane) => pane.tabs.map((tab) => tab.path))
/** Long enough for everything that is not waiting for a timer or a held answer. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await vi.advanceTimersByTimeAsync(0)
}

let release: (() => void)[] = []
async function open(path: NotePath = PLAN, merge?: MergeTexts): Promise<() => void> {
  const leave = openDocument(path, merge)
  release.push(leave)
  await settle()
  return leave
}

async function openServer(seed: Record<NotePath, string> = { [PLAN]: 'a\n' }): Promise<FakeServer> {
  const server = new FakeServer({ 'Home.md': '# Home\n', ...seed })
  await useAppStore.getState().openVault(server.connect())
  return server
}

beforeEach(async () => {
  vi.useFakeTimers()
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, notes: new Map(), attachments: [], dirty: new Set(), saving: new Set(), toasts: [] }, true)
  release = []
})

afterEach(async () => {
  for (const leave of release) leave()
  await settle()
  // Nothing of one test may be unsaved in the next.
  await useAppStore.getState().openVault(createMemoryVault({}, { name: 'empty' }))
  await settle()
  expect(unsavedDocuments()).toEqual([])
  vi.useRealTimers()
})

describe('opening', () => {
  it('reads the file, and shows it with \\n', async () => {
    await openServer({ [PLAN]: 'a\r\nb\r\n' })
    release.push(openDocument(PLAN))
    expect(doc().status).toBe('loading')
    await settle()
    expect(doc()).toMatchObject({ status: 'ready', text: 'a\nb\n', saved: 'a\nb\n', dirty: false, outside: 0, readOnly: false })
  })

  it('says that a file is missing, and shows it once it is there', async () => {
    const server = await openServer({})
    await open()
    expect(doc().status).toBe('missing')
    server.elsewhere(PLAN, 'new\n')
    await settle()
    expect(doc()).toMatchObject({ status: 'ready', text: 'new\n' })
  })

  it('does not open more than 5 MB', async () => {
    await openServer({ [PLAN]: 'x'.repeat(7 * 1024 * 1024) })
    await open()
    expect(doc()).toMatchObject({
      status: 'failed',
      error: '"Plan" is too large to open here (7 MB). The limit is 5 MB.',
    })
  })

  it('reads again what could not be read, once the server is back', async () => {
    const server = await openServer()
    server.offline = true
    await open()
    expect(doc()).toMatchObject({ status: 'failed', error: 'Could not reach the server.' })
    server.offline = false
    server.say({ type: 'reachable' })
    await settle()
    expect(doc()).toMatchObject({ status: 'ready', text: 'a\n' })
    expect(doc().error).toBeUndefined()
  })
})

describe('saving', () => {
  it('waits for a pause, and keeps the line endings of the file', async () => {
    const server = await openServer({ [PLAN]: 'a\r\n' })
    await open()
    setDocumentText(PLAN, 'a\nb\n')
    expect(doc()).toMatchObject({ text: 'a\nb\n', saved: 'a\n', dirty: true })
    expect(wouldLoseText()).toBe(true)
    await vi.advanceTimersByTimeAsync(700)
    setDocumentText(PLAN, 'a\nb\nc\n')
    await vi.advanceTimersByTimeAsync(700)
    expect(server.writes).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(server.files.get(PLAN)).toBe('a\r\nb\r\nc\r\n')
    expect(server.writes).toHaveLength(1)
    expect(doc()).toMatchObject({ saved: 'a\nb\nc\n', dirty: false, saving: false })
    expect(wouldLoseText()).toBe(false)
  })

  it('saves what is typed during a save after it, on top of it', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'a\nb\n')
    const go = server.hold()
    void saveDocument(PLAN)
    await settle()
    expect(doc().saving).toBe(true)
    setDocumentText(PLAN, 'a\nb\nc\n')
    const second = saveDocument(PLAN)
    await settle()
    expect(server.writes).toHaveLength(1)
    go()
    await second
    expect(server.writes.map(({ text, base }) => [text, base])).toEqual([
      ['a\nb\n', 'a\n'],
      ['a\nb\nc\n', 'a\nb\n'],
    ])
    expect(doc()).toMatchObject({ saved: 'a\nb\nc\n', dirty: false, saving: false })
  })

  it('sends nothing for text typed and taken back', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'a\nb\n')
    setDocumentText(PLAN, 'a\n')
    await saveDocument(PLAN)
    expect(server.writes).toHaveLength(0)
    expect(doc().dirty).toBe(false)
  })

  it('keeps the text when a save fails, says why, and sends it again', async () => {
    const server = await openServer()
    await open()
    server.offline = true
    setDocumentText(PLAN, 'a\nb\n')
    await saveDocument(PLAN)
    expect(doc()).toMatchObject({ text: 'a\nb\n', dirty: true, saving: false })
    expect(toasts()).toEqual(['Could not save Plan.canvas: Could not reach the server.'])
    server.offline = false
    server.say({ type: 'reachable' })
    await settle()
    expect(server.files.get(PLAN)).toBe('a\nb\n')
    expect(doc().dirty).toBe(false)
  })

  it('is one text for two views, saved when the last one leaves', async () => {
    const server = await openServer()
    const first = await open()
    const second = await open()
    setDocumentText(PLAN, 'a\nb\n')
    first()
    await settle()
    expect(server.writes).toHaveLength(0)
    expect(doc().text).toBe('a\nb\n')
    second()
    await settle()
    expect(server.files.get(PLAN)).toBe('a\nb\n')
    expect(documentAt(PLAN)).toBeUndefined()
  })

  it('stays after the last view has left when it could not be saved', async () => {
    const server = await openServer()
    const leave = await open()
    server.offline = true
    setDocumentText(PLAN, 'a\nb\n')
    leave()
    await settle()
    expect(unsavedDocuments()).toEqual([{ path: PLAN, text: 'a\nb\n' }])
    // Opened again it is the text that was typed, not the file.
    await open()
    expect(doc().text).toBe('a\nb\n')
    server.offline = false
    await useAppStore.getState().saveAll()
    expect(server.files.get(PLAN)).toBe('a\nb\n')
  })

  it('takes no text that it may not save', async () => {
    const server = await openServer()
    server.access = 'read'
    await open()
    expect(doc().readOnly).toBe(true)
    setDocumentText(PLAN, 'a\nb\n')
    expect(doc()).toMatchObject({ text: 'a\n', dirty: false })
  })
})

describe('a change made elsewhere', () => {
  it('is shown at once when nothing is unsaved', async () => {
    const server = await openServer()
    await open()
    server.elsewhere(PLAN, 'theirs\n')
    await settle()
    expect(doc()).toMatchObject({ text: 'theirs\n', saved: 'theirs\n', dirty: false, outside: 1 })
  })

  it('is joined with what is unsaved', async () => {
    const server = await openServer()
    await open(PLAN, mergeLines)
    setDocumentText(PLAN, 'a\nmine\n')
    server.elsewhere(PLAN, 'a\ntheirs\n')
    await settle()
    expect(doc()).toMatchObject({ text: 'a\ntheirs\nmine\n', dirty: false, outside: 1 })
    expect(server.files.get(PLAN)).toBe('a\ntheirs\nmine\n')
    expect(server.files.size).toBe(2)
  })

  it('leaves what is unsaved alone when the two cannot be joined, and then both are in files', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'mine\n')
    server.elsewhere(PLAN, 'theirs\n')
    await settle()
    expect(doc()).toMatchObject({ text: 'mine\n', dirty: true, outside: 0 })
    expect(toasts()).toEqual(['"Plan" also changed elsewhere. Your unsaved version is still here.'])
    await saveDocument(PLAN)
    await settle()
    expect(doc()).toMatchObject({ text: 'theirs\n', dirty: false, outside: 1 })
    expect(server.files.get('Board/Plan (conflict 1).canvas')).toBe('mine\n')
  })

  it('is shown when what was typed is taken back, before it is heard of or after', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'mine\n')
    server.elsewhere(PLAN, 'theirs\n')
    await settle()
    setDocumentText(PLAN, 'a\n')
    await saveDocument(PLAN)
    await settle()
    expect(doc()).toMatchObject({ text: 'theirs\n', dirty: false })

    setDocumentText(PLAN, 'mine\n')
    setDocumentText(PLAN, 'theirs\n')
    server.elsewhere(PLAN, 'newer\n')
    await settle()
    expect(doc()).toMatchObject({ text: 'newer\n', dirty: false })
    expect(server.writes).toEqual([])
  })

  it('that deletes the file is not undone by text typed and taken back', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'mine\n')
    setDocumentText(PLAN, 'a\n')
    server.elsewhere(PLAN, null)
    await vi.advanceTimersByTimeAsync(5000)
    expect(server.files.has(PLAN)).toBe(false)
    expect(doc().status).toBe('missing')
  })

  it('that is the same text is no change', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'same\n')
    server.elsewhere(PLAN, 'same\n')
    await settle()
    expect(doc()).toMatchObject({ text: 'same\n', saved: 'same\n', dirty: false, outside: 0 })
  })

  it('that deletes the file keeps the unsaved text and its tab, and the next save brings the file back', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    await open()
    setDocumentText(PLAN, 'mine\n')
    server.elsewhere(PLAN, null)
    await settle()
    expect(doc()).toMatchObject({ status: 'ready', text: 'mine\n', dirty: true })
    expect(toasts()).toEqual(['"Plan" was deleted elsewhere. Your unsaved version is still here.'])
    expect(tabPaths()).toEqual([PLAN])
    await saveDocument(PLAN)
    await settle()
    expect(server.writes.at(-1)).toEqual({ path: PLAN, text: 'mine\n', base: null })
    expect(server.files.get(PLAN)).toBe('mine\n')
    expect(useAppStore.getState().attachments.map((file) => file.path)).toEqual([PLAN])
  })

  it('that deletes the file closes its tab when nothing is unsaved', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    await open()
    server.elsewhere(PLAN, null)
    await settle()
    expect(doc().status).toBe('missing')
    expect(tabPaths()).toEqual([null])
  })

  it('that renames the file takes the unsaved text along', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    const leave = await open()
    setDocumentText(PLAN, 'a\nmine\n')
    server.files.set('Board/New.canvas', server.files.get(PLAN)!)
    server.files.delete(PLAN)
    server.say({ type: 'rename', from: PLAN, to: 'Board/New.canvas' })
    await settle()
    expect(tabPaths()).toEqual(['Board/New.canvas'])
    expect(documentAt(PLAN)).toBeUndefined()
    expect(server.files.get('Board/New.canvas')).toBe('a\nmine\n')
    expect(server.files.has(PLAN)).toBe(false)
    // What the view was given for the old name lets go of the new one.
    leave()
    await settle()
    expect(documentAt('Board/New.canvas')).toBeUndefined()
  })

  it('that gives another file the name of one with unsaved text keeps that text in a file of its own', async () => {
    const server = await openServer({ [PLAN]: 'a\n', 'Old.canvas': 'old\n' })
    await open()
    await open('Old.canvas')
    server.files.delete(PLAN)
    server.offline = true
    setDocumentText(PLAN, 'mine\n')
    server.offline = false
    server.files.set(PLAN, 'old\n')
    server.files.delete('Old.canvas')
    server.say({ type: 'rename', from: 'Old.canvas', to: PLAN })
    await settle()
    expect(doc()).toMatchObject({ text: 'old\n', dirty: false })
    const copy = [...server.files].find(([path]) => path.startsWith('Board/Plan (conflict '))
    expect(copy?.[1]).toBe('mine\n')
    expect(copy?.[0]).toMatch(/\.canvas$/)
  })

  it('of which the rename arrives during a save still ends with the text under the new name', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'a\nmine\n')
    const go = server.hold()
    void saveDocument(PLAN)
    await settle()
    server.files.set('New.canvas', server.files.get(PLAN)!)
    server.files.delete(PLAN)
    server.say({ type: 'rename', from: PLAN, to: 'New.canvas' })
    await settle()
    go()
    await settle()
    expect(doc('New.canvas')).toMatchObject({ text: 'a\nmine\n', dirty: false })
    expect([...server.files.keys()].sort()).toEqual(['Home.md', 'New.canvas'])
  })
})

describe('a file made again by a save', () => {
  it('is listed, although it was renamed elsewhere before the save landed', async () => {
    const server = await openServer()
    await open()
    server.files.set('New.canvas', 'a\n')
    server.files.delete(PLAN)
    setDocumentText(PLAN, 'a\nmine\n')
    const { write } = useAppStore.getState().adapter!
    // Heard of the delete, not yet of the rename: the save makes the file.
    useAppStore.getState().adapter!.write = async (path, text, base) => {
      if (path === PLAN) server.files.set(PLAN, text)
      else return write(path, text, base)
      await server.gate
    }
    const go = server.hold()
    void saveDocument(PLAN)
    await settle()
    server.say({ type: 'rename', from: PLAN, to: 'New.canvas' })
    go()
    await settle()
    expect(server.files.get(PLAN)).toBe('a\nmine\n')
    const listed = useAppStore.getState().attachments.map((file) => file.path)
    expect(listed).toEqual([...server.files.keys()].filter((path) => path !== 'Home.md').sort())
  })
})

describe('a change made here', () => {
  it('that renames the file waits for its save, and what is typed meanwhile goes to the new name', async () => {
    const server = await openServer({ [PLAN]: 'a\n', 'Links.md': '[[Plan.canvas]]\n' })
    useAppStore.getState().openFile(PLAN)
    await open()
    setDocumentText(PLAN, 'a\nb\n')
    const go = server.hold()
    void saveDocument(PLAN)
    await settle()
    const renaming = useAppStore.getState().renameFile(PLAN, 'New.canvas')
    setDocumentText(PLAN, 'a\nb\nc\n')
    void saveDocument(PLAN)
    await settle()
    go()
    expect(await renaming).toBe(true)
    await settle()
    expect(server.files.has(PLAN)).toBe(false)
    expect(server.files.get('New.canvas')).toBe('a\nb\nc\n')
    expect(server.files.get('Links.md')).toBe('[[New.canvas]]\n')
    expect(server.files.size).toBe(3)
    expect(doc('New.canvas')).toMatchObject({ text: 'a\nb\nc\n', dirty: false })
    expect(tabPaths()).toEqual(['New.canvas'])
  })

  it('that deletes the file throws away what is unsaved in it, and nothing writes it back', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    await open()
    setDocumentText(PLAN, 'mine\n')
    expect(await useAppStore.getState().deleteFile(PLAN)).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(server.files.has(PLAN)).toBe(false)
    expect(doc().status).toBe('missing')
    expect(tabPaths()).toEqual([null])
  })

  it('that would delete what another device wrote does not, and the unsaved text stays', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    await open()
    setDocumentText(PLAN, 'mine\n')
    server.files.set(PLAN, 'theirs\n')
    expect(await useAppStore.getState().deleteFile(PLAN)).toBe(false)
    await settle()
    expect(server.files.get(PLAN)).toBe('theirs\n')
    expect(doc()).toMatchObject({ text: 'mine\n', dirty: true })
    expect(tabPaths()).toEqual([PLAN])
  })
})

describe('a change made here while news of the file is on its way', () => {
  it('does not delete a version that came in after the reader asked', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    await open()
    server.files.set(PLAN, 'theirs\n')
    setDocumentText(PLAN, 'mine\n')
    const go = server.hold()
    void saveDocument(PLAN)
    await settle()
    // The save is refused only now, and brings the other device's text.
    const deleting = useAppStore.getState().deleteFile(PLAN)
    await settle()
    go()
    expect(await deleting).toBe(false)
    await settle()
    expect(server.files.get(PLAN)).toBe('theirs\n')
    expect(server.files.get('Board/Plan (conflict 1).canvas')).toBe('mine\n')
    expect(doc()).toMatchObject({ text: 'theirs\n', dirty: false })
    expect(tabPaths()).toEqual([PLAN])
    expect(toasts()).toContain(new RemoteDeleteConflict(PLAN).message)
  })

  it('does not delete it either when nobody has the file open any more', async () => {
    const server = await openServer()
    const leave = await open()
    server.files.set(PLAN, 'theirs\n')
    setDocumentText(PLAN, 'mine\n')
    const go = server.hold()
    void saveDocument(PLAN)
    await settle()
    leave()
    const deleting = useAppStore.getState().deleteFile(PLAN)
    await settle()
    go()
    expect(await deleting).toBe(false)
    await settle()
    expect(server.files.get(PLAN)).toBe('theirs\n')
    expect(documentAt(PLAN)).toBeUndefined()
  })

  it('believes news that came later, not what the vault said before it', async () => {
    const server = await openServer()
    const adapter = useAppStore.getState().adapter!
    const { exists } = adapter
    // Someone else gives the file this very name first, and takes it back
    // while this device is told that there is such a file.
    server.files.delete(PLAN)
    server.files.set('New.canvas', 'a\n')
    adapter.exists = async (path) => {
      const there = await exists(path)
      if (path === 'New.canvas' && there) {
        server.files.delete('New.canvas')
        server.files.set(PLAN, 'a\n')
        server.say({ type: 'rename', from: PLAN, to: 'New.canvas' })
        server.say({ type: 'rename', from: 'New.canvas', to: PLAN })
      }
      return there
    }
    expect(await useAppStore.getState().renameFile(PLAN, 'New.canvas')).toBe(false)
    await settle()
    expect(useAppStore.getState().attachments.map((file) => file.path)).toEqual([PLAN])
  })

  it('deletes the text its own save has just put there', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'mine\n')
    const go = server.hold()
    void saveDocument(PLAN)
    await settle()
    const deleting = useAppStore.getState().deleteFile(PLAN)
    go()
    expect(await deleting).toBe(true)
    expect(server.files.has(PLAN)).toBe(false)
  })

  it.each(['rename', 'delete'])('does not list a file again that a %s here took away', async (what) => {
    const server = await openServer()
    const go = server.hold()
    const { renameFile, deleteFile } = useAppStore.getState()
    const done = what === 'rename' ? renameFile(PLAN, 'New.canvas') : deleteFile(PLAN)
    await settle()
    server.say({ type: 'upsert', path: PLAN })
    await settle()
    go()
    expect(await done).toBe(true)
    await settle()
    expect(useAppStore.getState().attachments.map((file) => file.path)).toEqual(what === 'rename' ? ['New.canvas'] : [])
  })
})

describe('a file that turns out to be gone', () => {
  it('leaves the listing and its tab, as if the delete had been announced', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    server.files.delete(PLAN)
    await open()
    expect(doc().status).toBe('missing')
    expect(useAppStore.getState().attachments).toEqual([])
    expect(tabPaths()).toEqual([null])
  })

  it('leaves them when a rename here finds it gone, and is listed under the name it was given elsewhere', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    server.files.delete(PLAN)
    server.files.set('Theirs.canvas', 'a\n')
    expect(await useAppStore.getState().renameFile(PLAN, 'Mine.canvas')).toBe(false)
    await settle()
    expect(useAppStore.getState().attachments).toEqual([])
    expect(tabPaths()).toEqual([null])
    server.say({ type: 'rename', from: PLAN, to: 'Theirs.canvas' })
    await settle()
    expect(useAppStore.getState().attachments.map((file) => file.path)).toEqual(['Theirs.canvas'])
  })

  it('stays when it was made again while it was looked for', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    server.files.delete(PLAN)
    const read = useAppStore.getState().adapter!.read
    let first = true
    useAppStore.getState().adapter!.read = async (path) => {
      const answer = read(path)
      if (first) {
        first = false
        await answer.catch(() => server.elsewhere(PLAN, 'new\n'))
      }
      return answer
    }
    await open()
    expect(doc()).toMatchObject({ status: 'ready', text: 'new\n' })
    expect(useAppStore.getState().attachments.map((file) => file.path)).toEqual([PLAN])
    expect(tabPaths()).toEqual([PLAN])
  })
})

describe('a save that meets a conflict', () => {
  it('joins the two, saves that, and only then takes the copy away', async () => {
    const server = await openServer()
    await open(PLAN, mergeLines)
    server.files.set(PLAN, 'a\ntheirs\n')
    setDocumentText(PLAN, 'a\nmine\n')
    await saveDocument(PLAN)
    await settle()
    expect(doc()).toMatchObject({ text: 'a\ntheirs\nmine\n', dirty: false, saving: false, outside: 1 })
    expect(server.files.get(PLAN)).toBe('a\ntheirs\nmine\n')
    expect([...server.files.keys()].sort()).toEqual([PLAN, 'Home.md'])
    expect(useAppStore.getState().attachments.map((file) => file.path)).toEqual([PLAN])
    expect(toasts()).toEqual([])
  })

  it('leaves the copy when the joined text cannot be saved, until it can', async () => {
    const server = await openServer()
    await open(PLAN, (base, mine, theirs) => {
      server.offline = true
      return mergeLines(base, mine, theirs)
    })
    server.files.set(PLAN, 'a\ntheirs\n')
    setDocumentText(PLAN, 'a\nmine\n')
    await saveDocument(PLAN)
    await settle()
    expect(doc()).toMatchObject({ text: 'a\ntheirs\nmine\n', dirty: true, saving: false })
    expect(server.files.get('Board/Plan (conflict 1).canvas')).toBe('a\nmine\n')
    server.offline = false
    await saveDocument(PLAN)
    await settle()
    expect(server.files.get(PLAN)).toBe('a\ntheirs\nmine\n')
    expect(server.files.size).toBe(2)
  })

  it('shows theirs when they cannot be joined, and what was typed meanwhile is in the copy', async () => {
    const server = await openServer()
    await open()
    server.files.set(PLAN, 'theirs\n')
    setDocumentText(PLAN, 'mine\n')
    const go = server.hold()
    const saving = saveDocument(PLAN)
    await settle()
    setDocumentText(PLAN, 'mine\nand more\n')
    go()
    await saving
    await settle()
    expect(doc()).toMatchObject({ text: 'theirs\n', saved: 'theirs\n', dirty: false, saving: false, outside: 1 })
    expect(server.files.get(PLAN)).toBe('theirs\n')
    expect(server.files.get('Board/Plan (conflict 1).canvas')).toBe('mine\nand more\n')
    expect(server.files.size).toBe(3)
    expect(toasts()).toEqual([new RemoteConflict(PLAN, 'Board/Plan (conflict 1).canvas', '').message])
  })

  it('does not send the text again while theirs cannot be read', async () => {
    const server = await openServer()
    await open()
    server.files.set(PLAN, 'theirs\n')
    setDocumentText(PLAN, 'mine\n')
    server.say({ type: 'upsert', path: 'other.png' })
    const write = useAppStore.getState().adapter!.write
    useAppStore.getState().adapter!.write = async (...args) => {
      await write(...args).finally(() => {
        server.offline = true
      })
    }
    await saveDocument(PLAN)
    expect(doc()).toMatchObject({ text: 'mine\n', dirty: true })
    await saveDocument(PLAN)
    expect(server.writes).toHaveLength(1)
    server.offline = false
    await saveDocument(PLAN)
    await settle()
    expect(doc()).toMatchObject({ text: 'theirs\n', dirty: false })
    expect([...server.files.keys()].filter((path) => path.includes('conflict'))).toHaveLength(1)
  })
})

describe('leaving the vault', () => {
  it('saves first, and shows the file of the next vault', async () => {
    const server = await openServer()
    await open()
    setDocumentText(PLAN, 'mine\n')
    await useAppStore.getState().openVault(createMemoryVault({ 'A.md': '', [PLAN]: 'other vault\n' }, { name: 'Other' }))
    await settle()
    expect(server.files.get(PLAN)).toBe('mine\n')
    expect(doc()).toMatchObject({ status: 'ready', text: 'other vault\n', dirty: false })
  })

  it('offers what it could not save, and puts none of it in the next vault', async () => {
    const server = await openServer()
    useAppStore.getState().openFile(PLAN)
    await open()
    server.offline = true
    setDocumentText(PLAN, 'mine\n')
    const next = createMemoryVault({ 'A.md': '' }, { name: 'Other' })
    await useAppStore.getState().openVault(next)
    await settle()
    expect(useAppStore.getState().dialog?.message).toContain(`The changes in ${PLAN} could not be saved`)
    useAppStore.getState().resolveDialog(true)
    expect(unsavedDocuments()).toEqual([])
    expect((await next.list()).map((file) => file.path)).toEqual(['A.md'])
    expect(tabPaths()).toEqual(['A.md'])
  })

  it('takes it along to the same vault at another address', async () => {
    const server = await openServer()
    await open()
    server.offline = true
    setDocumentText(PLAN, 'mine\n')
    await useAppStore.getState().openVault(server.connect('Shared again'))
    await settle()
    expect(doc()).toMatchObject({ text: 'mine\n', dirty: true })
    server.offline = false
    server.say({ type: 'reachable' })
    await settle()
    expect(server.files.get(PLAN)).toBe('mine\n')
    expect(doc()).toMatchObject({ text: 'mine\n', dirty: false })
    expect(useAppStore.getState().dialog).toBeNull()
  })

  it('is said before the device is signed out', async () => {
    const server = await openServer({ [PLAN]: 'a\r\n' })
    await open()
    server.offline = true
    setDocumentText(PLAN, 'mine\n')
    void signedOutOfOpenVault()
    expect(useAppStore.getState().dialog?.message).toContain(PLAN)
    expect(unsavedDocuments()).toEqual([{ path: PLAN, text: 'mine\r\n' }])
    useAppStore.getState().resolveDialog(true)
    server.offline = false
  })

  it('a Reload that finds another text puts the unsaved one in a copy', async () => {
    const vault = createMemoryVault({ 'A.md': '', [PLAN]: 'a\n' }, { name: 'Folder' })
    await useAppStore.getState().openVault(vault)
    await open()
    const list = vault.list.bind(vault)
    vault.list = async () => {
      setDocumentText(PLAN, 'mine\n')
      await vault.write(PLAN, 'theirs\n')
      return list()
    }
    await useAppStore.getState().reloadVault()
    await settle()
    expect(doc()).toMatchObject({ text: 'theirs\n', dirty: false, outside: 1 })
    vault.list = list
    const copy = (await list()).find((file) => file.path.startsWith('Board/Plan (conflict '))!
    expect(copy.path).toMatch(/\.canvas$/)
    expect(await vault.read(copy.path)).toBe('mine\n')
    expect(useAppStore.getState().attachments.map((file) => file.path)).toContain(copy.path)
  })
})

describe('the hooks', () => {
  it('draw a document again only when it changed', async () => {
    await openServer({ [PLAN]: 'a\n', 'Books.base': 'b\n' })
    await open()
    await open('Books.base')
    let drawn = 0
    const { result, unmount } = renderHook(() => {
      drawn += 1
      return [useDocument(PLAN), useDirtyDocuments(), useDocument('Nowhere.base')] as const
    })
    expect(result.current[0].text).toBe('a\n')
    expect(result.current[2]).toMatchObject({ path: 'Nowhere.base', status: 'loading' })
    act(() => setDocumentText('Books.base', 'c\n'))
    expect([...result.current[1]]).toEqual(['Books.base'])
    const before = drawn
    act(() => setDocumentText('Books.base', 'd\n'))
    expect(drawn).toBe(before)
    act(() => setDocumentText(PLAN, 'e\n'))
    expect(result.current[0].text).toBe('e\n')
    unmount()
  })
})
