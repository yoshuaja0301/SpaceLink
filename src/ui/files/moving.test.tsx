/** A folder that is moved, and what goes wrong on the way: a failure, another vault, a page that is closed. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { FileExplorer } from '../FileExplorer'
import { bases } from '../packs/bases'
import { canvas } from '../packs/canvas'
import { files } from '../packs/files'
import { moveFolder, moveInto, useEmptyFolders } from './folders'
import MoveDialog from './MoveDialog'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const said = (): string[] => store().toasts.map((toast) => toast.message)
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const pathsOf = (vault: VaultAdapter): Promise<string[]> => vault.list().then((all) => all.map((file) => file.path).sort())

const row = (path: string): HTMLElement => document.querySelector<HTMLElement>(`[role="treeitem"][data-path="${path}"]`)!

const booksOf = (many: number): Record<string, string> => Object.fromEntries(Array.from({ length: many }, (_, nth) => [`Books/b${nth}.md`, `b${nth}`]))

/** Each call of these takes so long, as with a server. */
function slowly(vault: VaultAdapter, ms: number, ...names: ('rename' | 'read' | 'write')[]): VaultAdapter {
  for (const name of names) {
    const does = vault[name]!.bind(vault) as (...all: unknown[]) => Promise<unknown>
    Object.assign(vault, { [name]: async (...all: unknown[]) => (await pause(ms), does(...all)) })
  }
  return vault
}

const everyPack = (): void => void [bases, canvas, files].forEach((pack) => pack.background && render(createElement(pack.background)))

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
  useEmptyFolders.setState({ folders: [] })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('a folder of which not all can be moved', () => {
  const BASE = 'filters: file.inFolder("Books")\n'
  async function half() {
    const vault = createMemoryVault({ ...booksOf(10), 'Shelf/x.md': 'x', 'hub.md': '[[Books/b0]] [[Books/b9]]', 'All.base': BASE }, { name: 'Half' })
    const rename = vault.rename.bind(vault)
    const state = { calls: 0, isAway: true }
    vault.rename = async (from, to) => {
      state.calls += 1
      if (state.isAway && state.calls > 3) throw new Error('Could not reach the server')
      return rename(from, to)
    }
    await act(() => store().openVault(vault))
    everyPack()
    return { vault, state }
  }

  it('is said to be there only once all of it is, and the same move can be done again', async () => {
    const { vault, state } = await half()
    const onClose = vi.fn()
    render(<MoveDialog detail={{ path: 'Books', isFolder: true }} onClose={onClose} />)
    const shelf = (): void => void fireEvent.click(screen.getByRole('option', { name: 'Shelf' }))
    shelf()
    await waitFor(() => expect(said()).toContain('3 of 10 files are in "Shelf/Books" now. 7 could not be moved. Move the folder there again to go on.'))
    expect(onClose).not.toHaveBeenCalled()
    expect(said().some((one) => one.startsWith('Moved'))).toBe(false)
    expect(await vault.read('hub.md')).toBe('[[Shelf/Books/b0]] [[Books/b9]]')
    await act(() => pause(500))
    expect(await vault.read('All.base')).toBe(BASE)

    state.isAway = false
    shelf()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect((await pathsOf(vault)).filter((path) => path.startsWith('Books/'))).toEqual([])
    expect(await vault.read('hub.md')).toBe('[[Shelf/Books/b0]] [[Shelf/Books/b9]]')
    await waitFor(async () => expect(await vault.read('All.base')).toBe('filters: file.inFolder("Shelf/Books")\n'))
    // It is over: a folder of that name is one like any other now.
    await act(() => store().createNote('Books/new.md', 'new'))
    expect(await moveInto('Books', 'Shelf', true)).toBe(false)
    expect(said().at(-1)).toBe('A folder named Books already exists there')
  })

  it('can be given its new name again in the list of files', async () => {
    const { vault, state } = await half()
    render(<FileExplorer />)
    const name = async (): Promise<void> => {
      act(() => row('Books').focus())
      fireEvent.keyDown(row('Books'), { key: 'F2' })
      const field = screen.getByRole('textbox')
      fireEvent.change(field, { target: { value: 'Novels' } })
      fireEvent.keyDown(field, { key: 'Enter' })
    }
    await name()
    await waitFor(() => expect(said().some((one) => one.startsWith('3 of 10 files are in "Novels" now.'))).toBe(true))
    state.isAway = false
    await name()
    await waitFor(async () => expect((await pathsOf(vault)).filter((path) => path.startsWith('Novels/'))).toHaveLength(10))
  })
})

