import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { askToRenameProperty, putRenameAway, undoPropertyRename, usePropertyRename } from './renameProperty'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const now = () => renderHook(() => usePropertyRename()).result.current

let vault: VaultAdapter

async function open(files: Record<string, string>, patch: Partial<VaultAdapter> = {}): Promise<void> {
  vault = Object.assign(createMemoryVault(files), patch)
  await store().openVault(vault)
  useAppStore.setState({ toasts: [] })
}

/** Answer the two questions; gives what the second one said. */
async function rename(from: string, to: string, sure = true): Promise<string | undefined> {
  const done = askToRenameProperty(from)
  await vi.waitFor(() => expect(store().dialog?.kind).toBe('prompt'))
  store().resolveDialog(to)
  let asked: string | undefined
  await Promise.race([
    done,
    vi.waitFor(() => expect(store().dialog?.kind).toBe('confirm'), { timeout: 3000 }).then(() => {
      asked = `${store().dialog!.title} ${store().dialog!.message ?? ''}`.trim()
      store().resolveDialog(sure)
    }),
  ]).catch(() => {})
  await done
  return asked
}

/** Refuses a save made on another text than the file has, and keeps it as a copy, as the server's adapter does. */
function asServer(adapter: VaultAdapter): void {
  const write = adapter.write.bind(adapter)
  adapter.write = async (path, text, base) => {
    if (typeof base !== 'string' || (await adapter.read(path)) === base) return write(path, text)
    const conflictPath = path.replace('.md', ' (conflict).md')
    await write(conflictPath, text)
    throw Object.assign(new Error('It was edited on another device.'), { name: 'RemoteConflict', conflictPath, kept: text })
  }
}

const note = (yaml: string, text = 'Text\n'): string => `---\n${yaml}\n---\n${text}`

beforeEach(() => {
  localStorage.clear()
  putRenameAway()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})

