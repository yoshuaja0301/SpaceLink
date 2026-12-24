/** The dialogs of templates and of joining notes, the commands that open them, and what is put in at the cursor. */
import { history, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { CompletionContext } from '@codemirror/autocomplete'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { formatMoment } from '../core/dates'
import { createMemoryVault } from '../core/vault/memoryVault'
import { DEFAULT_SETTINGS, useAppStore } from '../state/store'
import type { VaultAdapter } from '../types'
import { registerEditor } from './editor/activeEditor'
import { newUniqueNote } from './editor/insertions'
import { slashCompletion } from './editor/slashMenu'
import { NoteComposer } from './NoteComposer'
import { packs } from './packs'
import { reading } from './packs/reading'
import { writing } from './packs/writing'
import { WritingSettings } from './settings/WritingSettings'
import { TemplatePicker } from './TemplatePicker'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const toasts = (): string[] => store().toasts.map((toast) => toast.message)
const TODAY = formatMoment('YYYY-MM-DD', new Date())
const rangeProto = Range.prototype as unknown as { getClientRects?: () => DOMRect[] }
if (typeof rangeProto.getClientRects !== 'function') rangeProto.getClientRects = () => []

let view: EditorView | null = null

async function open(files: Record<string, string>, patch: Partial<VaultAdapter> = {}): Promise<VaultAdapter> {
  const vault = Object.assign(createMemoryVault(files), patch)
  await act(() => store().openVault(vault))
  useAppStore.setState({ toasts: [] })
  return vault
}

/** The editor of the pane, with `path` in it. `|` marks the cursor, or `<` and `>` what is selected. */
function edit(path: string, marked?: string, readOnly = false): EditorView {
  act(() => store().openPath(path, { mode: 'edit' }))
  const text = marked ?? store().notes.get(path)!.content
  const doc = text.replace(/[|<>]/g, '')
  const at = Math.max(text.search(/[|<]/), 0)
  const end = text.includes('>') ? text.indexOf('>') - 1 : at
  if (doc !== store().notes.get(path)!.content) act(() => store().setNoteContent(path, doc))
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor: at, head: end },
      extensions: [
        history(),
        EditorState.readOnly.of(readOnly),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) store().setNoteContent(path, update.state.doc.toString())
        }),
      ],
    }),
  })
  registerEditor(store().activePaneId, view)
  return view
}

const text = (): string => view!.state.doc.toString()
const rows = (): string[] => screen.queryAllByRole('option').map((row) => row.querySelector('.palette-item-title')!.textContent!)
const field = (): HTMLInputElement => screen.getByRole('combobox') as HTMLInputElement
const type = (value: string): void => void fireEvent.change(field(), { target: { value } })
const press = (key: string, more: KeyboardEventInit = {}): void => void fireEvent.keyDown(field(), { key, ...more })
const command = (id: string) =>
  writing.commands!({ activePath: null, isStarred: false }).find((one) => one.id === `writing:${id}`)!

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...PRISTINE, settings: DEFAULT_SETTINGS }, true)
})
afterEach(() => {
  cleanup()
  view?.destroy()
  view = null
  registerEditor(store().activePaneId, null)
  vi.restoreAllMocks()
})

