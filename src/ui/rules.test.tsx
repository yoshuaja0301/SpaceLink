/** What somebody sees of a note, a folder or a task that is not theirs to change. */
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { accessBy } from '../core/vault/access'
import { createMemoryVault } from '../core/vault/memoryVault'
import { documentRightsChanged } from '../state/documents'
import { dropUnsaved, useAppStore } from '../state/store'
import type { ChangeEntry, VaultAdapter, VaultHistory } from '../types'
import { BacklinksPanel } from './BacklinksPanel'
import { BaseView } from './bases/BaseView'
import { BookmarksSection } from './BookmarksSection'
import { CanvasView } from './canvas/CanvasView'
import { ChangeDetail } from './ChangeDetail'
import { ChangeRow } from './ChangeRow'
import { buildCommands } from './commands'
import { DialogHost } from './DialogHost'
import { getActiveEditor } from './editor/markdownCommands'
import { FileExplorer } from './FileExplorer'
import { HistoryPanel } from './HistoryPanel'
import { TableView } from './TableView'
import { TaskBoard } from './TaskBoard'
import { setDraft } from './taskDrafts'
import { NoteComposer } from './NoteComposer'
import { OutgoingLinks } from './OutgoingLinks'
import { StatusBar } from './StatusBar'
import { Workspace } from './Workspace'

// The editor is loaded on first use, which takes its time beside other work.
configure({ asyncUtilTimeout: 10_000 })

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const LOCKED = 'You can read this note but not change it.'

let levels: Record<string, string>
const FILES = {
  'Home.md': '# Home\n',
  'Work/Plan.md': '---\nstate: new\n---\n# Plan\n\nthe text\n',
  'Memory/Tasks/Logo.md': '---\ntype: task\nstatus: waiting\n---\n# Choose a logo\n\n- [ ] ask around\n',
}

async function open(rules: Record<string, string>, more: Record<string, string> = {}, history?: VaultHistory): Promise<void> {
  levels = rules
  const vault: VaultAdapter = Object.assign(createMemoryVault({ ...FILES, ...more }, { name: 'Test vault' }), history && { history })
  vault.accessOf = (path) => accessBy(Object.entries(levels).map(([folder, access]) => ({ folder, access })), 'person')(path)
  await store().openVault(vault)
}
/** As the store does it when the server says so. */
const change = (rules: Record<string, string>): void =>
  act(() => {
    levels = rules
    useAppStore.setState((state) => ({ accessEpoch: state.accessEpoch + 1 }))
  })
const command = (id: string): boolean =>
  buildCommands({ activePath: null, isStarred: false }).find((one) => one.id === id)!.enabled?.() ?? true

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, toasts: [], dirty: new Set(), notes: new Map() }, true)
})
afterEach(async () => {
  cleanup()
  for (const path of [...store().dirty]) await dropUnsaved(path)
  vi.restoreAllMocks()
})

