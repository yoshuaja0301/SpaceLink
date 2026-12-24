/** What the store gives to canvases, templates and the joining of notes. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { RemoteDeleteConflict } from '../core/vault/remoteVault'
import type { VaultAdapter } from '../types'
import { DEFAULT_SETTINGS, formatDate, makeOnce, textOfNewNote, useAppStore, whenMoved } from './store'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)

async function open(files: Record<string, string>, patch: Partial<VaultAdapter> = {}): Promise<VaultAdapter> {
  const vault = Object.assign(createMemoryVault(files), patch)
  await store().openVault(vault)
  useAppStore.setState({ toasts: [] })
  return vault
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})

describe('a new note from a template', () => {
  const FILES = { 'Home.md': 'x', 'Templates/Note.md': '## What it is about\n' }

  it('starts with its name while no template is set', async () => {
    await open(FILES)
    const path = await store().createNoteFromTitle('Plan')
    expect(store().notes.get(path!)?.content).toBe('# Plan\n\n')
  })

  it('has the text of the template, for a new note and for a link that led nowhere', async () => {
    await open(FILES)
    // With or without the extension.
    store().updateSettings({ defaultTemplate: 'Templates/Note' })
    const path = await store().createNoteFromTitle('Plan')
    expect(store().notes.get(path!)?.content).toBe(FILES['Templates/Note.md'])
    await store().openLink('Later', 'Home.md')
    expect(store().notes.get('Later.md')?.content).toBe(FILES['Templates/Note.md'])
    expect(toasts()).toEqual(['Created Later.md'])
  })

  it('is used for the note of the day when that is made, and not when it is opened', async () => {
    const vault = await open(FILES)
    const day = `Daily/${formatDate('YYYY-MM-DD', new Date())}.md`
    store().updateSettings({ dailyNoteTemplate: 'Templates/Note.md' })
    await store().openDailyNote()
    expect(await vault.read(day)).toBe(FILES['Templates/Note.md'])
    store().updateSettings({ dailyNoteTemplate: 'Gone.md' })
    await store().openDailyNote()
    expect(toasts()).toEqual([])
  })

  it('makes the note all the same when the template is gone, and says so', async () => {
    await open(FILES)
    expect(textOfNewNote('Templates/Old', 'Plan')).toBe('# Plan\n\n')
    expect(toasts()).toEqual(['The template "Templates/Old.md" is not in this vault.'])
  })
})

describe('whenMoved', () => {
  it('tells of a note and of a file, once the vault has done it', async () => {
    const vault = await open({ 'A.md': 'a', 'B.base': 'views: []\n' })
    const heard: string[] = []
    const stop = whenMoved((from, to) => void vault.exists(to).then((there) => heard.push(`${from} > ${to} ${there}`)))
    await store().renameNote('A.md', 'C/A.md')
    await store().renameFile('B.base', 'C/B.base')
    await vi.waitFor(() => expect(heard).toEqual(['A.md > C/A.md true', 'B.base > C/B.base true']))
    stop()
    await store().renameNote('C/A.md', 'A.md')
    expect(heard).toHaveLength(2)
  })

  it('tells of nothing the vault refused, and of nothing done elsewhere', async () => {
    let refuse = true
    const vault = await open({ 'A.md': 'a', 'B.base': 'views: []\n' })
    const rename = vault.rename.bind(vault)
    vault.rename = async (from, to) => {
      if (refuse) throw new Error('No.')
      return rename(from, to)
    }
    const heard = vi.fn()
    const stop = whenMoved(heard)
    expect(await store().renameNote('A.md', 'C.md')).toBe(false)
    expect(await store().renameFile('B.base', 'C.base')).toBe(false)
    refuse = false
    await vault.rename('A.md', 'D.md')
    await store().applyVaultChange({ type: 'rename', from: 'A.md', to: 'D.md' })
    expect(store().notes.has('D.md')).toBe(true)
    expect(heard).not.toHaveBeenCalled()
    stop()
  })

  it('renames for the others when one that listens fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await open({ 'A.md': 'a' })
    const heard = vi.fn()
    const stops = [whenMoved(() => { throw new Error('No.') }), whenMoved(heard)]
    expect(await store().renameNote('A.md', 'B.md')).toBe(true)
    expect(heard).toHaveBeenCalledWith('A.md', 'B.md', false)
    stops.forEach((stop) => stop())
    error.mockRestore()
  })
})

describe('deleteNote of a known text', () => {
  it('deletes it, and leaves saying so to the caller', async () => {
    const vault = await open({ 'A.md': 'one\r\ntwo' })
    expect(await store().deleteNote('A.md', 'one\ntwo')).toBe('deleted')
    expect(await vault.exists('A.md')).toBe(false)
    expect(toasts()).toEqual([])
  })

  it('keeps a note that is another here by now', async () => {
    const vault = await open({ 'A.md': 'old' })
    store().setNoteContent('A.md', 'typed since')
    expect(await store().deleteNote('A.md', 'old')).toBe('changed')
    expect(await vault.exists('A.md')).toBe(true)
    expect(store().notes.get('A.md')?.content).toBe('typed since')
  })

  it('keeps one that another program has changed in a folder, and shows it', async () => {
    const vault = await open({ 'A.md': 'old' })
    await vault.write('A.md', 'theirs')
    expect(await store().deleteNote('A.md', 'old')).toBe('changed')
    expect(await vault.read('A.md')).toBe('theirs')
    expect(store().notes.get('A.md')?.content).toBe('theirs')
  })

  it('keeps one the server says is another', async () => {
    const vault = await open({ 'A.md': 'old' }, {
      change: async () => 'saved',
      remove: async () => {
        throw new RemoteDeleteConflict('A.md')
      },
    })
    await vault.write('A.md', 'theirs')
    expect(await store().deleteNote('A.md', 'old')).toBe('changed')
    expect(store().notes.get('A.md')?.content).toBe('theirs')
    expect(toasts()).toEqual([])
  })

  it('says why it failed', async () => {
    await open({ 'A.md': 'old' }, {
      remove: async () => {
        throw new Error('The disk is full.')
      },
    })
    expect(await store().deleteNote('A.md', 'old')).toBe('failed')
    expect(store().notes.has('A.md')).toBe(true)
    expect(toasts()[0]).toContain('Could not delete A.md')
  })
})

describe('a note that is made once', () => {
  it('is made at its place, or not at all, and nothing is said', async () => {
    const vault = await open({ 'A.md': 'mine' })
    expect(await makeOnce('Week/B.md', 'new')).toBe('made')
    expect(store().notes.get('Week/B.md')?.content).toBe('new')
    expect(await makeOnce('Week/B.md', 'again')).toBe('there')
    expect(await makeOnce('A.md', 'over it')).toBe('there')
    expect(await vault.read('Week/B.md')).toBe('new')
    expect(await vault.read('A.md')).toBe('mine')
    expect([...store().notes.keys()].sort()).toEqual(['A.md', 'Week/B.md'])
    expect(toasts()).toEqual([])
  })

  it('leaves what another device made meanwhile, and shows that', async () => {
    const vault = await open({})
    await vault.write('B.md', 'theirs')
    expect(store().notes.has('B.md')).toBe(false)
    expect(await makeOnce('B.md', 'mine')).toBe('there')
    expect(store().notes.get('B.md')?.content).toBe('theirs')
  })

  it('is refused where nothing may be written, and fails without a word', async () => {
    await open({}, { accessOf: () => 'read' })
    expect(await makeOnce('B.md', 'x')).toBe('refused')
    await open({}, {
      write: async () => {
        throw new Error('The disk is full.')
      },
    })
    expect(await makeOnce('B.md', 'x')).toBe('failed')
    expect(store().notes.has('B.md')).toBe(false)
    expect(toasts()).toEqual([])
  })
})