describe('inserting a template', () => {
  const FILES = {
    'Plan.md': '---\nstatus: done\ntags: [a]\n---\n# Plan\n\nEnd\n',
    'Templates/Meeting.md': '---\nstatus: new\ntags: [b]\npeople: 2\n---\n## {{title}}, {{date}}\n',
    'Templates/More/Day.md': 'x',
  }
  const pick = (onClose = vi.fn()) => {
    render(<TemplatePicker detail={{ paneId: store().activePaneId }} onClose={onClose} />)
    return onClose
  }

  it('puts it at the cursor, joins the properties, and is one step to undo', async () => {
    await open(FILES)
    edit('Plan.md', '---\nstatus: done\ntags: [a]\n---\n# Plan\n\n|End\n')
    const onClose = pick()
    expect(rows().sort()).toEqual(['Day', 'Meeting'])
    type('meet')
    press('Enter')
    expect(onClose).toHaveBeenCalled()
    expect(text()).toBe(`---\nstatus: done\ntags: [a, b]\npeople: 2\n---\n# Plan\n\n## Plan, ${TODAY}\nEnd\n`)
    expect(text().slice(view!.state.selection.main.head)).toBe('End\n')
    undo(view!)
    expect(text()).toBe(FILES['Plan.md'])
  })

  it('never writes among the properties', async () => {
    await open(FILES)
    edit('Plan.md', '---\nsta|tus: done\n---\n# Plan\n')
    pick()
    type('day')
    press('Enter')
    expect(text()).toBe('---\nstatus: done\n---\nx# Plan\n')
  })

  it('says where templates are to be put when there are none', async () => {
    await open({ 'Plan.md': 'x' })
    edit('Plan.md')
    const onClose = pick()
    expect(screen.getByText('There are no templates yet. Put notes in the folder "Templates", or choose another folder in the settings.')).toBeTruthy()
    const heard = vi.fn()
    window.addEventListener('spacelink:open-settings', heard, { once: true })
    fireEvent.click(screen.getByRole('button', { name: 'Open the settings' }))
    expect(heard).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('goes round with Tab, and closes with Escape', async () => {
    await open(FILES)
    edit('Plan.md')
    const onClose = pick()
    expect(document.activeElement).toBe(field())
    press('Tab', { shiftKey: true })
    expect(document.activeElement?.textContent).toBe('Cancel')
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(field())
    press('ArrowDown')
    expect(field().getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[1]!.id)
    press('Enter', { isComposing: true })
    expect(onClose).not.toHaveBeenCalled()
    press('Escape')
    expect(onClose).toHaveBeenCalled()
  })
})

describe('joining notes', () => {
  const FILES = { 'Ideas.md': '---\nstatus: todo\n---\nIdea\n', 'Plan.md': '---\nstatus: done\n---\nPlan\n', 'Home.md': '[[Ideas]] [[Ideas]]' }
  const compose = (mode: 'merge' | 'extract', path: string, onClose = vi.fn()) => {
    render(<NoteComposer detail={{ mode, path }} onClose={onClose} />)
    return onClose
  }

  it('asks before it deletes anything, and then does it', async () => {
    const vault = await open(FILES)
    const onClose = compose('merge', 'Ideas.md')
    expect(rows()).not.toContain('Ideas')
    type('plan')
    press('Enter', { shiftKey: true })
    const dialog = screen.getByRole('dialog', { name: 'Merge "Ideas" into "Plan"?' })
    expect(dialog.textContent).toContain('"Ideas" is deleted afterwards, and 2 links to it are changed. This cannot be undone.')
    expect(dialog.textContent).toContain('"Ideas" has status "todo". "Plan" keeps "done".')
    expect(await vault.exists('Ideas.md')).toBe(true)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Merge' })))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(await vault.read('Plan.md')).toBe('---\nstatus: done\n---\n\nIdea\n\nPlan\n')
    expect(await vault.exists('Ideas.md')).toBe(false)
  })

  it('stays with what went wrong, and tries again', async () => {
    const vault = await open(FILES)
    const write = vault.write.bind(vault)
    let away = true
    vault.write = async (...what) => {
      if (away) throw new Error('No.')
      return write(...what)
    }
    const onClose = compose('merge', 'Ideas.md')
    type('plan')
    press('Enter')
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Merge' })))
    expect((await screen.findByRole('alert')).textContent).toBe('"Plan" could not be changed. "Ideas" is still there.')
    expect(onClose).not.toHaveBeenCalled()
    away = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    // Nothing was written, so it is asked again on what is there now.
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Merge' })))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(await vault.exists('Ideas.md')).toBe(false)
  })

  it('cannot be closed, or started twice, while it is at work', async () => {
    const vault = await open(FILES)
    const write = vault.write.bind(vault)
    let go = (): void => {}
    const writes = vi.fn()
    vault.write = async (...what) => {
      writes()
      await new Promise<void>((resolve) => (go = resolve))
      return write(...what)
    }
    const onClose = compose('merge', 'Ideas.md')
    type('plan')
    press('Enter')
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Merge' })))
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.getByRole('status').textContent).toBe('Merging…')
    expect(onClose).not.toHaveBeenCalled()
    expect(writes).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      go()
      expect(onClose).toHaveBeenCalled()
    })
  })

  it('takes the selection out into a new note', async () => {
    const vault = await open({ 'Day.md': 'x', 'Plan.md': 'y' })
    edit('Day.md', 'One\n\n<Two>\n')
    const onClose = compose('extract', 'Day.md')
    type('Second')
    press('Enter', { ctrlKey: true })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(await vault.read('Second.md')).toBe('# Second\n\nTwo\n')
    expect(await vault.read('Day.md')).toBe('One\n\n[[Second]]\n')
  })

  it('takes no property out', async () => {
    await open({ 'Day.md': 'x', 'Plan.md': 'y' })
    edit('Day.md', '---\n<a: 1>\n---\nText\n')
    const onClose = compose('extract', 'Day.md')
    expect(onClose).toHaveBeenCalled()
    expect(toasts()).toEqual(['Select text below the properties.'])
  })

  it('offers no note that may not be changed', async () => {
    await open(FILES, { accessOf: (path: string) => (path === 'Plan.md' ? 'read' : 'write') })
    compose('merge', 'Ideas.md')
    expect(rows()).toEqual(['Home'])
  })

  it('chooses with a tap and acts with a button on a phone', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('800px'), addEventListener() {}, removeEventListener() {} }))
    await open(FILES)
    compose('merge', 'Ideas.md')
    fireEvent.click(screen.getByRole('option', { name: /Plan/ }))
    expect(screen.getByRole('combobox')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add at the end' }))
    expect(screen.getByRole('dialog', { name: 'Merge "Ideas" into "Plan"?' })).toBeTruthy()
    vi.unstubAllGlobals()
  })
})