describe('a note that is only to be read', { timeout: 30_000 }, () => {
  it('is shown to be read, with the reason, and nothing in it can be changed', async () => {
    await open({ '': 'write', Work: 'read' })
    store().openPath('Work/Plan.md', { mode: 'edit' })
    render(<Workspace />)
    expect(screen.getByRole('note').textContent).toBe(LOCKED)
    expect(await screen.findByText('the text')).toBeTruthy()
    expect(document.querySelector('.cm-editor')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add an icon' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '1 property' }))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'state' }).readOnly).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Remove state' }).disabled).toBe(true)
    for (const id of ['file:rename', 'file:delete', 'file:new-note-here', 'view:toggle-preview', 'view:cycle-mode']) {
      expect(command(id), id).toBe(false)
    }
    act(() => store().setViewMode('edit'))
    expect(toasts()).toEqual([LOCKED])
    change({ '': 'write' })
    expect(screen.queryByRole('note')).toBeNull()
    expect(command('file:rename')).toBe(true)
    // The tab is as it was before.
    await waitFor(() => expect(document.querySelector('.cm-editor')).not.toBeNull())
  })

  it('keeps typed text in the editor when the right goes, with what can be done with it', async () => {
    await open({ '': 'write' })
    store().openPath('Work/Plan.md', { mode: 'edit' })
    render(
      <>
        <Workspace />
        <DialogHost />
      </>,
    )
    await waitFor(() => expect(getActiveEditor()).not.toBeNull())
    const view = getActiveEditor()!
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'mine' } }))
    change({ '': 'write', Work: 'read' })
    const bar = await screen.findByRole('alert')
    expect(bar.textContent).toContain('You are not allowed to change this note any more. Your changes are not saved.')
    expect(getActiveEditor()).toBe(view)
    expect(view.state.readOnly).toBe(true)
    expect(view.state.doc.toString()).toBe('mine')
    expect(command('editor:toggle-bold')).toBe(false)

    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    fireEvent.click(within(bar).getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('mine')
    vi.unstubAllGlobals()

    fireEvent.click(within(bar).getByRole('button', { name: 'Save as another note…' }))
    const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Name, with the folder before it' })
    expect(field.value).toBe('Plan (my changes)')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(store().notes.get('Plan (my changes).md')?.content).toBe('mine'))
    await waitFor(() => expect(store().notes.get('Work/Plan.md')?.content).toBe(FILES['Work/Plan.md']))
    expect(store().dirty.size).toBe(0)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says what is true when it was a click, and not typed text', async () => {
    await open({ '': 'write' }, { 'Work/List.md': '- [ ] bread\n' })
    store().openPath('Work/List.md', { mode: 'preview' })
    render(
      <>
        <Workspace />
        <DialogHost />
      </>,
    )
    fireEvent.click(await screen.findByRole('checkbox'))
    change({ '': 'write', Work: 'read' })
    expect((await screen.findByRole('alert')).textContent).not.toMatch(/typed/)
    fireEvent.click(screen.getByRole('button', { name: 'Discard…' }))
    expect((await screen.findByRole('dialog')).textContent).not.toMatch(/typed/)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(store().notes.get('Work/List.md')?.content).toBe('- [ ] bread\n'))
  })

  it('gives typed text up only after a question', async () => {
    await open({ '': 'write' })
    store().openPath('Work/Plan.md', { mode: 'edit' })
    render(
      <>
        <Workspace />
        <DialogHost />
      </>,
    )
    act(() => store().setNoteContent('Work/Plan.md', 'mine', { typed: true }))
    change({ '': 'write', Work: 'read' })
    fireEvent.click(await screen.findByRole('button', { name: 'Discard…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(store().notes.get('Work/Plan.md')?.content).toBe('mine')
    fireEvent.click(screen.getByRole('button', { name: 'Discard…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(store().notes.get('Work/Plan.md')?.content).toBe(FILES['Work/Plan.md']))
    expect(screen.getByRole('note').textContent).toBe(LOCKED)
  })

  it('is read-only in a table, beside notes that are not', async () => {
    await open({ '': 'write', Work: 'read' })
    render(<TableView folder="Work" paneId={store().activePaneId} />)
    const cell = screen.getByRole<HTMLInputElement>('textbox', { name: 'state of Plan' })
    expect([cell.readOnly, cell.title]).toEqual([true, LOCKED])
    change({ '': 'write' })
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'state of Plan' }).readOnly).toBe(false)
  })
})

describe('the explorer', () => {
  const row = (path: string): HTMLElement => document.querySelector<HTMLElement>(`[data-path="${path}"]`)!
  const menu = (path: string): Record<string, boolean> => {
    fireEvent.contextMenu(row(path), { clientX: 1, clientY: 1 })
    const items = screen.getAllByRole<HTMLButtonElement>('menuitem')
    const found = Object.fromEntries(items.map((item) => [item.textContent!, !item.disabled]))
    fireEvent.keyDown(document, { key: 'Escape' })
    return found
  }

  it('offers no change of what may only be read, by menu, key or header', async () => {
    await open({ '': 'read', Memory: 'write' })
    render(<FileExplorer />)
    expect(menu('Home.md')).toMatchObject({ Open: true, Rename: false, Delete: false, 'Copy path': true })
    expect(menu('Work')).toMatchObject({ 'New note here': false, 'New subfolder': false, Rename: false, Delete: false })
    expect(menu('Memory')).toMatchObject({ 'New note here': true, 'New subfolder': true, Rename: true, Delete: true })
    const add = screen.getByRole<HTMLButtonElement>('button', { name: 'New note' })
    expect([add.disabled, add.title]).toEqual([true, 'You are not allowed to make notes in the top folder.'])
    fireEvent.focus(row('Home.md'))
    fireEvent.keyDown(row('Home.md'), { key: 'F2' })
    fireEvent.keyDown(row('Home.md'), { key: 'Delete' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(toasts()).toEqual([LOCKED])
  })

  it('offers no rename of a folder with one such note in it', async () => {
    await open({ '': 'write', 'Memory/Tasks': 'read' })
    render(<FileExplorer />)
    expect(menu('Memory')).toMatchObject({ 'New note here': true, Rename: false, Delete: false })
  })
})

describe('the task board', () => {
  it('shows a task that is not to be changed without its buttons, and keeps what was typed', async () => {
    await open({ '': 'write' })
    render(<TaskBoard />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'Blue' } })
    change({ '': 'write', Memory: 'read' })
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).toBeNull()
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull()
    expect(screen.getByText('You can read this task but not change it.')).toBeTruthy()
    const kept = screen.getByRole('region', { name: 'Your answer' })
    expect(within(kept).getByText('Blue')).toBeTruthy()
    const add = screen.getByRole<HTMLButtonElement>('button', { name: 'New task' })
    expect([add.disabled, add.title]).toEqual([true, 'You are not allowed to make notes in "Memory/Tasks".'])
    fireEvent.keyDown(screen.getByRole('button', { name: 'Choose a logo' }), { key: 'd' })
    expect(screen.queryByRole('textbox', { name: 'What came of it?' })).toBeNull()
    change({ '': 'write' })
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your answer' }).value).toBe('Blue')
    act(() => setDraft('Memory/Tasks/Logo.md', 'Choose a logo', 'answer', ''))
  })
})

