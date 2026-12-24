import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { askToRenameProperty, putRenameAway } from './renameProperty'
import { askForTagToRename, askToRenameTag, putTagRenameAway, undoTagRename, useTagRename } from './renameTag'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const now = () => renderHook(() => useTagRename()).result.current

let vault: VaultAdapter

async function open(files: Record<string, string>, patch: Partial<VaultAdapter> = {}): Promise<void> {
  vault = Object.assign(createMemoryVault(files), patch)
  await store().openVault(vault)
  useAppStore.setState({ toasts: [] })
}

const prompt = () => vi.waitFor(() => expect(store().dialog?.kind).toBe('prompt'))

/** Answer the two questions; gives what the second one said. */
async function rename(from: string, to: string, sure = true): Promise<string | undefined> {
  const done = askToRenameTag(from)
  await prompt()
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

const canvasOf = (text: string): string => JSON.stringify({ nodes: [{ id: 'a', type: 'text', text, x: 0, y: 0, width: 9, height: 9 }], edges: [] })

beforeEach(() => {
  localStorage.clear()
  putRenameAway()
  putTagRenameAway()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})

describe('another name for a tag', () => {
  const FILES = {
    'a.md': 'Do #work and #Work/plan, not `#work` or #workshop\r\n',
    'b.md': '---\r\ntags: work, home\r\n---\r\n#job',
    'c.md': '[x](x.md#work) [[x#work]] <https://a.example/#work> %%#work%%',
    'Tasks.base': 'filters: file.hasTag("work")\nviews:\n  - type: table\n    name: A\n',
    'Odd.base': 'filters: file.tags.join(" ") == "work"\nviews:\n  - type: table\n    name: A\n',
  }

  it('asks once, changes the notes and the bases in the vault, and takes it back', async () => {
    await open(FILES)
    expect(await rename('work', '#job')).toBe(
      'Rename "#work" to "#job" in 2 notes? #Work/plan goes along. "#job" is there already. Both become one, and only Undo can part them. ' +
        '1 base uses the name and is changed as well. "Odd.base" uses it in a way that is not changed.',
    )
    expect(await vault.read('a.md')).toBe('Do #job and #job/plan, not `#work` or #workshop\r\n')
    expect(await vault.read('b.md')).toBe('---\r\ntags: job, home\r\n---\r\n#job')
    expect(await vault.read('c.md')).toBe(FILES['c.md'])
    expect(await vault.read('Tasks.base')).toContain('file.hasTag("job")')
    expect(await vault.read('Odd.base')).toBe(FILES['Odd.base'])
    expect(now()).toMatchObject({ state: 'done', rest: null, said: 'Renamed in 2 notes. 1 base was changed as well.' })
    expect(store().dirty.size).toBe(0)

    await undoTagRename()
    for (const [path, text] of Object.entries(FILES)) expect(await vault.read(path)).toBe(text)
    expect(now()).toMatchObject({ state: 'undone', said: '2 are back. 1 base was changed as well.' })
  })

  it('does nothing without a yes', async () => {
    await open(FILES)
    await rename('work', 'job', false)
    expect(await vault.read('a.md')).toBe(FILES['a.md'])
    expect(now()).toBeNull()
  })

  it('asks again for a name that cannot be, with why and with what was typed', async () => {
    await open(FILES)
    const done = askToRenameTag('work')
    await prompt()
    store().resolveDialog('my job')
    await vi.waitFor(() => expect(store().dialog).toMatchObject({ initial: 'my job', message: 'This cannot be a tag. Use letters, digits, - _ and /.' }))
    store().resolveDialog('#work')
    await vi.waitFor(() => expect(store().dialog).toMatchObject({ initial: '#work', message: 'This is its name already.' }))
    store().resolveDialog(null)
    await done
    expect(now()).toBeNull()
  })

  it('leaves what may not be changed or cannot be, and says so', async () => {
    const files = { 'a.md': '#work', 'Private/b.md': '#work', 'odd.md': '---\ntags: [work, {a: b}]\n---\n' }
    await open(files, { accessOf: (path) => (path.startsWith('Private/') ? 'read' : 'write') })
    const write = vi.spyOn(vault, 'write')
    expect(await rename('work', 'job')).toBe(
      'Rename "#work" to "#job" in 3 notes? You can read 1 of them but not change it. 1 is written in a way SpaceLink cannot change safely.',
    )
    expect(write.mock.calls.map(([path]) => path)).toEqual(['a.md'])
    expect(now()).toMatchObject({ rest: 'work', said: 'Renamed in 1 note. 2 were left as they are.' })

    await rename('odd', 'even')
    expect(toasts()).toContain('No note has #odd.')
  })

  it('says why when nothing can be changed', async () => {
    await open({ 'a.md': '#work' }, { accessOf: () => 'read' })
    await rename('work', 'job')
    expect(toasts()).toEqual(['No note can be changed. You can read 1 of them but not change it.'])
    await open({ 'a.md': '#work' }, { writable: false })
    await askToRenameTag('work')
    expect(toasts()).toEqual(['This vault is read-only.'])
  })

  it.each<[string, string]>([
    ['Bookmarks.md', '- [Work](spacelink:search?q=tag%3Awork%2Fplan)'],
    ['Plan.canvas', canvasOf('A card with #Work')],
  ])('says that %s keeps it', async (path, text) => {
    await open({ 'a.md': '#work', [path]: text })
    await rename('work', 'job')
    expect(now()!.said).toBe('Renamed in 1 note. Your bookmarks and canvases are not changed.')
    expect(await vault.read(path)).toBe(text)
  })

  it('does not say it of a canvas or a bookmark without it', async () => {
    await open({ 'a.md': '#work', 'Bookmarks.md': '- [x](spacelink:search?q=work)', 'Plan.canvas': canvasOf('#workshop `#work`') })
    await rename('work', 'job')
    expect(now()!.said).toBe('Renamed in 1 note.')
  })
})

describe('with others who write', () => {
  it('goes once into each note where the new name has the old one in it', async () => {
    const files = Object.fromEntries(Array.from({ length: 70 }, (_, n) => [`${n}.md`, `#work and #work/plan ${n}`]))
    await open(files)
    asServer(vault)
    // One was changed by another device since this one read it, and one while it was on its way.
    await vault.write('3.md', '#work and #work/plan 3, more')
    const write = vault.write
    let isLate = true
    vault.write = async (path, text, base) => {
      if (path === '5.md' && isLate) {
        isLate = false
        await write(path, '#work and #work/plan 5, more')
      }
      return write(path, text, base)
    }
    await rename('work', 'work/old')
    for (const n of [0, 3, 5, 69]) {
      expect(await vault.read(`${n}.md`)).toBe(`#work/old and #work/old/plan ${n}${n === 3 || n === 5 ? ', more' : ''}`)
    }
    expect((await vault.list()).filter(({ path }) => path.includes('conflict'))).toEqual([])
    expect(now()!.said).toBe('Renamed in 70 notes.')

    await undoTagRename()
    for (const [path, text] of Object.entries(files)) {
      expect(await vault.read(path)).toBe(text + (path === '3.md' || path === '5.md' ? ', more' : ''))
    }
    expect(now()!.said).toBe('70 are back.')
  })

  it('and once back, where the old name has the new one in it', async () => {
    const files = { 'a.md': '#work/old', 'b.md': '#work/old #work/old/old' }
    await open(files)
    await rename('work/old', 'work')
    expect(await vault.read('b.md')).toBe('#work #work/old')
    await undoTagRename()
    for (const [path, text] of Object.entries(files)) expect(await vault.read(path)).toBe(text)
  })

  it('keeps what is being typed', async () => {
    await open({ 'a.md': '#work' })
    store().setNoteContent('a.md', '#work and what I type')
    await rename('work', 'job')
    expect(store().notes.get('a.md')!.content).toBe('#job and what I type')
  })

  it('takes back what was only written on in, and leaves what cannot be told', async () => {
    await open({ 'a.md': '#work', 'b.md': '#work #job', 'c.md': '#work', 'gone.md': '#work' })
    await rename('work', 'job')
    store().setNoteContent('a.md', '#job and more')
    store().setNoteContent('b.md', '#job #job and more')
    store().setNoteContent('c.md', '#job #job')
    await store().deleteNote('gone.md')
    await undoTagRename()
    expect(store().notes.get('a.md')!.content).toBe('#work and more')
    expect(store().notes.get('b.md')!.content).toBe('#job #job and more')
    expect(store().notes.get('c.md')!.content).toBe('#job #job')
    expect(now()).toMatchObject({ state: 'undone', rest: 'job', said: '1 is back. 3 were changed since and are left as they are.' })
  })

  it('does not say that a note was changed when it may not be any more', async () => {
    let may = true
    await open({ 'a.md': '#work', 'b.md': '#work' }, { accessOf: (path) => (may || path === 'a.md' ? 'write' : 'read') })
    await rename('work', 'job')
    may = false
    await undoTagRename()
    expect(now()!.said).toBe('1 is back. 1 could not be changed back.')
    expect(await vault.read('b.md')).toBe('#job')
  })

  it('leaves a base that was changed since', async () => {
    const base = 'filters: file.hasTag("work")\nviews:\n  - type: table\n    name: A\n'
    await open({ 'a.md': '#work', 'All.base': base })
    await rename('work', 'job')
    const since = `${await vault.read('All.base')}    limit: 5\n`
    await vault.write('All.base', since)
    await undoTagRename()
    expect(await vault.read('All.base')).toBe(since)
    expect(now()!.said).toBe('1 is back. "All.base" could not be changed back.')
  })

  it('stops when nothing gets through, and loses nothing', async () => {
    const files = Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`${n}.md`, `#work ${n}`]))
    await open(files)
    const write = vi.spyOn(vault, 'write').mockRejectedValue(new Error('offline'))
    await rename('work', 'work/old')
    expect(write.mock.calls.length).toBeLessThan(20)
    expect(now()).toMatchObject({ rest: 'work', said: 'Renamed in 0 notes. 200 could not be saved.' })
    for (const [path, text] of Object.entries(files)) expect(store().notes.get(path)!.content).toBe(text)
  })

  it('leaves no copy of a note that another device changed while nothing got through', async () => {
    await open({ 'a.md': '#work a', 'b.md': '#work b' })
    asServer(vault)
    const { write } = vault
    vault.write = () => Promise.reject(new Error('offline'))
    store().setNoteContent('b.md', '#work b, and what I type')
    await rename('work', 'job')
    expect(now()!.said).toBe('Renamed in 0 notes. 2 could not be saved.')
    vault.write = write
    for (const name of ['a', 'b']) await write(`${name}.md`, `#work ${name}, from elsewhere`)
    await store().saveAll()
    expect(store().notes.get('a.md')!.content).toBe('#work a, from elsewhere')
    // What was typed is in one place at least.
    expect((await vault.list()).map(({ path }) => path).sort()).toEqual(['a.md', 'b (conflict).md', 'b.md'])
    expect(await vault.read('b (conflict).md')).toBe('#work b, and what I type')
  })

  it('stops when another vault is opened', async () => {
    await open(Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`${n}.md`, `#work ${n}`])))
    const other = createMemoryVault({ '199.md': '#work' })
    const write = vault.write.bind(vault)
    let writes = 0
    vault.write = async (path, text, base) => {
      writes += 1
      if (writes === 10) await store().openVault(other)
      return write(path, text, base)
    }
    await rename('work', 'job')
    expect(await other.read('199.md')).toBe('#work')
    expect(now()).toBeNull()
  })

  it('does one thing at a time, a property as well', async () => {
    await open({ 'a.md': '---\nx: 1\n---\n#work' })
    const write = vault.write.bind(vault)
    let letGo = (): void => {}
    const held = new Promise<void>((resolve) => (letGo = resolve))
    vault.write = async (path, text, base) => {
      await held
      return write(path, text, base)
    }
    const done = rename('work', 'job')
    await vi.waitFor(() => expect(now()?.state).toBe('working'))
    for (const start of [() => askToRenameProperty('x'), () => askToRenameTag('work'), undoTagRename]) {
      useAppStore.setState({ toasts: [] })
      await start()
      expect(toasts()).toEqual(['Something else is being renamed. Try again when it is done.'])
    }
    letGo()
    await done
    expect(now()!.state).toBe('done')
  })
})

describe('the command', () => {
  it('asks which tag, in any case, and takes the one that is looked for', async () => {
    await open({ 'a.md': '#Work/plan' })
    useAppStore.setState({ searchQuery: 'tag:work' })
    const done = askForTagToRename()
    await prompt()
    expect(store().dialog).toMatchObject({ initial: 'work' })
    store().resolveDialog('#work')
    await vi.waitFor(() => expect(store().dialog).toMatchObject({ title: 'Rename "#Work" everywhere' }))
    store().resolveDialog(null)
    await done
    const none = askForTagToRename()
    await prompt()
    store().resolveDialog('nothing')
    await none
    expect(toasts()).toEqual(['No note has #nothing.'])
  })
})