describe('another vault that is opened meanwhile', () => {
  const FILES = { ...booksOf(6), 'Shelf/x.md': 'x', 'hub.md': '[[Books/b0]] [[Books/b1]] [[Books/b5]]' }

  it('is left alone, and the links follow once the first is open again', async () => {
    const first = slowly(createMemoryVault(FILES, { name: 'First' }), 100, 'rename')
    const second = createMemoryVault(FILES, { name: 'Second' })
    await act(() => store().openVault(first))
    everyPack()
    const moving = moveInto('Books', 'Shelf', true)
    await act(() => pause(250))
    await act(() => store().openVault(second))
    // What is renamed here has its links follow at once, though the last file is still on its way over there.
    await act(() => store().renameNote('Books/b5.md', 'b6.md'))
    expect(await second.read('hub.md')).toBe('[[Books/b0]] [[Books/b1]] [[b6]]')
    expect(await moving).toBe(false)
    expect(await pathsOf(second)).toEqual([...Object.keys(FILES).filter((path) => path !== 'Books/b5.md'), 'b6.md'].sort())
    const there = (await pathsOf(first)).filter((path) => path.startsWith('Shelf/Books/'))
    expect(there.length).toBeGreaterThan(1)
    expect(there.length).toBeLessThan(6)
    expect(said()).toContain('Another vault was opened while "Books" was on its way. Open that vault again, and the links to it will follow.')

    await act(() => store().openVault(first))
    await waitFor(async () => expect(await first.read('hub.md')).toBe('[[Shelf/Books/b0]] [[Shelf/Books/b1]] [[Books/b5]]'), { timeout: 3_000 })
    await waitFor(() => expect(said().at(-1)).toMatch(/^Moving "Books" was cut short: \d of 6 files are in "Shelf\/Books"\. Move the folder there again to go on\.$/))
    expect(await moveInto('Books', 'Shelf', true)).toBe(true)
    expect(await first.read('hub.md')).toBe('[[Shelf/Books/b0]] [[Shelf/Books/b1]] [[Shelf/Books/b5]]')
  })

  it('loses none of its files to a folder that is deleted in the first', async () => {
    const first = createMemoryVault(FILES, { name: 'First' })
    const remove = first.remove.bind(first)
    first.remove = async (path, ...more) => (await pause(80), remove(path, ...more))
    const second = createMemoryVault(FILES, { name: 'Second' })
    await act(() => store().openVault(first))
    render(<FileExplorer />)
    act(() => row('Books').focus())
    fireEvent.keyDown(row('Books'), { key: 'Delete' })
    fireEvent.click(await screen.findByRole('button', { name: 'Delete folder Books' }))
    await act(() => pause(120))
    await act(() => store().openVault(second))
    await act(() => pause(800))
    expect(await pathsOf(second)).toEqual(Object.keys(FILES).sort())
  })
})