describe('what stands beside the text of a note', { timeout: 30_000 }, () => {
  const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name })

  it('has boxes to tick only where the note they are in may be changed', async () => {
    await open({ '': 'write', Work: 'read' }, { 'Work/List.md': '- [ ] paint\n', 'All.md': '- [ ] sweep\n\n![[List]]\n' })
    store().openPath('All.md', { mode: 'preview' })
    render(<Workspace />)
    await screen.findByText('paint')
    const boxes = () => screen.getAllByRole<HTMLInputElement>('checkbox').map(({ disabled, title }) => [disabled, title])
    expect(boxes()).toEqual([[false, ''], [true, LOCKED]])
    change({ '': 'read', Work: 'write' })
    expect(boxes()).toEqual([[true, LOCKED], [false, '']])
    fireEvent.click(screen.getAllByRole('checkbox')[1]!)
    await waitFor(() => expect(store().notes.get('Work/List.md')?.content).toBe('- [x] paint\n'))
  })

  it('offers no link in a note that may only be read', async () => {
    await open({ '': 'write', Work: 'read' }, { 'Work/Talk.md': 'We go Home now.\n', 'Trip.md': 'Then Home again.\n' })
    render(<BacklinksPanel path="Home.md" />)
    const link = (title: string): HTMLButtonElement => button(`Link mention in ${title} on line 1`)
    expect([link('Talk').disabled, link('Talk').title]).toEqual([true, LOCKED])
    expect(link('Trip').disabled).toBe(false)
    change({ '': 'write' })
    expect(link('Talk').disabled).toBe(false)
  })

  it('follows the rules in what a note links to and in the bookmarks', async () => {
    await open(
      { '': 'read', Work: 'write' },
      { 'Bookmarks.md': '- [[Home]]\n- [[Work/Plan]]\n', 'Trip.md': '[[Nowhere]] Plan and Plan.\n' },
    )
    render(<><OutgoingLinks path="Trip.md" /><BookmarksSection /></>)
    const add = () => button('Add a bookmark of what is open')
    act(() => store().openPath('Home.md'))
    expect([button('Create Nowhere').disabled, button(/^Link all 2/).disabled, add().disabled]).toEqual([true, true, true])
    change({ '': 'write' })
    expect([button('Create Nowhere').disabled, button(/^Link all 2/).disabled, add().disabled]).toEqual([false, false, false])
  })

  it('offers the notes to merge with that may be changed by now', async () => {
    await open({ '': 'write', Work: 'read' })
    render(<NoteComposer detail={{ mode: 'merge', path: 'Home.md' }} onClose={() => {}} />)
    const offered = () => screen.getAllByRole('option').map((option) => option.textContent).join()
    expect(offered()).not.toContain('Plan')
    change({ '': 'write', Memory: 'read' })
    expect(offered()).toContain('Plan')
    expect(offered()).not.toContain('logo')
  })

  it('has boxes on a canvas that say why they cannot be ticked', async () => {
    const card = (id: string, more: object, x: number) => ({ id, x, y: 0, width: 300, height: 200, ...more })
    const nodes = [card('a', { type: 'file', file: 'Work/List.md' }, 0), card('b', { type: 'text', text: '- [ ] sweep\n\n![[List]]' }, 400)]
    await open({ '': 'write' }, { 'Work/List.md': '- [ ] paint\n', 'Plan.canvas': JSON.stringify({ nodes, edges: [] }) })
    render(<CanvasView path="Plan.canvas" paneId="pane-1" />)
    await screen.findByText('sweep')
    const boxes = () => screen.getAllByRole<HTMLInputElement>('checkbox').map(({ disabled, title }) => [disabled, title])
    expect(boxes()).toEqual([[false, ''], [false, ''], [false, '']])
    change({ '': 'write', Work: 'read' })
    expect(boxes()).toEqual([[true, LOCKED], [false, ''], [true, LOCKED]])
    const files = 'You can read this file but not change it.'
    act(documentRightsChanged)
    change({ '': 'read', Work: 'write' })
    act(documentRightsChanged)
    expect(boxes()[1]).toEqual([true, files])
  })

  it('offers for a canvas what is in the vault by now, though the list was open before', async () => {
    await open({ '': 'write' }, { 'Plan.canvas': '' })
    render(<CanvasView path="Plan.canvas" paneId="pane-1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Note' }))
    expect(screen.getByRole('option', { name: /^Logo/ })).toBeTruthy()
    // As it is told when the folder is hidden.
    await act(() => store().applyVaultChange({ type: 'remove', path: 'Memory/Tasks/Logo.md' }))
    expect(screen.queryByRole('option', { name: /^Logo/ })).toBeNull()
    expect(screen.getByRole('option', { name: /^Home/ })).toBeTruthy()
  })

  it('asks for no name for a card as a note where no note may be made', async () => {
    const nodes = [{ id: 'a', type: 'text', text: 'Shoes', x: 0, y: 0, width: 300, height: 200 }]
    await open({ '': 'write' }, { 'Plan.canvas': JSON.stringify({ nodes, edges: [] }) })
    render(<CanvasView path="Plan.canvas" paneId="pane-1" />)
    const convert = async () => {
      fireEvent.contextMenu(await screen.findByText('Shoes'))
      const item = await screen.findByRole('menuitem', { name: 'Convert to a note' })
      const said = [item.getAttribute('aria-disabled'), item.title]
      fireEvent.keyDown(item, { key: 'Escape' })
      return said
    }
    expect(await convert()).toEqual(['false', ''])
    change({ '': 'read', 'Plan.canvas': 'write' })
    act(documentRightsChanged)
    expect(await convert()).toEqual(['true', 'You are not allowed to make notes in the top folder.'])
  })

  it('offers no new canvas where no file may be made', async () => {
    await open({ '': 'write', Work: 'read' })
    render(<FileExplorer />)
    fireEvent.contextMenu(screen.getByText('Work'))
    const item = screen.getByRole('menuitem', { name: 'New canvas here' })
    expect([item.getAttribute('aria-disabled'), item.title]).toEqual(['true', 'You are not allowed to make files in "Work".'])
    expect(command('canvas:new')).toBe(true)
    change({ '': 'read', Work: 'write' })
    expect(command('canvas:new')).toBe(false)
  })

  it('has buttons for the way it is shown, and only the one for reading lit', async () => {
    await open({ '': 'write', Work: 'read' })
    store().openPath('Work/Plan.md', { mode: 'edit' })
    render(<><Workspace /><StatusBar /></>)
    const state = () => ['Edit view', 'Split view', 'Preview view'].map((name) => [button(name).disabled, button(name).getAttribute('aria-pressed')])
    expect(state()).toEqual([[true, 'false'], [true, 'false'], [false, 'true']])
    expect(button('Edit view').title).toBe(LOCKED)
    expect(screen.getByTitle('Current view mode').textContent).toBe('Preview')
    change({ '': 'write' })
    expect(screen.getByTitle('Current view mode').textContent).toBe('Edit')
    expect(state()).toEqual([[false, 'true'], [false, 'false'], [false, 'false']])
    // With text in it that is not saved, it stays where it was typed.
    act(() => store().setNoteContent('Work/Plan.md', 'mine', { typed: true }))
    change({ '': 'write', Work: 'read' })
    expect(state()).toEqual([[false, 'true'], [false, 'false'], [false, 'false']])
  })
})