describe('commands and menus', () => {
  const enabled = (): string[] =>
    writing.commands!({ activePath: null, isStarred: false }).filter((one) => one.enabled!()).map((one) => one.id.slice(8))

  it('are there only for what can be done', async () => {
    await open({ 'Day.md': 'x' })
    act(() => store().openPath('Day.md', { mode: 'preview' }))
    expect(enabled()).toEqual(['unique-note', 'merge'])
    edit('Day.md', '|x')
    expect(enabled()).toEqual(['unique-note', 'merge', 'template', 'date', 'time'])
    view!.dispatch({ selection: { anchor: 0, head: 1 } })
    expect(enabled()).toContain('extract')
    const node = { kind: 'file', path: 'Day.md' } as never
    expect(writing.fileMenu!(node)).toHaveLength(1)
    expect(writing.fileMenu!({ kind: 'file', path: 'a.png' } as never)).toEqual([])
    useAppStore.setState({ adapter: { ...store().adapter!, accessOf: () => 'read' } })
    expect(enabled()).toEqual(['unique-note'])
    expect(writing.fileMenu!(node)).toEqual([])
    useAppStore.setState({ adapter: { ...store().adapter!, writable: false } })
    expect(enabled()).toEqual([])
  })

  it('insert the date over what is selected', async () => {
    await open({ 'Day.md': 'x' })
    edit('Day.md', 'On <that day>.')
    await act(async () => void (await command('date').run()))
    expect(text()).toBe(`On ${TODAY}.`)
  })
})

describe('a unique note', () => {
  it('has the minute for its name, and the next one when that is taken', async () => {
    const now = new Date(2026, 1, 3, 4, 5)
    vi.useFakeTimers({ now, toFake: ['Date'] })
    const vault = await open({ 'x.md': 'x', 'Log/202602030405.md': 'y', 'T.md': '{{title}}!' })
    // Made by another program: this window has not heard of it.
    await vault.write('Log/202602030406.md', 'theirs')
    store().updateSettings({ uniqueNoteFolder: 'Log', uniqueNoteTemplate: 'T.md' })
    await act(async () => void (await Promise.all([newUniqueNote(), newUniqueNote()])))
    vi.useRealTimers()
    expect(await vault.read('Log/202602030406.md')).toBe('theirs')
    expect(await vault.read('Log/202602030407.md')).toBe('202602030407!')
    expect(await vault.read('Log/202602030408.md')).toBe('202602030408!')
    expect(store().activeTab()).toMatchObject({ path: 'Log/202602030408.md', mode: 'edit' })
  })

  it('says it when no name is free, or none can be made', async () => {
    await open({ [`${new Date().getFullYear()}.md`]: 'x' })
    store().updateSettings({ uniqueNoteFormat: 'YYYY' })
    await newUniqueNote()
    store().updateSettings({ uniqueNoteFormat: 'YYYY/MM' })
    await newUniqueNote()
    expect(toasts()).toEqual([
      'No free name was found.',
      'The name of a note cannot have "/" in it. Change the format of unique notes in the settings.',
    ])
  })
})