describe('another name for a property', () => {
  const FILES = {
    'a.md': note('state: open'),
    'b.md': note('state: open\nstatus: x'),
    'c.md': note('other: 1'),
    'Tasks.base': 'views:\n  - type: table\n    order: [file.name, state]\n',
    'Other.base': 'views:\n  - type: table\n    order: [file.name]\n',
  }

  it('asks, changes the notes and the bases in the vault, and takes it back', async () => {
    await open(FILES)
    expect(await rename('state', 'status')).toBe(
      'Rename "state" to "status" in 2 notes? 1 note already has "status". It is left as it is. 1 base uses the name and is changed as well.',
    )
    expect(await vault.read('a.md')).toBe(note('status: open'))
    expect(await vault.read('b.md')).toBe(FILES['b.md'])
    expect(await vault.read('Tasks.base')).toContain('order: [file.name, status]')
    expect(now()).toMatchObject({
      state: 'done',
      notAll: true,
      said: 'Renamed in 1 note. 1 was left as it is. 1 base was changed as well.',
    })
    expect(store().dirty.size).toBe(0)

    await undoPropertyRename()
    for (const [path, text] of Object.entries(FILES)) expect(await vault.read(path)).toBe(text)
    expect(now()).toMatchObject({ state: 'undone', said: 'The old name is back in 1 note. 1 base was changed as well.' })
  })

  it('does nothing without a yes', async () => {
    await open(FILES)
    await rename('state', 'status', false)
    expect(await vault.read('a.md')).toBe(FILES['a.md'])
    expect(now()).toBeNull()
  })

  it('leaves the names of tasks, and says so', async () => {
    await open({ 'a.md': note('type: task\nstatus: todo'), 'b.md': note('status: x') })
    expect(await rename('status', 'state')).toContain('1 of them is a task, where SpaceLink needs this name.')
    expect(await vault.read('a.md')).toBe(note('type: task\nstatus: todo'))
    expect(now()!.said).toBe('Renamed in 1 note. 1 was left as it is.')
  })

  it('counts what may not be changed, and does not send it', async () => {
    await open({ 'a.md': note('x: 1'), 'Private/b.md': note('x: 1') }, { accessOf: (path) => (path.startsWith('Private/') ? 'read' : 'write') })
    const write = vi.spyOn(vault, 'write')
    expect(await rename('x', 'y')).toContain('You can read 1 of them but not change it.')
    expect(write.mock.calls.map(([path]) => path)).toEqual(['a.md'])
  })

  it('takes back what may still be changed when the rules are others by then', async () => {
    const files = Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`${n < 8 ? 'Work/' : 'Z/'}${n}.md`, note('x: 1')]))
    await open({ ...files, 'Work/All.base': 'views:\n  - type: table\n    order: [x]\n' })
    await rename('x', 'y')
    vault.accessOf = (path) => (path.startsWith('Work/') ? 'read' : 'write')
    await undoPropertyRename()
    expect(await vault.read('Z/8.md')).toBe(files['Z/8.md'])
    expect(await vault.read('Work/0.md')).toBe(note('y: 1'))
    expect(now()!.said).toBe('The old name is back in 1 note. 8 could not be changed back. "Work/All.base" could not be changed back.')
    // Said once, and not for each of the notes.
    expect(toasts()).toEqual([])
  })

  it('gives the name to what another device has written meanwhile, without a copy', async () => {
    await open({ 'a.md': note('x: 1'), 'b.md': note('x: 1'), 'c.md': note('x: 1') })
    // This device has heard of none of it.
    await vault.write('a.md', note('x: 2', 'Theirs\n'))
    await vault.write('b.md', note('y: 3\nx: 2'))
    await rename('x', 'y')
    expect(await vault.read('a.md')).toBe(note('y: 2', 'Theirs\n'))
    expect(await vault.read('b.md')).toBe(note('y: 3\nx: 2'))
    expect((await vault.list()).map((file) => file.path).sort()).toEqual(['a.md', 'b.md', 'c.md'])
    expect(now()!.said).toBe('Renamed in 2 notes. 1 was left as it is.')

    // And on the way back.
    await vault.write('a.md', note('y: 2\nz: 1', 'Newer\n'))
    await undoPropertyRename()
    expect(await vault.read('a.md')).toBe(note('x: 2\nz: 1', 'Newer\n'))
    expect(await vault.read('c.md')).toBe(note('x: 1'))
  })

  it('leaves no copy of a save that is refused, as with a server', async () => {
    await open({ 'a.md': note('x: 1'), 'b.md': note('x: 1') })
    asServer(vault)
    const write = vault.write.bind(vault)
    // Between the look at the file and the save of it.
    vault.write = async (path, text, base) => {
      vault.write = write
      await vault.write('a.md', note('x: 1', 'Theirs\n'), note('x: 1'))
      return write(path, text, base)
    }
    await rename('x', 'y')
    expect(await vault.read('a.md')).toBe(note('y: 1', 'Theirs\n'))
    expect((await vault.list()).map((file) => file.path).sort()).toEqual(['a.md', 'b.md'])
    expect([...store().notes.keys()].sort()).toEqual(['a.md', 'b.md'])
    expect(toasts()).toEqual([])
    expect(now()!.said).toBe('Renamed in 2 notes.')
  })

  it('leaves the old name where it says that it could not be saved, also once the server is back', async () => {
    const files = Object.fromEntries([...Array(40).keys()].map((n) => [`n${n}.md`, note('x: 1')]))
    await open(files)
    store().setNoteContent('n39.md', note('x: 1', 'Typed\n'))
    const write = vault.write.bind(vault)
    vault.write = async () => {
      throw new Error('Could not reach the server')
    }
    await rename('x', 'y')
    expect(now()!.said).toBe('Renamed in 0 notes. 40 could not be saved.')
    vault.write = write
    await store().saveAll()
    for (const path of Object.keys(files)) {
      expect(await vault.read(path)).toBe(path === 'n39.md' ? note('x: 1', 'Typed\n') : note('x: 1'))
    }
    expect(store().dirty.size).toBe(0)
  })

  it('keeps what is being typed', async () => {
    await open({ 'a.md': note('x: 1') })
    store().setNoteContent('a.md', note('x: 1', 'Text and more'))
    await rename('x', 'y')
    expect(await vault.read('a.md')).toBe(note('y: 1', 'Text and more'))
    store().setNoteContent('a.md', note('y: 1', 'Text and even more'))
    await undoPropertyRename()
    expect(await vault.read('a.md')).toBe(note('x: 1', 'Text and even more'))
  })

  it('stops when nothing gets through, and loses nothing', async () => {
    const files = Object.fromEntries([...Array(40).keys()].map((n) => [`n${n}.md`, note('x: 1')]))
    await open(files)
    let calls = 0
    vault.write = async () => {
      calls += 1
      throw new Error('Could not reach the server')
    }
    await rename('x', 'y')
    expect(calls).toBeLessThan(20)
    expect(now()).toMatchObject({ state: 'done', notAll: true, said: 'Renamed in 0 notes. 40 could not be saved.' })
    expect([...store().notes.values()].every((one) => one.content.includes('x: 1'))).toBe(true)
  })

  it('goes through hundreds, six at a time', async () => {
    const files = Object.fromEntries([...Array(214).keys()].map((n) => [`n${n}.md`, note(`x: ${n}`)]))
    await open(files)
    const write = vault.write.bind(vault)
    let under = 0
    let most = 0
    vault.write = async (...args) => {
      most = Math.max(most, (under += 1))
      await new Promise((resolve) => setTimeout(resolve, 1))
      under -= 1
      return write(...args)
    }
    await rename('x', 'my x')
    expect(now()!.said).toBe('Renamed in 214 notes.')
    expect(most).toBeLessThanOrEqual(6)
    expect(await vault.read('n99.md')).toBe(note('my x: 99'))
  })

  it('says why a name is none, or nothing can be done', async () => {
    await open({ 'a.md': note('x: 1\ny: 2') })
    await rename('x', 'x')
    expect(toasts()).toEqual(['This is its name already.'])
    await rename('x', 'y')
    expect(toasts()[1]).toBe('No note can be changed. 1 note already has "y". It is left as it is.')
  })
})