describe('the history', { timeout: 30_000 }, () => {
  const edited: ChangeEntry = {
    id: '1', time: 1, action: 'edit', path: 'Work/Plan.md', before: 'a', after: 'b', size: 1, undone: false, textKept: true,
    actor: { kind: 'ai', id: 'x', name: 'Robot', via: 'app' },
  }
  const history = (entries: ChangeEntry[]): VaultHistory => ({
    list: async () => ({ entries, next: null }),
    text: async () => new Blob(['x']),
    forget: async () => 1,
    state: { working: true, days: 90 },
    check: async () => ({ working: true, days: 90 }),
    watch: () => () => {},
  }) as unknown as VaultHistory
  const nothing = async (): Promise<void> => {}

  it('offers no undo, no older version and no erasing in a note that may only be read', async () => {
    const kept = history([edited])
    await open({ '': 'write', Work: 'read' }, {}, kept)
    store().openPath('Work/Plan.md', { mode: 'edit' })
    render(<HistoryPanel />)
    const erase = await screen.findByRole<HTMLButtonElement>('button', { name: /Erase this note/ })
    expect([erase.disabled, erase.title]).toEqual([true, LOCKED])
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
    expect(command('changes:undo-last-ai')).toBe(false)
    change({ '': 'write' })
    expect(command('changes:undo-last-ai')).toBe(true)
    expect(erase.disabled).toBe(false)
    expect(screen.getByRole('button', { name: /^Undo/ })).toBeTruthy()
    cleanup()

    change({ '': 'write', Work: 'read' })
    render(<ChangeDetail history={kept} entry={edited} onBack={() => {}} />)
    for (const name of ['Undo this change', 'Put this version back']) {
      const one = screen.getByRole<HTMLButtonElement>('button', { name })
      expect([name, one.disabled, one.title]).toEqual([name, true, LOCKED])
    }
    change({ '': 'write' })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Undo this change' }).disabled).toBe(false)
  })

  it('goes by where a note is now, and by both its names for a rename', async () => {
    const kept = history([])
    await open({ '': 'write', Work: 'read' }, {}, kept)
    const offered = (entry: Partial<ChangeEntry>): boolean => {
      const { container, unmount } = render(<ChangeRow history={kept} entry={{ ...edited, ...entry }} lead="file" onOpen={() => {}} onUndo={nothing} />)
      const there = container.querySelector('.change-undo') !== null
      unmount()
      return there
    }
    expect(offered({ path: 'Work/Plan.md' })).toBe(false)
    // It has gone from there, and nobody knows yet where to: the click finds out.
    expect(offered({ path: 'Work/Old.md' })).toBe(true)
    // A deleted note comes back where it was.
    expect(offered({ action: 'remove', path: 'Work/Old.md' })).toBe(false)
    expect(offered({ action: 'rename', path: 'Home.md', from: 'Work/Home.md' })).toBe(false)
    expect(offered({ path: 'Home.md' })).toBe(true)
  })
})