describe('the slash menu', () => {
  const offered = () => {
    const at = view!.state.selection.main.head
    const result = slashCompletion()(new CompletionContext(view!.state, at, true, view!))
    return (result && 'options' in result ? result.options : []).map((one) => ({
      label: one.label,
      apply: () => (one.apply as (...a: unknown[]) => void)(view!, one, (result as { from: number }).from, at),
    }))
  }

  it('makes a base and a canvas beside the note, and shows them in it', async () => {
    const vault = await open({ 'A/Day.md': 'x', 'A/Untitled.canvas': '{}' })
    edit('A/Day.md', '/canvas|')
    offered().find((one) => one.label === 'Canvas')!.apply()
    await waitFor(() => expect(text()).toBe('![[Untitled 1.canvas]]'))
    expect(await vault.exists('A/Untitled 1.canvas')).toBe(true)
    view!.dispatch({ changes: { from: 0, to: text().length, insert: '/base' }, selection: { anchor: 5 } })
    offered().find((one) => one.label === 'Base')!.apply()
    await waitFor(() => expect(text()).toBe('![[Untitled.base]]'))
    expect(await vault.read('A/Untitled.base')).toContain('views:')
  })

  it('asks for a template for the pane it is in', async () => {
    await open({ 'Day.md': 'x' })
    edit('Day.md', '/temp|')
    const heard = vi.fn()
    window.addEventListener('spacelink:insert-template', heard, { once: true })
    offered().find((one) => one.label === 'Template')!.apply()
    expect(text()).toBe('')
    expect(heard.mock.calls[0]![0].detail).toEqual({ paneId: store().activePaneId })
  })

  it('offers no file where none may be made, and a footnote only when there is a command for it', async () => {
    await open({ 'Day.md': 'x' }, { accessOf: (path: string) => (path === 'Day.md' ? 'write' : 'read') })
    edit('Day.md', '/|')
    const labels = offered().map((one) => one.label)
    expect(labels).toContain('Template')
    expect(labels).not.toContain('Base')
    expect(labels).not.toContain('Canvas')
    const before = reading.commands
    const run = vi.fn()
    reading.commands = () => [{ id: 'reading:footnote', title: 'x', section: 'Editor', run }]
    offered().find((one) => one.label === 'Footnote')!.apply()
    expect(run).toHaveBeenCalled()
    reading.commands = () => []
    expect(offered().map((one) => one.label)).not.toContain('Footnote')
    if (before) reading.commands = before
    else delete reading.commands
    expect(packs).toContain(writing)
  })
})

describe('the settings', () => {
  it('offer the templates of the folder, and keep one that is gone until another is chosen', async () => {
    await open({ 'Templates/A.md': 'x', 'B.md': 'y' })
    store().updateSettings({ dailyNoteTemplate: 'Old.md' })
    render(<WritingSettings />)
    const daily = screen.getByRole('combobox', { name: 'Template for daily notes' }) as HTMLSelectElement
    expect([...daily.options].map((one) => one.text)).toEqual(['None', 'Old (not in this vault)', 'Templates/A'])
    expect(daily.value).toBe('Old.md')
    fireEvent.change(daily, { target: { value: 'Templates/A.md' } })
    expect(store().settings.dailyNoteTemplate).toBe('Templates/A.md')
  })

  it('say what is wrong with the name of unique notes under the field', async () => {
    await open({ 'B.md': 'y' })
    render(<WritingSettings />)
    const name = screen.getByRole('textbox', { name: 'Name of unique notes' })
    expect(name.getAttribute('aria-invalid')).toBe('false')
    fireEvent.change(name, { target: { value: 'YYYY/MM' } })
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('The name of a note cannot have "/" in it.')
  })
})