describe('a page that is closed meanwhile', () => {
  const FILES = {
    ...booksOf(6),
    'Shelf/x.md': 'x',
    'hub.md': '[[Books/b0]] [[Books/b1]] [[Books/b5]]',
    'All.base': 'filters: file.hasLink("Books/b0") || file.inFolder("Books")\n',
    'Map.canvas': '{"nodes":[{"id":"a","type":"file","file":"Books/b0.md","x":0,"y":0,"width":10,"height":10}],"edges":[]}',
  }
  /** What the disk and the browser hold when the page is gone after `ms`; then it is opened anew. */
  async function closedAfter(ms: number) {
    const vault = slowly(createMemoryVault(FILES, { name: 'Notes' }), 100, 'rename')
    await act(() => store().openVault(vault))
    everyPack()
    const moving = moveInto('Books', 'Shelf', true)
    await act(() => pause(ms))
    const disk = Object.fromEntries(await Promise.all((await pathsOf(vault)).map(async (path) => [path, await vault.read(path)] as const)))
    const kept = JSON.stringify({ ...localStorage })
    await moving
    await act(() => pause(1_000))
    cleanup()
    localStorage.clear()
    for (const [key, value] of Object.entries(JSON.parse(kept) as Record<string, string>)) localStorage.setItem(key, value)
    useAppStore.setState(PRISTINE, true)
    const again = createMemoryVault(disk, { name: 'Notes' })
    return again
  }

  it('leaves the links to follow when the vault is opened again', async () => {
    const vault = await closedAfter(350)
    const moved = (await pathsOf(vault)).filter((path) => path.startsWith('Shelf/Books/'))
    expect(moved.length).toBeGreaterThan(1)
    expect(moved.length).toBeLessThan(6)
    expect(await vault.read('hub.md')).toBe(FILES['hub.md'])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 100_000)
    await act(() => store().openVault(vault))
    everyPack()
    await waitFor(async () => expect(await vault.read('hub.md')).toBe('[[Shelf/Books/b0]] [[Shelf/Books/b1]] [[Books/b5]]'), { timeout: 3_000 })
    await waitFor(async () => expect(await vault.read('Map.canvas')).toContain('Shelf/Books/b0.md'), { timeout: 3_000 })
    // Not all of the folder is there, so what shows the folder stays.
    await waitFor(async () => expect(await vault.read('All.base')).toBe('filters: file.hasLink("Shelf/Books/b0") || file.inFolder("Books")\n'), { timeout: 3_000 })
    expect(await moveInto('Books', 'Shelf', true)).toBe(true)
    expect(await vault.read('hub.md')).toBe('[[Shelf/Books/b0]] [[Shelf/Books/b1]] [[Shelf/Books/b5]]')
    await waitFor(async () => expect(await vault.read('All.base')).toBe('filters: file.hasLink("Shelf/Books/b0") || file.inFolder("Shelf/Books")\n'), { timeout: 3_000 })
  })

  it('asks before the page is left while a folder is on its way, and not after it', async () => {
    const vault = slowly(createMemoryVault(FILES, { name: 'Notes' }), 30, 'rename')
    await act(() => store().openVault(vault))
    const leaves = (): boolean => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    const moving = moveFolder('Books', 'Novels')
    expect(leaves()).toBe(false)
    await act(() => moving.then(() => undefined))
    expect(leaves()).toBe(true)
    await waitFor(() => expect(Object.keys(localStorage).filter((key) => key.includes('.moves') && localStorage.getItem(key) !== '[]')).toEqual([]))
  })
})