describe('a base', { timeout: 30_000 }, () => {
  const base = (type = 'table', more = '') =>
    `filters:\n  and:\n    - file.inFolder("Work")\nviews:\n  - type: ${type}\n    name: One\n    order: [file.name, state, due]\n${more}`
  const show = async (rules: Record<string, string>, text: string): Promise<void> => {
    await open(rules, { 'All.base': text, 'Work/Later.md': '---\nstate: old\ndue: 2026-01-02\n---\n' })
    store().openFile('All.base')
    render(<BaseView path="All.base" paneId={store().activePaneId} />)
    await screen.findByRole('toolbar', { name: 'Base' })
  }

  it('offers no new note in a folder that may only be read, and follows the rules', async () => {
    await show({ '': 'write', Work: 'read' }, base())
    const add = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: 'New' })
    expect([add().disabled, add().title]).toEqual([true, 'You are not allowed to make notes in "Work".'])
    const cell = (): Element => document.querySelector('[data-line$="Plan.md"] [data-column="1"]')!
    await waitFor(() => expect(cell()).toBeTruthy())
    expect(cell().getAttribute('aria-readonly')).toBe('true')
    change({ '': 'write' })
    expect(add().disabled).toBe(false)
    expect(cell().getAttribute('aria-readonly')).toBe('false')
  })

  it('offers none in the columns of a board and the days of a calendar', async () => {
    const LIMIT = 'You are not allowed to make notes in "Work".'
    await show({ '': 'write', Work: 'read' }, base('kanban', '    groupBy:\n      property: state\n      direction: ASC\n'))
    const add = await screen.findAllByRole<HTMLButtonElement>('button', { name: /^New note in / })
    expect(add.map(({ disabled, title }) => [disabled, title])).toEqual(add.map(() => [true, LIMIT]))
    cleanup()
    await show({ '': 'write', Work: 'read' }, base('spacelink-calendar', '    dateProperty: note.due\n'))
    const day = await waitFor(() => document.querySelector<HTMLElement>('[data-day]') ?? Promise.reject(new Error('no day')))
    // Opens the list of the day, and makes nothing.
    fireEvent.keyDown(day, { key: 'Enter' })
    await screen.findByText('Nothing on this day.')
    expect(screen.queryByRole('button', { name: 'New note' })).toBeNull()
    expect(toasts()).toEqual([])
    change({ '': 'write' })
    expect(screen.getByRole('button', { name: 'New note' })).toBeTruthy()
  })

  it('keeps what was typed in a cell when the right goes, to be copied or given up', async () => {
    await show({ '': 'write' }, base())
    const cell = (): HTMLElement => document.querySelector<HTMLElement>('[data-line$="Later.md"] [data-column="1"]')!
    await waitFor(() => expect(cell()).toBeTruthy())
    fireEvent.doubleClick(cell())
    const field = (): HTMLInputElement => screen.getByRole<HTMLInputElement>('textbox', { name: 'state of Later' })
    fireEvent.change(field(), { target: { value: 'painted' } })
    change({ '': 'write', Work: 'read' })
    expect(field().value).toBe('painted')
    fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(cell().className).toContain('is-unsaved'))
    expect(cell().textContent).toBe('painted')
    // Opened again, to copy it out of the field, and given up with Escape.
    fireEvent.doubleClick(cell())
    expect(field().value).toBe('painted')
    fireEvent.keyDown(field(), { key: 'Escape' })
    await waitFor(() => expect(cell().className).not.toContain('is-unsaved'))
    expect(cell().textContent).toBe('old')
  })

  it('is not made where no file may be made', async () => {
    await open({ '': 'read', Memory: 'write' })
    expect(command('bases:new')).toBe(false)
    render(<FileExplorer />)
    fireEvent.contextMenu(document.querySelector('[data-path="Work"]')!, { clientX: 1, clientY: 1 })
    const item = screen.getByRole<HTMLButtonElement>('menuitem', { name: 'New base here' })
    expect([item.disabled, item.title]).toEqual([true, 'You are not allowed to make files in "Work".'])
  })
})
