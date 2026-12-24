/**
 * A base on the screen: what is chosen in a menu is one small change in the
 * file, what is typed in a cell is one line of a note, and neither is lost.
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { documentAt } from '../../state/documents'
import { useAppStore } from '../../state/store'
import type { VaultAdapter } from '../../types'
import { useHotkeys } from '../useHotkeys'
import { askBase } from './baseEvents'
import { BaseEmbed, BaseView } from './BaseView'

const PRISTINE = useAppStore.getState()
const BASE = `# My books
filters:
  and:
    - file.inFolder("Books")
views:
  - type: table
    name: Shelf # the one I use
    order:
      - file.name
      - status
      - pages
      - read
      - tags
      - due
  - type: list
    name: Lines
    order: [file.name, status]
  - type: map
    name: Where
    zoom: 3
    order: [file.name]
`
const NOTES = {
  'Home.md': '# Home',
  'Books/Dune.md': '---\n# mine\nstatus: reading\npages: 412\nread: false\ntags: [sf, classic]\ndue: 2026-01-02\n---\nSand.\n',
  'Books/Emma.md': '---\nstatus: done\npages: 474\nread: true\n---\n',
  'Books/Ulysses.md': '---\npages: 730\n---\n',
}
let vault: VaultAdapter

async function open(options: { base?: string; notes?: Record<string, string>; writable?: boolean; subpath?: string } = {}) {
  vault = createMemoryVault({ ...(options.notes ?? NOTES), 'Books.base': options.base ?? BASE }, { writable: options.writable ?? true })
  await useAppStore.getState().openVault(vault)
  useAppStore.getState().openFile('Books.base')
  const paneId = useAppStore.getState().activePaneId
  const shown = render(<BaseView path="Books.base" paneId={paneId} {...(options.subpath ? { subpath: options.subpath } : {})} />)
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
  await screen.findByRole('toolbar', { name: 'Base' })
  return shown
}
const grid = (): HTMLElement => screen.getByRole('grid')
const names = (): string[] => screen.getAllByRole('rowheader').map((cell) => cell.textContent ?? '')
const key = (name: string, more: object = {}): boolean => fireEvent.keyDown(grid(), { key: name, ...more })
const active = (): string => document.getElementById(grid().getAttribute('aria-activedescendant')!)?.textContent ?? ''
const text = (): string => documentAt('Books.base')!.text
const note = (path: string): string => useAppStore.getState().notes.get(path)!.content
const toasts = (): string[] => useAppStore.getState().toasts.map((toast) => toast.message)
/** The lines of `after` that are not in `before`, and the other way round. */
const differs = (before: string, after: string): [string[], string[]] => {
  const [a, b] = [before.split('\n'), after.split('\n')]
  return [a.filter((line) => !b.includes(line)), b.filter((line) => !a.includes(line))]
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the table', () => {
  it('shows the files, with each value as what it is', async () => {
    await open()
    expect(names()).toEqual(['Dune', 'Emma', 'Ulysses'])
    expect(screen.getByRole('button', { name: '3 files' })).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'read of Emma' }).checked).toBe(true)
    expect([...grid().querySelectorAll('.base-chip')].map((chip) => chip.textContent)).toEqual(['sf', 'classic'])
  })

  it('sorts by a click on a head, turns, and lets go, and the file has it', async () => {
    await open()
    const head = (): HTMLElement => screen.getByRole('columnheader', { name: /pages/ })
    const press = (): void => void (fireEvent.mouseDown(head()), fireEvent.click(head()))
    press()
    expect(head().getAttribute('aria-sort')).toBe('ascending')
    press()
    expect(names()).toEqual(['Ulysses', 'Emma', 'Dune'])
    expect(text()).toContain('DESC')
    press()
    expect(text()).toBe(BASE)
  })

  it('changes one line of a note by typing in a cell', async () => {
    await open()
    grid().focus()
    key('ArrowRight')
    expect(active()).toBe('reading')
    key('d')
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'status of Dune' })
    expect(field.value).toBe('d')
    fireEvent.change(field, { target: { value: 'done' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(note('Books/Dune.md')).toBe(NOTES['Books/Dune.md'].replace('reading', 'done')))
    // On to the next row, with the keys still in the table.
    expect(active()).toBe('done')
    expect(document.activeElement).toBe(grid())
  })

  it('gives up with Escape, goes on with Tab, and keeps what was typed when it is left', async () => {
    await open()
    grid().focus()
    key('ArrowRight')
    key('Enter')
    let field = screen.getByRole<HTMLInputElement>('textbox', { name: 'status of Dune' })
    expect(field.value).toBe('reading')
    fireEvent.change(field, { target: { value: 'nothing' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(note('Books/Dune.md')).toBe(NOTES['Books/Dune.md'])

    key('ArrowRight')
    key('Enter')
    field = screen.getByRole<HTMLInputElement>('textbox', { name: 'pages of Dune' })
    fireEvent.change(field, { target: { value: '500' } })
    fireEvent.keyDown(field, { key: 'Tab' })
    await waitFor(() => expect(note('Books/Dune.md')).toContain('pages: 500'))

    key('ArrowRight')
    key('Enter')
    field = screen.getByRole<HTMLInputElement>('textbox', { name: 'tags of Dune' })
    expect(field.value).toBe('sf, classic')
    fireEvent.change(field, { target: { value: 'sf' } })
    fireEvent.blur(field)
    await waitFor(() => expect(note('Books/Dune.md')).toContain('tags: [sf]'))
  })

  it('saves what is typed in a cell when the tab goes', async () => {
    const { unmount } = await open()
    grid().focus()
    key('ArrowRight')
    key('x')
    unmount()
    await waitFor(() => expect(note('Books/Dune.md')).toContain('status: x'))
  })

  it('has a date field for a date, also in a cell without one', async () => {
    await open()
    grid().focus()
    key('End')
    key('Enter')
    const field = screen.getByLabelText<HTMLInputElement>('due of Dune')
    expect([field.type, field.value]).toEqual(['date', '2026-01-02'])
    fireEvent.keyDown(field, { key: 'Escape' })
    key('ArrowDown')
    key('Enter')
    fireEvent.change(screen.getByLabelText('due of Emma'), { target: { value: '2026-03-04' } })
    fireEvent.keyDown(screen.getByLabelText('due of Emma'), { key: 'Enter' })
    await waitFor(() => expect(note('Books/Emma.md')).toContain('due: 2026-03-04'))
  })

  it('ticks with the space bar, empties with Delete, and takes both back', async () => {
    await open()
    grid().focus()
    for (let i = 0; i < 3; i += 1) key('ArrowRight')
    key(' ')
    await waitFor(() => expect(note('Books/Dune.md')).toContain('read: true'))
    key('ArrowLeft')
    key('ArrowDown', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    key('Delete')
    await waitFor(() => expect(note('Books/Ulysses.md')).toMatch(/pages:\n/))
    expect(note('Books/Emma.md')).toMatch(/pages:\n/)
    key('z', { ctrlKey: true })
    await waitFor(() => expect(note('Books/Ulysses.md')).toBe(NOTES['Books/Ulysses.md']))
    await waitFor(() => expect(note('Books/Emma.md')).toBe(NOTES['Books/Emma.md']))
    await waitFor(() => expect(note('Books/Dune.md')).toContain('pages: 412'))
    key('z', { ctrlKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toBe(NOTES['Books/Dune.md']))
  })

  it('does not take back what was changed again since', async () => {
    await open()
    grid().focus()
    for (let i = 0; i < 3; i += 1) key('ArrowRight')
    key(' ')
    await waitFor(() => expect(note('Books/Dune.md')).toContain('read: true'))
    await act(async () => void (await useAppStore.getState().changeNote('Books/Dune.md', (now) => now.replace('read: true', 'read: maybe'))))
    key('z', { ctrlKey: true })
    await waitFor(() => expect(toasts()).toContain('That change was changed again since. Nothing was undone.'))
    expect(note('Books/Dune.md')).toContain('read: maybe')
  })

  it('takes a change back where something else was typed in the note since', async () => {
    await open()
    grid().focus()
    for (let i = 0; i < 3; i += 1) key('ArrowRight')
    key(' ')
    await waitFor(() => expect(note('Books/Dune.md')).toContain('read: true'))
    await act(async () => void (await useAppStore.getState().changeNote('Books/Dune.md', (now) => `${now}More.\n`)))
    key('z', { ctrlKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toBe(`${NOTES['Books/Dune.md']}More.\n`))
  })

  it('keeps a text that could not be saved, and says so', async () => {
    await open()
    grid().focus()
    key('ArrowRight')
    vi.spyOn(useAppStore.getState(), 'changeNote').mockResolvedValue('failed')
    key('Enter')
    fireEvent.change(screen.getByRole('textbox', { name: 'status of Dune' }), { target: { value: 'lent to Ann' } })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'status of Dune' }), { key: 'Enter' })
    await waitFor(() => expect(screen.getByTitle('This has not been saved.').textContent).toBe('lent to Ann'))
    key('ArrowUp')
    key('Enter')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'status of Dune' }).value).toBe('lent to Ann')
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'status of Dune' }), { key: 'Escape' })
    expect(screen.queryByTitle('This has not been saved.')).toBeNull()
  })

  const GROUPED = BASE.replace('    name: Shelf # the one I use\n', '    name: Shelf\n    groupBy:\n      property: status\n      direction: ASC\n')
  const elsewhere = (path: string, change: (now: string) => string): Promise<void> =>
    act(async () => {
      await useAppStore.getState().changeNote(path, change)
      await new Promise((resolve) => setTimeout(resolve, 400))
    })

  it('leaves the field and what is typed in it alone when its row goes to another group', async () => {
    await open({ base: GROUPED })
    fireEvent.doubleClick(screen.getByText('412'))
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'pages of Dune' })
    fireEvent.change(field, { target: { value: '41' } })
    await elsewhere('Books/Dune.md', (now) => now.replace('status: reading', 'status: bought'))
    expect(screen.getByRole('textbox', { name: 'pages of Dune' })).toBe(field)
    expect(field.value).toBe('41')
    expect(document.activeElement).toBe(field)
    expect(note('Books/Dune.md')).toContain('pages: 412')
  })

  const UNLESS_GONE = BASE.replace('    - file.inFolder("Books")', '    - file.inFolder("Books")\n    - status != "gone"')
  const goes = (now: string): string => now.replace('status: reading', 'status: gone')

  it('saves what was typed when the row goes out of the view', async () => {
    await open({ base: UNLESS_GONE })
    fireEvent.doubleClick(screen.getByText('412'))
    fireEvent.change(screen.getByRole('textbox', { name: 'pages of Dune' }), { target: { value: '41' } })
    await elsewhere('Books/Dune.md', goes)
    expect(names()).toEqual(['Emma', 'Ulysses'])
    await waitFor(() => expect(note('Books/Dune.md')).toBe(goes(NOTES['Books/Dune.md']).replace('412', '41')))
  })

  it('hears the keys again when a field nothing was typed in went with its row', async () => {
    await open({ base: UNLESS_GONE })
    fireEvent.doubleClick(screen.getByText('412'))
    await elsewhere('Books/Dune.md', goes)
    expect(names()).toEqual(['Emma', 'Ulysses'])
    grid().focus()
    key('Home')
    expect(active()).toBe('Emma')
    key('ArrowRight')
    expect(active()).toBe('done')
  })

  it('asks before the page goes with what is typed in a cell, and saves it meanwhile', async () => {
    const leave = (): boolean => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    await open()
    fireEvent.doubleClick(screen.getByText('412'))
    expect(leave()).toBe(false)
    fireEvent.change(screen.getByRole('textbox', { name: 'pages of Dune' }), { target: { value: '44' } })
    let asked = false
    act(() => void (asked = leave()))
    expect(asked).toBe(true)
    // On its way to the vault, and not there yet.
    expect(leave()).toBe(true)
    await waitFor(() => expect(note('Books/Dune.md')).toContain('pages: 44'))
    await waitFor(() => expect(leave()).toBe(false))
  })

  it('says what was typed when the note itself is deleted meanwhile', async () => {
    await open()
    fireEvent.doubleClick(screen.getByText('412'))
    fireEvent.change(screen.getByRole('textbox', { name: 'pages of Dune' }), { target: { value: '43' } })
    await act(async () => void (await useAppStore.getState().deleteNote('Books/Dune.md')))
    await waitFor(() => expect(toasts()).toContain('"Dune" is not in this vault any more. Not saved: 43'))
    // Nothing can be done about it here, so the page may be closed.
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  })

  it('says what was typed for a note that is gone by the time it is saved', async () => {
    await open()
    fireEvent.doubleClick(screen.getByText('474'))
    const field = screen.getByRole('textbox', { name: 'pages of Emma' })
    fireEvent.change(field, { target: { value: 'lent to Ann' } })
    vi.spyOn(useAppStore.getState(), 'changeNote').mockResolvedValue('missing')
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(toasts()).toContain('"Emma" is not in this vault any more. Not saved: lent to Ann'))
  })

  it('does not empty a date of which half was typed when the tab goes', async () => {
    const { unmount } = await open()
    grid().focus()
    key('End')
    key('Enter')
    const field = screen.getByLabelText<HTMLInputElement>('due of Dune')
    // So a browser tells of half a date: no value, and that it is bad.
    Object.defineProperty(field, 'validity', { value: { badInput: true }, configurable: true })
    fireEvent.change(field, { target: { value: '' } })
    unmount()
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
    expect(note('Books/Dune.md')).toBe(NOTES['Books/Dune.md'])
  })

  it('says when a change cannot be taken back because its note is gone', async () => {
    await open()
    grid().focus()
    for (let i = 0; i < 3; i += 1) key('ArrowRight')
    key(' ')
    await waitFor(() => expect(note('Books/Dune.md')).toContain('read: true'))
    await act(async () => void (await useAppStore.getState().renameNote('Books/Dune.md', 'Books/Sand.md')))
    key('z', { ctrlKey: true })
    await waitFor(() => expect(toasts()).toContain('"Dune" is not in this vault any more.'))
  })

  it('takes back to what the note held when it was written, also when that was the second try', async () => {
    await open()
    grid().focus()
    key('ArrowRight')
    const { changeNote } = useAppStore.getState()
    const twice: typeof changeNote = async (path, edit) => {
      // The vault held another text by the time this one came.
      edit(note(path))
      await changeNote(path, (now) => now.replace('reading', 'lent'))
      return changeNote(path, edit)
    }
    vi.spyOn(useAppStore.getState(), 'changeNote').mockImplementationOnce(twice)
    key('x')
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'status of Dune' }), { key: 'Enter' })
    await waitFor(() => expect(note('Books/Dune.md')).toContain('status: x'))
    key('z', { ctrlKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toBe(NOTES['Books/Dune.md'].replace('reading', 'lent')))
  })

  it('does not scroll a cell away from under the pointer that presses it', async () => {
    await open()
    // Half of the table is beyond the edge.
    Object.defineProperty(grid(), 'clientWidth', { value: 300, configurable: true })
    fireEvent.mouseDown(screen.getByRole('checkbox', { name: 'read of Dune' }))
    expect(grid().scrollLeft).toBe(0)
    key('ArrowRight')
    expect(grid().scrollLeft).toBeGreaterThan(0)
  })

  it('copies what is selected with a tab between the cells', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    await open()
    grid().focus()
    key('ArrowRight', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    key('c', { ctrlKey: true })
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect((writeText.mock.calls as unknown as string[][])[0]![0]).toBe('Dune\treading\nEmma\tdone')
    vi.unstubAllGlobals()
  })

  it('opens the note of a name, and renames it with F2', async () => {
    await open()
    grid().focus()
    key('F2')
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Name of Dune' })
    expect(field.value).toBe('Dune')
    fireEvent.change(field, { target: { value: 'Dune Messiah' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(useAppStore.getState().notes.has('Books/Dune Messiah.md')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Emma' }))
    expect(useAppStore.getState().activeNote()?.path).toBe('Books/Emma.md')
  })

  it('keeps F2 for itself on a cell, and leaves it to the app on a head', async () => {
    await open()
    const run = vi.fn()
    renderHook(() => useHotkeys([{ id: 'rename', title: 'Rename file', section: 'File', shortcut: 'F2', run }]))
    grid().focus()
    key('F2')
    expect(screen.getByRole('textbox', { name: 'Name of Dune' })).toBeTruthy()
    expect(run).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name of Dune' }), { key: 'Escape' })
    key('ArrowUp')
    key('F2')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('makes a column wider with Alt and an arrow, and writes it once', async () => {
    await open()
    grid().focus()
    key('ArrowRight')
    key('ArrowUp')
    key('ArrowRight', { altKey: true })
    key('ArrowRight', { altKey: true })
    expect(text()).toBe(BASE)
    fireEvent.keyUp(grid(), { key: 'Alt' })
    expect(text()).toMatch(/columnSize:\n\s+(note\.)?status: 190/)
  })

  it('folds a group, remembers it here, and writes nothing', async () => {
    const base = BASE.replace('    name: Shelf # the one I use\n', '    name: Shelf\n    groupBy:\n      property: status\n      direction: ASC\n')
    const { unmount } = await open({ base })
    const group = (name: RegExp): HTMLElement => screen.getAllByRole('row', { name }).find((row) => row.hasAttribute('aria-expanded'))!
    expect(names()).toHaveLength(3)
    fireEvent.click(within(group(/reading/)).getByRole('gridcell'))
    expect(group(/reading/).getAttribute('aria-expanded')).toBe('false')
    expect(names()).toHaveLength(2)
    expect(text()).toBe(base)
    unmount()
    render(<BaseView path="Books.base" paneId={useAppStore.getState().activePaneId} />)
    await screen.findByRole('grid')
    expect(names()).toHaveLength(2)
  })

  it('chooses a summary from the foot', async () => {
    await open()
    const foot = screen.getByTitle('Summary of pages')
    fireEvent.mouseDown(foot)
    fireEvent.click(foot)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sum' }))
    expect(screen.getByTitle('Summary of pages').textContent).toBe('Sum 1616')
    expect(text()).toMatch(/summaries:\n\s+(note\.)?pages: Sum/)
  })

  it('draws only what is in sight of a long one', async () => {
    const notes = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`Books/B${String(i).padStart(3, '0')}.md`, `---\npages: ${i}\n---\n`]))
    await open({ notes })
    expect(screen.getAllByRole('rowheader').length).toBeLessThan(100)
    expect(grid().getAttribute('aria-rowcount')).toBe('902')
    grid().focus()
    key('End', { ctrlKey: true })
    key('Home')
    expect(active()).toBe('B899')
  })
})

describe('the views', () => {
  const views = (): HTMLElement => {
    fireEvent.click(screen.getByRole('button', { name: 'Shelf' }))
    return screen.getByRole('dialog', { name: 'Views' })
  }

  it('renames one, and one line of the file differs', async () => {
    await open()
    const menu = views()
    fireEvent.click(within(menu).getByRole('button', { name: 'More for Shelf' }))
    fireEvent.click(within(menu).getByRole('button', { name: 'Rename' }))
    const field = within(menu).getByRole('textbox', { name: 'Name of the view' })
    fireEvent.change(field, { target: { value: 'My shelf' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(differs(BASE, text())).toEqual([['    name: Shelf # the one I use'], ['    name: My shelf # the one I use']])
    expect(within(screen.getByRole('toolbar')).getByText('My shelf')).toBeTruthy()
    await waitFor(async () => expect(await vault.read('Books.base')).toBe(text()))
  })

  it('keeps the keys when the field with the name goes', async () => {
    await open()
    const menu = views()
    fireEvent.click(within(menu).getByRole('button', { name: 'More for Shelf' }))
    fireEvent.click(within(menu).getByRole('button', { name: 'Rename' }))
    fireEvent.keyDown(within(menu).getByRole('textbox'), { key: 'Enter' })
    await waitFor(() => expect(document.activeElement).toBe(menu))
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Shelf' }))
  })

  it('adds, moves and deletes one, and never the last', async () => {
    await open()
    let menu = views()
    fireEvent.click(within(menu).getByRole('button', { name: 'Table' }))
    expect(screen.getByRole('button', { name: 'Table' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    menu = screen.getByRole('dialog', { name: 'Views' })
    fireEvent.click(within(menu).getByRole('button', { name: 'More for Table' }))
    fireEvent.click(within(menu).getByRole('button', { name: 'Move up' }))
    expect(within(menu).getAllByRole('button', { name: /^More for/ }).map((button) => button.getAttribute('aria-label'))).toEqual([
      'More for Shelf',
      'More for Lines',
      'More for Table',
      'More for Where',
    ])
    vi.spyOn(useAppStore.getState(), 'askConfirm').mockResolvedValue(true)
    fireEvent.click(within(menu).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(text()).toBe(BASE))
    cleanup()
    await open({ base: 'views:\n  - type: table\n    name: Shelf\n' })
    menu = views()
    fireEvent.click(within(menu).getByRole('button', { name: 'More for Shelf' }))
    expect(within(menu).getByRole<HTMLButtonElement>('button', { name: 'Delete' }).disabled).toBe(true)
  })

  it('shows a kind it does not know as a table, and leaves its type', async () => {
    await open({ subpath: 'Where' })
    expect(screen.getByText('This view is a "map" view. SpaceLink shows it as a table and leaves it as it is.')).toBeTruthy()
    const head = screen.getByRole('columnheader')
    fireEvent.mouseDown(head)
    fireEvent.click(head)
    expect(text()).toContain('type: map')
    expect(text()).toContain('zoom: 3')
  })

  it('shows a list as lines', async () => {
    await open({ subpath: 'Lines' })
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Dune, reading', 'Emma, done', 'Ulysses'])
  })

  it('says that there is no view of that name', async () => {
    await open({ subpath: 'Nowhere' })
    expect(screen.getByText('There is no view called "Nowhere" in this base.')).toBeTruthy()
    expect(names()).toHaveLength(3)
  })

  it('opens the menu, and copies, for the commands', async () => {
    await open()
    act(() => askBase('add-view'))
    expect(screen.getByRole('dialog', { name: 'Views' })).toBeTruthy()
  })
})

describe('taking back a move', () => {
  const BOARD = `filters: file.inFolder("Books")
views:
  - { type: kanban, name: Board, groupBy: { property: note.status, direction: ASC }, order: [file.name] }
  - { type: spacelink-calendar, name: Days, dateProperty: note.due, order: [file.name] }
`
  const today = new Date()
  const DUE = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-10`
  const notes = { ...NOTES, 'Books/Dune.md': NOTES['Books/Dune.md'].replace('2026-01-02', DUE) }
  const button = (name: string): Promise<HTMLElement> => screen.findByRole('button', { name })
  const press = (more: object): boolean => fireEvent.keyDown(document.activeElement!, more)

  it('is Ctrl+Z on a board, and the card is back at once', async () => {
    await open({ base: BOARD, notes })
    const column = (name: string): HTMLElement => screen.getByRole('region', { name: new RegExp(`^${name} \\d`) })
    const card = await button('Dune')
    act(() => card.focus())
    press({ key: 'ArrowLeft', altKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toContain('status: done'))
    expect(within(column('done')).getByRole('button', { name: 'Dune' })).toBeTruthy()
    press({ key: 'z', metaKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toBe(notes['Books/Dune.md']))
    await waitFor(() => expect(within(column('reading')).getByRole('button', { name: 'Dune' })).toBeTruthy(), { timeout: 1000 })
  })

  it('takes back the move that is still being saved, and not the one before it', async () => {
    await open({ base: BOARD, notes })
    const write = vault.write.bind(vault)
    const card = await button('Dune')
    act(() => card.focus())
    press({ key: 'ArrowLeft', altKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toContain('status: done'))
    vault.write = async (...given) => {
      await new Promise((done) => setTimeout(done, 100))
      return write(...given)
    }
    act(() => screen.getByRole('button', { name: 'Emma' }).focus())
    press({ key: 'ArrowRight', altKey: true })
    press({ key: 'z', ctrlKey: true })
    await act(async () => void (await new Promise((done) => setTimeout(done, 400))))
    expect(note('Books/Emma.md')).toBe(NOTES['Books/Emma.md'])
    expect(note('Books/Dune.md')).toContain('status: done')
  })

  it('leaves Ctrl+Z to a field that is typed in', async () => {
    await open({ base: BOARD, notes })
    const card = await button('Dune')
    act(() => card.focus())
    press({ key: 'ArrowLeft', altKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toContain('status: done'))
    fireEvent.click(await button('Add column'))
    expect(fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name of the column' }), { key: 'z', ctrlKey: true })).toBe(true)
    await act(async () => void (await Promise.resolve()))
    expect(note('Books/Dune.md')).toContain('status: done')
    // The board itself hears it, wherever on it was pressed last.
    fireEvent.keyDown(document.querySelector<HTMLElement>('.base-body')!, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toBe(notes['Books/Dune.md']))
  })

  it('is Ctrl+Z in a calendar', async () => {
    await open({ base: BOARD, notes, subpath: 'Days' })
    const entry = await button('Dune')
    act(() => entry.focus())
    press({ key: 'ArrowRight', altKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toContain(DUE.replace(/10$/, '11')))
    press({ key: 'z', ctrlKey: true })
    await waitFor(() => expect(note('Books/Dune.md')).toBe(notes['Books/Dune.md']))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dune' }).closest('[data-day]')!.textContent).toMatch(/^10/), { timeout: 1000 })
  })
})

describe('the filter', () => {
  const filter = (): HTMLElement => {
    fireEvent.click(screen.getByRole('button', { name: 'Filter, on' }))
    return screen.getByRole('dialog', { name: 'Filter' })
  }

  it('is written once it says something, and never half typed', async () => {
    await open()
    const mine = within(within(filter()).getByRole('region', { name: 'This view' }))
    fireEvent.click(mine.getByRole('button', { name: 'Add filter' }))
    expect(text()).toBe(BASE)
    fireEvent.change(mine.getByRole('combobox', { name: 'Property' }), { target: { value: 'note.pages' } })
    fireEvent.change(mine.getByRole('combobox', { name: 'Operator' }), { target: { value: '>' } })
    fireEvent.change(mine.getByRole('textbox', { name: 'Value' }), { target: { value: '4x' } })
    expect(text()).toBe(BASE)
    expect(mine.getByText('Not a number yet, so the filter is not changed.')).toBeTruthy()
    fireEvent.change(mine.getByRole('textbox', { name: 'Value' }), { target: { value: '450' } })
    expect(text()).toContain('- pages > 450')
    expect(names()).toEqual(['Emma', 'Ulysses'])
    fireEvent.click(mine.getByRole('button', { name: 'Remove this filter' }))
    expect(text()).toBe(BASE)
  })

  it('shows what it cannot take apart as text, and does not rewrite it', async () => {
    const base = BASE.replace('    order: [file.name, status]', '    filters:\n      and:\n        - pages*2>900   # big\n        - status != "lost"\n    order: [file.name, status]')
    await open({ base, subpath: 'Lines' })
    const mine = within(within(filter()).getByRole('region', { name: 'This view' }))
    expect(mine.getByRole<HTMLInputElement>('textbox', { name: 'Filter as text' }).value).toBe('pages*2>900')
    fireEvent.change(mine.getByRole('textbox', { name: 'Value' }), { target: { value: 'gone' } })
    expect(differs(base, text())).toEqual([['        - status != "lost"'], ['        - status != "gone"']])
    // One that cannot be read is not written.
    fireEvent.change(mine.getByRole('textbox', { name: 'Filter as text' }), { target: { value: 'pages*' } })
    expect(text()).toContain('- pages*2>900   # big')
  })

  it('says that nothing matches, and leads to the filter', async () => {
    await open({ base: BASE.replace('Books")', 'Nowhere")') })
    expect(screen.getByText('No files match.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Change the filter' }))
    expect(screen.getByRole('dialog', { name: 'Filter' })).toBeTruthy()
  })

  it('has the focus once it is seen, and gives it back', async () => {
    // As in a browser: what is not seen cannot have the focus.
    const focus = HTMLElement.prototype.focus
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (!this.closest('[style*="hidden"]')) focus.call(this)
    })
    await open()
    const button = screen.getByRole('button', { name: /^Filter/ })
    button.focus()
    fireEvent.click(button)
    expect(screen.getByRole('dialog', { name: 'Filter' }).contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Filter' })).toBeNull()
    expect(document.activeElement).toBe(button)
    vi.restoreAllMocks()
  })
})

describe('the properties', () => {
  const properties = (): HTMLElement => {
    fireEvent.click(screen.getByRole('button', { name: 'Properties' }))
    return screen.getByRole('dialog', { name: 'Properties' })
  }

  it('shows and hides one', async () => {
    await open()
    const menu = within(properties())
    fireEvent.click(menu.getByRole('checkbox', { name: 'due' }))
    expect(screen.queryByRole('columnheader', { name: 'due' })).toBeNull()
    expect(differs(BASE, text())).toEqual([['      - due'], []])
  })

  it('keeps a name that was typed when the menu is closed by a click beside it', async () => {
    await open()
    const menu = within(properties())
    fireEvent.click(menu.getByRole('button', { name: 'More for due' }))
    const field = menu.getByRole<HTMLInputElement>('textbox', { name: 'Name' })
    act(() => field.focus())
    fireEvent.change(field, { target: { value: 'Give back' } })
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('columnheader', { name: 'Give back' })).toBeTruthy()
  })

  it('tries a formula while it is typed, and keeps it when the menu is closed', async () => {
    await open()
    let menu = within(properties())
    fireEvent.click(menu.getByRole('button', { name: 'Add formula' }))
    fireEvent.change(menu.getByRole('textbox', { name: 'Name' }), { target: { value: 'double' } })
    fireEvent.change(menu.getByRole('textbox', { name: 'Formula' }), { target: { value: 'pages *' } })
    expect(menu.getByRole<HTMLButtonElement>('button', { name: 'Add' }).disabled).toBe(true)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    menu = within(properties())
    fireEvent.change(menu.getByRole('textbox', { name: 'Formula' }), { target: { value: 'pages * 2' } })
    expect(menu.getByText('Dune: 824')).toBeTruthy()
    fireEvent.click(menu.getByRole('button', { name: 'Add' }))
    expect(text()).toMatch(/formulas:\n\s+double: pages \* 2/)
    expect(screen.getByRole('columnheader', { name: 'double' })).toBeTruthy()
  })
})

describe('sorting and groups', () => {
  it('sorts by more than one, in the order they are given', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Sort' }))
    const menu = within(screen.getByRole('dialog', { name: 'Sort' }))
    fireEvent.click(menu.getByRole('button', { name: 'Add sort' }))
    fireEvent.change(menu.getByRole('combobox', { name: 'Sort by' }), { target: { value: 'note.status' } })
    fireEvent.change(menu.getByRole('combobox', { name: 'Direction of status' }), { target: { value: 'DESC' } })
    expect(names()).toEqual(['Dune', 'Emma', 'Ulysses'])
    fireEvent.click(menu.getByRole('button', { name: 'Do not sort by status' }))
    expect(text()).toBe(BASE)
  })

  it('groups, and lets go again', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Group' }))
    const menu = within(screen.getByRole('dialog', { name: 'Group' }))
    fireEvent.change(menu.getByRole('combobox', { name: 'Group by' }), { target: { value: 'note.status' } })
    expect(screen.getAllByRole('row').filter((row) => row.hasAttribute('aria-expanded'))).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Group, on' })).toBeTruthy()
    fireEvent.change(menu.getByRole('combobox', { name: 'Group by' }), { target: { value: '' } })
    expect(text()).toBe(BASE)
  })

  it('searches what is shown, and writes nothing', async () => {
    await open()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search in this view' }), { target: { value: 'CLASS' } })
    await waitFor(() => expect(names()).toEqual(['Dune']))
    expect(screen.getByRole('button', { name: '1 file' })).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search in this view' }), { target: { value: 'zzz' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Clear the search' }))
    await waitFor(() => expect(names()).toHaveLength(3))
    expect(text()).toBe(BASE)
  })
})

describe('new notes', () => {
  it('has what the filter asks for, and opens to the right', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    await waitFor(() => expect(useAppStore.getState().notes.has('Books/Untitled.md')).toBe(true))
    const { panes, activePaneId } = useAppStore.getState()
    expect(panes).toHaveLength(2)
    expect(panes[1]!.id).toBe(activePaneId)
    await waitFor(() => expect(names()).toContain('Untitled'))
  })

  it('says when this view does not show it', async () => {
    await open({ base: BASE.replace('views:', '    - pages > 400\nviews:') })
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    await waitFor(() => expect(toasts()).toContain('"Untitled" was created, but this view does not show it.'))
  })
})

describe('where nothing can be saved', () => {
  it('changes the screen only in a read-only vault, and says so', async () => {
    await open({ writable: false })
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull()
    fireEvent.mouseDown(screen.getByRole('columnheader', { name: 'pages' }))
    fireEvent.click(screen.getByRole('columnheader', { name: 'pages' }))
    expect(screen.getByRole('columnheader', { name: /pages/ }).getAttribute('aria-sort')).toBe('ascending')
    expect(screen.getByText('Shown only to you. This vault is read-only.')).toBeTruthy()
    expect(text()).toBe(BASE)
  })

  it('says what is wrong with a file that cannot be read, and changes nothing', async () => {
    vault = createMemoryVault({ 'Books.base': 'views:\n  - type: [\n' })
    await useAppStore.getState().openVault(vault)
    render(<BaseView path="Books.base" paneId={useAppStore.getState().activePaneId} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Nothing in the file has been changed.')
  })
})

describe('in a note', () => {
  beforeEach(async () => {
    vault = createMemoryVault({ ...NOTES, 'Books.base': BASE })
    await useAppStore.getState().openVault(vault)
  })

  it('shows the view that is named, and saves changes to the file', async () => {
    render(<BaseEmbed path="Books.base" viewName="Lines" self="Home.md" />)
    expect((await screen.findAllByRole('listitem')).map((item) => item.textContent)).toContain('Emma, done')
    expect(localStorage.getItem('spacelink.base.Books.base@')).toBeNull()
  })

  it('changes a block on the screen only', async () => {
    render(<BaseEmbed text={'filters: file.hasLink(this.file) || file.name == this.file.name\nviews:\n  - type: table\n    name: Here\n    order: [file.name, status]\n'} self="Books/Emma.md" />)
    expect(names()).toEqual(['Emma'])
    fireEvent.mouseDown(screen.getByRole('columnheader', { name: 'status' }))
    fireEvent.click(screen.getByRole('columnheader', { name: 'status' }))
    expect(screen.getByText('Changes here are not kept. Edit the block in the note.')).toBeTruthy()
  })

  it('is not shown in another base', () => {
    render(<BaseEmbed path="Books.base" self="Other.base" />)
    expect(screen.getByText('A base inside a base is not shown.')).toBeTruthy()
  })
})