describe('a folder no link can name', () => {
  const FILES = {
    'A/Plan.md': 'the right one',
    'A/pic.png': '1',
    'Z/Plan.md': 'another',
    'Z/pic.png': '2',
    'C#/x.md': 'x',
    'n.md': '[[A/Plan]] and [[A/Plan|it]], ![](A/pic.png)',
    'All.base': 'filters: file.hasLink("A/Plan") || file.hasLink("A/pic.png") || file == link("[[A/Plan]]")\n',
  }
  it('is said when a note is put there, with the links that open another now, and bases follow', async () => {
    const vault = createMemoryVault(FILES)
    await act(() => store().openVault(vault))
    everyPack()
    expect(await moveInto('A/Plan.md', 'C#', false)).toBe(true)
    expect(said()).toEqual([
      '2 links could not follow, and open something else of that name now.',
      '[[Links]] cannot name the folder "C#" because of the "#" in it. They find its notes by their names alone.',
    ])
    await store().renameFile('A/pic.png', 'C#/pic.png')
    expect(await vault.read('n.md')).toBe('[[A/Plan]] and [[A/Plan|it]], ![](C%23/pic.png)')
    await waitFor(async () => expect(await vault.read('All.base')).toBe('filters: file.hasLink("C#/Plan.md") || file.hasLink("C#/pic.png") || file == link("[[C#/Plan.md]]")\n'), { timeout: 3_000 })
    // And back.
    await moveInto('C#/Plan.md', 'A', false)
    await waitFor(async () => expect(await vault.read('All.base')).toBe('filters: file.hasLink("A/Plan.md") || file.hasLink("C#/pic.png") || file == link("[[A/Plan.md]]")\n'), { timeout: 3_000 })
  })

  it('is said when a folder is put there, and not of what was in it already', async () => {
    await act(() => store().openVault(createMemoryVault({ ...FILES, 'C#/In/y.md': 'y' })))
    expect(await moveInto('A', 'C#', true)).toBe(true)
    expect(said()).toEqual([
      'Updated the links in 1 note. 2 links could not follow, and open something else of that name now.',
      '[[Links]] cannot name the folder "C#" because of the "#" in it. They find its notes by their names alone.',
    ])
    useAppStore.setState({ toasts: [] })
    expect(await moveInto('C#/x.md', 'C#/In', false)).toBe(true)
    expect(said()).toEqual([])
  })
})

describe('files that are renamed one after the other', () => {
  it('are followed by every base and canvas, however long a round of them takes', async () => {
    const others = Object.fromEntries(
      Array.from({ length: 8 }, (_, nth) => [
        [`a${nth}.base`, 'filters: file.hasLink("Other")\n'],
        [`a${nth}.canvas`, '{"nodes":[{"id":"a","type":"text","text":"[[Other]]","x":0,"y":0,"width":10,"height":10}],"edges":[]}'],
      ]).flat(),
    )
    const vault = createMemoryVault(
      { ...others, 'Other.md': 'o', 'Dune.md': 'd', 'z.base': 'filters: file.hasLink("Dune")\n', 'z.canvas': '{"nodes":[{"id":"a","type":"text","text":"see [[Dune]]","x":0,"y":0,"width":10,"height":10},{"id":"b","type":"file","file":"Dune.md","x":0,"y":0,"width":10,"height":10}],"edges":[]}' },
      { name: 'Slow' },
    )
    await act(() => store().openVault(slowly(vault, 60, 'read', 'write')))
    everyPack()
    for (const [from, to] of [['Other.md', 'Another.md'], ['Dune.md', 'Dune 1.md'], ['Dune 1.md', 'Dune 2.md']] as const) {
      expect(await store().renameNote(from, to)).toBe(true)
      await act(() => pause(400))
    }
    await waitFor(async () => expect(await vault.read('z.base')).toBe('filters: file.hasLink("Dune 2")\n'), { timeout: 9_000 })
    await waitFor(async () => expect(await vault.read('z.canvas')).toMatch(/see \[\[Dune 2\]\][^]*"Dune 2\.md"/), { timeout: 9_000 })
  }, 25_000)

  it('are followed also when the second name is on its way as the round begins', async () => {
    const vault = createMemoryVault({ 'Dune.md': 'd', 'z.base': 'filters: file.hasLink("Dune")\n' }, { name: 'Slow' })
    await act(() => store().openVault(slowly(vault, 500, 'rename')))
    everyPack()
    await store().renameNote('Dune.md', 'Dune 1.md')
    await act(() => pause(100))
    await store().renameNote('Dune 1.md', 'Dune 2.md')
    await waitFor(async () => expect(await vault.read('z.base')).toBe('filters: file.hasLink("Dune 2")\n'), { timeout: 3_000 })
  })
})
